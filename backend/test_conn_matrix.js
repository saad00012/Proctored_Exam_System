const { Client } = require('pg');

const configs = [
  {
    name: "1. Pooler 6543, user with project-ref, raw password",
    config: {
      host: 'aws-0-eu-west-1.pooler.supabase.com',
      port: 6543,
      user: 'postgres.dhaihdoipjjtroudqfgu',
      password: 'Diet@6797#sysadmin',
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 6000
    }
  },
  {
    name: "2. Pooler 5432, user with project-ref, raw password",
    config: {
      host: 'aws-0-eu-west-1.pooler.supabase.com',
      port: 5432,
      user: 'postgres.dhaihdoipjjtroudqfgu',
      password: 'Diet@6797#sysadmin',
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 6000
    }
  },
  {
    name: "3. Direct db.dhaihdoipjjtroudqfgu.supabase.co:5432, user 'postgres', raw password",
    config: {
      host: 'db.dhaihdoipjjtroudqfgu.supabase.co',
      port: 5432,
      user: 'postgres',
      password: 'Diet@6797#sysadmin',
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 6000
    }
  },
  {
    name: "4. Pooler 6543, user 'postgres' (no ref), raw password",
    config: {
      host: 'aws-0-eu-west-1.pooler.supabase.com',
      port: 6543,
      user: 'postgres',
      password: 'Diet@6797#sysadmin',
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 6000
    }
  },
  {
    name: "5. Pooler 6543, user with project-ref, URL-encoded password",
    config: {
      host: 'aws-0-eu-west-1.pooler.supabase.com',
      port: 6543,
      user: 'postgres.dhaihdoipjjtroudqfgu',
      password: encodeURIComponent('Diet@6797#sysadmin'),
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 6000
    }
  },
  {
    name: "6. Connection URI (URL-encoded password) on Pooler 6543",
    connectionString: `postgres://postgres.dhaihdoipjjtroudqfgu:${encodeURIComponent('Diet@6797#sysadmin')}@aws-0-eu-west-1.pooler.supabase.com:6543/postgres?sslmode=require`
  },
  {
    name: "7. Connection URI (raw password) on Pooler 6543",
    connectionString: `postgres://postgres.dhaihdoipjjtroudqfgu:Diet@6797#sysadmin@aws-0-eu-west-1.pooler.supabase.com:6543/postgres?sslmode=require`
  },
  {
    name: "8. Pooler ap-south-1 (Mumbai) 6543, user with project-ref, raw password",
    config: {
      host: 'aws-0-ap-south-1.pooler.supabase.com',
      port: 6543,
      user: 'postgres.dhaihdoipjjtroudqfgu',
      password: 'Diet@6797#sysadmin',
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 6000
    }
  },
  {
    name: "9. Pooler ap-south-1 (Mumbai) 5432, user with project-ref, raw password",
    config: {
      host: 'aws-0-ap-south-1.pooler.supabase.com',
      port: 5432,
      user: 'postgres.dhaihdoipjjtroudqfgu',
      password: 'Diet@6797#sysadmin',
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 6000
    }
  }
];

async function run() {
  console.log("=== SUPABASE PG CONNECTION TEST MATRIX ===");
  for (const item of configs) {
    process.stdout.write(`Testing: ${item.name} ... `);
    const client = item.connectionString 
      ? new Client({ connectionString: item.connectionString, connectionTimeoutMillis: 6000, ssl: { rejectUnauthorized: false } })
      : new Client(item.config);

    try {
      await client.connect();
      const res = await client.query('SELECT NOW() AS now, current_user, current_database();');
      console.log(`SUCCESS!`);
      console.log(`  Result: now=${res.rows[0].now}, user=${res.rows[0].current_user}, db=${res.rows[0].current_database}`);
      await client.end();
    } catch (err) {
      console.log(`FAILED!`);
      console.log(`  Error code: ${err.code || 'N/A'}`);
      console.log(`  Message: ${err.message}`);
      try { await client.end(); } catch (_) {}
    }
  }
  console.log("=== TEST COMPLETE ===");
}

run();
