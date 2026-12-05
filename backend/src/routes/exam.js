const express = require('express');
const router = express.Router();
const { db } = require('../firebase');
const { verifyToken } = require('../middleware/auth');
const { getOrSetCache, invalidateCache } = require('../redis');
const { recordBackendOp } = require('../middleware/telemetry');

// In-memory paper duration cache (TTL: 60s) to minimize Firestore reads under heavy load
const paperDurationCache = new Map();

// In-memory heartbeat throttle cache: avoids heavy Firestore transactions on routine 25s pings
const heartbeatThrottleCache = new Map();

// Deterministic pseudo-random number generator for consistent shuffling across app restarts
function createSeededRandom(seedStr) {
  let h = 2166136261 >>> 0;
  const str = String(seedStr || 'default_seed');
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  }
  return function() {
    h += 0x6D2B79F5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleArrayWithRng(array, rng) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 1. Start Exam
router.post('/start-exam', verifyToken, async (req, res) => {
  let { paperId, appVersionCode } = req.body;
  if (!paperId) {
    return res.status(400).json({ error: 'Paper ID is required.' });
  }

  const studentId = req.user.uid;
  const studentName = req.user.name || 'Student';
  const studentEmail = req.user.email || '';
  const studentPrn = req.user.prnNumber || 'N/A';
  const studentDept = req.user.department || 'Unassigned';
  const studentSem = req.user.semester || 'N/A';

  try {
    if (!db) {
      return res.status(500).json({ error: 'Database connection is required to start an exam.' });
    }

    // 0. Hard Server-Side Version Gate for Students (Cached for 15 mins to eliminate redundant reads)
    if (req.user.role === 'student') {
      try {
        const verData = await getOrSetCache('settings:app_version', 900, async () => {
          const verDoc = await db.collection('settings').doc('app_version').get();
          return verDoc.exists ? verDoc.data() : null;
        });

        if (verData) {
          const forceUpdate = Boolean(verData.forceUpdate);
          const minRequired = parseInt(verData.minRequiredVersionCode) || 1;
          const studentVer = parseInt(appVersionCode || req.headers['x-app-version-code']) || 0;

          if (forceUpdate && studentVer < minRequired) {
            const downloadUrl = verData.apkDownloadUrl || 'https://exam.dnyanshree.edu.in/download';
            return res.status(426).json({
              error: `App Update Required: Your app version is outdated (v${studentVer || 'legacy'}). You must update to the latest version to take this exam.`,
              code: 'APP_UPDATE_REQUIRED',
              minRequiredVersionCode: minRequired,
              latestVersionName: verData.latestVersionName || 'Latest',
              apkDownloadUrl: downloadUrl
            });
          }
        }
      } catch (verErr) {
        console.warn('Version check warning:', verErr.message);
      }
    }

    // 1. Fetch Paper details
    const paperDoc = await db.collection('papers').doc(paperId).get();
    if (!paperDoc.exists) {
      return res.status(404).json({ error: 'Exam paper not found.' });
    }
    let paperObj = paperDoc.data();
    recordBackendOp(req, 'read', 'papers', 1).catch(() => {});
    const paperDepartment = paperObj.department;
    let paperTitle = paperObj.title;
    const paperSubject = paperObj.subject || paperObj.title || '';

    // Security Check: Ensure student matches paper department and semester
    if (req.user.role === 'student') {
      const studentDept = req.user.department || '';
      const paperDepts = Array.isArray(paperObj.departments) && paperObj.departments.length > 0
        ? paperObj.departments
        : (paperDepartment ? [paperDepartment] : ['All']);

      const deptMatches = studentDept === 'All' ||
                          paperDepartment === 'All' ||
                          paperDepts.includes('All') ||
                          paperDepts.some(d => d.trim().toLowerCase() === studentDept.trim().toLowerCase()) ||
                          (paperDepartment && paperDepartment.trim().toLowerCase() === studentDept.trim().toLowerCase());

      if (!deptMatches) {
        return res.status(403).json({ error: `Forbidden: This exam belongs to ${paperDepts.join(', ')}, but you are in ${studentDept}.` });
      }
      if (paperObj.semester && req.user.semester && String(paperObj.semester) !== String(req.user.semester) && req.user.semester !== 'All') {
        return res.status(403).json({ error: `Forbidden: This exam is for Semester ${paperObj.semester}, but you are in Semester ${req.user.semester}.` });
      }
    }

const parseScheduleDate = (dateStr) => {
  if (!dateStr) return null;
  let str = String(dateStr).trim();
  if (!str.includes('Z') && !str.includes('+') && !str.match(/-\d\d:\d\d$/) && !str.includes('GMT')) {
    str = str.replace(' ', 'T');
    if (str.length === 16) str += ':00';
    str += '+05:30'; // Default to Indian Standard Time (IST)
  }
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
};

    // Schedule Window Check: Block students from starting outside the configured time window (unless explicitly started by teacher)
    if (req.user.role === 'student' && !paperObj.isStarted) {
      const now = new Date();
      const scheduleStart = parseScheduleDate(paperObj.scheduleStart);
      const scheduleEnd = parseScheduleDate(paperObj.scheduleEnd);
      if (scheduleStart && now < scheduleStart) {
        const formattedStart = scheduleStart.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
        return res.status(403).json({
          error: `Exam has not started yet. It is scheduled to open on ${formattedStart}. Please wait.`,
          scheduleStart: paperObj.scheduleStart,
          scheduleEnd: paperObj.scheduleEnd || null
        });
      }
      if (scheduleEnd && now > scheduleEnd) {
        const formattedEnd = scheduleEnd.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
        return res.status(403).json({
          error: `Exam window has closed. This exam ended on ${formattedEnd}.`,
          scheduleStart: paperObj.scheduleStart || null,
          scheduleEnd: paperObj.scheduleEnd
        });
      }
    }

    // 2. Load Warning Threshold and Duration (Cached for 10 mins)
    let defaultDurationSeconds = paperObj.durationMinutes ? (parseInt(paperObj.durationMinutes) * 60) : null;
    let warningThreshold = 3;

    const configData = await getOrSetCache('settings:config', 600, async () => {
      const configDoc = await db.collection('settings').doc('config').get();
      return configDoc.exists ? configDoc.data() : {};
    });

    if (configData) {
      if (!defaultDurationSeconds) {
        const durationMin = configData.defaultDuration || 45;
        defaultDurationSeconds = durationMin * 60;
      }
      warningThreshold = configData.warningThreshold || 3;
    }
    if (!defaultDurationSeconds) defaultDurationSeconds = 2700;

    // 3. Retrieve all attempts by student to find status/prior warnings and calculate remaining time
    let priorAttempts = [];
    let isBlocked = false;

    const attemptsSnapshot = await db.collection('exam_attempts')
      .where('studentId', '==', studentId)
      .get();
    
    attemptsSnapshot.forEach(doc => {
      priorAttempts.push({ id: doc.id, ...doc.data() });
    });
    recordBackendOp(req, 'read', 'exam_attempts', attemptsSnapshot.size || 1).catch(() => {});

    // Batch pre-fetch all paper metadata for prior attempts to eliminate N+1 Firestore queries
    const paperMetaMap = {};
    if (priorAttempts.length > 0) {
      const uniquePaperIds = [...new Set(priorAttempts.map(a => a.paperId))];
      const paperDataList = await Promise.all(
        uniquePaperIds.map(id => getOrSetCache(`paper_meta:${id}`, 600, async () => {
          const doc = await db.collection('papers').doc(id).get();
          return doc.exists ? doc.data() : null;
        }))
      );
      uniquePaperIds.forEach((id, idx) => {
        const data = paperDataList[idx];
        if (data) {
          paperMetaMap[id] = {
            subject: data.subject || data.title || '',
            examId: data.examId || ''
          };
        }
      });
    }

    const matchesExamGroup = (attPaperId) => {
      const meta = paperMetaMap[attPaperId] || { subject: '', examId: '' };
      if (paperObj.examId) {
        return Boolean(meta.examId && meta.examId === paperObj.examId);
      }
      return attPaperId === paperId;
    };

    // Check if user is currently blocked (failed malpractice or blocked pending review in this exam)
    for (const att of priorAttempts) {
      if (att.status === 'blocked_pending_review' || att.status === 'malpractice_failed') {
        if (matchesExamGroup(att.paperId)) {
          isBlocked = true;
          break;
        }
      }
    }

    if (isBlocked) {
      return res.status(403).json({ error: 'You are blocked from starting exams in this subject due to malpractice infractions.' });
    }

    // Reassignment logic for same-exam soft violation (exited_on_violation)
    let hasSameSubjectSoftViolation = false;
    for (const att of priorAttempts) {
      if (att.status === 'exited_on_violation') {
        if (matchesExamGroup(att.paperId)) {
          hasSameSubjectSoftViolation = true;
          break;
        }
      }
    }

    if (hasSameSubjectSoftViolation) {
      let candidatePapers = [];
      const queryRef = paperObj.examId
        ? db.collection('papers').where('examId', '==', paperObj.examId).where('status', '==', 'published')
        : db.collection('papers').where('__name__', '==', paperId);
      const papersSnapshot = await queryRef.get();
      papersSnapshot.forEach(doc => {
        candidatePapers.push({ id: doc.id, ...doc.data() });
      });

      const usedPaperIds = new Set(priorAttempts.map(att => att.paperId));
      const unusedPapers = candidatePapers.filter(p => !usedPaperIds.has(p.id));

      if (unusedPapers.length > 0) {
        const selectedPaper = unusedPapers[Math.floor(Math.random() * unusedPapers.length)];
        paperId = selectedPaper.id;
        paperTitle = selectedPaper.title;
        paperObj = selectedPaper;
        console.log(`🔁 Reassigning student ${studentId} to new paper set ${paperId} after violation.`);
      } else {
        console.log(`🔁 No unused papers remaining. Student ${studentId} is resuming current paper ${paperId}.`);
      }
    } else {
      // First-time attempt for this exam: Randomly assign an unused paper set from published sets if multiple exist
      const existingSameSubjectAttempt = priorAttempts.find(att => {
        return matchesExamGroup(att.paperId) && att.status === 'started';
      });

      if (!existingSameSubjectAttempt) {
        let candidatePapers = [];
        const queryRef = paperObj.examId
          ? db.collection('papers').where('examId', '==', paperObj.examId).where('status', '==', 'published')
          : db.collection('papers').where('__name__', '==', paperId);
        
        const papersSnapshot = await queryRef.get();
        papersSnapshot.forEach(doc => {
          const d = doc.data();
          if (d.isVisible !== false && !d.isHidden) {
            candidatePapers.push({ id: doc.id, ...d });
          }
        });

        const usedPaperIds = new Set(priorAttempts.map(att => att.paperId));
        const unusedPapers = candidatePapers.filter(p => !usedPaperIds.has(p.id));

        if (unusedPapers.length > 0) {
          const selectedPaper = unusedPapers[Math.floor(Math.random() * unusedPapers.length)];
          paperId = selectedPaper.id;
          paperTitle = selectedPaper.title;
          paperObj = selectedPaper;
          console.log(`🎲 Randomly assigned student ${studentId} to paper set "${paperTitle}" (${paperId})`);
        }
      }
    }

    // Recompute attemptId using final (possibly randomized/reassigned) paperId
    const attemptId = `${studentId}_${paperId}`;

    // 4. Calculate total elapsed time across prior attempts in this subject
    let totalPriorElapsed = 0;
    let customOverrideSeconds = 0;
    let subjectWarningsCount = 0;

    for (const att of priorAttempts) {
      const isTargetExam = matchesExamGroup(att.paperId);

      if (isTargetExam) {
        subjectWarningsCount += att.warnings || 0;
      }

      if (att.paperId !== paperId) {
        if (isTargetExam) {
          totalPriorElapsed += att.elapsedTime || 0;
          if (att.status === 'exited_on_violation' && att.overrideTimeSeconds > 0) {
            customOverrideSeconds = Math.max(customOverrideSeconds, att.overrideTimeSeconds);
          }
        }
      } else {
        if (att.overrideTimeSeconds > 0) {
          customOverrideSeconds = att.overrideTimeSeconds;
        }
      }
    }

    // Strongly consistent direct document check for custom override time
    const attemptDoc = await db.collection('exam_attempts').doc(attemptId).get();
    if (attemptDoc.exists) {
      const attData = attemptDoc.data();
      if (attData.overrideTimeSeconds > 0) {
        customOverrideSeconds = attData.overrideTimeSeconds;
      }
    }

    // Time Left = default duration - prior elapsed time
    let calculatedTimeLeft = defaultDurationSeconds - totalPriorElapsed;
    if (customOverrideSeconds > 0) {
      calculatedTimeLeft = customOverrideSeconds;
    }
    
    // Ensure a minimum 10 seconds fallback
    calculatedTimeLeft = Math.max(10, calculatedTimeLeft);

    // 5. Create / Update the attempt document
    const attemptData = {
      studentId,
      studentName,
      studentEmail,
      prnNumber: studentPrn,
      department: studentDept,
      semester: studentSem,
      paperId,
      answers: {},
      status: 'started',
      elapsedTime: 0,
      startedAt: new Date().toISOString(),
      warnings: 0,
      overrideTimeSeconds: calculatedTimeLeft
    };

    // Terminate any other active/exited attempts for other papers in the same exam pool
    const batch = db.batch();
    let terminatedCount = 0;
    for (const att of priorAttempts) {
      if (att.paperId !== paperId) {
        if (matchesExamGroup(att.paperId) && (att.status === 'started' || att.status === 'exited_on_violation')) {
          const oldAttemptRef = db.collection('exam_attempts').doc(att.id);
          const attStartedAt = att.startedAt ? new Date(att.startedAt).getTime() : Date.now();
          const sinceLastStart = att.status === 'started' ? Math.min(15, Math.max(0, Math.round((Date.now() - attStartedAt) / 1000))) : 0;
          const finalElapsed = (att.elapsedTime || 0) + sinceLastStart;
          batch.update(oldAttemptRef, {
            status: 'terminated_reassigned',
            elapsedTime: finalElapsed,
            overrideTimeSeconds: 0,
            submittedAt: new Date().toISOString()
          });
          terminatedCount++;
        }
      }
    }
    if (terminatedCount > 0) {
      await batch.commit();
    }

    await db.runTransaction(async (transaction) => {
      const attemptRef = db.collection('exam_attempts').doc(attemptId);
      const attemptDocSnap = await transaction.get(attemptRef);
      if (attemptDocSnap.exists) {
        const data = attemptDocSnap.data();
        if (data.status === 'submitted') {
          throw new Error('You have already submitted this exam.');
        }
        transaction.update(attemptRef, {
          status: 'started',
          startedAt: new Date().toISOString(),
          overrideTimeSeconds: calculatedTimeLeft
        });
      } else {
        transaction.set(attemptRef, attemptData);
      }
    });

    let questionsList = [];
    const qSnap = await db.collection('questions').where('paperId', '==', paperId).get();
    qSnap.forEach(doc => {
      questionsList.push({ id: doc.id, ...doc.data() });
    });

    // 1. Deterministically shuffle questions for this student attempt
    const rng = createSeededRandom(attemptId);
    const shuffledQuestions = shuffleArrayWithRng(questionsList, rng);

    // 2. Deterministically shuffle options per question, attaching originalIndex for accurate grading
    const publicQuestions = shuffledQuestions.map((q, qIdx) => {
      const qCopy = { ...q };
      delete qCopy.correctOptionIndex;
      qCopy.marks = Number(q.marks) > 0 ? Number(q.marks) : 1;

      if (Array.isArray(q.options) && q.options.length > 0) {
        const optionsWithOrig = q.options.map((opt, origIdx) => ({
          ...opt,
          originalIndex: origIdx
        }));
        const qRng = createSeededRandom(`${attemptId}_q_${q.id || qIdx}`);
        qCopy.options = shuffleArrayWithRng(optionsWithOrig, qRng);
      }
      return qCopy;
    });

    const paperPassingPercentage = Number(paperObj.passingPercentage) > 0 ? Number(paperObj.passingPercentage) : 40;

    res.json({
      message: 'Exam session started',
      sessionId: attemptId,
      paperId,
      remainingTimeSeconds: calculatedTimeLeft,
      warningsCount: subjectWarningsCount,
      passingPercentage: paperPassingPercentage,
      paper: {
        title: paperTitle,
        department: paperDepartment,
        passingPercentage: paperPassingPercentage
      },
      questions: publicQuestions
    });
  } catch (error) {
    console.error('Error in /start-exam:', error);
    if (error.message === 'You have already submitted this exam.') {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: 'Failed to start exam session: ' + error.message });
  }
});

// 2. Submit Answer
router.post('/submit-answer', verifyToken, async (req, res) => {
  const { paperId, questionId, selectedOptionIndex } = req.body;
  if (!paperId || !questionId || selectedOptionIndex === undefined) {
    return res.status(400).json({ error: 'Paper ID, question ID, and selected option index are required.' });
  }

  const parsedOptionIndex = Number(selectedOptionIndex);
  if (!Number.isInteger(parsedOptionIndex) || parsedOptionIndex < -1 || parsedOptionIndex > 20) {
    return res.status(400).json({ error: 'Invalid selected option index: must be an integer.' });
  }

  const studentId = req.user.uid;
  const attemptId = `${studentId}_${paperId}`;

  try {
    if (!db) {
      return res.status(500).json({ error: 'Database not connected' });
    }

    await db.runTransaction(async (transaction) => {
      const attemptRef = db.collection('exam_attempts').doc(attemptId);
      const attemptDoc = await transaction.get(attemptRef);
      if (!attemptDoc.exists) {
        throw new Error('Active exam attempt not found.');
      }
      const attempt = attemptDoc.data();
      if (attempt.status !== 'started') {
        throw new Error(`Cannot submit answer. Exam session status is currently: ${attempt.status}`);
      }

      const paperDoc = await transaction.get(db.collection('papers').doc(paperId));
      let paperDuration = 2700;
      if (paperDoc.exists && paperDoc.data().durationMinutes) {
        paperDuration = parseInt(paperDoc.data().durationMinutes) * 60;
      }

      const answers = attempt.answers || {};
      answers[questionId] = parsedOptionIndex;

      const startedAt = new Date(attempt.startedAt).getTime();
      const now = Date.now();
      const sessionElapsed = Math.round((now - startedAt) / 1000);
      const newElapsedTime = (attempt.elapsedTime || 0) + sessionElapsed;
      const currentLimit = attempt.overrideTimeSeconds > 0 ? attempt.overrideTimeSeconds : paperDuration;
      const remaining = Math.max(0, currentLimit - sessionElapsed);

      transaction.update(attemptRef, {
        answers,
        startedAt: new Date().toISOString(),
        elapsedTime: newElapsedTime,
        overrideTimeSeconds: remaining
      });
    });

    res.json({
      message: 'Answer recorded authoritatively',
      sessionId: attemptId,
      questionId
    });
  } catch (error) {
    console.error('Error in /submit-answer:', error);
    if (error.message.includes('not found') || error.message.includes('Cannot submit answer')) {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: 'Failed to record answer: ' + error.message });
  }
});

// 2.5. Batch Sync Answers (Offline Resilience & Queue Replay)
router.post('/sync-batch-answers', verifyToken, async (req, res) => {
  const { paperId, answers } = req.body;
  if (!paperId || !Array.isArray(answers)) {
    return res.status(400).json({ error: 'Paper ID and answers array are required.' });
  }

  const studentId = req.user.uid;
  const attemptId = `${studentId}_${paperId}`;

  try {
    if (!db) {
      return res.status(500).json({ error: 'Database not connected' });
    }

    let syncedCount = 0;
    let returnRemaining = 0;

    await db.runTransaction(async (transaction) => {
      const attemptRef = db.collection('exam_attempts').doc(attemptId);
      const attemptDoc = await transaction.get(attemptRef);
      if (!attemptDoc.exists) {
        throw new Error('Active exam attempt not found.');
      }
      const attempt = attemptDoc.data();
      if (attempt.status !== 'started') {
        throw new Error(`Cannot sync answers. Exam session status is currently: ${attempt.status}`);
      }

      const paperDoc = await transaction.get(db.collection('papers').doc(paperId));
      let paperDuration = 2700;
      if (paperDoc.exists && paperDoc.data().durationMinutes) {
        paperDuration = parseInt(paperDoc.data().durationMinutes) * 60;
      }

      const existingAnswers = attempt.answers || {};
      answers.forEach(item => {
        if (item.questionId && item.selectedOptionIndex !== undefined) {
          existingAnswers[item.questionId] = item.selectedOptionIndex;
          syncedCount++;
        }
      });

      const startedAt = new Date(attempt.startedAt).getTime();
      const now = Date.now();
      const sessionElapsed = Math.round((now - startedAt) / 1000);
      const newElapsedTime = (attempt.elapsedTime || 0) + sessionElapsed;
      const currentLimit = attempt.overrideTimeSeconds > 0 ? attempt.overrideTimeSeconds : paperDuration;
      const remaining = Math.max(0, currentLimit - sessionElapsed);
      returnRemaining = remaining;

      transaction.update(attemptRef, {
        answers: existingAnswers,
        startedAt: new Date().toISOString(),
        elapsedTime: newElapsedTime,
        overrideTimeSeconds: remaining,
        lastSyncAt: new Date().toISOString(),
        pendingSyncCount: 0
      });
    });

    res.json({
      message: 'Batch answers synced successfully',
      sessionId: attemptId,
      syncedCount,
      remainingTimeSeconds: returnRemaining
    });
  } catch (error) {
    console.error('Error in /sync-batch-answers:', error);
    if (error.message.includes('not found') || error.message.includes('Cannot sync answers')) {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: 'Failed to sync answers: ' + error.message });
  }
});

// Ping Endpoint for Latency Measurement
router.get('/ping', (req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

// 3. Heartbeat (with Network Telemetry)
router.post('/heartbeat', verifyToken, async (req, res) => {
  const { paperId, pendingSyncCount, networkLatencyMs } = req.body;
  if (!paperId) {
    return res.status(400).json({ error: 'Paper ID is required.' });
  }

  const studentId = req.user.uid;
  const attemptId = `${studentId}_${paperId}`;

  try {
    if (!db) {
      return res.status(500).json({ error: 'Database not connected' });
    }

    let returnStatus = 'started';
    let returnRemaining = 0;
    const now = Date.now();

    // Fast in-memory resolution for active students (bypasses heavy Firestore locks & read fees)
    const cachedSession = heartbeatThrottleCache.get(attemptId);
    if (cachedSession && cachedSession.status === 'started') {
      const sessionElapsed = Math.round((now - cachedSession.startedAtMs) / 1000);
      const currentLimit = cachedSession.overrideTimeSeconds > 0 ? cachedSession.overrideTimeSeconds : cachedSession.paperDuration;
      const finalRemainingSeconds = Math.max(0, currentLimit - sessionElapsed);
      const HEARTBEAT_GRACE_SECONDS = 300;

      // Keep live telemetry in Node memory
      cachedSession.lastHeartbeatAt = new Date().toISOString();
      if (networkLatencyMs !== undefined) cachedSession.latencyMs = networkLatencyMs;
      if (pendingSyncCount !== undefined) cachedSession.pendingSyncCount = pendingSyncCount;

      // Throttle database commits: only write to Firestore every 3 minutes unless time has expired
      if (finalRemainingSeconds > -HEARTBEAT_GRACE_SECONDS && (now - cachedSession.lastWriteAt < 180000)) {
        return res.json({
          status: 'started',
          remainingTimeSeconds: finalRemainingSeconds
        });
      }
    }

    await db.runTransaction(async (transaction) => {
      const attemptRef = db.collection('exam_attempts').doc(attemptId);
      const attemptDoc = await transaction.get(attemptRef);
      if (!attemptDoc.exists) {
        throw new Error('Active exam attempt not found.');
      }
      const attempt = attemptDoc.data();
      if (attempt.status !== 'started') {
        returnStatus = attempt.status;
        returnRemaining = 0;
        heartbeatThrottleCache.delete(attemptId);
        return;
      }

      // Read duration from in-memory cache if fresh (TTL: 60s), otherwise read and cache
      let paperDuration = 2700;
      const cached = paperDurationCache.get(paperId);
      if (cached && (Date.now() - cached.cachedAt < 60000)) {
        paperDuration = cached.durationSeconds;
      } else {
        const paperDoc = await transaction.get(db.collection('papers').doc(paperId));
        if (paperDoc.exists && paperDoc.data().durationMinutes) {
          paperDuration = parseInt(paperDoc.data().durationMinutes) * 60;
        }
        paperDurationCache.set(paperId, { durationSeconds: paperDuration, cachedAt: Date.now() });
      }

      const startedAt = new Date(attempt.startedAt).getTime();
      const sessionElapsed = Math.round((now - startedAt) / 1000);
      const currentLimit = attempt.overrideTimeSeconds > 0 ? attempt.overrideTimeSeconds : paperDuration;
      const finalRemainingSeconds = Math.max(0, currentLimit - sessionElapsed);

      const telemetryUpdate = {
        lastHeartbeatAt: new Date().toISOString(),
        networkStatus: (networkLatencyMs !== undefined && networkLatencyMs > 400) ? 'degraded' : 'online',
        ...(networkLatencyMs !== undefined ? { latencyMs: networkLatencyMs } : {}),
        ...(pendingSyncCount !== undefined ? { pendingSyncCount } : {})
      };

      // Grace period (300s / 5 mins): Allow the student's mobile app countdown to hit 0
      // and cleanly invoke submitExam() with local answer flushing, rather than cutting them off abruptly.
      const HEARTBEAT_GRACE_SECONDS = 300;

      if (finalRemainingSeconds <= -HEARTBEAT_GRACE_SECONDS) {
        // Calculate score from answers so forced submission is never recorded with 0/undefined
        let score = 0;
        let totalMarks = 0;
        let totalQuestions = 0;

        try {
          const qSnap = await db.collection('questions').where('paperId', '==', paperId).get();
          const studentAnswers = attempt.answers || {};
          totalQuestions = qSnap.size;

          qSnap.forEach(qDoc => {
            const q = qDoc.data();
            const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
            totalMarks += qMarks;
            const ans = studentAnswers[qDoc.id];
            if (ans !== undefined && ans === q.correctOptionIndex) {
              score += qMarks;
            }
          });
          score = Math.round((score + Number.EPSILON) * 100) / 100;
          totalMarks = Math.round((totalMarks + Number.EPSILON) * 100) / 100;
        } catch (calcErr) {
          console.error(`Failed to calculate score during heartbeat auto-submit for ${attemptId}:`, calcErr.message);
        }

        transaction.update(attemptRef, {
          ...telemetryUpdate,
          status: 'submitted',
          elapsedTime: (attempt.elapsedTime || 0) + currentLimit,
          overrideTimeSeconds: 0,
          submittedAt: new Date().toISOString(),
          score,
          totalMarks,
          totalQuestions
        });
        returnStatus = 'submitted';
        returnRemaining = 0;
        heartbeatThrottleCache.delete(attemptId);
      } else {
        transaction.update(attemptRef, {
          ...telemetryUpdate,
          startedAt: attempt.startedAt || new Date().toISOString(),
          elapsedTime: (attempt.elapsedTime || 0) + sessionElapsed,
          overrideTimeSeconds: Math.max(0, finalRemainingSeconds)
        });
        returnStatus = 'started';
        returnRemaining = Math.max(0, finalRemainingSeconds);
        heartbeatThrottleCache.set(attemptId, {
          status: 'started',
          startedAtMs: startedAt,
          paperDuration,
          overrideTimeSeconds: attempt.overrideTimeSeconds || 0,
          lastWriteAt: now
        });
      }
    });

    res.json({
      status: returnStatus,
      remainingTimeSeconds: returnRemaining
    });
  } catch (error) {
    console.error('Error in /heartbeat:', error);
    if (error.message.includes('not found')) {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: 'Heartbeat processing failed: ' + error.message });
  }
});

// 4. Auto-submit Exam
router.post('/auto-submit', verifyToken, async (req, res) => {
  const { paperId } = req.body;
  if (!paperId) {
    return res.status(400).json({ error: 'Paper ID is required.' });
  }

  const studentId = req.user.uid;
  const attemptId = `${studentId}_${paperId}`;

  try {
    if (!db) {
      return res.status(500).json({ error: 'Database not connected' });
    }

    const attemptDoc = await db.collection('exam_attempts').doc(attemptId).get();
    if (!attemptDoc.exists) {
      return res.status(404).json({ error: 'Active exam attempt not found.' });
    }
    const attempt = attemptDoc.data();

    // Fetch paper document for passing percentage
    let passingPercentage = 40;
    try {
      const pDoc = await db.collection('papers').doc(paperId).get();
      if (pDoc.exists && Number(pDoc.data().passingPercentage) > 0) {
        passingPercentage = Number(pDoc.data().passingPercentage);
      }
    } catch (_) {}

    if (attempt.status === 'submitted') {
      let questionsList = [];
      const qSnap = await db.collection('questions').where('paperId', '==', paperId).get();
      qSnap.forEach(doc => {
        questionsList.push({ id: doc.id, ...doc.data() });
      });

      let score = 0;
      let totalMarks = 0;
      const studentAnswers = attempt.answers || {};
      questionsList.forEach(q => {
        const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
        totalMarks += qMarks;
        const ans = studentAnswers[q.id];
        if (ans !== undefined && ans === q.correctOptionIndex) {
          score += qMarks;
        }
      });
      score = Math.round((score + Number.EPSILON) * 100) / 100;
      totalMarks = Math.round((totalMarks + Number.EPSILON) * 100) / 100;

      if (attempt.score === undefined || attempt.totalMarks === undefined || attempt.totalQuestions === undefined) {
        db.collection('exam_attempts').doc(attemptId).update({
          score,
          totalMarks,
          totalQuestions: questionsList.length,
          passingPercentage
        }).catch(err => console.warn('Could not backfill score to Firestore:', err.message));
      }

      return res.json({
        message: 'Exam already submitted',
        sessionId: attemptId,
        score,
        totalMarks,
        total: totalMarks,
        totalQuestions: questionsList.length,
        passingPercentage
      });
    }

    if (attempt.status !== 'started') {
      return res.status(400).json({ error: 'Cannot submit. Exam session is not in started status.' });
    }

    const startedAt = new Date(attempt.startedAt).getTime();
    const now = Date.now();
    const sessionElapsed = Math.round((now - startedAt) / 1000);
    const finalElapsedTime = (attempt.elapsedTime || 0) + sessionElapsed;

    // Calculate score
    let questionsList = [];
    const qSnap = await db.collection('questions').where('paperId', '==', paperId).get();
    qSnap.forEach(doc => {
      questionsList.push({ id: doc.id, ...doc.data() });
    });

    let score = 0;
    let totalMarks = 0;
    const studentAnswers = attempt.answers || {};
    questionsList.forEach(q => {
      const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
      totalMarks += qMarks;
      const ans = studentAnswers[q.id];
      if (ans !== undefined && ans === q.correctOptionIndex) {
        score += qMarks;
      }
    });
    score = Math.round((score + Number.EPSILON) * 100) / 100;
    totalMarks = Math.round((totalMarks + Number.EPSILON) * 100) / 100;
    const total = questionsList.length;

    await db.collection('exam_attempts').doc(attemptId).update({
      status: 'submitted',
      elapsedTime: finalElapsedTime,
      overrideTimeSeconds: 0,
      submittedAt: new Date().toISOString(),
      score,
      totalMarks,
      totalQuestions: total,
      passingPercentage
    });

    heartbeatThrottleCache.delete(attemptId);

    res.json({
      message: 'Exam submitted successfully',
      sessionId: attemptId,
      score,
      totalMarks,
      total: totalMarks,
      totalQuestions: total,
      passingPercentage
    });
  } catch (error) {
    console.error('Error in /auto-submit:', error);
    res.status(500).json({ error: 'Failed to submit exam: ' + error.message });
  }
});

// 5. Get Student Results
router.get('/student/results', verifyToken, async (req, res) => {
  const studentId = req.user.uid;
  
  try {
    if (!db) {
      return res.status(500).json({ error: 'Database not connected' });
    }

    const snapshot = await db.collection('exam_attempts')
      .where('studentId', '==', studentId)
      .where('status', '==', 'submitted')
      .get();
      
    let results = [];
    
    // Process each attempt sequentially to fetch related data
    for (const doc of snapshot.docs) {
      const attempt = doc.data();
      
      // Fetch paper details
      let paperTitle = 'Unknown Paper';
      let subject = 'Unknown Subject';
      let department = attempt.department || 'Unassigned';
      let semester = attempt.semester || 'N/A';
      let passingPercentage = 40;
      
      const paperData = await getOrSetCache(`paper_meta:${attempt.paperId}`, 600, async () => {
        const pDoc = await db.collection('papers').doc(attempt.paperId).get();
        return pDoc.exists ? pDoc.data() : null;
      });
      if (paperData) {
        paperTitle = paperData.title || 'Unknown Paper';
        subject = paperData.subject || paperData.title || 'Unknown Subject';
        if (paperData.department) department = paperData.department;
        if (paperData.semester) semester = paperData.semester;
        if (Number(paperData.passingPercentage) > 0) passingPercentage = Number(paperData.passingPercentage);

        if (paperData.examId) {
          try {
            const examData = await getOrSetCache(`exam_meta:${paperData.examId}`, 600, async () => {
              const eDoc = await db.collection('exams').doc(paperData.examId).get();
              return eDoc.exists ? eDoc.data() : null;
            });
            if (examData && examData.name) {
              paperTitle = examData.name;
            }
          } catch (e) {}
        }
      }
      
      let score = 0;
      let totalMarks = 0;
      let totalQuestions = 0;
      
      if (attempt.score !== undefined && attempt.totalMarks !== undefined) {
        score = attempt.score;
        totalMarks = attempt.totalMarks;
        totalQuestions = attempt.totalQuestions || 0;
      } else {
        // Recalculate if not persisted
        const qSnap = await db.collection('questions').where('paperId', '==', attempt.paperId).get();
        totalQuestions = qSnap.size;
        
        const studentAnswers = attempt.answers || {};
        qSnap.forEach(qDoc => {
          const qData = qDoc.data();
          const qMarks = Number(qData.marks) > 0 ? Number(qData.marks) : 1;
          totalMarks += qMarks;
          const ans = studentAnswers[qDoc.id];
          if (ans !== undefined && ans === qData.correctOptionIndex) {
            score += qMarks;
          }
        });
        score = Math.round((score + Number.EPSILON) * 100) / 100;
        totalMarks = Math.round((totalMarks + Number.EPSILON) * 100) / 100;
      }
      
      let percentage = 0;
      if (totalMarks > 0) {
        percentage = Math.round(((score / totalMarks) * 100 + Number.EPSILON) * 100) / 100;
      } else if (totalQuestions > 0) {
        percentage = Math.round(((score / totalQuestions) * 100 + Number.EPSILON) * 100) / 100;
      }
      
      results.push({
        paperId: attempt.paperId,
        paperTitle,
        subject,
        department,
        semester,
        score,
        totalMarks,
        totalQuestions,
        percentage,
        passingPercentage,
        submittedAt: attempt.submittedAt,
        elapsedTime: attempt.elapsedTime,
        warnings: attempt.warnings || 0
      });
    }
    
    // Sort by submittedAt descending
    results.sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
    
    res.json({ results });
  } catch (error) {
    console.error('Error fetching student results:', error);
    res.status(500).json({ error: 'Failed to fetch results: ' + error.message });
  }
});

module.exports = router;
