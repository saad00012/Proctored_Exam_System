const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
require('dotenv').config({ path: 'C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/.env' });

const TARGET_EMAIL = 'sandeep.huddedar@dnyanshree.edu.in';

async function scanBackup() {
  console.log('=== Scanning Backup JSON Files ===');
  const backupDir = 'C:\\Users\\Admin\\Desktop\\Major Projects\\Proctored Exam app\\backups\\backup_2026-10-29T05-07-34';
  
  const exams = JSON.parse(fs.readFileSync(path.join(backupDir, 'exams.json'), 'utf8'));
  const papers = JSON.parse(fs.readFileSync(path.join(backupDir, 'papers.json'), 'utf8'));
  const questions = JSON.parse(fs.readFileSync(path.join(backupDir, 'questions.json'), 'utf8'));

  const matchingExams = exams.filter(e => 
    (e.createdByEmail && e.createdByEmail.toLowerCase().includes('huddedar')) ||
    (e.createdBy && e.createdBy.toLowerCase().includes('huddedar'))
  );

  console.log(`Matching Exams in Backup: ${matchingExams.length}`);
  matchingExams.forEach(e => {
    console.log(`- Exam: "${e.name}", Subject: "${e.subject}", Dept: "${e.department}", Sem: "${e.semester}", Date: ${e.scheduleStart || e.createdAt}, ID: ${e.id || e._id}`);
  });

  const matchingPapers = papers.filter(p =>
    (p.createdByEmail && p.createdByEmail.toLowerCase().includes('huddedar')) ||
    (p.createdBy && p.createdBy.toLowerCase().includes('huddedar')) ||
    matchingExams.some(e => (e.id === p.examId || e._id === p.examId))
  );

  console.log(`\nMatching Papers in Backup: ${matchingPapers.length}`);
  const paperSummaries = matchingPapers.map(p => {
    const qCount = questions.filter(q => q.paperId === p.id || q.paperId === p._id).length;
    return {
      id: p.id || p._id,
      title: p.title,
      subject: p.subject,
      department: p.department,
      semester: p.semester,
      durationMinutes: p.durationMinutes,
      examId: p.examId,
      createdBy: p.createdBy,
      createdByEmail: p.createdByEmail,
      createdAt: p.createdAt,
      questionCount: qCount
    };
  });

  fs.writeFileSync('C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/huddedar_backup_results.json', JSON.stringify({ matchingExams, paperSummaries }, null, 2));
  console.log('Saved backup results to huddedar_backup_results.json');
}

async function scanSupabase() {
  console.log('\n=== Scanning Supabase DB ===');
  const pool = new Pool({
    host: process.env.SUPABASE_DB_HOST,
    port: parseInt(process.env.SUPABASE_DB_PORT, 10),
    user: process.env.SUPABASE_DB_USER,
    password: process.env.SUPABASE_DB_PASSWORD,
    database: process.env.SUPABASE_DB_NAME,
    ssl: { rejectUnauthorized: false }
  });

  try {
    const client = await pool.connect();
    
    // Check tables
    const papersRes = await client.query(`
      SELECT * FROM papers 
      WHERE (data->>'createdByEmail' ILIKE '%huddedar%' OR data->>'createdBy' ILIKE '%huddedar%')
         OR title ILIKE '%huddedar%'
    `).catch(async (e) => {
      // Let's check schema
      const cols = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'papers'`);
      console.log('papers columns in postgres:', cols.rows.map(r => r.column_name));
      // Try searching across all columns or text cast
      return client.query(`SELECT * FROM papers WHERE CAST(papers AS text) ILIKE '%huddedar%'`);
    });

    console.log(`Supabase papers found: ${papersRes.rows.length}`);
    fs.writeFileSync('C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/huddedar_supabase_results.json', JSON.stringify(papersRes.rows, null, 2));

    client.release();
    pool.end();
  } catch (err) {
    console.error('Supabase query error:', err.message);
  }
}

async function run() {
  await scanBackup();
  await scanSupabase();
}

run();
