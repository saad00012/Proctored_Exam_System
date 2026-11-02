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

  const handleExportCSV = () => {
    const groupedStudents = getFilteredGroupedStudents();
    if (groupedStudents.length === 0) {
      alert("No student attempts available to export.");
      return;
    }

    const headers = ["PRN Number", "Student Name", "Department", "Semester", "Paper Title", "Warnings", "Status", "Score", "Date"];
    const rows = groupedStudents.map(student => {
      // Sort attempts ascending (Attempt 1, Attempt 2...) to build historical paper title list
      const sortedAttempts = [...student.attempts].sort((a, b) => {
        const timeA = parseTimestampToMs(a.submittedAt || a.startedAt);
        const timeB = parseTimestampToMs(b.submittedAt || b.startedAt);
        return timeA - timeB;
      });

      const latestAttempt = student.latestAttempt;
      const latestDept = student.department || getPaperDepartment(latestAttempt.paperId);

      const paperTitles = sortedAttempts.map(a => getPaperTitle(a.paperId));
      const paperTitlesStr = paperTitles.join(", ");

      const statusStr = latestAttempt.status.toUpperCase();

      let scoreStr = 'N/A';
      if (latestAttempt.status === 'submitted') {
        const stats = computeGradeDetails(latestAttempt);
        scoreStr = `${stats.score} of ${stats.total}`; // Using "of" format to prevent Excel date auto-conversion
      }

      const latestDateStr = latestAttempt.submittedAt || latestAttempt.startedAt;
      const dateStr = latestDateStr ? new Date(latestDateStr).toLocaleString().replace(/,/g, '') : 'N/A';

      return [
        `"${(student.prnNumber || 'N/A').replace(/"/g, '""')}"`,
        `"${student.studentName.replace(/"/g, '""')}"`,
        `"${latestDept.replace(/"/g, '""')}"`,
        `"${(student.semester || 'N/A').replace(/"/g, '""')}"`,
        `"${paperTitlesStr.replace(/"/g, '""')}"`,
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
    link.setAttribute("download", `Proctored_Exam_Results_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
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

  // Group and Filter student attempts dynamically with user profile resolution
  const getFilteredGroupedStudents = () => {
    const groups = {};
    const cutoff24hMs = Date.now() - (24 * 60 * 60 * 1000);

    attempts.forEach(attempt => {
      // Strictly enforce 24-hour window for Live Monitor: only show active/recent attempts
      const attemptTime = parseTimestampToMs(attempt.startedAt || attempt.submittedAt || attempt.updatedAt);
      if (attemptTime && attemptTime < cutoff24hMs) {
        return;
      }

      const prn = String(attempt.prnNumber || attempt.studentPrn || attempt.prn || '').trim();
      const email = String(attempt.studentEmail || attempt.email || '').trim().toLowerCase();
      const sId = String(attempt.studentId || attempt.uid || '').trim();
      const name = String(attempt.studentName || attempt.name || '').trim().toLowerCase();
      const studentKey = (prn && prn !== 'n/a' && prn !== 'null') ? `prn_${prn.toLowerCase()}`
        : ((email && email !== 'n/a' && email.includes('@')) ? `email_${email}`
        : ((sId && sId !== 'n/a') ? `uid_${sId}`
        : ((name && name !== 'student' && name !== 'n/a') ? `name_${name}` : (attempt.id || 'unknown_student'))));

      if (!groups[studentKey]) {
        groups[studentKey] = {
          studentId: attempt.studentId || studentKey,
          studentName: attempt.studentName,
          attempts: []
        };
      }
      groups[studentKey].attempts.push(attempt);
    });

    const isSuperAdmin = user?.role === 'superadmin' || 
                         user?.role === 'admin' || 
                         user?.email?.toLowerCase().startsWith('admin') || 
                         user?.email?.toLowerCase().includes('admin') || 
                         user?.email === 'yash.chiplunkar@dnyanshree.edu.in';

    // Find all paper IDs belonging to the selected exam filter
    let selectedPaperIds = null;
    if (selectedExamId !== 'All') {
      selectedPaperIds = new Set();
      const childPapers = papers.filter(p => p.examId === selectedExamId);
      if (childPapers.length > 0) {
        childPapers.forEach(p => selectedPaperIds.add(p.id));
      } else {
        selectedPaperIds.add(selectedExamId);
      }
    }

    // Filter available papers for this user
    const teacherPapers = isSuperAdmin
      ? papers
      : papers.filter(p =>
          (p.createdById && p.createdById === user?.uid) ||
          (p.createdByEmail && p.createdByEmail.toLowerCase() === user?.email?.toLowerCase()) ||
          (p.createdBy && p.createdBy.toLowerCase() === user?.name?.toLowerCase())
        );

    const studentSummaries = Object.values(groups).map(group => {
      // Sort attempts descending by submission or activity date
      const sortedAttempts = [...group.attempts].sort((a, b) => {
        const timeA = parseTimestampToMs(a.submittedAt || a.startedAt);
        const timeB = parseTimestampToMs(b.submittedAt || b.startedAt);
        return timeB - timeA;
      });
      
      const latestAttempt = selectedPaperIds
        ? (sortedAttempts.find(a => selectedPaperIds.has(a.paperId)) || sortedAttempts[0])
        : sortedAttempts[0];
      const userProfile = usersMap[group.studentId] || {};
      
      // Resolve student real name (avoid generic "Student")
      const resolvedName = (userProfile.name && userProfile.name !== 'Student')
        ? userProfile.name
        : (latestAttempt.studentName && latestAttempt.studentName !== 'Student')
          ? latestAttempt.studentName
          : (group.studentName && group.studentName !== 'Student')
            ? group.studentName
            : (userProfile.email ? userProfile.email.split('@')[0] : (latestAttempt.studentEmail ? latestAttempt.studentEmail.split('@')[0] : 'Student'));

      const prnNumber = latestAttempt.prnNumber || userProfile.prnNumber || 'N/A';
      const department = userProfile.department || latestAttempt.department || getPaperDepartment(latestAttempt.paperId) || 'Unassigned';
      const semester = userProfile.semester || latestAttempt.semester || 'N/A';

      const latestDepartment = getPaperDepartment(latestAttempt.paperId);
      const totalWarnings = selectedPaperIds
        ? group.attempts.filter(a => selectedPaperIds.has(a.paperId)).reduce((sum, a) => sum + (a.warnings || 0), 0)
        : group.attempts.filter(a => getPaperDepartment(a.paperId) === latestDepartment).reduce((sum, a) => sum + (a.warnings || 0), 0);
      
      return {
        studentId: group.studentId,
        studentName: resolvedName,
        prnNumber,
        department,
        semester,
        email: userProfile.email || latestAttempt.studentEmail || '',
        latestAttempt,
        totalWarnings,
        attempts: sortedAttempts
      };
    });

    return studentSummaries.filter(student => {
      if (!isSuperAdmin) {
        const hasMyPaper = student.attempts.some(att => {
          const pObj = papers.find(p => p.id === att.paperId);
          return pObj && (
            (pObj.createdById && pObj.createdById === user?.uid) ||
            (pObj.createdByEmail && pObj.createdByEmail.toLowerCase() === user?.email?.toLowerCase()) ||
            (pObj.createdBy && pObj.createdBy.toLowerCase() === user?.name?.toLowerCase())
          );
        });
        if (!hasMyPaper) {
          return false;
        }
      }

      if (searchQuery) {
        const queryLower = searchQuery.toLowerCase();
        const matchesName = student.studentName.toLowerCase().includes(queryLower);
        const matchesPrn = (student.prnNumber || '').toLowerCase().includes(queryLower);
        const matchesEmail = (student.email || '').toLowerCase().includes(queryLower);
        if (!matchesName && !matchesPrn && !matchesEmail) {
          return false;
        }
      }
      
      if (selectedPaperIds) {
        const matchesExam = student.attempts.some(a => selectedPaperIds.has(a.paperId));
        if (!matchesExam) return false;
      }

      const latestDepartment = getPaperDepartment(student.latestAttempt.paperId);
      if (selectedDepartment !== 'All' && latestDepartment !== selectedDepartment && student.department !== selectedDepartment) {
        return false;
      }

      if (selectedStatus !== 'All') {
        const status = student.latestAttempt.status;
        if (selectedStatus === 'submitted' && status !== 'submitted') return false;
        if (selectedStatus === 'blocked' && status !== 'blocked_pending_review') return false;
        if (selectedStatus === 'failed' && status !== 'malpractice_failed') return false;
        if (selectedStatus === 'in_progress' && status !== 'started' && status !== 'exited_on_violation') return false;
      }

      return true;
    });
  };

  const isSuperAdmin = user?.role === 'superadmin' || user?.role === 'admin' || user?.email?.toLowerCase().startsWith('admin');

  // Department & Exam dropdown options
  const myPapers = isSuperAdmin
    ? papers
    : papers.filter(p =>
        (p.createdById && p.createdById === user?.uid) ||
        (p.createdByEmail && p.createdByEmail.toLowerCase() === user?.email?.toLowerCase()) ||
        (p.createdBy && p.createdBy.toLowerCase() === user?.name?.toLowerCase())
      );
  const availableDepartments = ['All', ...new Set(myPapers.map(p => p.department).filter(Boolean))];

  const availableExams = useMemo(() => {
    const list = [];
    const scopedExams = isSuperAdmin
      ? exams
      : exams.filter(e =>
          (e.createdById && e.createdById === user?.uid) ||
          (e.createdByEmail && e.createdByEmail.toLowerCase() === user?.email?.toLowerCase()) ||
          (e.createdBy && e.createdBy.toLowerCase() === user?.name?.toLowerCase())
        );

    scopedExams.forEach(e => {
      list.push({ id: e.id, label: `📋 ${e.name || e.subject} (${e.department || 'All'})` });
    });

    myPapers.filter(p => !p.examId).forEach(p => {
      list.push({ id: p.id, label: `📄 ${p.subject ? p.subject + ' - ' : ''}${p.title}` });
    });

    return list;
  }, [exams, myPapers, isSuperAdmin, user]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', textAlign: 'left' }}>
      
      {!selectedAttempt ? (
        <div>
          <div className="flex-between" style={{ marginBottom: '1.5rem', alignItems: 'flex-start' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <h2 className="gradient-text" style={{ fontSize: '2rem', margin: 0 }}>Proctored Exam Monitoring</h2>
                <span className="badge badge-info" style={{ fontSize: '0.75rem', fontWeight: 700 }}>
                  ⏱️ Live Window: Last 24 Hours
                </span>
              </div>
              <p style={{ color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
                Track active student sessions and warning telemetry for the ongoing day (last 24 hours). Historical exams are in Exam History and the permanent Archive Vault.
              </p>
            </div>
            <button className="btn btn-secondary" onClick={handleExportCSV}>
              📥 Export Results (CSV)
            </button>
          </div>

          {/* Search and Filters Bar */}
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '2rem', alignItems: 'center' }}>
            <input 
              type="text" 
              className="input-field" 
              placeholder="🔍 Search name, PRN, email..." 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ maxWidth: '260px', flex: '1 1 200px' }}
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
              <option value="blocked">Blocked / Violation</option>
              <option value="submitted">Submitted</option>
              <option value="failed">Malpractice Fail</option>
            </select>
          </div>


          {loading ? (
            <p>Loading session logs...</p>
          ) : attempts.length === 0 ? (
            <div className="glass-card" style={{ padding: '3rem', textAlign: 'center' }}>
              <p style={{ color: 'var(--text-secondary)' }}>No student attempts found in database yet.</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              {getFilteredGroupedStudents().map((student) => {
                const isExpanded = expandedStudentId === student.studentId;
                const isLatestFlagged = student.latestAttempt.warnings > 0 || student.latestAttempt.status === 'blocked_pending_review' || student.latestAttempt.status === 'malpractice_failed';
                
                return (
                  <div 
                    key={student.studentId} 
                    className="glass-card" 
                    style={{ 
                      padding: '1.25rem 1.5rem',
                      border: isLatestFlagged ? '1px solid rgba(239, 68, 68, 0.4)' : '1px solid var(--border-color)',
                      background: isLatestFlagged ? 'rgba(239, 68, 68, 0.02)' : 'rgba(255, 255, 255, 0.01)',
                      transition: 'all 0.2s ease-in-out'
                    }}
                  >
                    {/* Collapsed view toggle row */}
                    <div 
                      className="flex-between" 
                      style={{ cursor: 'pointer' }}
                      onClick={() => setExpandedStudentId(isExpanded ? null : student.studentId)}
                    >
                      <div>
                        <div className="flex-row" style={{ marginBottom: '0.4rem', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                          {student.latestAttempt.status === 'started' && (
                            <span className="live-pulse-dot" title="Student is currently active inside exam" style={{ marginRight: '0.25rem' }} />
                          )}
                          <h4 style={{ fontSize: '1.2rem', fontWeight: 600 }}>{student.studentName}</h4>
                          {student.prnNumber && student.prnNumber !== 'N/A' && (
                            <span className="badge" style={{ background: 'rgba(99, 102, 241, 0.15)', color: '#818cf8', border: '1px solid rgba(99, 102, 241, 0.3)', fontSize: '0.75rem', fontWeight: 600 }}>
                              PRN: {student.prnNumber}
                            </span>
                          )}
                          <span className={`badge ${
                            student.latestAttempt.status === 'submitted' ? 'badge-success' : 
                            student.latestAttempt.status === 'blocked_pending_review' ? 'badge-danger' : 
                            student.latestAttempt.status === 'malpractice_failed' ? 'badge-danger' : 
                            student.latestAttempt.status === 'started' ? 'badge-success' : 'badge-warning'
                          }`}>
                            {student.latestAttempt.status === 'blocked_pending_review' ? 'Blocked' :
                             student.latestAttempt.status === 'malpractice_failed' ? 'Malpractice Fail' :
                             student.latestAttempt.status === 'started' ? 'Active' :
                             student.latestAttempt.status === 'terminated_reassigned' ? 'Reassigned' :
                             student.latestAttempt.status === 'exited_on_violation' ? 'Violation Locked Out' :
                             student.latestAttempt.status}
                          </span>

                          {student.latestAttempt.status === 'started' && (() => {
                            const lastBeatMs = parseTimestampToMs(student.latestAttempt.lastHeartbeatAt);
                            const isBeatStale = lastBeatMs > 0 && (Date.now() - lastBeatMs) > 35000;
                            const pendingCount = student.latestAttempt.pendingSyncCount || 0;
                            const latency = student.latestAttempt.latencyMs;

                            if (isBeatStale) {
                              return (
                                <span className="badge" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.3)', fontSize: '0.75rem', fontWeight: 600 }}>
                                  📡 Network Lost ({Math.round((Date.now() - lastBeatMs) / 1000)}s)
                                </span>
                              );
                            }
                            if (pendingCount > 0) {
                              return (
                                <span className="badge" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.3)', fontSize: '0.75rem', fontWeight: 600 }}>
                                  ☁️ {pendingCount} syncing
                                </span>
                              );
                            }
                            if (latency !== undefined && latency > 0) {
                              return (
                                <span className="badge" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', fontSize: '0.75rem', fontWeight: 600 }}>
                                  📶 {latency}ms
                                </span>
                              );
                            }
                            return null;
                          })()}
                        </div>
                        
                        {(() => {
                          const currentAtt = student.latestAttempt;
                          const currentPaper = papers.find(p => p.id === currentAtt.paperId);
                          const paperQuestions = questions.filter(q => q.paperId === currentAtt.paperId);
                          const answeredCount = Object.keys(currentAtt.answers || {}).length;
                          const totalQs = paperQuestions.length;
                          const progressPercent = totalQs > 0 ? Math.round((answeredCount / totalQs) * 100) : 0;
                          const isBlockedOrWarned = currentAtt.status === 'blocked_pending_review' || currentAtt.status === 'exited_on_violation' || currentAtt.status === 'malpractice_failed' || student.totalWarnings > 0 || Boolean(usersMap[student.studentId]?.unusualActivity);

                          return (
                            <div>
                              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', margin: '0.2rem 0' }}>
                                Exam: <strong>{getPaperTitle(currentAtt.paperId)}</strong> ({student.department || getPaperDepartment(currentAtt.paperId)})
                                {student.semester && student.semester !== 'N/A' && <span> • Sem: {student.semester}</span>}
                                {currentPaper?.setName && (
                                  <span className="badge badge-info" style={{ marginLeft: '0.5rem', fontSize: '0.72rem' }}>
                                    {currentPaper.setName}
                                  </span>
                                )}
                              </p>

                              {currentAtt.status === 'started' && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '0.35rem', flexWrap: 'wrap' }}>
                                  <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--primary, #6366f1)' }}>
                                    📝 {answeredCount} / {totalQs} Answered ({progressPercent}%)
                                  </span>
                                  <div style={{ width: '80px', height: '6px', background: 'rgba(255,255,255,0.1)', borderRadius: '3px', overflow: 'hidden' }}>
                                    <div style={{ width: `${progressPercent}%`, height: '100%', background: '#10b981', transition: 'width 0.3s ease' }} />
                                  </div>
                                  {currentAtt.elapsedTime > 0 && (
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                      ⏱️ {Math.round(currentAtt.elapsedTime / 60)}m elapsed
                                    </span>
                                  )}
                                </div>
                              )}

                              {isBlockedOrWarned && (
                                <p style={{ fontSize: '0.78rem', color: '#f87171', marginTop: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                  <span>⚠️</span>
                                  <span>
                                    {usersMap[student.studentId]?.unusualActivity ? 'Account flagged with Unusual Activity. ' : ''}
                                    {currentAtt.lastWarningReason || currentAtt.exitReason || 'App background / window exit detected.'}
                                  </span>
                                </p>
                              )}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="flex-row" style={{ alignItems: 'center', gap: '0.6rem' }}>
                        {/* Quick Unblock button if student is blocked or has warnings or unusualActivity */}
                        {(student.latestAttempt.status === 'blocked_pending_review' || 
                          student.latestAttempt.status === 'exited_on_violation' || 
                          student.latestAttempt.status === 'malpractice_failed' || 
                          student.totalWarnings > 0 || 
                          usersMap[student.studentId]?.unusualActivity) && (
                          <button
                            className="btn btn-warning"
                            style={{
                              padding: '0.3rem 0.65rem',
                              fontSize: '0.78rem',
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
                        <div className="warning-dot-container" style={{ marginRight: '0.5rem' }} title={`Warnings tally: ${student.totalWarnings} of 3`}>
                          <span className={`warning-dot ${student.totalWarnings >= 1 ? 'active' : 'inactive'}`} />
                          <span className={`warning-dot ${student.totalWarnings >= 2 ? 'active' : 'inactive'}`} />
                          <span className={`warning-dot ${student.totalWarnings >= 3 ? 'active' : 'inactive'}`} />
                        </div>
                        {student.totalWarnings > 0 ? (
                          <span className={`badge ${isLatestFlagged ? 'badge-danger' : 'badge-warning'}`}>
                            ⚠️ {student.totalWarnings} Warnings
                          </span>
                        ) : (
                          <span className="badge badge-success">
                            🛡️ Secure
                          </span>
                        )}
                        <span style={{ fontSize: '1.2rem', transition: 'transform 0.2s', transform: isExpanded ? 'rotate(180deg)' : 'rotate(0)' }}>
                          ▼
                        </span>
                      </div>
                    </div>

                    {/* Expandable Session Log History */}
                    {isExpanded && (
                      <div style={{
                        marginTop: '1.5rem',
                        paddingTop: '1.5rem',
                        borderTop: '1px solid var(--border-color)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.85rem'
                      }}>
                        <div className="flex-between" style={{ marginBottom: '0.5rem', alignItems: 'center' }}>
                          <h5 style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text-secondary)', margin: 0 }}>
                            Timeline History ({student.attempts.length} Attempts)
                          </h5>
                          <button
                            className="btn btn-secondary"
                            style={{ 
                              padding: '0.35rem 0.75rem', 
                              fontSize: '0.75rem', 
                              borderColor: 'rgba(239, 68, 68, 0.4)', 
                              color: '#fca5a5',
                              background: 'rgba(239, 68, 68, 0.05)'
                            }}
                            onClick={() => handleClearStudentLogs(student.studentId, student.latestAttempt.paperId)}
                            disabled={loading}
                          >
                            🧹 Clear Logs / Reset Exam
                          </button>
                        </div>
                        
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                          {student.attempts.map((attempt, index) => {
                            const aIdx = student.attempts.length - index;
                            return (
                              <div key={attempt.id} className="flex-between" style={{
                                padding: '1rem',
                                background: 'rgba(0,0,0,0.15)',
                                borderRadius: '8px',
                                border: '1px solid var(--border-color)'
                              }}>
                                <div>
                                  <p style={{ fontWeight: 500, fontSize: '0.9rem' }}>
                                    Attempt #{aIdx}: {getPaperTitle(attempt.paperId)}
                                  </p>
                                  <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                                    Warnings: <strong style={{ color: attempt.warnings > 0 ? '#ef4444' : 'inherit' }}>{attempt.warnings}</strong> | 
                                    Elapsed Time: {Math.round(attempt.elapsedTime / 60)} mins | 
                                    Status: <span style={{ fontWeight: 500 }}>{attempt.status}</span>
                                    {attempt.deviceAdminBypass && (
                                      <span className="badge badge-warning" style={{ marginLeft: '0.4rem', fontSize: '0.68rem' }}>🔓 Admin Exempt</span>
                                    )}
                                  </p>
                                </div>

                                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                                  {attempt.status !== 'submitted' && attempt.status !== 'malpractice_failed' && (
                                    <button
                                      className="btn btn-secondary"
                                      style={{ padding: '0.35rem 0.65rem', fontSize: '0.75rem' }}
                                      onClick={() => handleToggleDeviceAdminExemption(attempt)}
                                      title={attempt.deviceAdminBypass ? 'Device Admin is bypassed. Click to re-enforce.' : 'Bypass Device Admin requirement for this student if phone restricts activation'}
                                    >
                                      {attempt.deviceAdminBypass ? '🔒 Enforce Admin' : '🔓 Bypass Admin'}
                                    </button>
                                  )}
                                  {attempt.status === 'submitted' ? (
                                    <button 
                                      className="btn btn-primary" 
                                      style={{ padding: '0.4rem 1rem', fontSize: '0.8rem' }}
                                      onClick={() => setSelectedAttempt(attempt)}
                                    >
                                      Grade Answers
                                    </button>
                                  ) : attempt.status === 'blocked_pending_review' ? (
                                    <button 
                                      className="btn btn-danger pulse-primary" 
                                      style={{ padding: '0.4rem 1rem', fontSize: '0.8rem' }}
                                      onClick={() => setReviewingAttempt(attempt)}
                                    >
                                      Review Blocked
                                    </button>
                                  ) : attempt.status === 'malpractice_failed' ? (
                                    <span className="badge badge-danger" style={{ fontSize: '0.75rem', textTransform: 'uppercase' }}>
                                      Malpractice Fail
                                    </span>
                                  ) : attempt.status === 'terminated_reassigned' ? (
                                    <span className="badge badge-warning" style={{ fontSize: '0.75rem', textTransform: 'uppercase' }}>
                                      Terminated & Reassigned
                                    </span>
                                  ) : attempt.status === 'exited_on_violation' ? (
                                    <span className="badge badge-warning" style={{ fontSize: '0.75rem', textTransform: 'uppercase' }}>
                                      Violation Locked Out
                                    </span>
                                  ) : (
                                    <span className="badge badge-info" style={{ fontSize: '0.75rem', textTransform: 'uppercase' }}>
                                      In Progress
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
