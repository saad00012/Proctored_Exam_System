const { Pool } = require('pg');
const dns = require('dns');

const PROJECT_REF = 'dhaihdoipjjtroudqfgu';
const password = process.env.SUPABASE_DB_PASSWORD || 'Diet@6797#sysadmin';

const candidates = [
  { host: 'aws-0-eu-west-1.pooler.supabase.com', port: 6543, user: `postgres.${PROJECT_REF}` },
  { host: 'aws-0-ap-south-1.pooler.supabase.com', port: 6543, user: `postgres.${PROJECT_REF}` },
  { host: 'aws-0-ap-southeast-1.pooler.supabase.com', port: 6543, user: `postgres.${PROJECT_REF}` },
  { host: 'aws-0-us-east-1.pooler.supabase.com', port: 6543, user: `postgres.${PROJECT_REF}` },
  { host: `db.${PROJECT_REF}.supabase.co`, port: 5432, user: 'postgres' },
  { host: `db.${PROJECT_REF}.supabase.co`, port: 6543, user: `postgres.${PROJECT_REF}` }
];

async function testAll() {
  console.log(`Diagnostic for project: ${PROJECT_REF}`);
  console.log(`Password length: ${password.length}`);
  
  for (const c of candidates) {
    console.log(`\nTesting ${c.host}:${c.port} with user: ${c.user} ...`);
    const pool = new Pool({
      host: c.host,
      port: c.port,
      user: c.user,
      password: password,
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 5000
    });

    try {
      const client = await pool.connect();
      const res = await client.query('SELECT current_database(), current_user, version();');
      console.log(`  ✅ SUCCESS! Connected to: ${res.rows[0].current_database()} as ${res.rows[0].current_user}`);
      const countRes = await client.query('SELECT count(*) FROM information_schema.tables WHERE table_schema = $1;', ['public']);
      console.log(`  Public tables count: ${countRes.rows[0].count}`);
      client.release();
      await pool.end();
      return c; // Found working config!
    } catch (err) {
      console.log(`  ❌ Failed: ${err.message}`);
      await pool.end().catch(() => {});
    }
  }
}

testAll().then(working => {
  if (working) {
    console.log('\n🎯 WORKING CONFIG FOUND:', working);
  } else {
    console.log('\n❌ None of the configurations connected successfully.');
  }
  process.exit(0);
}).catch(err => {
  console.error('Fatal diagnostic error:', err);
  process.exit(1);
});
