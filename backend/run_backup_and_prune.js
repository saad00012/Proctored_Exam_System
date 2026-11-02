require('dotenv').config();
require('./src/loggerSetup');
const readline = require('readline');
const { backupAndPruneExamData } = require('./src/services/backupAndPruneExamDataService');

console.log('================================================================');
console.log('⚠️  DNYANSHREE PROCTORED EXAM - BACKUP & PRUNE EXAM DATA');
console.log('================================================================');
console.log('This operation will:');
console.log('1. Take a 100% full snapshot of ALL Firebase data and save it to disk.');
console.log('2. Sync and upsert all records into Supabase PostgreSQL.');
console.log('3. Remove from live Firebase Firestore:');
console.log('   - All Exam Attempts & Student Results');
console.log('   - All Proctoring Violations');
console.log('   - All Questions');
console.log('   - All Question Papers');
console.log('   - All Exams');
console.log('4. PRESERVE in live Firebase:');
console.log('   - All Student, Faculty & Admin User Accounts (users)');
console.log('   - System Settings & Broadcast Notices (settings)');
console.log('   - Allowed Email Domains (allowed_domains)');
console.log('================================================================\n');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

rl.question('Are you sure you want to proceed with Backup & Prune? (type "yes" to confirm): ', async (answer) => {
  rl.close();

  if (answer.trim().toLowerCase() !== 'yes') {
    console.log('❌ Operation cancelled by user. No data was deleted.');
    process.exit(0);
  }

  try {
    const result = await backupAndPruneExamData({ triggeredBy: 'CLI Manual Operator' });
    console.log('\n================================================================');
    console.log('🏁 RESULT SUMMARY:');
    console.log(`📁 Backup Snapshot: ${result.backupSnapshotPath}`);
    console.log(`☁️ Supabase Status: ${result.supabaseStatus}`);
    console.log('🗑️ Pruned from Firebase:');
    console.log(`   - Exams:      ${result.prunedFromFirebase.exams}`);
    console.log(`   - Papers:     ${result.prunedFromFirebase.papers}`);
    console.log(`   - Questions:  ${result.prunedFromFirebase.questions}`);
    console.log(`   - Attempts:   ${result.prunedFromFirebase.attempts}`);
    console.log(`   - Violations: ${result.prunedFromFirebase.violations}`);
    console.log('✅ User accounts and login credentials remain 100% active.');
    console.log('================================================================\n');
    process.exit(0);
  } catch (err) {
    console.error('❌ Operation Failed:', err.message);
    process.exit(1);
  }
});
