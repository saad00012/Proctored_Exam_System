const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const PROJECT_REF = 'dhaihdoipjjtroudqfgu';
const backupsDir = path.resolve(__dirname, '..', '..', 'backups');
if (!fs.existsSync(backupsDir)) {
  fs.mkdirSync(backupsDir, { recursive: true });
}
const resultsPath = path.join(backupsDir, 'supabase_test_results.json');
const workingConfigPath = path.join(backupsDir, 'working_supabase_config.json');

function buildTestCandidates() {
  const envPass = (process.env.SUPABASE_DB_PASSWORD || 'Diet6797sysadmin').trim().replace(/^["']|["']$/g, '');
  const envUser = (process.env.SUPABASE_DB_USER || `postgres.${PROJECT_REF}`).trim().replace(/^["']|["']$/g, '');
  const envHost = (process.env.SUPABASE_DB_HOST || 'aws-0-eu-west-1.pooler.supabase.com').trim();
  const envPort = parseInt(process.env.SUPABASE_DB_PORT) || 6543;
  const envDb = (process.env.SUPABASE_DB_NAME || 'postgres').trim();

  const candidates = [
    // 1. Primary from process.env / .env
    {
      label: `Primary Env Pooler (${envHost}:${envPort}, user: ${envUser})`,
      host: envHost,
      port: envPort,
      user: envUser,
      password: envPass,
      database: envDb
    },
    // 2. Direct URI with encoded password from env
    {
      label: `Primary Env URI (${envHost}:${envPort})`,
      connectionString: `postgresql://${encodeURIComponent(envUser)}:${encodeURIComponent(envPass)}@${envHost}:${envPort}/${envDb}`
    },
    // 3. Port 5432 with env credentials
    {
      label: `Primary Env Pooler Port 5432 (${envHost}:5432)`,
      host: envHost,
      port: 5432,
      user: envUser,
      password: envPass,
      database: envDb
    }
  ];

  // If saved config exists, prepend it
  if (fs.existsSync(workingConfigPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(workingConfigPath, 'utf8'));
      if (saved && (saved.host || saved.connectionString)) {
        candidates.unshift({ ...saved, label: `Saved Working Config (${saved.label || 'from disk'})` });
      }
    } catch (_) {}
  }

  return candidates;
}

async function runConnectionTests() {
  console.log('🔍 [Supabase Tester] Starting automated connection matrix tests...');
  const candidates = buildTestCandidates();
  const results = [];
  let workingCandidate = null;

  for (const c of candidates) {
    const config = c.connectionString 
      ? { connectionString: c.connectionString, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 4000 }
      : {
          host: c.host,
          port: c.port,
          user: c.user,
          password: c.password,
          database: c.database,
          ssl: { rejectUnauthorized: false },
          connectionTimeoutMillis: 4000
        };

    const client = new Client(config);
    try {
      await client.connect();
      const res = await client.query('SELECT current_database(), version();');
      console.log(`🎉 [Supabase Tester] SUCCESS with ${c.label}! DB: ${res.rows[0]?.current_database}`);
      workingCandidate = c;
      results.push({ label: c.label, status: 'SUCCESS', details: res.rows[0] });
      await client.end();
      break; // Found working connection immediately!
    } catch (err) {
      console.log(`❌ [Supabase Tester] ${c.label} => ${err.message}`);
      results.push({ label: c.label, status: 'FAILED', error: err.message, code: err.code });
      try { await client.end(); } catch (_) {}
    }
  }

  try {
    fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2), 'utf8');
  } catch (_) {}

  if (workingCandidate) {
    try {
      fs.writeFileSync(workingConfigPath, JSON.stringify(workingCandidate, null, 2), 'utf8');
      console.log('✅ [Supabase Tester] Saved working configuration to working_supabase_config.json');
    } catch (_) {}
    return workingCandidate;
  } else {
    console.warn('⚠️ [Supabase Tester] None of the candidate connection parameters succeeded.');
    return null;
  }
}

module.exports = { runConnectionTests };
