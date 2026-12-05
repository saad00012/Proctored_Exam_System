import React, { useState, useMemo } from 'react';
import { collection, query, where, getDocs, deleteDoc, doc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import API_BASE_URL from '../config';
import { parseApiResponse } from '../utils/api';
import { useApp } from '../context/AppContext';

function LiveMonitor({ user, defaultDuration = 45 }) {
  const { attempts = [], papers = [], exams = [], questions = [], students = [], teachers = [] } = useApp() || {};

  // Map users (students & teachers) for display without querying Firestore twice
  const usersMap = useMemo(() => {
    const uMap = {};
    students.forEach((s) => {
      uMap[s.id || s.uid] = s;
    });
    teachers.forEach((t) => {
      uMap[t.id || t.uid] = t;
    });
    return uMap;
  }, [students, teachers]);

  const [selectedAttempt, setSelectedAttempt] = useState(null);
  const [loading, setLoading] = useState(false);
  const [reviewingAttempt, setReviewingAttempt] = useState(null);

  // Filters State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDepartment, setSelectedDepartment] = useState('All');
  const [selectedStatus, setSelectedStatus] = useState('All');
  const [selectedExamId, setSelectedExamId] = useState('All');
  const [expandedStudentId, setExpandedStudentId] = useState(null);

  // Group Expand / Collapse State
  const [expandedExamKeys, setExpandedExamKeys] = useState({});
  // Per-Exam Paper Set Filter State: { [examKey]: 'All' | 'Set A' ... }
  const [setFiltersByExam, setSetFiltersByExam] = useState({});

  // --- Handlers & Actions ---

  const handleResumeCurrentPaper = async (attempt) => {
    if (!attempt) return;
    setLoading(true);
    try {
      if (db && attempt.id) {
        await updateDoc(doc(db, 'exam_attempts', attempt.id), {
          status: 'started',
          warnings: 0,
          lastUnblockedAt: new Date().toISOString()
        });
      }
      if (db && attempt.studentId) {
        await updateDoc(doc(db, 'users', attempt.studentId), {
          unusualActivity: false,
          securityLocked: false,
          isBlocked: false,
          loginAttempts: 0
        }).catch(() => {});
      }
      setReviewingAttempt(null);
      alert(`✅ ${attempt.studentName || 'Student'} has been unlocked on their current exam! They can now continue answering.`);
    } catch (err) {
      alert('Failed to resume exam: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleQuickUnblockStudent = async (student) => {
    const studentUid = student.studentId;
    const studentName = student.studentName || 'Student';
    if (!window.confirm(`⚡ Instantly unblock ${studentName}?\n\nThis will:\n1. Clear "Unusual Activity" & security locks\n2. Reset proctoring warnings to 0\n3. Restore exam access so student can resume immediately.`)) {
      return;
    }
    setLoading(true);
    try {
      let token = (user && user.token) || '';
      try {
        if (auth && auth.currentUser) {
          token = await auth.currentUser.getIdToken();
        }
      } catch (e) {
        console.warn('Could not get fresh token', e);
      }

      const res = await fetch(`${API_BASE_URL}/admin/users/${studentUid}/clear-unusual-activity`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ useAlias: false })
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await parseApiResponse(res);
      alert(`✅ ${studentName} unblocked successfully!\n\n• Login: ${data.loginEmail || student.email || 'Preserved'}\n• Session unblocked: Ready to continue exam.\n• Warnings reset to 0.`);
    } catch (err) {
      console.warn('API unblock fallback to direct database reset:', err);
      try {
        if (db) {
          await updateDoc(doc(db, 'users', studentUid), {
            unusualActivity: false,
            securityLocked: false,
            isBlocked: false,
            loginAttempts: 0
          });
          const att = student.latestAttempt;
          if (att && att.id) {
            await updateDoc(doc(db, 'exam_attempts', att.id), {
              status: 'started',
              warnings: 0,
              lastUnblockedAt: new Date().toISOString()
            });
          }
          alert(`✅ ${studentName} unblocked via direct database reset.`);
        } else {
          throw err;
        }
      } catch (innerErr) {
        alert('Failed to unblock student: ' + (err.message || innerErr.message));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGrantAccess = async (attempt) => {
    setLoading(true);
    const department = getPaperDepartment(attempt.paperId);

    // Find next unused published paper in pool
    const departmentPapers = papers.filter(p => p.department === department && p.status === 'published');
    const studentAttempts = attempts.filter(a => a.studentId === attempt.studentId);
    const attemptedPaperIds = studentAttempts.map(a => a.paperId);
    let unusedPaper = departmentPapers.find(p => !attemptedPaperIds.includes(p.id));
    if (!unusedPaper) {
      // Fallback: reuse the same paper if no other published paper is available
      unusedPaper = papers.find(p => p.id === attempt.paperId);
    }

    if (!unusedPaper) {
      alert(`No papers available under department "${department}" to assign for this student.`);
      setLoading(false);
      return;
    }

    try {
      let token = (user && user.token) || '';
      try {
        if (auth && auth.currentUser) {
          token = await auth.currentUser.getIdToken();
        }
      } catch (e) {
        console.warn("Using default token");
      }

      const res = await fetch(`${API_BASE_URL}/teacher/override`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          studentId: attempt.studentId,
          paperId: unusedPaper.id
        })
      });

      const data = await parseApiResponse(res);

      setReviewingAttempt(null);
      alert(`Access granted successfully! Student has been unblocked with assigned paper: "${data.newPaperTitle || unusedPaper.title}".`);
    } catch (err) {
      console.error("Failed to grant access:", err);
      alert("Failed to grant access: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDenyMalpractice = async (attempt) => {
    if (!window.confirm(`Are you sure you want to permanently mark ${attempt.studentName}'s attempt as a malpractice failure?`)) {
      return;
    }

    setLoading(true);

    try {
      let token = (user && user.token) || '';
      try {
        if (auth && auth.currentUser) {
          token = await auth.currentUser.getIdToken();
        }
      } catch (e) {
        console.warn("Using default token");
      }

      const res = await fetch(`${API_BASE_URL}/teacher/deny`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          studentId: attempt.studentId,
          paperId: attempt.paperId
        })
      });

      await parseApiResponse(res);

      setReviewingAttempt(null);
      alert("Malpractice confirmed. Session permanently closed.");
    } catch (err) {
      console.error("Failed to deny override:", err);
      alert("Failed to confirm malpractice: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleToggleDeviceAdminExemption = async (attempt) => {
    const newStatus = !attempt.deviceAdminBypass;
    const confirmMsg = newStatus
      ? `Allow ${attempt.studentName} to bypass Device Administrator requirement?\n\nRecommended if the student's phone (Vivo, Realme, Xiaomi, Oppo) blocks Device Admin under Android 13+ Restricted Settings.`
      : `Re-enforce Device Administrator requirement for ${attempt.studentName}?`;
    if (!window.confirm(confirmMsg)) return;

    try {
      await updateDoc(doc(db, 'exam_attempts', attempt.id), {
        deviceAdminBypass: newStatus,
        deviceAdminBypassedAt: newStatus ? new Date().toISOString() : null,
        deviceAdminBypassedBy: user?.name || user?.email || 'Teacher'
      });
      alert(`✅ Device Admin requirement ${newStatus ? 'bypassed' : 're-enforced'} for ${attempt.studentName}.`);
    } catch (err) {
      alert('Failed to update Device Admin exemption: ' + err.message);
    }
  };

  const handleClearStudentLogs = async (studentId, paperId) => {
    if (!window.confirm("Are you sure you want to completely clear the exam logs and reset the attempt status for this student? This will delete all their attempts and violations for this subject, allowing them to attempt the exam again from the beginning.")) {
      return;
    }

    setLoading(true);

    try {
      // 1. Directly clear attempts and violations from Firestore
      if (db) {
        const attemptsQuery = query(
          collection(db, 'exam_attempts'),
          where('studentId', '==', studentId),
          where('paperId', '==', paperId)
        );
        const attemptsSnap = await getDocs(attemptsQuery);
        await Promise.all(attemptsSnap.docs.map(d => deleteDoc(d.ref)));

        const violationsQuery = query(
          collection(db, 'violations'),
          where('studentId', '==', studentId),
          where('paperId', '==', paperId)
        );
        const violationsSnap = await getDocs(violationsQuery);
        await Promise.all(violationsSnap.docs.map(d => deleteDoc(d.ref)));
      }

      // 2. Best-effort background API call to backend for audit logging
      try {
        let token = (user && user.token) || '';
        if (auth && auth.currentUser) {
          token = await auth.currentUser.getIdToken();
        }
        if (token && API_BASE_URL) {
          fetch(`${API_BASE_URL}/teacher/clear-student-attempts`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${token}`
            },
            body: JSON.stringify({ studentId, paperId })
          }).catch(e => console.warn('Background clear log audit notify error:', e));
        }
      } catch (e) {
        console.warn('Background notify failed:', e);
      }

      alert("Student logs and attempts cleared successfully! The student can now restart the exam.");
    } catch (err) {
      console.error("Failed to clear student logs:", err);
      alert("Failed to clear student logs: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const getPaperTitle = (paperId) => {
    const paper = papers.find(p => p.id === paperId);
    return paper ? paper.title : 'Unknown Exam';
  };

  const getPaperDepartment = (paperId) => {
    const paper = papers.find(p => p.id === paperId);
    return paper ? paper.department : '';
  };

  const parseTimestampToMs = (val) => {
    if (!val) return 0;
    if (typeof val.toDate === 'function') return val.toDate().getTime();
    if (val.seconds !== undefined) return val.seconds * 1000;
    const time = new Date(val).getTime();
    return isNaN(time) ? 0 : time;
  };

  // Compute grade details for a specific attempt
  const computeGradeDetails = (attempt) => {
    const paperQs = questions.filter(q => q.paperId === attempt.paperId);
    if (paperQs.length === 0) return { score: 0, total: 0, totalQuestions: 0, details: [] };

    let score = 0;
    let totalMarks = 0;
    const answers = attempt.answers || {};
    const details = paperQs.map(q => {
      const qMarks = Number(q.marks) > 0 ? Number(q.marks) : 1;
      totalMarks += qMarks;
      const studentAns = answers[q.id];
      const isCorrect = studentAns !== undefined && studentAns === q.correctOptionIndex;
      if (isCorrect) score += qMarks;

      return {
        questionId: q.id,
        questionText: q.questionText,
        questionImageUrl: q.questionImageUrl,
        options: q.options,
        studentAnswerIdx: studentAns,
        correctAnswerIdx: q.correctOptionIndex,
        marks: qMarks,
        isCorrect
      };
    });

    const round2 = (num) => Math.round((num + Number.EPSILON) * 100) / 100;

    return {
      score: round2(score),
      total: round2(totalMarks),
      totalQuestions: paperQs.length,
      details
    };
  };

  const isSuperAdmin = user?.role === 'superadmin' || 
                       user?.role === 'admin' || 
                       user?.email?.toLowerCase().startsWith('admin') || 
                       user?.email?.toLowerCase().includes('admin') || 
                       user?.email === 'yash.chiplunkar@dnyanshree.edu.in';

  // --- Exam-Centric Grouping Engine ---

  const examGroups = useMemo(() => {
    const cutoff24hMs = Date.now() - (24 * 60 * 60 * 1000);
    const groups = {};

    attempts.forEach(attempt => {
      // 24-hour cutoff
      const attemptTime = parseTimestampToMs(attempt.startedAt || attempt.submittedAt || attempt.updatedAt);
      if (attemptTime && attemptTime < cutoff24hMs) {
        return;
      }

      // Identify Paper and Parent Exam
      const paper = papers.find(p => p.id === attempt.paperId);
      const parentExam = paper?.examId ? exams.find(e => e.id === paper.examId) : null;

      let groupKey;
      let title;
      let subject;
      let department;
      let semester;
      let createdBy;
      let createdById;
      let createdByEmail;
      let examId;
      let duration;

      if (parentExam) {
        groupKey = `exam_${parentExam.id}`;
        examId = parentExam.id;
        title = parentExam.name || parentExam.title || parentExam.subject || 'Examination';
        subject = parentExam.subject || paper?.subject || 'General';
        department = parentExam.department || paper?.department || 'Unassigned';
        semester = parentExam.semester || paper?.semester || '';
        createdBy = parentExam.createdBy || paper?.createdBy || '';
        createdById = parentExam.createdById || paper?.createdById || '';
        createdByEmail = parentExam.createdByEmail || paper?.createdByEmail || '';
        duration = parentExam.duration || paper?.duration || defaultDuration;
      } else if (paper) {
        groupKey = `paper_${paper.id}`;
        examId = paper.id;
        title = paper.title || paper.subject || 'Direct Examination';
        subject = paper.subject || paper.title || 'General';
        department = paper.department || 'Unassigned';
        semester = paper.semester || '';
        createdBy = paper.createdBy || '';
        createdById = paper.createdById || '';
        createdByEmail = paper.createdByEmail || '';
        duration = paper.duration || defaultDuration;
      } else {
        groupKey = `fallback_${attempt.paperId || 'unknown'}`;
        examId = attempt.paperId || 'unknown';
        title = attempt.paperTitle || 'Standalone Examination';
        subject = attempt.subject || 'General';
        department = attempt.department || 'Unassigned';
        semester = attempt.semester || '';
        createdBy = 'Unknown';
        createdById = '';
        createdByEmail = '';
        duration = defaultDuration;
      }

      if (!groups[groupKey]) {
        groups[groupKey] = {
          key: groupKey,
          examId,
          title,
          subject,
          department,
          semester,
          createdBy,
          createdById,
          createdByEmail,
          duration,
          paperIds: new Set(),
          paperSets: new Set(),
          studentsMap: {},
          latestActivityMs: 0
        };
      }

      const group = groups[groupKey];
      if (attempt.paperId) group.paperIds.add(attempt.paperId);
      if (paper?.setName) group.paperSets.add(paper.setName);

      // Track latest activity timestamp in this exam
      if (attemptTime > group.latestActivityMs) {
        group.latestActivityMs = attemptTime;
      }

      // Group student inside this exam
      const prn = String(attempt.prnNumber || attempt.studentPrn || attempt.prn || '').trim();
      const email = String(attempt.studentEmail || attempt.email || '').trim().toLowerCase();
      const sId = String(attempt.studentId || attempt.uid || '').trim();
      const name = String(attempt.studentName || attempt.name || '').trim().toLowerCase();
      const studentKey = (prn && prn !== 'n/a' && prn !== 'null') ? `prn_${prn.toLowerCase()}`
        : ((email && email !== 'n/a' && email.includes('@')) ? `email_${email}`
        : ((sId && sId !== 'n/a') ? `uid_${sId}`
        : ((name && name !== 'student' && name !== 'n/a') ? `name_${name}` : (attempt.id || 'unknown_student'))));

      if (!group.studentsMap[studentKey]) {
        group.studentsMap[studentKey] = {
          studentId: attempt.studentId || studentKey,
          studentName: attempt.studentName,
          attempts: []
        };
      }
      group.studentsMap[studentKey].attempts.push(attempt);
    });

    // Resolve student metadata and compute exam aggregates
    const resolvedGroups = Object.values(groups).map(group => {
      const studentsList = Object.values(group.studentsMap).map(studentGroup => {
        // Sort attempts descending by time
        const sortedAttempts = [...studentGroup.attempts].sort((a, b) => {
          const timeA = parseTimestampToMs(a.submittedAt || a.startedAt || a.updatedAt);
          const timeB = parseTimestampToMs(b.submittedAt || b.startedAt || b.updatedAt);
          return timeB - timeA;
        });

        const latestAttempt = sortedAttempts[0];
        const userProfile = usersMap[studentGroup.studentId] || {};

        const resolvedName = (userProfile.name && userProfile.name !== 'Student')
          ? userProfile.name
          : (latestAttempt.studentName && latestAttempt.studentName !== 'Student')
            ? latestAttempt.studentName
            : (studentGroup.studentName && studentGroup.studentName !== 'Student')
              ? studentGroup.studentName
              : (userProfile.email ? userProfile.email.split('@')[0] : (latestAttempt.studentEmail ? latestAttempt.studentEmail.split('@')[0] : 'Student'));

        const prnNumber = latestAttempt.prnNumber || userProfile.prnNumber || 'N/A';
        const department = userProfile.department || latestAttempt.department || group.department || 'Unassigned';
        const semester = userProfile.semester || latestAttempt.semester || group.semester || 'N/A';
        const currentPaper = papers.find(p => p.id === latestAttempt.paperId);
        const setName = currentPaper?.setName || latestAttempt.setName || 'Set A';

        const totalWarnings = sortedAttempts.reduce((sum, a) => sum + (a.warnings || 0), 0);

        return {
          studentId: studentGroup.studentId,
          studentName: resolvedName,
          prnNumber,
          department,
          semester,
          email: userProfile.email || latestAttempt.studentEmail || '',
          latestAttempt,
          currentPaper,
          setName,
          totalWarnings,
          attempts: sortedAttempts
        };
      });

      // Sort students: active/blocked first, then by name
      studentsList.sort((a, b) => {
        const priority = (s) => {
          if (s.latestAttempt.status === 'blocked_pending_review' || s.latestAttempt.status === 'exited_on_violation') return 1;
          if (s.latestAttempt.status === 'started') return 2;
          if (s.totalWarnings > 0) return 3;
          if (s.latestAttempt.status === 'submitted') return 4;
          return 5;
        };
        const pDiff = priority(a) - priority(b);
        if (pDiff !== 0) return pDiff;
        return a.studentName.localeCompare(b.studentName);
      });

      // Compute statistics for this exam
      let activeCount = 0;
      let submittedCount = 0;
      let actionNeededCount = 0;
      let totalWarnings = 0;
      const setCounts = {};

      studentsList.forEach(s => {
        const st = s.latestAttempt.status;
        if (st === 'started') activeCount++;
        if (st === 'submitted') submittedCount++;
        if (['blocked_pending_review', 'exited_on_violation', 'malpractice_failed'].includes(st) || s.totalWarnings > 0 || Boolean(usersMap[s.studentId]?.unusualActivity)) {
          actionNeededCount++;
        }
        totalWarnings += s.totalWarnings;

        const sSet = s.setName || 'Default Set';
        setCounts[sSet] = (setCounts[sSet] || 0) + 1;
      });

      return {
        ...group,
        paperIds: Array.from(group.paperIds),
        paperSets: Array.from(group.paperSets).sort(),
        papersCount: group.paperIds.size,
        students: studentsList,
        totalStudents: studentsList.length,
        activeCount,
        submittedCount,
        actionNeededCount,
        totalWarnings,
        setCounts,
        hasActiveSession: activeCount > 0 || actionNeededCount > 0
      };
    });

    // Sort exams: active sessions first, then newest activity
    resolvedGroups.sort((a, b) => {
      if (a.hasActiveSession && !b.hasActiveSession) return -1;
      if (!a.hasActiveSession && b.hasActiveSession) return 1;
      return b.latestActivityMs - a.latestActivityMs;
    });

    return resolvedGroups;
  }, [attempts, papers, exams, usersMap, defaultDuration]);

  // Available dropdown options
  const availableDepartments = useMemo(() => {
    const depts = new Set();
    examGroups.forEach(g => {
      if (g.department && g.department !== 'Unassigned') depts.add(g.department);
    });
    return ['All', ...Array.from(depts).sort()];
  }, [examGroups]);

  const availableExams = useMemo(() => {
    return examGroups.map(g => ({
      id: g.examId,
      label: `📋 ${g.title} (${g.department || 'All'})`
    }));
  }, [examGroups]);

  // Filtered Exam Groups based on UI controls
  const filteredExamGroups = useMemo(() => {
    return examGroups.filter(examGroup => {
      // 1. Role scoping
      if (!isSuperAdmin) {
        const matchesTeacher = 
          (examGroup.createdById && examGroup.createdById === user?.uid) ||
          (examGroup.createdByEmail && examGroup.createdByEmail.toLowerCase() === user?.email?.toLowerCase()) ||
          (examGroup.createdBy && examGroup.createdBy.toLowerCase() === user?.name?.toLowerCase()) ||
          examGroup.students.some(s => {
            const p = s.currentPaper;
            return p && (
              (p.createdById && p.createdById === user?.uid) ||
              (p.createdByEmail && p.createdByEmail.toLowerCase() === user?.email?.toLowerCase()) ||
              (p.createdBy && p.createdBy.toLowerCase() === user?.name?.toLowerCase())
            );
          });
        if (!matchesTeacher) return false;
      }

      // 2. Department filter
      if (selectedDepartment !== 'All' && examGroup.department !== selectedDepartment) {
        return false;
      }

      // 3. Status filter
      if (selectedStatus !== 'All') {
        if (selectedStatus === 'in_progress' && examGroup.activeCount === 0) return false;
        if (selectedStatus === 'blocked' && examGroup.actionNeededCount === 0) return false;
        if (selectedStatus === 'submitted' && examGroup.submittedCount === 0) return false;
        if (selectedStatus === 'failed') {
          const hasFailed = examGroup.students.some(s => s.latestAttempt.status === 'malpractice_failed');
          if (!hasFailed) return false;
        }
      }

      // 4. Exam Select filter (dropdown)
      if (selectedExamId !== 'All') {
        const matchesId = examGroup.examId === selectedExamId || examGroup.paperIds.includes(selectedExamId);
        if (!matchesId) return false;
      }

      // 5. Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesExamHeader = 
          examGroup.title.toLowerCase().includes(q) ||
          examGroup.subject.toLowerCase().includes(q) ||
          examGroup.department.toLowerCase().includes(q) ||
          examGroup.createdBy.toLowerCase().includes(q);

        const hasMatchingStudent = examGroup.students.some(s => 
          s.studentName.toLowerCase().includes(q) ||
          (s.prnNumber || '').toLowerCase().includes(q) ||
          (s.email || '').toLowerCase().includes(q)
        );

        if (!matchesExamHeader && !hasMatchingStudent) {
          return false;
        }
      }

      return true;
    }).map(examGroup => {
      // If search query is typed, filter students within the exam as well
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesExamHeader = 
          examGroup.title.toLowerCase().includes(q) ||
          examGroup.subject.toLowerCase().includes(q) ||
          examGroup.department.toLowerCase().includes(q) ||
          examGroup.createdBy.toLowerCase().includes(q);

        // If exam header itself matched, show all students in that exam
        if (matchesExamHeader) return examGroup;

        // Otherwise filter down to only the matching students
        const filteredStudents = examGroup.students.filter(s =>
          s.studentName.toLowerCase().includes(q) ||
          (s.prnNumber || '').toLowerCase().includes(q) ||
          (s.email || '').toLowerCase().includes(q)
        );
        return {
          ...examGroup,
          students: filteredStudents
        };
      }
      return examGroup;
    });
  }, [examGroups, isSuperAdmin, user, selectedDepartment, selectedStatus, selectedExamId, searchQuery]);

  // Global aggregate stats across filtered exams
  const globalStats = useMemo(() => {
    let totalActive = 0;
    let totalSubmitted = 0;
    let totalActionNeeded = 0;
    let totalStudents = 0;

    filteredExamGroups.forEach(g => {
      totalActive += g.activeCount;
      totalSubmitted += g.submittedCount;
      totalActionNeeded += g.actionNeededCount;
      totalStudents += g.totalStudents;
    });

    return {
      totalExamsCount: filteredExamGroups.length,
      totalActive,
      totalSubmitted,
      totalActionNeeded,
      totalStudents
    };
  }, [filteredExamGroups]);

  // --- Expand / Collapse Helpers ---

  const toggleExam = (key, defaultExpanded) => {
    setExpandedExamKeys(prev => {
      const current = prev[key] ?? defaultExpanded;
      return { ...prev, [key]: !current };
    });
  };

  const handleExpandAll = () => {
    const all = {};
    filteredExamGroups.forEach(g => { all[g.key] = true; });
    setExpandedExamKeys(all);
  };

  const handleCollapseAll = () => {
    const none = {};
    filteredExamGroups.forEach(g => { none[g.key] = false; });
    setExpandedExamKeys(none);
  };

  // --- CSV Export Handlers ---

  const handleExportAllCSV = () => {
    const allRows = [];
    filteredExamGroups.forEach(group => {
      group.students.forEach(student => {
        const latestAttempt = student.latestAttempt;
        const statusStr = latestAttempt.status.toUpperCase();
        let scoreStr = 'N/A';
        if (latestAttempt.status === 'submitted') {
          const stats = computeGradeDetails(latestAttempt);
          scoreStr = `${stats.score} of ${stats.total}`;
        }
        const latestDateStr = latestAttempt.submittedAt || latestAttempt.startedAt;
        const dateStr = latestDateStr ? new Date(latestDateStr).toLocaleString().replace(/,/g, '') : 'N/A';

        allRows.push([
          `"${(student.prnNumber || 'N/A').replace(/"/g, '""')}"`,
          `"${student.studentName.replace(/"/g, '""')}"`,
          `"${(student.department || 'N/A').replace(/"/g, '""')}"`,
          `"${(student.semester || 'N/A').replace(/"/g, '""')}"`,
          `"${group.title.replace(/"/g, '""')}"`,
          `"${(student.setName || 'N/A').replace(/"/g, '""')}"`,
          student.totalWarnings,
          `"${statusStr}"`,
          `"${scoreStr}"`,
          `"${dateStr}"`
        ]);
      });
    });

    if (allRows.length === 0) {
      alert("No student attempts available to export.");
      return;
    }

    const headers = ["PRN Number", "Student Name", "Department", "Semester", "Exam Title", "Paper Set", "Warnings", "Status", "Score", "Date"];
    const csvContent = [headers.join(","), ...allRows.map(e => e.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Proctored_Live_All_Exams_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleExportSingleExamCSV = (examGroup) => {
    if (!examGroup.students || examGroup.students.length === 0) {
      alert(`No student attempts recorded for ${examGroup.title}.`);
      return;
    }

    const headers = ["PRN Number", "Student Name", "Department", "Semester", "Paper Set", "Warnings", "Status", "Score", "Date"];
    const rows = examGroup.students.map(student => {
      const latestAttempt = student.latestAttempt;
      const statusStr = latestAttempt.status.toUpperCase();
      let scoreStr = 'N/A';
      if (latestAttempt.status === 'submitted') {
        const stats = computeGradeDetails(latestAttempt);
        scoreStr = `${stats.score} of ${stats.total}`;
      }
      const latestDateStr = latestAttempt.submittedAt || latestAttempt.startedAt;
      const dateStr = latestDateStr ? new Date(latestDateStr).toLocaleString().replace(/,/g, '') : 'N/A';

      return [
        `"${(student.prnNumber || 'N/A').replace(/"/g, '""')}"`,
        `"${student.studentName.replace(/"/g, '""')}"`,
        `"${(student.department || 'N/A').replace(/"/g, '""')}"`,
        `"${(student.semester || 'N/A').replace(/"/g, '""')}"`,
        `"${(student.setName || 'N/A').replace(/"/g, '""')}"`,
        student.totalWarnings,
        `"${statusStr}"`,
        `"${scoreStr}"`,
        `"${dateStr}"`
      ];
    });

    const csvContent = [headers.join(","), ...rows.map(e => e.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    const safeTitle = (examGroup.title || 'Exam').replace(/[^a-zA-Z0-9_-]/g, '_');
    link.setAttribute("download", `${safeTitle}_LiveResults_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // --- Render ---

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', textAlign: 'left' }}>
      
      {!selectedAttempt ? (
        <div>
          {/* Header Bar */}
          <div className="flex-between" style={{ marginBottom: '1.5rem', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <h2 className="gradient-text" style={{ fontSize: '2rem', margin: 0 }}>Proctored Live Monitor</h2>
                <span className="badge badge-info" style={{ fontSize: '0.75rem', fontWeight: 700 }}>
                  ⏱️ Live Window: Last 24 Hours
                </span>
                <span className="badge" style={{ background: 'rgba(99, 102, 241, 0.15)', color: '#818cf8', fontSize: '0.75rem', fontWeight: 700 }}>
                  📂 Grouped by Examination
                </span>
              </div>
              <p style={{ color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
                Real-time examination supervision. Active sessions with ongoing student attempts are pinned and expanded automatically.
              </p>
            </div>
            
            <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <button className="btn btn-secondary" onClick={handleExpandAll} style={{ fontSize: '0.8rem' }} title="Expand all exam session groups">
                📂 Expand All
              </button>
              <button className="btn btn-secondary" onClick={handleCollapseAll} style={{ fontSize: '0.8rem' }} title="Collapse all exam session groups">
                📁 Collapse All
              </button>
              <button className="btn btn-primary" onClick={handleExportAllCSV} style={{ fontSize: '0.8rem' }}>
                📥 Export All (CSV)
              </button>
            </div>
          </div>

          {/* Quick Metrics Bar */}
          <div className="grid-cols-1-3" style={{ marginBottom: '1.75rem', gap: '1rem' }}>
            <div className="glass-card" style={{ padding: '1rem 1.25rem' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Ongoing Sessions</span>
              <p style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0.2rem 0 0', color: 'var(--text-primary)' }}>
                {globalStats.totalExamsCount} <span style={{ fontSize: '0.9rem', fontWeight: 500, color: 'var(--text-muted)' }}>Exams</span>
              </p>
            </div>

            <div className="glass-card" style={{ padding: '1rem 1.25rem' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Currently Writing</span>
              <p style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0.2rem 0 0', color: '#10b981', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                {globalStats.totalActive > 0 && <span className="live-pulse-dot" style={{ width: '10px', height: '10px' }} />}
                {globalStats.totalActive} <span style={{ fontSize: '0.9rem', fontWeight: 500, color: 'var(--text-muted)' }}>Students Active</span>
              </p>
            </div>

            <div className="glass-card" style={{ padding: '1rem 1.25rem', borderColor: globalStats.totalActionNeeded > 0 ? 'rgba(239, 68, 68, 0.4)' : 'var(--border-color)' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Proctoring Alerts / Blocked</span>
              <p style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0.2rem 0 0', color: globalStats.totalActionNeeded > 0 ? '#ef4444' : '#10b981' }}>
                {globalStats.totalActionNeeded} <span style={{ fontSize: '0.9rem', fontWeight: 500, color: 'var(--text-muted)' }}>Action Needed</span>
              </p>
            </div>

            <div className="glass-card" style={{ padding: '1rem 1.25rem' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Submissions Recorded</span>
              <p style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0.2rem 0 0', color: '#6366f1' }}>
                {globalStats.totalSubmitted} <span style={{ fontSize: '0.9rem', fontWeight: 500, color: 'var(--text-muted)' }}>of {globalStats.totalStudents} total</span>
              </p>
            </div>
          </div>

          {/* Search and Filters Bar */}
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1.75rem', alignItems: 'center' }}>
            <input 
              type="text" 
              className="input-field" 
              placeholder="🔍 Search student, PRN, exam, teacher..." 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ maxWidth: '280px', flex: '1 1 220px' }}
            />
            {/* Exam / Subject Filter */}
            <select
              className="input-field"
              value={selectedExamId}
              onChange={(e) => setSelectedExamId(e.target.value)}
              style={{ maxWidth: '280px' }}
            >
              <option value="All">All Exams ({availableExams.length})</option>
              {availableExams.map(ex => (
                <option key={ex.id} value={ex.id}>
                  {ex.label}
                </option>
              ))}
            </select>
            {/* Department filter */}
            <select 
              className="input-field" 
              value={selectedDepartment} 
              onChange={(e) => setSelectedDepartment(e.target.value)}
              style={{ maxWidth: '180px' }}
            >
              {availableDepartments.map(sub => (
                <option key={sub} value={sub}>{sub === 'All' ? 'All Departments' : sub}</option>
              ))}
            </select>
            {/* Status filter */}
            <select 
              className="input-field" 
              value={selectedStatus} 
              onChange={(e) => setSelectedStatus(e.target.value)}
              style={{ maxWidth: '170px' }}
            >
              <option value="All">All Statuses</option>
              <option value="in_progress">Active (In Exam)</option>
              <option value="blocked">Action Needed / Blocked</option>
              <option value="submitted">Submitted</option>
              <option value="failed">Malpractice Fail</option>
            </select>

            {(searchQuery || selectedDepartment !== 'All' || selectedStatus !== 'All' || selectedExamId !== 'All') && (
              <button 
                className="btn btn-secondary"
                style={{ padding: '0.4rem 0.75rem', fontSize: '0.75rem' }}
                onClick={() => {
                  setSearchQuery('');
                  setSelectedDepartment('All');
                  setSelectedStatus('All');
                  setSelectedExamId('All');
                }}
              >
                ✕ Reset Filters
              </button>
            )}
          </div>

          {loading ? (
            <p>Loading session logs...</p>
          ) : filteredExamGroups.length === 0 ? (
            <div className="glass-card" style={{ padding: '3.5rem', textAlign: 'center' }}>
              <p style={{ color: 'var(--text-secondary)', fontSize: '1.1rem' }}>
                No active exam sessions or student attempts match your criteria.
              </p>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginTop: '0.5rem' }}>
                Live Monitor captures student attempts from the last 24 hours. Historical examinations can be viewed in <strong>Exam History</strong>.
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              {filteredExamGroups.map((examGroup) => {
                // Auto-expand if active session is ongoing or search query is present, unless toggled manually
                const defaultExpanded = searchQuery.trim().length > 0 || examGroup.hasActiveSession;
                const isExpanded = Boolean(expandedExamKeys[examGroup.key] ?? defaultExpanded);

                // Per-Exam set filter
                const currentSetFilter = setFiltersByExam[examGroup.key] || 'All';
                const displayedStudents = currentSetFilter === 'All'
                  ? examGroup.students
                  : examGroup.students.filter(s => s.setName === currentSetFilter);

                const hasCriticalAlerts = examGroup.actionNeededCount > 0;
                const borderAccent = hasCriticalAlerts 
                  ? '3px solid #ef4444' 
                  : (examGroup.activeCount > 0 ? '3px solid #10b981' : '3px solid rgba(99, 102, 241, 0.5)');

                return (
                  <div 
                    key={examGroup.key}
                    className="glass-card" 
                    style={{ 
                      padding: 0,
                      overflow: 'hidden',
                      border: hasCriticalAlerts ? '1px solid rgba(239, 68, 68, 0.4)' : '1px solid var(--border-color)',
                      borderLeft: borderAccent,
                      transition: 'all 0.2s ease-in-out',
                      background: hasCriticalAlerts ? 'rgba(239, 68, 68, 0.02)' : 'rgba(255, 255, 255, 0.01)'
                    }}
                  >
                    {/* Exam Group Header (Clickable Accordion) */}
                    <div 
                      className="flex-between"
                      style={{ 
                        padding: '1.25rem 1.5rem',
                        cursor: 'pointer',
                        background: examGroup.hasActiveSession ? 'rgba(99, 102, 241, 0.03)' : 'transparent',
                        borderBottom: isExpanded ? '1px solid var(--border-color)' : 'none',
                        flexWrap: 'wrap',
                        gap: '1rem'
                      }}
                      onClick={() => toggleExam(examGroup.key, defaultExpanded)}
                    >
                      {/* Left: Exam Info */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flex: '1 1 320px' }}>
                        {examGroup.activeCount > 0 ? (
                          <span className="live-pulse-dot" title="Exam is actively being taken right now" style={{ width: '12px', height: '12px', flexShrink: 0 }} />
                        ) : (
                          <span style={{ fontSize: '1.35rem', flexShrink: 0 }}>📋</span>
                        )}

                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                            <h3 style={{ fontSize: '1.25rem', fontWeight: 600, margin: 0, color: 'var(--text-primary)' }}>
                              {examGroup.title}
                            </h3>
                            {examGroup.department && (
                              <span className="badge badge-info" style={{ fontSize: '0.75rem' }}>
                                {examGroup.department}
                              </span>
                            )}
                            {examGroup.semester && examGroup.semester !== 'N/A' && (
                              <span className="badge" style={{ background: 'rgba(255,255,255,0.08)', fontSize: '0.75rem' }}>
                                Sem {examGroup.semester}
                              </span>
                            )}
                            {examGroup.subject && examGroup.subject !== examGroup.title && (
                              <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                                ({examGroup.subject})
                              </span>
                            )}
                          </div>

                          <p style={{ margin: '0.35rem 0 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                            👨‍🏫 Faculty: <strong>{examGroup.createdBy || 'Exam Controller'}</strong>
                            {examGroup.duration > 0 && <span> • ⏱️ {examGroup.duration} Mins</span>}
                            {examGroup.paperSets.length > 1 && (
                              <span> • 📑 {examGroup.paperSets.length} Sets ({examGroup.paperSets.join(', ')})</span>
                            )}
                          </p>
                        </div>
                      </div>

                      {/* Right: Metrics & Expand Indicator */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                        {examGroup.activeCount > 0 && (
                          <span className="badge badge-success" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                            <span className="live-pulse-dot" style={{ width: '7px', height: '7px' }} />
                            {examGroup.activeCount} Active
                          </span>
                        )}
                        {examGroup.actionNeededCount > 0 && (
                          <span className="badge badge-danger" style={{ fontWeight: 700 }}>
                            🚨 {examGroup.actionNeededCount} Action Needed
                          </span>
                        )}
                        <span className="badge badge-info">
                          ✓ {examGroup.submittedCount} Submitted
                        </span>
                        {examGroup.totalWarnings > 0 && (
                          <span className="badge badge-warning">
                            ⚠️ {examGroup.totalWarnings} Warnings
                          </span>
                        )}
                        <span className="badge" style={{ background: 'rgba(255,255,255,0.06)', fontWeight: 600 }}>
                          👥 {examGroup.totalStudents} Students
                        </span>

                        <span 
                          style={{ 
                            fontSize: '1.1rem', 
                            marginLeft: '0.25rem',
                            transition: 'transform 0.2s ease', 
                            transform: isExpanded ? 'rotate(180deg)' : 'rotate(0)' 
                          }}
                        >
                          ▼
                        </span>
                      </div>
                    </div>

                    {/* Expanded Exam Section: Student List & Controls */}
                    {isExpanded && (
                      <div style={{ padding: '1.25rem 1.5rem', background: 'rgba(0, 0, 0, 0.12)' }}>
                        {/* Sub-header with Paper Set Filter and Per-Exam CSV Export */}
                        <div className="flex-between" style={{ marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
                          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                            {examGroup.paperSets.length > 1 && (
                              <>
                                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginRight: '0.25rem' }}>
                                  Paper Sets:
                                </span>
                                <button 
                                  className={`btn ${currentSetFilter === 'All' ? 'btn-primary' : 'btn-secondary'}`}
                                  style={{ padding: '0.2rem 0.65rem', fontSize: '0.75rem' }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSetFiltersByExam(prev => ({ ...prev, [examGroup.key]: 'All' }));
                                  }}
                                >
                                  All Sets ({examGroup.totalStudents})
                                </button>
                                {examGroup.paperSets.map(sName => (
                                  <button
                                    key={sName}
                                    className={`btn ${currentSetFilter === sName ? 'btn-primary' : 'btn-secondary'}`}
                                    style={{ padding: '0.2rem 0.65rem', fontSize: '0.75rem' }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSetFiltersByExam(prev => ({ ...prev, [examGroup.key]: sName }));
                                    }}
                                  >
                                    {sName} ({examGroup.setCounts[sName] || 0})
                                  </button>
                                ))}
                              </>
                            )}
                          </div>

                          <button 
                            className="btn btn-secondary"
                            style={{ padding: '0.3rem 0.75rem', fontSize: '0.75rem' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleExportSingleExamCSV(examGroup);
                            }}
                          >
                            📥 Export Exam CSV
                          </button>
                        </div>

                        {/* List of Participating Students */}
                        {displayedStudents.length === 0 ? (
                          <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', fontStyle: 'italic', margin: '0.5rem 0' }}>
                            No students found matching the selected paper set filter.
                          </p>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                            {displayedStudents.map((student) => {
                              const isStudentExpanded = expandedStudentId === `${examGroup.key}_${student.studentId}`;
                              const latestAtt = student.latestAttempt;
                              const isLatestFlagged = latestAtt.warnings > 0 || 
                                                      latestAtt.status === 'blocked_pending_review' || 
                                                      latestAtt.status === 'malpractice_failed' ||
                                                      latestAtt.status === 'exited_on_violation';

                              const paperQuestions = questions.filter(q => q.paperId === latestAtt.paperId);
                              const answeredCount = Object.keys(latestAtt.answers || {}).length;
                              const totalQs = paperQuestions.length;
                              const progressPercent = totalQs > 0 ? Math.round((answeredCount / totalQs) * 100) : 0;
                              const isBlockedOrWarned = latestAtt.status === 'blocked_pending_review' || 
                                                        latestAtt.status === 'exited_on_violation' || 
                                                        latestAtt.status === 'malpractice_failed' || 
                                                        student.totalWarnings > 0 || 
                                                        Boolean(usersMap[student.studentId]?.unusualActivity);

                              return (
                                <div 
                                  key={student.studentId}
                                  className="glass-card" 
                                  style={{ 
                                    padding: '1.1rem 1.35rem',
                                    border: isLatestFlagged ? '1px solid rgba(239, 68, 68, 0.4)' : '1px solid var(--border-color)',
                                    background: isLatestFlagged ? 'rgba(239, 68, 68, 0.03)' : 'rgba(255, 255, 255, 0.02)',
                                    transition: 'all 0.2s ease'
                                  }}
                                >
                                  {/* Student Row Main Content */}
                                  <div 
                                    className="flex-between" 
                                    style={{ cursor: 'pointer', flexWrap: 'wrap', gap: '0.75rem' }}
                                    onClick={() => setExpandedStudentId(isStudentExpanded ? null : `${examGroup.key}_${student.studentId}`)}
                                  >
                                    {/* Left: Identity & Telemetry */}
                                    <div style={{ flex: '1 1 320px' }}>
                                      <div className="flex-row" style={{ marginBottom: '0.35rem', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                        {latestAtt.status === 'started' && (
                                          <span className="live-pulse-dot" title="Student is currently active inside exam" style={{ marginRight: '0.2rem' }} />
                                        )}
                                        <h4 style={{ fontSize: '1.1rem', fontWeight: 600, margin: 0 }}>
                                          {student.studentName}
                                        </h4>
                                        
                                        {student.prnNumber && student.prnNumber !== 'N/A' && (
                                          <span className="badge" style={{ background: 'rgba(99, 102, 241, 0.15)', color: '#818cf8', border: '1px solid rgba(99, 102, 241, 0.3)', fontSize: '0.72rem', fontWeight: 600 }}>
                                            PRN: {student.prnNumber}
                                          </span>
                                        )}

                                        {student.setName && (
                                          <span className="badge badge-info" style={{ fontSize: '0.72rem', fontWeight: 600 }}>
                                            {student.setName}
                                          </span>
                                        )}

                                        <span className={`badge ${
                                          latestAtt.status === 'submitted' ? 'badge-success' : 
                                          latestAtt.status === 'blocked_pending_review' ? 'badge-danger' : 
                                          latestAtt.status === 'malpractice_failed' ? 'badge-danger' : 
                                          latestAtt.status === 'started' ? 'badge-success' : 'badge-warning'
                                        }`}>
                                          {latestAtt.status === 'blocked_pending_review' ? 'Blocked' :
                                           latestAtt.status === 'malpractice_failed' ? 'Malpractice Fail' :
                                           latestAtt.status === 'started' ? 'Active' :
                                           latestAtt.status === 'terminated_reassigned' ? 'Reassigned' :
                                           latestAtt.status === 'exited_on_violation' ? 'Violation Locked Out' :
                                           latestAtt.status}
                                        </span>

                                        {/* Heartbeat & Network Monitor */}
                                        {latestAtt.status === 'started' && (() => {
                                          const lastBeatMs = parseTimestampToMs(latestAtt.lastHeartbeatAt);
                                          const isBeatStale = lastBeatMs > 0 && (Date.now() - lastBeatMs) > 35000;
                                          const pendingCount = latestAtt.pendingSyncCount || 0;
                                          const latency = latestAtt.latencyMs;

                                          if (isBeatStale) {
                                            return (
                                              <span className="badge" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.3)', fontSize: '0.72rem', fontWeight: 600 }}>
                                                📡 Network Lost ({Math.round((Date.now() - lastBeatMs) / 1000)}s)
                                              </span>
                                            );
                                          }
                                          if (pendingCount > 0) {
                                            return (
                                              <span className="badge" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.3)', fontSize: '0.72rem', fontWeight: 600 }}>
                                                ☁️ {pendingCount} syncing
                                              </span>
                                            );
                                          }
                                          if (latency !== undefined && latency > 0) {
                                            return (
                                              <span className="badge" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', fontSize: '0.72rem', fontWeight: 600 }}>
                                                📶 {latency}ms
                                              </span>
                                            );
                                          }
                                          return null;
                                        })()}
                                      </div>

                                      {/* Student Details & Live Progress Bar */}
                                      <div>
                                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.82rem', margin: '0.2rem 0' }}>
                                          {student.department}
                                          {student.semester && student.semester !== 'N/A' && <span> • Sem {student.semester}</span>}
                                          {student.email && <span> • {student.email}</span>}
                                        </p>

                                        {latestAtt.status === 'started' && (
                                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '0.4rem', flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--primary, #6366f1)' }}>
                                              📝 {answeredCount} / {totalQs} Answered ({progressPercent}%)
                                            </span>
                                            <div style={{ width: '90px', height: '6px', background: 'rgba(255,255,255,0.1)', borderRadius: '3px', overflow: 'hidden' }}>
                                              <div style={{ width: `${progressPercent}%`, height: '100%', background: '#10b981', transition: 'width 0.3s ease' }} />
                                            </div>
                                            {latestAtt.elapsedTime > 0 && (
                                              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                                ⏱️ {Math.round(latestAtt.elapsedTime / 60)}m elapsed
                                              </span>
                                            )}
                                          </div>
                                        )}

                                        {isBlockedOrWarned && (
                                          <p style={{ fontSize: '0.78rem', color: '#f87171', marginTop: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                            <span>⚠️</span>
                                            <span>
                                              {usersMap[student.studentId]?.unusualActivity ? 'Account flagged with Unusual Activity. ' : ''}
                                              {latestAtt.lastWarningReason || latestAtt.exitReason || 'App background / window exit detected.'}
                                            </span>
                                          </p>
                                        )}
                                      </div>
                                    </div>

                                    {/* Right: Actions & Warning Counters */}
                                    <div className="flex-row" style={{ alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                                      {/* Quick Unblock button */}
                                      {(latestAtt.status === 'blocked_pending_review' || 
                                        latestAtt.status === 'exited_on_violation' || 
                                        latestAtt.status === 'malpractice_failed' || 
                                        student.totalWarnings > 0 || 
                                        usersMap[student.studentId]?.unusualActivity) && (
                                        <button
                                          className="btn btn-warning"
                                          style={{
                                            padding: '0.3rem 0.65rem',
                                            fontSize: '0.75rem',
                                            fontWeight: 600,
                                            background: '#f59e0b',
                                            color: '#111827',
                                            border: 'none',
                                            borderRadius: '6px',
                                            cursor: 'pointer',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '0.3rem'
                                          }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleQuickUnblockStudent(student);
                                          }}
                                          disabled={loading}
                                          title="Instantly unblock student and clear lockout/warnings"
                                        >
                                          ⚡ Quick Unblock
                                        </button>
                                      )}

                                      {/* Warning Dots Tally */}
                                      <div className="warning-dot-container" style={{ marginRight: '0.35rem' }} title={`Warnings tally: ${student.totalWarnings} of 3`}>
                                        <span className={`warning-dot ${student.totalWarnings >= 1 ? 'active' : 'inactive'}`} />
                                        <span className={`warning-dot ${student.totalWarnings >= 2 ? 'active' : 'inactive'}`} />
                                        <span className={`warning-dot ${student.totalWarnings >= 3 ? 'active' : 'inactive'}`} />
                                      </div>

                                      {student.totalWarnings > 0 ? (
                                        <span className={`badge ${isLatestFlagged ? 'badge-danger' : 'badge-warning'}`} style={{ fontSize: '0.75rem' }}>
                                          ⚠️ {student.totalWarnings} Warnings
                                        </span>
                                      ) : (
                                        <span className="badge badge-success" style={{ fontSize: '0.75rem' }}>
                                          🛡️ Secure
                                        </span>
                                      )}

                                      {/* Primary Action Button */}
                                      {latestAtt.status === 'submitted' ? (
                                        <button 
                                          className="btn btn-primary" 
                                          style={{ padding: '0.35rem 0.85rem', fontSize: '0.78rem' }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setSelectedAttempt(latestAtt);
                                          }}
                                        >
                                          Grade Answers
                                        </button>
                                      ) : latestAtt.status === 'blocked_pending_review' ? (
                                        <button 
                                          className="btn btn-danger pulse-primary" 
                                          style={{ padding: '0.35rem 0.85rem', fontSize: '0.78rem' }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setReviewingAttempt(latestAtt);
                                          }}
                                        >
                                          Review Blocked
                                        </button>
                                      ) : null}

                                      <span style={{ fontSize: '1.1rem', transition: 'transform 0.2s', transform: isStudentExpanded ? 'rotate(180deg)' : 'rotate(0)' }}>
                                        ▼
                                      </span>
                                    </div>
                                  </div>

                                  {/* Expandable Student Attempt History & Deep Controls */}
                                  {isStudentExpanded && (
                                    <div style={{
                                      marginTop: '1.25rem',
                                      paddingTop: '1.25rem',
                                      borderTop: '1px solid var(--border-color)',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: '0.75rem'
                                    }}>
                                      <div className="flex-between" style={{ marginBottom: '0.35rem', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                                        <h5 style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-secondary)', margin: 0 }}>
                                          Timeline History ({student.attempts.length} {student.attempts.length === 1 ? 'Attempt' : 'Attempts'})
                                        </h5>
                                        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                                          <button
                                            className="btn btn-secondary"
                                            style={{ 
                                              padding: '0.3rem 0.65rem', 
                                              fontSize: '0.72rem', 
                                              borderColor: 'rgba(239, 68, 68, 0.4)', 
                                              color: '#fca5a5',
                                              background: 'rgba(239, 68, 68, 0.05)'
                                            }}
                                            onClick={() => handleClearStudentLogs(student.studentId, latestAtt.paperId)}
                                            disabled={loading}
                                            title="Reset all attempts and violations for this subject so student can restart cleanly"
                                          >
                                            🧹 Clear Logs / Reset Exam
                                          </button>
                                        </div>
                                      </div>
                                      
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                                        {student.attempts.map((attempt, index) => {
                                          const aIdx = student.attempts.length - index;
                                          return (
                                            <div key={attempt.id} className="flex-between" style={{
                                              padding: '0.85rem 1rem',
                                              background: 'rgba(0,0,0,0.18)',
                                              borderRadius: '8px',
                                              border: '1px solid var(--border-color)',
                                              flexWrap: 'wrap',
                                              gap: '0.5rem'
                                            }}>
                                              <div>
                                                <p style={{ fontWeight: 500, fontSize: '0.88rem', margin: 0 }}>
                                                  Attempt #{aIdx}: {getPaperTitle(attempt.paperId)}
                                                </p>
                                                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.2rem', margin: 0 }}>
                                                  Warnings: <strong style={{ color: attempt.warnings > 0 ? '#ef4444' : 'inherit' }}>{attempt.warnings}</strong> | 
                                                  Elapsed Time: {Math.round(attempt.elapsedTime / 60)} mins | 
                                                  Status: <span style={{ fontWeight: 500 }}>{attempt.status}</span>
                                                  {attempt.deviceAdminBypass && (
                                                    <span className="badge badge-warning" style={{ marginLeft: '0.4rem', fontSize: '0.65rem' }}>🔓 Admin Exempt</span>
                                                  )}
                                                </p>
                                              </div>

                                              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                                                {attempt.status !== 'submitted' && attempt.status !== 'malpractice_failed' && (
                                                  <button
                                                    className="btn btn-secondary"
                                                    style={{ padding: '0.3rem 0.6rem', fontSize: '0.72rem' }}
                                                    onClick={() => handleToggleDeviceAdminExemption(attempt)}
                                                    title={attempt.deviceAdminBypass ? 'Device Admin is bypassed. Click to re-enforce.' : 'Bypass Device Admin requirement for this student if phone restricts activation'}
                                                  >
                                                    {attempt.deviceAdminBypass ? '🔒 Enforce Admin' : '🔓 Bypass Admin'}
                                                  </button>
                                                )}
                                                {attempt.status === 'submitted' ? (
                                                  <button 
                                                    className="btn btn-primary" 
                                                    style={{ padding: '0.35rem 0.8rem', fontSize: '0.75rem' }}
                                                    onClick={() => setSelectedAttempt(attempt)}
                                                  >
                                                    Grade Answers
                                                  </button>
                                                ) : attempt.status === 'blocked_pending_review' ? (
                                                  <button 
                                                    className="btn btn-danger pulse-primary" 
                                                    style={{ padding: '0.35rem 0.8rem', fontSize: '0.75rem' }}
                                                    onClick={() => setReviewingAttempt(attempt)}
                                                  >
                                                    Review Blocked
                                                  </button>
                                                ) : (
                                                  <span className="badge badge-info" style={{ fontSize: '0.72rem', textTransform: 'uppercase' }}>
                                                    {attempt.status}
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        
        /* Detailed Grading & Answer Comparison View */
        <div>
          <div className="flex-between" style={{ marginBottom: '2rem' }}>
            <button className="btn btn-secondary" onClick={() => setSelectedAttempt(null)}>
              ⬅️ Back to Logs List
            </button>
            <div className="flex-row">
              <span className="badge badge-info" style={{ fontSize: '0.9rem' }}>
                Student: {selectedAttempt.studentName}
              </span>
            </div>
          </div>

          {/* Grading Stats Summary */}
          {(() => {
            const stats = computeGradeDetails(selectedAttempt);
            const scorePercent = stats.total > 0 ? ((stats.score / stats.total) * 100).toFixed(1) : 0;
            const activeDepartment = getPaperDepartment(selectedAttempt.paperId);
            const allStudentAttempts = attempts.filter(a => a.studentId === selectedAttempt.studentId && getPaperDepartment(a.paperId) === activeDepartment);
            const totalWarnings = allStudentAttempts.reduce((sum, a) => sum + (a.warnings || 0), 0);
            const paperObj = papers.find(p => p.id === selectedAttempt.paperId);
            const passPercentage = Number(paperObj?.passingPercentage) > 0 ? Number(paperObj.passingPercentage) : 40;
            
            return (
              <div>
                <div className="grid-cols-1-3" style={{ marginBottom: '2rem' }}>
                  <div className="glass-card">
                    <h3 style={{ fontSize: '1.1rem', color: 'var(--text-secondary)' }}>Calculated Score</h3>
                    <p style={{ fontSize: '2.5rem', fontWeight: 700, marginTop: '0.5rem', color: 'var(--primary)' }}>
                      {stats.score} / {stats.total}
                    </p>
                    <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                      Score: {scorePercent}% ({stats.totalQuestions} Questions)
                    </p>
                  </div>

                  <div className="glass-card" style={{ 
                    borderColor: totalWarnings > 0 ? 'rgba(239, 68, 68, 0.4)' : 'var(--border-color)'
                  }}>
                    <h3 style={{ fontSize: '1.1rem', color: 'var(--text-secondary)' }}>Proctoring Telemetry</h3>
                    <p style={{ 
                      fontSize: '2.5rem', 
                      fontWeight: 700, 
                      marginTop: '0.5rem',
                      color: totalWarnings > 0 ? '#ef4444' : '#10b981'
                    }}>
                      {totalWarnings} <span style={{ fontSize: '1rem', fontWeight: 500, color: 'var(--text-secondary)' }}>Warnings (Session Total)</span>
                    </p>
                    <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                      {totalWarnings > 0 ? `⚠️ App focus lost ${totalWarnings} times during this session.` : '🛡️ No security violations across all attempts.'}
                    </p>
                  </div>

                  <div className="glass-card">
                    <h3 style={{ fontSize: '1.1rem', color: 'var(--text-secondary)' }}>Session Result</h3>
                    {(() => {
                      const isMalpractice = selectedAttempt.status === 'malpractice_failed';
                      const isPassed = !isMalpractice && Number(scorePercent) >= passPercentage;
                      const resultLabel = isMalpractice ? 'MALPRACTICE FAIL' : (isPassed ? 'PASSED' : 'FAILED');
                      const resultColor = (isMalpractice || !isPassed) ? '#ef4444' : '#10b981';

                      return (
                        <p style={{ 
                          fontSize: '2.2rem', 
                          fontWeight: 700, 
                          marginTop: '0.8rem',
                          color: resultColor
                        }}>
                          {resultLabel}
                        </p>
                      );
                    })()}
                    <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                      Final grading decision (Pass mark: {passPercentage}%)
                    </p>
                  </div>
                </div>

                <h3 style={{ fontSize: '1.25rem', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
                  Question-by-Question Answers Comparison
                </h3>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                  {stats.details.map((item, idx) => (
                    <div 
                      key={item.questionId} 
                      className="glass-card" 
                      style={{ 
                        borderLeft: item.isCorrect ? '4px solid #10b981' : '4px solid #ef4444',
                        padding: '1.5rem'
                      }}
                    >
                      <div className="flex-between" style={{ marginBottom: '1rem' }}>
                        <span className="badge badge-info">Question {idx + 1} ({item.marks} {item.marks === 1 ? 'Mark' : 'Marks'})</span>
                        <span className={`badge ${item.isCorrect ? 'badge-success' : 'badge-danger'}`}>
                          {item.isCorrect ? `Correct (+${item.marks} Marks)` : 'Incorrect (0 Marks)'}
                        </span>
                      </div>

                      <p style={{ fontWeight: 500, fontSize: '1.1rem', marginBottom: '1rem' }}>
                        {item.questionText}
                      </p>

                      {item.questionImageUrl && (
                        <img 
                          src={item.questionImageUrl} 
                          alt="Question Diagram" 
                          style={{ 
                            maxHeight: '200px', 
                            borderRadius: '8px', 
                            marginBottom: '1rem', 
                            border: '1px solid var(--border-color)',
                            display: 'block'
                          }} 
                        />
                      )}

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem', marginTop: '1rem' }}>
                        {item.options.map((opt, oIdx) => {
                          const isStudentSelected = item.studentAnswerIdx === oIdx;
                          const isCorrectChoice = item.correctAnswerIdx === oIdx;
                          
                          let bgStyle = 'rgba(0, 0, 0, 0.15)';
                          let borderStyle = '1px solid var(--border-color)';
                          
                          if (isCorrectChoice) {
                            bgStyle = 'rgba(16, 185, 129, 0.15)';
                            borderStyle = '1px solid #10b981';
                          } else if (isStudentSelected && !isCorrectChoice) {
                            bgStyle = 'rgba(239, 68, 68, 0.1)';
                            borderStyle = '1px solid #ef4444';
                          }

                          return (
                            <div 
                              key={oIdx} 
                              style={{ 
                                padding: '0.75rem 1rem', 
                                background: bgStyle,
                                border: borderStyle,
                                borderRadius: '8px',
                                fontSize: '0.9rem'
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span>
                                  <strong>{String.fromCharCode(65 + oIdx)}.</strong> {opt.text}
                                </span>
                                
                                {isCorrectChoice && <span style={{ color: '#10b981', fontWeight: 'bold' }}>✓ Correct</span>}
                                {isStudentSelected && !isCorrectChoice && <span style={{ color: '#ef4444', fontWeight: 'bold' }}>✗ Selected</span>}
                                {isStudentSelected && isCorrectChoice && <span style={{ color: '#10b981', fontWeight: 'bold' }}>✓ Selected</span>}
                              </div>
                              
                              {opt.imageUrl && (
                                <img src={opt.imageUrl} alt="" style={{ display: 'block', maxHeight: '40px', marginTop: '0.4rem', borderRadius: '4px' }} />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Review Blocked Student Modal */}
      {reviewingAttempt && (
        <div style={{
          position: 'fixed',
          top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0, 0, 0, 0.7)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000
        }}>
          <div className="glass-card" style={{ maxWidth: '540px', width: '100%', padding: '2.5rem', textAlign: 'left' }}>
            <h3 style={{ fontSize: '1.5rem', color: '#ef4444', marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
              Review Blocked Student
            </h3>
            <p style={{ fontSize: '0.95rem', marginBottom: '1.25rem', lineHeight: 1.6 }}>
              <strong>Student Name:</strong> {reviewingAttempt.studentName}<br/>
              <strong>Department:</strong> {getPaperDepartment(reviewingAttempt.paperId)}<br/>
              <strong>Compromised Paper:</strong> {getPaperTitle(reviewingAttempt.paperId)}<br/>
              <strong>Warnings Tally:</strong> {reviewingAttempt.warnings} (Threshold exceeded)
            </p>
            <div style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', padding: '0.85rem', borderRadius: '8px', fontSize: '0.85rem', color: '#fca5a5', marginBottom: '1.5rem' }}>
              ⚠️ Reason: {reviewingAttempt.lastWarningReason || reviewingAttempt.exitReason || 'Student exceeded warning limit (app switching / window exit / camera interruption).'}
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button 
                className="btn btn-secondary" 
                onClick={() => setReviewingAttempt(null)}
                disabled={loading}
              >
                Cancel
              </button>
              <button 
                className="btn btn-secondary" 
                onClick={() => handleToggleDeviceAdminExemption(reviewingAttempt)}
                disabled={loading}
                title="Bypass Device Admin requirement if student's phone blocks activation"
              >
                {reviewingAttempt.deviceAdminBypass ? '🔒 Enforce Admin' : '🔓 Bypass Admin'}
              </button>
              <button 
                className="btn btn-danger" 
                onClick={() => handleDenyMalpractice(reviewingAttempt)}
                disabled={loading}
              >
                🚫 Deny Access (Disqualify)
              </button>
              <button 
                className="btn btn-warning" 
                onClick={() => handleResumeCurrentPaper(reviewingAttempt)}
                disabled={loading}
                title="Unblock student on the SAME exam paper so they don't lose their current progress"
              >
                ⚡ Resume Current Exam
              </button>
              <button 
                className="btn btn-primary" 
                onClick={() => handleGrantAccess(reviewingAttempt)}
                disabled={loading}
                title="Assign an unused paper set from the department pool"
              >
                {loading ? 'Processing...' : '🔄 Reassign Next Paper Set'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default LiveMonitor;
