import React, { useState, useRef } from 'react';
import { collection, addDoc } from '../utils/vpsFirestoreShim';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';

const SET_NAMES = ['Set A', 'Set B', 'Set C', 'Set D'];

export const TIME_SLOTS = [];
for (let h = 7; h <= 20; h++) {
  for (let m = 0; m < 60; m += 15) {
    if (h === 20 && m > 0) break;
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const hh = String(h12).padStart(2, '0');
    const mm = String(m).padStart(2, '0');
    TIME_SLOTS.push(`${hh}:${mm} ${ampm}`);
  }
}

export const generateDateSlots = () => {
  const dates = [];
  const start = new Date();
  start.setDate(start.getDate() - 15); // Start 15 days ago
  for (let i = 0; i < 180; i++) { // Next ~6 months of academic dates
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    dates.push(`${yyyy}-${mm}-${dd}`);
  }
  return dates;
};
export const DATE_SLOTS = generateDateSlots();

export function getTodayDateStr() {
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dd = String(today.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function splitScheduleDateTime(dtStr) {
  const todayStr = getTodayDateStr();
  if (!dtStr) return { date: todayStr, time: '10:00 AM' };
  try {
    const s = String(dtStr).trim();
    if (s.includes('T') || s.includes(' ')) {
      const parts = s.split(/[T ]/);
      const dPart = parts[0];
      const tPart = (parts[1] || '10:00').substring(0, 5);
      const [hStr, mStr] = tPart.split(':');
      let h = parseInt(hStr, 10);
      if (isNaN(h)) h = 10;
      const mm = mStr || '00';
      const ampm = h >= 12 ? 'PM' : 'AM';
      const h12 = h % 12 === 0 ? 12 : h % 12;
      return { date: dPart || todayStr, time: `${String(h12).padStart(2, '0')}:${mm} ${ampm}` };
    }
    return { date: s || todayStr, time: '10:00 AM' };
  } catch {
    return { date: dtStr || todayStr, time: '10:00 AM' };
  }
}

export function extractCellText(cellOrVal) {
  if (cellOrVal == null) return '';
  const val = (cellOrVal && typeof cellOrVal === 'object' && 'value' in cellOrVal) ? cellOrVal.value : cellOrVal;
  if (val == null) return '';

  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();

  // 1. Excel Rich Text object (generated when text contains symbols like =, /, @, &, (), %, ?, bold/italics)
  if (val.richText && Array.isArray(val.richText)) {
    return val.richText.map(part => part.text || '').join('').trim();
  }

  // 2. Excel Formula object (triggered when text starts with "=" or contains symbols like =, /, (, ), %, &)
  if (val.formula) {
    if (val.result !== undefined && val.result !== null) {
      if (typeof val.result === 'string' && val.result !== '[object Object]') return val.result.trim();
      if (typeof val.result === 'number') return String(val.result).trim();
      if (val.result.richText && Array.isArray(val.result.richText)) {
        return val.result.richText.map(part => part.text || '').join('').trim();
      }
      // If result is an Excel error (e.g. { error: '#NAME?' } because text was "= V / R"), recover the original text
      if (typeof val.result === 'object' && val.result.error) {
        return `=${val.formula}`.trim();
      }
    }
    // Result was not computed or pending, return formula text itself
    return `=${val.formula}`.trim();
  }

  // 3. Formula result without formula field
  if (val.result !== undefined && val.result !== null) {
    if (typeof val.result === 'string' && val.result !== '[object Object]') return val.result.trim();
    if (typeof val.result === 'number') return String(val.result).trim();
    if (val.result.richText && Array.isArray(val.result.richText)) {
      return val.result.richText.map(part => part.text || '').join('').trim();
    }
  }

  // 4. Hyperlink object (triggered by emails with @, web links, or text containing & and ?)
  if (val.text !== undefined && val.text !== null) {
    return String(val.text).trim();
  }
  if (val.hyperlink) {
    return String(val.hyperlink).trim();
  }

  // 5. Fallback to cell.text
  if (cellOrVal && typeof cellOrVal === 'object' && typeof cellOrVal.text === 'string' && cellOrVal.text.trim()) {
    return cellOrVal.text.trim();
  }

  const str = String(val).trim();
  return str === '[object Object]' ? '' : str;
}

export function parseScheduleDateTime(valB, valC) {
  if (valB == null && valC == null) return '';

  let dateStr = '';
  let timeStr = '';

  // 1. Process Date from valB
  if (valB instanceof Date && !isNaN(valB.getTime())) {
    const y = valB.getFullYear();
    const m = String(valB.getMonth() + 1).padStart(2, '0');
    const d = String(valB.getDate()).padStart(2, '0');
    dateStr = `${y}-${m}-${d}`;
    const hh = String(valB.getHours()).padStart(2, '0');
    const mm = String(valB.getMinutes()).padStart(2, '0');
    if (valB.getHours() !== 0 || valB.getMinutes() !== 0) {
      timeStr = `${hh}:${mm}`;
    }
  } else if (typeof valB === 'number' && valB > 30000 && valB < 60000) {
    // Excel date serial number (e.g. 45589 for Oct 2026)
    const excelDate = new Date(Math.round((valB - 25569) * 86400 * 1000));
    if (!isNaN(excelDate.getTime())) {
      const y = excelDate.getFullYear();
      const m = String(excelDate.getMonth() + 1).padStart(2, '0');
      const d = String(excelDate.getDate()).padStart(2, '0');
      dateStr = `${y}-${m}-${d}`;
    }
  } else if (valB != null) {
    let s = String(valB).trim();
    // Strip weekday if present, e.g. "2026-10-24 (Sat)" -> "2026-10-24"
    s = s.replace(/\s*\([^)]*\)/, '').trim();
    if (s.includes('T') || s.includes(' ')) {
      const parts = s.split(/[T ]/);
      if (parts.length >= 2) {
        dateStr = parts[0].trim();
        timeStr = parts[1].trim();
      } else {
        dateStr = s;
      }
    } else {
      dateStr = s;
    }
  }

  // 2. Process Time from valC if selected
  if (valC != null && String(valC).trim()) {
    const rawTime = String(valC).trim();
    const match12 = rawTime.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
    if (match12) {
      let h = parseInt(match12[1], 10);
      const m = match12[2];
      const ampm = (match12[3] || '').toUpperCase();
      if (ampm === 'PM' && h < 12) h += 12;
      if (ampm === 'AM' && h === 12) h = 0;
      timeStr = `${String(h).padStart(2, '0')}:${m}`;
    } else if (/^\d{1,2}:\d{2}$/.test(rawTime)) {
      timeStr = rawTime;
    }
  }

  if (!dateStr) return '';
  if (!timeStr) timeStr = '00:00';

  // Normalize DD/MM/YYYY or DD-MM-YYYY to YYYY-MM-DD if needed
  if (/^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(dateStr)) {
    const parts = dateStr.split(/[/-]/);
    dateStr = `${parts[2]}-${String(parts[1]).padStart(2, '0')}-${String(parts[0]).padStart(2, '0')}`;
  }

  return `${dateStr} ${timeStr}`;
}

function ExamImport({ user, onClose, onImported }) {
  const { departments = [] } = useApp();
  const [step, setStep] = useState(1);
  const [parsedData, setParsedData] = useState(null);
  const [errors, setErrors] = useState([]);
  const [loading, setLoading] = useState(false);
  const fileInputRef = useRef(null);

  const handleDownloadTemplate = async () => {
    setLoading(true);
    try {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      wb.creator = 'Proctored Exam System';

      const info = wb.addWorksheet('Exam Info');
      info.columns = [{ width: 36 }, { width: 30 }, { width: 30 }];

      const r1 = info.addRow(['EXAM CONFIGURATION — Fill Columns B & C', '', '']);
      r1.height = 26;
      ['A1', 'B1', 'C1'].forEach(addr => {
        const c = info.getCell(addr);
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
        c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
        c.alignment = { vertical: 'middle' };
      });

      const r2 = info.addRow(['Yellow cells are editable. Pick Date (Col B dropdown) & Time (Col C dropdown).', '', '']);
      ['A2','B2','C2'].forEach(addr => {
        info.getCell(addr).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F5F5' } };
      });
      r2.getCell(1).font = { italic: true, color: { argb: 'FF888888' }, size: 10 };

      const LABEL_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6F1' } };
      const INPUT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
      const INPUT_BORDER = { bottom: { style: 'medium', color: { argb: 'FFBFBFBF' } } };
      const HINT_FONT = { italic: true, color: { argb: 'FF94A3B8' }, size: 9 };

      const addInfoRow = (label, valB = '', hintC = '', isInputC = false) => {
        const r = info.addRow([label, valB, hintC]);
        r.height = 22;
        r.getCell(1).font = { bold: true };
        r.getCell(1).fill = LABEL_FILL;
        r.getCell(1).alignment = { vertical: 'middle' };
        r.getCell(2).fill = INPUT_FILL;
        r.getCell(2).border = INPUT_BORDER;
        r.getCell(2).alignment = { vertical: 'middle' };

        if (isInputC) {
          r.getCell(3).fill = INPUT_FILL;
          r.getCell(3).border = INPUT_BORDER;
          r.getCell(3).alignment = { vertical: 'middle' };
        } else {
          r.getCell(3).font = HINT_FONT;
          r.getCell(3).alignment = { vertical: 'middle' };
        }
      };

      const defaultDateStr = getTodayDateStr();
      addInfoRow('Exam Name *', '', '(e.g. Unit 1 Examination)');
      addInfoRow('Subject / Course *', '', '(e.g. Blockchain Technology)');
      addInfoRow('Department * (select from dropdown)', '', '(Select from dropdown)');
      addInfoRow('Semester * (select from dropdown)', '', '(Select from dropdown)');
      addInfoRow('Duration (minutes) *', '45', '(Minutes, e.g. 45 or 60)');
      addInfoRow('Schedule Start Date * (Col B=Date, Col C=Time)', defaultDateStr, '10:00 AM', true);
      addInfoRow('Schedule End Date   * (Col B=Date, Col C=Time)', defaultDateStr, '11:00 AM', true);
      addInfoRow('Total Questions Per Set *', '25', '(e.g. 25 or 30 questions)');
      addInfoRow('Passing Percentage % (e.g. 40)', '40', '(Minimum % to pass)');

      // Reference sheet for dropdown lists (Excel strips inline list formulas longer than 255 chars, so a reference sheet is required)
      const listsSheet = wb.addWorksheet('Lists');
      listsSheet.state = 'hidden';

      const deptList = (departments && departments.length > 0) ? departments : [
        'AI & DS Engineering',
        'Civil Engineering',
        'Civil & Environmental Engineering',
        'Computer Science & Engineering',
        'Electrical Engineering',
        'Electrical & Computer Engineering',
        'Electronics & Telecommunication Engineering',
        'Mechanical Engineering',
        'Mechanical & Mechatronics Engineering',
        'Applied Science & Engineering'
      ];
      deptList.forEach((d, idx) => {
        listsSheet.getCell(`A${idx + 1}`).value = d;
      });

      const semList = [
        'Semester 1', 'Semester 2', 'Semester 3', 'Semester 4',
        'Semester 5', 'Semester 6', 'Semester 7', 'Semester 8'
      ];
      semList.forEach((s, idx) => {
        listsSheet.getCell(`B${idx + 1}`).value = s;
      });

      // Time list: 07:00 AM to 08:00 PM every 15 mins
      TIME_SLOTS.forEach((t, idx) => {
        listsSheet.getCell(`C${idx + 1}`).value = t;
      });

      // Date list: Next 6 months of dates
      DATE_SLOTS.forEach((d, idx) => {
        listsSheet.getCell(`D${idx + 1}`).value = d;
      });

      info.getCell('B5').dataValidation = {
        type: 'list', allowBlank: false,
        formulae: [`Lists!$A$1:$A$${deptList.length}`],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Department', error: 'Please select a department from the dropdown.'
      };
      info.getCell('B6').dataValidation = {
        type: 'list', allowBlank: false,
        formulae: [`Lists!$B$1:$B$${semList.length}`],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Semester', error: 'Please select a semester from the dropdown.'
      };
      info.getCell('B7').dataValidation = {
        type: 'whole', operator: 'greaterThan', formulae: [0],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Duration', error: 'Enter a positive whole number (e.g. 45).'
      };

      // Date dropdown validations for B8 & B9 (displays dropdown arrow in Excel Desktop, Web & Google Sheets)
      const dateValidation = {
        type: 'list',
        allowBlank: false,
        formulae: [`Lists!$D$1:$D$${DATE_SLOTS.length}`],
        showInputMessage: true,
        promptTitle: '📅 Select Exam Date',
        prompt: 'Click the dropdown arrow to pick a date (YYYY-MM-DD), or type directly.',
        showErrorMessage: false, // allows typing any custom date as well
      };
      info.getCell('B8').dataValidation = dateValidation;
      info.getCell('B9').dataValidation = dateValidation;

      // Time dropdown validations for C8 & C9 (15-min increments from 07:00 AM to 08:00 PM)
      const timeValidation = {
        type: 'list',
        allowBlank: false,
        formulae: [`Lists!$C$1:$C$${TIME_SLOTS.length}`],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Time', error: 'Please select a time from the dropdown.'
      };
      info.getCell('C8').dataValidation = timeValidation;
      info.getCell('C9').dataValidation = timeValidation;

      info.getCell('B10').dataValidation = {
        type: 'whole', operator: 'between', formulae: [1, 200],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Count', error: 'Must be between 1 and 200.'
      };
      info.getCell('B11').dataValidation = {
        type: 'whole', operator: 'between', formulae: [1, 100],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Pass %', error: 'Passing percentage must be between 1 and 100.'
      };

      const HDR_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
      const HDR_FONT = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      const ALT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F8FF' } };

      SET_NAMES.forEach(setName => {
        const sheet = wb.addWorksheet(setName);
        sheet.columns = [
          { width: 5 }, { width: 70 }, { width: 28 }, { width: 28 }, { width: 28 }, { width: 28 }, { width: 17 }, { width: 12 }
        ];
        const hdr = sheet.addRow(['No.', 'Question Text *', 'Option A *', 'Option B *', 'Option C *', 'Option D *', 'Correct (1-4) *', 'Marks']);
        hdr.height = 32;
        hdr.eachCell(cell => {
          cell.fill = HDR_FILL; cell.font = HDR_FONT;
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        });
        sheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }];
        for (let i = 1; i <= 100; i++) {
          const row = sheet.addRow([i, '', '', '', '', '', '', '']);
          row.height = 20;
          row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
          row.getCell(1).font = { color: { argb: 'FF888888' } };
          row.getCell(2).alignment = { wrapText: true, vertical: 'middle' };
          if (i % 2 === 0) {
            [2,3,4,5,6,7,8].forEach(col => { row.getCell(col).fill = ALT_FILL; });
          }
          row.getCell(7).dataValidation = {
            type: 'list', allowBlank: true, formulae: ['"1,2,3,4"'],
            showErrorMessage: true, errorStyle: 'stop',
            errorTitle: 'Invalid Answer', error: '1=Option A, 2=Option B, 3=Option C, 4=Option D.'
          };
          row.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' };
          row.getCell(8).alignment = { horizontal: 'center', vertical: 'middle' };
        }
      });

      const buf = await wb.xlsx.writeBuffer();
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'Exam_Import_Template.xlsx';
      document.body.appendChild(a); a.click();
      document.body.removeChild(a); URL.revokeObjectURL(url);
    } catch (err) { alert('Failed to generate template: ' + err.message); }
    finally { setLoading(false); }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    setLoading(true); setErrors([]); setParsedData(null);
    try {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await file.arrayBuffer());
      const errs = [];

      const infoSheet = wb.getWorksheet('Exam Info');
      if (!infoSheet) {
        setErrors(['"Exam Info" sheet not found. Use the official template and do not rename sheets.']);
        setLoading(false); return;
      }

      const cellVal = (col, row) => infoSheet.getCell(col + row).value;
      const cell = (row) => extractCellText(infoSheet.getCell('B' + row));
      const examName = cell(3), subject = cell(4), department = cell(5), semester = cell(6);
      const durationRaw = cell(7);
      const scheduleStart = parseScheduleDateTime(cellVal('B', 8), cellVal('C', 8));
      const scheduleEnd = parseScheduleDateTime(cellVal('B', 9), cellVal('C', 9));
      const totalQRaw = cell(10), passPctRaw = cell(11);

      if (!examName) errs.push('Exam Name is required (Exam Info B3).');
      if (!subject) errs.push('Subject / Course is required (Exam Info B4).');
      if (!department || (departments.length > 0 && !departments.includes(department)))
        errs.push('Department is invalid or not selected from dropdown (Exam Info B5). Got: "' + department + '"');
      if (!semester) errs.push('Semester is required (Exam Info B6).');
      const durationMinutes = parseInt(durationRaw);
      if (!durationRaw || isNaN(durationMinutes) || durationMinutes < 1)
        errs.push('Duration must be a positive number (Exam Info B7).');
      if (!scheduleStart) errs.push('Schedule Start is required (Exam Info B8/C8). Please select a date and time.');
      if (!scheduleEnd) errs.push('Schedule End is required (Exam Info B9/C9). Please select a date and time.');
      const totalQPerSet = parseInt(totalQRaw);
      if (!totalQRaw || isNaN(totalQPerSet) || totalQPerSet < 1)
        errs.push('Total Questions Per Set must be a positive number (Exam Info B10).');

      let passingPercentage = 40;
      if (passPctRaw) {
        const parsedPass = parseInt(passPctRaw);
        if (!isNaN(parsedPass) && parsedPass > 0 && parsedPass <= 100) {
          passingPercentage = parsedPass;
        }
      }

      const parsedSets = {};
      for (const setName of SET_NAMES) {
        const sheet = wb.getWorksheet(setName);
        if (!sheet) { errs.push('"' + setName + '" sheet is missing. All 4 sets are required.'); continue; }
        const questions = []; const setErrs = [];
        sheet.eachRow({ includeEmpty: false }, (row, rowIdx) => {
          if (rowIdx === 1) return;
          const qText = extractCellText(row.getCell(2)); if (!qText) return;
          const optA = extractCellText(row.getCell(3));
          const optB = extractCellText(row.getCell(4));
          const optC = extractCellText(row.getCell(5));
          const optD = extractCellText(row.getCell(6));
          const correctNum = parseInt(extractCellText(row.getCell(7)));
          const marksVal = parseFloat(extractCellText(row.getCell(8)));
          const qMarks = (!isNaN(marksVal) && marksVal > 0) ? marksVal : 1;

          if (!optA || !optB || !optC || !optD)
            setErrs.push(setName + ' row ' + rowIdx + ': All 4 options are required.');
          if (isNaN(correctNum) || correctNum < 1 || correctNum > 4)
            setErrs.push(setName + ' row ' + rowIdx + ': Correct answer must be 1, 2, 3, or 4.');
          questions.push({
            questionText: qText,
            options: [{ text: optA, imageUrl: null }, { text: optB, imageUrl: null }, { text: optC, imageUrl: null }, { text: optD, imageUrl: null }],
            correctOptionIndex: Math.max(0, (correctNum || 1) - 1),
            marks: qMarks
          });
        });
        if (questions.length === 0) errs.push('"' + setName + '" has no questions. All 4 sets must have at least 1 question.');
        errs.push(...setErrs);
        parsedSets[setName] = questions;
      }

      if (errs.length > 0) { setErrors(errs); setLoading(false); return; }
      setParsedData({ examName, subject, department, semester, durationMinutes, scheduleStart, scheduleEnd, totalQPerSet, passingPercentage, sets: parsedSets });
      setStep(2);
    } catch (err) {
      setErrors(['Failed to read Excel file: ' + err.message]);
    } finally { setLoading(false); }
  };

  const handleConfirmImport = async () => {
    if (!parsedData) return;
    setLoading(true); setErrors([]);
    try {
      let finalSubject = parsedData.subject || '';
      if (parsedData.examName && parsedData.subject) {
        const normExam = parsedData.examName.trim().toLowerCase();
        const normSubj = parsedData.subject.trim().toLowerCase();
        if (normExam !== normSubj) {
          if (normExam.includes(normSubj)) {
            finalSubject = parsedData.examName.trim();
          } else {
            finalSubject = `${parsedData.subject.trim()} - ${parsedData.examName.trim()}`;
          }
        }
      }

      const examDocData = {
        name: parsedData.examName,
        subject: finalSubject,
        department: parsedData.department || user?.department || 'Computer Science & Engineering',
        semester: parsedData.semester || 'Semester 7',
        durationMinutes: parsedData.durationMinutes,
        scheduleStart: parsedData.scheduleStart,
        scheduleEnd: parsedData.scheduleEnd,
        passingPercentage: parsedData.passingPercentage || 40,
        status: 'draft',
        isVisible: false,
        isHidden: true,
        createdAt: new Date().toISOString(),
        importedFrom: 'excel',
        createdById: user?.uid || null,
        createdBy: user?.name || user?.email || 'Teacher',
        createdByEmail: user?.email || null
      };

      const examRef = await addDoc(collection(db, 'exams'), examDocData);

      const createdPapersList = [];
      for (const setName of SET_NAMES) {
        const qs = parsedData.sets[setName]; if (!qs || qs.length === 0) continue;
        const paperDocData = {
          title: setName,
          examId: examRef.id,
          subject: finalSubject,
          department: parsedData.department || user?.department || 'Computer Science & Engineering',
          semester: parsedData.semester || 'Semester 7',
          durationMinutes: parsedData.durationMinutes,
          scheduleStart: parsedData.scheduleStart,
          scheduleEnd: parsedData.scheduleEnd,
          passingPercentage: parsedData.passingPercentage || 40,
          status: 'draft',
          isVisible: false,
          isHidden: true,
          createdAt: new Date().toISOString(),
          createdById: user?.uid || null,
          createdBy: user?.name || user?.email || 'Teacher',
          createdByEmail: user?.email || null
        };
        const paperRef = await addDoc(collection(db, 'papers'), paperDocData);
        createdPapersList.push({ id: paperRef.id, ...paperDocData });
        await Promise.all(qs.map((q, idx) => addDoc(collection(db, 'questions'), {
          paperId: paperRef.id,
          questionText: q.questionText,
          questionImageUrl: null,
          options: q.options,
          correctOptionIndex: q.correctOptionIndex,
          marks: q.marks || 1,
          order: idx,
          department: parsedData.department || user?.department || 'Computer Science & Engineering'
        })));
      }
      setStep(3);
      if (onImported) onImported({
        exam: { id: examRef.id, ...examDocData },
        papers: createdPapersList
      });
    } catch (err) { setErrors(['Import failed: ' + err.message]); }
    finally { setLoading(false); }
  };

  const totalQ = parsedData ? SET_NAMES.reduce((s, n) => s + (parsedData.sets[n]?.length || 0), 0) : 0;

  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.6)', display:'flex', alignItems:'center', justifyContent:'center', zIndex:1000, padding:'1rem' }}>
      <div className="glass-card" style={{ width:'100%', maxWidth:'680px', maxHeight:'90vh', overflowY:'auto', padding:'2rem', position:'relative' }}>
        <div className="flex-between" style={{ marginBottom:'1.5rem' }}>
          <div>
            <h3 style={{ fontSize:'1.35rem', margin:0 }}>📥 Import Exam from Excel</h3>
            <p style={{ color:'var(--text-secondary)', fontSize:'0.82rem', marginTop:'0.3rem' }}>
              {step===1 && 'Download the template, fill it in, then upload.'}
              {step===2 && 'Review the parsed data before saving to Firestore.'}
              {step===3 && 'Import complete!'}
            </p>
          </div>
          <button className="btn btn-secondary" onClick={onClose} style={{ padding:'0.4rem 0.8rem' }}>✕ Close</button>
        </div>

        {step === 1 && (
          <div>
            <div style={{ background:'rgba(99,102,241,0.08)', borderRadius:'10px', padding:'1.25rem', marginBottom:'1.5rem', border:'1px solid rgba(99,102,241,0.2)' }}>
              <p style={{ fontWeight:600, marginBottom:'0.5rem' }}>Step 1 — Download the Template</p>
              <p style={{ fontSize:'0.85rem', color:'var(--text-secondary)', marginBottom:'1rem' }}>
                5 sheets: <strong>Exam Info</strong> (with Department &amp; Semester dropdowns, Date calendar pickers, and Time dropdowns) + <strong>Set A, Set B, Set C, Set D</strong>.
                Correct-answer column has a 1–4 dropdown. All 4 sets are mandatory.
              </p>
              <button className="btn btn-primary" onClick={handleDownloadTemplate} disabled={loading}>
                {loading ? '⏳ Generating...' : '📥 Download Excel Template'}
              </button>
            </div>
            <div style={{ background:'rgba(16,185,129,0.08)', borderRadius:'10px', padding:'1.25rem', border:'1px solid rgba(16,185,129,0.2)' }}>
              <p style={{ fontWeight:600, marginBottom:'0.5rem' }}>Step 2 — Upload Filled Template</p>
              <p style={{ fontSize:'0.85rem', color:'var(--text-secondary)', marginBottom:'1rem' }}>Do <strong>not</strong> rename any sheets. Use the Exam Info dropdown for department selection.</p>
              <input ref={fileInputRef} type="file" accept=".xlsx,.xls" style={{ display:'none' }} onChange={handleFileUpload} />
              <button className="btn btn-primary" style={{ background:'linear-gradient(135deg,#10b981,#059669)' }}
                onClick={() => fileInputRef.current?.click()} disabled={loading}>
                {loading ? '⏳ Parsing...' : '📤 Upload & Parse Excel'}
              </button>
            </div>
            {errors.length > 0 && (
              <div style={{ marginTop:'1.25rem', background:'rgba(239,68,68,0.08)', border:'1px solid rgba(239,68,68,0.3)', borderRadius:'8px', padding:'1rem' }}>
                <p style={{ fontWeight:600, color:'#ef4444', marginBottom:'0.5rem' }}>❌ Fix these errors and re-upload:</p>
                <ul style={{ margin:0, paddingLeft:'1.25rem' }}>
                  {errors.map((e,i) => <li key={i} style={{ fontSize:'0.85rem', color:'#ef4444', marginBottom:'0.25rem' }}>{e}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}

        {step === 2 && parsedData && (
          <div>
            <div style={{ background:'rgba(0,0,0,0.12)', borderRadius:'10px', padding:'1.25rem', marginBottom:'1.25rem' }}>
              <p style={{ fontWeight:600, marginBottom:'0.75rem' }}>📋 Exam Details</p>
              {[['Exam Name', parsedData.examName], ['Subject', parsedData.subject], ['Department', parsedData.department],
                ['Semester', parsedData.semester], ['Duration', parsedData.durationMinutes + ' minutes'], 
                ['Schedule Start', parsedData.scheduleStart], ['Schedule End', parsedData.scheduleEnd], 
                ['Total Questions (all sets)', totalQ]
              ].map(([label, val]) => (
                <div key={label} className="flex-between" style={{ padding:'0.35rem 0', borderBottom:'1px solid var(--border-color)' }}>
                  <span style={{ color:'var(--text-secondary)', fontSize:'0.85rem' }}>{label}</span>
                  <strong style={{ fontSize:'0.9rem' }}>{val}</strong>
                </div>
              ))}
            </div>
            <div style={{ marginBottom:'1.5rem' }}>
              <p style={{ fontWeight:600, marginBottom:'0.75rem' }}>📄 Paper Sets</p>
              {SET_NAMES.map(setName => {
                const qs = parsedData.sets[setName] || [];
                return (
                  <div key={setName} className="flex-between" style={{ padding:'0.6rem 1rem', background:'rgba(0,0,0,0.1)', borderRadius:'8px', marginBottom:'0.5rem' }}>
                    <span style={{ fontWeight:500 }}>{setName}</span>
                    <span className={'badge ' + (qs.length > 0 ? 'badge-success' : 'badge-danger')}>
                      {qs.length} question{qs.length !== 1 ? 's' : ''}
                    </span>
                  </div>
                );
              })}
            </div>
            {errors.length > 0 && (
              <div style={{ marginBottom:'1.25rem', background:'rgba(239,68,68,0.08)', border:'1px solid rgba(239,68,68,0.3)', borderRadius:'8px', padding:'1rem' }}>
                <p style={{ fontWeight:600, color:'#ef4444', marginBottom:'0.5rem' }}>❌ Import errors:</p>
                {errors.map((e,i) => <p key={i} style={{ fontSize:'0.85rem', color:'#ef4444', margin:'0.2rem 0' }}>{e}</p>)}
              </div>
            )}
            <div className="flex-row" style={{ gap:'0.75rem' }}>
              <button className="btn btn-primary" onClick={handleConfirmImport} disabled={loading} style={{ flex:1 }}>
                {loading ? '⏳ Importing...' : '✅ Confirm & Import to Firestore'}
              </button>
              <button className="btn btn-secondary" onClick={() => { setStep(1); setErrors([]); setParsedData(null); }} disabled={loading}>← Back</button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div style={{ textAlign:'center', padding:'2rem 0' }}>
            <div style={{ fontSize:'3rem', marginBottom:'0.75rem' }}>✅</div>
            <h4 style={{ fontSize:'1.2rem', marginBottom:'0.5rem' }}>Import Successful!</h4>
            <p style={{ color:'var(--text-secondary)', fontSize:'0.9rem', marginBottom:'1.5rem' }}>
              Exam "<strong>{parsedData?.examName}</strong>" created with {SET_NAMES.filter(n => parsedData?.sets[n]?.length > 0).length} paper sets and {totalQ} total questions.
              All sets are saved as <em>draft</em> — publish each one when ready.
            </p>
            <button className="btn btn-primary" onClick={onClose}>Go to Papers List</button>
          </div>
        )}
      </div>
    </div>
  );
}

export default ExamImport;
