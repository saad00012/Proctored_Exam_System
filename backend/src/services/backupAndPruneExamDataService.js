const fs = require('fs');
const path = require('path');
const { db } = require('../firebase');
const { Client } = require('pg');
const { runConnectionTests } = require('../supabaseTester');
const { performFullFirebaseBackupAndSupabaseSync } = require('../fullMigrationRunner');

const reportPath = path.resolve(__dirname, '..', '..', 'backups', 'backup_and_prune_report.json');

/**
 * Safely deletes a list of document references from Firestore in batches of 400.
 * (Firestore maximum batch size is 500).
 */
async function batchDeleteDocs(docRefs) {
  const BATCH_SIZE = 400;
  let deletedCount = 0;

  for (let i = 0; i < docRefs.length; i += BATCH_SIZE) {
    const chunk = docRefs.slice(i, i + BATCH_SIZE);
    const batch = db.batch();
    chunk.forEach(ref => batch.delete(ref));
    await batch.commit();
    deletedCount += chunk.length;
  }

  return deletedCount;
}

/**
 * Executes the complete Backup & Prune pipeline:
 * 1. Backs up 100% of all data from Firebase to Supabase and a timestamped local disk snapshot.
 * 2. Verifies data receipt in Supabase PostgreSQL (or local master backup).
 * 3. Safely removes the pruned collections from live Firestore:
 *    - exam_attempts
 *    - violations
 *    - questions
 *    - papers
 *    - exams
 * 4. Leaves user accounts (users), settings, allowed_domains intact so students/faculty can still log in.
 * 5. Logs audit log in Firestore.
 */
async function backupAndPruneExamData({ triggeredBy = 'Super Admin' } = {}) {
  console.log('================================================================');
  console.log('🚀 STARTING: BACKUP TO SUPABASE & PRUNE EXAM DATA FROM FIREBASE');
  console.log('================================================================');

  if (!db) {
    throw new Error('Firestore database is not connected.');
  }

  // STEP 1: Execute full backup and Supabase sync first
  console.log('📦 Step 1: Performing full Firebase backup to local disk & Supabase...');
  const backupReport = await performFullFirebaseBackupAndSupabaseSync();

  const isSupabaseSuccess = backupReport.supabaseMigration?.status === 'SUCCESS';
  console.log(`☁️ Supabase Backup Status: ${backupReport.supabaseMigration?.status}`);

  // Safety check 1: local snapshot MUST exist
  if (!backupReport.localSnapshotDirectory || !fs.existsSync(backupReport.localSnapshotDirectory)) {
    throw new Error('Safety check failed: Local backup snapshot could not be verified on disk. Aborting deletion.');
  }

  // Safety check 2: Supabase receipt MUST be verified before deleting from Firebase
  if (!isSupabaseSuccess) {
    const errorMsg = backupReport.supabaseMigration?.error || 'Supabase authentication failed.';
    throw new Error(`Cloud Sync Required: Supabase PostgreSQL could not be updated (${errorMsg}). All documents are safely preserved in your local backup snapshot (${backupReport.localSnapshotDirectory}). To guarantee zero data loss, records were NOT removed from Firebase. Please verify your Supabase DB password and retry.`);
  }

  // STEP 2: Query all document references to be removed
  console.log('🔍 Step 2: Collecting document references for deletion from Firebase...');
  const [attemptsSnap, violationsSnap, questionsSnap, papersSnap, examsSnap] = await Promise.all([
    db.collection('exam_attempts').select().get(),
    db.collection('violations').select().get(),
    db.collection('questions').select().get(),
    db.collection('papers').select().get(),
    db.collection('exams').select().get()
  ]);

  const attemptsRefs = attemptsSnap.docs.map(d => d.ref);
  const violationsRefs = violationsSnap.docs.map(d => d.ref);
  const questionsRefs = questionsSnap.docs.map(d => d.ref);
  const papersRefs = papersSnap.docs.map(d => d.ref);
  const examsRefs = examsSnap.docs.map(d => d.ref);

  console.log(`📋 Documents targeted for pruning from Firebase:
    • Attempts:   ${attemptsRefs.length}
    • Violations: ${violationsRefs.length}
    • Questions:  ${questionsRefs.length}
    • Papers:     ${papersRefs.length}
    • Exams:      ${examsRefs.length}`);

  // STEP 3: Safe batch deletion from Firestore
  console.log('🗑️ Step 3: Removing pruned collections from live Firestore in safe batches of 400...');
  
  const deletedAttempts = await batchDeleteDocs(attemptsRefs);
  console.log(`   ✅ Deleted ${deletedAttempts} exam attempts from Firestore.`);

  const deletedViolations = await batchDeleteDocs(violationsRefs);
  console.log(`   ✅ Deleted ${deletedViolations} violations from Firestore.`);

  const deletedQuestions = await batchDeleteDocs(questionsRefs);
  console.log(`   ✅ Deleted ${deletedQuestions} questions from Firestore.`);

  const deletedPapers = await batchDeleteDocs(papersRefs);
  console.log(`   ✅ Deleted ${deletedPapers} papers from Firestore.`);

  const deletedExams = await batchDeleteDocs(examsRefs);
  console.log(`   ✅ Deleted ${deletedExams} exams from Firestore.`);

  // STEP 4: Record audit log in Firestore
  console.log('📝 Step 4: Recording audit log in Firestore...');
  try {
    await db.collection('audit_logs').add({
      timestamp: new Date().toISOString(),
      action: 'admin_backup_and_prune_exam_data',
      triggeredBy,
      details: `Backup & Prune Completed: Successfully backed up all data to Supabase & disk (${backupReport.localSnapshotDirectory}). Removed from live Firebase: ${deletedExams} exams, ${deletedPapers} papers, ${deletedQuestions} questions, ${deletedAttempts} attempts, ${deletedViolations} violations. User accounts and system settings remain active.`
    });
  } catch (logErr) {
    console.warn('Could not record audit log:', logErr.message);
  }

  const result = {
    success: true,
    completedAt: new Date().toISOString(),
    triggeredBy,
    backupSnapshotPath: backupReport.localSnapshotDirectory,
    supabaseStatus: backupReport.supabaseMigration?.status,
    prunedFromFirebase: {
      attempts: deletedAttempts,
      violations: deletedViolations,
      questions: deletedQuestions,
      papers: deletedPapers,
      exams: deletedExams
    },
    preservedInFirebase: {
      users: backupReport.liveCounts?.users || 'Intact',
      settings: backupReport.liveCounts?.settings || 'Intact',
      allowedDomains: backupReport.liveCounts?.allowed_domains || 'Intact'
    },
    message: `Backup & Prune Success: 100% of data safely backed up. Pruned ${deletedExams} exams, ${deletedPapers} papers, ${deletedQuestions} questions, ${deletedAttempts} attempts, and ${deletedViolations} violations from live Firebase. User accounts remain active.`
  };

  fs.writeFileSync(reportPath, JSON.stringify(result, null, 2), 'utf8');

  console.log('================================================================');
  console.log('🎉 COMPLETED: BACKUP & PRUNE EXAM DATA SUCCESSFUL!');
  console.log(result.message);
  console.log('================================================================');

  return result;
}

module.exports = { backupAndPruneExamData };
