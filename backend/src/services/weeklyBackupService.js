const { pool, mapAttemptRow, mapPaperRow, mapExamRow } = require('../pgDb');

/**
 * Archives historical attempts and violations from live PostgreSQL tables into archived_* tables
 * and prunes them from live tables inside a transaction.
 */
async function runWeeklyBackupAndPrune({ retentionDays = 7, dryRun = false, triggeredBy = 'Automated Weekly Cron' } = {}) {
  const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  console.log(`[PostgreSQL Archival] Running with retentionDays=${retentionDays}, cutoffDate=${cutoffDate}, dryRun=${dryRun}`);

  const attRes = await pool.query(
    `SELECT * FROM public.exam_attempts
     WHERE started_at < $1
       AND NOT (status = 'started' AND COALESCE(warnings, 0) < 3)`,
    [cutoffDate]
  );
  const eligibleAttempts = attRes.rows.map(mapAttemptRow);

  const vioRes = await pool.query(
    'SELECT * FROM public.violations WHERE timestamp < $1',
    [cutoffDate]
  );
  const eligibleViolations = vioRes.rows;

  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      retentionDays,
      cutoffDate,
      attemptsToArchiveAndPrune: eligibleAttempts.length,
      violationsToArchiveAndPrune: eligibleViolations.length,
      sampleAttemptIds: eligibleAttempts.slice(0, 5).map(a => a.id),
      message: `Dry Run Complete: Found ${eligibleAttempts.length} attempts and ${eligibleViolations.length} violations ready for archival.`
    };
  }

  if (eligibleAttempts.length === 0 && eligibleViolations.length === 0) {
    return {
      success: true,
      archivedAttempts: 0,
      deletedAttempts: 0,
      archivedViolations: 0,
      deletedViolations: 0,
      message: 'No historical attempts or violations older than the retention threshold found to archive.'
    };
  }

  const [pRes, eRes] = await Promise.all([
    pool.query('SELECT * FROM public.papers'),
    pool.query('SELECT * FROM public.exams')
  ]);
  const paperMap = new Map(pRes.rows.map(r => [r.id, mapPaperRow(r)]));
  const examMap = new Map(eRes.rows.map(r => [r.id, mapExamRow(r)]));

  const client = await pool.connect();
  let archivedAttemptsCount = 0;
  let archivedViolationsCount = 0;

  try {
    await client.query('BEGIN');

    for (const att of eligibleAttempts) {
      let percent = null;
      if (typeof att.score === 'number' && typeof att.totalMarks === 'number' && att.totalMarks > 0) {
        percent = parseFloat(((att.score / att.totalMarks) * 100).toFixed(2));
      }
      const pDoc = att.paperId ? paperMap.get(String(att.paperId)) : null;
      const resolvedExamId = att.examId || pDoc?.examId || null;
      const eDoc = resolvedExamId ? examMap.get(String(resolvedExamId)) : null;
      const resolvedExamTitle = eDoc?.name || eDoc?.title || pDoc?.subject || 'N/A';
      const resolvedPaperTitle = pDoc?.title || 'N/A';

      await client.query(
        `INSERT INTO public.archived_attempts (
           attempt_id, student_id, student_prn, student_name, student_email, department, semester,
           exam_id, exam_title, paper_id, paper_title, score, total_marks, percentage, status,
           warnings, answers, elapsed_time, started_at, submitted_at, raw_data
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         ON CONFLICT (attempt_id) DO UPDATE SET
           score = EXCLUDED.score, total_marks = EXCLUDED.total_marks, percentage = EXCLUDED.percentage,
           status = EXCLUDED.status, warnings = EXCLUDED.warnings, answers = EXCLUDED.answers,
           submitted_at = EXCLUDED.submitted_at, raw_data = EXCLUDED.raw_data`,
        [
          att.id, att.studentId || null, att.prnNumber || 'N/A', att.studentName || 'Student',
          att.studentEmail || '', att.department || pDoc?.department || 'N/A', att.semester || pDoc?.semester || 'N/A',
          resolvedExamId, resolvedExamTitle, att.paperId || null, resolvedPaperTitle,
          typeof att.score === 'number' ? att.score : null,
          typeof att.totalMarks === 'number' ? att.totalMarks : null,
          percent, att.status || 'unknown', parseInt(att.warnings, 10) || 0,
          JSON.stringify(att.answers || {}), parseInt(att.elapsedTime, 10) || 0,
          att.startedAt ? new Date(att.startedAt) : null,
          att.submittedAt ? new Date(att.submittedAt) : null,
          JSON.stringify(att)
        ]
      );
      archivedAttemptsCount++;
    }

    if (eligibleAttempts.length > 0) {
      const ids = eligibleAttempts.map(a => a.id);
      await client.query('DELETE FROM public.exam_attempts WHERE id = ANY($1::text[])', [ids]);
    }

    for (const v of eligibleViolations) {
      await client.query(
        `INSERT INTO public.archived_violations (
           violation_id, attempt_id, student_id, violation_type, details, timestamp, status, raw_data
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (violation_id) DO NOTHING`,
        [
          v.id, v.attempt_id, v.student_id, v.violation_type || 'proctoring',
          v.details || v.reason || '', v.timestamp, v.status, JSON.stringify(v.raw_data || v)
        ]
      );
      archivedViolationsCount++;
    }

    if (eligibleViolations.length > 0) {
      const vIds = eligibleViolations.map(v => v.id);
      await client.query('DELETE FROM public.violations WHERE id = ANY($1::text[])', [vIds]);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return {
    success: true,
    triggeredBy,
    archivedAttempts: archivedAttemptsCount,
    deletedAttempts: archivedAttemptsCount,
    archivedViolations: archivedViolationsCount,
    deletedViolations: archivedViolationsCount,
    message: `Archival Success: Cleanly archived and pruned ${archivedAttemptsCount} attempts and ${archivedViolationsCount} violations.`
  };
}

function startWeeklyBackupService() {
  if (process.env.ENABLE_AUTO_DAILY_ARCHIVAL === 'false' || process.env.DISABLE_DAILY_ARCHIVAL === 'true') {
    console.log('⏸️ [Daily Archival Service] Automated archival & prune is currently DISABLED via configuration.');
    return;
  }

  const CHECK_INTERVAL_MS = 15 * 60 * 1000;
  setTimeout(() => tryCheckDailyEveningArchival(), 30000);
  setInterval(() => tryCheckDailyEveningArchival(), CHECK_INTERVAL_MS);
  console.log('📅 [Daily Archival Service] Scheduled check every 15m (PostgreSQL mode).');
}

async function tryCheckDailyEveningArchival() {
  try {
    if (process.env.ENABLE_AUTO_DAILY_ARCHIVAL === 'false' || process.env.DISABLE_DAILY_ARCHIVAL === 'true') {
      return;
    }

    const nowUtc = new Date();
    const istTime = new Date(nowUtc.getTime() + 5.5 * 60 * 60 * 1000);
    const istHour = istTime.getUTCHours();
    const todayIstDateStr = istTime.toISOString().slice(0, 10);

    if (istHour < 18) return;

    const setRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['system_archival']);
    const lastArchiveDate = setRes.rows.length > 0 ? setRes.rows[0].raw_data?.lastArchiveDate : null;

    if (lastArchiveDate !== todayIstDateStr) {
      const result = await runWeeklyBackupAndPrune({
        retentionDays: 0,
        dryRun: false,
        triggeredBy: `Automated Daily Archival (18:00 IST on ${todayIstDateStr})`
      });

      await pool.query(
        `INSERT INTO public.settings (doc_id, raw_data, updated_at)
         VALUES ('system_archival', $1, NOW())
         ON CONFLICT (doc_id) DO UPDATE SET raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
        [JSON.stringify({ lastArchiveDate: todayIstDateStr, lastAutomatedRunAt: new Date().toISOString(), lastResult: result })]
      );
      console.log(`✅ [Daily Archival Service] Completed for ${todayIstDateStr}.`);
    }
  } catch (err) {
    console.error('❌ [Daily Archival Service] Error:', err.message);
  }
}

module.exports = {
  runWeeklyBackupAndPrune,
  startWeeklyBackupService
};
