const { pool } = require('./config/supabase');
const { db } = require('./config/firebase');

async function inspect() {
  try {
    console.log('=== Checking DATA STRUCTURE & Module 4 & 03/04 Nov Exams ===');
    
    // Check in Firestore for any exam matching 'DATA STRUCTURE'
    const snap = await db.collection('exams').get();
    console.log(`Total exams in Firestore: ${snap.size}`);
    
    for (const doc of snap.docs) {
      const data = doc.data();
      const title = data.name || '';
      const subject = data.subject || '';
      const start = data.scheduleStart || '';
      
      if (title.toLowerCase().includes('data structure') || title.toLowerCase().includes('listening') || title.toLowerCase().includes('infrastructure')) {
        console.log(`\nFS Exam [${doc.id}]: "${title}" (${subject})`);
        console.log(`  Schedule: ${start} -> ${data.scheduleEnd}`);
        console.log(`  isStarted: ${data.isStarted}, status: ${data.status}`);
        
        // Check papers in FS
        const pSnap = await db.collection('papers').where('examId', '==', doc.id).get();
        console.log(`  FS Papers count: ${pSnap.size}`);
        pSnap.forEach(p => console.log(`    Paper [${p.id}]: "${p.data().title}"`));
        
        // Check attempts in FS
        const aSnap = await db.collection('exam_attempts').where('examId', '==', doc.id).get();
        console.log(`  FS Attempts with examId: ${aSnap.size}`);
        
        // Check attempts by paperId in FS
        let paperAttemptCount = 0;
        for (const p of pSnap.docs) {
          const paSnap = await db.collection('exam_attempts').where('paperId', '==', p.id).get();
          paperAttemptCount += paSnap.size;
        }
        console.log(`  FS Attempts with paperId: ${paperAttemptCount}`);
        
        // Check in Supabase
        const sbRes = await pool.query('SELECT COUNT(*) as count FROM archived_attempts WHERE exam_id = $1', [doc.id]);
        console.log(`  Supabase archived_attempts count: ${sbRes.rows[0].count}`);
      }
    }
    
    console.log('\n=== DONE INSPECTING ===');
  } catch (e) {
    console.error(e);
  }
}

inspect();

