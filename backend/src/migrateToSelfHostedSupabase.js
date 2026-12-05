require('dotenv').config();
const { Client } = require('pg');
const { db } = require('./firebase');
const sourcePool = require('./supabase');

const TARGET_HOST = process.env.TARGET_PG_HOST || 'supabase-db-chk5df4utkqgawgujzzhr0ac';
const TARGET_PORT = parseInt(process.env.TARGET_PG_PORT || '5432', 10);
const TARGET_USER = process.env.TARGET_PG_USER || 'postgres';
const TARGET_PASSWORD = process.env.TARGET_PG_PASSWORD || '';
const TARGET_DATABASE = process.env.TARGET_PG_DATABASE || 'postgres';
const USE_SSL = process.env.TARGET_PG_SSL === 'true';

function safeJson(obj) {
  return JSON.stringify(obj ?? {}).replace(/\\u0000/g, '');
}

function toDate(val) {
  if (!val) return null;
  if (typeof val.toDate === 'function') return val.toDate();
  if (val.seconds !== undefined) return new Date(val.seconds * 1000);
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

async function batchUpsert(client, table, cols, rows, conflictCol, updateCols, chunkSize = 200) {
  if (!rows || rows.length === 0) return 0;
  let total = 0;

  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const placeholders = [];
    const params = [];
    let pIdx = 1;

    for (const row of chunk) {
      const rowPlaceholders = [];
      for (const col of cols) {
        rowPlaceholders.push(`$${pIdx++}`);
        params.push(row[col] !== undefined ? row[col] : null);
      }
      placeholders.push(`(${rowPlaceholders.join(', ')})`);
    }

    const conflictClause = updateCols && updateCols.length > 0
      ? `DO UPDATE SET ${updateCols.map(c => `${c} = EXCLUDED.${c}`).join(', ')}`
      : 'DO NOTHING';

    const sql = `
      INSERT INTO public.${table} (${cols.join(', ')})
      VALUES ${placeholders.join(',\n')}
      ON CONFLICT (${conflictCol}) ${conflictClause};
    `;

    await client.query(sql, params);
    total += chunk.length;
  }
  return total;
}

async function createSchema(client) {
  console.log('📐 Creating extensions, archived tables, live operational tables, and indexes...');

  await client.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm;`);

  // 1. Archive tables (compatible with existing archive.js & weeklyBackupService.js)
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.archived_exams (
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

    CREATE TABLE IF NOT EXISTS public.archived_papers (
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

    CREATE TABLE IF NOT EXISTS public.archived_questions (
      question_id TEXT PRIMARY KEY,
      paper_id TEXT,
      question_text TEXT,
      options JSONB,
      correct_option INT,
      marks NUMERIC,
      raw_data JSONB,
      archived_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.archived_attempts (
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

    CREATE TABLE IF NOT EXISTS public.archived_violations (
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

    CREATE TABLE IF NOT EXISTS public.archived_users (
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

    CREATE TABLE IF NOT EXISTS public.archived_settings (
      doc_id TEXT PRIMARY KEY,
      raw_data JSONB,
      updated_at TIMESTAMP,
      mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.archived_allowed_domains (
      domain TEXT PRIMARY KEY,
      is_active BOOLEAN DEFAULT true,
      raw_data JSONB,
      created_at TIMESTAMP,
      mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.archived_audit_logs (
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

    CREATE TABLE IF NOT EXISTS public.archived_telemetry (
      telemetry_id TEXT PRIMARY KEY,
      date_str TEXT,
      total_system_reads INT,
      raw_data JSONB,
      mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.archived_custom_collections (
      collection_name TEXT,
      doc_id TEXT,
      raw_data JSONB,
      mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (collection_name, doc_id)
    );
  `);

  // 2. Live operational tables (to replace Firestore completely)
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.users (
      uid TEXT PRIMARY KEY,
      name TEXT,
      email TEXT,
      role TEXT DEFAULT 'student',
      department TEXT,
      departments JSONB DEFAULT '[]'::jsonb,
      semester TEXT,
      prn_number TEXT,
      phone_number TEXT,
      email_verified BOOLEAN DEFAULT false,
      suspended BOOLEAN DEFAULT false,
      suspended_at TIMESTAMP,
      unusual_activity BOOLEAN DEFAULT false,
      security_locked BOOLEAN DEFAULT false,
      is_blocked BOOLEAN DEFAULT false,
      login_attempts INT DEFAULT 0,
      fcm_token TEXT,
      college_domain TEXT,
      raw_data JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.exams (
      id TEXT PRIMARY KEY,
      name TEXT,
      title TEXT,
      subject TEXT,
      department TEXT,
      departments JSONB DEFAULT '[]'::jsonb,
      semester TEXT,
      status TEXT DEFAULT 'draft',
      duration_minutes INT DEFAULT 45,
      passing_percentage NUMERIC DEFAULT 40,
      is_visible BOOLEAN DEFAULT true,
      is_started BOOLEAN DEFAULT false,
      is_hidden BOOLEAN DEFAULT false,
      schedule_start TEXT,
      schedule_end TEXT,
      exam_otp TEXT,
      created_by TEXT,
      created_by_id TEXT,
      created_by_email TEXT,
      raw_data JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.papers (
      id TEXT PRIMARY KEY,
      exam_id TEXT,
      title TEXT,
      set_name TEXT,
      subject TEXT,
      department TEXT,
      departments JSONB DEFAULT '[]'::jsonb,
      semester TEXT,
      status TEXT DEFAULT 'draft',
      duration_minutes INT DEFAULT 45,
      passing_percentage NUMERIC DEFAULT 40,
      total_questions INT DEFAULT 0,
      question_count INT DEFAULT 0,
      is_visible BOOLEAN DEFAULT true,
      is_started BOOLEAN DEFAULT false,
      is_hidden BOOLEAN DEFAULT false,
      schedule_start TEXT,
      schedule_end TEXT,
      exam_otp TEXT,
      created_by TEXT,
      created_by_id TEXT,
      created_by_email TEXT,
      raw_data JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.questions (
      id TEXT PRIMARY KEY,
      paper_id TEXT,
      question_text TEXT,
      question_image_url TEXT,
      options JSONB DEFAULT '[]'::jsonb,
      correct_option_index INT,
      marks NUMERIC DEFAULT 1,
      subject TEXT,
      order_index INT DEFAULT 0,
      raw_data JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.question_bank (
      id TEXT PRIMARY KEY,
      subject TEXT,
      department TEXT,
      semester TEXT,
      question_text TEXT,
      options JSONB DEFAULT '[]'::jsonb,
      correct_option_index INT,
      marks NUMERIC DEFAULT 1,
      created_by TEXT,
      raw_data JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.exam_attempts (
      id TEXT PRIMARY KEY,
      student_id TEXT,
      student_name TEXT,
      student_email TEXT,
      prn_number TEXT,
      department TEXT,
      semester TEXT,
      exam_id TEXT,
      paper_id TEXT,
      status TEXT DEFAULT 'started',
      answers JSONB DEFAULT '{}'::jsonb,
      score NUMERIC,
      total_marks NUMERIC,
      total_questions INT,
      passing_percentage NUMERIC,
      warnings INT DEFAULT 0,
      elapsed_time INT DEFAULT 0,
      override_time_seconds INT DEFAULT 0,
      device_admin_bypass BOOLEAN DEFAULT false,
      last_heartbeat_at TIMESTAMP,
      latency_ms INT,
      pending_sync_count INT DEFAULT 0,
      last_warning_reason TEXT,
      exit_reason TEXT,
      started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      submitted_at TIMESTAMP,
      raw_data JSONB,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.violations (
      id TEXT PRIMARY KEY,
      attempt_id TEXT,
      student_id TEXT,
      paper_id TEXT,
      exam_id TEXT,
      reason TEXT,
      violation_type TEXT,
      details TEXT,
      status TEXT,
      timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      raw_data JSONB
    );

    CREATE TABLE IF NOT EXISTS public.audit_logs (
      id TEXT PRIMARY KEY,
      action TEXT,
      teacher_id TEXT,
      teacher_email TEXT,
      teacher_name TEXT,
      student_id TEXT,
      student_name TEXT,
      subject TEXT,
      details TEXT,
      timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      raw_data JSONB
    );

    CREATE TABLE IF NOT EXISTS public.settings (
      doc_id TEXT PRIMARY KEY,
      raw_data JSONB,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS public.allowed_domains (
      domain TEXT PRIMARY KEY,
      is_active BOOLEAN DEFAULT true,
      raw_data JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // 3. Indexes for fast queries
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_archived_attempts_exam_id ON public.archived_attempts (exam_id);
    CREATE INDEX IF NOT EXISTS idx_archived_attempts_paper_id ON public.archived_attempts (paper_id);
    CREATE INDEX IF NOT EXISTS idx_archived_attempts_student_id ON public.archived_attempts (student_id);
    CREATE INDEX IF NOT EXISTS idx_archived_attempts_name_trgm ON public.archived_attempts USING gin (student_name gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS idx_archived_attempts_prn_trgm ON public.archived_attempts USING gin (student_prn gin_trgm_ops);

    CREATE INDEX IF NOT EXISTS idx_users_email ON public.users (LOWER(email));
    CREATE INDEX IF NOT EXISTS idx_users_role ON public.users (role);
    CREATE INDEX IF NOT EXISTS idx_papers_exam_id ON public.papers (exam_id);
    CREATE INDEX IF NOT EXISTS idx_papers_status ON public.papers (status);
    CREATE INDEX IF NOT EXISTS idx_questions_paper_id ON public.questions (paper_id);
    CREATE INDEX IF NOT EXISTS idx_exam_attempts_student_id ON public.exam_attempts (student_id);
    CREATE INDEX IF NOT EXISTS idx_exam_attempts_paper_id ON public.exam_attempts (paper_id);
    CREATE INDEX IF NOT EXISTS idx_exam_attempts_status ON public.exam_attempts (status);
    CREATE INDEX IF NOT EXISTS idx_exam_attempts_started_at ON public.exam_attempts (started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_violations_student_id ON public.violations (student_id);
  `);

  console.log('✅ Schema and indexes ready.');
}

async function copyCloudSupabaseTable(source, target, table, conflictCol) {
  const { rows } = await source.query(`SELECT * FROM public.${table}`);
  if (rows.length === 0) {
    console.log(`  • ${table}: 0 rows (skipped)`);
    return 0;
  }
  const cols = Object.keys(rows[0]);

  // Ensure all source columns exist on target table before inserting
  const colMetaRes = await source.query(
    `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
    [table]
  );
  const typeMap = {};
  colMetaRes.rows.forEach(r => {
    typeMap[r.column_name] = r.data_type;
  });

  for (const col of cols) {
    const dt = (typeMap[col] || 'text').toLowerCase();
    let pgType = 'TEXT';
    if (dt.includes('json')) pgType = 'JSONB';
    else if (dt.includes('int')) pgType = 'INT';
    else if (dt.includes('numeric') || dt.includes('double') || dt.includes('real')) pgType = 'NUMERIC';
    else if (dt.includes('bool')) pgType = 'BOOLEAN';
    else if (dt.includes('timestamp')) pgType = 'TIMESTAMP';
    await target.query(`ALTER TABLE public.${table} ADD COLUMN IF NOT EXISTS "${col}" ${pgType};`);
  }

  // Ensure JSON/JSONB objects are serialized cleanly for pg parameterized insert
  const normalizedRows = rows.map(r => {
    const obj = {};
    for (const c of cols) {
      const v = r[c];
      if (v !== null && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) {
        obj[c] = safeJson(v);
      } else if (typeof v === 'string') {
        obj[c] = v.replace(/\0/g, '');
      } else {
        obj[c] = v;
      }
    }
    return obj;
  });

  const count = await batchUpsert(target, table, cols, normalizedRows, conflictCol, [], 200);
  console.log(`  ✅ ${table}: copied ${count} rows`);
  return count;
}

async function migrateFromCloudSupabase(target) {
  if (!sourcePool) {
    console.log('⚠️ Cloud Supabase source pool not configured, skipping Cloud Supabase copy.');
    return;
  }

  console.log('\n☁️ [Step 1] Copying archived tables from Cloud Supabase -> Self-Hosted Supabase...');
  const tables = [
    ['archived_exams', 'exam_id'],
    ['archived_papers', 'paper_id'],
    ['archived_questions', 'question_id'],
    ['archived_attempts', 'attempt_id'],
    ['archived_violations', 'violation_id'],
    ['archived_users', 'uid'],
    ['archived_settings', 'doc_id'],
    ['archived_allowed_domains', 'domain'],
    ['archived_audit_logs', 'log_id'],
    ['archived_telemetry', 'telemetry_id'],
    ['archived_custom_collections', 'collection_name, doc_id']
  ];

  for (const [table, pk] of tables) {
    try {
      await copyCloudSupabaseTable(sourcePool, target, table, pk);
    } catch (err) {
      console.warn(`  ⚠️ ${table} copy warning: ${err.message}`);
    }
  }
}

async function migrateFromFirestore(target) {
  if (!db) {
    console.log('⚠️ Firestore not initialized, skipping Firestore migration.');
    return;
  }

  console.log('\n🔥 [Step 2] Migrating live collections from Firestore -> Self-Hosted Supabase...');

  // 1. users
  const usersSnap = await db.collection('users').get();
  const userRows = usersSnap.docs.map(d => {
    const u = d.data();
    return {
      uid: d.id,
      name: u.name || null,
      email: u.email || null,
      role: u.role || 'student',
      department: u.department || null,
      departments: JSON.stringify(Array.isArray(u.departments) ? u.departments : (u.department ? [u.department] : [])),
      semester: u.semester || null,
      prn_number: u.prnNumber || u.prn || null,
      phone_number: u.phoneNumber || u.phone || null,
      email_verified: Boolean(u.emailVerified),
      suspended: Boolean(u.suspended),
      suspended_at: toDate(u.suspendedAt),
      unusual_activity: Boolean(u.unusualActivity),
      security_locked: Boolean(u.securityLocked),
      is_blocked: Boolean(u.isBlocked),
      login_attempts: parseInt(u.loginAttempts, 10) || 0,
      fcm_token: u.fcmToken || null,
      college_domain: u.collegeDomain || null,
      raw_data: JSON.stringify(u),
      created_at: toDate(u.createdAt) || new Date(),
      updated_at: new Date()
    };
  });
  await batchUpsert(
    target,
    'users',
    Object.keys(userRows[0] || { uid: 1 }),
    userRows,
    'uid',
    ['name', 'email', 'role', 'department', 'departments', 'semester', 'prn_number', 'phone_number', 'email_verified', 'suspended', 'unusual_activity', 'security_locked', 'is_blocked', 'fcm_token', 'raw_data', 'updated_at'],
    200
  );
  console.log(`  ✅ users: upserted ${userRows.length} rows`);

  // 2. exams
  const examsSnap = await db.collection('exams').get();
  const examRows = examsSnap.docs.map(d => {
    const e = d.data();
    return {
      id: d.id,
      name: e.name || e.title || null,
      title: e.title || e.name || null,
      subject: e.subject || null,
      department: e.department || null,
      departments: JSON.stringify(Array.isArray(e.departments) ? e.departments : (e.department ? [e.department] : [])),
      semester: e.semester || null,
      status: e.status || 'draft',
      duration_minutes: parseInt(e.durationMinutes || e.duration, 10) || 45,
      passing_percentage: Number(e.passingPercentage) || 40,
      is_visible: e.isVisible !== false,
      is_started: Boolean(e.isStarted),
      is_hidden: Boolean(e.isHidden),
      schedule_start: e.scheduleStart || null,
      schedule_end: e.scheduleEnd || null,
      exam_otp: e.examOtp || null,
      created_by: e.createdBy || null,
      created_by_id: e.createdById || null,
      created_by_email: e.createdByEmail || null,
      raw_data: JSON.stringify(e),
      created_at: toDate(e.createdAt) || new Date(),
      updated_at: new Date()
    };
  });
  if (examRows.length > 0) {
    await batchUpsert(target, 'exams', Object.keys(examRows[0]), examRows, 'id', ['name', 'title', 'subject', 'department', 'departments', 'semester', 'status', 'duration_minutes', 'passing_percentage', 'is_visible', 'is_started', 'is_hidden', 'schedule_start', 'schedule_end', 'exam_otp', 'raw_data', 'updated_at'], 200);
  }
  console.log(`  ✅ exams: upserted ${examRows.length} rows`);

  // 3. papers
  const papersSnap = await db.collection('papers').get();
  const paperRows = papersSnap.docs.map(d => {
    const p = d.data();
    return {
      id: d.id,
      exam_id: p.examId || null,
      title: p.title || null,
      set_name: p.setName || null,
      subject: p.subject || null,
      department: p.department || null,
      departments: JSON.stringify(Array.isArray(p.departments) ? p.departments : (p.department ? [p.department] : [])),
      semester: p.semester || null,
      status: p.status || 'draft',
      duration_minutes: parseInt(p.durationMinutes || p.duration, 10) || 45,
      passing_percentage: Number(p.passingPercentage) || 40,
      total_questions: parseInt(p.totalQuestions, 10) || 0,
      question_count: parseInt(p.questionCount || p.totalQuestions, 10) || 0,
      is_visible: p.isVisible !== false,
      is_started: Boolean(p.isStarted),
      is_hidden: Boolean(p.isHidden),
      schedule_start: p.scheduleStart || null,
      schedule_end: p.scheduleEnd || null,
      exam_otp: p.examOtp || null,
      created_by: p.createdBy || null,
      created_by_id: p.createdById || null,
      created_by_email: p.createdByEmail || null,
      raw_data: JSON.stringify(p),
      created_at: toDate(p.createdAt) || new Date(),
      updated_at: new Date()
    };
  });
  if (paperRows.length > 0) {
    await batchUpsert(target, 'papers', Object.keys(paperRows[0]), paperRows, 'id', ['exam_id', 'title', 'set_name', 'subject', 'department', 'departments', 'semester', 'status', 'duration_minutes', 'passing_percentage', 'total_questions', 'question_count', 'is_visible', 'is_started', 'is_hidden', 'schedule_start', 'schedule_end', 'exam_otp', 'raw_data', 'updated_at'], 200);
  }
  console.log(`  ✅ papers: upserted ${paperRows.length} rows`);

  // 4. questions (large collection -> chunk 200)
  const qSnap = await db.collection('questions').get();
  const qRows = qSnap.docs.map(d => {
    const q = d.data();
    return {
      id: d.id,
      paper_id: q.paperId || null,
      question_text: q.questionText || '',
      question_image_url: q.questionImageUrl || null,
      options: JSON.stringify(q.options || []),
      correct_option_index: q.correctOptionIndex !== undefined ? parseInt(q.correctOptionIndex, 10) : null,
      marks: Number(q.marks) > 0 ? Number(q.marks) : 1,
      subject: q.subject || null,
      order_index: parseInt(q.order, 10) || 0,
      raw_data: JSON.stringify(q),
      created_at: toDate(q.createdAt) || new Date()
    };
  });
  if (qRows.length > 0) {
    await batchUpsert(target, 'questions', Object.keys(qRows[0]), qRows, 'id', ['paper_id', 'question_text', 'question_image_url', 'options', 'correct_option_index', 'marks', 'subject', 'order_index', 'raw_data'], 150);
  }
  console.log(`  ✅ questions: upserted ${qRows.length} rows`);

  // 5. question_bank
  const qbSnap = await db.collection('question_bank').get();
  const qbRows = qbSnap.docs.map(d => {
    const q = d.data();
    return {
      id: d.id,
      subject: q.subject || null,
      department: q.department || null,
      semester: q.semester || null,
      question_text: q.questionText || '',
      options: JSON.stringify(q.options || []),
      correct_option_index: q.correctOptionIndex !== undefined ? parseInt(q.correctOptionIndex, 10) : null,
      marks: Number(q.marks) > 0 ? Number(q.marks) : 1,
      created_by: q.createdBy || null,
      raw_data: JSON.stringify(q),
      created_at: toDate(q.createdAt) || new Date()
    };
  });
  if (qbRows.length > 0) {
    await batchUpsert(target, 'question_bank', Object.keys(qbRows[0]), qbRows, 'id', ['subject', 'department', 'semester', 'question_text', 'options', 'correct_option_index', 'marks', 'raw_data'], 200);
  }
  console.log(`  ✅ question_bank: upserted ${qbRows.length} rows`);

  // 6. exam_attempts (any currently in live Firestore)
  const attSnap = await db.collection('exam_attempts').get();
  const attRows = attSnap.docs.map(d => {
    const a = d.data();
    return {
      id: d.id,
      student_id: a.studentId || null,
      student_name: a.studentName || null,
      student_email: a.studentEmail || null,
      prn_number: a.prnNumber || a.prn || null,
      department: a.department || null,
      semester: a.semester || null,
      exam_id: a.examId || null,
      paper_id: a.paperId || null,
      status: a.status || 'started',
      answers: JSON.stringify(a.answers || {}),
      score: typeof a.score === 'number' ? a.score : null,
      total_marks: typeof a.totalMarks === 'number' ? a.totalMarks : null,
      total_questions: parseInt(a.totalQuestions, 10) || null,
      passing_percentage: typeof a.passingPercentage === 'number' ? a.passingPercentage : null,
      warnings: parseInt(a.warnings, 10) || 0,
      elapsed_time: parseInt(a.elapsedTime, 10) || 0,
      override_time_seconds: parseInt(a.overrideTimeSeconds, 10) || 0,
      device_admin_bypass: Boolean(a.deviceAdminBypass),
      last_heartbeat_at: toDate(a.lastHeartbeatAt),
      latency_ms: parseInt(a.latencyMs, 10) || null,
      pending_sync_count: parseInt(a.pendingSyncCount, 10) || 0,
      last_warning_reason: a.lastWarningReason || null,
      exit_reason: a.exitReason || null,
      started_at: toDate(a.startedAt) || new Date(),
      submitted_at: toDate(a.submittedAt),
      raw_data: JSON.stringify(a),
      updated_at: new Date()
    };
  });
  if (attRows.length > 0) {
    await batchUpsert(target, 'exam_attempts', Object.keys(attRows[0]), attRows, 'id', ['status', 'answers', 'score', 'total_marks', 'warnings', 'elapsed_time', 'submitted_at', 'raw_data', 'updated_at'], 200);
  }
  console.log(`  ✅ exam_attempts: upserted ${attRows.length} rows`);

  // 7. violations
  const vioSnap = await db.collection('violations').get();
  const vioRows = vioSnap.docs.map(d => {
    const v = d.data();
    return {
      id: d.id,
      attempt_id: v.attemptId || null,
      student_id: v.studentId || null,
      paper_id: v.paperId || null,
      exam_id: v.examId || null,
      reason: v.reason || null,
      violation_type: v.violationType || v.type || null,
      details: v.details || v.reason || null,
      status: v.status || null,
      timestamp: toDate(v.timestamp) || new Date(),
      raw_data: JSON.stringify(v)
    };
  });
  if (vioRows.length > 0) {
    await batchUpsert(target, 'violations', Object.keys(vioRows[0]), vioRows, 'id', ['status', 'raw_data'], 200);
  }
  console.log(`  ✅ violations: upserted ${vioRows.length} rows`);

  // 8. audit_logs
  const auditSnap = await db.collection('audit_logs').get();
  const auditRows = auditSnap.docs.map(d => {
    const l = d.data();
    return {
      id: d.id,
      action: l.action || null,
      teacher_id: l.teacherId || null,
      teacher_email: l.teacherEmail || null,
      teacher_name: l.teacherName || null,
      student_id: l.studentId || null,
      student_name: l.studentName || null,
      subject: l.subject || null,
      details: typeof l.details === 'string' ? l.details : JSON.stringify(l.details || ''),
      timestamp: toDate(l.timestamp) || new Date(),
      raw_data: JSON.stringify(l)
    };
  });
  if (auditRows.length > 0) {
    await batchUpsert(target, 'audit_logs', Object.keys(auditRows[0]), auditRows, 'id', ['raw_data'], 200);
  }
  console.log(`  ✅ audit_logs: upserted ${auditRows.length} rows`);

  // 9. settings
  const setSnap = await db.collection('settings').get();
  const setRows = setSnap.docs.map(d => ({
    doc_id: d.id,
    raw_data: JSON.stringify(d.data()),
    updated_at: toDate(d.data().updatedAt) || new Date()
  }));
  if (setRows.length > 0) {
    await batchUpsert(target, 'settings', ['doc_id', 'raw_data', 'updated_at'], setRows, 'doc_id', ['raw_data', 'updated_at'], 50);
  }
  console.log(`  ✅ settings: upserted ${setRows.length} rows`);

  // 10. allowed_domains
  const domSnap = await db.collection('allowed_domains').get();
  const domRows = domSnap.docs.map(d => ({
    domain: d.id,
    is_active: d.data().isActive !== false,
    raw_data: JSON.stringify(d.data()),
    created_at: toDate(d.data().createdAt) || new Date()
  }));
  if (domRows.length > 0) {
    await batchUpsert(target, 'allowed_domains', ['domain', 'is_active', 'raw_data', 'created_at'], domRows, 'domain', ['is_active', 'raw_data'], 50);
  }
  console.log(`  ✅ allowed_domains: upserted ${domRows.length} rows`);
}

async function run() {
  if (!TARGET_PASSWORD) {
    console.error('❌ TARGET_PG_PASSWORD environment variable is required!');
    process.exit(1);
  }

  console.log(`🚀 Connecting to Self-Hosted Supabase Postgres: ${TARGET_HOST}:${TARGET_PORT}/${TARGET_DATABASE}`);
  const targetClient = new Client({
    host: TARGET_HOST,
    port: TARGET_PORT,
    user: TARGET_USER,
    password: TARGET_PASSWORD,
    database: TARGET_DATABASE,
    ssl: USE_SSL ? { rejectUnauthorized: false } : false
  });

  await targetClient.connect();
  console.log('✅ Connected to Self-Hosted Supabase PostgreSQL.');

  try {
    await createSchema(targetClient);
    await migrateFromCloudSupabase(targetClient);
    await migrateFromFirestore(targetClient);

    console.log('\n📊 Verification — Row Counts in Self-Hosted Supabase:');
    const checkTables = [
      'archived_attempts',
      'archived_questions',
      'archived_users',
      'archived_papers',
      'archived_exams',
      'users',
      'exams',
      'papers',
      'questions',
      'question_bank',
      'exam_attempts',
      'audit_logs',
      'settings',
      'allowed_domains'
    ];
    for (const t of checkTables) {
      const res = await targetClient.query(`SELECT COUNT(*) FROM public.${t}`);
      console.log(`  • ${t}: ${res.rows[0].count} rows`);
    }
    console.log('\n🎉 Migration to Self-Hosted Supabase completed successfully!');
  } finally {
    await targetClient.end();
    if (sourcePool) await sourcePool.end().catch(() => {});
  }
}

run().catch(err => {
  console.error('❌ Migration failed:', err);
  process.exit(1);
});
