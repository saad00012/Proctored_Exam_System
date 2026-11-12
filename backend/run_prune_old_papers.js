require('dotenv').config();
require('./src/loggerSetup');
const readline = require('readline');
const { getOldPapersPreview, pruneOldPapers } = require('./src/services/pruneOldPapersService');

async function main() {
  console.log('================================================================');
  console.log('📄 SAFE PRUNE OF QUESTION PAPERS OLDER THAN 5 DAYS');
  console.log('================================================================\n');

  console.log('🔍 Calculating live preview from Firestore and Supabase...');
  const { preview } = await getOldPapersPreview({ days: 5 });

  console.log('\n📊 PRUNING PREVIEW:');
  console.log(`• Cutoff Date:                  Before ${preview.cutoffDate}`);
  console.log(`• Total Live Papers in Firebase: ${preview.totalLivePapers}`);
  console.log(`• Papers to Remove (>5 days):    ${preview.papersToPruneCount}`);
  console.log(`• Papers to Keep (<5 days):      ${preview.papersToPreserveCount}`);
  console.log(`• Questions to Remove:           ${preview.questionsToPruneCount} (of ${preview.totalLiveQuestions})`);
  console.log(`• Questions to Keep:             ${preview.questionsToPreserveCount}`);
  console.log(`• Supabase Cloud Backup Status:  ${preview.supabaseArchiveVerified.status}`);
  console.log(`  (Archived in Supabase: ${preview.supabaseArchiveVerified.archivedPapers} papers, ${preview.supabaseArchiveVerified.archivedQuestions} questions)`);
  console.log('• User Accounts:                 100% UNTOUCHED (all student/faculty logins preserved)');
  console.log('• System Settings:               100% UNTOUCHED');
  console.log('================================================================\n');

  if (preview.papersToPruneCount === 0) {
    console.log('✅ No question papers older than 5 days found. Nothing to prune.');
    process.exit(0);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  rl.question('Are you sure you want to remove these old question papers from Firebase? (type "yes" to confirm): ', async (answer) => {
    rl.close();

    if (answer.trim().toLowerCase() !== 'yes') {
      console.log('❌ Operation cancelled. No papers were deleted.');
      process.exit(0);
    }

    try {
      const result = await pruneOldPapers({ days: 5, triggeredBy: 'CLI Manual Operator' });
      console.log('\n================================================================');
      console.log('🏁 RESULT SUMMARY:');
      console.log(`• Deleted Papers:    ${result.deletedPapers}`);
      console.log(`• Deleted Questions: ${result.deletedQuestions}`);
      console.log(`• Preserved Papers:  ${result.preservedPapers}`);
      console.log(`• Preserved Questions: ${result.preservedQuestions}`);
      console.log('✅ Recent papers and all user login accounts remain 100% intact.');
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
