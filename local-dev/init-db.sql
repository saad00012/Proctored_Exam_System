-- Local Development & CI Database Initialization
-- Matches the production Self-Hosted Supabase PostgreSQL schema.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Archive tables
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

-- 2. Live operational tables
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

-- 3. Default seed rows for local dev & CI
INSERT INTO public.allowed_domains (domain, is_active, raw_data)
VALUES ('dnyanshree.edu.in', true, '{"domain":"dnyanshree.edu.in","isActive":true}'::jsonb)
ON CONFLICT (domain) DO NOTHING;

INSERT INTO public.settings (doc_id, raw_data)
VALUES
  ('config', '{"defaultDuration":45,"warningThreshold":3}'::jsonb),
  ('system_maintenance', '{"enabled":false,"message":"Online"}'::jsonb),
  ('departments', '{"list":["Computer Science & Engineering","Civil Engineering","Electrical Engineering","Electrical & Computer Engineering","Electronics & Telecommunication Engineering","Mechanical Engineering","Mechanical & Mechatronics Engineering","Applied Science & Engineering"]}'::jsonb),
  ('app_version', '{"minRequiredVersionCode":1,"latestVersionCode":4,"latestVersionName":"4.0","apkDownloadUrl":"","releaseNotes":"","forceUpdate":false}'::jsonb)
ON CONFLICT (doc_id) DO NOTHING;
