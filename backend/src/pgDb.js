const pool = require('./supabase');

function toIso(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val.toISOString();
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function mapUserRow(r) {
  if (!r) return null;
  const raw = r.raw_data && typeof r.raw_data === 'object' ? r.raw_data : {};
  return {
    ...raw,
    id: r.uid,
    uid: r.uid,
    name: r.name || raw.name || 'User',
    email: r.email || raw.email || '',
    role: r.role || raw.role || 'student',
    department: r.department || raw.department || 'Unassigned',
    departments: Array.isArray(r.departments) && r.departments.length > 0
      ? r.departments
      : (raw.departments || (r.department ? [r.department] : [])),
    semester: r.semester || raw.semester || 'N/A',
    prnNumber: r.prn_number || raw.prnNumber || 'N/A',
    phoneNumber: r.phone_number || raw.phoneNumber || '',
    emailVerified: r.email_verified !== undefined ? r.email_verified : Boolean(raw.emailVerified),
    suspended: r.suspended !== undefined ? r.suspended : Boolean(raw.suspended),
    suspendedAt: toIso(r.suspended_at) || raw.suspendedAt || null,
    unusualActivity: r.unusual_activity !== undefined ? r.unusual_activity : Boolean(raw.unusualActivity),
    securityLocked: r.security_locked !== undefined ? r.security_locked : Boolean(raw.securityLocked),
    isBlocked: r.is_blocked !== undefined ? r.is_blocked : Boolean(raw.isBlocked),
    loginAttempts: r.login_attempts !== undefined ? r.login_attempts : (raw.loginAttempts || 0),
    fcmToken: r.fcm_token || raw.fcmToken || null,
    collegeDomain: r.college_domain || raw.collegeDomain || '',
    createdAt: toIso(r.created_at) || raw.createdAt || null
  };
}

function mapExamRow(r) {
  if (!r) return null;
  const raw = r.raw_data && typeof r.raw_data === 'object' ? r.raw_data : {};
  return {
    ...raw,
    id: r.id,
    name: r.name || raw.name || r.title || '',
    title: r.title || raw.title || r.name || '',
    subject: r.subject || raw.subject || '',
    department: r.department || raw.department || 'Unassigned',
    departments: Array.isArray(r.departments) && r.departments.length > 0
      ? r.departments
      : (raw.departments || (r.department ? [r.department] : [])),
    semester: r.semester || raw.semester || 'N/A',
    status: r.status || raw.status || 'draft',
    durationMinutes: r.duration_minutes !== null && r.duration_minutes !== undefined ? Number(r.duration_minutes) : (raw.durationMinutes || 45),
    passingPercentage: r.passing_percentage !== null && r.passing_percentage !== undefined ? Number(r.passing_percentage) : (raw.passingPercentage || 40),
    isVisible: r.is_visible !== undefined ? r.is_visible : (raw.isVisible !== false),
    isStarted: r.is_started !== undefined ? r.is_started : Boolean(raw.isStarted),
    isHidden: r.is_hidden !== undefined ? r.is_hidden : Boolean(raw.isHidden),
    scheduleStart: r.schedule_start || raw.scheduleStart || null,
    scheduleEnd: r.schedule_end || raw.scheduleEnd || null,
    examOtp: r.exam_otp || raw.examOtp || null,
    createdBy: r.created_by || raw.createdBy || null,
    createdById: r.created_by_id || raw.createdById || null,
    createdByEmail: r.created_by_email || raw.createdByEmail || null,
    createdAt: toIso(r.created_at) || raw.createdAt || null
  };
}

function mapPaperRow(r) {
  if (!r) return null;
  const raw = r.raw_data && typeof r.raw_data === 'object' ? r.raw_data : {};
  return {
    ...raw,
    id: r.id,
    examId: r.exam_id || raw.examId || null,
    title: r.title || raw.title || '',
    setName: r.set_name || raw.setName || null,
    subject: r.subject || raw.subject || '',
    department: r.department || raw.department || 'Unassigned',
    departments: Array.isArray(r.departments) && r.departments.length > 0
      ? r.departments
      : (raw.departments || (r.department ? [r.department] : [])),
    semester: r.semester || raw.semester || 'N/A',
    status: r.status || raw.status || 'draft',
    durationMinutes: r.duration_minutes !== null && r.duration_minutes !== undefined ? Number(r.duration_minutes) : (raw.durationMinutes || 45),
    passingPercentage: r.passing_percentage !== null && r.passing_percentage !== undefined ? Number(r.passing_percentage) : (raw.passingPercentage || 40),
    totalQuestions: r.total_questions !== null && r.total_questions !== undefined ? Number(r.total_questions) : (raw.totalQuestions || 0),
    questionCount: r.question_count !== null && r.question_count !== undefined ? Number(r.question_count) : (raw.questionCount || r.total_questions || 0),
    isVisible: r.is_visible !== undefined ? r.is_visible : (raw.isVisible !== false),
    isStarted: r.is_started !== undefined ? r.is_started : Boolean(raw.isStarted),
    isHidden: r.is_hidden !== undefined ? r.is_hidden : Boolean(raw.isHidden),
    scheduleStart: r.schedule_start || raw.scheduleStart || null,
    scheduleEnd: r.schedule_end || raw.scheduleEnd || null,
    examOtp: r.exam_otp || raw.examOtp || null,
    createdBy: r.created_by || raw.createdBy || null,
    createdById: r.created_by_id || raw.createdById || null,
    createdByEmail: r.created_by_email || raw.createdByEmail || null,
    createdAt: toIso(r.created_at) || raw.createdAt || null
  };
}

function mapQuestionRow(r) {
  if (!r) return null;
  const raw = r.raw_data && typeof r.raw_data === 'object' ? r.raw_data : {};
  return {
    ...raw,
    id: r.id,
    paperId: r.paper_id || raw.paperId || null,
    questionText: r.question_text || raw.questionText || '',
    questionImageUrl: r.question_image_url || raw.questionImageUrl || null,
    options: Array.isArray(r.options) ? r.options : (raw.options || []),
    correctOptionIndex: r.correct_option_index !== null && r.correct_option_index !== undefined
      ? Number(r.correct_option_index)
      : raw.correctOptionIndex,
    marks: r.marks !== null && r.marks !== undefined ? Number(r.marks) : (Number(raw.marks) || 1),
    subject: r.subject || raw.subject || null,
    order: r.order_index !== null && r.order_index !== undefined ? Number(r.order_index) : (raw.order || 0),
    createdAt: toIso(r.created_at) || raw.createdAt || null
  };
}

function mapAttemptRow(r) {
  if (!r) return null;
  const raw = r.raw_data && typeof r.raw_data === 'object' ? r.raw_data : {};
  return {
    ...raw,
    id: r.id,
    studentId: r.student_id || raw.studentId || '',
    studentName: r.student_name || raw.studentName || 'Student',
    studentEmail: r.student_email || raw.studentEmail || '',
    prnNumber: r.prn_number || raw.prnNumber || 'N/A',
    department: r.department || raw.department || 'Unassigned',
    semester: r.semester || raw.semester || 'N/A',
    examId: r.exam_id || raw.examId || null,
    paperId: r.paper_id || raw.paperId || '',
    status: r.status || raw.status || 'started',
    answers: r.answers && typeof r.answers === 'object' ? r.answers : (raw.answers || {}),
    score: r.score !== null && r.score !== undefined ? Number(r.score) : raw.score,
    totalMarks: r.total_marks !== null && r.total_marks !== undefined ? Number(r.total_marks) : raw.totalMarks,
    totalQuestions: r.total_questions !== null && r.total_questions !== undefined ? Number(r.total_questions) : raw.totalQuestions,
    passingPercentage: r.passing_percentage !== null && r.passing_percentage !== undefined ? Number(r.passing_percentage) : raw.passingPercentage,
    warnings: r.warnings !== null && r.warnings !== undefined ? Number(r.warnings) : (raw.warnings || 0),
    elapsedTime: r.elapsed_time !== null && r.elapsed_time !== undefined ? Number(r.elapsed_time) : (raw.elapsedTime || 0),
    overrideTimeSeconds: r.override_time_seconds !== null && r.override_time_seconds !== undefined ? Number(r.override_time_seconds) : (raw.overrideTimeSeconds || 0),
    deviceAdminBypass: r.device_admin_bypass !== undefined ? r.device_admin_bypass : Boolean(raw.deviceAdminBypass),
    lastHeartbeatAt: toIso(r.last_heartbeat_at) || raw.lastHeartbeatAt || null,
    latencyMs: r.latency_ms !== null && r.latency_ms !== undefined ? Number(r.latency_ms) : raw.latencyMs,
    pendingSyncCount: r.pending_sync_count !== null && r.pending_sync_count !== undefined ? Number(r.pending_sync_count) : (raw.pendingSyncCount || 0),
    lastWarningReason: r.last_warning_reason || raw.lastWarningReason || null,
    exitReason: r.exit_reason || raw.exitReason || null,
    startedAt: toIso(r.started_at) || raw.startedAt || null,
    submittedAt: toIso(r.submitted_at) || raw.submittedAt || null,
    updatedAt: toIso(r.updated_at) || raw.updatedAt || null
  };
}

function mapViolationRow(r) {
  if (!r) return null;
  const raw = r.raw_data && typeof r.raw_data === 'object' ? r.raw_data : {};
  return {
    ...raw,
    id: r.id,
    attemptId: r.attempt_id || raw.attemptId || null,
    studentId: r.student_id || raw.studentId || '',
    paperId: r.paper_id || raw.paperId || '',
    examId: r.exam_id || raw.examId || null,
    reason: r.reason || raw.reason || '',
    violationType: r.violation_type || raw.violationType || null,
    details: r.details || raw.details || '',
    status: r.status || raw.status || null,
    timestamp: toIso(r.timestamp) || raw.timestamp || null
  };
}

module.exports = {
  pool,
  toIso,
  mapUserRow,
  mapExamRow,
  mapPaperRow,
  mapQuestionRow,
  mapAttemptRow,
  mapViolationRow
};
