const fs = require('fs');

async function checkDiscreteMathExam() {
  const errLog = 'C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/dm_err.log';
  try {
    fs.writeFileSync(errLog, 'Started checkDiscreteMathExam...\n');
    const pool = require('../supabase');
    const auditPath = 'C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/full_project_audit_report.json';
    const audit = JSON.parse(fs.readFileSync(auditPath, 'utf8'));

    // Search in conducted exams and unconducted exams
    const matchingConducted = (audit.conductedExams || []).filter(e => 
      (e.examName && e.examName.toLowerCase().includes('propositional logic')) ||
      (e.subject && e.subject.toLowerCase().includes('propositional logic')) ||
      (e.examName && e.examName.toLowerCase().includes('discrete mathematics - unit 1')) ||
      (e.subject && e.subject.toLowerCase().includes('discrete mathematics - unit 1'))
    );

    const matchingUnconducted = (audit.unconductedExams || []).filter(e => 
      (e.examName && e.examName.toLowerCase().includes('propositional logic')) ||
      (e.subject && e.subject.toLowerCase().includes('propositional logic')) ||
      (e.examName && e.examName.toLowerCase().includes('discrete mathematics - unit 1')) ||
      (e.subject && e.subject.toLowerCase().includes('discrete mathematics - unit 1'))
    );

    console.log('Matching conducted in audit:', matchingConducted.length);
    console.log('Matching unconducted in audit:', matchingUnconducted.length);

    // Also search Supabase directly
    const examsInDb = await pool.query(`
      SELECT exam_id, exam_title, created_at, scheduled_date, duration_minutes, department, semester, raw_data
      FROM archived_exams
      WHERE exam_title ILIKE '%Propositional Logic%' 
         OR exam_title ILIKE '%Discrete Mathematics%Unit 1%'
         OR exam_title ILIKE '%Unit 1%Discrete Mathematics%';
    `);

    // Search archived_attempts for any attempts matching this title or related exam_ids
    const attemptsByTitle = await pool.query(`
      SELECT 
        exam_id, 
        exam_title, 
        paper_title,
        COUNT(*) as total_attempts,
        COUNT(DISTINCT student_prn) as unique_students,
        MIN(started_at) as earliest_attempt,
        MAX(submitted_at) as latest_attempt,
        MIN(created_at) as earliest_created,
        MAX(created_at) as latest_created
      FROM archived_attempts
      WHERE exam_title ILIKE '%Propositional Logic%' 
         OR exam_title ILIKE '%Discrete Mathematics%Unit 1%'
         OR exam_title ILIKE '%Unit 1%Discrete Mathematics%'
      GROUP BY exam_id, exam_title, paper_title
      ORDER BY exam_id, earliest_attempt;
    `);

    // Also check student duplication across different attempts or exam_ids
    const studentAttempts = await pool.query(`
      SELECT 
        student_prn,
        student_name,
        attempt_id,
        exam_id,
        exam_title,
        paper_title,
        paper_id,
        score,
        total_marks,
        percentage,
        started_at,
        submitted_at
      FROM archived_attempts
      WHERE exam_title ILIKE '%Propositional Logic%' 
         OR exam_title ILIKE '%Discrete Mathematics%Unit 1%'
         OR exam_title ILIKE '%Unit 1%Discrete Mathematics%'
      ORDER BY student_prn, started_at;
    `);

    const result = {
      auditConductedMatches: matchingConducted,
      auditUnconductedMatches: matchingUnconducted,
      dbExamsFound: examsInDb.rows,
      attemptAggregates: attemptsByTitle.rows,
      totalAttemptsFound: studentAttempts.rows.length,
      sampleStudentAttempts: studentAttempts.rows.slice(0, 30),
      // Check if any student took it more than once
      studentsWithMultipleAttempts: []
    };

    const studentMap = {};
    studentAttempts.rows.forEach(a => {
      if (!studentMap[a.student_prn]) studentMap[a.student_prn] = [];
      studentMap[a.student_prn].push(a);
    });

    for (const [prn, atts] of Object.entries(studentMap)) {
      if (atts.length > 1) {
        result.studentsWithMultipleAttempts.push({
          prn,
          name: atts[0].student_name,
          attemptCount: atts.length,
          attempts: atts.map(x => ({
            attemptId: x.attempt_id,
            examId: x.exam_id,
            examTitle: x.exam_title,
            paperTitle: x.paper_title,
            score: `${x.score}/${x.total_marks}`,
            startedAt: x.started_at,
            submittedAt: x.submitted_at
          }))
        });
      }
    }

    fs.writeFileSync('C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/discrete_math_analysis.json', JSON.stringify(result, null, 2));
    console.log('✅ Analysis saved to discrete_math_analysis.json');
  } catch (err) {
    fs.appendFileSync(errLog, 'Error: ' + (err.stack || err.message) + '\n');
    console.error('Error analyzing discrete math exam:', err);
  }
}

checkDiscreteMathExam();
