require('dotenv').config();
require('./src/loggerSetup');
const readline = require('readline');
const { getEmptyExamsPreview, pruneEmptyExams } = require('./src/services/pruneOldPapersService');

async function main() {
  console.log('================================================================');
  console.log('📋 SAFE PRUNE OF EMPTY EXAM TEMPLATES OLDER THAN 5 DAYS (0 SETS)');
  console.log('================================================================\n');

  console.log('🔍 Calculating live preview from Firestore and Supabase...');
  const { preview } = await getEmptyExamsPreview({ days: 5 });

  console.log('\n📊 PRUNING PREVIEW:');
  console.log(`• Cutoff Date:                    Before ${preview.cutoffDate}`);
  console.log(`• Total Live Exams in Firebase:   ${preview.totalLiveExams}`);
  console.log(`• Empty Exams to Remove (0 sets): ${preview.emptyExamsToPruneCount}`);
  console.log(`• Active/Recent Exams to Keep:    ${preview.examsToPreserveCount}`);
  console.log(`• Supabase Cloud Backup Status:   ${preview.supabaseArchiveVerified}`);
  console.log(`  (Archived in Supabase: ${preview.supabaseArchivedExams} master exams)`);
  console.log('• User Accounts:                   100% UNTOUCHED (all student/faculty logins preserved)');
  console.log('• System Settings:                 100% UNTOUCHED');
  console.log('================================================================\n');

  if (preview.emptyExamsToPruneCount === 0) {
    console.log('✅ No empty exam templates older than 5 days found. Nothing to prune.');
    process.exit(0);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  rl.question('Are you sure you want to remove these empty exam templates from Firebase? (type "yes" to confirm): ', async (answer) => {
    rl.close();

    if (answer.trim().toLowerCase() !== 'yes') {
      console.log('❌ Operation cancelled. No exams were deleted.');
      process.exit(0);
    }

    try {
      const result = await pruneEmptyExams({ days: 5, triggeredBy: 'CLI Manual Operator' });
      console.log('\n================================================================');
      console.log('🏁 RESULT SUMMARY:');
      console.log(`• Deleted Empty Exams: ${result.deletedExams}`);
      console.log(`• Preserved Live Exams: ${result.preservedExams}`);
      console.log('✅ Active exams and all user login accounts remain 100% intact.');
      console.log('================================================================\n');
      process.exit(0);
    } catch (err) {
      console.error('❌ Pruning Error:', err);
      process.exit(1);
    }
  });
}

main().catch(err => {
  console.error('Fatal Error:', err);
  process.exit(1);
});
