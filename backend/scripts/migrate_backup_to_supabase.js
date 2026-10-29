const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const config = {
  user: 'postgres.dhaihdoipjjtroudqfgu',
  password: 'Diet@6797#sysadmin',
  host: 'aws-0-eu-west-1.pooler.supabase.com',
  port: 6543,
  database: 'postgres',
  ssl: { rejectUnauthorized: false }
};

const backupDir = path.resolve(__dirname, '..', '..', 'backups', 'backup_2026-10-29T05-07-34');

function loadJson(filename) {
  const filePath = path.join(backupDir, filename);
  console.log(`📖 Loading ${filename}...`);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

async function bulkInsert(client, table, columns, rows, conflictCol = null) {
  if (rows.length === 0) return;
  const CHUNK_SIZE = 100;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    const valuePlaceholders = [];
    const values = [];
    let pIdx = 1;

    for (const row of chunk) {
      const rowPlaceholders = [];
      for (const col of columns) {
        rowPlaceholders.push(`$${pIdx++}`);
        values.push(row[col]);
      }
      valuePlaceholders.push(`(${rowPlaceholders.join(', ')})`);
    }

    const onConflict = conflictCol 
      ? `ON CONFLICT (${conflictCol}) DO NOTHING`
      : '';

    const sql = `
      INSERT INTO ${table} (${columns.join(', ')})
      VALUES ${valuePlaceholders.join(',\n')}
      ${onConflict};
    `;

    await client.query(sql, values);
    console.log(`   ✓ [${table}] Ingested ${Math.min(i + CHUNK_SIZE, rows.length)} / ${rows.length}`);
  }
}

async function migrateData() {
  const startTime = Date.now();
  console.log("====================================================");
  console.log("🚀 FAST BATCH MIGRATION INTO SUPABASE ARCHIVE");
  console.log("====================================================\n");

  const client = new Client(config);
  await client.connect();

  try {
    // 1. Exams
    const exams = loadJson('exams.json');
    console.log(`⏳ Migrating ${exams.length} exams...`);
    const examRows = exams.map(ex => {
      const d = ex.createdAt ? new Date(ex.createdAt) : null;
      return {
        exam_id: ex._id,
        title: ex.title || ex.name || 'Untitled Exam',
        subject: ex.subject || ex.title || 'N/A',
        department: ex.department || 'N/A',
        semester: ex.semester || 'N/A',
        created_by: ex.createdBy || ex.creator || 'Admin',
        created_by_email: ex.createdByEmail || 'N/A',
        created_at: isNaN(d?.getTime()) ? null : d,
        raw_data: JSON.stringify(ex)
      };
    });
    await bulkInsert(client, 'archived_exams', [
      'exam_id', 'title', 'subject', 'department', 'semester', 'created_by', 'created_by_email', 'created_at', 'raw_data'
    ], examRows, 'exam_id');

    // 2. Papers
    const papers = loadJson('papers.json');
    console.log(`\n⏳ Migrating ${papers.length} paper sets...`);
    const paperRows = papers.map(p => ({
      paper_id: p._id,
      exam_id: p.examId || null,
      title: p.title || 'Set A',
      subject: p.subject || 'N/A',
      department: p.department || 'N/A',
      semester: p.semester || 'N/A',
      duration_minutes: parseInt(p.durationMinutes) || 45,
      passing_percentage: parseFloat(p.passingPercentage) || 40,
      raw_data: JSON.stringify(p)
    }));
    await bulkInsert(client, 'archived_papers', [
      'paper_id', 'exam_id', 'title', 'subject', 'department', 'semester', 'duration_minutes', 'passing_percentage', 'raw_data'
    ], paperRows, 'paper_id');

    // 3. Questions
    const questions = loadJson('questions.json');
    console.log(`\n⏳ Migrating ${questions.length} questions...`);
    const questionRows = questions.map(q => ({
      question_id: q._id,
      paper_id: q.paperId || null,
      text: q.text || q.questionText || '',
      options: JSON.stringify(q.options || []),
      correct_option_index: q.correctOptionIndex !== undefined ? parseInt(q.correctOptionIndex) : null,
      marks: parseFloat(q.marks) || 1,
      raw_data: JSON.stringify(q)
    }));
    await bulkInsert(client, 'archived_questions', [
      'question_id', 'paper_id', 'text', 'options', 'correct_option_index', 'marks', 'raw_data'
    ], questionRows, 'question_id');

    // 4. Attempts (with full answer sheets)
    const attempts = loadJson('exam_attempts.json');
    console.log(`\n⏳ Migrating ${attempts.length} attempts...`);
    const attemptRows = attempts.map(att => {
      let percent = null;
      if (typeof att.score === 'number' && typeof att.totalMarks === 'number' && att.totalMarks > 0) {
        percent = parseFloat(((att.score / att.totalMarks) * 100).toFixed(2));
      }
      const sDate = att.startedAt ? new Date(att.startedAt) : null;
      const subDate = att.submittedAt ? new Date(att.submittedAt) : null;
      return {
        attempt_id: att._id,
        student_id: att.studentId || null,
        student_prn: att.prnNumber || att.prn || 'N/A',
        student_name: att.studentName || 'Student',
        student_email: att.studentEmail || '',
        department: att.department || 'N/A',
        semester: att.semester || 'N/A',
        exam_id: att.examId || null,
        exam_title: att.examTitle || 'N/A',
        paper_id: att.paperId || null,
        paper_title: att.paperTitle || 'N/A',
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
    await bulkInsert(client, 'archived_attempts', [
      'attempt_id', 'student_id', 'student_prn', 'student_name', 'student_email',
      'department', 'semester', 'exam_id', 'exam_title', 'paper_id', 'paper_title',
      'score', 'total_marks', 'percentage', 'status', 'warnings', 'answers', 'elapsed_time',
      'started_at', 'submitted_at', 'raw_data'
    ], attemptRows, 'attempt_id');

    // 5. Violations
    const violations = loadJson('violations.json');
    console.log(`\n⏳ Migrating ${violations.length} violations...`);
    const violationRows = violations.map(v => {
      const t = v.timestamp ? new Date(v.timestamp) : null;
      return {
        violation_id: v._id,
        attempt_id: v.attemptId || null,
        student_id: v.studentId || null,
        student_email: v.studentEmail || '',
        reason: v.reason || v.type || 'App switched',
        timestamp: isNaN(t?.getTime()) ? null : t,
        raw_data: JSON.stringify(v)
      };
    });
    await bulkInsert(client, 'archived_violations', [
      'violation_id', 'attempt_id', 'student_id', 'student_email', 'reason', 'timestamp', 'raw_data'
    ], violationRows, 'violation_id');

    const totalSeconds = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`\n====================================================`);
    console.log(`🎉 SUCCESS! FULL DATABASE MIGRATION COMPLETED IN ${totalSeconds}s!`);
    console.log(`   - ${exams.length} Exams`);
    console.log(`   - ${papers.length} Papers`);
    console.log(`   - ${questions.length} Questions`);
    console.log(`   - ${attempts.length} Exam Attempts & Answers`);
    console.log(`   - ${violations.length} Violations`);
    console.log(`====================================================\n`);
  } catch (err) {
    console.error("❌ Batch migration error:", err);
    process.exit(1);
  } finally {
    await client.end();
  }
}

migrateData();
