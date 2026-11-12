const fs = require('fs');
const path = require('path');
const { db } = require('../firebase');
const pool = require('../supabase');

let isRunning = false;

async function runFullAudit() {
  if (isRunning) return;
  isRunning = true;
  console.log('🚀 [AUDIT ENGINE] Running comprehensive master database & backup audit...');

  try {
    // 1. Read all local backup files in backups folder
    const backupsRootDir = 'C:\\Users\\Admin\\Desktop\\Major Projects\\Proctored Exam app\\backups';
    let backupFolders = [];
    try {
      backupFolders = fs.readdirSync(backupsRootDir).filter(f => {
        const full = path.join(backupsRootDir, f);
        return fs.statSync(full).isDirectory();
      });
    } catch (e) {}

    const allBackupExams = new Map();
    const allBackupPapers = new Map();
    const allBackupQuestions = new Map();
    const allBackupAttempts = new Map();

    for (const folder of backupFolders) {
      const dir = path.join(backupsRootDir, folder);
      try {
        if (fs.existsSync(path.join(dir, 'exams.json'))) {
          const list = JSON.parse(fs.readFileSync(path.join(dir, 'exams.json'), 'utf8'));
          list.forEach(item => {
            const id = item.id || item._id;
            if (id) allBackupExams.set(String(id), item);
          });
        }
        if (fs.existsSync(path.join(dir, 'papers.json'))) {
          const list = JSON.parse(fs.readFileSync(path.join(dir, 'papers.json'), 'utf8'));
          list.forEach(item => {
            const id = item.id || item._id;
            if (id) allBackupPapers.set(String(id), item);
          });
        }
        if (fs.existsSync(path.join(dir, 'questions.json'))) {
          const list = JSON.parse(fs.readFileSync(path.join(dir, 'questions.json'), 'utf8'));
          list.forEach(item => {
            const id = item.id || item._id;
            if (id) allBackupQuestions.set(String(id), item);
          });
        }
        if (fs.existsSync(path.join(dir, 'exam_attempts.json'))) {
          const list = JSON.parse(fs.readFileSync(path.join(dir, 'exam_attempts.json'), 'utf8'));
          list.forEach(item => {
            const id = item.id || item._id || `${item.studentId}_${item.paperId}`;
            if (id) allBackupAttempts.set(String(id), item);
          });
        }
      } catch (err) {}
    }

    // 2. Fetch all from Live Firebase
    const allLiveExams = new Map();
    const allLivePapers = new Map();
    const allLiveAttempts = new Map();

    if (db) {
      try {
        const eSnap = await db.collection('exams').get();
        eSnap.forEach(d => allLiveExams.set(d.id, { id: d.id, ...d.data() }));

        const pSnap = await db.collection('papers').get();
        pSnap.forEach(d => allLivePapers.set(d.id, { id: d.id, ...d.data() }));

        const aSnap = await db.collection('exam_attempts').get();
        aSnap.forEach(d => allLiveAttempts.set(d.id, { id: d.id, ...d.data() }));
      } catch (e) {}
    }

    // 3. Fetch all from Supabase PostgreSQL
    const allSupaExams = new Map();
    const allSupaPapers = new Map();
    const allSupaAttempts = new Map();

    if (pool && typeof pool.query === 'function') {
      try {
        const [eRes, pRes, aRes] = await Promise.all([
          pool.query('SELECT exam_id as id, title, subject, department, semester, created_by, created_by_email, created_at, status, duration_minutes, passing_percentage, raw_data FROM archived_exams;').catch(e => ({ rows: [] })),
          pool.query('SELECT paper_id as id, exam_id as "examId", title, subject, department, semester, duration_minutes, passing_percentage, created_at, raw_data FROM archived_papers;').catch(e => ({ rows: [] })),
          pool.query('SELECT attempt_id as id, student_id as "studentId", student_prn as "studentPrn", student_name as "studentName", student_email as "studentEmail", exam_id as "examId", paper_id as "paperId", department, semester, score, total_marks as "totalMarks", percentage, status, warnings, started_at as "startedAt", submitted_at as "submittedAt", raw_data FROM archived_attempts;').catch(e => ({ rows: [] }))
        ]);

        eRes.rows.forEach(r => allSupaExams.set(String(r.id), r));
        pRes.rows.forEach(r => allSupaPapers.set(String(r.id), r));
        aRes.rows.forEach(r => allSupaAttempts.set(String(r.id), r));
      } catch (e) {}
    }

    // 4. Merge All Attempts
    const masterAttemptsList = [];
    const seenAttemptIds = new Set();

    allSupaAttempts.forEach((att, id) => {
      seenAttemptIds.add(String(id));
      masterAttemptsList.push({ ...att, source: 'supabase' });
    });

    allLiveAttempts.forEach((att, id) => {
      if (!seenAttemptIds.has(String(id))) {
        seenAttemptIds.add(String(id));
        masterAttemptsList.push({ ...att, source: 'firestore' });
      }
    });

    allBackupAttempts.forEach((att, id) => {
      if (!seenAttemptIds.has(String(id))) {
        seenAttemptIds.add(String(id));
        masterAttemptsList.push({ ...att, source: 'backup' });
      }
    });

    // 5. Merge All Exams
    const masterExamsMap = new Map();

    allBackupExams.forEach((ex, id) => {
      masterExamsMap.set(String(id), {
        id: String(id),
        name: ex.name || ex.title || 'Untitled Exam',
        subject: ex.subject || 'N/A',
        department: ex.department || 'N/A',
        semester: ex.semester || 'N/A',
        durationMinutes: ex.durationMinutes || 45,
        passingPercentage: ex.passingPercentage || 40,
        createdBy: ex.createdBy || 'Unknown',
        createdByEmail: ex.createdByEmail || 'N/A',
        createdAt: ex.createdAt || 'N/A',
        scheduleStart: ex.scheduleStart || '',
        scheduleEnd: ex.scheduleEnd || '',
        status: ex.status || 'published',
        sources: ['backup']
      });
    });

    allSupaExams.forEach((ex, id) => {
      if (masterExamsMap.has(String(id))) {
        masterExamsMap.get(String(id)).sources.push('supabase');
      } else {
        masterExamsMap.set(String(id), {
          id: String(id),
          name: ex.title || ex.raw_data?.name || 'Untitled Exam',
          subject: ex.subject || ex.raw_data?.subject || 'N/A',
          department: ex.department || ex.raw_data?.department || 'N/A',
          semester: ex.semester || ex.raw_data?.semester || 'N/A',
          durationMinutes: ex.duration_minutes || ex.raw_data?.durationMinutes || 45,
          passingPercentage: ex.passing_percentage || ex.raw_data?.passingPercentage || 40,
          createdBy: ex.created_by || ex.raw_data?.createdBy || 'Unknown',
          createdByEmail: ex.created_by_email || ex.raw_data?.createdByEmail || 'N/A',
          createdAt: ex.created_at || ex.raw_data?.createdAt || 'N/A',
          scheduleStart: ex.raw_data?.scheduleStart || '',
          scheduleEnd: ex.raw_data?.scheduleEnd || '',
          status: ex.status || ex.raw_data?.status || 'published',
          sources: ['supabase']
        });
      }
    });

    allLiveExams.forEach((ex, id) => {
      if (masterExamsMap.has(String(id))) {
        masterExamsMap.get(String(id)).sources.push('firestore');
      } else {
        masterExamsMap.set(String(id), {
          id: String(id),
          name: ex.name || ex.title || 'Untitled Exam',
          subject: ex.subject || 'N/A',
          department: ex.department || 'N/A',
          semester: ex.semester || 'N/A',
          durationMinutes: ex.durationMinutes || 45,
          passingPercentage: ex.passingPercentage || 40,
          createdBy: ex.createdBy || 'Unknown',
          createdByEmail: ex.createdByEmail || 'N/A',
          createdAt: ex.createdAt || 'N/A',
          scheduleStart: ex.scheduleStart || '',
          scheduleEnd: ex.scheduleEnd || '',
          status: ex.status || 'published',
          sources: ['firestore']
        });
      }
    });

    // 6. Merge All Papers
    const masterPapersMap = new Map();

    const addPaper = (p, source) => {
      const id = String(p.id || p._id || p.paperId || p.paper_id);
      if (!id) return;
      if (masterPapersMap.has(id)) {
        masterPapersMap.get(id).sources.push(source);
      } else {
        masterPapersMap.set(id, {
          id,
          title: p.title || 'Paper Set',
          examId: p.examId || p.exam_id || p.raw_data?.examId || null,
          subject: p.subject || p.raw_data?.subject || '',
          department: p.department || p.raw_data?.department || '',
          semester: p.semester || p.raw_data?.semester || '',
          durationMinutes: p.durationMinutes || p.duration_minutes || 45,
          passingPercentage: p.passingPercentage || p.passing_percentage || 40,
          createdBy: p.createdBy || p.created_by || p.raw_data?.createdBy || '',
          createdByEmail: p.createdByEmail || p.created_by_email || p.raw_data?.createdByEmail || '',
          createdAt: p.createdAt || p.created_at || '',
          sources: [source]
        });
      }
    };

    allBackupPapers.forEach(p => addPaper(p, 'backup'));
    allSupaPapers.forEach(p => addPaper(p, 'supabase'));
    allLivePapers.forEach(p => addPaper(p, 'firestore'));

    // Link papers to exams
    const examPapersMap = new Map();
    masterExamsMap.forEach((_, eid) => examPapersMap.set(eid, []));

    masterPapersMap.forEach((p) => {
      if (p.examId && masterExamsMap.has(String(p.examId))) {
        examPapersMap.get(String(p.examId)).push(p);
      } else {
        let matchedEid = null;
        for (const [eid, ex] of masterExamsMap.entries()) {
          const matchSubj = ex.subject && p.subject && ex.subject.trim().toLowerCase() === p.subject.trim().toLowerCase();
          const matchDept = !p.department || ex.department === p.department;
          const matchSem = !p.semester || ex.semester === p.semester;
          if (matchSubj && matchDept && matchSem) {
            matchedEid = eid;
            break;
          }
        }
        if (matchedEid) {
          p.examId = matchedEid;
          examPapersMap.get(matchedEid).push(p);
        }
      }
    });

    // Link attempts to exams & papers
    const attemptsByExam = new Map();
    const attemptsByPaper = new Map();

    masterExamsMap.forEach((_, eid) => attemptsByExam.set(eid, []));
    masterPapersMap.forEach((_, pid) => attemptsByPaper.set(pid, []));

    masterAttemptsList.forEach(att => {
      const pid = String(att.paperId || att.paper_id || att.raw_data?.paperId || '');
      const eid = String(att.examId || att.exam_id || att.raw_data?.examId || '');

      if (pid && attemptsByPaper.has(pid)) {
        attemptsByPaper.get(pid).push(att);
      }

      let targetExamId = eid;
      if (!targetExamId && pid && masterPapersMap.has(pid)) {
        targetExamId = masterPapersMap.get(pid).examId;
      }

      if (targetExamId && attemptsByExam.has(String(targetExamId))) {
        attemptsByExam.get(String(targetExamId)).push(att);
      }
    });

    const conductedExamsReport = [];
    const unconductedExamsReport = [];

    masterExamsMap.forEach((ex, eid) => {
      const atts = attemptsByExam.get(eid) || [];
      const papers = examPapersMap.get(eid) || [];

      const uniqueStudents = new Map();
      atts.forEach(a => {
        const prn = String(a.prnNumber || a.studentPrn || a.prn || a.studentEmail || a.studentId || a.id).trim().toLowerCase();
        if (!uniqueStudents.has(prn)) {
          uniqueStudents.set(prn, a);
        } else {
          const existing = uniqueStudents.get(prn);
          if (existing.status !== 'submitted' && a.status === 'submitted') {
            uniqueStudents.set(prn, a);
          }
        }
      });

      const studentCount = uniqueStudents.size;
      const totalSubmissions = atts.filter(a => a.status === 'submitted' || a.status === 'submitted_reattempt').length;
      const inProgressCount = atts.filter(a => a.status === 'started').length;
      const malpracticeCount = atts.filter(a => a.status === 'malpractice_failed' || a.status === 'blocked_pending_review' || a.status === 'exited_on_violation').length;

      const submittedScores = Array.from(uniqueStudents.values())
        .filter(a => a.status === 'submitted' || a.status === 'submitted_reattempt')
        .map(a => Number(a.percentage ?? a.score ?? 0));
      
      const avgScore = submittedScores.length > 0 ? Math.round(submittedScores.reduce((acc, v) => acc + v, 0) / submittedScores.length) : 0;
      const maxScore = submittedScores.length > 0 ? Math.max(...submittedScores) : 0;
      const minScore = submittedScores.length > 0 ? Math.min(...submittedScores) : 0;

      const examData = {
        examId: eid,
        examName: ex.name,
        subject: ex.subject,
        department: ex.department,
        semester: ex.semester,
        durationMinutes: ex.durationMinutes,
        passingPercentage: ex.passingPercentage,
        createdBy: ex.createdBy,
        createdByEmail: ex.createdByEmail,
        createdAt: ex.createdAt,
        scheduleStart: ex.scheduleStart,
        scheduleEnd: ex.scheduleEnd,
        paperSetsCount: papers.length,
        paperSets: papers.map(p => ({
          paperId: p.id,
          title: p.title,
          studentAttempts: (attemptsByPaper.get(p.id) || []).length
        })),
        uniqueParticipants: studentCount,
        totalSubmissions,
        inProgressCount,
        malpracticeCount,
        avgScore,
        maxScore,
        minScore,
        sources: Array.from(new Set(ex.sources))
      };

      if (studentCount > 0) {
        conductedExamsReport.push(examData);
      } else {
        unconductedExamsReport.push(examData);
      }
    });

    conductedExamsReport.sort((a, b) => b.uniqueParticipants - a.uniqueParticipants);
    unconductedExamsReport.sort((a, b) => (a.department || '').localeCompare(b.department || ''));

    const departmentStats = {};
    conductedExamsReport.forEach(ex => {
      const d = ex.department || 'Unassigned';
      if (!departmentStats[d]) {
        departmentStats[d] = { conductedExams: 0, totalParticipants: 0, totalSubmissions: 0, papersUploaded: 0 };
      }
      departmentStats[d].conductedExams++;
      departmentStats[d].totalParticipants += ex.uniqueParticipants;
      departmentStats[d].totalSubmissions += ex.totalSubmissions;
      departmentStats[d].papersUploaded += ex.paperSetsCount;
    });

    const auditSummary = {
      generatedAt: new Date().toISOString(),
      overallMetrics: {
        totalExamsFound: masterExamsMap.size,
        conductedExamsCount: conductedExamsReport.length,
        unconductedExamsCount: unconductedExamsReport.length,
        totalPaperSetsEverUploaded: masterPapersMap.size,
        totalStudentExamAttemptsEverRecorded: masterAttemptsList.length,
        totalUniqueParticipantsSumAcrossAllExams: conductedExamsReport.reduce((acc, e) => acc + e.uniqueParticipants, 0),
        totalSubmissionsPreserved: conductedExamsReport.reduce((acc, e) => acc + e.totalSubmissions, 0),
        isHistoricalDataPreserved: masterAttemptsList.length >= 7200,
        archiveStorageSources: {
          supabaseAttempts: allSupaAttempts.size,
          firestoreAttempts: allLiveAttempts.size,
          backupAttempts: allBackupAttempts.size
        }
      },
      departmentStats,
      conductedExams: conductedExamsReport,
      unconductedExams: unconductedExamsReport
    };

    fs.writeFileSync('C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/full_project_audit_report.json', JSON.stringify(auditSummary, null, 2));
    console.log('✅ [AUDIT ENGINE] full_project_audit_report.json written successfully!');
  } catch (err) {
    console.error('Audit Engine Error:', err);
  } finally {
    isRunning = false;
  }
}

module.exports = { runFullAudit };
