const fs = require('fs');
const path = require('path');

const logFile = 'C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/dm_analysis_complete.json';

try {
  const backupDir = 'C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backups/backup_2026-10-29T05-07-34';
  const exams = JSON.parse(fs.readFileSync(path.join(backupDir, 'exams.json'), 'utf8'));
  const papers = JSON.parse(fs.readFileSync(path.join(backupDir, 'papers.json'), 'utf8'));
  const attempts = JSON.parse(fs.readFileSync(path.join(backupDir, 'exam_attempts.json'), 'utf8'));

  // 1. Search exams for Discrete Mathematics Unit 1 / Propositional Logic
  const matchedExams = exams.filter(e => {
    const text = ((e.name || '') + ' ' + (e.subject || '')).toLowerCase();
    return text.includes('discrete') && (text.includes('unit 1') || text.includes('propositional') || text.includes('logic'));
  });

  // 2. Search all papers that belong to these exams or match the subject/title
  const matchedExamIds = new Set(matchedExams.map(e => String(e._id || e.id)));
  
  const matchedPapers = papers.filter(p => {
    const eId = String(p.examId || p.exam_id || '');
    if (matchedExamIds.has(eId)) return true;
    const text = ((p.title || '') + ' ' + (p.subject || '')).toLowerCase();
    return text.includes('discrete') && (text.includes('unit 1') || text.includes('propositional') || text.includes('logic'));
  });

  const matchedPaperIds = new Set(matchedPapers.map(p => String(p._id || p.id)));

  // 3. Search attempts
  const matchedAttempts = attempts.filter(a => {
    const aExam = String(a.examId || a.exam_id || a.raw_data?.examId || a.raw_data?.exam_id || '');
    const aPaper = String(a.paperId || a.paper_id || a.raw_data?.paperId || a.raw_data?.paper_id || '');
    if (matchedExamIds.has(aExam) || matchedPaperIds.has(aPaper)) return true;
    const text = ((a.exam_title || a.examTitle || '') + ' ' + (a.paper_title || a.paperTitle || '')).toLowerCase();
    return text.includes('discrete') && (text.includes('unit 1') || text.includes('propositional') || text.includes('logic'));
  });

  // 4. Group attempts by exam / session / date
  const byExam = {};
  matchedAttempts.forEach(a => {
    const eId = String(a.examId || a.exam_id || a.raw_data?.examId || 'unknown_exam');
    if (!byExam[eId]) byExam[eId] = [];
    byExam[eId].push(a);
  });

  // 5. Check student repetitions
  const studentMap = {};
  matchedAttempts.forEach(a => {
    const prn = a.student_prn || a.studentPrn || a.prnNumber || a.studentId || a.raw_data?.studentPrn || 'unknown_prn';
    if (!studentMap[prn]) studentMap[prn] = [];
    studentMap[prn].push(a);
  });

  const studentsWithMultiple = [];
  for (const [prn, atts] of Object.entries(studentMap)) {
    if (atts.length > 1) {
      studentsWithMultiple.push({
        prn,
        name: atts[0].student_name || atts[0].studentName || atts[0].name,
        count: atts.length,
        attempts: atts.map(x => ({
          attemptId: x._id || x.id || x.attempt_id,
          examId: x.examId || x.exam_id,
          paperId: x.paperId || x.paper_id,
          paperTitle: x.paper_title || x.paperTitle,
          score: x.score,
          totalMarks: x.total_marks || x.totalMarks,
          percentage: x.percentage,
          startedAt: x.startedAt || x.started_at,
          submittedAt: x.submittedAt || x.submitted_at,
          answers: x.answers || x.raw_data?.answers
        }))
      });
    }
  }

  const result = {
    matchedExams: matchedExams.map(e => ({
      id: e._id || e.id,
      name: e.name,
      subject: e.subject,
      department: e.department,
      semester: e.semester,
      createdAt: e.createdAt,
      scheduleStart: e.scheduleStart,
      scheduleEnd: e.scheduleEnd,
      sessionStartedAt: e.sessionStartedAt,
      sessionEndedAt: e.sessionEndedAt,
      examOtp: e.examOtp
    })),
    matchedPapersCount: matchedPapers.length,
    matchedPapers: matchedPapers.map(p => ({
      id: p._id || p.id,
      title: p.title,
      subject: p.subject,
      examId: p.examId || p.exam_id,
      questionsCount: (p.questions || []).length
    })),
    totalAttemptsFound: matchedAttempts.length,
    uniqueStudentsCount: Object.keys(studentMap).length,
    studentDuplicationCount: studentsWithMultiple.length,
    studentsWithMultipleAttempts: studentsWithMultiple,
    byExamCounts: Object.fromEntries(Object.entries(byExam).map(([k, v]) => [k, v.length])),
    // Analyze whether responses are independent
    responseIndependenceAnalysis: {
      explanation: "Are all response records distinct and independent or mixed?",
      totalIndividualAttemptRecords: matchedAttempts.length,
      sampleAttempts: matchedAttempts.slice(0, 5).map(a => ({
        attemptId: a._id || a.id || a.attempt_id,
        examId: a.examId || a.exam_id,
        paperId: a.paperId || a.paper_id,
        studentPrn: a.student_prn || a.studentPrn || a.prnNumber,
        score: a.score,
        startedAt: a.startedAt || a.started_at,
        submittedAt: a.submittedAt || a.submitted_at,
        answersCount: a.answers ? Object.keys(a.answers).length : (a.raw_data?.answers ? Object.keys(a.raw_data.answers).length : 0)
      }))
    }
  };

  fs.writeFileSync(logFile, JSON.stringify(result, null, 2));
  console.log('Done analysis!');
} catch (e) {
  fs.writeFileSync(logFile, JSON.stringify({ error: e.message, stack: e.stack }, null, 2));
}
