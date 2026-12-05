const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { pool, mapPaperRow, mapAttemptRow, mapViolationRow } = require('../pgDb');
const { verifyToken, isTeacherOrAdmin } = require('../middleware/auth');
const { getOrSetCache, publishLiveEvent } = require('../redis');

// 1. Report Violation
router.post('/report-violation', verifyToken, async (req, res) => {
  const { paperId, reason } = req.body;
  if (!paperId) {
    return res.status(400).json({ error: 'Paper ID is required.' });
  }

  const studentId = req.user.uid;
  const attemptId = `${studentId}_${paperId}`;

  const client = await pool.connect();
  try {
    let paperDepartment = '';
    let paperSubject = '';
    let returnWarnings = 0;
    let nextStatus = 'exited_on_violation';
    let studentName = 'Student';

    await client.query('BEGIN');
    const attRes = await client.query('SELECT * FROM public.exam_attempts WHERE id = $1 FOR UPDATE', [attemptId]);
    if (attRes.rows.length === 0) {
      throw new Error('Active exam attempt not found.');
    }
    const attempt = mapAttemptRow(attRes.rows[0]);
    if (attempt.status !== 'started') {
      throw new Error('Violation cannot be reported for an inactive session.');
    }
    studentName = attempt.studentName || 'Student';

    const pRes = await client.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [paperId]);
    let paperDuration = 2700;
    let paperExamId = null;
    if (pRes.rows.length > 0) {
      const p = mapPaperRow(pRes.rows[0]);
      paperDepartment = p.department;
      paperSubject = p.subject || p.title || '';
      paperExamId = p.examId || null;
      if (p.durationMinutes) {
        paperDuration = parseInt(p.durationMinutes, 10) * 60;
      }
    }

    let warningThreshold = 3;
    try {
      const configData = await getOrSetCache('settings:config', 600, async () => {
        const cRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['config']);
        return cRes.rows.length > 0 ? cRes.rows[0].raw_data : {};
      });
      if (configData && configData.warningThreshold) {
        warningThreshold = configData.warningThreshold;
      }
    } catch (_) {}

    // Calculate cumulative warnings across all attempts by this student in the same subject/exam
    const allAttRes = await client.query('SELECT id, paper_id, warnings FROM public.exam_attempts WHERE student_id = $1', [studentId]);
    let cumulativeWarnings = 0;

    for (const row of allAttRes.rows) {
      if (row.id === attemptId) continue;
      const pMeta = await getOrSetCache(`paper_meta:${row.paper_id}`, 600, async () => {
        const pr = await pool.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [row.paper_id]);
        return pr.rows.length > 0 ? mapPaperRow(pr.rows[0]) : null;
      });
      if (pMeta && (pMeta.subject || pMeta.title || '') === paperSubject) {
        cumulativeWarnings += row.warnings || 0;
      }
    }

    cumulativeWarnings += attempt.warnings || 0;

    const newWarningsForAttempt = (attempt.warnings || 0) + 1;
    const totalWarningsInSubject = cumulativeWarnings + 1;
    returnWarnings = totalWarningsInSubject;

    const startedAt = new Date(attempt.startedAt).getTime();
    const now = Date.now();
    const sessionElapsed = Math.round((now - startedAt) / 1000);
    const newElapsedTime = (attempt.elapsedTime || 0) + sessionElapsed;
    const currentLimit = attempt.overrideTimeSeconds > 0 ? attempt.overrideTimeSeconds : paperDuration;
    const finalRemainingSeconds = Math.max(0, currentLimit - sessionElapsed);

    if (totalWarningsInSubject >= warningThreshold) {
      const candRes = await client.query(
        "SELECT id FROM public.papers WHERE subject = $1 AND status = 'published'",
        [paperSubject]
      );
      const candidatePaperIds = candRes.rows.map(r => r.id);

      const attemptedPaperIds = new Set(allAttRes.rows.map(r => r.paper_id));
      attemptedPaperIds.add(paperId);

      const unusedPapersCount = candidatePaperIds.filter(pId => !attemptedPaperIds.has(pId)).length;
      nextStatus = unusedPapersCount === 0 ? 'malpractice_failed' : 'blocked_pending_review';
    }

    await client.query(
      `UPDATE public.exam_attempts
       SET status = $2, warnings = $3, elapsed_time = $4, override_time_seconds = $5,
           last_warning_reason = $6, exit_reason = $6, updated_at = NOW()
       WHERE id = $1`,
      [attemptId, nextStatus, newWarningsForAttempt, newElapsedTime, finalRemainingSeconds, reason || 'App background / window exit']
    );

    const vioId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const violationRecord = {
      studentId,
      studentName,
      paperId,
      examId: paperExamId,
      department: paperDepartment,
      reason: reason || 'Violation reported',
      timestamp: nowIso,
      time: nowIso,
      cumulativeWarnings: returnWarnings,
      actionTaken: nextStatus
    };

    await client.query(
      `INSERT INTO public.violations (id, attempt_id, student_id, paper_id, exam_id, reason, violation_type, details, status, timestamp, raw_data)
       VALUES ($1, $2, $3, $4, $5, $6, 'proctoring', $6, $7, NOW(), $8)`,
      [vioId, attemptId, studentId, paperId, paperExamId, reason || 'Violation reported', nextStatus, JSON.stringify(violationRecord)]
    );

    await client.query('COMMIT');

    publishLiveEvent('attempt_update', { attemptId, studentId, paperId, status: nextStatus, warnings: returnWarnings }).catch(() => {});

    res.json({
      message: 'Violation recorded',
      sessionId: attemptId,
      warnings: returnWarnings,
      actionRequired: nextStatus === 'blocked_pending_review' ? 'hard_block' : 'force_logout'
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error in /report-violation:', error);
    if (error.message.includes('not found') || error.message.includes('inactive session')) {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: 'Failed to record violation: ' + error.message });
  } finally {
    client.release();
  }
});

// 2. Teacher: Get violations list (proctoring alerts)
router.get('/teacher/violations', verifyToken, async (req, res) => {
  try {
    if (!isTeacherOrAdmin(req.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const vRes = await pool.query('SELECT * FROM public.violations ORDER BY timestamp DESC LIMIT 50');
    res.json({ violations: vRes.rows.map(mapViolationRow) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
