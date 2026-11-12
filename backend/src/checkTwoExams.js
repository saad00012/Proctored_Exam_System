const pool = require('./supabase');
const { db } = require('./firebase');

async function checkExams() {
  try {
    const titles = ['DATA STRUCTURE UNIT TEST_UNIT 4', 'Module 4', 'Infrastructure Engineering'];
    
    // Check in Supabase archived_exams
    const sb = await pool.query(`
      SELECT exam_id, title, subject, department, semester, schedule_start, schedule_end, is_started, status 
      FROM archived_exams 
      WHERE title ILIKE '%DATA STRUCTURE%' OR title ILIKE '%Infrastructure%'
    `);
    console.log('=== Supabase archived_exams ===');
    for (const r of sb.rows) {
      const att = await pool.query('SELECT COUNT(*) as c FROM archived_attempts WHERE exam_id = $1', [r.exam_id]);
      console.log(`Exam [${r.exam_id}]: "${r.title}" | Dept: ${r.department} | Attempts in SB: ${att.rows[0].c}`);
    }

    // Check in Firestore
    console.log('\n=== Firestore Exams ===');
    const snap = await db.collection('exams').get();
    for (const d of snap.docs) {
      const data = d.data();
      const t = data.name || '';
      if (t.toLowerCase().includes('data structure') || t.toLowerCase().includes('infrastructure')) {
        console.log(`FS Exam [${d.id}]: "${t}" | isStarted: ${data.isStarted} | Schedule: ${data.scheduleStart} -> ${data.scheduleEnd}`);
        
        // Find papers
        const pSnap = await db.collection('papers').where('examId', '==', d.id).get();
        console.log(`  Papers in FS: ${pSnap.size}`);
        
        // Find attempts in FS
        const aSnap = await db.collection('exam_attempts').where('examId', '==', d.id).get();
        console.log(`  FS Attempts (examId): ${aSnap.size}`);
        
        let paCount = 0;
        for (const p of pSnap.docs) {
          const pa = await db.collection('exam_attempts').where('paperId', '==', p.id).get();
          paCount += pa.size;
        }
        console.log(`  FS Attempts (paperIds): ${paCount}`);
      }
    }

  } catch (err) {
    console.error(err);
  }
}

checkExams();
