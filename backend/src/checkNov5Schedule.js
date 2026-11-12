const pool = require('./supabase');
const { db } = require('./firebase');

async function checkNov5() {
  console.log('========================================================================');
  console.log('📅 [SCHEDULE CHECK] Inspecting Exams Scheduled for 05 Nov 2026');
  console.log('========================================================================');

  const nov5DateStr = '2026-11-05';

  try {
    // 1. Check in Firestore
    console.log('\n🔥 1. Scanning Firestore "exams" collection...');
    const fsSnap = await db.collection('exams').get();
    const fsMatches = [];

    fsSnap.forEach(doc => {
      const data = doc.data();
      const start = String(data.scheduleStart || '');
      const end = String(data.scheduleEnd || '');

      // Check if scheduled on Nov 5 or spans across Nov 5
      const startsOnNov5 = start.includes(nov5DateStr);
      const endsOnNov5 = end.includes(nov5DateStr);
      const spansNov5 = (start && end && start < '2026-11-05T23:59:59' && end >= '2026-11-05T00:00:00');

      if (startsOnNov5 || endsOnNov5 || spansNov5) {
        fsMatches.push({
          id: doc.id,
          source: 'Firestore (Live)',
          name: data.name || data.title || 'Untitled',
          subject: data.subject || '',
          department: data.department || 'N/A',
          semester: data.semester || 'N/A',
          createdBy: data.createdBy || data.createdByName || 'Faculty',
          scheduleStart: data.scheduleStart || 'N/A',
          scheduleEnd: data.scheduleEnd || 'N/A',
          durationMinutes: data.durationMinutes || 45,
          status: data.status || 'published',
          isVisible: data.isVisible !== false,
          isStarted: Boolean(data.isStarted)
        });
      }
    });

    console.log(`Found ${fsMatches.length} matching exams in Firestore.`);

    // 2. Check in Supabase PostgreSQL
    console.log('\n🐘 2. Scanning Supabase "archived_exams" table...');
    const sbRes = await pool.query(`
      SELECT 
        exam_id as id, title as name, subject, department, semester, created_by,
        schedule_start, schedule_end, duration_minutes, status, is_visible, is_started, raw_data
      FROM archived_exams
      WHERE 
        schedule_start::text LIKE '%2026-11-05%'
        OR schedule_end::text LIKE '%2026-11-05%'
        OR (schedule_start::text <= '2026-11-05T23:59:59' AND schedule_end::text >= '2026-11-05T00:00:00')
      ORDER BY schedule_start ASC;
    `);

    const sbMatches = sbRes.rows.map(r => ({
      id: r.id,
      source: 'Supabase (Archive)',
      name: r.name || 'Untitled',
      subject: r.subject || '',
      department: r.department || 'N/A',
      semester: r.semester || 'N/A',
      createdBy: r.created_by || r.raw_data?.createdBy || 'Faculty',
      scheduleStart: r.schedule_start || 'N/A',
      scheduleEnd: r.schedule_end || 'N/A',
      durationMinutes: r.duration_minutes || 45,
      status: r.status || 'published',
      isVisible: r.is_visible !== false,
      isStarted: Boolean(r.is_started)
    }));

    console.log(`Found ${sbMatches.length} matching exams in Supabase.`);

    // 3. Merge by exam ID (deduplicating across Firestore and Supabase)
    const allExamsMap = new Map();
    fsMatches.forEach(ex => allExamsMap.set(ex.id, ex));
    sbMatches.forEach(ex => {
      if (!allExamsMap.has(ex.id)) {
        allExamsMap.set(ex.id, ex);
      } else {
        // augment with any extra info
        const existing = allExamsMap.get(ex.id);
        if (!existing.createdBy || existing.createdBy === 'Faculty') {
          existing.createdBy = ex.createdBy;
        }
      }
    });

    const mergedExams = Array.from(allExamsMap.values());

    // Also fetch paper set counts for each exam from Firestore & Supabase
    for (const ex of mergedExams) {
      try {
        const pSnap = await db.collection('papers').where('examId', '==', ex.id).get();
        ex.paperSetCount = pSnap.size;
      } catch (_) {
        ex.paperSetCount = 0;
      }

      if (ex.paperSetCount === 0) {
        try {
          const spRes = await pool.query('SELECT COUNT(*) as c FROM archived_papers WHERE exam_id = $1', [ex.id]);
          ex.paperSetCount = parseInt(spRes.rows[0]?.c) || 0;
        } catch (_) {}
      }
    }

    console.log('\n========================================================================');
    console.log(`🎯 TOTAL UNIQUE EXAMS SCHEDULED FOR 05 NOV 2026: ${mergedExams.length}`);
    console.log('========================================================================');

    mergedExams.forEach((ex, idx) => {
      console.log(`\n#${idx + 1}: "${ex.name}" (${ex.subject})`);
      console.log(`   🏛️ Department: ${ex.department} | ${ex.semester}`);
      console.log(`   👤 By: ${ex.createdBy}`);
      console.log(`   ⏱️ Duration: ${ex.durationMinutes} Mins | Paper Sets: ${ex.paperSetCount}`);
      console.log(`   📅 Window: ${ex.scheduleStart} → ${ex.scheduleEnd}`);
      console.log(`   🔒 Visible: ${ex.isVisible} | Status: ${ex.status} | Started: ${ex.isStarted}`);
      console.log(`   🆔 Exam ID: ${ex.id} (${ex.source})`);
    });

    console.log('\n========================================================================\n');

  } catch (err) {
    console.error('❌ Error checking Nov 5 schedule:', err);
  }
}

module.exports = { checkNov5 };

if (require.main === module) {
  checkNov5().then(() => process.exit(0));
}
