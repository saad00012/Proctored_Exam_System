const fs = require('fs');
const path = require('path');
const { db } = require('./firebase');
const { Client } = require('pg');
const { runConnectionTests } = require('./supabaseTester');

const masterBackupDir = path.resolve(__dirname, '..', '..', 'backups', 'backup_2026-10-29T05-07-34');
const reportPath = path.resolve(__dirname, '..', '..', 'backups', 'full_migration_report.json');

async function executeBatchUpsert(client, tableName, columns, rows, conflictKey, updateColumns, chunkSize = 50) {
  if (!rows || rows.length === 0) return 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const valuePlaceholders = [];
    const params = [];
    let pIdx = 1;

    chunk.forEach(row => {
      const placeholders = [];
      columns.forEach(col => {
        placeholders.push(`$${pIdx++}`);
        params.push(row[col] !== undefined ? row[col] : null);
      });
      valuePlaceholders.push(`(${placeholders.join(', ')})`);
    });

    const updateSet = updateColumns.map(col => `${col} = EXCLUDED.${col}`).join(', ');
    const conflictClause = updateColumns.length > 0 
      ? `DO UPDATE SET ${updateSet}` 
      : 'DO NOTHING';

    const sql = `
      INSERT INTO ${tableName} (${columns.join(', ')})
      VALUES ${valuePlaceholders.join(',\n')}
      ON CONFLICT (${conflictKey}) ${conflictClause};
    `;

    await client.query(sql, params);
  }
  return rows.length;
}

function mergeIntoMasterJson(filename, liveItems, idKey = '_id') {
  try {
    const filePath = path.join(masterBackupDir, filename);
    let masterList = [];
    if (fs.existsSync(filePath)) {
      try { masterList = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch (_) { masterList = []; }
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

async function performFullFirebaseBackupAndSupabaseSync() {
  console.log('================================================================');
  console.log('🌟 EXECUTING FULL FIREBASE TO SUPABASE COMPREHENSIVE BACKUP');
  console.log('================================================================');

  const startTime = Date.now();
  const timestampStr = new Date().toISOString().replace(/[:.]/g, '-');
  const snapshotDir = path.resolve(__dirname, '..', '..', 'backups', `backup_full_firebase_${timestampStr}`);
  
  if (!fs.existsSync(snapshotDir)) {
    fs.mkdirSync(snapshotDir, { recursive: true });
  }

  if (!db) {
    throw new Error('Firebase Firestore db is not initialized. Check service account JSON.');
  }

  // 1. Dynamic Collection Discovery
  console.log('🔍 [1/5] Discovering all Firestore collections...');
  let collectionNames = [];
  try {
    const colRefs = await db.listCollections();
    collectionNames = colRefs.map(c => c.id);
    console.log(`📁 Found ${collectionNames.length} root collections in Firestore:`, collectionNames);
  } catch (colErr) {
    console.warn('⚠️ Dynamic listCollections notice:', colErr.message);
    collectionNames = ['exams', 'papers', 'questions', 'exam_attempts', 'violations', 'users', 'settings', 'allowed_domains', 'audit_logs', 'usage_telemetry'];
  }

  // Ensure all known collections are included
  const standardCollections = ['exams', 'papers', 'questions', 'exam_attempts', 'violations', 'users', 'settings', 'allowed_domains', 'audit_logs', 'usage_telemetry'];
  standardCollections.forEach(c => {
    if (!collectionNames.includes(c)) collectionNames.push(c);
  });

  // 2. Fetch ALL data from Firestore with ZERO limits
  console.log('📥 [2/5] Reading all live documents from all collections without limits...');
  const collectionsData = {};

  for (const colName of collectionNames) {
    try {
      const snap = await db.collection(colName).get();
      collectionsData[colName] = snap.docs.map(d => ({ _id: d.id, id: d.id, ...d.data() }));
      console.log(`   • ${colName}: ${collectionsData[colName].length} documents fetched.`);
    } catch (fetchErr) {
      console.warn(`   ⚠️ Could not fetch collection ${colName}:`, fetchErr.message);
      collectionsData[colName] = [];
    }
  }

  const live = {
    exams: collectionsData['exams'] || [],
    papers: collectionsData['papers'] || [],
    questions: collectionsData['questions'] || [],
    attempts: collectionsData['exam_attempts'] || [],
    violations: collectionsData['violations'] || [],
    users: collectionsData['users'] || [],
    settings: collectionsData['settings'] || [],
    domains: collectionsData['allowed_domains'] || [],
    logs: collectionsData['audit_logs'] || [],
    telemetry: collectionsData['usage_telemetry'] || []
  };

  // 3. Save complete local backup snapshot on disk (Double Redundancy)
  console.log(`💾 [3/5] Writing full JSON snapshot to ${snapshotDir}...`);
  for (const [colName, docs] of Object.entries(collectionsData)) {
    fs.writeFileSync(path.join(snapshotDir, `${colName}.json`), JSON.stringify(docs, null, 2), 'utf8');
  }

  // Write manifest file
  const manifest = {
    timestamp: new Date().toISOString(),
    snapshotDirectory: snapshotDir,
    collections: Object.keys(collectionsData),
    documentCounts: Object.fromEntries(Object.entries(collectionsData).map(([k, v]) => [k, v.length]))
  };
  fs.writeFileSync(path.join(snapshotDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  // Merge into master backup directory
  console.log('🔄 Merging live data into master cache archive...');
  const cacheStats = {
    exams: mergeIntoMasterJson('exams.json', live.exams, '_id'),
    papers: mergeIntoMasterJson('papers.json', live.papers, '_id'),
    questions: mergeIntoMasterJson('questions.json', live.questions, '_id'),
    attempts: mergeIntoMasterJson('exam_attempts.json', live.attempts, '_id'),
    violations: mergeIntoMasterJson('violations.json', live.violations, '_id'),
    users: mergeIntoMasterJson('users.json', live.users, 'uid'),
    settings: mergeIntoMasterJson('settings.json', live.settings, '_id'),
    domains: mergeIntoMasterJson('allowed_domains.json', live.domains, 'domain')
  };

  const report = {
    timestamp: new Date().toISOString(),
    localSnapshotDirectory: snapshotDir,
    liveCounts: manifest.documentCounts,
    masterCacheTotals: {
      exams: cacheStats.exams.total,
      papers: cacheStats.papers.total,
      questions: cacheStats.questions.total,
      attempts: cacheStats.attempts.total,
      violations: cacheStats.violations.total,
      users: cacheStats.users.total
    },
    supabaseMigration: {
      status: 'pending',
      workingConfigUsed: null,
      transferredCounts: {},
      verifiedDatabaseCounts: {}
    }
  };

  // 4. Connect to Supabase
  console.log('☁️ [4/5] Testing and selecting Supabase connection route...');
  const workingConfig = await runConnectionTests();

  if (!workingConfig) {
    report.supabaseMigration.status = 'AUTH_FAILED';
    report.supabaseMigration.error = 'Could not authenticate with Supabase using tested credentials. Check backups/supabase_test_results.json for details.';
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    console.error('❌ Supabase connection failed. Local snapshot and master cache are 100% saved on disk.');
    return report;
  }

  report.supabaseMigration.workingConfigUsed = workingConfig.label;

  const clientConfig = workingConfig.connectionString
    ? { connectionString: workingConfig.connectionString, ssl: { rejectUnauthorized: false } }
    : {
        host: workingConfig.host,
        port: workingConfig.port,
        user: workingConfig.user,
        password: workingConfig.password,
        database: workingConfig.database,
        ssl: { rejectUnauthorized: false }
      };

  const client = new Client(clientConfig);
  await client.connect();

  try {
    console.log('📦 [5/5] Creating comprehensive destination tables & upserting all records...');

    const ddlScript = `
      CREATE TABLE IF NOT EXISTS archived_exams (
        exam_id TEXT PRIMARY KEY,
        title TEXT,
        subject TEXT,
        department TEXT,
        semester TEXT,
        status TEXT,
        duration_minutes INT,
        passing_percentage NUMERIC,
        is_visible BOOLEAN,
        is_started BOOLEAN,
        schedule_start TEXT,
        schedule_end TEXT,
        exam_otp TEXT,
        created_by TEXT,
        created_by_email TEXT,
        created_at TIMESTAMP,
        session_started_at TIMESTAMP,
        session_ended_at TIMESTAMP,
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
        status TEXT,
        duration_minutes INT,
        passing_percentage NUMERIC,
        total_questions INT,
        schedule_start TEXT,
        schedule_end TEXT,
        raw_data JSONB,
        archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_questions (
        question_id TEXT PRIMARY KEY,
        paper_id TEXT,
        question_text TEXT,
        options JSONB,
        correct_option INT,
        marks NUMERIC,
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
        suspended BOOLEAN DEFAULT false,
        suspended_at TIMESTAMP,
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

      CREATE TABLE IF NOT EXISTS archived_telemetry (
        telemetry_id TEXT PRIMARY KEY,
        date_str TEXT,
        total_system_reads INT,
        raw_data JSONB,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_custom_collections (
        collection_name TEXT,
        doc_id TEXT,
        raw_data JSONB,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (collection_name, doc_id)
      );

      -- Ensure any missing columns are added to existing tables (Non-destructive schema migration)
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS title TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS subject TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS department TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS semester TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS duration_minutes INT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS passing_percentage NUMERIC;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS is_visible BOOLEAN DEFAULT true;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS is_started BOOLEAN DEFAULT false;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS schedule_start TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS schedule_end TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS exam_otp TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS created_by TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS created_by_email TEXT;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS created_at TIMESTAMP;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS session_started_at TIMESTAMP;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS session_ended_at TIMESTAMP;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_exams ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS exam_id TEXT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS title TEXT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS subject TEXT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS department TEXT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS semester TEXT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS duration_minutes INT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS passing_percentage NUMERIC;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS total_questions INT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS schedule_start TEXT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS schedule_end TEXT;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_papers ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_questions ADD COLUMN IF NOT EXISTS paper_id TEXT;
      ALTER TABLE archived_questions ADD COLUMN IF NOT EXISTS question_text TEXT;
      ALTER TABLE archived_questions ADD COLUMN IF NOT EXISTS options JSONB;
      ALTER TABLE archived_questions ADD COLUMN IF NOT EXISTS correct_option INT;
      ALTER TABLE archived_questions ADD COLUMN IF NOT EXISTS marks NUMERIC;
      ALTER TABLE archived_questions ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_questions ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS student_id TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS student_prn TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS student_name TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS student_email TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS department TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS semester TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS exam_id TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS exam_title TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS paper_id TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS paper_title TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS score NUMERIC;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS total_marks NUMERIC;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS percentage NUMERIC;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS warnings INT DEFAULT 0;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS answers JSONB;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS elapsed_time INT;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS started_at TIMESTAMP;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_attempts ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_violations ADD COLUMN IF NOT EXISTS attempt_id TEXT;
      ALTER TABLE archived_violations ADD COLUMN IF NOT EXISTS student_id TEXT;
      ALTER TABLE archived_violations ADD COLUMN IF NOT EXISTS violation_type TEXT;
      ALTER TABLE archived_violations ADD COLUMN IF NOT EXISTS details TEXT;
      ALTER TABLE archived_violations ADD COLUMN IF NOT EXISTS timestamp TIMESTAMP;
      ALTER TABLE archived_violations ADD COLUMN IF NOT EXISTS status TEXT;
      ALTER TABLE archived_violations ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_violations ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS name TEXT;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS email TEXT;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS role TEXT;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS department TEXT;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS semester TEXT;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS prn_number TEXT;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS phone_number TEXT;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT false;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS suspended BOOLEAN DEFAULT false;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMP;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS fcm_token TEXT;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS created_at TIMESTAMP;
      ALTER TABLE archived_users ADD COLUMN IF NOT EXISTS mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_settings ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_settings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP;
      ALTER TABLE archived_settings ADD COLUMN IF NOT EXISTS mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_allowed_domains ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
      ALTER TABLE archived_allowed_domains ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_allowed_domains ADD COLUMN IF NOT EXISTS created_at TIMESTAMP;
      ALTER TABLE archived_allowed_domains ADD COLUMN IF NOT EXISTS mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS teacher_email TEXT;
      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS teacher_name TEXT;
      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS student_id TEXT;
      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS student_name TEXT;
      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS subject TEXT;
      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS details TEXT;
      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS timestamp TIMESTAMP;
      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_audit_logs ADD COLUMN IF NOT EXISTS mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_telemetry ADD COLUMN IF NOT EXISTS date_str TEXT;
      ALTER TABLE archived_telemetry ADD COLUMN IF NOT EXISTS total_system_reads INT;
      ALTER TABLE archived_telemetry ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_telemetry ADD COLUMN IF NOT EXISTS mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

      ALTER TABLE archived_custom_collections ADD COLUMN IF NOT EXISTS raw_data JSONB;
      ALTER TABLE archived_custom_collections ADD COLUMN IF NOT EXISTS mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
    `;

    for (const stmt of ddlScript.split(';').map(s => s.trim()).filter(Boolean)) {
      try {
        await client.query(stmt);
      } catch (ddlErr) {
        console.warn('Schema DDL notice:', ddlErr.message);
      }
    }

    // A. Ingest Exams (Including all modifications, schedules, OTPs)
    console.log(`📤 Upserting ${live.exams.length} exams into archived_exams...`);
    const examCols = [
      'exam_id', 'title', 'subject', 'department', 'semester', 'status', 'duration_minutes', 'passing_percentage',
      'is_visible', 'is_started', 'schedule_start', 'schedule_end', 'exam_otp', 'created_by', 'created_by_email',
      'created_at', 'session_started_at', 'session_ended_at', 'raw_data'
    ];
    const examUpdateCols = examCols.filter(c => c !== 'exam_id');
    const examRows = live.exams.map(ex => {
      const eId = ex._id || ex.id;
      const cDate = ex.createdAt ? new Date(ex.createdAt) : null;
      const sStart = ex.sessionStartedAt ? new Date(ex.sessionStartedAt) : null;
      const sEnd = ex.sessionEndedAt ? new Date(ex.sessionEndedAt) : null;
      return {
        exam_id: eId,
        title: ex.name || ex.title || 'Untitled Exam',
        subject: ex.subject || null,
        department: ex.department || null,
        semester: ex.semester || null,
        status: ex.status || 'published',
        duration_minutes: parseInt(ex.durationMinutes) || 60,
        passing_percentage: parseFloat(ex.passingPercentage) || 40,
        is_visible: ex.isVisible !== false,
        is_started: Boolean(ex.isStarted),
        schedule_start: ex.scheduleStart || null,
        schedule_end: ex.scheduleEnd || null,
        exam_otp: ex.examOtp || null,
        created_by: ex.createdBy || null,
        created_by_email: ex.createdByEmail || null,
        created_at: isNaN(cDate?.getTime()) ? null : cDate,
        session_started_at: isNaN(sStart?.getTime()) ? null : sStart,
        session_ended_at: isNaN(sEnd?.getTime()) ? null : sEnd,
        raw_data: JSON.stringify(ex)
      };
    });
    await executeBatchUpsert(client, 'archived_exams', examCols, examRows, 'exam_id', examUpdateCols, 50);

    // B. Ingest Papers (All sets, durations, passing criteria, modifications)
    console.log(`📤 Upserting ${live.papers.length} question papers into archived_papers...`);
    const paperCols = [
      'paper_id', 'exam_id', 'title', 'subject', 'department', 'semester', 'status',
      'duration_minutes', 'passing_percentage', 'total_questions', 'schedule_start', 'schedule_end', 'raw_data'
    ];
    const paperUpdateCols = paperCols.filter(c => c !== 'paper_id');
    const paperRows = live.papers.map(p => {
      const pId = p._id || p.id;
      return {
        paper_id: pId,
        exam_id: p.examId || null,
        title: p.title || 'Paper Set',
        subject: p.subject || null,
        department: p.department || null,
        semester: p.semester || null,
        status: p.status || 'published',
        duration_minutes: parseInt(p.durationMinutes) || 60,
        passing_percentage: parseFloat(p.passingPercentage) || 40,
        total_questions: parseInt(p.totalQuestions) || null,
        schedule_start: p.scheduleStart || null,
        schedule_end: p.scheduleEnd || null,
        raw_data: JSON.stringify(p)
      };
    });
    await executeBatchUpsert(client, 'archived_papers', paperCols, paperRows, 'paper_id', paperUpdateCols, 50);

    // C. Ingest Questions (All question texts, options, correct indices, marks)
    console.log(`📤 Upserting ${live.questions.length} questions into archived_questions...`);
    const questionCols = ['question_id', 'paper_id', 'question_text', 'options', 'correct_option', 'marks', 'raw_data'];
    const questionUpdateCols = questionCols.filter(c => c !== 'question_id');
    const questionRows = live.questions.map(q => {
      const qId = q._id || q.id;
      return {
        question_id: qId,
        paper_id: q.paperId || null,
        question_text: q.question || q.questionText || '',
        options: JSON.stringify(q.options || []),
        correct_option: parseInt(q.correctOption) || 0,
        marks: parseFloat(q.marks) || 1,
        raw_data: JSON.stringify(q)
      };
    });
    await executeBatchUpsert(client, 'archived_questions', questionCols, questionRows, 'question_id', questionUpdateCols, 100);

    // D. Ingest Exam Attempts (All student submissions, answers, scores, elapsed times)
    console.log(`📤 Upserting ${live.attempts.length} attempts into archived_attempts...`);
    const paperMap = new Map((live.papers || []).map(p => [String(p._id || p.id), p]));
    const examMap = new Map((live.exams || []).map(e => [String(e._id || e.id), e]));

    const attemptCols = [
      'attempt_id', 'student_id', 'student_prn', 'student_name', 'student_email',
      'department', 'semester', 'exam_id', 'exam_title', 'paper_id', 'paper_title',
      'score', 'total_marks', 'percentage', 'status', 'warnings', 'answers', 'elapsed_time',
      'started_at', 'submitted_at', 'raw_data'
    ];
    const attemptUpdateCols = [
      'student_prn', 'student_name', 'student_email', 'department', 'semester',
      'exam_id', 'exam_title', 'paper_title', 'score', 'total_marks', 'percentage', 'status',
      'warnings', 'answers', 'elapsed_time', 'submitted_at', 'raw_data'
    ];
    const attemptRows = live.attempts.map(att => {
      const aId = att._id || att.id;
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
        attempt_id: aId,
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
    await executeBatchUpsert(client, 'archived_attempts', attemptCols, attemptRows, 'attempt_id', attemptUpdateCols, 50);

    // E. Ingest Violations (All proctoring events, switches, timestamps)
    console.log(`📤 Upserting ${live.violations.length} violations into archived_violations...`);
    const violationCols = ['violation_id', 'attempt_id', 'student_id', 'violation_type', 'details', 'timestamp', 'status', 'raw_data'];
    const violationRows = live.violations.map(v => {
      const vId = v._id || v.id;
      const vDate = v.timestamp ? new Date(v.timestamp) : null;
      return {
        violation_id: vId,
        attempt_id: v.attemptId || null,
        student_id: v.studentId || null,
        violation_type: v.type || v.violationType || 'unknown',
        details: v.details || v.reason || '',
        timestamp: isNaN(vDate?.getTime()) ? null : vDate,
        status: v.status || 'logged',
        raw_data: JSON.stringify(v)
      };
    });
    await executeBatchUpsert(client, 'archived_violations', violationCols, violationRows, 'violation_id', [], 50);

    // F. Ingest Users (Students, Teachers, Admins, Suspensions, Verifications)
    console.log(`📤 Upserting ${live.users.length} users into archived_users...`);
    const userCols = [
      'uid', 'name', 'email', 'role', 'department', 'semester', 'prn_number', 'phone_number',
      'email_verified', 'suspended', 'suspended_at', 'fcm_token', 'raw_data', 'created_at'
    ];
    const userUpdateCols = [
      'name', 'email', 'role', 'department', 'semester', 'prn_number', 'phone_number',
      'email_verified', 'suspended', 'suspended_at', 'fcm_token', 'raw_data'
    ];
    const userRows = live.users.map(u => {
      const uid = u._id || u.uid;
      const cDate = u.createdAt ? new Date(u.createdAt) : null;
      const sDate = u.suspendedAt ? new Date(u.suspendedAt) : null;
      return {
        uid,
        name: u.name || null,
        email: u.email || null,
        role: u.role || null,
        department: u.department || null,
        semester: u.semester || null,
        prn_number: u.prnNumber || null,
        phone_number: u.phoneNumber || null,
        email_verified: u.emailVerified === true,
        suspended: u.suspended === true,
        suspended_at: isNaN(sDate?.getTime()) ? null : sDate,
        fcm_token: u.fcmToken || null,
        raw_data: JSON.stringify(u),
        created_at: isNaN(cDate?.getTime()) ? null : cDate
      };
    });
    await executeBatchUpsert(client, 'archived_users', userCols, userRows, 'uid', userUpdateCols, 50);

    // G. Ingest Settings (Broadcast Notices, Archival Policies, App Configs)
    console.log(`📤 Upserting ${live.settings.length} system settings into archived_settings...`);
    const settingCols = ['doc_id', 'raw_data', 'updated_at'];
    const settingRows = live.settings.map(s => ({
      doc_id: s._id || s.id,
      raw_data: JSON.stringify(s),
      updated_at: new Date()
    }));
    await executeBatchUpsert(client, 'archived_settings', settingCols, settingRows, 'doc_id', ['raw_data', 'updated_at'], 20);

    // H. Ingest Allowed Domains (Campus Domain Whitelist)
    console.log(`📤 Upserting ${live.domains.length} allowed domains into archived_allowed_domains...`);
    const domainCols = ['domain', 'is_active', 'raw_data', 'created_at'];
    const domainRows = live.domains.map(d => {
      const dom = d.domain || d._id || d.id;
      const cDate = d.createdAt ? new Date(d.createdAt) : null;
      return {
        domain: dom,
        is_active: d.isActive !== false,
        raw_data: JSON.stringify(d),
        created_at: isNaN(cDate?.getTime()) ? null : cDate
      };
    });
    await executeBatchUpsert(client, 'archived_allowed_domains', domainCols, domainRows, 'domain', ['is_active', 'raw_data'], 20);

    // I. Ingest Audit Logs (Complete Uncapped Administrator & Faculty Log History)
    console.log(`📤 Upserting ${live.logs.length} audit logs into archived_audit_logs...`);
    const auditCols = ['log_id', 'action', 'teacher_email', 'teacher_name', 'details', 'timestamp', 'raw_data'];
    const auditRows = live.logs.map(l => {
      const logId = l._id || l.id;
      const lDate = l.timestamp ? new Date(l.timestamp) : null;
      return {
        log_id: logId,
        action: l.action || 'system_event',
        teacher_email: l.teacherEmail || l.userEmail || null,
        teacher_name: l.teacherName || l.userName || null,
        details: l.details || '',
        timestamp: isNaN(lDate?.getTime()) ? null : lDate,
        raw_data: JSON.stringify(l)
      };
    });
    await executeBatchUpsert(client, 'archived_audit_logs', auditCols, auditRows, 'log_id', [], 50);

    // J. Ingest Telemetry Records
    if (live.telemetry && live.telemetry.length > 0) {
      console.log(`📤 Upserting ${live.telemetry.length} telemetry records into archived_telemetry...`);
      const telemetryCols = ['telemetry_id', 'date_str', 'total_system_reads', 'raw_data'];
      const telemetryRows = live.telemetry.map(t => ({
        telemetry_id: t._id || t.id,
        date_str: t.date || t._id || t.id,
        total_system_reads: parseInt(t.totalSystemReads) || 0,
        raw_data: JSON.stringify(t)
      }));
      await executeBatchUpsert(client, 'archived_telemetry', telemetryCols, telemetryRows, 'telemetry_id', ['total_system_reads', 'raw_data'], 50);
    }

    // K. Ingest Any Additional Custom Collections Discovered
    for (const colName of collectionNames) {
      if (standardCollections.includes(colName)) continue;
      const customDocs = collectionsData[colName] || [];
      if (customDocs.length > 0) {
        console.log(`📤 Upserting ${customDocs.length} custom docs from collection '${colName}'...`);
        const customCols = ['collection_name', 'doc_id', 'raw_data'];
        const customRows = customDocs.map(doc => ({
          collection_name: colName,
          doc_id: doc._id || doc.id,
          raw_data: JSON.stringify(doc)
        }));
        await executeBatchUpsert(client, 'archived_custom_collections', customCols, customRows, 'collection_name, doc_id', ['raw_data'], 50);
      }
    }

    // 5. Verification of Database Counts in Supabase
    console.log('🔍 [Verification] Querying live table row counts in Supabase...');
    const [uCount, aCount, eCount, pCount, qCount, vCount, sCount, dCount, lCount] = await Promise.all([
      client.query('SELECT COUNT(*) FROM archived_users;'),
      client.query('SELECT COUNT(*) FROM archived_attempts;'),
      client.query('SELECT COUNT(*) FROM archived_exams;'),
      client.query('SELECT COUNT(*) FROM archived_papers;'),
      client.query('SELECT COUNT(*) FROM archived_questions;'),
      client.query('SELECT COUNT(*) FROM archived_violations;'),
      client.query('SELECT COUNT(*) FROM archived_settings;'),
      client.query('SELECT COUNT(*) FROM archived_allowed_domains;'),
      client.query('SELECT COUNT(*) FROM archived_audit_logs;')
    ]);

    report.supabaseMigration.status = 'SUCCESS';
    report.supabaseMigration.verifiedDatabaseCounts = {
      users: parseInt(uCount.rows[0].count),
      attempts: parseInt(aCount.rows[0].count),
      exams: parseInt(eCount.rows[0].count),
      papers: parseInt(pCount.rows[0].count),
      questions: parseInt(qCount.rows[0].count),
      violations: parseInt(vCount.rows[0].count),
      settings: parseInt(sCount.rows[0].count),
      allowedDomains: parseInt(dCount.rows[0].count),
      auditLogs: parseInt(lCount.rows[0].count)
    };

    const durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1);
    report.durationSeconds = durationSeconds;

    console.log(`================================================================`);
    console.log(`🎉 FULL MIGRATION SUCCESSFULLY COMPLETED IN ${durationSeconds}s!`);
    console.log('📊 Verified Supabase Database Counts:', report.supabaseMigration.verifiedDatabaseCounts);
    console.log(`================================================================`);

  } catch (syncErr) {
    console.error('❌ Supabase migration error:', syncErr);
    report.supabaseMigration.status = 'ERROR';
    report.supabaseMigration.error = syncErr.message;
  } finally {
    try { await client.end(); } catch (_) {}
  }

  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  return report;
}

module.exports = { performFullFirebaseBackupAndSupabaseSync };
