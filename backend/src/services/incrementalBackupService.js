const fs = require('fs');
const path = require('path');
const { db } = require('../firebase');
const pool = require('../supabase');

const masterBackupDir = path.resolve(__dirname, '..', '..', 'backups', 'backup_2026-10-29T05-07-34');

/**
 * Safely merges a live list of Firestore objects into a master JSON backup file on disk.
 * If an item with the same identifier exists, it updates in place; otherwise it appends.
 */
function mergeIntoMasterJson(filename, liveItems, idKey = '_id') {
  try {
    const filePath = path.join(masterBackupDir, filename);
    let masterList = [];
    if (fs.existsSync(filePath)) {
      try {
        masterList = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch (err) {
        masterList = [];
      }
    }

    const indexMap = new Map();
    masterList.forEach((item, idx) => {
      const key = item[idKey] || item._id || item.id || item.uid || item.doc_id || item.domain || item.paperId || item.examId;
      if (key) indexMap.set(String(key), idx);
    });

    let added = 0;
    let updated = 0;

    liveItems.forEach(liveItem => {
      const key = liveItem[idKey] || liveItem._id || liveItem.id || liveItem.uid || liveItem.doc_id || liveItem.domain || liveItem.paperId || liveItem.examId;
      if (key && indexMap.has(String(key))) {
        const existingIdx = indexMap.get(String(key));
        masterList[existingIdx] = { ...masterList[existingIdx], ...liveItem };
        updated++;
      } else {
        masterList.push(liveItem);
        if (key) indexMap.set(String(key), masterList.length - 1);
        added++;
      }
    });

    fs.writeFileSync(filePath, JSON.stringify(masterList, null, 2), 'utf8');
    return { total: masterList.length, added, updated };
  } catch (err) {
    console.warn(`[Merge Master JSON] Error merging ${filename}:`, err.message);
    return { total: liveItems.length, added: 0, updated: 0, error: err.message };
  }
}

/**
 * Synchronizes today's live Firestore database into Supabase PostgreSQL non-destructively:
 * - Fetches today's conducted exam, question papers, questions, attempts, violations, and user edits.
 * - Saves a fresh timestamped backup snapshot to disk (Double Redundancy).
 * - Merges new records into the master local backup cache (Zero Downtime Fallback).
 * - Performs parameterized ON CONFLICT upserts into Supabase (Preserves all 7,247+ past attempts).
 * - Does NOT prune or delete anything from live Firestore.
 */
async function syncTodayLiveToSupabase({ triggeredBy = 'Admin Manual Sync' } = {}) {
  console.log('================================================================');
  console.log('🚀 STARTING INCREMENTAL BACKUP: LIVE FIRESTORE -> SUPABASE');
  console.log('================================================================');

  if (!db) {
    throw new Error('Firestore database is not connected. Check service-account.json.');
  }

  const timestampStr = new Date().toISOString().replace(/[:.]/g, '-');
  const todayBackupDir = path.resolve(__dirname, '..', '..', 'backups', `backup_today_${timestampStr}`);
  if (!fs.existsSync(todayBackupDir)) {
    fs.mkdirSync(todayBackupDir, { recursive: true });
  }

  // ── Step 1: Fetch all current collections from live Firestore ───────────────
  console.log('📥 Step 1: Fetching all live documents from Firestore...');

  const [
    examsSnap, papersSnap, questionsSnap, attemptsSnap,
    violationsSnap, usersSnap, settingsSnap, domainsSnap, logsSnap
  ] = await Promise.all([
    db.collection('exams').get(),
    db.collection('papers').get(),
    db.collection('questions').get(),
    db.collection('exam_attempts').get(),
    db.collection('violations').get(),
    db.collection('users').get(),
    db.collection('settings').get(),
    db.collection('allowed_domains').get(),
    db.collection('audit_logs').limit(100).get()
  ]);

  const liveData = {
    exams: examsSnap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() })),
    papers: papersSnap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() })),
    questions: questionsSnap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() })),
    attempts: attemptsSnap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() })),
    violations: violationsSnap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() })),
    users: usersSnap.docs.map(d => ({ _id: d.id, uid: d.id, ...d.data() })),
    settings: settingsSnap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() })),
    domains: domainsSnap.docs.map(d => ({ _id: d.id, domain: d.id, ...d.data() })),
    logs: logsSnap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() }))
  };

  console.log(`📊 Live Collection Counts:
    • Exams: ${liveData.exams.length}
    • Papers: ${liveData.papers.length}
    • Questions: ${liveData.questions.length}
    • Attempts: ${liveData.attempts.length}
    • Violations: ${liveData.violations.length}
    • Users: ${liveData.users.length}
    • Settings: ${liveData.settings.length}
    • Domains: ${liveData.domains.length}`);

  // ── Step 2: Save fresh timestamped backup on disk ───────────────────────────
  console.log('💾 Step 2: Saving today snapshot to disk...');
  fs.writeFileSync(path.join(todayBackupDir, 'exams.json'), JSON.stringify(liveData.exams, null, 2), 'utf8');
  fs.writeFileSync(path.join(todayBackupDir, 'papers.json'), JSON.stringify(liveData.papers, null, 2), 'utf8');
  fs.writeFileSync(path.join(todayBackupDir, 'questions.json'), JSON.stringify(liveData.questions, null, 2), 'utf8');
  fs.writeFileSync(path.join(todayBackupDir, 'exam_attempts.json'), JSON.stringify(liveData.attempts, null, 2), 'utf8');
  fs.writeFileSync(path.join(todayBackupDir, 'violations.json'), JSON.stringify(liveData.violations, null, 2), 'utf8');
  fs.writeFileSync(path.join(todayBackupDir, 'users.json'), JSON.stringify(liveData.users, null, 2), 'utf8');
  fs.writeFileSync(path.join(todayBackupDir, 'settings.json'), JSON.stringify(liveData.settings, null, 2), 'utf8');
  fs.writeFileSync(path.join(todayBackupDir, 'allowed_domains.json'), JSON.stringify(liveData.domains, null, 2), 'utf8');

  // ── Step 3: Merge into Master Backup Directory (Zero Downtime Cache) ─────────
  console.log('🔄 Step 3: Merging live data into master cache archive...');
  const mergeStats = {
    exams: mergeIntoMasterJson('exams.json', liveData.exams, '_id'),
    papers: mergeIntoMasterJson('papers.json', liveData.papers, '_id'),
    questions: mergeIntoMasterJson('questions.json', liveData.questions, '_id'),
    attempts: mergeIntoMasterJson('exam_attempts.json', liveData.attempts, '_id'),
    violations: mergeIntoMasterJson('violations.json', liveData.violations, '_id'),
    users: mergeIntoMasterJson('users.json', liveData.users, 'uid'),
    settings: mergeIntoMasterJson('settings.json', liveData.settings, '_id'),
    domains: mergeIntoMasterJson('allowed_domains.json', liveData.domains, 'domain')
  };

  const resultSummary = {
    success: true,
    startedAt: new Date().toISOString(),
    triggeredBy,
    todayBackupPath: todayBackupDir,
    liveCounts: {
      exams: liveData.exams.length,
      papers: liveData.papers.length,
      questions: liveData.questions.length,
      attempts: liveData.attempts.length,
      violations: liveData.violations.length,
      users: liveData.users.length
    },
    masterCacheTotals: {
      exams: mergeStats.exams.total,
      papers: mergeStats.papers.total,
      questions: mergeStats.questions.total,
      attempts: mergeStats.attempts.total,
      violations: mergeStats.violations.total,
      users: mergeStats.users.total
    },
    supabaseStatus: 'pending',
    supabaseCounts: null
  };

  // ── Step 4: Upsert into Supabase PostgreSQL ─────────────────────────────────
  let client = null;
  try {
    console.log('☁️ Step 4: Connecting to Supabase PostgreSQL pool...');
    client = await pool.connect();

    // Ensure all tables exist
    await client.query(`
      CREATE TABLE IF NOT EXISTS archived_exams (
        exam_id TEXT PRIMARY KEY,
        title TEXT,
        subject TEXT,
        department TEXT,
        semester TEXT,
        created_by TEXT,
        created_by_email TEXT,
        created_at TIMESTAMP,
        raw_data JSONB,
        archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_papers (
        paper_id TEXT PRIMARY KEY,
        exam_id TEXT,
        title TEXT,
        subject TEXT,
        department TEXT,
        semester TEXT,
        duration_minutes INT,
        passing_percentage INT,
        raw_data JSONB,
        archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_questions (
        question_id TEXT PRIMARY KEY,
        paper_id TEXT,
        question_text TEXT,
        options JSONB,
        correct_option INT,
        marks INT,
        raw_data JSONB,
        archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_attempts (
        attempt_id TEXT PRIMARY KEY,
        student_id TEXT,
        student_prn TEXT,
        student_name TEXT,
        student_email TEXT,
        department TEXT,
        semester TEXT,
        exam_id TEXT,
        exam_title TEXT,
        paper_id TEXT,
        paper_title TEXT,
        score NUMERIC,
        total_marks NUMERIC,
        percentage NUMERIC,
        status TEXT,
        warnings INT,
        answers JSONB,
        elapsed_time INT,
        started_at TIMESTAMP,
        submitted_at TIMESTAMP,
        raw_data JSONB,
        archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_violations (
        violation_id TEXT PRIMARY KEY,
        attempt_id TEXT,
        student_id TEXT,
        violation_type TEXT,
        details TEXT,
        timestamp TIMESTAMP,
        status TEXT,
        raw_data JSONB,
        archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_users (
        uid TEXT PRIMARY KEY,
        name TEXT,
        email TEXT,
        role TEXT,
        department TEXT,
        semester TEXT,
        prn_number TEXT,
        phone_number TEXT,
        email_verified BOOLEAN DEFAULT false,
        fcm_token TEXT,
        raw_data JSONB,
        created_at TIMESTAMP,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_settings (
        doc_id TEXT PRIMARY KEY,
        raw_data JSONB,
        updated_at TIMESTAMP,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_allowed_domains (
        domain TEXT PRIMARY KEY,
        is_active BOOLEAN DEFAULT true,
        raw_data JSONB,
        created_at TIMESTAMP,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_audit_logs (
        log_id TEXT PRIMARY KEY,
        action TEXT,
        teacher_id TEXT,
        teacher_email TEXT,
        teacher_name TEXT,
        student_id TEXT,
        student_name TEXT,
        subject TEXT,
        details TEXT,
        timestamp TIMESTAMP,
        raw_data JSONB,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // A. Upsert Exams
    for (const ex of liveData.exams) {
      const eId = ex._id || ex.id;
      const cDate = ex.createdAt ? new Date(ex.createdAt) : null;
      await client.query(`
        INSERT INTO archived_exams (exam_id, title, subject, department, semester, created_by, created_by_email, created_at, raw_data)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (exam_id) DO UPDATE SET
          title = EXCLUDED.title,
          subject = EXCLUDED.subject,
          department = EXCLUDED.department,
          semester = EXCLUDED.semester,
          created_by = EXCLUDED.created_by,
          created_by_email = EXCLUDED.created_by_email,
          created_at = EXCLUDED.created_at,
          raw_data = EXCLUDED.raw_data;
      `, [
        eId,
        ex.name || ex.title || 'Untitled Exam',
        ex.subject || null,
        ex.department || null,
        ex.semester || null,
        ex.createdBy || null,
        ex.createdByEmail || null,
        isNaN(cDate?.getTime()) ? null : cDate,
        JSON.stringify(ex)
      ]);
    }

    // B. Upsert Papers
    for (const p of liveData.papers) {
      const pId = p._id || p.id;
      await client.query(`
        INSERT INTO archived_papers (paper_id, exam_id, title, subject, department, semester, duration_minutes, passing_percentage, raw_data)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (paper_id) DO UPDATE SET
          exam_id = EXCLUDED.exam_id,
          title = EXCLUDED.title,
          subject = EXCLUDED.subject,
          department = EXCLUDED.department,
          semester = EXCLUDED.semester,
          duration_minutes = EXCLUDED.duration_minutes,
          passing_percentage = EXCLUDED.passing_percentage,
          raw_data = EXCLUDED.raw_data;
      `, [
        pId,
        p.examId || null,
        p.title || 'Paper Set',
        p.subject || null,
        p.department || null,
        p.semester || null,
        parseInt(p.durationMinutes) || 60,
        parseInt(p.passingPercentage) || 40,
        JSON.stringify(p)
      ]);
    }

    // C. Upsert Questions
    for (const q of liveData.questions) {
      const qId = q._id || q.id;
      await client.query(`
        INSERT INTO archived_questions (question_id, paper_id, question_text, options, correct_option, marks, raw_data)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (question_id) DO UPDATE SET
          paper_id = EXCLUDED.paper_id,
          question_text = EXCLUDED.question_text,
          options = EXCLUDED.options,
          correct_option = EXCLUDED.correct_option,
          marks = EXCLUDED.marks,
          raw_data = EXCLUDED.raw_data;
      `, [
        qId,
        q.paperId || null,
        q.question || q.questionText || '',
        JSON.stringify(q.options || []),
        parseInt(q.correctOption) || 0,
        parseInt(q.marks) || 1,
        JSON.stringify(q)
      ]);
    }

    // D. Upsert Attempts (Preserving history, updating in-flight or completed)
    const incPaperMap = new Map((liveData.papers || []).map(p => [String(p._id || p.id), p]));
    const incExamMap = new Map((liveData.exams || []).map(e => [String(e._id || e.id), e]));

    for (const att of liveData.attempts) {
      const aId = att._id || att.id;
      let percent = null;
      if (typeof att.score === 'number' && typeof att.totalMarks === 'number' && att.totalMarks > 0) {
        percent = parseFloat(((att.score / att.totalMarks) * 100).toFixed(2));
      }
      const sDate = att.startedAt ? new Date(att.startedAt) : null;
      const subDate = att.submittedAt ? new Date(att.submittedAt) : null;

      const pDoc = att.paperId ? incPaperMap.get(String(att.paperId)) : null;
      const resolvedExamId = att.examId || pDoc?.examId || null;
      const eDoc = resolvedExamId ? incExamMap.get(String(resolvedExamId)) : null;
      const resolvedExamTitle = (att.examTitle && att.examTitle !== 'N/A')
        ? att.examTitle
        : (eDoc?.name || eDoc?.title || pDoc?.subject || 'N/A');
      const resolvedPaperTitle = (att.paperTitle && att.paperTitle !== 'N/A')
        ? att.paperTitle
        : (pDoc?.title || 'N/A');

      await client.query(`
        INSERT INTO archived_attempts (
          attempt_id, student_id, student_prn, student_name, student_email,
          department, semester, exam_id, exam_title, paper_id, paper_title,
          score, total_marks, percentage, status, warnings, answers, elapsed_time,
          started_at, submitted_at, raw_data
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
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
      `, [
        aId,
        att.studentId || null,
        att.prnNumber || att.prn || 'N/A',
        att.studentName || 'Student',
        att.studentEmail || '',
        att.department || pDoc?.department || 'N/A',
        att.semester || pDoc?.semester || 'N/A',
        resolvedExamId,
        resolvedExamTitle,
        att.paperId || null,
        resolvedPaperTitle,
        typeof att.score === 'number' ? att.score : null,
        typeof att.totalMarks === 'number' ? att.totalMarks : null,
        percent,
        att.status || 'unknown',
        parseInt(att.warnings) || 0,
        JSON.stringify(att.answers || {}),
        parseInt(att.elapsedTime) || 0,
        isNaN(sDate?.getTime()) ? null : sDate,
        isNaN(subDate?.getTime()) ? null : subDate,
        JSON.stringify(att)
      ]);
    }

    // E. Upsert Violations
    for (const v of liveData.violations) {
      const vId = v._id || v.id;
      const vDate = v.timestamp ? new Date(v.timestamp) : null;
      await client.query(`
        INSERT INTO archived_violations (
          violation_id, attempt_id, student_id, violation_type, details, timestamp, status, raw_data
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (violation_id) DO NOTHING;
      `, [
        vId,
        v.attemptId || null,
        v.studentId || null,
        v.type || v.violationType || 'unknown',
        v.details || v.reason || '',
        isNaN(vDate?.getTime()) ? null : vDate,
        v.status || 'logged',
        JSON.stringify(v)
      ]);
    }

    // F. Upsert Users (Modifications synced!)
    for (const u of liveData.users) {
      const uid = u._id || u.uid;
      const cDate = u.createdAt ? new Date(u.createdAt) : null;
      await client.query(`
        INSERT INTO archived_users (
          uid, name, email, role, department, semester, prn_number, phone_number, email_verified, fcm_token, raw_data, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT (uid) DO UPDATE SET
          name = EXCLUDED.name,
          email = EXCLUDED.email,
          role = EXCLUDED.role,
          department = EXCLUDED.department,
          semester = EXCLUDED.semester,
          prn_number = EXCLUDED.prn_number,
          phone_number = EXCLUDED.phone_number,
          email_verified = EXCLUDED.email_verified,
          fcm_token = EXCLUDED.fcm_token,
          raw_data = EXCLUDED.raw_data;
      `, [
        uid,
        u.name || null,
        u.email || null,
        u.role || null,
        u.department || null,
        u.semester || null,
        u.prnNumber || null,
        u.phoneNumber || null,
        u.emailVerified === true,
        u.fcmToken || null,
        JSON.stringify(u),
        isNaN(cDate?.getTime()) ? null : cDate
      ]);
    }

    // Verify row counts in Supabase
    const [uCount, aCount, eCount, pCount, qCount, vCount] = await Promise.all([
      client.query('SELECT COUNT(*) FROM archived_users;'),
      client.query('SELECT COUNT(*) FROM archived_attempts;'),
      client.query('SELECT COUNT(*) FROM archived_exams;'),
      client.query('SELECT COUNT(*) FROM archived_papers;'),
      client.query('SELECT COUNT(*) FROM archived_questions;'),
      client.query('SELECT COUNT(*) FROM archived_violations;')
    ]);

    resultSummary.supabaseStatus = 'SUCCESS';
    resultSummary.supabaseCounts = {
      users: parseInt(uCount.rows[0].count),
      attempts: parseInt(aCount.rows[0].count),
      exams: parseInt(eCount.rows[0].count),
      papers: parseInt(pCount.rows[0].count),
      questions: parseInt(qCount.rows[0].count),
      violations: parseInt(vCount.rows[0].count)
    };
    resultSummary.completedAt = new Date().toISOString();
    console.log('🎉 SUPABASE INCREMENTAL BACKUP COMPLETE!', resultSummary.supabaseCounts);

  } catch (supabaseErr) {
    console.warn('⚠️ Supabase sync encountered an error (local snapshot & master cache remain 100% saved):', supabaseErr.message);
    resultSummary.supabaseStatus = 'COOLING_DOWN_OR_ERROR';
    resultSummary.supabaseError = supabaseErr.message;
  } finally {
    if (client) {
      try { client.release(); } catch (_) {}
    }
  }

  // ── Step 5: Record Audit Log in Firestore ──────────────────────────────────
  try {
    await db.collection('audit_logs').add({
      timestamp: new Date().toISOString(),
      action: 'admin_incremental_backup_to_supabase',
      triggeredBy,
      details: `Incremental Backup: Synced today's live exam (${liveData.exams.length} exams, ${liveData.papers.length} papers, ${liveData.questions.length} questions, ${liveData.attempts.length} attempts, ${liveData.violations.length} violations, ${liveData.users.length} users). Master cache holds ${mergeStats.attempts.total} attempts. Supabase status: ${resultSummary.supabaseStatus}`
    });
  } catch (_) {}

  return resultSummary;
}

module.exports = {
  syncTodayLiveToSupabase
};
