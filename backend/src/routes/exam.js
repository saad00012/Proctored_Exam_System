const express = require('express');
const router = express.Router();
const { pool, mapPaperRow, mapExamRow, mapQuestionRow, mapAttemptRow } = require('../pgDb');
const { verifyToken } = require('../middleware/auth');
const { getOrSetCache, publishLiveEvent } = require('../redis');

// In-memory paper duration cache (TTL: 60s)
const paperDurationCache = new Map();

// In-memory heartbeat throttle cache: avoids heavy DB writes on routine 25s pings
const heartbeatThrottleCache = new Map();

function createSeededRandom(seedStr) {
  let h = 2166136261 >>> 0;
  const str = String(seedStr || 'default_seed');
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  }
  return function () {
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

const parseScheduleDate = (dateStr) => {
  if (!dateStr) return null;
  let str = String(dateStr).trim();
  if (!str.includes('Z') && !str.includes('+') && !str.match(/-\d\d:\d\d$/) && !str.includes('GMT')) {
    str = str.replace(' ', 'T');
    if (str.length === 16) str += ':00';
    str += '+05:30';
  }
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
};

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
    // 0. Hard Server-Side Version Gate for Students (Cached 15 mins in Valkey)
    if (req.user.role === 'student') {
      try {
        const verData = await getOrSetCache('settings:app_version', 900, async () => {
          const vRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['app_version']);
          return vRes.rows.length > 0 ? vRes.rows[0].raw_data : null;
        });

        if (verData) {
          const forceUpdate = Boolean(verData.forceUpdate);
          const minRequired = parseInt(verData.minRequiredVersionCode, 10) || 1;
          const studentVer = parseInt(appVersionCode || req.headers['x-app-version-code'], 10) || 0;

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
    const pRes = await pool.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [paperId]);
    if (pRes.rows.length === 0) {
      return res.status(404).json({ error: 'Exam paper not found.' });
    }
    let paperObj = mapPaperRow(pRes.rows[0]);
    const paperDepartment = paperObj.department;
    let paperTitle = paperObj.title;
    const paperSubject = paperObj.subject || paperObj.title || '';

    // Security Check: Ensure student matches paper department and semester
    if (req.user.role === 'student') {
      const sDept = req.user.department || '';
      const paperDepts = Array.isArray(paperObj.departments) && paperObj.departments.length > 0
        ? paperObj.departments
        : (paperDepartment ? [paperDepartment] : ['All']);

      const deptMatches = sDept === 'All' ||
                          paperDepartment === 'All' ||
                          paperDepts.includes('All') ||
                          paperDepts.some(d => d.trim().toLowerCase() === sDept.trim().toLowerCase()) ||
                          (paperDepartment && paperDepartment.trim().toLowerCase() === sDept.trim().toLowerCase());

      if (!deptMatches) {
        return res.status(403).json({ error: `Forbidden: This exam belongs to ${paperDepts.join(', ')}, but you are in ${sDept}.` });
      }
      if (paperObj.semester && req.user.semester && String(paperObj.semester) !== String(req.user.semester) && req.user.semester !== 'All') {
        return res.status(403).json({ error: `Forbidden: This exam is for Semester ${paperObj.semester}, but you are in Semester ${req.user.semester}.` });
      }
    }

    // Schedule Window Check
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

    // 2. Load Warning Threshold and Duration (Cached 10 mins)
    let defaultDurationSeconds = paperObj.durationMinutes ? (parseInt(paperObj.durationMinutes, 10) * 60) : null;
    let warningThreshold = 3;

    const configData = await getOrSetCache('settings:config', 600, async () => {
      const cRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['config']);
      return cRes.rows.length > 0 ? cRes.rows[0].raw_data : {};
    });

    if (configData) {
      if (!defaultDurationSeconds) {
        const durationMin = configData.defaultDuration || 45;
        defaultDurationSeconds = durationMin * 60;
      }
      warningThreshold = configData.warningThreshold || 3;
    }
    if (!defaultDurationSeconds) defaultDurationSeconds = 2700;

    // 3. Retrieve all attempts by student
    const attRes = await pool.query('SELECT * FROM public.exam_attempts WHERE student_id = $1', [studentId]);
    const priorAttempts = attRes.rows.map(mapAttemptRow);

    // Batch pre-fetch all paper metadata for prior attempts
    const paperMetaMap = {};
    if (priorAttempts.length > 0) {
      const uniquePaperIds = [...new Set(priorAttempts.map(a => a.paperId).filter(Boolean))];
      const paperDataList = await Promise.all(
        uniquePaperIds.map(id => getOrSetCache(`paper_meta:${id}`, 600, async () => {
          const resP = await pool.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [id]);
          return resP.rows.length > 0 ? mapPaperRow(resP.rows[0]) : null;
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

    let isBlocked = false;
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

    let hasSameSubjectSoftViolation = false;
    for (const att of priorAttempts) {
      if (att.status === 'exited_on_violation' && matchesExamGroup(att.paperId)) {
        hasSameSubjectSoftViolation = true;
        break;
      }
    }

    if (hasSameSubjectSoftViolation) {
      let candidatePapers = [];
      if (paperObj.examId) {
        const cpRes = await pool.query("SELECT * FROM public.papers WHERE exam_id = $1 AND status = 'published'", [paperObj.examId]);
        candidatePapers = cpRes.rows.map(mapPaperRow);
      } else {
        candidatePapers = [paperObj];
      }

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
      const existingSameSubjectAttempt = priorAttempts.find(att => matchesExamGroup(att.paperId) && att.status === 'started');
      if (!existingSameSubjectAttempt) {
        let candidatePapers = [];
        if (paperObj.examId) {
          const cpRes = await pool.query(
            "SELECT * FROM public.papers WHERE exam_id = $1 AND status = 'published' AND is_visible IS NOT FALSE AND is_hidden IS NOT TRUE",
            [paperObj.examId]
          );
          candidatePapers = cpRes.rows.map(mapPaperRow);
        } else if (paperObj.isVisible !== false && !paperObj.isHidden) {
          candidatePapers = [paperObj];
        }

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

    const attemptId = `${studentId}_${paperId}`;

    // 4. Calculate total elapsed time across prior attempts in this subject
    let totalPriorElapsed = 0;
    let customOverrideSeconds = 0;
    let subjectWarningsCount = 0;

    for (const att of priorAttempts) {
      const isTargetExam = matchesExamGroup(att.paperId);
      if (isTargetExam) subjectWarningsCount += att.warnings || 0;

      if (att.paperId !== paperId) {
        if (isTargetExam) {
          totalPriorElapsed += att.elapsedTime || 0;
          if (att.status === 'exited_on_violation' && att.overrideTimeSeconds > 0) {
            customOverrideSeconds = Math.max(customOverrideSeconds, att.overrideTimeSeconds);
          }
        }
      } else if (att.overrideTimeSeconds > 0) {
        customOverrideSeconds = att.overrideTimeSeconds;
      }
    }

    const directAttRes = await pool.query('SELECT override_time_seconds FROM public.exam_attempts WHERE id = $1 LIMIT 1', [attemptId]);
    if (directAttRes.rows.length > 0 && directAttRes.rows[0].override_time_seconds > 0) {
      customOverrideSeconds = directAttRes.rows[0].override_time_seconds;
    }

    let calculatedTimeLeft = defaultDurationSeconds - totalPriorElapsed;
    if (customOverrideSeconds > 0) {
      calculatedTimeLeft = customOverrideSeconds;
    }
    calculatedTimeLeft = Math.max(10, calculatedTimeLeft);

    const startedAtIso = new Date().toISOString();

    // Terminate any other active/exited attempts for other papers in same exam pool
    for (const att of priorAttempts) {
      if (att.paperId !== paperId && matchesExamGroup(att.paperId) && (att.status === 'started' || att.status === 'exited_on_violation')) {
        const attStartedAt = att.startedAt ? new Date(att.startedAt).getTime() : Date.now();
        const sinceLastStart = att.status === 'started' ? Math.min(15, Math.max(0, Math.round((Date.now() - attStartedAt) / 1000))) : 0;
        const finalElapsed = (att.elapsedTime || 0) + sinceLastStart;
        await pool.query(
          `UPDATE public.exam_attempts
           SET status = 'terminated_reassigned', elapsed_time = $2, override_time_seconds = 0, submitted_at = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [att.id, finalElapsed]
        );
      }
    }

    // 5. Atomic Create / Update attempt in PostgreSQL transaction
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existingRes = await client.query('SELECT status FROM public.exam_attempts WHERE id = $1 FOR UPDATE', [attemptId]);
      if (existingRes.rows.length > 0) {
        if (existingRes.rows[0].status === 'submitted') {
          throw new Error('You have already submitted this exam.');
        }
        await client.query(
          `UPDATE public.exam_attempts
           SET status = 'started', started_at = $2, override_time_seconds = $3, updated_at = NOW()
           WHERE id = $1`,
          [attemptId, startedAtIso, calculatedTimeLeft]
        );
      } else {
        const rawAttempt = {
          studentId,
          studentName,
          studentEmail,
          prnNumber: studentPrn,
          department: studentDept,
          semester: studentSem,
          examId: paperObj.examId || null,
          paperId,
          answers: {},
          status: 'started',
          elapsedTime: 0,
          startedAt: startedAtIso,
          warnings: 0,
          overrideTimeSeconds: calculatedTimeLeft
        };
        await client.query(
          `INSERT INTO public.exam_attempts (
             id, student_id, student_name, student_email, prn_number, department, semester, exam_id, paper_id,
             status, answers, warnings, elapsed_time, override_time_seconds, started_at, raw_data, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'started', '{}'::jsonb, 0, 0, $10, $11, $12, NOW())`,
          [
            attemptId, studentId, studentName, studentEmail, studentPrn, studentDept, studentSem,
            paperObj.examId || null, paperId, calculatedTimeLeft, startedAtIso, JSON.stringify(rawAttempt)
          ]
        );
      }
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    // Fetch questions (cached 60s in Valkey/memory for fast concurrent starts)
    const questionsList = await getOrSetCache(`paper_questions:${paperId}`, 60, async () => {
      const qRes = await pool.query('SELECT * FROM public.questions WHERE paper_id = $1 ORDER BY order_index ASC, id ASC', [paperId]);
      return qRes.rows.map(mapQuestionRow);
    }) || [];

    const rng = createSeededRandom(attemptId);
    const shuffledQuestions = shuffleArrayWithRng(questionsList, rng);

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
    const currentAttempt = priorAttempts.find(a => a.id === attemptId);

    publishLiveEvent('attempt_update', { attemptId, studentId, paperId, status: 'started' }).catch(() => {});

    res.json({
      message: 'Exam session started',
      sessionId: attemptId,
      paperId,
      studentName,
      warningThreshold,
      deviceAdminBypass: Boolean(currentAttempt?.deviceAdminBypass),
      answers: currentAttempt?.answers || {},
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

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const attRes = await client.query('SELECT * FROM public.exam_attempts WHERE id = $1 FOR UPDATE', [attemptId]);
    if (attRes.rows.length === 0) {
      throw new Error('Active exam attempt not found.');
    }
    const attempt = mapAttemptRow(attRes.rows[0]);
    if (attempt.status !== 'started') {
      throw new Error(`Cannot submit answer. Exam session status is currently: ${attempt.status}`);
    }

    let paperDuration = 2700;
    const pData = await getOrSetCache(`paper_meta:${paperId}`, 600, async () => {
      const pRes = await pool.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [paperId]);
      return pRes.rows.length > 0 ? mapPaperRow(pRes.rows[0]) : null;
    });
    if (pData && pData.durationMinutes) {
      paperDuration = parseInt(pData.durationMinutes, 10) * 60;
    }

    const answers = attempt.answers || {};
    answers[questionId] = parsedOptionIndex;

    const startedAt = new Date(attempt.startedAt).getTime();
    const now = Date.now();
    const sessionElapsed = Math.round((now - startedAt) / 1000);
    const newElapsedTime = (attempt.elapsedTime || 0) + sessionElapsed;
    const currentLimit = attempt.overrideTimeSeconds > 0 ? attempt.overrideTimeSeconds : paperDuration;
    const remaining = Math.max(0, currentLimit - sessionElapsed);

    await client.query(
      `UPDATE public.exam_attempts
       SET answers = $2, started_at = $3, elapsed_time = $4, override_time_seconds = $5, updated_at = NOW()
       WHERE id = $1`,
      [attemptId, JSON.stringify(answers), new Date(now).toISOString(), newElapsedTime, remaining]
    );
    await client.query('COMMIT');

    publishLiveEvent('attempt_update', { attemptId, studentId, paperId, status: 'started' }).catch(() => {});

    res.json({
      message: 'Answer recorded authoritatively',
      sessionId: attemptId,
      questionId
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in /submit-answer:', error);
    if (error.message.includes('not found') || error.message.includes('Cannot submit answer')) {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: 'Failed to record answer: ' + error.message });
  } finally {
    client.release();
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

  const client = await pool.connect();
  try {
    let syncedCount = 0;
    let returnRemaining = 0;

    await client.query('BEGIN');
    const attRes = await client.query('SELECT * FROM public.exam_attempts WHERE id = $1 FOR UPDATE', [attemptId]);
    if (attRes.rows.length === 0) {
      throw new Error('Active exam attempt not found.');
    }
    const attempt = mapAttemptRow(attRes.rows[0]);
    if (attempt.status !== 'started') {
      throw new Error(`Cannot sync answers. Exam session status is currently: ${attempt.status}`);
    }

    let paperDuration = 2700;
    const pData = await getOrSetCache(`paper_meta:${paperId}`, 600, async () => {
      const pRes = await pool.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [paperId]);
      return pRes.rows.length > 0 ? mapPaperRow(pRes.rows[0]) : null;
    });
    if (pData && pData.durationMinutes) {
      paperDuration = parseInt(pData.durationMinutes, 10) * 60;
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

    await client.query(
      `UPDATE public.exam_attempts
       SET answers = $2, started_at = $3, elapsed_time = $4, override_time_seconds = $5, pending_sync_count = 0, updated_at = NOW()
       WHERE id = $1`,
      [attemptId, JSON.stringify(existingAnswers), new Date(now).toISOString(), newElapsedTime, remaining]
    );
    await client.query('COMMIT');

    publishLiveEvent('attempt_update', { attemptId, studentId, paperId, status: 'started' }).catch(() => {});

    res.json({
      message: 'Batch answers synced successfully',
      sessionId: attemptId,
      syncedCount,
      remainingTimeSeconds: returnRemaining
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in /sync-batch-answers:', error);
    if (error.message.includes('not found') || error.message.includes('Cannot sync answers')) {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: 'Failed to sync answers: ' + error.message });
  } finally {
    client.release();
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
    let returnStatus = 'started';
    let returnRemaining = 0;
    const now = Date.now();

    const cachedSession = heartbeatThrottleCache.get(attemptId);
    if (cachedSession && cachedSession.status === 'started') {
      const sessionElapsed = Math.round((now - cachedSession.startedAtMs) / 1000);
      const currentLimit = cachedSession.overrideTimeSeconds > 0 ? cachedSession.overrideTimeSeconds : cachedSession.paperDuration;
      const finalRemainingSeconds = Math.max(0, currentLimit - sessionElapsed);
      const HEARTBEAT_GRACE_SECONDS = 300;

      cachedSession.lastHeartbeatAt = new Date().toISOString();
      if (networkLatencyMs !== undefined) cachedSession.latencyMs = networkLatencyMs;
      if (pendingSyncCount !== undefined) cachedSession.pendingSyncCount = pendingSyncCount;

      if (finalRemainingSeconds > -HEARTBEAT_GRACE_SECONDS && (now - cachedSession.lastWriteAt < 180000)) {
        return res.json({
          status: 'started',
          remainingTimeSeconds: finalRemainingSeconds,
          deviceAdminBypass: Boolean(cachedSession.deviceAdminBypass)
        });
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const attRes = await client.query('SELECT * FROM public.exam_attempts WHERE id = $1 FOR UPDATE', [attemptId]);
      if (attRes.rows.length === 0) {
        throw new Error('Active exam attempt not found.');
      }
      const attempt = mapAttemptRow(attRes.rows[0]);
      if (attempt.status !== 'started') {
        returnStatus = attempt.status;
        returnRemaining = 0;
        heartbeatThrottleCache.delete(attemptId);
        await client.query('COMMIT');
        return res.json({ status: returnStatus, remainingTimeSeconds: returnRemaining });
      }

      let paperDuration = 2700;
      const cached = paperDurationCache.get(paperId);
      if (cached && (Date.now() - cached.cachedAt < 60000)) {
        paperDuration = cached.durationSeconds;
      } else {
        const pRes = await client.query('SELECT duration_minutes FROM public.papers WHERE id = $1 LIMIT 1', [paperId]);
        if (pRes.rows.length > 0 && pRes.rows[0].duration_minutes) {
          paperDuration = parseInt(pRes.rows[0].duration_minutes, 10) * 60;
        }
        paperDurationCache.set(paperId, { durationSeconds: paperDuration, cachedAt: Date.now() });
      }

      const startedAt = new Date(attempt.startedAt).getTime();
      const sessionElapsed = Math.round((now - startedAt) / 1000);
      const currentLimit = attempt.overrideTimeSeconds > 0 ? attempt.overrideTimeSeconds : paperDuration;
      const finalRemainingSeconds = Math.max(0, currentLimit - sessionElapsed);
      const HEARTBEAT_GRACE_SECONDS = 300;
      const beatIso = new Date().toISOString();

      if (finalRemainingSeconds <= -HEARTBEAT_GRACE_SECONDS) {
        let score = 0;
        let totalMarks = 0;
        let totalQuestions = 0;

        try {
          const qRes = await client.query('SELECT id, marks, correct_option_index FROM public.questions WHERE paper_id = $1', [paperId]);
          const studentAnswers = attempt.answers || {};
          totalQuestions = qRes.rows.length;

          qRes.rows.forEach(q => {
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
          console.error(`Failed to calculate score during heartbeat auto-submit for ${attemptId}:`, calcErr.message);
        }

        await client.query(
          `UPDATE public.exam_attempts
           SET status = 'submitted', elapsed_time = $2, override_time_seconds = 0, submitted_at = $3,
               score = $4, total_marks = $5, total_questions = $6, last_heartbeat_at = $3,
               latency_ms = COALESCE($7, latency_ms), pending_sync_count = COALESCE($8, pending_sync_count), updated_at = NOW()
           WHERE id = $1`,
          [
            attemptId,
            (attempt.elapsedTime || 0) + currentLimit,
            beatIso,
            score,
            totalMarks,
            totalQuestions,
            networkLatencyMs !== undefined ? networkLatencyMs : null,
            pendingSyncCount !== undefined ? pendingSyncCount : null
          ]
        );
        returnStatus = 'submitted';
        returnRemaining = 0;
        heartbeatThrottleCache.delete(attemptId);
      } else {
        await client.query(
          `UPDATE public.exam_attempts
           SET started_at = $2, elapsed_time = $3, override_time_seconds = $4, last_heartbeat_at = $5,
               latency_ms = COALESCE($6, latency_ms), pending_sync_count = COALESCE($7, pending_sync_count), updated_at = NOW()
           WHERE id = $1`,
          [
            attemptId,
            attempt.startedAt || beatIso,
            (attempt.elapsedTime || 0) + sessionElapsed,
            Math.max(0, finalRemainingSeconds),
            beatIso,
            networkLatencyMs !== undefined ? networkLatencyMs : null,
            pendingSyncCount !== undefined ? pendingSyncCount : null
          ]
        );
        returnStatus = 'started';
        returnRemaining = Math.max(0, finalRemainingSeconds);
        heartbeatThrottleCache.set(attemptId, {
          status: 'started',
          startedAtMs: startedAt,
          paperDuration,
          overrideTimeSeconds: attempt.overrideTimeSeconds || 0,
          deviceAdminBypass: Boolean(attempt.deviceAdminBypass),
          lastWriteAt: now
        });
      }
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    publishLiveEvent('attempt_update', { attemptId, studentId, paperId, status: returnStatus }).catch(() => {});

    res.json({
      status: returnStatus,
      remainingTimeSeconds: returnRemaining,
      deviceAdminBypass: Boolean(attempt?.deviceAdminBypass)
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
    const attRes = await pool.query('SELECT * FROM public.exam_attempts WHERE id = $1 LIMIT 1', [attemptId]);
    if (attRes.rows.length === 0) {
      return res.status(404).json({ error: 'Active exam attempt not found.' });
    }
    const attempt = mapAttemptRow(attRes.rows[0]);

    let passingPercentage = 40;
    try {
      const pRes = await pool.query('SELECT passing_percentage FROM public.papers WHERE id = $1 LIMIT 1', [paperId]);
      if (pRes.rows.length > 0 && Number(pRes.rows[0].passing_percentage) > 0) {
        passingPercentage = Number(pRes.rows[0].passing_percentage);
      }
    } catch (_) {}

    const qRes = await pool.query('SELECT id, marks, correct_option_index FROM public.questions WHERE paper_id = $1', [paperId]);
    const questionsList = qRes.rows;

    let score = 0;
    let totalMarks = 0;
    const studentAnswers = attempt.answers || {};
    questionsList.forEach(q => {
      const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
      totalMarks += qMarks;
      const ans = studentAnswers[q.id];
      if (ans !== undefined && ans === q.correct_option_index) {
        score += qMarks;
      }
    });
    score = Math.round((score + Number.EPSILON) * 100) / 100;
    totalMarks = Math.round((totalMarks + Number.EPSILON) * 100) / 100;

    if (attempt.status === 'submitted') {
      if (attempt.score === undefined || attempt.totalMarks === undefined || attempt.totalQuestions === undefined) {
        pool.query(
          `UPDATE public.exam_attempts SET score = $2, total_marks = $3, total_questions = $4, passing_percentage = $5, updated_at = NOW() WHERE id = $1`,
          [attemptId, score, totalMarks, questionsList.length, passingPercentage]
        ).catch(() => {});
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

    await pool.query(
      `UPDATE public.exam_attempts
       SET status = 'submitted', elapsed_time = $2, override_time_seconds = 0, submitted_at = NOW(),
           score = $3, total_marks = $4, total_questions = $5, passing_percentage = $6, updated_at = NOW()
       WHERE id = $1`,
      [attemptId, finalElapsedTime, score, totalMarks, questionsList.length, passingPercentage]
    );

    heartbeatThrottleCache.delete(attemptId);
    publishLiveEvent('attempt_update', { attemptId, studentId, paperId, status: 'submitted' }).catch(() => {});

    res.json({
      message: 'Exam submitted successfully',
      sessionId: attemptId,
      score,
      totalMarks,
      total: totalMarks,
      totalQuestions: questionsList.length,
      passingPercentage
    });
  } catch (error) {
    console.error('Error in /auto-submit:', error);
    res.status(500).json({ error: 'Failed to submit exam: ' + error.message });
  }
});

// 5. Get Student Results (Queries both live exam_attempts and archived_attempts!)
router.get('/student/results', verifyToken, async (req, res) => {
  const studentId = req.user.uid;

  try {
    const [liveRes, archRes] = await Promise.all([
      pool.query("SELECT * FROM public.exam_attempts WHERE student_id = $1 AND status = 'submitted'", [studentId]),
      pool.query("SELECT * FROM public.archived_attempts WHERE student_id = $1 AND status = 'submitted'", [studentId])
    ]);

    const seenIds = new Set();
    const combinedAttempts = [];

    liveRes.rows.forEach(r => {
      seenIds.add(r.id);
      combinedAttempts.push(mapAttemptRow(r));
    });
    archRes.rows.forEach(r => {
      if (!seenIds.has(r.attempt_id)) {
        seenIds.add(r.attempt_id);
        combinedAttempts.push({
          id: r.attempt_id,
          studentId: r.student_id,
          paperId: r.paper_id,
          examId: r.exam_id,
          paperTitle: r.paper_title,
          examTitle: r.exam_title,
          department: r.department,
          semester: r.semester,
          score: r.score !== null ? Number(r.score) : undefined,
          totalMarks: r.total_marks !== null ? Number(r.total_marks) : undefined,
          totalQuestions: r.raw_data?.totalQuestions || undefined,
          passingPercentage: r.raw_data?.passingPercentage || undefined,
          submittedAt: r.submitted_at ? new Date(r.submitted_at).toISOString() : null,
          elapsedTime: r.elapsed_time || 0,
          warnings: r.warnings || 0,
          answers: r.answers || {}
        });
      }
    });

    const results = [];
    for (const attempt of combinedAttempts) {
      let paperTitle = attempt.examTitle || attempt.paperTitle || 'Unknown Paper';
      let subject = 'Unknown Subject';
      let department = attempt.department || 'Unassigned';
      let semester = attempt.semester || 'N/A';
      let passingPercentage = attempt.passingPercentage || 40;

      if (attempt.paperId) {
        const paperData = await getOrSetCache(`paper_meta:${attempt.paperId}`, 600, async () => {
          const pRes = await pool.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [attempt.paperId]);
          if (pRes.rows.length > 0) return mapPaperRow(pRes.rows[0]);
          const apRes = await pool.query('SELECT * FROM public.archived_papers WHERE paper_id = $1 LIMIT 1', [attempt.paperId]);
          return apRes.rows.length > 0 ? {
            id: apRes.rows[0].paper_id,
            examId: apRes.rows[0].exam_id,
            title: apRes.rows[0].title,
            subject: apRes.rows[0].subject,
            department: apRes.rows[0].department,
            semester: apRes.rows[0].semester,
            passingPercentage: Number(apRes.rows[0].passing_percentage) || 40
          } : null;
        });

        if (paperData) {
          paperTitle = paperData.title || paperTitle;
          subject = paperData.subject || paperData.title || subject;
          if (paperData.department) department = paperData.department;
          if (paperData.semester) semester = paperData.semester;
          if (Number(paperData.passingPercentage) > 0) passingPercentage = Number(paperData.passingPercentage);

          if (paperData.examId) {
            const examData = await getOrSetCache(`exam_meta:${paperData.examId}`, 600, async () => {
              const eRes = await pool.query('SELECT * FROM public.exams WHERE id = $1 LIMIT 1', [paperData.examId]);
              if (eRes.rows.length > 0) return mapExamRow(eRes.rows[0]);
              const aeRes = await pool.query('SELECT * FROM public.archived_exams WHERE exam_id = $1 LIMIT 1', [paperData.examId]);
              return aeRes.rows.length > 0 ? { name: aeRes.rows[0].title } : null;
            });
            if (examData && examData.name) {
              paperTitle = examData.name;
            }
          }
        }
      }

      let score = 0;
      let totalMarks = 0;
      let totalQuestions = 0;

      if (attempt.score !== undefined && attempt.totalMarks !== undefined) {
        score = attempt.score;
        totalMarks = attempt.totalMarks;
        totalQuestions = attempt.totalQuestions || 0;
      } else if (attempt.paperId) {
        const qRes = await pool.query('SELECT id, marks, correct_option_index FROM public.questions WHERE paper_id = $1', [attempt.paperId]);
        totalQuestions = qRes.rows.length;
        const studentAnswers = attempt.answers || {};
        qRes.rows.forEach(q => {
          const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
          totalMarks += qMarks;
          const ans = studentAnswers[q.id];
          if (ans !== undefined && ans === q.correct_option_index) {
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

    results.sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
    res.json({ results });
  } catch (error) {
    console.error('Error fetching student results:', error);
    res.status(500).json({ error: 'Failed to fetch results: ' + error.message });
  }
});

module.exports = router;
