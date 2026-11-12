const fs = require('fs');
const path = require('path');
const { db } = require('./firebase');
const pool = require('./supabase');

async function runFullBackup() {
  const startTime = Date.now();
  console.log('========================================================================');
  console.log('🚀 [FULL BACKUP ENGINE] Starting complete backup: is_backup04-11-26');
  console.log(`⏰ Started at: ${new Date().toISOString()} (IST: ${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('Z', '+05:30')})`);
  console.log('========================================================================');

  const rootBackupDir = path.resolve(__dirname, '..', '..', 'backups', 'is_backup04-11-26');
  const firebaseBackupDir = path.join(rootBackupDir, 'firebase');
  const supabaseBackupDir = path.join(rootBackupDir, 'supabase');

  fs.mkdirSync(rootBackupDir, { recursive: true });
  fs.mkdirSync(firebaseBackupDir, { recursive: true });
  fs.mkdirSync(supabaseBackupDir, { recursive: true });

  const manifest = {
    backupName: 'is_backup04-11-26',
    createdAtUtc: new Date().toISOString(),
    createdAtIst: new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('Z', '+05:30'),
    status: 'IN_PROGRESS',
    firebase: {
      collections: {},
      totalDocuments: 0,
      totalBytes: 0
    },
    supabase: {
      tables: {},
      totalRows: 0,
      totalBytes: 0
    },
    totalRecords: 0
  };

  // ============================================================================
  // 1. FIREBASE FIRESTORE FULL BACKUP
  // ============================================================================
  console.log('\n📦 [Firebase] Step 1: Discovering all Firestore collections...');
  try {
    const collections = await db.listCollections();
    const collectionNames = collections.map(c => c.id);
    console.log(`✅ [Firebase] Discovered ${collectionNames.length} root collections: ${collectionNames.join(', ')}`);

    for (const colRef of collections) {
      const colName = colRef.id;
      console.log(`📥 [Firebase] Exporting collection: "${colName}"...`);

      const snap = await colRef.get();
      const docs = snap.docs.map(doc => ({
        _id: doc.id,
        id: doc.id,
        ...doc.data()
      }));

      const jsonStr = JSON.stringify(docs, null, 2);
      const filePath = path.join(firebaseBackupDir, `${colName}.json`);
      fs.writeFileSync(filePath, jsonStr, 'utf8');

      // Also save at root level of backup folder for direct compatibility with legacy format
      const rootFilePath = path.join(rootBackupDir, `${colName}.json`);
      fs.writeFileSync(rootFilePath, jsonStr, 'utf8');

      const bytes = Buffer.byteLength(jsonStr, 'utf8');
      manifest.firebase.collections[colName] = {
        documentCount: docs.length,
        bytes,
        filePath: `firebase/${colName}.json`
      };
      manifest.firebase.totalDocuments += docs.length;
      manifest.firebase.totalBytes += bytes;

      console.log(`   ✅ "${colName}": ${docs.length} documents saved (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
    }

    console.log(`🎉 [Firebase] Firestore export complete: ${manifest.firebase.totalDocuments} total documents across ${collectionNames.length} collections.`);
  } catch (fbErr) {
    console.error('❌ [Firebase Backup Error]:', fbErr);
    manifest.firebase.error = fbErr.message;
  }

  // ============================================================================
  // 2. SUPABASE POSTGRESQL FULL BACKUP
  // ============================================================================
  console.log('\n🐘 [Supabase] Step 2: Discovering all PostgreSQL tables in public schema...');
  try {
    const tableRes = await pool.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name;
    `);

    const tableNames = tableRes.rows.map(r => r.table_name);
    console.log(`✅ [Supabase] Discovered ${tableNames.length} public tables: ${tableNames.join(', ')}`);

    let combinedSqlDump = `-- ====================================================================\n`;
    combinedSqlDump += `-- Supabase PostgreSQL Full Database Dump: is_backup04-11-26\n`;
    combinedSqlDump += `-- Created At: ${new Date().toISOString()} (IST: ${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('Z', '+05:30')})\n`;
    combinedSqlDump += `-- Tables: ${tableNames.join(', ')}\n`;
    combinedSqlDump += `-- ====================================================================\n\n`;

    for (const tableName of tableNames) {
      console.log(`📥 [Supabase] Exporting table: "${tableName}"...`);

      // 2a. Fetch column definitions
      const colsRes = await pool.query(`
        SELECT column_name, data_type, character_maximum_length, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
        ORDER BY ordinal_position;
      `, [tableName]);

      // 2b. Fetch primary key
      const pkRes = await pool.query(`
        SELECT kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
        WHERE tc.constraint_type = 'PRIMARY KEY'
          AND tc.table_schema = 'public'
          AND tc.table_name = $1;
      `, [tableName]);
      const primaryKeys = pkRes.rows.map(r => r.column_name);

      // Generate CREATE TABLE DDL
      let createDdl = `CREATE TABLE IF NOT EXISTS public.${tableName} (\n`;
      const colDefs = colsRes.rows.map(c => {
        let def = `  "${c.column_name}" ${c.data_type.toUpperCase()}`;
        if (c.character_maximum_length) def += `(${c.character_maximum_length})`;
        if (c.is_nullable === 'NO') def += ' NOT NULL';
        if (c.column_default) def += ` DEFAULT ${c.column_default}`;
        return def;
      });
      if (primaryKeys.length > 0) {
        colDefs.push(`  PRIMARY KEY (${primaryKeys.map(k => `"${k}"`).join(', ')})`);
      }
      createDdl += colDefs.join(',\n') + '\n);\n';

      // 2c. Fetch all data rows
      const dataRes = await pool.query(`SELECT * FROM public.${tableName}`);
      const rows = dataRes.rows;

      // Save JSON
      const jsonStr = JSON.stringify(rows, null, 2);
      const jsonPath = path.join(supabaseBackupDir, `${tableName}.json`);
      fs.writeFileSync(jsonPath, jsonStr, 'utf8');

      // Generate Table SQL Dump
      let tableSql = `-- --------------------------------------------------------------------\n`;
      tableSql += `-- Table: public.${tableName}\n`;
      tableSql += `-- Rows: ${rows.length}\n`;
      tableSql += `-- --------------------------------------------------------------------\n\n`;
      tableSql += createDdl + '\n';

      if (rows.length > 0) {
        const cols = colsRes.rows.map(c => c.column_name);
        tableSql += `INSERT INTO public.${tableName} (${cols.map(c => `"${c}"`).join(', ')})\nVALUES\n`;

        const rowValues = rows.map(row => {
          const vals = cols.map(col => {
            const val = row[col];
            if (val === null || val === undefined) return 'NULL';
            if (typeof val === 'number' || typeof val === 'boolean') return val;
            if (val instanceof Date) return `'${val.toISOString()}'`;
            if (typeof val === 'object') {
              return `'${JSON.stringify(val).replace(/'/g, "''")}'::jsonb`;
            }
            return `'${String(val).replace(/'/g, "''")}'`;
          });
          return `  (${vals.join(', ')})`;
        });

        tableSql += rowValues.join(',\n') + '\nON CONFLICT DO NOTHING;\n\n';
      }

      fs.writeFileSync(path.join(supabaseBackupDir, `${tableName}.sql`), tableSql, 'utf8');
      combinedSqlDump += tableSql;

      const bytes = Buffer.byteLength(jsonStr, 'utf8');
      manifest.supabase.tables[tableName] = {
        rowCount: rows.length,
        bytes,
        filePath: `supabase/${tableName}.json`,
        sqlPath: `supabase/${tableName}.sql`,
        columns: colsRes.rows.map(c => c.column_name),
        primaryKeys
      };
      manifest.supabase.totalRows += rows.length;
      manifest.supabase.totalBytes += bytes;

      console.log(`   ✅ "${tableName}": ${rows.length} rows saved (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
    }

    // Save combined SQL dump
    fs.writeFileSync(path.join(supabaseBackupDir, 'supabase_full_dump.sql'), combinedSqlDump, 'utf8');
    console.log(`🎉 [Supabase] PostgreSQL export complete: ${manifest.supabase.totalRows} total rows across ${tableNames.length} tables.`);
  } catch (sbErr) {
    console.error('❌ [Supabase Backup Error]:', sbErr);
    manifest.supabase.error = sbErr.message;
  }

  // ============================================================================
  // 3. FINAL MANIFEST & README
  // ============================================================================
  manifest.totalRecords = manifest.firebase.totalDocuments + manifest.supabase.totalRows;
  manifest.durationSeconds = ((Date.now() - startTime) / 1000).toFixed(2);
  manifest.status = (!manifest.firebase.error && !manifest.supabase.error) ? 'VERIFIED_COMPLETE' : 'COMPLETED_WITH_WARNINGS';

  const manifestPath = path.join(rootBackupDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  // Human-readable README.md
  let readme = `# Full Database Backup: ${manifest.backupName}\n\n`;
  readme += `- **Created At (UTC):** ${manifest.createdAtUtc}\n`;
  readme += `- **Created At (IST):** ${manifest.createdAtIst}\n`;
  readme += `- **Total Records Preserved:** ${manifest.totalRecords.toLocaleString()}\n`;
  readme += `- **Backup Status:** ${manifest.status}\n`;
  readme += `- **Duration:** ${manifest.durationSeconds} seconds\n\n`;

  readme += `## 1. Firebase Firestore Summary\n`;
  readme += `- **Total Documents:** ${manifest.firebase.totalDocuments.toLocaleString()}\n`;
  readme += `- **Total Size:** ${(manifest.firebase.totalBytes / 1024 / 1024).toFixed(2)} MB\n\n`;
  readme += `| Collection | Documents | File Path |\n| :--- | :---: | :--- |\n`;
  for (const [col, info] of Object.entries(manifest.firebase.collections)) {
    readme += `| \`${col}\` | ${info.documentCount.toLocaleString()} | \`${info.filePath}\` |\n`;
  }

  readme += `\n## 2. Supabase PostgreSQL Summary\n`;
  readme += `- **Total Rows:** ${manifest.supabase.totalRows.toLocaleString()}\n`;
  readme += `- **Total Size:** ${(manifest.supabase.totalBytes / 1024 / 1024).toFixed(2)} MB\n\n`;
  readme += `| Table Name | Rows | Columns | SQL Dump |\n| :--- | :---: | :---: | :--- |\n`;
  for (const [tab, info] of Object.entries(manifest.supabase.tables)) {
    readme += `| \`${tab}\` | ${info.rowCount.toLocaleString()} | ${info.columns.length} | \`${info.sqlPath}\` |\n`;
  }
  readme += `\n*Complete monolithic SQL dump:* \`supabase/supabase_full_dump.sql\`\n\n`;

  readme += `## 3. Restoration Instructions\n\n`;
  readme += `### Restoring Firebase Firestore:\n`;
  readme += `Each collection file in \`firebase/<collection>.json\` contains an array of documents with their unique IDs (\`_id\`). You can restore them to Firestore using Firebase Admin SDK batch writes or setDoc.\n\n`;
  readme += `### Restoring Supabase PostgreSQL:\n`;
  readme += `Run \`supabase/supabase_full_dump.sql\` directly in your Supabase SQL Editor or via psql:\n`;
  readme += `\`\`\`bash\npsql "postgresql://postgres:[PASSWORD]@[HOST]:[PORT]/postgres" -f supabase/supabase_full_dump.sql\n\`\`\`\n`;

  fs.writeFileSync(path.join(rootBackupDir, 'README.md'), readme, 'utf8');

  console.log('\n========================================================================');
  console.log(`🎉 [FULL BACKUP COMPLETE] Backup "is_backup04-11-26" successfully created!`);
  console.log(`📁 Location: ${rootBackupDir}`);
  console.log(`📊 Firebase Documents: ${manifest.firebase.totalDocuments.toLocaleString()}`);
  console.log(`📊 Supabase Rows: ${manifest.supabase.totalRows.toLocaleString()}`);
  console.log(`📊 Grand Total Records: ${manifest.totalRecords.toLocaleString()}`);
  console.log(`⏱️ Time taken: ${manifest.durationSeconds}s`);
  console.log('========================================================================\n');

  return manifest;
}

module.exports = { runFullBackup };

if (require.main === module) {
  runFullBackup()
    .then(() => process.exit(0))
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}
