const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const PROJECT_REF = 'dhaihdoipjjtroudqfgu';
const workingConfigPath = path.resolve(__dirname, '..', '..', 'backups', 'working_supabase_config.json');

let poolConfig = null;

if (fs.existsSync(workingConfigPath)) {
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
  // Clean and validate DB user
  let dbUser = (process.env.SUPABASE_DB_USER || `postgres.${PROJECT_REF}`).trim();
  if ((dbUser.startsWith('"') && dbUser.endsWith('"')) || (dbUser.startsWith("'") && dbUser.endsWith("'"))) {
    dbUser = dbUser.slice(1, -1);
  }
  if (dbUser === 'postgres' || !dbUser.includes('.')) {
    dbUser = `postgres.${PROJECT_REF}`;
  }

  // Clean and validate DB password (strip any accidental quotes)
  let dbPass = (process.env.SUPABASE_DB_PASSWORD || 'Diet6797sysadmin').trim();
  if ((dbPass.startsWith('"') && dbPass.endsWith('"')) || (dbPass.startsWith("'") && dbPass.endsWith("'"))) {
    dbPass = dbPass.slice(1, -1);
  }

  poolConfig = {
    user: dbUser,
    password: dbPass,
    host: process.env.SUPABASE_DB_HOST || 'aws-0-eu-west-1.pooler.supabase.com',
    port: parseInt(process.env.SUPABASE_DB_PORT) || 6543,
    database: process.env.SUPABASE_DB_NAME || 'postgres',
    ssl: { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 3500
  };
}

const pool = new Pool(poolConfig);

pool.on('error', (err) => {
  console.error('Unexpected Supabase pool error:', err.message);
});

module.exports = pool;
