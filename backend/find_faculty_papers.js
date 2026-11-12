const { Pool } = require('pg');
require('dotenv').config({ path: 'C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/.env' });

const pool = new Pool({
  host: process.env.SUPABASE_DB_HOST,
  port: parseInt(process.env.SUPABASE_DB_PORT, 10),
  user: process.env.SUPABASE_DB_USER,
  password: process.env.SUPABASE_DB_PASSWORD,
  database: process.env.SUPABASE_DB_NAME,
  ssl: { rejectUnauthorized: false }
});

async function main() {
  try {
    const client = await pool.connect();
    console.log('Connected to Supabase DB');

    // 1. Search in papers table
    const resPapers = await client.query(`
      SELECT * FROM papers 
      WHERE created_by ILIKE '%huddedar%' 
         OR uploaded_by ILIKE '%huddedar%' 
         OR faculty_email ILIKE '%huddedar%'
         OR author ILIKE '%huddedar%'
         OR faculty_name ILIKE '%huddedar%'
      LIMIT 50
    `).catch(async () => {
      // Check column names of papers
      const cols = await client.query(`
        SELECT column_name, data_type 
        FROM information_schema.columns 
        WHERE table_name = 'papers'
      `);
      console.log('papers columns:', cols.rows.map(r => r.column_name));
      return null;
    });

    if (resPapers) {
      console.log('Papers matching query:', resPapers.rows.length);
      console.log(JSON.stringify(resPapers.rows, null, 2));
    }

    // Check exams table columns and rows
    const examCols = await client.query(`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'exams'
    `);
    console.log('exams columns:', examCols.rows.map(r => r.column_name));

    const resExams = await client.query(`
      SELECT * FROM exams 
      WHERE created_by ILIKE '%huddedar%' 
         OR faculty_email ILIKE '%huddedar%'
         OR faculty_name ILIKE '%huddedar%'
         OR author ILIKE '%huddedar%'
      LIMIT 50
    `).catch(err => {
      console.log('Exams query error:', err.message);
      return { rows: [] };
    });

    if (resExams && resExams.rows) {
      console.log('Exams matching:', resExams.rows.length);
      console.log(JSON.stringify(resExams.rows, null, 2));
    }

    client.release();
    pool.end();
  } catch (err) {
    console.error('Error:', err);
  }
}

main();
