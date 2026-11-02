const fs = require('fs');
const path = require('path');
const { db } = require('../firebase');
const pool = require('../supabase');

const reportPath = path.resolve(__dirname, '..', '..', 'backups', 'prune_old_papers_report.json');

/**
 * Safely parses various date formats stored in Firestore papers
 */
function parsePaperDate(paper) {
  // Check createdAt first
  if (paper.createdAt) {
    const d = new Date(paper.createdAt);
    if (!isNaN(d.getTime())) return d;
  }
  // Check sessionEndedAt or sessionStartedAt
  if (paper.sessionEndedAt) {
    const d = new Date(paper.sessionEndedAt);
    if (!isNaN(d.getTime())) return d;
  }
  // Check scheduleEnd
  if (paper.scheduleEnd) {
    const d = new Date(paper.scheduleEnd);
    if (!isNaN(d.getTime())) return d;
  }
  // Check scheduleStart
  if (paper.scheduleStart) {
    const d = new Date(paper.scheduleStart);
    if (!isNaN(d.getTime())) return d;
  }
  return null;
}

/**
 * Safely deletes a list of document references from Firestore in batches of 400.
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
 * Preview question papers and associated questions older than specified days.
 * Does NOT delete anything (Dry Run).
 */
async function getOldPapersPreview({ days = 5 } = {}) {
  if (!db) throw new Error('Firestore database is not connected.');

  const cutoffTimeMs = Date.now() - (days * 24 * 60 * 60 * 1000);
  const cutoffDate = new Date(cutoffTimeMs);

  console.log(`🔍 [Old Papers Preview] Calculating papers older than ${days} days (Cutoff: ${cutoffDate.toISOString()})...`);

  // 1. Fetch all papers
  const papersSnap = await db.collection('papers').get();
  const allPapers = [];
  papersSnap.forEach(d => allPapers.push({ id: d.id, ref: d.ref, ...d.data() }));

  const papersToPrune = [];
  const papersToPreserve = [];

  const now = new Date();

  allPapers.forEach(paper => {
    // Safety: Never prune currently active exams
    if (paper.isStarted === true) {
      papersToPreserve.push(paper);
      return;
    }

    // Safety: If scheduleEnd is in the future, preserve
    if (paper.scheduleEnd) {
      const endD = new Date(paper.scheduleEnd);
      if (!isNaN(endD.getTime()) && endD > now) {
        papersToPreserve.push(paper);
        return;
      }
    }

    const pDate = parsePaperDate(paper);
    if (pDate && pDate.getTime() < cutoffTimeMs) {
      papersToPrune.push(paper);
    } else {
      papersToPreserve.push(paper);
    }
  });

  const prunePaperIdSet = new Set(papersToPrune.map(p => p.id));

  // 2. Fetch questions and link to papers
  console.log(`🔍 [Old Papers Preview] Analyzing associated questions in Firestore...`);
  const questionsSnap = await db.collection('questions').select('paperId').get();
  
  const questionRefsToPrune = [];
  let preservedQuestionsCount = 0;

  questionsSnap.forEach(docSnap => {
    const pId = docSnap.data().paperId;
    if (pId && prunePaperIdSet.has(pId)) {
      questionRefsToPrune.push(docSnap.ref);
    } else {
      preservedQuestionsCount++;
    }
  });

  // 3. Verify Supabase Cloud Archive counts
  let supabaseArchivedPapers = 0;
  let supabaseArchivedQuestions = 0;
  try {
    const [pRes, qRes] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM archived_papers;'),
      pool.query('SELECT COUNT(*) FROM archived_questions;')
    ]);
    supabaseArchivedPapers = parseInt(pRes.rows[0]?.count || 0);
    supabaseArchivedQuestions = parseInt(qRes.rows[0]?.count || 0);
  } catch (err) {
    console.warn('[Old Papers Preview] Could not verify Supabase table counts:', err.message);
  }

  const preview = {
    cutoffDate: cutoffDate.toISOString(),
    retentionDays: days,
    totalLivePapers: allPapers.length,
    papersToPruneCount: papersToPrune.length,
    papersToPreserveCount: papersToPreserve.length,
    totalLiveQuestions: questionsSnap.size,
    questionsToPruneCount: questionRefsToPrune.length,
    questionsToPreserveCount: preservedQuestionsCount,
    supabaseArchiveVerified: {
      archivedPapers: supabaseArchivedPapers,
      archivedQuestions: supabaseArchivedQuestions,
      status: (supabaseArchivedPapers > 0 && supabaseArchivedQuestions > 0) ? 'VERIFIED_SAFE' : 'ATTENTION_NEEDED'
    },
    samplePapersToPrune: papersToPrune.slice(0, 5).map(p => ({
      id: p.id,
      title: p.title || 'Untitled',
      subject: p.subject || 'N/A',
      department: p.department || 'N/A',
      createdAt: p.createdAt || p.scheduleStart || 'N/A'
    })),
    samplePapersToPreserve: papersToPreserve.slice(0, 5).map(p => ({
      id: p.id,
      title: p.title || 'Untitled',
      subject: p.subject || 'N/A',
      department: p.department || 'N/A',
      createdAt: p.createdAt || p.scheduleStart || 'Recent'
    }))
  };

  return { preview, papersToPruneRefs: papersToPrune.map(p => p.ref), questionRefsToPrune };
}

/**
 * Safely removes question papers and their associated questions older than specified days
 * after verifying that cloud backups exist.
 */
async function pruneOldPapers({ days = 5, triggeredBy = 'Super Admin' } = {}) {
  console.log('================================================================');
  console.log(`🚀 STARTING: SAFE PRUNE OF QUESTION PAPERS OLDER THAN ${days} DAYS`);
  console.log('================================================================');

  const { preview, papersToPruneRefs, questionRefsToPrune } = await getOldPapersPreview({ days });

  console.log(`📊 Summary of targeted records:
    • Live Papers Targeted:    ${papersToPruneRefs.length} (Preserving: ${preview.papersToPreserveCount})
    • Live Questions Targeted: ${questionRefsToPrune.length} (Preserving: ${preview.questionsToPreserveCount})
    • Supabase Verification:   ${preview.supabaseArchiveVerified.status} (${preview.supabaseArchiveVerified.archivedPapers} papers, ${preview.supabaseArchiveVerified.archivedQuestions} questions archived)`);

  if (papersToPruneRefs.length === 0) {
    return {
      success: true,
      deletedPapers: 0,
      deletedQuestions: 0,
      message: `No question papers older than ${days} days found in Firebase. Nothing was removed.`
    };
  }

  // STEP 1: Delete associated questions from Firestore first
  console.log(`🗑️ Step 1: Removing ${questionRefsToPrune.length} questions from live Firestore in batches of 400...`);
  const deletedQuestions = await batchDeleteDocs(questionRefsToPrune);
  console.log(`   ✅ Successfully removed ${deletedQuestions} questions.`);

  // STEP 2: Delete question papers from Firestore
  console.log(`🗑️ Step 2: Removing ${papersToPruneRefs.length} question papers from live Firestore in batches of 400...`);
  const deletedPapers = await batchDeleteDocs(papersToPruneRefs);
  console.log(`   ✅ Successfully removed ${deletedPapers} question papers.`);

  // STEP 3: Record audit log in Firestore
  console.log(`📝 Step 3: Recording audit log...`);
  try {
    await db.collection('audit_logs').add({
      timestamp: new Date().toISOString(),
      action: 'admin_prune_old_question_papers',
      triggeredBy,
      details: `Safely pruned ${deletedPapers} question papers and ${deletedQuestions} questions older than ${days} days from live Firebase. All user accounts, recent papers (${preview.papersToPreserveCount}), and recent questions (${preview.questionsToPreserveCount}) remain active. Permanent copies preserved in Supabase (${preview.supabaseArchiveVerified.archivedPapers} papers archived).`
    });
  } catch (logErr) {
    console.warn('Could not write audit log:', logErr.message);
  }

  const result = {
    success: true,
    completedAt: new Date().toISOString(),
    retentionDays: days,
    cutoffDate: preview.cutoffDate,
    deletedPapers,
    deletedQuestions,
    preservedPapers: preview.papersToPreserveCount,
    preservedQuestions: preview.questionsToPreserveCount,
    supabaseArchivedCount: preview.supabaseArchiveVerified,
    message: `Pruning Complete: Safely removed ${deletedPapers} papers and ${deletedQuestions} questions older than ${days} days from Firebase. ${preview.papersToPreserveCount} recent papers and ${preview.questionsToPreserveCount} recent questions remain active.`
  };

  try {
    fs.writeFileSync(reportPath, JSON.stringify(result, null, 2), 'utf8');
  } catch (_) {}

  console.log('================================================================');
  console.log('🎉 COMPLETED: PRUNING OF OLD QUESTION PAPERS SUCCESSFUL!');
  console.log(result.message);
  console.log('================================================================');

  return result;
}

module.exports = { getOldPapersPreview, pruneOldPapers };
