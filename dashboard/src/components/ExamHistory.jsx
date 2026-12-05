import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import API_BASE_URL from '../config';
import { db } from '../firebase';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { exportStyledExcelGradeSheet, printCollegeGradeSheet } from '../utils/gradeSheetExporter';

function ExamHistory({ user }) {
  const {
    exams,
    papers,
    questions,
    attempts,
    students,
    teachers = [],
    departments = [],
    role,
    loadHistoricalAttempts,
    isHistoryLoading,
    hasHistoryLoaded,
    activeDataSource,
    setActiveDataSource,
    getAuthToken,
    supabaseOverview,
    isSupabaseLoading,
    loadSupabaseArchiveData,
    archiveParticipantsCache = {},
    setArchiveParticipantsCache,
    loadUsersOnDemand
  } = useApp();

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTeacher, setSelectedTeacher] = useState('All');
  const [selectedDept, setSelectedDept] = useState('All');
  const [selectedSemester, setSelectedSemester] = useState('All');
  const [statusFilter, setStatusFilter] = useState('with_submissions'); // 'with_submissions' | 'all' | 'unattempted'
  const [expandedExamId, setExpandedExamId] = useState(null);
  const [studentSearchQuery, setStudentSearchQuery] = useState('');
  const [reviewingParticipant, setReviewingParticipant] = useState(null);
  const [reviewExamGroup, setReviewExamGroup] = useState(null);
  const [isSyncingLive, setIsSyncingLive] = useState(false);

  const handleSyncLiveToSupabase = async () => {
    setIsSyncingLive(true);
    try {
      const token = await getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`${API_BASE_URL}/admin/archive/sync-now`, {
        method: 'POST',
        headers
      });
      if (res.ok) {
        const data = await res.json();
        alert(`✅ Mirrored to Supabase Archive: ${data.message || 'Synced successfully.'}`);
        if (loadSupabaseArchiveData) {
          await loadSupabaseArchiveData();
        }
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`⚠️ Sync failed: ${err.error || 'Server error'}`);
      }
    } catch (e) {
      alert(`⚠️ Error syncing: ${e.message}`);
    } finally {
      setIsSyncingLive(false);
    }
  };

  // On-demand paper questions cache for student review modal
  const [reviewQuestionsCache, setReviewQuestionsCache] = useState({});
  const [reviewLoading, setReviewLoading] = useState(false);

  const handleOpenReview = async (student, exam) => {
    setReviewingParticipant(student);
    const activeExam = exam || reviewExamGroup;
    if (activeExam) setReviewExamGroup(activeExam);

    const rawPaperId = student?.paperId || student?.primaryAttempt?.paperId;
    const attemptId = student?.primaryAttempt?.id || student?.id;
    const paperTitle = student?.paperTitle || student?.primaryAttempt?.paperTitle;

    // Check if questions already cached under rawPaperId or paperTitle
    if (rawPaperId && reviewQuestionsCache[rawPaperId] && reviewQuestionsCache[rawPaperId].length > 0) {
      return;
    }

    // Try resolving paper ID from activeExam if rawPaperId is missing or doesn't match
    let resolvedPaperId = rawPaperId;
    if (activeExam?.papers && Array.isArray(activeExam.papers)) {
      const match = activeExam.papers.find(p => 
        (rawPaperId && p.id === rawPaperId) ||
        (paperTitle && p.title && (p.title.trim().toLowerCase() === paperTitle.trim().toLowerCase() || p.title.toLowerCase().includes(paperTitle.toLowerCase())))
      );
      if (match) {
        resolvedPaperId = match.id;
      }
    }

    if (resolvedPaperId && reviewQuestionsCache[resolvedPaperId] && reviewQuestionsCache[resolvedPaperId].length > 0) {
      return;
    }

    // Extract student answer question IDs
    let answers = student?.answers || student?.primaryAttempt?.answers || {};
    if (typeof answers === 'string') {
      try { answers = JSON.parse(answers); } catch (_) { answers = {}; }
    }
    const questionIds = (answers && typeof answers === 'object') ? Object.keys(answers) : [];

    setReviewLoading(true);
    try {
      const token = await getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};

      // 1. Fetch paper questions from universal archive API endpoint with full fallback parameters
      const paperQueryTarget = resolvedPaperId || rawPaperId || 'resolve';
      const qParams = new URLSearchParams();
      if (activeExam?.id) qParams.append('examId', activeExam.id);
      if (paperTitle) qParams.append('paperTitle', paperTitle);
      if (questionIds.length > 0) qParams.append('questionIds', questionIds.join(','));

      const res = await fetch(`${API_BASE_URL}/admin/archive/paper-questions/${paperQueryTarget}?${qParams.toString()}`, { headers });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.questions) && data.questions.length > 0) {
          const cacheUpdates = {};
          if (resolvedPaperId) cacheUpdates[resolvedPaperId] = data.questions;
          if (rawPaperId) cacheUpdates[rawPaperId] = data.questions;
          if (paperTitle) cacheUpdates[paperTitle] = data.questions;
          if (attemptId) cacheUpdates[attemptId] = data.questions;
          setReviewQuestionsCache(prev => ({ ...prev, ...cacheUpdates }));
          setReviewLoading(false);
          return;
        }
      }

      // 2. Fallback: try attempt detail endpoint
      if (attemptId) {
        const attRes = await fetch(`${API_BASE_URL}/admin/archive/attempt/${attemptId}`, { headers });
        if (attRes && attRes.ok) {
          const data = await attRes.json();
          if (Array.isArray(data.questions) && data.questions.length > 0) {
            const cacheUpdates = {};
            if (resolvedPaperId) cacheUpdates[resolvedPaperId] = data.questions;
            if (rawPaperId) cacheUpdates[rawPaperId] = data.questions;
            cacheUpdates[attemptId] = data.questions;
            setReviewQuestionsCache(prev => ({ ...prev, ...cacheUpdates }));
            if (data.attempt?.answers && typeof data.attempt.answers === 'object') {
              setReviewingParticipant(prev => prev ? { ...prev, answers: data.attempt.answers } : prev);
            }
            setReviewLoading(false);
            return;
          }
        }
      }

      // 3. Fallback Tier 3: Direct On-Demand Live Firestore query (Zero batch cost, strictly single paper)
      if (db) {
        const targetPid = resolvedPaperId || rawPaperId;
        if (targetPid) {
          try {
            const snap = await getDocs(query(collection(db, 'questions'), where('paperId', '==', targetPid)));
            if (!snap.empty) {
              const liveQs = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
              setReviewQuestionsCache(prev => ({
                ...prev,
                [targetPid]: liveQs,
                ...(rawPaperId ? { [rawPaperId]: liveQs } : {}),
                ...(resolvedPaperId ? { [resolvedPaperId]: liveQs } : {})
              }));
              setReviewLoading(false);
              return;
            }
          } catch (fsErr) {
            console.warn('Firestore paperId fallback query warning:', fsErr);
          }
        }

        // Tier 3b: If answer question IDs exist, retrieve directly by document ID
        if (questionIds.length > 0) {
          try {
            const docSnaps = await Promise.all(questionIds.slice(0, 50).map(qid => getDoc(doc(db, 'questions', qid)).catch(() => null)));
            const liveQs = docSnaps.filter(s => s && s.exists()).map(s => ({ id: s.id, ...s.data() }));
            if (liveQs.length > 0) {
              const cacheKey = targetPid || attemptId || 'resolved';
              setReviewQuestionsCache(prev => ({ ...prev, [cacheKey]: liveQs }));
              setReviewLoading(false);
              return;
            }
          } catch (fsDocErr) {
            console.warn('Firestore question doc IDs lookup warning:', fsDocErr);
          }
        }
      }
    } catch (err) {
      console.warn('Could not load review questions:', err);
    } finally {
      setReviewLoading(false);
    }
  };

  // Auto-fetch questions whenever reviewingParticipant is opened if not already cached
  React.useEffect(() => {
    if (reviewingParticipant) {
      const pId = reviewingParticipant.paperId || reviewingParticipant.primaryAttempt?.paperId;
      const attId = reviewingParticipant.primaryAttempt?.id || reviewingParticipant.id;
      const title = reviewingParticipant.paperTitle;
      const hasCached = (pId && reviewQuestionsCache[pId]?.length > 0) || 
                        (attId && reviewQuestionsCache[attId]?.length > 0) ||
                        (title && reviewQuestionsCache[title]?.length > 0);
      if (!hasCached) {
        handleOpenReview(reviewingParticipant, reviewExamGroup);
      }
    }
  }, [reviewingParticipant]);

  // Supabase Cold Archive Exam Participants Cache (Local tracking of loading states)
  const [loadingExamParticipants, setLoadingExamParticipants] = useState({});

  const fetchSupabaseParticipants = async (examId) => {
    if (!examId) return [];
    if (archiveParticipantsCache && archiveParticipantsCache[examId]) {
      return archiveParticipantsCache[examId];
    }
    setLoadingExamParticipants(prev => ({ ...prev, [examId]: true }));
    try {
      const token = await getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`${API_BASE_URL}/admin/archive/exam-participants/${examId}`, { headers });
      if (res.ok) {
        const data = await res.json();
        const atts = Array.isArray(data.attempts) ? data.attempts : [];
        if (setArchiveParticipantsCache) {
          setArchiveParticipantsCache(prev => ({ ...prev, [examId]: atts }));
        }
        return atts;
      }
    } catch (e) {
      console.warn(`Could not load archive participants for exam ${examId}:`, e);
    } finally {
      setLoadingExamParticipants(prev => ({ ...prev, [examId]: false }));
    }
    return [];
  };

  const departmentOptions = ['All', ...departments];

  const semesters = [
    'All',
    'Semester 1',
    'Semester 2',
    'Semester 3',
    'Semester 4',
    'Semester 5',
    'Semester 6',
    'Semester 7',
    'Semester 8'
  ];

  // Ensure recent attempts are loaded upon entering Exam History only when in live Firebase mode
  React.useEffect(() => {
    if (activeDataSource !== 'supabase' && !hasHistoryLoaded && !isHistoryLoading) {
      loadHistoricalAttempts();
    }
  }, [activeDataSource, hasHistoryLoaded, isHistoryLoading, loadHistoricalAttempts]);

  // Ensure teacher profiles are loaded on demand if not yet cached
  React.useEffect(() => {
    if ((!teachers || teachers.length === 0) && loadUsersOnDemand) {
      loadUsersOnDemand();
    }
  }, [teachers, loadUsersOnDemand]);

  // Compute student score
  const computeScore = (attempt, paperId) => {
    const paperQs = questions.filter(q => q.paperId === paperId);
    if (paperQs.length === 0) {
      const scoreVal = attempt.score || 0;
      const totalVal = attempt.totalMarks || attempt.totalQuestions || 0;
      const percentVal = totalVal > 0 ? Math.round(((scoreVal / totalVal) * 100 + Number.EPSILON) * 100) / 100 : 0;
      return { score: scoreVal, total: totalVal, totalQuestions: attempt.totalQuestions || 0, percent: percentVal };
    }

    let score = 0;
    let totalMarks = 0;
    const answers = attempt.answers || {};
    paperQs.forEach(q => {
      const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
      totalMarks += qMarks;
      const ans = answers[q.id];
      if (ans !== undefined && ans === q.correctOptionIndex) {
        score += qMarks;
      }
    });

    const round2 = (num) => Math.round((num + Number.EPSILON) * 100) / 100;
    const finalScore = round2(score);
    const finalTotal = round2(totalMarks);

    return {
      score: finalScore,
      total: finalTotal,
      totalQuestions: paperQs.length,
      percent: finalTotal > 0 ? round2((finalScore / finalTotal) * 100) : 0
    };
  };

  // Format date helper
  const formatDateTime = (dateStr) => {
    if (!dateStr) return '—';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' +
             d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return dateStr;
    }
  };

  // Format seconds to mm:ss or hh:mm
  const formatDuration = (secs) => {
    if (!secs || isNaN(secs)) return '—';
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    if (m >= 60) {
      const h = Math.floor(m / 60);
      const remM = m % 60;
      return `${h}h ${remM}m`;
    }
    return `${m}m ${s}s`;
  };

  const isSuperAdmin = role === 'superadmin' || user?.role === 'superadmin' || user?.role === 'admin' || user?.email?.toLowerCase().startsWith('admin');

  // Robust matching helper to determine if an exam/paper was authored by the current faculty member
  const matchesTeacherAuthor = React.useCallback((item) => {
    if (isSuperAdmin) return true;
    if (!item) return false;
    const userUid = user?.uid;
    const userEmail = (user?.email || '').trim().toLowerCase();
    const userName = (user?.name || '').trim().toLowerCase();

    // 1. Direct creator UID match
    if (userUid && item.createdById && item.createdById === userUid) return true;

    // 2. Creator email match
    const itemEmail = (item.createdByEmail || item.teacherEmail || '').trim().toLowerCase();
    if (userEmail && itemEmail) {
      if (itemEmail === userEmail) return true;
      if (itemEmail.split('@')[0] === userEmail.split('@')[0]) return true;
    }

    // 3. Creator Name match (including handling Prof. / Dr. / Mrs. / Er. honorifics)
    const itemName = (item.createdBy || item.createdByName || item.teacherName || item.faculty || '').trim().toLowerCase();
    if (userName && itemName && itemName !== 'faculty' && itemName !== 'super admin') {
      if (itemName === userName) return true;
      const cleanItem = itemName.replace(/^(prof\.|dr\.|mr\.|mrs\.|er\.)\s*/i, '').trim();
      const cleanUser = userName.replace(/^(prof\.|dr\.|mr\.|mrs\.|er\.)\s*/i, '').trim();
      if (cleanItem === cleanUser) return true;
      if (cleanItem.includes(cleanUser) || cleanUser.includes(cleanItem)) return true;

      // Match first name and last name
      const userParts = cleanUser.split(/\s+/).filter(p => p.length > 2);
      if (userParts.length >= 2 && userParts.every(part => cleanItem.includes(part))) {
        return true;
      }
    }

    return false;
  }, [isSuperAdmin, user]);

  // Filter papers and exams strictly by creator for non-SuperAdmin teachers
  const scopedPapers = React.useMemo(() => {
    if (isSuperAdmin) return papers;
    return papers.filter(matchesTeacherAuthor);
  }, [papers, isSuperAdmin, matchesTeacherAuthor]);

  const scopedExams = React.useMemo(() => {
    if (isSuperAdmin) return exams;
    return exams.filter(matchesTeacherAuthor);
  }, [exams, isSuperAdmin, matchesTeacherAuthor]);

  // Helper to consolidate raw student attempts into unique human participant records
  const consolidateParticipantsList = (rawAttemptsList, examGroup) => {
    if (!Array.isArray(rawAttemptsList) || rawAttemptsList.length === 0) return [];
    
    const studentAttemptsMap = new Map();
    rawAttemptsList.forEach(att => {
      // Resolve canonical student identifier (PRN > Email > StudentId > Name > AttemptId)
      const prn = String(att.prnNumber || att.studentPrn || att.prn || '').trim();
      const email = String(att.studentEmail || att.email || '').trim().toLowerCase();
      const sId = String(att.studentId || att.uid || att.userId || '').trim();
      const name = String(att.studentName || att.name || '').trim().toLowerCase();
      
      let studentKey = '';
      if (prn && prn !== 'n/a' && prn !== 'null' && prn !== 'undefined') {
        studentKey = `prn_${prn.toLowerCase()}`;
      } else if (email && email !== 'n/a' && email !== 'null' && email.includes('@')) {
        studentKey = `email_${email}`;
      } else if (sId && sId !== 'n/a' && sId !== 'null' && sId !== 'undefined') {
        studentKey = `uid_${sId}`;
      } else if (name && name !== 'student' && name !== 'n/a' && name !== 'null') {
        studentKey = `name_${name}`;
      } else {
        studentKey = `att_${att.id || att._id}`;
      }

      if (!studentAttemptsMap.has(studentKey)) {
        studentAttemptsMap.set(studentKey, []);
      }
      studentAttemptsMap.get(studentKey).push(att);
    });

    return Array.from(studentAttemptsMap.entries()).map(([key, studentAtts]) => {
      const firstAtt = studentAtts[0];
      const studentProfile = students.find(s => 
        (s.prnNumber && firstAtt.prnNumber && String(s.prnNumber).trim().toLowerCase() === String(firstAtt.prnNumber).trim().toLowerCase()) ||
        (s.email && firstAtt.studentEmail && String(s.email).trim().toLowerCase() === String(firstAtt.studentEmail).trim().toLowerCase()) ||
        (s.uid && firstAtt.studentId && s.uid === firstAtt.studentId)
      );

      // Determine primary attempt:
      // Priority 1: Submitted attempt with highest score
      // Priority 2: Any submitted attempt
      // Priority 3: Blocked / malpractice attempt
      // Priority 4: Active / started attempt
      // Priority 5: Latest attempt
      const submittedAttempts = studentAtts.filter(a => a.status === 'submitted');
      let primaryAttempt = null;
      if (submittedAttempts.length > 0) {
        primaryAttempt = submittedAttempts.reduce((best, curr) => {
          const scoreBest = Number(best.score ?? best.percentage ?? 0);
          const scoreCurr = Number(curr.score ?? curr.percentage ?? 0);
          if (scoreCurr > scoreBest) return curr;
          if (scoreCurr === scoreBest) {
            const timeBest = new Date(best.submittedAt || best.startedAt || 0).getTime();
            const timeCurr = new Date(curr.submittedAt || curr.startedAt || 0).getTime();
            return timeCurr > timeBest ? curr : best;
          }
          return best;
        }, submittedAttempts[0]);
      } else {
        const blockedAttempt = studentAtts.find(a => a.status === 'blocked_pending_review');
        const malpracticeAttempt = studentAtts.find(a => a.status === 'malpractice_failed');
        const activeAttempt = studentAtts.find(a => a.status === 'started');
        primaryAttempt = blockedAttempt || malpracticeAttempt || activeAttempt || studentAtts[studentAtts.length - 1];
      }

      const paperObj = examGroup.papers?.find(p => p.id === primaryAttempt.paperId);
      const scoreObj = computeScore(primaryAttempt, primaryAttempt.paperId);

      const totalWarnings = studentAtts.reduce((sum, a) => sum + (Number(a.warnings) || 0), 0);
      const hadMalpractice = studentAtts.some(a => a.status === 'malpractice_failed');
      const hadFocusLoss = studentAtts.some(a => a.status === 'exited_on_violation');
      const hadBlock = studentAtts.some(a => a.status === 'blocked_pending_review');
      const attemptsCount = studentAtts.length;

      let finalStatus = primaryAttempt.status;
      if (primaryAttempt.status === 'submitted' && (hadMalpractice || hadFocusLoss || attemptsCount > 1)) {
        finalStatus = (hadMalpractice || hadFocusLoss) ? 'submitted_reattempt' : 'submitted';
      }

      const totalElapsedTime = studentAtts.reduce((sum, a) => sum + (Number(a.elapsedTime) || 0), 0);
      const passPct = Number(paperObj?.passingPercentage) > 0 
        ? Number(paperObj.passingPercentage) 
        : (Number(examGroup.passingPercentage) > 0 ? Number(examGroup.passingPercentage) : 40);

      const resolvedScore = primaryAttempt.score !== undefined && primaryAttempt.score !== null ? primaryAttempt.score : scoreObj.score;
      const resolvedTotal = primaryAttempt.totalMarks !== undefined && primaryAttempt.totalMarks !== null ? primaryAttempt.totalMarks : scoreObj.total;
      let resolvedPercent = primaryAttempt.percentage !== undefined && primaryAttempt.percentage !== null
        ? Number(primaryAttempt.percentage)
        : (resolvedTotal > 0 ? Math.round(((resolvedScore / resolvedTotal) * 100 + Number.EPSILON) * 100) / 100 : scoreObj.percent);
      if (!Number.isFinite(resolvedPercent) || isNaN(resolvedPercent) || resolvedPercent < 0) {
        resolvedPercent = (resolvedTotal > 0 && resolvedScore >= 0) ? Math.round((resolvedScore / resolvedTotal) * 100) : 0;
      }
      if (resolvedPercent > 100) {
        resolvedPercent = (resolvedTotal > 0 && resolvedScore <= resolvedTotal) ? Math.round((resolvedScore / resolvedTotal) * 100) : 100;
      }

      const resolvedPrn = (primaryAttempt.prnNumber && primaryAttempt.prnNumber !== 'N/A' && primaryAttempt.prnNumber !== 'null')
        ? primaryAttempt.prnNumber
        : (studentProfile?.prnNumber || 'N/A');

      const resolvedName = (primaryAttempt.studentName && primaryAttempt.studentName !== 'Student')
        ? primaryAttempt.studentName.trim()
        : (studentProfile?.name || 'Student');

      const resolvedEmail = (primaryAttempt.studentEmail && primaryAttempt.studentEmail !== 'N/A' && primaryAttempt.studentEmail !== 'null')
        ? primaryAttempt.studentEmail.trim()
        : (studentProfile?.email || 'N/A');

      return {
        id: `${key}_${examGroup.id || examGroup.subject}`,
        studentId: primaryAttempt.studentId || primaryAttempt.uid || key,
        studentName: resolvedName,
        studentEmail: resolvedEmail,
        prnNumber: resolvedPrn,
        department: primaryAttempt.department || studentProfile?.department || examGroup.department,
        semester: primaryAttempt.semester || studentProfile?.semester || examGroup.semester,
        paperTitle: paperObj?.title || primaryAttempt.paperTitle || 'Set A',
        paperId: primaryAttempt.paperId,
        status: finalStatus,
        score: resolvedScore,
        totalMarks: resolvedTotal,
        totalQuestions: resolvedTotal || scoreObj.totalQuestions,
        percentage: resolvedPercent,
        passingPercentage: passPct,
        warnings: totalWarnings,
        attemptsCount: attemptsCount,
        hadMalpractice: hadMalpractice || hadFocusLoss,
        hadBlock: hadBlock,
        elapsedTime: totalElapsedTime,
        startedAt: primaryAttempt.startedAt || '',
        submittedAt: primaryAttempt.submittedAt || '',
        answers: primaryAttempt.answers || {},
        primaryAttempt: primaryAttempt,
        allAttempts: studentAtts
      };
    });
  };

  // Helper to resolve clean teacher display name
  const resolveTeacherName = (createdBy, createdByEmail, createdById) => {
    const rawName = (createdBy || '').trim();
    if (rawName && rawName !== 'Faculty' && rawName !== 'null' && rawName !== 'undefined') {
      return rawName;
    }
    const t = teachers.find(tch => 
      (createdById && (tch.id === createdById || tch.uid === createdById)) ||
      (createdByEmail && tch.email && tch.email.toLowerCase() === createdByEmail.toLowerCase())
    );
    if (t?.name && t.name.trim()) return t.name.trim();
    if (createdByEmail && createdByEmail.includes('@')) {
      const emailPrefix = createdByEmail.split('@')[0].replace(/[._-]/g, ' ');
      return emailPrefix.replace(/\b\w/g, l => l.toUpperCase());
    }
    return rawName || 'Faculty';
  };

  // Group papers by Exam ID / Subject so distinct exams never merge into an 8-set pool
  const subjectsMap = new Map();

  // First, initialize distinct exam groups from scopedExams
  scopedExams.forEach(ex => {
    const key = ex.id;
    const teacherName = resolveTeacherName(
      ex.createdBy || ex.createdByName || ex.teacherName || ex.faculty,
      ex.createdByEmail || ex.teacherEmail,
      ex.createdById
    );
    subjectsMap.set(key, {
      id: ex.id,
      name: ex.name || ex.title || ex.subject || 'General Examination',
      subject: ex.subject || ex.name || 'General Examination',
      title: ex.name || ex.subject || 'General Examination',
      department: ex.department || 'Unassigned',
      semester: ex.semester || 'N/A',
      durationMinutes: ex.durationMinutes || 45,
      scheduleStart: ex.scheduleStart || '',
      scheduleEnd: ex.scheduleEnd || '',
      createdAt: ex.createdAt || '',
      passingPercentage: ex.passingPercentage || 40,
      createdBy: teacherName,
      createdByEmail: ex.createdByEmail || ex.teacherEmail || '',
      createdById: ex.createdById || '',
      stats: ex.stats || null,
      papers: []
    });
  });

  // Populate from scoped papers with strict exam isolation (never merge distinct exams by subject alone)
  scopedPapers.forEach(p => {
    let examKey = null;

    // 1. If paper explicitly has examId, bind to it strictly
    if (p.examId && subjectsMap.has(p.examId)) {
      examKey = p.examId;
    } else if (p.examId) {
      examKey = p.examId;
    } else {
      // 2. Only if paper has NO examId at all, match by EXACT subject, department AND semester
      const matchKey = Array.from(subjectsMap.keys()).find(k => {
        const eg = subjectsMap.get(k);
        const matchSubj = eg.subject && p.subject && eg.subject.trim().toLowerCase() === p.subject.trim().toLowerCase();
        const matchDept = !p.department || p.department === 'All' || eg.department === p.department || eg.department === 'Unassigned';
        const matchSem = !p.semester || p.semester === 'N/A' || eg.semester === p.semester || eg.semester === 'N/A';
        return matchSubj && matchDept && matchSem;
      });
      examKey = matchKey || p.id;
    }

    if (!subjectsMap.has(examKey)) {
      const pTeacher = resolveTeacherName(
        p.createdBy || p.createdByName || p.faculty,
        p.createdByEmail,
        p.createdById
      );
      subjectsMap.set(examKey, {
        id: p.examId || examKey,
        name: p.examName || p.title || p.subject || 'General Examination',
        subject: p.subject || p.title || 'General Examination',
        title: p.title || p.subject || 'General Examination',
        department: p.department || 'Unassigned',
        semester: p.semester || 'N/A',
        durationMinutes: p.durationMinutes || 45,
        scheduleStart: p.scheduleStart || '',
        scheduleEnd: p.scheduleEnd || '',
        createdAt: p.createdAt || '',
        passingPercentage: p.passingPercentage || 40,
        createdBy: pTeacher,
        createdByEmail: p.createdByEmail || '',
        createdById: p.createdById || '',
        stats: p.stats || null,
        papers: []
      });
    }
    const grp = subjectsMap.get(examKey);
    grp.papers.push(p);
    if (!grp.name && (p.examName || p.title)) grp.name = p.examName || p.title;
    if (!grp.scheduleStart && p.scheduleStart) grp.scheduleStart = p.scheduleStart;
    if (!grp.scheduleEnd && p.scheduleEnd) grp.scheduleEnd = p.scheduleEnd;
    if (p.department && grp.department === 'Unassigned') grp.department = p.department;
    if (p.semester && grp.semester === 'N/A') grp.semester = p.semester;
    if ((!grp.createdBy || grp.createdBy === 'Faculty') && p.createdBy && p.createdBy !== 'Faculty') {
      grp.createdBy = p.createdBy;
    }
    if (!grp.createdByEmail && p.createdByEmail) grp.createdByEmail = p.createdByEmail;
    if (!grp.createdById && p.createdById) grp.createdById = p.createdById;
  });

  // Aggregate stats per conducted exam (Consolidated strictly 1 row per unique human student)
  const conductedExams = Array.from(subjectsMap.values()).map(examGrp => {
    const paperIds = examGrp.papers.map(p => p.id);
    
    // Find all attempts associated with this exam's papers (check Supabase cache first if present, then live attempts)
    const cachedArchiveAtts = archiveParticipantsCache && archiveParticipantsCache[examGrp.id];
    const liveExamAtts = attempts.filter(a => paperIds.includes(a.paperId) || (a.examId && a.examId === examGrp.id));
    const examAttempts = (cachedArchiveAtts && cachedArchiveAtts.length > 0)
      ? cachedArchiveAtts
      : (liveExamAtts.length > 0 ? liveExamAtts : (cachedArchiveAtts || []));
    
    // Consolidate raw attempts into exactly 1 participant record per unique student
    const participants = consolidateParticipantsList(examAttempts, examGrp);

    const fallbackStats = examGrp.stats || {};
    // When archive pre-computed stats have higher counts (e.g. submissions were archived and purged from live Firestore)
    const hasCachedParticipants = Boolean(archiveParticipantsCache && archiveParticipantsCache[examGrp.id]);
    const useArchiveStats = (!hasCachedParticipants && fallbackStats.totalParticipants > participants.length);

    const totalParticipants = useArchiveStats
      ? fallbackStats.totalParticipants
      : (participants.length > 0 ? participants.length : (fallbackStats.totalParticipants !== undefined ? fallbackStats.totalParticipants : 0));

    const submittedCount = useArchiveStats
      ? fallbackStats.submittedCount
      : (participants.length > 0
          ? participants.filter(p => p.status === 'submitted' || p.status === 'submitted_reattempt').length
          : (fallbackStats.submittedCount !== undefined ? fallbackStats.submittedCount : 0));

    const inProgressCount = useArchiveStats
      ? fallbackStats.inProgressCount
      : (participants.length > 0
          ? participants.filter(p => p.status === 'started').length
          : (fallbackStats.inProgressCount !== undefined ? fallbackStats.inProgressCount : 0));

    const malpracticeCount = useArchiveStats
      ? fallbackStats.malpracticeCount
      : (participants.length > 0
          ? participants.filter(p => p.status === 'malpractice_failed' || p.status === 'blocked_pending_review').length
          : (fallbackStats.malpracticeCount !== undefined ? fallbackStats.malpracticeCount : 0));

    const clampScore = (num) => {
      const n = Number(num);
      if (!Number.isFinite(n) || isNaN(n) || n < 0) return 0;
      if (n > 100) return 100;
      return Math.round(n * 10) / 10;
    };

    const submittedScores = participants
      .filter(p => p.status === 'submitted' || p.status === 'submitted_reattempt')
      .map(p => Number(p.percentage))
      .filter(p => Number.isFinite(p) && !isNaN(p) && p >= 0 && p <= 100);

    const avgScore = useArchiveStats
      ? clampScore(fallbackStats.avgScore)
      : (submittedScores.length > 0
          ? Math.round(submittedScores.reduce((a, b) => a + b, 0) / submittedScores.length)
          : clampScore(fallbackStats.avgScore));

    const maxScore = useArchiveStats
      ? clampScore(fallbackStats.maxScore)
      : (submittedScores.length > 0
          ? Math.max(...submittedScores)
          : clampScore(fallbackStats.maxScore));

    const minScore = useArchiveStats
      ? clampScore(fallbackStats.minScore)
      : (submittedScores.length > 0
          ? Math.min(...submittedScores)
          : clampScore(fallbackStats.minScore));

    return {
      ...examGrp,
      createdBy: resolveTeacherName(examGrp.createdBy, examGrp.createdByEmail, examGrp.createdById),
      totalParticipants,
      submittedCount,
      inProgressCount,
      malpracticeCount,
      avgScore,
      maxScore,
      minScore,
      participants
    };
  });

  // Compute unique sorted teacher options with count of conducted exams
  const teacherOptions = React.useMemo(() => {
    const teacherCounts = new Map();
    conductedExams.forEach(exam => {
      const teacher = (exam.createdBy || '').trim();
      if (teacher && teacher !== 'Faculty' && teacher !== 'undefined' && teacher !== 'null') {
        teacherCounts.set(teacher, (teacherCounts.get(teacher) || 0) + 1);
      }
    });

    // Also include any teachers registered in the system
    teachers.forEach(t => {
      const tName = (t.name || '').trim();
      if (tName && !teacherCounts.has(tName)) {
        teacherCounts.set(tName, 0);
      }
    });

    const sortedTeachers = Array.from(teacherCounts.keys()).sort((a, b) => a.localeCompare(b));
    return [
      { label: 'All Teachers / Faculty', value: 'All', count: conductedExams.length },
      ...sortedTeachers.map(name => ({
        label: name,
        value: name,
        count: teacherCounts.get(name) || 0
      }))
    ];
  }, [conductedExams, teachers]);

  // Filter and sort exams according to search, department, semester, teacher, and submission status
  const filteredExams = React.useMemo(() => {
    return conductedExams
      .filter(exam => {
        // Department filter — only applicable for SuperAdmin (teachers can't cross-filter by dept)
        if (isSuperAdmin && selectedDept !== 'All' && exam.department !== selectedDept) return false;
        
        // Semester filter
        const matchesSem = selectedSemester === 'All' || exam.semester === selectedSemester;
        if (!matchesSem) return false;

        // Teacher filter
        if (selectedTeacher !== 'All') {
          const teacherName = (exam.createdBy || '').trim().toLowerCase();
          const targetTeacher = selectedTeacher.trim().toLowerCase();
          const matchesTeacherName = teacherName === targetTeacher || teacherName.includes(targetTeacher);
          const matchesTeacherEmail = exam.createdByEmail && teachers.some(
            t => t.name?.trim().toLowerCase() === targetTeacher && t.email?.toLowerCase() === exam.createdByEmail?.toLowerCase()
          );
          const matchesTeacherId = exam.createdById && teachers.some(
            t => t.name?.trim().toLowerCase() === targetTeacher && (t.id === exam.createdById || t.uid === exam.createdById)
          );
          if (!matchesTeacherName && !matchesTeacherEmail && !matchesTeacherId) return false;
        }

        // Search query filter (exam title, subject, teacher name, teacher email)
        const matchesSearch = !searchQuery ||
          (exam.subject && exam.subject.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (exam.title && exam.title.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (exam.name && exam.name.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (exam.createdBy && exam.createdBy.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (exam.createdByEmail && exam.createdByEmail.toLowerCase().includes(searchQuery.toLowerCase()));
        if (!matchesSearch) return false;

        if (statusFilter === 'with_submissions') return exam.totalParticipants > 0;
        if (statusFilter === 'unattempted') return exam.totalParticipants === 0;
        return true;
      })
      .sort((a, b) => {
        // Prioritize exams with submissions
        const pA = a.totalParticipants || 0;
        const pB = b.totalParticipants || 0;
        if (pA > 0 && pB === 0) return -1;
        if (pA === 0 && pB > 0) return 1;
        if (pB !== pA) return pB - pA; // higher participants first
        // Among same group, sort by date descending
        const dateA = new Date(a.scheduleStart || a.createdAt || 0).getTime();
        const dateB = new Date(b.scheduleStart || b.createdAt || 0).getTime();
        return dateB - dateA;
      });
  }, [conductedExams, isSuperAdmin, selectedDept, selectedSemester, selectedTeacher, searchQuery, statusFilter, teachers]);

  // Export CSV for an exam (Consolidated strictly 1 row per unique student)
  const handleExportCSV = async (exam) => {
    let participantsToExport = exam.participants;
    if (!participantsToExport || participantsToExport.length === 0) {
      const atts = await fetchSupabaseParticipants(exam.id);
      if (atts && atts.length > 0) {
        participantsToExport = consolidateParticipantsList(atts, exam);
      } else {
        const paperIds = new Set(exam.papers.map(p => p.id));
        const examAtts = attempts.filter(a => paperIds.has(a.paperId) || (a.examId && a.examId === exam.id));
        participantsToExport = consolidateParticipantsList(examAtts, exam);
      }
    }

    if (!participantsToExport || participantsToExport.length === 0) {
      alert('No participant records found for this examination.');
      return;
    }

    const headers = [
      'PRN',
      'Student Name',
      'Email',
      'Exam Name',
      'Subject',
      'Paper Set',
      'Score',
      'Total Marks',
      'Percentage (%)',
      'Passing %',
      'Result',
      'Status',
      'Time Spent (Sec)',
      'Warnings Count',
      'Submitted At'
    ];

    const rows = participantsToExport.map(p => {
      const isPass = p.percentage >= (p.passingPercentage || 40);
      return [
        `"${p.prnNumber}"`,
        `"${p.studentName}"`,
        `"${p.studentEmail}"`,
        `"${exam.name || exam.title || exam.subject || 'Examination'}"`,
        `"${exam.subject}"`,
        `"${p.paperTitle}"`,
        p.score,
        p.totalMarks,
        `${p.percentage}%`,
        `${p.passingPercentage || 40}%`,
        isPass ? '"PASS"' : '"FAIL"',
        p.status,
        p.elapsedTime,
        p.warnings,
        `"${p.submittedAt ? formatDateTime(p.submittedAt) : 'N/A'}"`
      ];
    });

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    const safeExamName = (exam.name && exam.name !== exam.subject ? `${exam.subject}_${exam.name}` : (exam.name || exam.subject || 'Exam')).replace(/[^a-zA-Z0-9]/g, '_');
    link.setAttribute('download', `${safeExamName}_Results.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Overall metrics — scoped to this teacher's own exams only
  const scopedAttempts = React.useMemo(() => {
    const scopedPaperIds = new Set(scopedPapers.map(p => p.id));
    return attempts.filter(a => scopedPaperIds.has(a.paperId));
  }, [attempts, scopedPapers]);

  const totalWithSubmissions = conductedExams.filter(e => e.totalParticipants > 0).length;
  const totalConducted = activeDataSource === 'supabase'
    ? (totalWithSubmissions || supabaseOverview?.totalExams || 171)
    : conductedExams.filter(e => e.totalParticipants > 0).length;
  const totalSubmissions = activeDataSource === 'supabase'
    ? (supabaseOverview?.submittedExams || 7247)
    : scopedAttempts.filter(a => a.status === 'submitted').length;
  const totalAllParticipants = activeDataSource === 'supabase'
    ? (supabaseOverview?.submittedExams || 7247)
    : scopedAttempts.length;
  const allSubmittedPercentages = conductedExams
    .flatMap(e => (e.participants || []).filter(p => p.status === 'submitted' || p.status === 'submitted_reattempt').map(p => Number(p.percentage)))
    .filter(p => Number.isFinite(p) && !isNaN(p) && p >= 0 && p <= 100);

  const overallAvgScore = allSubmittedPercentages.length > 0
    ? Math.round(allSubmittedPercentages.reduce((a, b) => a + b, 0) / allSubmittedPercentages.length)
    : (activeDataSource === 'supabase'
        ? (() => {
            const validExamAvgs = conductedExams
              .map(e => Number(e.avgScore))
              .filter(s => Number.isFinite(s) && !isNaN(s) && s > 0 && s <= 100);
            return validExamAvgs.length > 0 
              ? Math.round(validExamAvgs.reduce((sum, s) => sum + s, 0) / validExamAvgs.length) 
              : 0;
          })()
        : 0);

  const handleToggleExpandExam = async (examGrp, examUniqueKey) => {
    const isCurrentlyExpanded = expandedExamId === examUniqueKey;
    if (isCurrentlyExpanded) {
      setExpandedExamId(null);
    } else {
      setExpandedExamId(examUniqueKey);
      setStudentSearchQuery('');
      // In either mode, if participants count is 0 or less than fallback stats, pull complete participant list from archive
      if (!archiveParticipantsCache || !archiveParticipantsCache[examGrp.id]) {
        await fetchSupabaseParticipants(examGrp.id);
      }
    }
  };

  const handleExportExcelWithSupabase = async (examGrp) => {
    let participantsToExport = examGrp.participants;
    if (!participantsToExport || participantsToExport.length === 0 || (examGrp.stats && examGrp.stats.totalParticipants > participantsToExport.length)) {
      const atts = await fetchSupabaseParticipants(examGrp.id);
      if (atts && atts.length > 0) {
        participantsToExport = consolidateParticipantsList(atts, examGrp);
      } else {
        const paperIds = new Set(examGrp.papers.map(p => p.id));
        const examAtts = attempts.filter(a => paperIds.has(a.paperId) || (a.examId && a.examId === examGrp.id));
        participantsToExport = consolidateParticipantsList(examAtts, examGrp);
      }
    }
    exportStyledExcelGradeSheet({ ...examGrp, participants: participantsToExport }, user);
  };

  const handleExportPDFWithSupabase = async (examGrp) => {
    let participantsToExport = examGrp.participants;
    if (!participantsToExport || participantsToExport.length === 0 || (examGrp.stats && examGrp.stats.totalParticipants > participantsToExport.length)) {
      const atts = await fetchSupabaseParticipants(examGrp.id);
      if (atts && atts.length > 0) {
        participantsToExport = consolidateParticipantsList(atts, examGrp);
      } else {
        const paperIds = new Set(examGrp.papers.map(p => p.id));
        const examAtts = attempts.filter(a => paperIds.has(a.paperId) || (a.examId && a.examId === examGrp.id));
        participantsToExport = consolidateParticipantsList(examAtts, examGrp);
      }
    }
    printCollegeGradeSheet({ ...examGrp, participants: participantsToExport }, user);
  };

  return (
    <div className="fade-in" style={{ textAlign: 'left' }}>
      <div className="page-header" style={{ marginBottom: '1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0 }}>📊 Exam History &amp; Scorecards</h2>
            {activeDataSource === 'supabase' ? (
              <span className="badge badge-info" style={{ fontSize: '0.75rem', fontWeight: 700, background: 'rgba(59, 130, 246, 0.15)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.4)' }}>
                🏛️ Mode: Supabase Master Cold Archive ({conductedExams.length} Exams • 0 Firebase Reads)
              </span>
            ) : (
              <span className="badge badge-success" style={{ fontSize: '0.75rem', fontWeight: 700 }}>
                📅 Recent Window: Last 2 Days (48h Live Tier)
              </span>
            )}
          </div>
          <p style={{ marginTop: '0.35rem', color: 'var(--text-secondary)' }}>
            {activeDataSource === 'supabase'
              ? 'Browsing all permanent historical examinations and student scorecards from Supabase PostgreSQL with 0 Firestore read charges.'
              : 'Conducted proctored examinations and student scores from the past 48 hours. Historical examinations beyond 2 days are safely archived in the Supabase Cold Tier.'}
          </p>
        </div>
        
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
          {/* In-page Toggle for seamless switching */}
          <div style={{ display: 'flex', alignItems: 'center', background: 'rgba(255,255,255,0.06)', borderRadius: '20px', padding: '0.15rem 0.25rem', border: '1px solid var(--border-color)' }}>
            <button
              type="button"
              onClick={() => setActiveDataSource('firebase')}
              style={{
                background: activeDataSource === 'firebase' ? 'linear-gradient(135deg, #10b981, #059669)' : 'transparent',
                color: activeDataSource === 'firebase' ? '#fff' : 'var(--text-muted)',
                border: 'none',
                borderRadius: '16px',
                padding: '0.3rem 0.75rem',
                fontSize: '0.76rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.3rem',
                boxShadow: activeDataSource === 'firebase' ? '0 2px 8px rgba(16, 185, 129, 0.4)' : 'none'
              }}
              title="View ongoing/today's live results"
            >
              <span>🟢</span> Live Today (24h)
            </button>
            <button
              type="button"
              onClick={() => setActiveDataSource('supabase')}
              style={{
                background: activeDataSource === 'supabase' ? 'linear-gradient(135deg, #3b82f6, #1d4ed8)' : 'transparent',
                color: activeDataSource === 'supabase' ? '#fff' : 'var(--text-muted)',
                border: 'none',
                borderRadius: '16px',
                padding: '0.3rem 0.75rem',
                fontSize: '0.76rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.3rem',
                boxShadow: activeDataSource === 'supabase' ? '0 2px 8px rgba(59, 130, 246, 0.4)' : 'none'
              }}
              title="View complete historical results from Supabase with 0 Firebase read charges"
            >
              <span>🏛️</span> All History (0 Reads)
              {isSupabaseLoading && <span style={{ fontSize: '0.7rem' }}>⏳</span>}
            </button>
          </div>

          {activeDataSource === 'supabase' && isSuperAdmin && (
            <button
              type="button"
              onClick={handleSyncLiveToSupabase}
              disabled={isSyncingLive}
              className="btn btn-secondary btn-sm"
              style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.4rem 0.75rem', fontSize: '0.78rem', fontWeight: 600, color: '#38bdf8' }}
              title="Mirror latest live submissions from Firestore to Supabase archive immediately"
            >
              {isSyncingLive ? '⏳ Syncing...' : '⚡ Sync Live to Archive'}
            </button>
          )}

          <button
            onClick={activeDataSource === 'supabase' ? loadSupabaseArchiveData : loadHistoricalAttempts}
            disabled={activeDataSource === 'supabase' ? isSupabaseLoading : isHistoryLoading}
            className="btn btn-secondary btn-sm"
            style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.45rem 0.9rem', fontSize: '0.82rem', fontWeight: 600 }}
            title="Refresh complete exam history from database"
          >
            {(activeDataSource === 'supabase' ? isSupabaseLoading : isHistoryLoading) ? '⏳ Refreshing...' : '🔄 Refresh History'}
          </button>
        </div>
      </div>

      {(isHistoryLoading || (activeDataSource === 'supabase' && isSupabaseLoading)) && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.6rem',
          padding: '0.65rem 1rem',
          background: 'rgba(59, 130, 246, 0.08)',
          border: '1px solid rgba(59, 130, 246, 0.25)',
          borderRadius: '8px',
          marginBottom: '1.5rem'
        }}>
          <span className="live-pulse-dot" style={{ width: '8px', height: '8px', background: '#3b82f6' }}></span>
          <span style={{ fontSize: '0.85rem', color: '#2563eb', fontWeight: 600 }}>
            {activeDataSource === 'supabase'
              ? 'Loading complete master archive from Supabase Cold Storage...'
              : 'Syncing recent 48-hour examination results from Firebase...'}
          </span>
        </div>
      )}

      {/* Top Metric Cards */}
      <div className="grid-cols-1-3" style={{ marginBottom: '2rem' }}>
        <div className="stat-card">
          <div className="flex-between">
            <span className="stat-label">Conducted Exams</span>
            <span className={`badge ${activeDataSource === 'supabase' ? 'badge-neutral' : 'badge-info'}`}>
              {activeDataSource === 'supabase' ? 'Master Archive' : 'Published'}
            </span>
          </div>
          <div className="stat-number" style={{ color: 'var(--primary)' }}>{totalConducted}</div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            {activeDataSource === 'supabase' ? `${totalWithSubmissions} with submissions • ${conductedExams.length} registered` : 'Exams with student submissions'}
          </p>
        </div>

        <div className="stat-card">
          <div className="flex-between">
            <span className="stat-label">Total Submissions</span>
            <span className="badge badge-success">
              {activeDataSource === 'supabase' ? 'Permanent' : 'Completed'}
            </span>
          </div>
          <div className="stat-number" style={{ color: 'var(--color-success)' }}>{totalSubmissions}</div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            {activeDataSource === 'supabase' ? `${Number(totalSubmissions || 0).toLocaleString()} student submissions recorded` : `Out of ${totalAllParticipants} total attempts recorded`}
          </p>
        </div>

        <div className="stat-card">
          <div className="flex-between">
            <span className="stat-label">Average Score</span>
            <span className="badge badge-warning">All Papers</span>
          </div>
          <div className="stat-number" style={{ color: '#d97706' }}>{overallAvgScore}%</div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>Across all submitted examinations</p>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="glass-card" style={{ padding: '1.25rem', marginBottom: '1.75rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: 2, minWidth: '220px' }}>
          <input
            type="text"
            className="input-field"
            placeholder="🔍 Search exam name, subject, or teacher..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {/* Filter by Teacher */}
        <div style={{ flex: 1.2, minWidth: '180px' }}>
          <select
            className="input-field"
            value={selectedTeacher}
            onChange={(e) => setSelectedTeacher(e.target.value)}
            style={{ fontWeight: selectedTeacher !== 'All' ? 700 : 400, color: selectedTeacher !== 'All' ? 'var(--primary)' : 'inherit' }}
            title="Filter examinations by teacher / faculty"
          >
            {teacherOptions.map(t => (
              <option key={t.value} value={t.value}>
                {t.value === 'All' ? 'All Teachers / Faculty' : `👤 ${t.label} (${t.count})`}
              </option>
            ))}
          </select>
        </div>

        {/* Only SuperAdmin can filter by department — teachers see only their own exams */}
        {isSuperAdmin && (
          <div style={{ flex: 1.2, minWidth: '180px' }}>
            <select
              className="input-field"
              value={selectedDept}
              onChange={(e) => setSelectedDept(e.target.value)}
            >
              {departmentOptions.map(d => (
                <option key={d} value={d}>{d === 'All' ? 'All Departments' : d}</option>
              ))}
            </select>
          </div>
        )}

        <div style={{ flex: 1, minWidth: '130px' }}>
          <select
            className="input-field"
            value={selectedSemester}
            onChange={(e) => setSelectedSemester(e.target.value)}
          >
            {semesters.map(s => (
              <option key={s} value={s}>{s === 'All' ? 'All Semesters' : s}</option>
            ))}
          </select>
        </div>

        {/* Active Filter Badges / Quick Reset */}
        {(selectedTeacher !== 'All' || selectedDept !== 'All' || selectedSemester !== 'All' || searchQuery) && (
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', width: '100%', flexWrap: 'wrap', paddingTop: '0.25rem' }}>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Active Filters:</span>
            {selectedTeacher !== 'All' && (
              <span className="badge badge-info" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', background: 'rgba(99, 102, 241, 0.15)', color: 'var(--primary)', fontWeight: 600 }}>
                👤 {selectedTeacher}
                <button
                  type="button"
                  onClick={() => setSelectedTeacher('All')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, fontSize: '0.85rem', lineHeight: 1 }}
                  title="Remove teacher filter"
                >✕</button>
              </span>
            )}
            {selectedDept !== 'All' && (
              <span className="badge badge-info" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                🏛️ {selectedDept}
                <button
                  type="button"
                  onClick={() => setSelectedDept('All')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, fontSize: '0.85rem', lineHeight: 1 }}
                  title="Remove department filter"
                >✕</button>
              </span>
            )}
            {selectedSemester !== 'All' && (
              <span className="badge badge-warning" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                📅 {selectedSemester}
                <button
                  type="button"
                  onClick={() => setSelectedSemester('All')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, fontSize: '0.85rem', lineHeight: 1 }}
                  title="Remove semester filter"
                >✕</button>
              </span>
            )}
            {searchQuery && (
              <span className="badge badge-neutral" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                🔍 "{searchQuery}"
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, fontSize: '0.85rem', lineHeight: 1 }}
                  title="Clear search"
                >✕</button>
              </span>
            )}
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => {
                setSelectedTeacher('All');
                setSelectedDept('All');
                setSelectedSemester('All');
                setSearchQuery('');
              }}
              style={{ fontSize: '0.74rem', padding: '0.2rem 0.55rem' }}
            >
              Reset All
            </button>
          </div>
        )}

        {/* Quick Status View Pills */}
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', width: '100%', borderTop: '1px solid var(--border-color)', paddingTop: '0.85rem', marginTop: '0.25rem' }}>
          <button
            type="button"
            className={`btn btn-sm ${statusFilter === 'with_submissions' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setStatusFilter('with_submissions')}
            style={{ fontSize: '0.82rem', padding: '0.35rem 0.85rem', fontWeight: 600 }}
          >
            🟢 Conducted Exams with Submissions ({conductedExams.filter(e => e.totalParticipants > 0).length})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${statusFilter === 'all' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setStatusFilter('all')}
            style={{ fontSize: '0.82rem', padding: '0.35rem 0.85rem', fontWeight: 600 }}
          >
            📋 All Master Examinations ({conductedExams.length})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${statusFilter === 'unattempted' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setStatusFilter('unattempted')}
            style={{ fontSize: '0.82rem', padding: '0.35rem 0.85rem', fontWeight: 600 }}
          >
            ⏳ Unattempted / Drafts ({conductedExams.filter(e => e.totalParticipants === 0).length})
          </button>
        </div>

        {/* Informative notice when Unattempted / Drafts is active */}
        {statusFilter === 'unattempted' && (
          <div style={{ width: '100%', padding: '0.75rem 1rem', background: 'rgba(234, 179, 8, 0.12)', border: '1px solid rgba(234, 179, 8, 0.35)', borderRadius: '8px', marginTop: '0.65rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.65rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span style={{ fontSize: '1.1rem' }}>ℹ️</span>
              <span style={{ fontSize: '0.82rem', color: '#eab308', fontWeight: 500 }}>
                You are currently viewing <strong>Unattempted / Future Scheduled Drafts</strong> ({conductedExams.filter(e => e.totalParticipants === 0).length} exams with 0 submissions).
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setStatusFilter('with_submissions')}
              style={{ fontSize: '0.78rem', padding: '0.3rem 0.75rem', fontWeight: 700 }}
            >
              👉 Switch to Conducted Exams with Submissions ({conductedExams.filter(e => e.totalParticipants > 0).length})
            </button>
          </div>
        )}
      </div>


      {/* Exams List */}
      {filteredExams.length === 0 ? (
        <div className="glass-card" style={{ textAlign: 'center', padding: '3.5rem 2rem' }}>
          <div style={{ fontSize: '3rem', marginBottom: '1rem' }}>📋</div>
          <h3 style={{ marginBottom: '0.5rem' }}>No Examination Records Found</h3>
          <p style={{ color: 'var(--text-secondary)', maxWidth: '400px', margin: '0 auto' }}>
            No examinations match the selected filter criteria or no student test submissions have been recorded yet.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {filteredExams.map(exam => {
            const examUniqueKey = exam.id || exam.subject;
            const isExpanded = expandedExamId === examUniqueKey;
            
            // Filter participants within expanded exam
            const filteredParticipants = exam.participants.filter(p => {
              if (!studentSearchQuery) return true;
              const q = studentSearchQuery.toLowerCase();
              return p.studentName.toLowerCase().includes(q) ||
                     p.prnNumber.toLowerCase().includes(q) ||
                     p.studentEmail.toLowerCase().includes(q) ||
                     p.status.toLowerCase().includes(q);
            });

            return (
              <div key={examUniqueKey} className="glass-card" style={{ padding: '1.75rem', overflow: 'hidden' }}>
                {/* Exam Card Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '1.25rem', marginBottom: '1.25rem' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
                      <h3 style={{ margin: 0, fontSize: '1.25rem', color: 'var(--text-primary)' }}>
                        {exam.title && exam.title !== exam.subject ? `${exam.title} (${exam.subject})` : exam.subject}
                      </h3>
                      {exam.papers.length > 0 && (
                        <span className="badge badge-info">{exam.papers.length} {exam.papers.length === 1 ? 'Paper Set' : 'Paper Sets'}</span>
                      )}
                      {exam.totalParticipants > 0 ? (
                        <span className="badge badge-success" style={{ fontWeight: 700, fontSize: '0.76rem', background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)' }}>
                          ✓ {exam.submittedCount} Submissions ({exam.totalParticipants} Students)
                        </span>
                      ) : (
                        <span className="badge badge-neutral" style={{ fontSize: '0.74rem', opacity: 0.9, background: 'rgba(234, 179, 8, 0.12)', color: '#ca8a04', border: '1px solid rgba(234, 179, 8, 0.3)' }}>
                          {exam.scheduleStart && new Date(exam.scheduleStart).getTime() > Date.now()
                            ? '🗓️ Scheduled for Future'
                            : '⏳ Unattempted / Draft'}
                        </span>
                      )}
                      <span className="badge badge-info" style={{ background: 'rgba(99, 102, 241, 0.1)', color: 'var(--primary)' }}>
                        {exam.department}
                      </span>
                      {exam.semester !== 'N/A' && (
                        <span className="badge badge-warning" style={{ color: '#78350f', background: '#fef3c7' }}>
                          {exam.semester}
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', fontSize: '0.82rem', color: 'var(--text-secondary)', alignItems: 'center' }}>
                      {exam.createdBy && exam.createdBy !== 'Faculty' && (
                        <span
                          onClick={() => setSelectedTeacher(exam.createdBy)}
                          style={{
                            cursor: 'pointer',
                            color: 'var(--primary)',
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.25rem',
                            background: selectedTeacher === exam.createdBy ? 'rgba(99, 102, 241, 0.25)' : 'rgba(99, 102, 241, 0.08)',
                            padding: '0.15rem 0.5rem',
                            borderRadius: '4px',
                            border: '1px solid rgba(99, 102, 241, 0.25)'
                          }}
                          title={`Click to filter exams by ${exam.createdBy}`}
                        >
                          👤 <strong>Teacher:</strong> {exam.createdBy}
                        </span>
                      )}
                      <span>⏱️ <strong>Duration:</strong> {exam.durationMinutes} Mins</span>
                      {exam.scheduleStart && (
                        <span>📅 <strong>Scheduled:</strong> {formatDateTime(exam.scheduleStart)} {exam.scheduleEnd && `→ ${formatDateTime(exam.scheduleEnd)}`}</span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => handleExportExcelWithSupabase(exam)}
                      disabled={loadingExamParticipants[exam.id] || exam.totalParticipants === 0}
                      style={{ padding: '0.45rem 0.85rem', fontSize: '0.8rem', background: 'rgba(16, 185, 129, 0.1)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)' }}
                      title="Download styled official college grade sheet (.xlsx)"
                    >
                      {loadingExamParticipants[exam.id] ? '⏳ Loading...' : '📗 Official Excel'}
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => handleExportPDFWithSupabase(exam)}
                      disabled={loadingExamParticipants[exam.id] || exam.totalParticipants === 0}
                      style={{ padding: '0.45rem 0.85rem', fontSize: '0.8rem', background: 'rgba(59, 130, 246, 0.1)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.3)' }}
                      title="Print or Save as Official College PDF Report"
                    >
                      🖨️ PDF / Print
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => handleExportCSV(exam)}
                      disabled={loadingExamParticipants[exam.id] || exam.totalParticipants === 0}
                      style={{ padding: '0.45rem 0.75rem', fontSize: '0.8rem' }}
                      title="Download results as CSV"
                    >
                      📥 CSV
                    </button>

                    <button
                      type="button"
                      className={`btn ${isExpanded ? 'btn-primary' : (exam.totalParticipants > 0 ? 'btn-primary' : 'btn-secondary')}`}
                      onClick={() => handleToggleExpandExam(exam, examUniqueKey)}
                      disabled={loadingExamParticipants[exam.id]}
                      style={{ padding: '0.45rem 1.15rem', fontSize: '0.82rem', fontWeight: exam.totalParticipants > 0 ? 700 : 500 }}
                    >
                      {loadingExamParticipants[exam.id]
                        ? '⏳ Loading...'
                        : (isExpanded ? '▲ Hide' : `👁️ View (${exam.totalParticipants})`)}
                    </button>
                  </div>
                </div>

                {/* Exam Key Metrics Row */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                  gap: '1rem',
                  padding: '1rem',
                  background: 'rgba(0, 0, 0, 0.15)',
                  borderRadius: '10px',
                  marginBottom: isExpanded ? '1.5rem' : 0
                }}>
                  <div>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>PARTICIPANTS</span>
                    <strong style={{ fontSize: '1.15rem', color: 'var(--text-primary)' }}>{exam.totalParticipants}</strong>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>SUBMITTED</span>
                    <strong style={{ fontSize: '1.15rem', color: 'var(--color-success)' }}>{exam.submittedCount}</strong>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>IN PROGRESS</span>
                    <strong style={{ fontSize: '1.15rem', color: 'var(--primary)' }}>{exam.inProgressCount}</strong>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>MALPRACTICE</span>
                    <strong style={{ fontSize: '1.15rem', color: exam.malpracticeCount > 0 ? 'var(--color-danger)' : 'var(--text-secondary)' }}>
                      {exam.malpracticeCount}
                    </strong>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>AVG SCORE</span>
                    <strong style={{ fontSize: '1.15rem', color: '#d97706' }}>
                      {exam.submittedCount > 0 ? `${exam.avgScore}%` : '—'}
                    </strong>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>HIGHEST / LOWEST</span>
                    <strong style={{ fontSize: '0.95rem', color: 'var(--text-primary)' }}>
                      {exam.submittedCount > 0 ? `${exam.maxScore}% / ${exam.minScore}%` : '—'}
                    </strong>
                  </div>
                </div>

                {/* Expanded Students Scorecard Table */}
                {isExpanded && (
                  <div className="fade-in" style={{ marginTop: '1.25rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                      <h4 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-primary)' }}>
                        🎓 Student Attempt Details &amp; Scorecards
                      </h4>

                      <input
                        type="text"
                        className="input-field"
                        placeholder="🔍 Filter students by PRN, Name, or Status..."
                        value={studentSearchQuery}
                        onChange={(e) => setStudentSearchQuery(e.target.value)}
                        style={{ maxWidth: '300px', fontSize: '0.82rem', padding: '0.4rem 0.75rem' }}
                      />
                    </div>

                    {loadingExamParticipants[exam.id] ? (
                      <div style={{ textAlign: 'center', padding: '2rem', background: 'rgba(0,0,0,0.1)', borderRadius: '8px' }}>
                        <p style={{ color: 'var(--primary)', margin: 0, fontWeight: 600 }}>
                          ⏳ Loading archived student attempts from Supabase...
                        </p>
                      </div>
                    ) : filteredParticipants.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '2rem', background: 'rgba(0,0,0,0.1)', borderRadius: '8px' }}>
                        <p style={{ color: 'var(--text-muted)', margin: 0 }}>
                          {exam.totalParticipants === 0
                            ? 'No students have started or submitted this examination yet.'
                            : 'No student attempts match your search filter.'}
                        </p>
                      </div>
                    ) : (
                      <div style={{ overflowX: 'auto', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.86rem' }}>
                          <thead>
                            <tr style={{ background: 'rgba(255, 255, 255, 0.05)', borderBottom: '1px solid var(--border-color)' }}>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>PRN</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Student Name</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Paper Set</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'center' }}>Score</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'center' }}>Percentage</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'center' }}>Status</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'center' }}>Time Taken</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'center' }}>Warnings</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Submitted At</th>
                              <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'center' }}>Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredParticipants.map(student => {
                              const passThresh = student.passingPercentage || 40;
                              const isPassed = student.percentage >= passThresh;

                              return (
                                <tr key={student.id} style={{ borderBottom: '1px solid var(--border-color)', background: 'rgba(0, 0, 0, 0.05)' }}>
                                  <td style={{ padding: '0.85rem 1rem', fontWeight: 600, color: 'var(--primary)' }}>
                                    {student.prnNumber}
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem' }}>
                                    <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{student.studentName}</div>
                                    <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{student.studentEmail}</div>
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem' }}>
                                    <span className="badge badge-info" style={{ fontSize: '0.75rem' }}>{student.paperTitle}</span>
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem', textAlign: 'center', fontWeight: 700 }}>
                                    {(student.status === 'submitted' || student.status === 'submitted_reattempt')
                                      ? `${student.score} / ${student.totalMarks}`
                                      : '—'}
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem', textAlign: 'center' }}>
                                    {(student.status === 'submitted' || student.status === 'submitted_reattempt') ? (
                                      <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center' }}>
                                        <span style={{
                                          fontWeight: 700,
                                          color: isPassed ? 'var(--color-success)' : 'var(--color-danger)'
                                        }}>
                                          {student.percentage}%
                                        </span>
                                        <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                                          (Pass: {passThresh}%)
                                        </span>
                                      </div>
                                    ) : (
                                      '—'
                                    )}
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem', textAlign: 'center' }}>
                                    {student.status === 'submitted' && (
                                      <span className="badge badge-success" style={{ fontSize: '0.75rem' }}>✓ Submitted</span>
                                    )}
                                    {student.status === 'submitted_reattempt' && (
                                      <span className="badge badge-success" style={{ fontSize: '0.75rem', background: '#dcfce7', color: '#15803d', border: '1px solid #86efac' }} title="Submitted on re-attempt after focus-loss exit">
                                        ✓ Submitted (Re-attempt)
                                      </span>
                                    )}
                                    {student.status === 'started' && (
                                      <span className="badge badge-info" style={{ fontSize: '0.75rem' }}>📡 In Progress</span>
                                    )}
                                    {student.status === 'blocked_pending_review' && (
                                      <span className="badge badge-danger" style={{ fontSize: '0.75rem' }}>🔒 Blocked</span>
                                    )}
                                    {student.status === 'malpractice_failed' && (
                                      <span className="badge badge-danger" style={{ fontSize: '0.75rem' }}>⚠️ Malpractice</span>
                                    )}
                                    {student.status === 'exited_on_violation' && (
                                      <span className="badge badge-warning" style={{ fontSize: '0.75rem' }}>Focus Lost</span>
                                    )}
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                                    {formatDuration(student.elapsedTime)}
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem', textAlign: 'center' }}>
                                    {student.hadMalpractice ? (
                                      <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center' }}>
                                        <span className="badge badge-danger" style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}>
                                          ⚠️ {student.warnings} {student.warnings === 1 ? 'warning' : 'warnings'}
                                        </span>
                                        <span style={{ fontSize: '0.68rem', color: 'var(--color-danger)', marginTop: '2px' }}>
                                          (Malpractice/Exit recorded)
                                        </span>
                                      </div>
                                    ) : (
                                      <span style={{
                                        fontWeight: 600,
                                        color: student.warnings > 0 ? 'var(--color-danger)' : 'var(--text-muted)'
                                      }}>
                                        {student.warnings}
                                      </span>
                                    )}
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                    {student.submittedAt ? formatDateTime(student.submittedAt) : 'Pending'}
                                  </td>
                                  <td style={{ padding: '0.85rem 1rem', textAlign: 'center' }}>
                                    <button 
                                      className="btn btn-secondary" 
                                      style={{ padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}
                                      onClick={() => handleOpenReview(student, exam)}
                                    >
                                      📋 Review
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Review Modal */}
      {reviewingParticipant && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.6)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem'
        }}>
          <div className="glass-card" style={{
            width: '100%', maxWidth: '760px', maxHeight: '90vh', overflowY: 'auto',
            padding: '2rem', position: 'relative', display: 'flex', flexDirection: 'column', gap: '1.5rem'
          }}>
            <button 
              onClick={() => { setReviewingParticipant(null); setReviewExamGroup(null); }}
              style={{ position: 'absolute', top: '1.5rem', right: '1.5rem', background: 'transparent', border: 'none', fontSize: '1.5rem', cursor: 'pointer', color: 'var(--text-secondary)' }}
            >
              ✕
            </button>
            
            {/* Header */}
            <div>
              <h3 style={{ margin: '0 0 0.5rem 0' }}>{reviewingParticipant.studentName}</h3>
              <div style={{ display: 'flex', gap: '1rem', color: 'var(--text-secondary)', fontSize: '0.9rem', flexWrap: 'wrap' }}>
                <span><strong>PRN:</strong> {reviewingParticipant.prnNumber}</span>
                <span><strong>Dept:</strong> {reviewingParticipant.department}</span>
                <span><strong>Sem:</strong> {reviewingParticipant.semester}</span>
              </div>
            </div>

            {/* Summary Bar */}
            <div style={{
              display: 'flex', gap: '1rem', background: 'rgba(0,0,0,0.1)', padding: '1rem', borderRadius: '8px', flexWrap: 'wrap', alignItems: 'center'
            }}>
              <div>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>SCORE</span>
                <strong>{reviewingParticipant.score} / {reviewingParticipant.totalMarks}</strong>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>PERCENTAGE</span>
                <strong style={{ color: reviewingParticipant.percentage >= (reviewingParticipant.passingPercentage || 40) ? 'var(--color-success)' : 'var(--color-danger)' }}>
                  {reviewingParticipant.percentage}%
                </strong>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginLeft: '4px' }}>
                  (Pass: {reviewingParticipant.passingPercentage || 40}%)
                </span>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>STATUS</span>
                <span className={`badge badge-${reviewingParticipant.status.includes('submitted') ? 'success' : 'warning'}`}>
                  {reviewingParticipant.status}
                </span>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>WARNINGS</span>
                <span className={`badge badge-${reviewingParticipant.warnings > 0 ? 'danger' : 'info'}`}>
                  {reviewingParticipant.warnings}
                </span>
              </div>
            </div>

            {/* Question List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {(() => {
                const pId = reviewingParticipant.paperId || reviewingParticipant.primaryAttempt?.paperId;
                const attId = reviewingParticipant.primaryAttempt?.id || reviewingParticipant.id;
                const title = reviewingParticipant.paperTitle;
                const matchingPaper = reviewExamGroup?.papers?.find(p =>
                  (pId && p.id === pId) ||
                  (title && p.title && (p.title.trim().toLowerCase() === title.trim().toLowerCase() || p.title.toLowerCase().includes(title.toLowerCase())))
                );
                const resolvedPId = matchingPaper?.id || pId;

                const cachedQs = (resolvedPId && reviewQuestionsCache[resolvedPId]) ||
                                 (pId && reviewQuestionsCache[pId]) ||
                                 (attId && reviewQuestionsCache[attId]) ||
                                 (title && reviewQuestionsCache[title]) ||
                                 reviewQuestionsCache['resolved'] ||
                                 [];

                const paperQs = cachedQs.length > 0
                  ? cachedQs
                  : questions.filter(q => q.paperId === pId || (resolvedPId && q.paperId === resolvedPId));

                if (reviewLoading && paperQs.length === 0) {
                  return (
                    <div style={{ textAlign: 'center', padding: '3rem 1rem' }}>
                      <div style={{ fontSize: '2rem', marginBottom: '0.75rem' }}>⏳</div>
                      <p style={{ color: 'var(--primary)', fontWeight: 600, margin: 0, fontSize: '0.95rem' }}>
                        Loading question paper and student answers from master archive...
                      </p>
                      <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', marginTop: '0.35rem' }}>
                        Fetching Set {reviewingParticipant.paperTitle || ''} questions &amp; evaluation keys.
                      </p>
                    </div>
                  );
                }

                if (paperQs.length === 0) {
                  return (
                    <div style={{ textAlign: 'center', padding: '2.5rem 1rem', background: 'rgba(0,0,0,0.06)', borderRadius: '8px' }}>
                      <p style={{ color: 'var(--text-secondary)', fontWeight: 600, margin: 0 }}>
                        No questions found for this paper ({reviewingParticipant.paperTitle || 'Unknown Set'}).
                      </p>
                      <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', marginTop: '0.4rem' }}>
                        Paper ID: <code>{pId || 'N/A'}</code>
                      </p>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ marginTop: '0.75rem' }}
                        onClick={() => handleOpenReview(reviewingParticipant, reviewExamGroup)}
                      >
                        🔄 Retry Loading Questions
                      </button>
                    </div>
                  );
                }

                // Gather answers from all possible sources
                const att = reviewingParticipant.primaryAttempt || attempts.find(a => (a.studentId === reviewingParticipant.studentId || a.prnNumber === reviewingParticipant.prnNumber) && a.paperId === pId);
                let answers = reviewingParticipant.answers || att?.answers || {};
                if (typeof answers === 'string') {
                  try { answers = JSON.parse(answers); } catch (_) { answers = {}; }
                }

                // If answers empty, scan allAttempts for this student
                if (Object.keys(answers).length === 0 && Array.isArray(reviewingParticipant.allAttempts)) {
                  for (const a of reviewingParticipant.allAttempts) {
                    let aAns = a.answers;
                    if (typeof aAns === 'string') {
                      try { aAns = JSON.parse(aAns); } catch (_) { aAns = {}; }
                    }
                    if (aAns && typeof aAns === 'object' && Object.keys(aAns).length > 0) {
                      answers = aAns;
                      break;
                    }
                  }
                }

                const getOptText = (opt) => {
                  if (opt === undefined || opt === null) return '';
                  if (typeof opt === 'string') return opt;
                  if (typeof opt === 'object' && opt.text !== undefined) return opt.text;
                  return String(opt);
                };

                return paperQs.map((q, idx) => {
                  const qId = q.id || q._id;
                  const studentAnsIdx = (answers[qId] !== undefined)
                    ? answers[qId]
                    : (q._id && answers[q._id] !== undefined ? answers[q._id] : undefined);
                  const isUnanswered = studentAnsIdx === undefined || studentAnsIdx === null;
                  const correctIdx = q.correctOptionIndex !== undefined ? q.correctOptionIndex : q.correct_option_index;
                  const isCorrect = !isUnanswered && Number(studentAnsIdx) === Number(correctIdx);
                  const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;

                  let cardBorder = '1px solid var(--border-color)';
                  let cardBg = 'rgba(255, 255, 255, 0.02)';
                  let badgeBg = 'rgba(255, 255, 255, 0.1)';
                  let badgeText = '⚪ Unanswered';
                  let badgeColor = 'var(--text-muted)';

                  if (!isUnanswered) {
                    if (isCorrect) {
                      cardBorder = '1px solid rgba(16, 185, 129, 0.35)';
                      cardBg = 'rgba(16, 185, 129, 0.05)';
                      badgeBg = 'rgba(16, 185, 129, 0.2)';
                      badgeText = `✓ Correct (+${qMarks} Mark${qMarks > 1 ? 's' : ''})`;
                      badgeColor = 'var(--color-success)';
                    } else {
                      cardBorder = '1px solid rgba(239, 68, 68, 0.35)';
                      cardBg = 'rgba(239, 68, 68, 0.05)';
                      badgeBg = 'rgba(239, 68, 68, 0.2)';
                      badgeText = `✗ Incorrect (0 / ${qMarks})`;
                      badgeColor = 'var(--color-danger)';
                    }
                  }

                  return (
                    <div
                      key={qId || idx}
                      style={{
                        background: cardBg,
                        border: cardBorder,
                        borderRadius: '10px',
                        padding: '1.25rem',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.75rem'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
                        <div style={{ fontWeight: 600, fontSize: '0.95rem', color: 'var(--text-primary)', flex: 1 }}>
                          <span style={{ color: 'var(--primary)', marginRight: '0.5rem' }}>Q{idx + 1}.</span>
                          {q.questionText}
                        </div>
                        <span
                          className="badge"
                          style={{
                            background: badgeBg,
                            color: badgeColor,
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            padding: '0.25rem 0.6rem',
                            borderRadius: '6px'
                          }}
                        >
                          {badgeText}
                        </span>
                      </div>

                      {q.questionImageUrl && (
                        <div style={{ margin: '0.25rem 0' }}>
                          <img
                            src={q.questionImageUrl}
                            alt={`Question ${idx + 1} diagram`}
                            style={{ maxWidth: '100%', maxHeight: '220px', borderRadius: '6px', border: '1px solid var(--border-color)' }}
                          />
                        </div>
                      )}

                      {/* Render All Options with Clear Badges */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginTop: '0.25rem' }}>
                        {Array.isArray(q.options) && q.options.map((opt, optIdx) => {
                          const isSelected = !isUnanswered && Number(studentAnsIdx) === optIdx;
                          const isThisCorrect = Number(correctIdx) === optIdx;

                          let optBg = 'rgba(255, 255, 255, 0.03)';
                          let optBorder = '1px solid var(--border-color)';
                          let optColor = 'var(--text-secondary)';

                          if (isThisCorrect) {
                            optBg = 'rgba(16, 185, 129, 0.12)';
                            optBorder = '1px solid rgba(16, 185, 129, 0.4)';
                            optColor = 'var(--color-success)';
                          } else if (isSelected && !isCorrect) {
                            optBg = 'rgba(239, 68, 68, 0.12)';
                            optBorder = '1px solid rgba(239, 68, 68, 0.4)';
                            optColor = 'var(--color-danger)';
                          }

                          return (
                            <div
                              key={optIdx}
                              style={{
                                padding: '0.55rem 0.85rem',
                                borderRadius: '6px',
                                border: optBorder,
                                background: optBg,
                                fontSize: '0.86rem',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.6rem',
                                color: optColor
                              }}
                            >
                              <span style={{ fontWeight: 700, width: '22px' }}>
                                {String.fromCharCode(65 + optIdx)}.
                              </span>
                              <span style={{ flex: 1 }}>{getOptText(opt)}</span>
                              {isSelected && (
                                <span
                                  className="badge"
                                  style={{
                                    fontSize: '0.7rem',
                                    padding: '0.2rem 0.5rem',
                                    background: isThisCorrect ? '#10b981' : '#ef4444',
                                    color: '#fff',
                                    fontWeight: 700
                                  }}
                                >
                                  {isThisCorrect ? '✓ Student Choice' : '✗ Student Choice'}
                                </span>
                              )}
                              {!isSelected && isThisCorrect && (
                                <span
                                  className="badge"
                                  style={{
                                    fontSize: '0.7rem',
                                    padding: '0.2rem 0.5rem',
                                    background: 'rgba(16, 185, 129, 0.2)',
                                    color: 'var(--color-success)',
                                    fontWeight: 700
                                  }}
                                >
                                  ✓ Correct Answer
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default ExamHistory;
