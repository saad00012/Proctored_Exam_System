const { db, admin } = require('../firebase');
const { recordSystemOp } = require('../middleware/telemetry');

// In-memory cache for questions during auto-submission (TTL: 10 minutes)
const paperQuestionsCache = new Map();

async function getCachedQuestions(paperId) {
  if (!paperId) return [];
  const cached = paperQuestionsCache.get(paperId);
  if (cached && (Date.now() - cached.timestamp < 10 * 60 * 1000)) {
    return cached.questions;
  }
  const qSnap = await db.collection('questions').where('paperId', '==', paperId).get();
  recordSystemOp('sweepService', 'read', 'questions', qSnap.size || 1).catch(() => {});
  const list = [];
  qSnap.forEach(qDoc => {
    list.push({ id: qDoc.id, ...qDoc.data() });
  });
  paperQuestionsCache.set(paperId, { questions: list, timestamp: Date.now() });
  return list;
}

/**
 * Periodically checks active exam sessions and marks expired sessions as submitted.
 * Also runs an automated self-healing worker to ensure students are never locked out.
 */
function startSweepService(intervalMs = 180000) {
  // 1. Session expiration sweep (runs every 3 minutes)
  setInterval(async () => {
    try {
      if (!db) return;

      const activeAttemptsSnapshot = await db.collection('exam_attempts')
        .where('status', '==', 'started')
        .get();

      recordSystemOp('sweepService', 'read', 'exam_attempts', activeAttemptsSnapshot.size || 1).catch(() => {});

      if (activeAttemptsSnapshot.empty) return;

      const batch = db.batch();
      let count = 0;

      for (const doc of activeAttemptsSnapshot.docs) {
        const attempt = doc.data();
        if ((attempt.warnings || 0) >= 3) continue; // Skip sessions with warnings exceeding threshold

        const startedAt = new Date(attempt.startedAt).getTime();
        const now = Date.now();
        const sessionElapsed = Math.round((now - startedAt) / 1000);
        const limitSeconds = (attempt.overrideTimeSeconds || 2700);
        const remaining = limitSeconds - sessionElapsed;

        // 10-minute (600s) grace period: never cut off students prematurely due to server/network latency
        const GRACE_PERIOD_SECONDS = 600;

        // Also check if student is still actively heartbeating (within last 5 minutes)
        const lastHeartbeatTime = attempt.lastHeartbeatAt ? new Date(attempt.lastHeartbeatAt).getTime() : 0;
        const isHeartbeatingActive = lastHeartbeatTime > 0 && (now - lastHeartbeatTime < 300000);

        if (remaining <= -GRACE_PERIOD_SECONDS && !isHeartbeatingActive) {
          const finalElapsedTime = (attempt.elapsedTime || 0) + limitSeconds;

          // Calculate score from answers so expired exams are never left with 0/undefined
          let score = 0;
          let totalMarks = 0;
          let totalQuestions = 0;

          try {
            const paperId = attempt.paperId;
            const qList = await getCachedQuestions(paperId);
            const studentAnswers = attempt.answers || {};
            totalQuestions = qList.length;

            qList.forEach(q => {
              const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
              totalMarks += qMarks;
              const ans = studentAnswers[q.id];
              if (ans !== undefined && ans === q.correctOptionIndex) {
                score += qMarks;
              }
            });
            score = Math.round((score + Number.EPSILON) * 100) / 100;
            totalMarks = Math.round((totalMarks + Number.EPSILON) * 100) / 100;
          } catch (calcErr) {
            console.error(`Failed to calculate score during sweep for ${doc.id}:`, calcErr.message);
          }

          const updateData = {
            status: 'submitted',
            elapsedTime: finalElapsedTime,
            overrideTimeSeconds: 0,
            submittedAt: new Date().toISOString()
          };

          if (totalQuestions > 0) {
            updateData.score = score;
            updateData.totalMarks = totalMarks;
            updateData.totalQuestions = totalQuestions;
          }

          batch.update(doc.ref, updateData);
          count++;

          if (count % 450 === 0) {
            await batch.commit();
            recordSystemOp('sweepService', 'write', 'exam_attempts', 450).catch(() => {});
            batch = db.batch();
          }
        }
      }

      if (count > 0 && count % 450 !== 0) {
        await batch.commit();
        recordSystemOp('sweepService', 'write', 'exam_attempts', count % 450).catch(() => {});
        console.log(`✅ [Auto-Sweep] Auto-submitted and graded ${count} expired exam sessions.`);
      }
    } catch (err) {
      console.error('❌ Error during active exam sweep:', err.message);
    }
  }, intervalMs);

  // 2. Automated Self-Healing Worker (Runs every 2 minutes)
  // Ensures all student accounts remain verified, enabled, and unblocked automatically
  setInterval(async () => {
    try {
      if (!db || !admin) return;

      // A. Auto-verify any unverified students in Firestore & Auth
      const unverifiedSnap = await db.collection('users')
        .where('emailVerified', '==', false)
        .limit(25)
        .get();

      recordSystemOp('autoHealer', 'read', 'users', unverifiedSnap.size || 1).catch(() => {});

      if (!unverifiedSnap.empty) {
        for (const uDoc of unverifiedSnap.docs) {
          try {
            await uDoc.ref.update({ emailVerified: true });
            recordSystemOp('autoHealer', 'write', 'users', 1).catch(() => {});
            await admin.auth().updateUser(uDoc.id, { emailVerified: true, disabled: false }).catch(() => {});
            console.log(`🛡️ [Auto-Healer] Verified student account: ${uDoc.data().email || uDoc.id}`);
          } catch (_) {}
        }
      }

      // B. Auto-recover stuck attempts in 'blocked_pending_review' or 'exited_on_violation' older than 10 mins
      const stuckAttemptsSnap = await db.collection('exam_attempts')
        .where('status', 'in', ['blocked_pending_review', 'exited_on_violation'])
        .limit(20)
        .get();

      recordSystemOp('autoHealer', 'read', 'exam_attempts', stuckAttemptsSnap.size || 1).catch(() => {});

      if (!stuckAttemptsSnap.empty) {
        const batch = db.batch();
        const tenMinsAgo = Date.now() - (10 * 60 * 1000);
        let recovered = 0;

        stuckAttemptsSnap.forEach(attDoc => {
          const att = attDoc.data();
          const startedAt = att.startedAt ? new Date(att.startedAt).getTime() : 0;
          if (startedAt < tenMinsAgo) {
            batch.update(attDoc.ref, {
              status: 'started',
              warnings: 0,
              lastAutoHealedAt: new Date().toISOString()
            });
            recovered++;
          }
        });

        if (recovered > 0) {
          await batch.commit();
          console.log(`🛡️ [Auto-Healer] Auto-recovered ${recovered} student exam attempts from blocked/violation states.`);
        }
      }
    } catch (healErr) {
      console.warn('⚠️ [Auto-Healer] Warning in self-healing worker:', healErr.message);
    }
  }, 600000); // Throttled to every 10 minutes to prevent background read depletion
}

module.exports = {
  startSweepService
};
