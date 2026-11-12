const pool = require('./supabase');
const { db } = require('./firebase');
const fs = require('fs');
const path = require('path');

async function reconcileAll() {
  console.log('🚀 [Reconciliation Engine] Starting comprehensive exam & attempt link...');

  try {
    // -------------------------------------------------------------
    // PART 1: Specifically reconcile Prof. Smita Bhise's MDM - Proctored Test 2
    // -------------------------------------------------------------
    const mdmExamId = 'wFuWjqhfLnFnYPxZrcCq';
    const mdmPaperIds = ['1ElwSgKKQl0UiUkr6rks', 'BJ3hXtpbBXgck0ICdcJ6', 'ElYnj3a7S604xusQNrLT', 'Qe8DuGpnvwlvF6IwzxNi'];

    console.log('📌 [Reconciliation] 1. Reconciling MDM - Proctored Test 2 (wFuWjqhfLnFnYPxZrcCq)...');

    // Fetch live exam doc from Firestore and insert into archived_exams
    let mdmExamData = null;
    const exDoc = await db.collection('exams').doc(mdmExamId).get();
    if (exDoc.exists) {
      mdmExamData = exDoc.data();
      console.log('   Found Firestore Exam:', mdmExamData.name, '|', mdmExamData.subject);
      const cDate = mdmExamData.createdAt ? new Date(mdmExamData.createdAt) : new Date();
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
          created_by = EXCLUDED.created_by,
          raw_data = EXCLUDED.raw_data;
      `, [
        mdmExamId,
        mdmExamData.name || 'Proctored Test 2',
        mdmExamData.subject || 'MDM - Proctored Test 2',
        mdmExamData.department || 'Civil & Environmental Engineering',
        mdmExamData.semester || 'Semester 3',
        mdmExamData.status || 'published',
        parseInt(mdmExamData.durationMinutes) || 45,
        parseFloat(mdmExamData.passingPercentage) || 40,
        mdmExamData.isVisible !== false,
        Boolean(mdmExamData.isStarted),
        mdmExamData.scheduleStart || '2026-11-03T10:00:00.000Z',
        mdmExamData.scheduleEnd || '2026-11-03T18:00:00.000Z',
        mdmExamData.examOtp || null,
        mdmExamData.createdBy || 'Prof.Smita Prabhakar Bhise',
        mdmExamData.createdByEmail || null,
        cDate,
        JSON.stringify({ id: mdmExamId, ...mdmExamData })
      ]);
      console.log('   ✅ MDM exam inserted into archived_exams.');
    }

    // Mirror the 4 papers
    for (const pid of mdmPaperIds) {
      const pDoc = await db.collection('papers').doc(pid).get();
      if (pDoc.exists) {
        const pData = pDoc.data();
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
          pid,
          mdmExamId,
          pData.title || 'Paper Set',
          pData.subject || 'MDM - Proctored Test 2',
          pData.department || 'Civil & Environmental Engineering',
          pData.semester || 'Semester 3',
          pData.status || 'published',
          parseInt(pData.durationMinutes) || 45,
          parseFloat(pData.passingPercentage) || 40,
          JSON.stringify({ id: pid, ...pData })
        ]);
        console.log(`   ✅ Paper ${pid} (${pData.title}) inserted into archived_papers.`);
      }
    }

    // Link the attempts in Supabase
    const linkRes = await pool.query(`
      UPDATE archived_attempts
      SET 
        exam_id = $1,
        exam_title = 'Proctored Test 2 (MDM - Proctored Test 2)',
        department = 'Civil & Environmental Engineering',
        semester = 'Semester 3',
        paper_title = CASE 
          WHEN paper_id = 'ElYnj3a7S604xusQNrLT' THEN 'Set A'
          WHEN paper_id = 'Qe8DuGpnvwlvF6IwzxNi' THEN 'Set B'
          WHEN paper_id = 'BJ3hXtpbBXgck0ICdcJ6' THEN 'Set C'
          WHEN paper_id = '1ElwSgKKQl0UiUkr6rks' THEN 'Set D'
          ELSE COALESCE(paper_title, 'Set')
        END
      WHERE paper_id = ANY($2::text[]) OR raw_data->>'paperId' = ANY($2::text[]);
    `, [mdmExamId, mdmPaperIds]);
    console.log(`   ✅ Linked ${linkRes.rowCount} student attempts for MDM - Proctored Test 2!`);

    // -------------------------------------------------------------
    // PART 2: Auto-reconcile ANY OTHER unlinked attempts in Supabase
    // -------------------------------------------------------------
    console.log('📌 [Reconciliation] 2. Checking for any other unlinked attempts in Supabase...');
    const unlinked = await pool.query(`
      SELECT DISTINCT paper_id
      FROM archived_attempts
      WHERE (exam_id IS NULL OR exam_id = '' OR exam_title IS NULL OR exam_title = 'N/A')
        AND paper_id IS NOT NULL;
    `);

    console.log(`   Found ${unlinked.rows.length} paper IDs with unlinked attempts.`);

    for (const row of unlinked.rows) {
      const pid = row.paper_id;
      try {
        // Look up paper in Firestore or Supabase
        let examId = null;
        let paperTitle = null;
        let paperSubj = null;
        let paperDept = null;
        let paperSem = null;

        const pDoc = await db.collection('papers').doc(pid).get();
        if (pDoc.exists) {
          const pd = pDoc.data();
          examId = pd.examId;
          paperTitle = pd.title;
          paperSubj = pd.subject;
          paperDept = pd.department;
          paperSem = pd.semester;
        } else {
          const supP = await pool.query('SELECT * FROM archived_papers WHERE paper_id = $1', [pid]);
          if (supP.rows.length > 0) {
            const sp = supP.rows[0];
            examId = sp.exam_id;
            paperTitle = sp.title;
            paperSubj = sp.subject;
            paperDept = sp.department;
            paperSem = sp.semester;
          }
        }

        if (examId) {
          let examTitle = null;
          let examDept = paperDept;
          let examSem = paperSem;

          const exDocSnap = await db.collection('exams').doc(examId).get();
          if (exDocSnap.exists) {
            const ed = exDocSnap.data();
            examTitle = `${ed.name || ''} (${ed.subject || ''})`.trim();
            examDept = ed.department || examDept;
            examSem = ed.semester || examSem;

            // Make sure exam is in archived_exams
            await pool.query(`
              INSERT INTO archived_exams (
                exam_id, title, subject, department, semester, status, duration_minutes, passing_percentage,
                is_visible, is_started, schedule_start, schedule_end, exam_otp, created_by, created_by_email, created_at, raw_data
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
              ON CONFLICT (exam_id) DO NOTHING;
            `, [
              examId,
              ed.name || 'Exam',
              ed.subject || '',
              ed.department || '',
              ed.semester || '',
              ed.status || 'published',
              parseInt(ed.durationMinutes) || 45,
              parseFloat(ed.passingPercentage) || 40,
              ed.isVisible !== false,
              Boolean(ed.isStarted),
              ed.scheduleStart || null,
              ed.scheduleEnd || null,
              ed.examOtp || null,
              ed.createdBy || null,
              ed.createdByEmail || null,
              ed.createdAt ? new Date(ed.createdAt) : new Date(),
              JSON.stringify({ id: examId, ...ed })
            ]);
          }

          if (!examTitle && paperSubj) {
            examTitle = paperSubj;
          }

          if (examTitle) {
            const fixRes = await pool.query(`
              UPDATE archived_attempts
              SET 
                exam_id = $1,
                exam_title = $2,
                department = COALESCE($3, department),
                semester = COALESCE($4, semester),
                paper_title = COALESCE($5, paper_title)
              WHERE paper_id = $6 AND (exam_id IS NULL OR exam_id = '' OR exam_title IS NULL OR exam_title = 'N/A');
            `, [examId, examTitle, examDept, examSem, paperTitle, pid]);
            console.log(`   🔗 Successfully linked ${fixRes.rowCount} attempts for paper ${pid} to exam "${examTitle}"!`);
          }
        }
      } catch (errP) {
        console.warn(`   ⚠️ Warning linking paper ${pid}:`, errP.message);
      }
    }

    // -------------------------------------------------------------
    // PART 3: Verify Final Stats in Supabase
    // -------------------------------------------------------------
    const verifyMdm = await pool.query(`
      SELECT 
        exam_id,
        exam_title,
        COUNT(*) as total_attempts,
        COUNT(CASE WHEN status = 'submitted' THEN 1 END) as submitted,
        ROUND(AVG(percentage)) as avg_score
      FROM archived_attempts
      WHERE exam_id = $1
      GROUP BY exam_id, exam_title;
    `, [mdmExamId]);

    console.log('🎉 [Reconciliation] MDM Proctored Test 2 stats:', verifyMdm.rows[0] || 'Not found');

    const grandStats = await pool.query(`
      SELECT 
        COUNT(DISTINCT exam_id) as exams_with_attempts,
        COUNT(*) as total_attempts,
        COUNT(CASE WHEN exam_id IS NOT NULL AND exam_id != '' THEN 1 END) as linked_attempts,
        COUNT(CASE WHEN exam_id IS NULL OR exam_id = '' THEN 1 END) as unlinked_attempts
      FROM archived_attempts;
    `);
    console.log('📊 [Reconciliation] Global Supabase Attempt Stats:', grandStats.rows[0]);

  } catch (err) {
    console.error('❌ [Reconciliation] Error:', err);
  }
}

module.exports = { reconcileAll };

if (require.main === module) {
  reconcileAll().then(() => process.exit(0));
}
