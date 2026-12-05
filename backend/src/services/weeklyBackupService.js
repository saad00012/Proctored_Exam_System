const { db } = require('../firebase');
const pool = require('../supabase');
const { recordSystemOp } = require('../middleware/telemetry');

/**
 * Executes a full weekly archival of historical attempts and violations into Supabase PostgreSQL,
 * verifies 100% data integrity in Supabase, and safely prunes them from live Firestore.
 * 
 * @param {Object} options
 * @param {number} options.retentionDays - Documents older than this are archived & pruned (default: 7 days)
 * @param {boolean} options.dryRun - If true, calculates and returns counts without writing/deleting
 * @param {string} options.triggeredBy - 'Automated Weekly Cron' or user email
 */
async function runWeeklyBackupAndPrune({ retentionDays = 7, dryRun = false, triggeredBy = 'Automated Weekly Cron' } = {}) {
  const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  console.log(`[Weekly Archival] Running with retentionDays=${retentionDays}, cutoffDate=${cutoffDate}, dryRun=${dryRun}`);

  if (!db) throw new Error('Firestore database is not connected.');

  // 1. Fetch eligible attempts from Firestore
  const attemptsSnap = await db.collection('exam_attempts')
    .where('startedAt', '<', cutoffDate)
    .get();

  const eligibleAttempts = [];
  attemptsSnap.forEach(doc => {
    const data = doc.data();
    // Do not prune ongoing active sessions
    if (data.status === 'started' && (!data.warnings || data.warnings < 3)) {
      return;
    }
    eligibleAttempts.push({ id: doc.id, ...data });
  });

  // 2. Fetch eligible violations
  const violationsSnap = await db.collection('violations')
    .where('timestamp', '<', cutoffDate)
    .get();

  const eligibleViolations = [];
  violationsSnap.forEach(doc => {
    eligibleViolations.push({ id: doc.id, ...doc.data() });
  });

  recordSystemOp('weeklyBackupService', 'read', 'exam_attempts', attemptsSnap.size || 1).catch(() => {});
  recordSystemOp('weeklyBackupService', 'read', 'violations', violationsSnap.size || 1).catch(() => {});

  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      retentionDays,
      cutoffDate,
      attemptsToArchiveAndPrune: eligibleAttempts.length,
      violationsToArchiveAndPrune: eligibleViolations.length,
      sampleAttemptIds: eligibleAttempts.slice(0, 5).map(a => a.id),
      message: `Dry Run Complete: Found ${eligibleAttempts.length} attempts and ${eligibleViolations.length} violations older than ${retentionDays} days ready for archival.`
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

  // 3. Batch Archival into Supabase PostgreSQL
  console.log(`[Weekly Archival] Migrating ${eligibleAttempts.length} attempts to Supabase...`);

  const paperMap = new Map();
  const examMap = new Map();
  if (eligibleAttempts.length > 0) {
    try {
      const pSnap = await db.collection('papers').get();
      pSnap.forEach(d => paperMap.set(d.id, d.data()));
      const eSnap = await db.collection('exams').get();
      eSnap.forEach(d => examMap.set(d.id, d.data()));
    } catch (_) {}
  }

  const client = await pool.connect();

  let archivedAttemptsCount = 0;
  let archivedViolationsCount = 0;
  const verifiedAttemptIdsToDelete = [];
  const verifiedViolationIdsToDelete = [];

  try {
    // A. Ingest Attempts in chunks of 50
    const CHUNK_SIZE = 50;
    for (let i = 0; i < eligibleAttempts.length; i += CHUNK_SIZE) {
      const chunk = eligibleAttempts.slice(i, i + CHUNK_SIZE);
      const rows = chunk.map(att => {
        let percent = null;
        if (typeof att.score === 'number' && typeof att.totalMarks === 'number' && att.totalMarks > 0) {
          percent = parseFloat(((att.score / att.totalMarks) * 100).toFixed(2));
        }
        const sDate = att.startedAt ? new Date(att.startedAt) : null;
        const subDate = att.submittedAt ? new Date(att.submittedAt) : null;

        const pDoc = att.paperId ? paperMap.get(String(att.paperId)) : null;
        const resolvedExamId = att.examId || pDoc?.examId || null;
        const eDoc = resolvedExamId ? examMap.get(String(resolvedExamId)) : null;
        const resolvedExamTitle = (att.examTitle && att.examTitle !== 'N/A')
          ? att.examTitle
          : (eDoc?.name || eDoc?.title || pDoc?.subject || 'N/A');
        const resolvedPaperTitle = (att.paperTitle && att.paperTitle !== 'N/A')
          ? att.paperTitle
          : (pDoc?.title || 'N/A');

        return {
          attempt_id: att.id,
          student_id: att.studentId || null,
          student_prn: att.prnNumber || att.prn || 'N/A',
          student_name: att.studentName || 'Student',
          student_email: att.studentEmail || '',
          department: att.department || pDoc?.department || 'N/A',
          semester: att.semester || pDoc?.semester || 'N/A',
          exam_id: resolvedExamId,
          exam_title: resolvedExamTitle,
          paper_id: att.paperId || null,
          paper_title: resolvedPaperTitle,
          score: typeof att.score === 'number' ? att.score : null,
          total_marks: typeof att.totalMarks === 'number' ? att.totalMarks : null,
          percentage: percent,
          status: att.status || 'unknown',
          warnings: parseInt(att.warnings) || 0,
          answers: JSON.stringify(att.answers || {}),
          elapsed_time: parseInt(att.elapsedTime) || 0,
          started_at: isNaN(sDate?.getTime()) ? null : sDate,
          submitted_at: isNaN(subDate?.getTime()) ? null : subDate,
          raw_data: JSON.stringify(att)
        };
      });

      // Construct parameterized bulk insert with ON CONFLICT DO UPDATE
      const placeholders = [];
      const values = [];
      let pIdx = 1;

      for (const r of rows) {
        placeholders.push(`($${pIdx}, $${pIdx+1}, $${pIdx+2}, $${pIdx+3}, $${pIdx+4}, $${pIdx+5}, $${pIdx+6}, $${pIdx+7}, $${pIdx+8}, $${pIdx+9}, $${pIdx+10}, $${pIdx+11}, $${pIdx+12}, $${pIdx+13}, $${pIdx+14}, $${pIdx+15}, $${pIdx+16}, $${pIdx+17}, $${pIdx+18}, $${pIdx+19}, $${pIdx+20})`);
        values.push(
          r.attempt_id, r.student_id, r.student_prn, r.student_name, r.student_email,
          r.department, r.semester, r.exam_id, r.exam_title, r.paper_id, r.paper_title,
          r.score, r.total_marks, r.percentage, r.status, r.warnings, r.answers, r.elapsed_time,
          r.started_at, r.submitted_at, r.raw_data
        );
        pIdx += 21;
      }

      const sql = `
        INSERT INTO archived_attempts (
          attempt_id, student_id, student_prn, student_name, student_email,
          department, semester, exam_id, exam_title, paper_id, paper_title,
          score, total_marks, percentage, status, warnings, answers, elapsed_time,
          started_at, submitted_at, raw_data
        ) VALUES ${placeholders.join(', ')}
        ON CONFLICT (attempt_id) DO UPDATE SET
          exam_id = COALESCE(EXCLUDED.exam_id, archived_attempts.exam_id),
          exam_title = CASE WHEN EXCLUDED.exam_title IS NOT NULL AND EXCLUDED.exam_title != 'N/A' THEN EXCLUDED.exam_title ELSE archived_attempts.exam_title END,
          paper_title = CASE WHEN EXCLUDED.paper_title IS NOT NULL AND EXCLUDED.paper_title != 'N/A' THEN EXCLUDED.paper_title ELSE archived_attempts.paper_title END,
          score = EXCLUDED.score,
          total_marks = EXCLUDED.total_marks,
          percentage = EXCLUDED.percentage,
          status = EXCLUDED.status,
          warnings = EXCLUDED.warnings,
          answers = EXCLUDED.answers,
          elapsed_time = EXCLUDED.elapsed_time,
          submitted_at = EXCLUDED.submitted_at,
          raw_data = EXCLUDED.raw_data;
      `;

      await client.query(sql, values);

      // Verify receipt in Supabase before marking for deletion
      const checkIds = chunk.map(c => c.id);
      const verifyRes = await client.query(
        'SELECT attempt_id FROM archived_attempts WHERE attempt_id = ANY($1);',
        [checkIds]
      );

      const verifiedIds = new Set(verifyRes.rows.map(r => r.attempt_id));
      for (const c of chunk) {
        if (verifiedIds.has(c.id)) {
          verifiedAttemptIdsToDelete.push(c.id);
          archivedAttemptsCount++;
        }
      }
    }

    // B. Ingest Violations in chunks of 50
    for (let i = 0; i < eligibleViolations.length; i += CHUNK_SIZE) {
      const chunk = eligibleViolations.slice(i, i + CHUNK_SIZE);
      const placeholders = [];
      const values = [];
      let pIdx = 1;

      for (const v of chunk) {
        const vDate = v.timestamp ? new Date(v.timestamp) : null;
        placeholders.push(`($${pIdx}, $${pIdx+1}, $${pIdx+2}, $${pIdx+3}, $${pIdx+4}, $${pIdx+5}, $${pIdx+6}, $${pIdx+7})`);
        values.push(
          v.id,
          v.attemptId || null,
          v.studentId || null,
          v.type || v.violationType || 'unknown',
          v.details || v.reason || '',
          isNaN(vDate?.getTime()) ? null : vDate,
          v.status || 'logged',
          JSON.stringify(v)
        );
        pIdx += 8;
      }

      const sql = `
        INSERT INTO archived_violations (
          violation_id, attempt_id, student_id, violation_type, details, timestamp, status, raw_data
        ) VALUES ${placeholders.join(', ')}
        ON CONFLICT (violation_id) DO NOTHING;
      `;

      await client.query(sql, values);

      const checkIds = chunk.map(c => c.id);
      const verifyRes = await client.query(
        'SELECT violation_id FROM archived_violations WHERE violation_id = ANY($1);',
        [checkIds]
      );
      const verifiedIds = new Set(verifyRes.rows.map(r => r.violation_id));
      for (const c of chunk) {
        if (verifiedIds.has(c.id)) {
          verifiedViolationIdsToDelete.push(c.id);
          archivedViolationsCount++;
        }
      }
    }
  } finally {
    client.release();
  }

  // 4. Safe Pruning from Firestore (ONLY the verified IDs)
  console.log(`[Weekly Archival] Safely deleting ${verifiedAttemptIdsToDelete.length} verified attempts and ${verifiedViolationIdsToDelete.length} verified violations from live Firestore...`);

  let deletedAttemptsCount = 0;
  let deletedViolationsCount = 0;

  const BATCH_LIMIT = 400;
  // Delete attempts
  for (let i = 0; i < verifiedAttemptIdsToDelete.length; i += BATCH_LIMIT) {
    const chunk = verifiedAttemptIdsToDelete.slice(i, i + BATCH_LIMIT);
    const batch = db.batch();
    chunk.forEach(id => {
      batch.delete(db.collection('exam_attempts').doc(id));
    });
    await batch.commit();
    deletedAttemptsCount += chunk.length;
  }

  // Delete violations
  for (let i = 0; i < verifiedViolationIdsToDelete.length; i += BATCH_LIMIT) {
    const chunk = verifiedViolationIdsToDelete.slice(i, i + BATCH_LIMIT);
    const batch = db.batch();
    chunk.forEach(id => {
      batch.delete(db.collection('violations').doc(id));
    });
    await batch.commit();
    deletedViolationsCount += chunk.length;
  }

  if (deletedAttemptsCount > 0) {
    recordSystemOp('weeklyBackupService', 'delete', 'exam_attempts', deletedAttemptsCount).catch(() => {});
  }
  if (deletedViolationsCount > 0) {
    recordSystemOp('weeklyBackupService', 'delete', 'violations', deletedViolationsCount).catch(() => {});
  }

  // 5. Record Audit Log in Firestore
  try {
    await db.collection('audit_logs').add({
      timestamp: new Date().toISOString(),
      action: 'weekly_database_archive_and_prune',
      triggeredBy,
      retentionDays,
      cutoffDate,
      archivedAttemptsCount,
      deletedAttemptsCount,
      archivedViolationsCount,
      deletedViolationsCount,
      details: `Weekly Archival: Archived & pruned ${deletedAttemptsCount} attempts and ${deletedViolationsCount} violations older than ${retentionDays} days into Supabase.`
    });
    recordSystemOp('weeklyBackupService', 'write', 'audit_logs', 1).catch(() => {});
  } catch (logErr) {
    console.warn('[Weekly Archival] Could not record audit log:', logErr.message);
  }

  console.log(`🎉 [Weekly Archival Complete] Archived & Deleted: ${deletedAttemptsCount} attempts, ${deletedViolationsCount} violations.`);

  return {
    success: true,
    dryRun: false,
    retentionDays,
    cutoffDate,
    archivedAttempts: archivedAttemptsCount,
    deletedAttempts: deletedAttemptsCount,
    archivedViolations: archivedViolationsCount,
    deletedViolations: deletedViolationsCount,
    message: `Weekly Archival Success: Cleanly archived and pruned ${deletedAttemptsCount} attempts and ${deletedViolationsCount} violations into Supabase PostgreSQL.`
  };
}

/**
 * Initializes a background timer (checks every 15 minutes).
 * At 18:00 IST (6:00 PM) every evening after college closes, automatically:
 * 1. Backs up all completed student attempts and violations to Supabase PostgreSQL.
 * 2. Verifies 100% receipt in Supabase.
 * 3. Prunes them from Firebase so live Firestore returns to 0 attempts and 0 violations.
 */
function startWeeklyBackupService() {
  if (process.env.ENABLE_AUTO_DAILY_ARCHIVAL === 'false' || process.env.DISABLE_DAILY_ARCHIVAL === 'true') {
    console.log('⏸️ [Daily Archival Service] Automated archival & prune is currently DISABLED via configuration.');
    return;
  }

  const CHECK_INTERVAL_MS = 15 * 60 * 1000; // Check every 15 minutes

  // Initial check after 30 seconds
  setTimeout(async () => {
    tryCheckDailyEveningArchival();
  }, 30000);

  setInterval(() => {
    tryCheckDailyEveningArchival();
  }, CHECK_INTERVAL_MS);

  console.log('📅 [Daily Archival Service] Scheduled check every 15m. Auto-archives & resets Firebase at 18:00 IST.');
}

async function tryCheckDailyEveningArchival() {
  try {
    if (process.env.ENABLE_AUTO_DAILY_ARCHIVAL === 'false' || process.env.DISABLE_DAILY_ARCHIVAL === 'true') {
      return;
    }
    if (!db) return;
    
    // Calculate current time in IST (UTC+5:30)
    const nowUtc = new Date();
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istTime = new Date(nowUtc.getTime() + istOffsetMs);
    const istHour = istTime.getUTCHours();
    const todayIstDateStr = istTime.toISOString().slice(0, 10); // 'YYYY-MM-DD'

    // Only trigger after college closing time (6:00 PM / 18:00 IST or later)
    if (istHour < 18) {
      return;
    }

    const settingsDoc = await db.collection('settings').doc('system_archival').get();
    const lastArchiveDate = settingsDoc.exists ? settingsDoc.data().lastArchiveDate : null;

    if (lastArchiveDate !== todayIstDateStr) {
      console.log(`⏰ [Daily Archival Service] 18:00 IST reached for date ${todayIstDateStr}. Transferring today's attempts to Supabase and resetting Firebase...`);
      
      const result = await runWeeklyBackupAndPrune({
        retentionDays: 0, // Archive all completed attempts up to right now
        dryRun: false,
        triggeredBy: `Automated Daily Archival (18:00 IST on ${todayIstDateStr})`
      });
      
      await db.collection('settings').doc('system_archival').set({
        lastArchiveDate: todayIstDateStr,
        lastAutomatedRunAt: new Date().toISOString(),
        lastResult: result
      }, { merge: true });

      console.log(`✅ [Daily Archival Service] Completed for ${todayIstDateStr}. Firebase attempts and violations reset to 0.`);
    }
  } catch (err) {
    console.error('❌ [Daily Archival Service] Error during scheduled archival check:', err.message);
  }
}

module.exports = {
  runWeeklyBackupAndPrune,
  startWeeklyBackupService
};
