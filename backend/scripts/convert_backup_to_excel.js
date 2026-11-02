const fs = require('fs');
const path = require('path');

const backupDir = path.resolve(__dirname, '..', '..', 'backups', 'backup_2026-10-29T05-07-34');
const projectRootDir = path.resolve(__dirname, '..', '..');

console.log('====================================================');
console.log('📊 EXPORTING BACKUP TO EXCEL (CSV) SPREADSHEET');
console.log('====================================================\n');

try {
  // 1. Load Attempts
  const attemptsPath = path.join(backupDir, 'exam_attempts.json');
  if (!fs.existsSync(attemptsPath)) {
    console.error('❌ Could not find exam_attempts.json at:', attemptsPath);
    process.exit(1);
  }
  const attempts = JSON.parse(fs.readFileSync(attemptsPath, 'utf8'));
  console.log(`📖 Loaded ${attempts.length} student exam attempts from local backup.`);

  // 2. Load Papers Map (optional metadata lookup)
  const papersMap = new Map();
  const papersPath = path.join(backupDir, 'papers.json');
  if (fs.existsSync(papersPath)) {
    const papers = JSON.parse(fs.readFileSync(papersPath, 'utf8'));
    papers.forEach(p => papersMap.set(p._id, p));
    console.log(`📖 Loaded ${papers.length} question papers.`);
  }

  // 3. Load Exams Map (optional metadata lookup)
  const examsMap = new Map();
  const examsPath = path.join(backupDir, 'exams.json');
  if (fs.existsSync(examsPath)) {
    const exams = JSON.parse(fs.readFileSync(examsPath, 'utf8'));
    exams.forEach(e => examsMap.set(e._id, e));
    console.log(`📖 Loaded ${exams.length} master exams.`);
  }

  // 4. Construct CSV Header & Rows
  const headers = [
    'Student PRN',
    'Student Name',
    'Student Email',
    'Department',
    'Semester',
    'Exam Title',
    'Paper Title / Set',
    'Score',
    'Total Marks',
    'Percentage (%)',
    'Status',
    'Warnings',
    'Elapsed Time (Minutes)',
    'Started At (IST)',
    'Submitted At (IST)'
  ];

  function escapeCsv(val) {
    if (val === null || val === undefined) return '""';
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  }

  const csvRows = [headers.map(h => `"${h}"`).join(',')];

  attempts.forEach(att => {
    // Resolve paper/exam details if missing on attempt document
    let paperTitle = att.paperTitle || '';
    let examTitle = att.examTitle || '';
    if (att.paperId && papersMap.has(att.paperId)) {
      const p = papersMap.get(att.paperId);
      if (!paperTitle) paperTitle = `${p.subject || ''} (${p.title || 'Set A'})`.trim();
      if (!examTitle && p.examId && examsMap.has(p.examId)) {
        examTitle = examsMap.get(p.examId).name || examsMap.get(p.examId).title || '';
      }
    }

    let percentage = att.percentage;
    if (percentage === undefined || percentage === null) {
      if (typeof att.score === 'number' && typeof att.totalMarks === 'number' && att.totalMarks > 0) {
        percentage = ((att.score / att.totalMarks) * 100).toFixed(2);
      } else {
        percentage = 'N/A';
      }
    } else {
      percentage = `${percentage}%`;
    }

    const elapsedMinutes = typeof att.elapsedTime === 'number' ? (att.elapsedTime / 60).toFixed(1) : 'N/A';
    const sDate = att.startedAt ? new Date(att.startedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'N/A';
    const subDate = att.submittedAt ? new Date(att.submittedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'N/A';

    const row = [
      escapeCsv(att.prnNumber || att.prn || 'N/A'),
      escapeCsv(att.studentName || 'Student'),
      escapeCsv(att.studentEmail || ''),
      escapeCsv(att.department || 'N/A'),
      escapeCsv(att.semester || 'N/A'),
      escapeCsv(examTitle || att.subject || 'N/A'),
      escapeCsv(paperTitle || att.paperId || 'N/A'),
      escapeCsv(att.score !== undefined && att.score !== null ? att.score : 'N/A'),
      escapeCsv(att.totalMarks !== undefined && att.totalMarks !== null ? att.totalMarks : 'N/A'),
      escapeCsv(percentage),
      escapeCsv(att.status || 'unknown'),
      escapeCsv(att.warnings || 0),
      escapeCsv(elapsedMinutes),
      escapeCsv(sDate),
      escapeCsv(subDate)
    ];

    csvRows.push(row.join(','));
  });

  const fullCsvContent = csvRows.join('\r\n');

  // 5. Write to both project root and backup folder
  const rootCsvPath = path.join(projectRootDir, 'ALL_STUDENT_EXAM_RESULTS.csv');
  const backupCsvPath = path.join(backupDir, 'ALL_STUDENT_EXAM_RESULTS.csv');

  fs.writeFileSync(rootCsvPath, fullCsvContent, 'utf8');
  fs.writeFileSync(backupCsvPath, fullCsvContent, 'utf8');

  console.log('\n🎉 SUCCESS! Generated Master Excel CSV:');
  console.log(`📁 Project Root: ${rootCsvPath}`);
  console.log(`📁 Backup Folder: ${backupCsvPath}`);
  console.log(`✅ Total student rows exported: ${attempts.length}`);
  console.log('You can now double-click either file to open in Microsoft Excel or Google Sheets!');
} catch (err) {
  console.error('❌ Error generating Excel CSV:', err);
  process.exit(1);
}
