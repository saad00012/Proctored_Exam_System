const fs = require('fs');
const path = require('path');

// Safe require for ExcelJS (checks backend node_modules first, then dashboard fallback)
let ExcelJS = null;
try {
  ExcelJS = require('exceljs');
} catch (_) {
  try {
    const excelJsPath = path.resolve(__dirname, '../../dashboard/node_modules/exceljs');
    ExcelJS = require(excelJsPath);
  } catch (e2) {
    ExcelJS = null;
  }
}

// Resolved paths
const backupDir = path.resolve(__dirname, '../../backups/backup_2026-10-29T05-07-34');
const desktopDir = process.env.EXPORT_DIR || path.resolve(process.cwd(), 'Civil_Exam_Results');

function cleanFilename(str) {
  if (!str) return 'Untitled';
  return str.replace(/[\r\n\t]/g, ' ').replace(/[/\\?%*:|"<>]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function formatDate(isoStr) {
  if (!isoStr) return 'N/A';
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    return d.toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: true
    });
  } catch {
    return isoStr;
  }
}

function isCivilDepartment(dept) {
  if (!dept) return false;
  const d = String(dept).toLowerCase().trim();
  return d.includes('civil') || d.includes('environmental');
}

/**
 * Loads JSON files safely with fallback
 */
function loadJsonFile(fileName) {
  try {
    const fullPath = path.join(backupDir, fileName);
    if (fs.existsSync(fullPath)) {
      return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    }
  } catch (err) {
    console.warn(`[Civil Exporter] Could not read ${fileName}:`, err.message);
  }
  return [];
}

/**
 * Creates a beautifully styled Excel worksheet for an exam
 */
async function buildExamWorksheet(wb, sheetName, examInfo, attemptsList) {
  let baseName = cleanFilename(sheetName).slice(0, 24);
  let finalName = baseName;
  let counter = 1;
  const isDuplicate = (name) => (wb.worksheets || []).some(w => w.name && w.name.toLowerCase() === name.toLowerCase());
  while (isDuplicate(finalName)) {
    finalName = `${baseName.slice(0, 18)} (${counter++})`;
  }
  const ws = wb.addWorksheet(finalName, {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1 }
  });

  // Column definitions
  ws.columns = [
    { width: 8 },  // A: Sr. No.
    { width: 18 }, // B: PRN Number
    { width: 28 }, // C: Student Name
    { width: 26 }, // D: Email
    { width: 28 }, // E: Department
    { width: 14 }, // F: Semester
    { width: 12 }, // G: Paper Set
    { width: 14 }, // H: Score
    { width: 14 }, // I: Total Marks
    { width: 16 }, // J: Percentage
    { width: 16 }, // K: Result (PASS/FAIL)
    { width: 14 }, // L: Warnings
    { width: 16 }, // M: Status
    { width: 16 }, // N: Time Spent
    { width: 24 }  // O: Submitted At
  ];

  const NAVY_HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  const SUB_HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
  const TABLE_HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  const ZEBRA_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  const PASS_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
  const FAIL_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF2F2' } };

  const THIN_BORDER = {
    top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
  };

  // 1. Institution Banner
  ws.mergeCells('A1:O1');
  const r1 = ws.getCell('A1');
  r1.value = 'DNYANSHREE INSTITUTE OF ENGINEERING & TECHNOLOGY';
  r1.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 15, name: 'Calibri' };
  r1.fill = NAVY_HEADER_FILL;
  r1.alignment = { vertical: 'middle', horizontal: 'center' };
  ws.getRow(1).height = 32;

  // 2. Department & Report Title
  ws.mergeCells('A2:O2');
  const r2 = ws.getCell('A2');
  r2.value = `DEPARTMENT OF CIVIL & ENVIRONMENTAL ENGINEERING — OFFICIAL EXAMINATION REPORT`;
  r2.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11, name: 'Calibri' };
  r2.fill = SUB_HEADER_FILL;
  r2.alignment = { vertical: 'middle', horizontal: 'center' };
  ws.getRow(2).height = 24;

  // Empty row
  ws.addRow([]);

  // Calculate KPIs
  const totalStudents = attemptsList.length;
  let passedCount = 0;
  let failedCount = 0;
  let totalScore = 0;
  const passingPct = examInfo.passingPercentage || 40;

  attemptsList.forEach(a => {
    const sc = Number(a.score) || 0;
    const tot = Number(a.totalMarks) || 20;
    const pct = tot > 0 ? (sc / tot) * 100 : 0;
    totalScore += sc;
    if (pct >= passingPct) passedCount++;
    else failedCount++;
  });

  const passRate = totalStudents > 0 ? Math.round((passedCount / totalStudents) * 100) : 0;
  const avgScore = totalStudents > 0 ? (totalScore / totalStudents).toFixed(1) : 0;

  // 3. Metadata Table
  const addMetaRow = (l1, v1, l2, v2, l3, v3) => {
    const row = ws.addRow([l1, v1, '', '', '', l2, v2, '', '', l3, v3, '', '', '', '']);
    row.height = 20;
    const rNum = row.number;
    ws.mergeCells(`B${rNum}:E${rNum}`);
    ws.mergeCells(`G${rNum}:I${rNum}`);
    ws.mergeCells(`K${rNum}:O${rNum}`);

    [1, 6, 10].forEach(c => {
      const cell = row.getCell(c);
      cell.font = { bold: true, color: { argb: 'FF475569' }, size: 9 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    });

    [2, 7, 11].forEach(c => {
      const cell = row.getCell(c);
      cell.font = { bold: true, color: { argb: 'FF0F172A' }, size: 9.5 };
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    });
  };

  addMetaRow('Exam Title:', examInfo.name || 'Civil Engineering Exam', 'Subject / Course:', examInfo.subject || 'Civil Subject', 'Faculty In-Charge:', examInfo.createdBy || examInfo.createdByEmail || 'Civil Faculty');
  addMetaRow('Department:', examInfo.department || 'Civil Engineering', 'Semester:', examInfo.semester || 'All Semesters', 'Generated On:', new Date().toLocaleString('en-IN'));
  addMetaRow('Total Appeared:', `${totalStudents} Students`, 'Passed / Failed:', `${passedCount} Pass / ${failedCount} Fail (${passRate}%)`, 'Average Score:', `${avgScore} / ${examInfo.totalMarks || 20}`);

  ws.addRow([]); // Blank spacer

  // 4. Student Data Table Header
  const headers = [
    'Sr. No.', 'PRN Number', 'Student Name', 'Email Address', 'Department',
    'Semester', 'Set', 'Score', 'Total Marks', 'Percentage',
    'Result', 'Warnings', 'Status', 'Time (min)', 'Submitted At'
  ];

  const headerRow = ws.addRow(headers);
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.fill = TABLE_HEADER_FILL;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10, name: 'Calibri' };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  // 5. Populate Student Rows
  attemptsList.forEach((att, idx) => {
    const sc = Number(att.score) || 0;
    const tot = Number(att.totalMarks) || 20;
    const pct = tot > 0 ? (sc / tot) * 100 : 0;
    const isPass = pct >= passingPct;
    const elapsedMinutes = att.elapsedTime ? Math.round(att.elapsedTime / 60) : (att.durationMinutes || '—');

    const row = ws.addRow([
      idx + 1,
      att.prnNumber || att.prn || 'N/A',
      (att.studentName || 'Student').trim().toUpperCase(),
      att.studentEmail || '',
      att.department || examInfo.department || 'Civil Engineering',
      att.semester || examInfo.semester || '—',
      att.paperTitle || 'Set A',
      sc,
      tot,
      `${Math.round(pct)}%`,
      isPass ? 'PASS' : 'FAIL',
      att.warnings || 0,
      (att.status || 'submitted').toUpperCase(),
      elapsedMinutes,
      formatDate(att.submittedAt || att.startedAt)
    ]);

    row.height = 20;

    // Apply Zebra Striping & Borders
    const isEven = idx % 2 === 0;
    row.eachCell((cell, colNum) => {
      cell.border = THIN_BORDER;
      cell.font = { name: 'Calibri', size: 9.5 };

      if (isEven) {
        cell.fill = ZEBRA_FILL;
      }

      // Column alignments
      if ([1, 2, 6, 7, 8, 9, 10, 11, 12, 13, 14].includes(colNum)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }

      // Result column highlighting
      if (colNum === 11) {
        cell.font = { bold: true, color: { argb: isPass ? 'FF059669' : 'FFDC2626' } };
        cell.fill = isPass ? PASS_FILL : FAIL_FILL;
      }
    });
  });

  return ws;
}

/**
 * Main export function
 */
async function exportCivilResults() {
  if (!ExcelJS) {
    throw new Error('ExcelJS module is not available in this environment. Please ensure exceljs is installed.');
  }
  if (!fs.existsSync(desktopDir)) {
    try {
      fs.mkdirSync(desktopDir, { recursive: true });
    } catch (_) {}
  }
  console.log('================================================================');
  console.log('🏗️ EXPORTING CIVIL & CIVIL & ENV. ENGG. EXAM RESULTS BY TEACHER');
  console.log('================================================================');

  // 1. Load data
  const rawExams = loadJsonFile('exams.json');
  const rawPapers = loadJsonFile('papers.json');
  const rawAttempts = loadJsonFile('exam_attempts.json');
  const rawUsers = loadJsonFile('users.json');

  console.log(`📦 Loaded ${rawExams.length} exams, ${rawPapers.length} papers, ${rawAttempts.length} attempts.`);

  // Map users to lookup teacher info if needed
  const userById = new Map();
  const userByEmail = new Map();
  rawUsers.forEach(u => {
    if (u.id || u.uid || u._id) userById.set(u.id || u.uid || u._id, u);
    if (u.email) userByEmail.set(u.email.toLowerCase().trim(), u);
  });

  // 2. Identify Civil Exams
  const civilExamMap = new Map();
  const examPaperMap = new Map(); // examId -> Set of paperIds
  const paperToExamMap = new Map(); // paperId -> exam

  rawExams.forEach(ex => {
    const eId = String(ex._id || ex.id);
    const dept = ex.department || '';
    const name = ex.name || '';
    const subj = ex.subject || '';

    // Check if exam is in Civil Engineering or Civil & Environmental Engineering
    if (isCivilDepartment(dept) || isCivilDepartment(subj)) {
      civilExamMap.set(eId, ex);
    }
  });

  // Map papers
  rawPapers.forEach(p => {
    const pId = String(p._id || p.id || p.paperId || '');
    if (!pId) return;
    const eId = String(p.examId || p.exam_id || '');
    if (eId) {
      if (!examPaperMap.has(eId)) examPaperMap.set(eId, new Set());
      examPaperMap.get(eId).add(pId);
      if (civilExamMap.has(eId)) {
        paperToExamMap.set(pId, civilExamMap.get(eId));
      }
    } else if (isCivilDepartment(p.department)) {
      // Standalone paper
      paperToExamMap.set(pId, {
        id: pId,
        name: p.title || 'Civil Paper',
        subject: p.subject || 'Civil Engineering',
        department: p.department || 'Civil Engineering',
        createdBy: p.createdBy,
        createdByEmail: p.createdByEmail
      });
    }
  });

  console.log(`🎯 Identified ${civilExamMap.size} Civil & Civil & Env. Engg. Exams.`);

  // 3. Link Attempts to Civil Exams
  const examAttemptsMap = new Map(); // examId -> [attempts]
  const unmatchedCivilAttempts = [];

  rawAttempts.forEach(att => {
    const pId = String(att.paperId || att.paper_id || '');
    const eId = String(att.examId || att.exam_id || '');

    let targetExam = null;
    let targetExamId = null;

    if (eId && civilExamMap.has(eId)) {
      targetExamId = eId;
      targetExam = civilExamMap.get(eId);
    } else if (pId && paperToExamMap.has(pId)) {
      targetExam = paperToExamMap.get(pId);
      targetExamId = String(targetExam._id || targetExam.id);
    } else if (isCivilDepartment(att.department)) {
      // Attempt belongs to a Civil student
      unmatchedCivilAttempts.push(att);
      return;
    }

    if (targetExam && targetExamId) {
      if (!examAttemptsMap.has(targetExamId)) {
        examAttemptsMap.set(targetExamId, []);
      }
      examAttemptsMap.get(targetExamId).push(att);
    }
  });

  console.log(`📊 Matched attempts across Civil exams. Total exams with results: ${examAttemptsMap.size}`);

  // 4. Group Exams by Teacher
  // teacherKey -> { teacherName, teacherEmail, exams: [ { exam, attempts } ] }
  const teacherGroups = new Map();

  civilExamMap.forEach((exam, eId) => {
    const attempts = examAttemptsMap.get(eId) || [];
    
    // Resolve teacher name
    let teacherName = exam.createdBy || '';
    const teacherEmail = exam.createdByEmail || '';

    if (!teacherName && teacherEmail && userByEmail.has(teacherEmail.toLowerCase())) {
      teacherName = userByEmail.get(teacherEmail.toLowerCase()).name;
    }
    if (!teacherName && exam.createdById && userById.has(exam.createdById)) {
      teacherName = userById.get(exam.createdById).name;
    }
    if (!teacherName) {
      teacherName = teacherEmail ? teacherEmail.split('@')[0] : 'Civil Faculty';
    }

    // Format clean teacher folder name
    teacherName = teacherName.replace(/^Prof\.?\s*/i, 'Prof. ').trim();
    const teacherFolder = cleanFilename(teacherName);

    if (!teacherGroups.has(teacherFolder)) {
      teacherGroups.set(teacherFolder, {
        teacherName,
        teacherEmail,
        exams: []
      });
    }

    teacherGroups.get(teacherFolder).exams.push({
      exam,
      attempts
    });
  });

  // Ensure root output directory exists
  if (!fs.existsSync(desktopDir)) {
    fs.mkdirSync(desktopDir, { recursive: true });
  }

  // 5. Generate Individual Excel Workbooks by Teacher
  let totalFilesGenerated = 0;
  let totalStudentRecordsExported = 0;
  const summaryManifest = [];

  for (const [teacherFolder, group] of teacherGroups.entries()) {
    const teacherPath = path.join(desktopDir, teacherFolder);
    if (!fs.existsSync(teacherPath)) {
      fs.mkdirSync(teacherPath, { recursive: true });
    }

    for (const { exam, attempts } of group.exams) {
      // Sort attempts by PRN / Name
      attempts.sort((a, b) => {
        const prnA = String(a.prnNumber || a.prn || '');
        const prnB = String(b.prnNumber || b.prn || '');
        return prnA.localeCompare(prnB);
      });

      const wb = new ExcelJS.Workbook();
      wb.creator = 'DIET Examination Portal';
      wb.created = new Date();

      const examTitle = exam.name || exam.title || 'Exam';
      const subject = exam.subject || 'Civil Engineering';
      const semester = exam.semester || '';
      
      const sheetName = `${cleanFilename(subject)}_${cleanFilename(examTitle)}`.slice(0, 31);
      await buildExamWorksheet(wb, sheetName, exam, attempts);

      const fileName = `${cleanFilename(examTitle)}_${cleanFilename(subject)}_${cleanFilename(semester)}_Results.xlsx`;
      const filePath = path.join(teacherPath, fileName);

      await wb.xlsx.writeFile(filePath);
      totalFilesGenerated++;
      totalStudentRecordsExported += attempts.length;

      summaryManifest.push({
        examId: String(exam._id || exam.id),
        exam,
        attempts,
        teacher: group.teacherName,
        email: group.teacherEmail,
        examName: examTitle,
        subject,
        semester,
        department: exam.department,
        totalParticipants: attempts.length,
        filePath: filePath
      });
    }
  }

  // 6. Generate Master Consolidated Excel Workbook with all Civil Results
  console.log('📑 Creating Consolidated Master Civil Engineering Workbook...');
  const masterWb = new ExcelJS.Workbook();
  masterWb.creator = 'DIET Examination System';
  masterWb.created = new Date();

  // Summary Sheet in Master Workbook
  const summaryWs = masterWb.addWorksheet('Overview Summary');
  summaryWs.columns = [
    { width: 8 },  // Sr. No.
    { width: 28 }, // Teacher Name
    { width: 28 }, // Exam Name
    { width: 32 }, // Subject
    { width: 30 }, // Department
    { width: 16 }, // Semester
    { width: 18 }, // Total Students
    { width: 30 }  // File Location
  ];

  summaryWs.mergeCells('A1:H1');
  const mTitle = summaryWs.getCell('A1');
  mTitle.value = 'DNYANSHREE INSTITUTE OF ENGINEERING & TECHNOLOGY';
  mTitle.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 14 };
  mTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  mTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  summaryWs.getRow(1).height = 30;

  summaryWs.mergeCells('A2:H2');
  const mSub = summaryWs.getCell('A2');
  mSub.value = 'CIVIL & CIVIL & ENVIRONMENTAL ENGINEERING — ALL EXAMS DIRECTORY';
  mSub.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
  mSub.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
  mSub.alignment = { horizontal: 'center', vertical: 'middle' };
  summaryWs.getRow(2).height = 22;

  summaryWs.addRow([]);

  const sumHeaders = ['Sr.', 'Teacher / Faculty', 'Exam Name', 'Subject', 'Department', 'Semester', 'Appeared', 'Teacher Folder'];
  const sHRow = summaryWs.addRow(sumHeaders);
  sHRow.height = 24;
  sHRow.eachCell(cell => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
  });

  summaryManifest.forEach((item, idx) => {
    const sRow = summaryWs.addRow([
      idx + 1,
      item.teacher,
      item.examName,
      item.subject,
      item.department,
      item.semester,
      item.totalParticipants,
      cleanFilename(item.teacher)
    ]);
    sRow.height = 20;
    sRow.eachCell((cell, col) => {
      cell.border = { top: { style: 'thin', color: { argb: 'FFE2E8F0' } }, bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };
      if ([1, 6, 7].includes(col)) cell.alignment = { horizontal: 'center', vertical: 'middle' };
    });
  });

  // Add individual sheets to master workbook for each exam with participants
  for (const item of summaryManifest) {
    if (item.totalParticipants > 0) {
      const ex = item.exam || civilExamMap.get(item.examId) || { name: item.examName, subject: item.subject, department: item.department, semester: item.semester, createdBy: item.teacher };
      const atts = item.attempts || examAttemptsMap.get(item.examId) || [];
      const sName = `${cleanFilename(item.subject)}`.slice(0, 24);
      // Ensure unique sheet name
      let uniqueName = sName;
      let counter = 1;
      while (masterWb.getWorksheet(uniqueName)) {
        uniqueName = `${sName.slice(0, 20)}_${counter++}`;
      }
      await buildExamWorksheet(masterWb, uniqueName, ex, atts);
    }
  }

  const masterPath = path.join(desktopDir, '00_ALL_CIVIL_EXAMS_CONSOLIDATED.xlsx');
  await masterWb.xlsx.writeFile(masterPath);

  // 7. Write a clean README / Manifest
  const manifestText = `================================================================
DNYANSHREE INSTITUTE OF ENGINEERING & TECHNOLOGY
CIVIL & CIVIL & ENVIRONMENTAL ENGINEERING — EXAM RESULTS ARCHIVE
Generated: ${new Date().toLocaleString('en-IN')}
Destination: ${desktopDir}
================================================================

📁 FOLDERS SEGREGATED BY TEACHER:
${Array.from(teacherGroups.keys()).map(t => `• ${t} (${teacherGroups.get(t).exams.length} exam files)`).join('\n')}

📊 SUMMARY OF EXAMS:
${summaryManifest.map(m => `• [${m.teacher}] ${m.examName} - ${m.subject} (${m.semester}): ${m.totalParticipants} students`).join('\n')}

⭐ CONSOLIDATED WORKBOOK:
• 00_ALL_CIVIL_EXAMS_CONSOLIDATED.xlsx (Contains overview and all exam sheets in one file)

Total Teachers: ${teacherGroups.size}
Total Files Generated: ${totalFilesGenerated + 1}
Total Student Records Exported: ${totalStudentRecordsExported}
================================================================`;

  fs.writeFileSync(path.join(desktopDir, 'README_RESULTS_SUMMARY.txt'), manifestText, 'utf8');

  console.log('================================================================');
  console.log(`🎉 SUCCESS: Generated ${totalFilesGenerated} Excel files across ${teacherGroups.size} teachers!`);
  console.log(`📁 Destination: ${desktopDir}`);
  console.log(`📊 Total Student Attempts Exported: ${totalStudentRecordsExported}`);
  console.log('================================================================');

  return {
    success: true,
    destination: desktopDir,
    totalTeachers: teacherGroups.size,
    totalFiles: totalFilesGenerated + 1,
    totalRecords: totalStudentRecordsExported,
    manifest: summaryManifest
  };
}

module.exports = { exportCivilResults };

if (require.main === module) {
  exportCivilResults().catch(console.error);
}
