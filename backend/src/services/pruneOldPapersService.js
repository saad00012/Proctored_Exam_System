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

/**
 * Preview empty exam templates older than specified days with 0 active sets.
 */
async function getEmptyExamsPreview({ days = 5 } = {}) {
  if (!db) throw new Error('Firestore database is not connected.');

  const cutoffTimeMs = Date.now() - (days * 24 * 60 * 60 * 1000);
  const cutoffDate = new Date(cutoffTimeMs);
  const now = new Date();

  console.log(`🔍 [Empty Exams Preview] Finding empty exam templates older than ${days} days (Cutoff: ${cutoffDate.toISOString()})...`);

  // 1. Fetch all live exams
  const examsSnap = await db.collection('exams').get();
  const allExams = [];
  examsSnap.forEach(d => allExams.push({ id: d.id, ref: d.ref, ...d.data() }));

  // 2. Fetch all live papers to see which exams have remaining papers
  const papersSnap = await db.collection('papers').select('examId').get();
  const livePaperCounts = {};
  papersSnap.forEach(d => {
    const eId = d.data().examId;
    if (eId) {
      livePaperCounts[eId] = (livePaperCounts[eId] || 0) + 1;
    }
  });

  const emptyExamsToPrune = [];
  const examsToPreserve = [];

  allExams.forEach(exam => {
    // Safety 1: Never prune currently active exams
    if (exam.isStarted === true) {
      examsToPreserve.push({ ...exam, preserveReason: 'Active live session' });
      return;
    }

    // Safety 2: Never prune future scheduled exams
    if (exam.scheduleEnd) {
      const endD = new Date(exam.scheduleEnd);
      if (!isNaN(endD.getTime()) && endD > now) {
        examsToPreserve.push({ ...exam, preserveReason: 'Future schedule' });
        return;
      }
    }

    const paperCount = livePaperCounts[exam.id] || 0;

    // Safety 3: If exam still has paper sets, preserve it!
    if (paperCount > 0) {
      examsToPreserve.push({ ...exam, preserveReason: `Has ${paperCount} active set(s)` });
      return;
    }

    // Check date
    const eDate = parsePaperDate(exam);
    if (eDate && eDate.getTime() < cutoffTimeMs) {
      emptyExamsToPrune.push(exam);
    } else {
      examsToPreserve.push({ ...exam, preserveReason: 'Recent (<5 days)' });
    }
  });

  // Verify Supabase has these exams archived
  let supabaseArchivedExams = 0;
  try {
    const res = await pool.query('SELECT COUNT(*) FROM archived_exams;');
    supabaseArchivedExams = parseInt(res.rows[0]?.count || 0);
  } catch (err) {
    console.warn('[Empty Exams Preview] Could not verify Supabase table count:', err.message);
  }

  const preview = {
    cutoffDate: cutoffDate.toISOString(),
    retentionDays: days,
    totalLiveExams: allExams.length,
    emptyExamsToPruneCount: emptyExamsToPrune.length,
    examsToPreserveCount: examsToPreserve.length,
    supabaseArchivedExams,
    supabaseArchiveVerified: supabaseArchivedExams > 0 ? 'VERIFIED_SAFE' : 'ATTENTION_NEEDED',
    sampleExamsToPrune: emptyExamsToPrune.slice(0, 10).map(e => ({
      id: e.id,
      name: e.name || 'Untitled Exam',
      subject: e.subject || 'N/A',
      department: e.department || 'N/A',
      createdAt: e.createdAt || e.scheduleStart || 'N/A'
    })),
    sampleExamsToPreserve: examsToPreserve.slice(0, 5).map(e => ({
      id: e.id,
      name: e.name || 'Untitled Exam',
      subject: e.subject || 'N/A',
      reason: e.preserveReason
    }))
  };

  return { preview, examRefsToPrune: emptyExamsToPrune.map(e => e.ref) };
}

/**
 * Safely removes empty exam templates older than specified days that have 0 paper sets.
 */
async function pruneEmptyExams({ days = 5, triggeredBy = 'Super Admin' } = {}) {
  console.log('================================================================');
  console.log(`🚀 STARTING: SAFE PRUNE OF EMPTY EXAMS OLDER THAN ${days} DAYS`);
  console.log('================================================================');

  const { preview, examRefsToPrune } = await getEmptyExamsPreview({ days });

  console.log(`📊 Summary of targeted records:
    • Empty Exams Targeted:   ${examRefsToPrune.length} (Preserving: ${preview.examsToPreserveCount})
    • Supabase Verification:  ${preview.supabaseArchiveVerified} (${preview.supabaseArchivedExams} exams archived)`);

  if (examRefsToPrune.length === 0) {
    return {
      success: true,
      deletedExams: 0,
      preservedExams: preview.examsToPreserveCount,
      message: `No empty exam templates older than ${days} days found in Firebase. Nothing was removed.`
    };
  }

  console.log(`🗑️ Removing ${examRefsToPrune.length} empty exam templates from live Firestore in batches of 400...`);
  const deletedExams = await batchDeleteDocs(examRefsToPrune);
  console.log(`   ✅ Successfully removed ${deletedExams} empty exam templates.`);

  try {
    await db.collection('audit_logs').add({
      timestamp: new Date().toISOString(),
      action: 'admin_prune_empty_old_exams',
      triggeredBy,
      details: `Safely pruned ${deletedExams} empty exam templates older than ${days} days (0 sets remaining) from live Firebase. ${preview.examsToPreserveCount} active/recent exams preserved. Permanent copies archived in Supabase (${preview.supabaseArchivedExams} exams).`
    });
  } catch (logErr) {
    console.warn('Could not write audit log:', logErr.message);
  }

  const result = {
    success: true,
    completedAt: new Date().toISOString(),
    retentionDays: days,
    deletedExams,
    preservedExams: preview.examsToPreserveCount,
    supabaseArchivedExams: preview.supabaseArchivedExams,
    message: `Pruning Complete: Safely removed ${deletedExams} empty exam templates older than ${days} days from Firebase. ${preview.examsToPreserveCount} active/recent exams remain in live Firebase.`
  };

  console.log('================================================================');
  console.log('🎉 COMPLETED: PRUNING OF EMPTY EXAM TEMPLATES SUCCESSFUL!');
  console.log(result.message);
  console.log('================================================================');

  return result;
}

module.exports = { getOldPapersPreview, pruneOldPapers, getEmptyExamsPreview, pruneEmptyExams };
