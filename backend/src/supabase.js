const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const PROJECT_REF = 'dhaihdoipjjtroudqfgu';
const workingConfigPath = path.resolve(__dirname, '..', '..', 'backups', 'working_supabase_config.json');

function stripQuotes(val) {
  let s = String(val || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

let poolConfig = null;

if (process.env.DATABASE_URL) {
  const connStr = stripQuotes(process.env.DATABASE_URL);
  const needsSsl = process.env.SUPABASE_DB_SSL === 'true' || connStr.includes('supabase.com') || connStr.includes('supabase.co');
  poolConfig = {
    connectionString: connStr,
    ssl: needsSsl ? { rejectUnauthorized: false } : false,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  };
} else if (process.env.SUPABASE_DB_HOST) {
  const host = stripQuotes(process.env.SUPABASE_DB_HOST);
  const isCloudSupabase = host.includes('supabase.com') || host.includes('supabase.co');
  let dbUser = stripQuotes(process.env.SUPABASE_DB_USER || (isCloudSupabase ? `postgres.${PROJECT_REF}` : 'postgres'));
  if (isCloudSupabase && (dbUser === 'postgres' || !dbUser.includes('.'))) {
    dbUser = `postgres.${PROJECT_REF}`;
  }
  const dbPass = stripQuotes(process.env.SUPABASE_DB_PASSWORD || '');
  const port = parseInt(process.env.SUPABASE_DB_PORT, 10) || (isCloudSupabase ? 6543 : 5432);
  const useSsl = process.env.SUPABASE_DB_SSL !== undefined
    ? process.env.SUPABASE_DB_SSL === 'true'
    : isCloudSupabase;

  poolConfig = {
    user: dbUser,
    password: dbPass,
    host,
    port,
    database: stripQuotes(process.env.SUPABASE_DB_NAME || 'postgres'),
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  };
} else if (fs.existsSync(workingConfigPath)) {
  try {
    const saved = JSON.parse(fs.readFileSync(workingConfigPath, 'utf8'));
    if (saved.connectionString) {
      poolConfig = {
        connectionString: saved.connectionString,
        ssl: { rejectUnauthorized: false },
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 3500
      };
    } else if (saved.host) {
      poolConfig = {
        user: saved.user,
        password: saved.password,
        host: saved.host,
        port: saved.port,
        database: saved.database || 'postgres',
        ssl: { rejectUnauthorized: false },
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 3500
      };
    }
  } catch (_) {}
}

if (!poolConfig) {
  poolConfig = {
    user: `postgres.${PROJECT_REF}`,
    password: 'Diet6797sysadmin',
    host: 'aws-0-eu-west-1.pooler.supabase.com',
    port: 6543,
    database: 'postgres',
    ssl: { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 3500
  };
}

const pool = new Pool(poolConfig);

pool.on('error', (err) => {
  console.error('Unexpected PostgreSQL pool error:', err.message);
});

module.exports = pool;
