const { admin } = require('../firebase');
const { pool, mapAttemptRow } = require('../pgDb');
const { publishLiveEvent } = require('../redis');

const paperQuestionsCache = new Map();

async function getCachedQuestions(paperId) {
  if (!paperId) return [];
  const cached = paperQuestionsCache.get(paperId);
  if (cached && (Date.now() - cached.timestamp < 10 * 60 * 1000)) {
    return cached.questions;
  }
  const qRes = await pool.query('SELECT id, marks, correct_option_index FROM public.questions WHERE paper_id = $1', [paperId]);
  const list = qRes.rows;
  paperQuestionsCache.set(paperId, { questions: list, timestamp: Date.now() });
  return list;
}

/**
 * Periodically checks active exam sessions in PostgreSQL and marks expired sessions as submitted.
 */
function startSweepService(intervalMs = 180000) {
  // 1. Session expiration sweep (runs every 3 minutes)
  setInterval(async () => {
    try {
      const activeRes = await pool.query("SELECT * FROM public.exam_attempts WHERE status = 'started'");
      if (activeRes.rows.length === 0) return;

      let count = 0;
      const now = Date.now();
      const GRACE_PERIOD_SECONDS = 600;

      for (const row of activeRes.rows) {
        const attempt = mapAttemptRow(row);
        if ((attempt.warnings || 0) >= 3) continue;

        const startedAt = new Date(attempt.startedAt).getTime();
        const sessionElapsed = Math.round((now - startedAt) / 1000);
        const limitSeconds = attempt.overrideTimeSeconds || 2700;
        const remaining = limitSeconds - sessionElapsed;

        const lastHeartbeatTime = attempt.lastHeartbeatAt ? new Date(attempt.lastHeartbeatAt).getTime() : 0;
        const isHeartbeatingActive = lastHeartbeatTime > 0 && (now - lastHeartbeatTime < 300000);

        if (remaining <= -GRACE_PERIOD_SECONDS && !isHeartbeatingActive) {
          const finalElapsedTime = (attempt.elapsedTime || 0) + limitSeconds;
          let score = 0;
          let totalMarks = 0;
          let totalQuestions = 0;

          try {
            const qList = await getCachedQuestions(attempt.paperId);
            const studentAnswers = attempt.answers || {};
            totalQuestions = qList.length;

            qList.forEach(q => {
              const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
              totalMarks += qMarks;
              const ans = studentAnswers[q.id];
              if (ans !== undefined && ans === q.correct_option_index) {
                score += qMarks;
              }
            });
            score = Math.round((score + Number.EPSILON) * 100) / 100;
            totalMarks = Math.round((totalMarks + Number.EPSILON) * 100) / 100;
          } catch (calcErr) {
            console.error(`Failed to calculate score during sweep for ${attempt.id}:`, calcErr.message);
          }

          await pool.query(
            `UPDATE public.exam_attempts
             SET status = 'submitted', elapsed_time = $2, override_time_seconds = 0, submitted_at = NOW(),
                 score = CASE WHEN $5 > 0 THEN $3 ELSE score END,
                 total_marks = CASE WHEN $5 > 0 THEN $4 ELSE total_marks END,
                 total_questions = CASE WHEN $5 > 0 THEN $5 ELSE total_questions END,
                 updated_at = NOW()
             WHERE id = $1`,
            [attempt.id, finalElapsedTime, score, totalMarks, totalQuestions]
          );
          count++;
        }
      }

      if (count > 0) {
        console.log(`✅ [Auto-Sweep] Auto-submitted and graded ${count} expired exam sessions.`);
        publishLiveEvent('sweep_completed', { count }).catch(() => {});
      }
    } catch (err) {
      console.error('❌ Error during active exam sweep:', err.message);
    }
  }, intervalMs);

  // 2. Automated Self-Healing Worker (Runs every 10 minutes)
  setInterval(async () => {
    try {
      // A. Auto-verify any unverified students in PostgreSQL & Firebase Auth
      const unverifiedRes = await pool.query(
        'SELECT uid, email FROM public.users WHERE email_verified = false LIMIT 25'
      );
      if (unverifiedRes.rows.length > 0) {
        for (const u of unverifiedRes.rows) {
          try {
            await pool.query('UPDATE public.users SET email_verified = true, updated_at = NOW() WHERE uid = $1', [u.uid]);
            if (admin) {
              await admin.auth().updateUser(u.uid, { emailVerified: true, disabled: false }).catch(() => {});
            }
          } catch (_) {}
        }
      }

      // B. Auto-recover stuck attempts older than 10 mins
      const tenMinsAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const recRes = await pool.query(
        `UPDATE public.exam_attempts
         SET status = 'started', warnings = 0, updated_at = NOW()
         WHERE status IN ('blocked_pending_review', 'exited_on_violation')
           AND started_at < $1`,
        [tenMinsAgoIso]
      );
      if (recRes.rowCount > 0) {
        console.log(`🛡️ [Auto-Healer] Auto-recovered ${recRes.rowCount} student exam attempts.`);
      }
    } catch (healErr) {
      console.warn('⚠️ [Auto-Healer] Warning in self-healing worker:', healErr.message);
    }
  }, 600000);
}

module.exports = {
  startSweepService
};
