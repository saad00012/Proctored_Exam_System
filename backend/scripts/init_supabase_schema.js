const { Client } = require('pg');

const config = {
  user: 'postgres.dhaihdoipjjtroudqfgu',
  password: 'Diet@6797#sysadmin',
  host: 'aws-0-eu-west-1.pooler.supabase.com',
  port: 6543,
  database: 'postgres',
  ssl: { rejectUnauthorized: false }
};

const ddl = `
-- 1. Archived Exams Table
CREATE TABLE IF NOT EXISTS archived_exams (
    exam_id TEXT PRIMARY KEY,
    title TEXT,
    subject TEXT,
    department TEXT,
    semester TEXT,
    created_by TEXT,
    created_by_email TEXT,
    created_at TIMESTAMP,
    raw_data JSONB
);

-- 2. Archived Papers Table
CREATE TABLE IF NOT EXISTS archived_papers (
    paper_id TEXT PRIMARY KEY,
    exam_id TEXT,
    title TEXT,
    subject TEXT,
    department TEXT,
    semester TEXT,
    duration_minutes INT,
    passing_percentage NUMERIC,
    raw_data JSONB
);

-- 3. Archived Questions Table
CREATE TABLE IF NOT EXISTS archived_questions (
    question_id TEXT PRIMARY KEY,
    paper_id TEXT,
    text TEXT,
    options JSONB,
    correct_option_index INT,
    marks NUMERIC,
    raw_data JSONB
);

-- 4. Archived Exam Attempts Table (The Core Archive)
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
    warnings INT DEFAULT 0,
    answers JSONB,
    elapsed_time INT,
    started_at TIMESTAMP,
    submitted_at TIMESTAMP,
    archived_at TIMESTAMP DEFAULT NOW(),
    raw_data JSONB
);

-- 5. Archived Violations Table
CREATE TABLE IF NOT EXISTS archived_violations (
    violation_id TEXT PRIMARY KEY,
    attempt_id TEXT,
    student_id TEXT,
    student_email TEXT,
    reason TEXT,
    timestamp TIMESTAMP,
    raw_data JSONB
);

-- Indexes for blazing fast SuperAdmin searches (<2ms)
CREATE INDEX IF NOT EXISTS idx_archived_attempts_prn ON archived_attempts(student_prn);
CREATE INDEX IF NOT EXISTS idx_archived_attempts_student_id ON archived_attempts(student_id);
CREATE INDEX IF NOT EXISTS idx_archived_attempts_exam_id ON archived_attempts(exam_id);
CREATE INDEX IF NOT EXISTS idx_archived_attempts_dept ON archived_attempts(department);
CREATE INDEX IF NOT EXISTS idx_archived_attempts_submitted_at ON archived_attempts(submitted_at);
CREATE INDEX IF NOT EXISTS idx_archived_questions_paper_id ON archived_questions(paper_id);
CREATE INDEX IF NOT EXISTS idx_archived_violations_attempt_id ON archived_violations(attempt_id);
`;

async function initSchema() {
  console.log("Connecting to Supabase to initialize archive schema...");
  const client = new Client(config);
  try {
    await client.connect();
    console.log("Creating tables and indexes in Supabase...");
    await client.query(ddl);
    console.log("✅ All Supabase archive tables and indexes created successfully!");
  } catch (err) {
    console.error("❌ Schema initialization error:", err);
    process.exit(1);
  } finally {
    await client.end();
  }
}

initSchema();
