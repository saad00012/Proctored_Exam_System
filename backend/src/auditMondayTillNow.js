const pool = require('./supabase');
const { db } = require('./firebase');

async function auditMondayTillNow() {
  console.log('========================================================================');
  console.log('🔍 [AUDIT] Targeted Audit: All Conducted/Active Exams from Monday (Nov 2) Till Now');
  console.log('========================================================================');

  const mondayIso = '2026-11-01T18:30:00.000Z'; // 00:00 IST on Monday Nov 2, 2026

  try {
    // 1. Fetch live Firestore attempts into memory
    console.log('📥 1. Scanning live Firestore attempts...');
    const fsAttSnap = await db.collection('exam_attempts').get();
    const liveAttemptsSinceMonday = [];
    const fsAttemptByPaper = new Map();
    const fsAttemptByExam = new Map();

    fsAttSnap.forEach(doc => {
      const d = { id: doc.id, ...doc.data() };
      const t = d.startedAt || d.submittedAt;
      if (t && new Date(t) >= new Date(mondayIso)) {
        liveAttemptsSinceMonday.push(d);
        if (d.paperId) {
          if (!fsAttemptByPaper.has(d.paperId)) fsAttemptByPaper.set(d.paperId, []);
          fsAttemptByPaper.get(d.paperId).push(d);
        }
        if (d.examId) {
          if (!fsAttemptByExam.has(d.examId)) fsAttemptByExam.set(d.examId, []);
          fsAttemptByExam.get(d.examId).push(d);
        }
      }
    });
    console.log(`   Found ${liveAttemptsSinceMonday.length} student attempts in Firestore since Monday.`);

    // 2. Fetch all Firestore papers into memory
    console.log('📥 2. Scanning live Firestore papers & exams...');
    const fsPapersSnap = await db.collection('papers').get();
    const fsPapersMap = new Map();
    const fsPapersByExam = new Map();
    fsPapersSnap.forEach(d => {
      const p = { id: d.id, ...d.data() };
      fsPapersMap.set(d.id, p);
      if (p.examId) {
        if (!fsPapersByExam.has(p.examId)) fsPapersByExam.set(p.examId, []);
        fsPapersByExam.get(p.examId).push(p);
      }
    });

    const fsExamsSnap = await db.collection('exams').get();
    const fsExamsMap = new Map();
    fsExamsSnap.forEach(d => fsExamsMap.set(d.id, { id: d.id, ...d.data() }));

    // 3. Find distinct Exam IDs with actual attempts in Supabase since Monday
    console.log('📥 3. Scanning Supabase attempts since Monday...');
    const supaExamsRes = await pool.query(`
      SELECT DISTINCT exam_id, paper_id, COUNT(*) as attempts_count
      FROM archived_attempts
      WHERE (started_at >= $1::timestamptz OR submitted_at >= $1::timestamptz)
      GROUP BY exam_id, paper_id;
    `, [mondayIso]);

    const activeExamIds = new Set();

    // From Supabase
    supaExamsRes.rows.forEach(r => {
      if (r.exam_id) activeExamIds.add(r.exam_id);
      if (r.paper_id && fsPapersMap.has(r.paper_id)) {
        const p = fsPapersMap.get(r.paper_id);
        if (p.examId) activeExamIds.add(p.examId);
      }
    });

    // From Firestore Live Attempts
    liveAttemptsSinceMonday.forEach(a => {
      if (a.examId) activeExamIds.add(a.examId);
      if (a.paperId && fsPapersMap.has(a.paperId)) {
        const p = fsPapersMap.get(a.paperId);
        if (p.examId) activeExamIds.add(p.examId);
      }
    });

    // Also include any exam in Firestore currently active (isStarted: true)
    fsExamsMap.forEach((e, id) => {
      if (e.isStarted) activeExamIds.add(id);
    });

    console.log(`🎯 Found ${activeExamIds.size} ACTUALLY CONDUCTED or ACTIVE Exams since Monday!`);

    // 4. Audit & Reconcile Each Exam
    const results = [];

    for (const examId of activeExamIds) {
      let exData = fsExamsMap.get(examId);

      if (!exData) {
        const sEx = await pool.query('SELECT * FROM archived_exams WHERE exam_id = $1', [examId]);
        if (sEx.rows.length > 0) {
          const r = sEx.rows[0];
          exData = {
            id: r.exam_id,
            name: r.title,
            subject: r.subject,
            department: r.department,
            semester: r.semester,
            status: r.status,
            isStarted: r.is_started,
            createdBy: r.created_by,
            createdAt: r.created_at,
            scheduleStart: r.schedule_start
          };
        }
      }

      if (!exData) {
        console.warn(`   ⚠️ Exam ID ${examId} not found in Firestore or Supabase!`);
        continue;
      }

      const examName = exData.name || 'Exam';
      const examSubj = exData.subject || '';
      const fullTitle = `${examName} (${examSubj})`.trim();
      const dept = exData.department || 'General';
      const sem = exData.semester || 'Semester';
      const faculty = exData.createdBy || 'Faculty';

      // Find papers
      const papers = fsPapersByExam.get(examId) || [];
      const paperIds = papers.map(p => p.id);

      // Upsert Exam into archived_exams
      await pool.query(`
        INSERT INTO archived_exams (
          exam_id, title, subject, department, semester, status, duration_minutes, passing_percentage,
          is_visible, is_started, schedule_start, schedule_end, exam_otp, created_by, created_by_email, created_at, raw_data
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
        ON CONFLICT (exam_id) DO UPDATE SET
          title = EXCLUDED.title,
          subject = EXCLUDED.subject,
          department = EXCLUDED.department,
          semester = EXCLUDED.semester,
          status = EXCLUDED.status,
          is_started = EXCLUDED.is_started,
          is_visible = EXCLUDED.is_visible,
          created_by = EXCLUDED.created_by,
          raw_data = EXCLUDED.raw_data;
      `, [
        examId,
        exData.name || examName,
        exData.subject || examSubj,
        dept,
        sem,
        exData.status || 'published',
        parseInt(exData.durationMinutes) || 45,
        parseFloat(exData.passingPercentage) || 40,
        exData.isVisible !== false,
        Boolean(exData.isStarted),
        exData.scheduleStart || null,
        exData.scheduleEnd || null,
        exData.examOtp || null,
        faculty,
        exData.createdByEmail || null,
        exData.createdAt ? new Date(exData.createdAt) : new Date(),
        JSON.stringify(exData)
      ]);

      // Upsert Papers into archived_papers
      for (const p of papers) {
        await pool.query(`
          INSERT INTO archived_papers (
            paper_id, exam_id, title, subject, department, semester, status, duration_minutes, passing_percentage, raw_data
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT (paper_id) DO UPDATE SET
            exam_id = EXCLUDED.exam_id,
            title = EXCLUDED.title,
            subject = EXCLUDED.subject,
            department = EXCLUDED.department,
            semester = EXCLUDED.semester,
            status = EXCLUDED.status,
            raw_data = EXCLUDED.raw_data;
        `, [
          p.id,
          examId,
          p.title || 'Paper Set',
          p.subject || examSubj,
          p.department || dept,
          p.semester || sem,
          p.status || 'published',
          parseInt(p.durationMinutes || exData.durationMinutes) || 45,
          parseFloat(p.passingPercentage || exData.passingPercentage) || 40,
          JSON.stringify(p)
        ]);
      }

      // Collect attempts
      const fsAttempts = [];
      if (fsAttemptByExam.has(examId)) {
        fsAttempts.push(...fsAttemptByExam.get(examId));
      }
      for (const pid of paperIds) {
        if (fsAttemptByPaper.has(pid)) {
          fsAttemptByPaper.get(pid).forEach(a => {
            if (!fsAttempts.some(x => x.id === a.id)) fsAttempts.push(a);
          });
        }
      }

      // Migrate unmigrated live Firestore attempts
      let migrated = 0;
      for (const a of fsAttempts) {
        const sDate = a.startedAt ? new Date(a.startedAt) : (a.submittedAt ? new Date(a.submittedAt) : new Date());
        const subDate = a.submittedAt ? new Date(a.submittedAt) : null;
        const matchingPaper = papers.find(p => p.id === a.paperId);
        const pTitle = matchingPaper?.title || a.paperTitle || 'Set A';

        await pool.query(`
          INSERT INTO archived_attempts (
            attempt_id, student_prn, student_name, student_email, exam_id, exam_title, paper_id, paper_title,
            department, semester, score, total_marks, percentage, status, warnings, started_at, submitted_at, raw_data
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
          ON CONFLICT (attempt_id) DO UPDATE SET
            exam_id = EXCLUDED.exam_id,
            exam_title = EXCLUDED.exam_title,
            paper_id = EXCLUDED.paper_id,
            paper_title = EXCLUDED.paper_title,
            department = EXCLUDED.department,
            semester = EXCLUDED.semester,
            score = EXCLUDED.score,
            total_marks = EXCLUDED.total_marks,
            percentage = EXCLUDED.percentage,
            status = EXCLUDED.status,
            warnings = EXCLUDED.warnings,
            submitted_at = EXCLUDED.submitted_at,
            raw_data = EXCLUDED.raw_data;
        `, [
          a.id,
          a.studentPRN || a.studentPrn || a.prn || a.studentEmail?.split('@')[0] || 'N/A',
          a.studentName || 'Student',
          a.studentEmail || 'unknown@dnyanshree.edu.in',
          examId,
          fullTitle,
          a.paperId || (paperIds[0] || null),
          pTitle,
          dept,
          sem,
          a.score !== undefined ? a.score : null,
          a.totalMarks !== undefined ? a.totalMarks : null,
          a.percentage !== undefined ? a.percentage : (a.score && a.totalMarks ? (a.score / a.totalMarks) * 100 : null),
          a.status || 'submitted',
          a.warnings || 0,
          sDate,
          subDate,
          JSON.stringify(a)
        ]);
        migrated++;
      }

      // Link any attempts in Supabase
      let linked = 0;
      if (paperIds.length > 0) {
        const linkRes = await pool.query(`
          UPDATE archived_attempts
          SET
            exam_id = $1,
            exam_title = $2,
            department = COALESCE($3, department),
            semester = COALESCE($4, semester),
            paper_title = CASE
              ${papers.map(p => `WHEN paper_id = '${p.id}' THEN '${(p.title || 'Paper Set').replace(/'/g, "''")}'`).join('\n')}
              ELSE COALESCE(paper_title, 'Set')
            END
          WHERE (exam_id = $1 OR paper_id = ANY($5::text[]) OR raw_data->>'paperId' = ANY($5::text[]))
            AND (exam_id IS NULL OR exam_id = '' OR exam_title IS NULL OR exam_title = 'N/A' OR exam_title != $2);
        `, [examId, fullTitle, dept, sem, paperIds]);
        linked = linkRes.rowCount;
      }

      // Final stats from Supabase
      const stRes = await pool.query(`
        SELECT 
          COUNT(*) as total_attempts,
          COUNT(CASE WHEN status = 'submitted' OR status = 'submitted_reattempt' THEN 1 END) as submitted,
          ROUND(AVG(percentage)) as avg_score
        FROM archived_attempts
        WHERE exam_id = $1;
      `, [examId]);

      const totalParticipants = parseInt(stRes.rows[0]?.total_attempts) || 0;
      const submitted = parseInt(stRes.rows[0]?.submitted) || 0;
      const avgScore = stRes.rows[0]?.avg_score !== null ? `${stRes.rows[0].avg_score}%` : '—';

      const entry = {
        examId,
        title: fullTitle,
        department: dept,
        semester: sem,
        faculty,
        scheduleStart: exData.scheduleStart || 'N/A',
        isStarted: Boolean(exData.isStarted),
        totalParticipants,
        submitted,
        avgScore,
        migrated,
        linked,
        status: totalParticipants > 0 ? 'Conducted' : 'Active / In Progress'
      };
      results.push(entry);

      console.log(`✅ [Audit] Exam: "${fullTitle}" | Dept: ${dept} (${sem}) | By: ${faculty} | Participants: ${totalParticipants} | Submitted: ${submitted} | Avg: ${avgScore}`);
    }

    console.log('========================================================================');
    console.log(`🎉 AUDIT COMPLETE: Audited & Verified ${results.length} Conducted Exams from Monday till Now!`);
    console.log('========================================================================');

  } catch (err) {
    console.error('❌ [Targeted Audit Error]:', err);
  }
}

module.exports = { auditMondayTillNow };

if (require.main === module) {
  auditMondayTillNow().then(() => process.exit(0));
}
