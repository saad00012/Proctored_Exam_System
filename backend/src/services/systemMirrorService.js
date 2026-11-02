const fs = require('fs');
const path = require('path');
const pool = require('../supabase');
const { syncTodayLiveToSupabase } = require('./incrementalBackupService');

const backupDir = path.resolve(__dirname, '..', '..', 'backups', 'backup_2026-10-29T05-07-34');
const statusFilePath = path.resolve(__dirname, '..', '..', 'backups', 'system_mirror_status.json');

async function mirrorRemainingCollections() {
  console.log('====================================================');
  console.log('🔄 STARTING SYSTEM MIRRORING TO SUPABASE POSTGRESQL');
  console.log('====================================================\n');

  // Step 1: Run incremental sync of live Firestore data (Today's exam, papers, users, etc.)
  let incrementalResult = null;
  try {
    console.log('📦 Step 1: Syncing live Firestore modifications & today exam first...');
    incrementalResult = await syncTodayLiveToSupabase({ triggeredBy: 'System Mirror Trigger' });
  } catch (liveErr) {
    console.warn('⚠️ Incremental sync warning:', liveErr.message);
  }

  let client = null;
  const summary = {
    startedAt: new Date().toISOString(),
    status: 'in_progress',
    counts: {},
    incrementalResult
  };

  try {
    client = await pool.connect();
    // 1. Create tables if not exists
    console.log('📦 Step 2: Ensuring Supabase tables exist...');
    
    await client.query(`
      CREATE TABLE IF NOT EXISTS archived_users (
        uid TEXT PRIMARY KEY,
        name TEXT,
        email TEXT,
        role TEXT,
        department TEXT,
        semester TEXT,
        prn_number TEXT,
        phone_number TEXT,
        email_verified BOOLEAN DEFAULT false,
        fcm_token TEXT,
        raw_data JSONB,
        created_at TIMESTAMP,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_settings (
        doc_id TEXT PRIMARY KEY,
        raw_data JSONB,
        updated_at TIMESTAMP,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_allowed_domains (
        domain TEXT PRIMARY KEY,
        is_active BOOLEAN DEFAULT true,
        raw_data JSONB,
        created_at TIMESTAMP,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archived_audit_logs (
        log_id TEXT PRIMARY KEY,
        action TEXT,
        teacher_id TEXT,
        teacher_email TEXT,
        teacher_name TEXT,
        student_id TEXT,
        student_name TEXT,
        subject TEXT,
        details TEXT,
        timestamp TIMESTAMP,
        raw_data JSONB,
        mirrored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('✅ Tables verified in Supabase.\n');

    // 2. Ingest Users (~850 users)
    const usersFile = path.join(backupDir, 'users.json');
    if (fs.existsSync(usersFile)) {
      const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
      console.log(`👤 Step 2: Ingesting ${users.length} users into archived_users...`);
      
      const BATCH_SIZE = 50;
      let insertedUsers = 0;
      for (let i = 0; i < users.length; i += BATCH_SIZE) {
        const batch = users.slice(i, i + BATCH_SIZE);
        for (const u of batch) {
          const cDate = u.createdAt ? new Date(u.createdAt) : null;
          await client.query(`
            INSERT INTO archived_users (
              uid, name, email, role, department, semester, prn_number, phone_number, email_verified, fcm_token, raw_data, created_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            ON CONFLICT (uid) DO UPDATE SET
              name = EXCLUDED.name,
              email = EXCLUDED.email,
              role = EXCLUDED.role,
              department = EXCLUDED.department,
              semester = EXCLUDED.semester,
              prn_number = EXCLUDED.prn_number,
              phone_number = EXCLUDED.phone_number,
              email_verified = EXCLUDED.email_verified,
              fcm_token = EXCLUDED.fcm_token,
              raw_data = EXCLUDED.raw_data,
              created_at = EXCLUDED.created_at;
          `, [
            u.uid || u._id,
            u.name || null,
            u.email || null,
            u.role || null,
            u.department || null,
            u.semester || null,
            u.prnNumber || null,
            u.phoneNumber || null,
            u.emailVerified || false,
            u.fcmToken || null,
            JSON.stringify(u),
            isNaN(cDate?.getTime()) ? null : cDate
          ]);
          insertedUsers++;
        }
      }
      summary.counts.users = insertedUsers;
      console.log(`✅ Ingested ${insertedUsers} users.\n`);
    }

    // 3. Ingest Settings
    const settingsFile = path.join(backupDir, 'settings.json');
    if (fs.existsSync(settingsFile)) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      console.log(`⚙️ Step 3: Ingesting ${settings.length} settings into archived_settings...`);
      let insertedSettings = 0;
      for (const s of settings) {
        const docId = s._id || s.id;
        const uDate = s.updatedAt ? new Date(s.updatedAt) : null;
        await client.query(`
          INSERT INTO archived_settings (doc_id, raw_data, updated_at)
          VALUES ($1, $2, $3)
          ON CONFLICT (doc_id) DO UPDATE SET
            raw_data = EXCLUDED.raw_data,
            updated_at = EXCLUDED.updated_at;
        `, [
          docId,
          JSON.stringify(s),
          isNaN(uDate?.getTime()) ? null : uDate
        ]);
        insertedSettings++;
      }
      summary.counts.settings = insertedSettings;
      console.log(`✅ Ingested ${insertedSettings} settings.\n`);
    }

    // 4. Ingest Allowed Domains
    const domainsFile = path.join(backupDir, 'allowed_domains.json');
    if (fs.existsSync(domainsFile)) {
      const domains = JSON.parse(fs.readFileSync(domainsFile, 'utf8'));
      console.log(`🌐 Step 4: Ingesting ${domains.length} domains into archived_allowed_domains...`);
      let insertedDomains = 0;
      for (const d of domains) {
        const domain = d._id || d.domain;
        const cDate = d.createdAt ? new Date(d.createdAt) : null;
        await client.query(`
          INSERT INTO archived_allowed_domains (domain, is_active, raw_data, created_at)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (domain) DO UPDATE SET
            is_active = EXCLUDED.is_active,
            raw_data = EXCLUDED.raw_data,
            created_at = EXCLUDED.created_at;
        `, [
          domain,
          d.isActive !== false,
          JSON.stringify(d),
          isNaN(cDate?.getTime()) ? null : cDate
        ]);
        insertedDomains++;
      }
      summary.counts.allowed_domains = insertedDomains;
      console.log(`✅ Ingested ${insertedDomains} allowed domains.\n`);
    }

    // 5. Ingest Audit Logs (~2300 logs)
    const auditFile = path.join(backupDir, 'audit_logs.json');
    if (fs.existsSync(auditFile)) {
      const logs = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
      console.log(`📜 Step 5: Ingesting ${logs.length} audit logs into archived_audit_logs...`);
      
      const BATCH_SIZE = 50;
      let insertedLogs = 0;
      for (let i = 0; i < logs.length; i += BATCH_SIZE) {
        const batch = logs.slice(i, i + BATCH_SIZE);
        for (const l of batch) {
          const lId = l._id || l.id;
          const tDate = l.timestamp ? new Date(l.timestamp) : null;
          await client.query(`
            INSERT INTO archived_audit_logs (
              log_id, action, teacher_id, teacher_email, teacher_name,
              student_id, student_name, subject, details, timestamp, raw_data
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            ON CONFLICT (log_id) DO UPDATE SET
              action = EXCLUDED.action,
              teacher_id = EXCLUDED.teacher_id,
              teacher_email = EXCLUDED.teacher_email,
              teacher_name = EXCLUDED.teacher_name,
              student_id = EXCLUDED.student_id,
              student_name = EXCLUDED.student_name,
              subject = EXCLUDED.subject,
              details = EXCLUDED.details,
              timestamp = EXCLUDED.timestamp,
              raw_data = EXCLUDED.raw_data;
          `, [
            lId,
            l.action || null,
            l.teacherId || null,
            l.teacherEmail || null,
            l.teacherName || null,
            l.studentId || null,
            l.studentName || null,
            l.subject || null,
            l.details || null,
            isNaN(tDate?.getTime()) ? null : tDate,
            JSON.stringify(l)
          ]);
          insertedLogs++;
        }
      }
      summary.counts.audit_logs = insertedLogs;
      console.log(`✅ Ingested ${insertedLogs} audit logs.\n`);
    }

    // 6. Query and verify final row counts in Supabase
    console.log('🔍 Step 6: Verifying total row counts in Supabase...');
    const [uCount, sCount, dCount, lCount, aCount, eCount, pCount, qCount, vCount] = await Promise.all([
      client.query('SELECT COUNT(*) FROM archived_users;'),
      client.query('SELECT COUNT(*) FROM archived_settings;'),
      client.query('SELECT COUNT(*) FROM archived_allowed_domains;'),
      client.query('SELECT COUNT(*) FROM archived_audit_logs;'),
      client.query('SELECT COUNT(*) FROM archived_attempts;'),
      client.query('SELECT COUNT(*) FROM archived_exams;'),
      client.query('SELECT COUNT(*) FROM archived_papers;'),
      client.query('SELECT COUNT(*) FROM archived_questions;'),
      client.query('SELECT COUNT(*) FROM archived_violations;')
    ]);

    summary.finalSupabaseState = {
      users: parseInt(uCount.rows[0].count),
      settings: parseInt(sCount.rows[0].count),
      allowed_domains: parseInt(dCount.rows[0].count),
      audit_logs: parseInt(lCount.rows[0].count),
      attempts: parseInt(aCount.rows[0].count),
      exams: parseInt(eCount.rows[0].count),
      papers: parseInt(pCount.rows[0].count),
      questions: parseInt(qCount.rows[0].count),
      violations: parseInt(vCount.rows[0].count)
    };

    summary.status = 'SUCCESS';
    summary.completedAt = new Date().toISOString();
    console.log('🎉 SUPABASE MIRRORING COMPLETE! Total Database State:', summary.finalSupabaseState);

    fs.writeFileSync(statusFilePath, JSON.stringify(summary, null, 2), 'utf8');
    return summary;
  } catch (err) {
    console.error('❌ Mirroring error:', err);
    summary.status = 'ERROR';
    summary.error = err.message;
    summary.failedAt = new Date().toISOString();
    fs.writeFileSync(statusFilePath, JSON.stringify(summary, null, 2), 'utf8');
    throw err;
  } finally {
    if (client) {
      try { client.release(); } catch (_) {}
    }
  }
}

module.exports = { mirrorRemainingCollections };
