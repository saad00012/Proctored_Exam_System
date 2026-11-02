require('dotenv').config();
require('./src/loggerSetup');
const { performFullFirebaseBackupAndSupabaseSync } = require('./src/fullMigrationRunner');

console.log('🚀 [Migration CLI] Initializing Full Firebase to Supabase Archival Pipeline...');

performFullFirebaseBackupAndSupabaseSync()
  .then((report) => {
    console.log('\n========================================================');
    console.log('🏁 FULL BACKUP & SUPABASE MIGRATION RUN COMPLETED');
    console.log('========================================================');
    console.log(`📁 Local Snapshot Path: ${report.localSnapshotDirectory}`);
    console.log(`📊 Total Documents Saved Locally:`);
    console.log(`   - Exams:         ${report.liveCounts.exams}`);
    console.log(`   - Papers:        ${report.liveCounts.papers}`);
    console.log(`   - Questions:     ${report.liveCounts.questions}`);
    console.log(`   - Attempts:      ${report.liveCounts.attempts}`);
    console.log(`   - Violations:    ${report.liveCounts.violations}`);
    console.log(`   - Users:         ${report.liveCounts.users}`);
    console.log(`   - Settings:      ${report.liveCounts.settings}`);
    console.log(`   - Domains:       ${report.liveCounts.domains}`);
    console.log(`   - Audit Logs:    ${report.liveCounts.auditLogs}`);
    console.log(`☁️ Supabase Status: ${report.supabaseMigration.status}`);
    if (report.supabaseMigration.verifiedDatabaseCounts) {
      console.log('📊 Verified Supabase Records:', report.supabaseMigration.verifiedDatabaseCounts);
    }
    if (report.supabaseMigration.error) {
      console.warn('⚠️ Supabase Error Note:', report.supabaseMigration.error);
    }
    console.log('========================================================\n');
    process.exit(0);
  })
  .catch((err) => {
    console.error('❌ Fatal Migration Error:', err);
    process.exit(1);
  });
