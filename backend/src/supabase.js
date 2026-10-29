const { Pool } = require('pg');

const pool = new Pool({
  user: process.env.SUPABASE_DB_USER || 'postgres.dhaihdoipjjtroudqfgu',
  password: process.env.SUPABASE_DB_PASSWORD || 'Diet@6797#sysadmin',
  host: process.env.SUPABASE_DB_HOST || 'aws-0-eu-west-1.pooler.supabase.com',
  port: parseInt(process.env.SUPABASE_DB_PORT) || 6543,
  database: process.env.SUPABASE_DB_NAME || 'postgres',
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('Unexpected Supabase pool error:', err.message);
});

module.exports = pool;
