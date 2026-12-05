const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { pool, mapAttemptRow, mapPaperRow } = require('../pgDb');
const { verifyToken, isAdminOrTeacher } = require('../middleware/auth');
const { publishLiveEvent } = require('../redis');

// 1. Teacher: Override blocked student session
router.post('/override', verifyToken, async (req, res) => {
  const { studentId, paperId, overrideMinutes } = req.body;
  if (!studentId) {
    return res.status(400).json({ error: 'Student ID is required.' });
  }

  if (!isAdminOrTeacher(req.user)) {
    return res.status(403).json({ error: 'Only teachers or admins can grant exam overrides.' });
  }

  try {
    const targetAttemptId = paperId ? `${studentId}_${paperId}` : null;
    let attempt = null;
    let actualPaperId = paperId;

    if (targetAttemptId) {
      const attRes = await pool.query('SELECT * FROM public.exam_attempts WHERE id = $1 LIMIT 1', [targetAttemptId]);
      if (attRes.rows.length > 0) attempt = mapAttemptRow(attRes.rows[0]);
    }

    if (!attempt) {
      const snapRes = await pool.query(
        "SELECT * FROM public.exam_attempts WHERE student_id = $1 AND status IN ('blocked_pending_review', 'exited_on_violation') LIMIT 1",
        [studentId]
      );
      if (snapRes.rows.length > 0) {
        attempt = mapAttemptRow(snapRes.rows[0]);
        actualPaperId = attempt.paperId;
      }
    }

    if (!attempt) {
      return res.status(404).json({ error: 'No active or blocked attempt found to grant override for this student.' });
    }

    if (attempt.status === 'malpractice_failed') {
      return res.status(403).json({ error: 'Cannot override: This student is permanently blocked due to malpractice across all sets.' });
    }

    if (attempt.status === 'submitted') {
      return res.status(400).json({ error: 'Cannot override: This exam has already been submitted.' });
    }

    const keyId = `${attempt.studentId}_${actualPaperId}`;
    const overrideSeconds = overrideMinutes ? parseInt(overrideMinutes, 10) * 60 : null;

    await pool.query(
      `UPDATE public.exam_attempts
       SET status = 'exited_on_violation',
           override_time_seconds = COALESCE($2, override_time_seconds),
           updated_at = NOW()
       WHERE id = $1`,
      [keyId, overrideSeconds]
    );

    const logId = crypto.randomUUID();
    const logRaw = {
      action: 'grant_override',
      teacherId: req.user.uid,
      teacherName: req.user.name || 'Teacher',
      studentId: attempt.studentId,
      paperId: actualPaperId,
      ...(overrideMinutes ? { overrideMinutes: parseInt(overrideMinutes, 10) } : {}),
      timestamp: new Date().toISOString()
    };
    await pool.query(
      `INSERT INTO public.audit_logs (id, action, teacher_id, teacher_name, student_id, details, timestamp, raw_data)
       VALUES ($1, 'grant_override', $2, $3, $4, $5, NOW(), $6)`,
      [logId, req.user.uid, req.user.name || 'Teacher', attempt.studentId, `Paper: ${actualPaperId}`, JSON.stringify(logRaw)]
    );

    publishLiveEvent('attempt_update', { attemptId: keyId, studentId: attempt.studentId, paperId: actualPaperId, status: 'exited_on_violation' }).catch(() => {});

    res.json({
      message: 'Access granted successfully',
      sessionId: keyId,
      paperId: actualPaperId
    });
  } catch (error) {
    console.error('Error in /teacher/override:', error);
    res.status(500).json({ error: 'Failed to grant override: ' + error.message });
  }
});

// 1.5. Teacher: Resume current paper directly (replaces direct Firestore update in LiveMonitor)
router.post('/resume-attempt', verifyToken, async (req, res) => {
  const { attemptId, studentId } = req.body;
  if (!isAdminOrTeacher(req.user)) {
    return res.status(403).json({ error: 'Only teachers or admins can resume attempts.' });
  }
  try {
    if (attemptId) {
      await pool.query(
        `UPDATE public.exam_attempts
         SET status = 'started', warnings = 0, updated_at = NOW(),
             raw_data = COALESCE(raw_data, '{}'::jsonb) || $2::jsonb
         WHERE id = $1`,
        [attemptId, JSON.stringify({ status: 'started', warnings: 0, lastUnblockedAt: new Date().toISOString() })]
      );
    }
    if (studentId) {
      await pool.query(
        `UPDATE public.users
         SET unusual_activity = false, security_locked = false, is_blocked = false, login_attempts = 0, updated_at = NOW()
         WHERE uid = $1`,
        [studentId]
      );
    }
    publishLiveEvent('attempt_update', { attemptId, studentId, status: 'started' }).catch(() => {});
    res.json({ success: true, message: 'Student unlocked on current exam.' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 1.6. Teacher: Toggle Device Admin Bypass
router.post('/device-admin-bypass', verifyToken, async (req, res) => {
  const { attemptId, bypass } = req.body;
  if (!isAdminOrTeacher(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    await pool.query(
      `UPDATE public.exam_attempts
       SET device_admin_bypass = $2, updated_at = NOW(),
           raw_data = COALESCE(raw_data, '{}'::jsonb) || $3::jsonb
       WHERE id = $1`,
      [attemptId, Boolean(bypass), JSON.stringify({ deviceAdminBypass: Boolean(bypass), deviceAdminBypassedAt: bypass ? new Date().toISOString() : null })]
    );
    publishLiveEvent('attempt_update', { attemptId, deviceAdminBypass: Boolean(bypass) }).catch(() => {});
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 2. Teacher: Deny blocked student session (Confirm Malpractice)
router.post('/deny', verifyToken, async (req, res) => {
  const { studentId, paperId } = req.body;
  if (!studentId || !paperId) {
    return res.status(400).json({ error: 'Student ID and Paper ID are required.' });
  }

  if (!isAdminOrTeacher(req.user)) {
    return res.status(403).json({ error: 'Only teachers or admins can deny exam overrides.' });
  }

  const attemptId = `${studentId}_${paperId}`;

  try {
    await pool.query(
      "UPDATE public.exam_attempts SET status = 'malpractice_failed', updated_at = NOW() WHERE id = $1",
      [attemptId]
    );

    const logId = crypto.randomUUID();
    const logRaw = {
      action: 'deny_override_malpractice',
      teacherId: req.user.uid,
      teacherName: req.user.name || 'Teacher',
      studentId,
      paperId,
      timestamp: new Date().toISOString()
    };
    await pool.query(
      `INSERT INTO public.audit_logs (id, action, teacher_id, teacher_name, student_id, details, timestamp, raw_data)
       VALUES ($1, 'deny_override_malpractice', $2, $3, $4, $5, NOW(), $6)`,
      [logId, req.user.uid, req.user.name || 'Teacher', studentId, `Paper: ${paperId}`, JSON.stringify(logRaw)]
    );

    publishLiveEvent('attempt_update', { attemptId, studentId, paperId, status: 'malpractice_failed' }).catch(() => {});

    res.json({ message: 'Override denied, malpractice confirmed.' });
  } catch (error) {
    console.error('Error in /teacher/deny:', error);
    res.status(500).json({ error: 'Failed to deny override: ' + error.message });
  }
});

// 3. Teacher: Clear student attempts & violations for a specific subject
router.post('/clear-student-attempts', verifyToken, async (req, res) => {
  const { studentId, paperId } = req.body;
  if (!studentId || !paperId) {
    return res.status(400).json({ error: 'Student ID and Paper ID are required.' });
  }

  if (!isAdminOrTeacher(req.user)) {
    return res.status(403).json({ error: 'Only teachers or admins can clear student attempts.' });
  }

  try {
    const pRes = await pool.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [paperId]);
    if (pRes.rows.length === 0) {
      return res.status(404).json({ error: 'Paper not found.' });
    }
    const paper = mapPaperRow(pRes.rows[0]);
    const paperSubject = paper.subject || paper.title || '';

    const poolPapersRes = await pool.query('SELECT id FROM public.papers WHERE subject = $1', [paperSubject]);
    const paperIds = poolPapersRes.rows.map(r => r.id);
    if (!paperIds.includes(paperId)) paperIds.push(paperId);

    const delAtt = await pool.query(
      'DELETE FROM public.exam_attempts WHERE student_id = $1 AND paper_id = ANY($2::text[])',
      [studentId, paperIds]
    );
    const delVio = await pool.query(
      'DELETE FROM public.violations WHERE student_id = $1 AND paper_id = ANY($2::text[])',
      [studentId, paperIds]
    );

    const logId = crypto.randomUUID();
    const logRaw = {
      action: 'clear_student_logs',
      teacherId: req.user.uid,
      teacherName: req.user.name || 'Teacher',
      studentId,
      subject: paperSubject,
      timestamp: new Date().toISOString()
    };
    await pool.query(
      `INSERT INTO public.audit_logs (id, action, teacher_id, teacher_name, student_id, subject, timestamp, raw_data)
       VALUES ($1, 'clear_student_logs', $2, $3, $4, $5, NOW(), $6)`,
      [logId, req.user.uid, req.user.name || 'Teacher', studentId, paperSubject, JSON.stringify(logRaw)]
    );

    publishLiveEvent('attempt_cleared', { studentId, paperId }).catch(() => {});

    res.json({
      success: true,
      message: `Cleared attempts and violations successfully for subject "${paperSubject}".`,
      deletedAttempts: delAtt.rowCount || 0,
      deletedViolations: delVio.rowCount || 0
    });
  } catch (error) {
    console.error('Error in /teacher/clear-student-attempts:', error);
    res.status(500).json({ error: 'Failed to clear student attempts: ' + error.message });
  }
});

// 4. Teacher: Get Live Monitoring details (24-hour window by default, or all active)
router.get('/live-monitor', verifyToken, async (req, res) => {
  try {
    if (!isAdminOrTeacher(req.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const hours = parseInt(req.query.hours, 10) || 24;
    const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const attRes = await pool.query(
      'SELECT * FROM public.exam_attempts WHERE started_at >= $1 OR updated_at >= $1 ORDER BY updated_at DESC',
      [cutoff]
    );
    res.json({
      message: 'Live monitor list',
      activeSessions: attRes.rows.map(mapAttemptRow)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
