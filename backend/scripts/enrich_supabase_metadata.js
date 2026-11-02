const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const config = {
  user: process.env.SUPABASE_DB_USER || 'postgres.dhaihdoipjjtroudqfgu',
  password: process.env.SUPABASE_DB_PASSWORD || 'Diet@6797#sysadmin',
  host: process.env.SUPABASE_DB_HOST || 'aws-0-eu-west-1.pooler.supabase.com',
  port: parseInt(process.env.SUPABASE_DB_PORT) || 6543,
  database: process.env.SUPABASE_DB_NAME || 'postgres',
  ssl: { rejectUnauthorized: false }
};

const BACKUP_DIR = path.join(__dirname, '../../backups/backup_2026-10-29T05-07-34');

function loadJson(filename) {
  const filePath = path.join(BACKUP_DIR, filename);
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

async function enrichMetadata() {
  console.log("====================================================");
  console.log("🚀 ENRICHING ARCHIVED ATTEMPTS WITH DEPT & SEMESTER");
  console.log("====================================================\n");

  const client = new Client(config);
  await client.connect();

  try {
    const users = loadJson('users.json');
    const exams = loadJson('exams.json');

    console.log(`Loaded ${users.length} users and ${exams.length} exams.`);

    // Map by PRN, email, and uid
    const userMap = new Map();
    for (const u of users) {
      const dept = u.department || (Array.isArray(u.departments) ? u.departments[0] : null);
      const sem = u.semester || null;
      const info = { dept, sem };

      if (u.prnNumber) userMap.set(u.prnNumber.toLowerCase().trim(), info);
      if (u.prn) userMap.set(u.prn.toLowerCase().trim(), info);
      if (u.email) userMap.set(u.email.toLowerCase().trim(), info);
      if (u._id) userMap.set(u._id, info);
      if (u.uid) userMap.set(u.uid, info);
    }

    const examMap = new Map();
    for (const ex of exams) {
      examMap.set(ex._id, { dept: ex.department || null, sem: ex.semester || null });
    }

    // Fetch all attempt IDs and their student info from Supabase
    console.log("Fetching attempts from Supabase...");
    const res = await client.query(`
      SELECT attempt_id, student_id, student_prn, student_email, exam_id, department, semester 
      FROM archived_attempts;
    `);

    console.log(`Found ${res.rows.length} attempts in Supabase.`);

    let updatedCount = 0;
    const updates = [];

    for (const att of res.rows) {
      let dept = null;
      let sem = null;

      // Try userMap
      const byPrn = att.student_prn ? userMap.get(att.student_prn.toLowerCase().trim()) : null;
      const byEmail = att.student_email ? userMap.get(att.student_email.toLowerCase().trim()) : null;
      const byId = att.student_id ? userMap.get(att.student_id) : null;
      const userMatch = byPrn || byEmail || byId;

      if (userMatch && userMatch.dept) dept = userMatch.dept;
      if (userMatch && userMatch.sem) sem = userMatch.sem;

      // Fallback to examMap
      if (!dept || !sem) {
        const exMatch = examMap.get(att.exam_id);
        if (exMatch) {
          if (!dept && exMatch.dept) dept = exMatch.dept;
          if (!sem && exMatch.sem) sem = exMatch.sem;
        }
      }

      if (dept || sem) {
        updates.push({
          attempt_id: att.attempt_id,
          dept: dept || att.department || 'N/A',
          sem: sem || att.semester || 'N/A'
        });
      }
    }

    console.log(`Applying updates for ${updates.length} attempts in batches...`);

    // Batch update using temporary table or VALUES
    const BATCH_SIZE = 200;
    for (let i = 0; i < updates.length; i += BATCH_SIZE) {
      const chunk = updates.slice(i, i + BATCH_SIZE);
      const values = [];
      const placeholders = [];
      let pIdx = 1;

      for (const item of chunk) {
        placeholders.push(`($${pIdx}::text, $${pIdx + 1}::text, $${pIdx + 2}::text)`);
        values.push(item.attempt_id, item.dept, item.sem);
        pIdx += 3;
      }

      const sql = `
        UPDATE archived_attempts AS a
        SET 
          department = v.dept,
          semester = v.sem
        FROM (VALUES ${placeholders.join(', ')}) AS v(attempt_id, dept, sem)
        WHERE a.attempt_id = v.attempt_id;
      `;

      await client.query(sql, values);
      updatedCount += chunk.length;
      if (updatedCount % 1000 === 0 || updatedCount === updates.length) {
        console.log(`   ✓ Updated ${updatedCount} / ${updates.length} attempts`);
      }
    }

    console.log(`\n🎉 Successfully enriched ${updatedCount} attempts with real Department & Semester!`);
  } finally {
    await client.end();
  }
}

enrichMetadata().catch(err => {
  console.error("Enrichment failed:", err);
  process.exit(1);
});
