import React, { useState, useEffect, useMemo, useRef } from 'react';
import { collection, doc, setDoc, updateDoc, addDoc, query, where, onSnapshot, deleteDoc, getDocs } from '../utils/vpsFirestoreShim';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, storage, auth } from '../firebase';
import { compressImageToBase64 } from '../utils/imageCompressor';
import ExamImport, { TIME_SLOTS, DATE_SLOTS, splitScheduleDateTime, getTodayDateStr } from './ExamImport';
import QuestionBank from './QuestionBank';
import { useApp } from '../context/AppContext';
import API_BASE_URL from '../config';


// ── Compact ⋮ action menu for cards & rows ────────────────────────────────────
function ActionMenu({ actions }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }} onClick={(e) => e.stopPropagation()}>
      <button
        onClick={(e) => { e.stopPropagation(); setOpen(o => !o); }}
        style={{
          background: 'transparent',
          border: '1px solid var(--border-color)',
          borderRadius: '6px',
          cursor: 'pointer',
          padding: '0.3rem 0.55rem',
          fontSize: '1rem',
          color: 'var(--text-secondary)',
          lineHeight: 1,
          transition: 'background 0.15s'
        }}
        title="More actions"
      >
        ⋮
      </button>
      {open && (
        <div style={{
          position: 'absolute',
          right: 0,
          top: 'calc(100% + 4px)',
          background: 'var(--bg-card, #1e293b)',
          border: '1px solid var(--border-color)',
          borderRadius: '10px',
          boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
          minWidth: '180px',
          zIndex: 200,
          overflow: 'hidden'
        }}>
          {actions.filter(Boolean).map((action, i) => action === 'divider' ? (
            <div key={i} style={{ height: '1px', background: 'var(--border-color)', margin: '4px 0' }} />
          ) : (
            <button
              key={i}
              onClick={(e) => { e.stopPropagation(); setOpen(false); action.onClick(e); }}
              disabled={action.disabled}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                width: '100%',
                padding: '0.55rem 1rem',
                background: 'transparent',
                border: 'none',
                cursor: action.disabled ? 'not-allowed' : 'pointer',
                fontSize: '0.82rem',
                color: action.danger ? '#f87171' : action.success ? '#34d399' : 'var(--text-primary)',
                opacity: action.disabled ? 0.5 : 1,
                textAlign: 'left',
                transition: 'background 0.12s'
              }}
              onMouseEnter={e => { if (!action.disabled) e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
            >
              <span style={{ fontSize: '0.9rem', width: '18px', textAlign: 'center' }}>{action.icon}</span>
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function PaperUpload({ user }) {
  const {
    role,
    departments = [],
    getAuthToken,
    papers: contextPapers = [],
    exams: contextExams = [],
    setPapers: setContextPapers,
    setExams: setContextExams,
    refreshPapers,
    refreshExams,
    activeDataSource
  } = useApp();
  const isSuperAdmin = role === 'superadmin' || role === 'admin' || user?.role === 'superadmin' || user?.role === 'admin' || user?.email?.toLowerCase().startsWith('admin');

  const formatScheduleDate = (dateStr) => {
    if (!dateStr) return '—';
    const date = new Date(dateStr);
    return isNaN(date.getTime()) ? '—' : date.toLocaleString();
  };

  const formatCreatedDate = (dateStr) => {
    if (!dateStr) return 'N/A';
    const date = new Date(dateStr);
    return isNaN(date.getTime()) ? 'N/A' : date.toLocaleDateString();
  };

  const [papers, setLocalPapers] = useState([]);
  const setPapers = (updater) => {
    setLocalPapers(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (setContextPapers) setContextPapers(next);
      return next;
    });
  };

  const [selectedPaper, setSelectedPaper] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [showCreatePaper, setShowCreatePaper] = useState(false);
  const [paperTitle, setPaperTitle] = useState('');
  const [paperSubject, setPaperSubject] = useState('');
  const [paperDepartment, setPaperDepartment] = useState(user?.department || departments[0] || 'Computer Science & Engineering');
  const [loading, setLoading] = useState(false);
  const [showEditPaperInfo, setShowEditPaperInfo] = useState(false);
  const [editPaperTitle, setEditPaperTitle] = useState('');
  const [duplicatingPaperId, setDuplicatingPaperId] = useState(null);
  const [duplicatePaperTitle, setDuplicatePaperTitle] = useState('');
  const [editPaperSubject, setEditPaperSubject] = useState('');
  const [editPaperDepartment, setEditPaperDepartment] = useState('');
  const [paperDuration, setPaperDuration] = useState('');
  const [paperScheduleStart, setPaperScheduleStart] = useState('');
  const [paperScheduleEnd, setPaperScheduleEnd] = useState('');
  const [editPaperDuration, setEditPaperDuration] = useState('');
  const [editPaperScheduleStart, setEditPaperScheduleStart] = useState('');
  const [editPaperScheduleEnd, setEditPaperScheduleEnd] = useState('');

  // Super Admin Filters State
  const [superAdminDeptFilter, setSuperAdminDeptFilter] = useState('All');
  const [superAdminTeacherFilter, setSuperAdminTeacherFilter] = useState('All');

  // Exam-level grouping state
  const [exams, setLocalExams] = useState([]);
  const setExams = (updater) => {
    setLocalExams(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (setContextExams) setContextExams(next);
      return next;
    });
  };
  const [showCreateExam, setShowCreateExam] = useState(false);
  const [examName, setExamName] = useState('');
  const [examSubject, setExamSubject] = useState('');
  const [examDepartment, setExamDepartment] = useState(user?.department || 'Computer Science & Engineering');
  const [examDepartments, setExamDepartments] = useState([user?.department || 'Computer Science & Engineering']);
  const [examSemester, setExamSemester] = useState('Semester 7');
  const [examDuration, setExamDuration] = useState('');
  const [examScheduleStart, setExamScheduleStart] = useState('');
  const [examScheduleEnd, setExamScheduleEnd] = useState('');
  const [addingSetToExamId, setAddingSetToExamId] = useState(null);
  const [newSetTitle, setNewSetTitle] = useState('');
  const [editingExamId, setEditingExamId] = useState(null);
  const [editExamName, setEditExamName] = useState('');
  const [editExamSubject, setEditExamSubject] = useState('');
  const [editExamDepartment, setEditExamDepartment] = useState('');
  const [editExamDepartments, setEditExamDepartments] = useState([]);
  const [editExamSemester, setEditExamSemester] = useState('Semester 7');
  const [editExamDuration, setEditExamDuration] = useState('');
  const [editExamScheduleStart, setEditExamScheduleStart] = useState('');
  const [editExamScheduleEnd, setEditExamScheduleEnd] = useState('');
  const [expandedExams, setExpandedExams] = useState({});
  const [showImportModal, setShowImportModal] = useState(false);
  const [showQuestionBank, setShowQuestionBank] = useState(false);

  // Sync default department when user profile loads
  useEffect(() => {
    if (user?.department && user.department !== 'Unassigned' && user.department !== 'Administration') {
      setExamDepartment(user.department);
      setPaperDepartment(user.department);
    }
  }, [user]);

  // New Question Form State
  const [questionText, setQuestionText] = useState('');
  const [questionFile, setQuestionFile] = useState(null);
  const [questionPreview, setQuestionPreview] = useState(null);
  const [questionCompStat, setQuestionCompStat] = useState('');
  
  // Option fields
  const [options, setOptions] = useState([
    { text: '', file: null, preview: null, compStat: '' },
    { text: '', file: null, preview: null, compStat: '' },
    { text: '', file: null, preview: null, compStat: '' },
    { text: '', file: null, preview: null, compStat: '' }
  ]);
  const [correctOption, setCorrectOption] = useState(0);
  const [examPassingPercentage, setExamPassingPercentage] = useState('40');
  const [paperPassingPercentage, setPaperPassingPercentage] = useState('40');
  const [editPaperPassingPercentage, setEditPaperPassingPercentage] = useState('40');
  const [editExamPassingPercentage, setEditExamPassingPercentage] = useState('40');
  const [questionMarks, setQuestionMarks] = useState('1');

  const moveQuestionUp = async (idx) => {
    if (idx === 0) return;
    const updated = [...questions];
    const temp = updated[idx - 1];
    updated[idx - 1] = updated[idx];
    updated[idx] = temp;
    try {
      await Promise.all(updated.map((q, i) => updateDoc(doc(db, 'questions', q.id), { order: i })));
    } catch (e) {
      console.error('Failed to reorder:', e);
    }
  };

  const moveQuestionDown = async (idx) => {
    if (idx >= questions.length - 1) return;
    const updated = [...questions];
    const temp = updated[idx + 1];
    updated[idx + 1] = updated[idx];
    updated[idx] = temp;
    try {
      await Promise.all(updated.map((q, i) => updateDoc(doc(db, 'questions', q.id), { order: i })));
    } catch (e) {
      console.error('Failed to reorder:', e);
    }
  };

  // Initialize papers from context or fetch on mount if empty (preventing destructive clobber on local edits)
  const hasInitializedPapers = useRef(false);
  useEffect(() => {
    if (!hasInitializedPapers.current) {
      if (contextPapers.length > 0) {
        setLocalPapers(contextPapers);
        hasInitializedPapers.current = true;
      } else {
        getDocs(collection(db, 'papers')).then(snap => {
          const pList = [];
          snap.forEach(d => pList.push({ id: d.id, ...d.data() }));
          setPapers(pList);
          hasInitializedPapers.current = true;
        }).catch(console.error);
      }
    }
  }, [contextPapers]);

  // Initialize exams from context or fetch on mount if empty (preventing destructive clobber on local edits)
  const hasInitializedExams = useRef(false);
  useEffect(() => {
    if (!hasInitializedExams.current) {
      if (contextExams.length > 0) {
        setLocalExams(contextExams);
        hasInitializedExams.current = true;
      } else {
        getDocs(collection(db, 'exams')).then(snap => {
          const eList = [];
          snap.forEach(d => eList.push({ id: d.id, ...d.data() }));
          setExams(eList.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
          hasInitializedExams.current = true;
        }).catch(console.error);
      }
    }
  }, [contextExams]);

  const [isRefreshingPapers, setIsRefreshingPapers] = useState(false);
  const handleManualRefresh = async () => {
    setIsRefreshingPapers(true);
    try {
      if (refreshExams) await refreshExams();
      if (refreshPapers) await refreshPapers();
      const [eSnap, pSnap] = await Promise.all([
        getDocs(collection(db, 'exams')),
        getDocs(collection(db, 'papers'))
      ]);
      const eList = [];
      eSnap.forEach(d => eList.push({ id: d.id, ...d.data() }));
      eList.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      setExams(eList);

      const pList = [];
      pSnap.forEach(d => pList.push({ id: d.id, ...d.data() }));
      setPapers(pList);
    } catch (e) {
      console.warn('Manual refresh failed:', e);
    } finally {
      setIsRefreshingPapers(false);
    }
  };

  // Sync questions for selected paper
  useEffect(() => {
    if (!selectedPaper) {
      setQuestions([]);
      return;
    }

    if (activeDataSource === 'supabase') {
      // Fetch archived questions from backend Supabase route
      let isSubscribed = true;
      const fetchArchivedQuestions = async () => {
        try {
          const token = getAuthToken ? await getAuthToken() : (auth.currentUser ? await auth.currentUser.getIdToken() : '');
          const headers = token ? { Authorization: `Bearer ${token}` } : {};
          const res = await fetch(`${API_BASE_URL}/admin/archive/paper-questions/${selectedPaper.id}`, { headers });
          if (res.ok) {
            const data = await res.json();
            if (isSubscribed && Array.isArray(data.questions)) {
              setQuestions(data.questions);
            }
          }
        } catch (err) {
          console.error("Error fetching archived questions from Supabase:", err);
        }
      };
      fetchArchivedQuestions();
      return () => { isSubscribed = false; };
    }

    const q = query(collection(db, 'questions'), where('paperId', '==', selectedPaper.id));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const qList = [];
      snapshot.forEach((doc) => {
        qList.push({ id: doc.id, ...doc.data() });
      });
      qList.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      setQuestions(qList);
    }, (error) => {
      console.error("Error syncing questions in PaperUpload.jsx:", error);
    });

    return () => unsubscribe();
  }, [selectedPaper, activeDataSource, getAuthToken]);

  // Track select changes to sync edit fields
  useEffect(() => {
    if (selectedPaper) {
      setEditPaperTitle(selectedPaper.title);
      setEditPaperSubject(selectedPaper.subject || '');
      setEditPaperDepartment(selectedPaper.department);
      setEditPaperDuration(selectedPaper.durationMinutes || '');
      setEditPaperScheduleStart(selectedPaper.scheduleStart || '');
      setEditPaperScheduleEnd(selectedPaper.scheduleEnd || '');
      setEditPaperPassingPercentage(selectedPaper.passingPercentage ? String(selectedPaper.passingPercentage) : '40');
    } else {
      setShowEditPaperInfo(false);
    }
  }, [selectedPaper]);

  // Permission helper: strict creator-only check — teachers can only access papers they created
  const canModifyExam = (exam) => {
    if (isSuperAdmin) return true;
    if (!exam) return false;
    return (exam.createdById && exam.createdById === user?.uid) ||
           (exam.createdByEmail && exam.createdByEmail.toLowerCase() === user?.email?.toLowerCase()) ||
           (exam.createdBy && exam.createdBy.toLowerCase() === user?.name?.toLowerCase());
  };

  const canModifyPaper = (paper) => {
    if (isSuperAdmin) return true;
    if (!paper) return false;
    return (paper.createdById && paper.createdById === user?.uid) ||
           (paper.createdByEmail && paper.createdByEmail.toLowerCase() === user?.email?.toLowerCase()) ||
           (paper.createdBy && paper.createdBy.toLowerCase() === user?.name?.toLowerCase());
  };

  // Distinct creators list for Super Admin dropdown
  const uniqueCreators = useMemo(() => {
    const map = new Map();
    exams.forEach(ex => {
      const key = ex.createdById || ex.createdByEmail || ex.createdBy;
      if (key && !map.has(key)) {
        map.set(key, {
          id: key,
          name: ex.createdBy || ex.createdByEmail || 'Faculty Creator',
          email: ex.createdByEmail || '',
          dept: ex.department || ''
        });
      }
    });
    return Array.from(map.values());
  }, [exams]);

  // Filtered exams according to role and active filters
  const filteredExams = useMemo(() => {
    return exams.filter(exam => {
      if (isSuperAdmin) {
        if (superAdminDeptFilter !== 'All' && exam.department !== superAdminDeptFilter) {
          return false;
        }
        if (superAdminTeacherFilter !== 'All') {
          const match = exam.createdById === superAdminTeacherFilter ||
                        exam.createdByEmail === superAdminTeacherFilter ||
                        exam.createdBy === superAdminTeacherFilter;
          if (!match) return false;
        }
        return true;
      } else {
        return canModifyExam(exam);
      }
    });
  }, [exams, isSuperAdmin, superAdminDeptFilter, superAdminTeacherFilter, user]);

  const handleCreatePaperSubmit = async (e) => {
    e.preventDefault();
    if (!paperTitle || !paperSubject || !paperDepartment) return;

    setLoading(true);
    const paperData = {
      title: paperTitle,
      subject: paperSubject,
      department: paperDepartment,
      status: 'draft',
      isVisible: false,
      isHidden: true,
      createdAt: new Date().toISOString(),
      createdById: user?.uid || null,
      createdBy: user?.name || user?.email || 'Teacher',
      createdByEmail: user?.email || null,
      ...(paperDuration && { durationMinutes: parseInt(paperDuration) }),
      ...(paperScheduleStart && { scheduleStart: paperScheduleStart }),
      ...(paperScheduleEnd && { scheduleEnd: paperScheduleEnd })
    };

    try {
      const examDocData = {
        name: paperSubject,
        subject: paperSubject,
        department: paperDepartment,
        semester: 'Semester 7',
        durationMinutes: paperDuration ? parseInt(paperDuration) : 45,
        scheduleStart: paperScheduleStart || '',
        scheduleEnd: paperScheduleEnd || '',
        passingPercentage: 40,
        status: 'draft',
        isVisible: false,
        isHidden: true,
        createdAt: new Date().toISOString(),
        createdById: user?.uid || null,
        createdBy: user?.name || user?.email || 'Teacher',
        createdByEmail: user?.email || null
      };
      const examRef = await addDoc(collection(db, 'exams'), examDocData);
      paperData.examId = examRef.id;
      const paperRef = await addDoc(collection(db, 'papers'), paperData);
      setExams(prev => [{ id: examRef.id, ...examDocData }, ...prev]);
      setPapers(prev => [{ id: paperRef.id, ...paperData }, ...prev]);
      setExpandedExams(prev => ({ ...prev, [examRef.id]: true }));
      setPaperTitle('');
      setPaperSubject('');
      setPaperDepartment(user?.department || 'Computer Science & Engineering');
      setPaperDuration('');
      setPaperScheduleStart('');
      setPaperScheduleEnd('');
      setShowCreatePaper(false);
    } catch (err) {
      console.error("Failed to create paper:", err);
      alert("Failed to save paper: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  // ── Download / Print Question Paper Function ──────────────────────────────
  const handleDownloadPaper = (paper, paperQuestions) => {
    if (!paper) return;
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('Please allow popups to download or print the question paper.');
      return;
    }

    const title = paper.title || 'Question Paper';
    const subject = paper.subject || 'General Subject';
    const dept = paper.department || 'Academic Department';
    const duration = paper.durationMinutes ? `${paper.durationMinutes} Minutes` : '45 Minutes';
    const totalMarks = (paperQuestions || []).reduce((sum, q) => sum + (Number(q.marks) > 0 ? Number(q.marks) : 1), 0);
    const passPercentage = paper.passingPercentage || 40;

    const questionsHtml = (paperQuestions || []).map((q, idx) => {
      const qNum = idx + 1;
      const marks = Number(q.marks) > 0 ? Number(q.marks) : 1;
      const optLetters = ['A', 'B', 'C', 'D', 'E', 'F'];
      const optionsHtml = (q.options || []).map((opt, oIdx) => `
        <div class="option-item ${q.correctOptionIndex === oIdx ? 'correct-opt' : ''}">
          <span class="opt-key">(${optLetters[oIdx] || oIdx + 1})</span>
          <span class="opt-text">${opt.text || ''}</span>
          ${opt.imageUrl ? `<img src="${opt.imageUrl}" class="opt-img" />` : ''}
          ${q.correctOptionIndex === oIdx ? '<span class="ans-badge">✓ Correct</span>' : ''}
        </div>
      `).join('');

      return `
        <div class="question-block">
          <div class="q-header">
            <span class="q-number">Q${qNum}.</span>
            <div class="q-text-wrap">
              <span class="q-text">${q.questionText || ''}</span>
              ${q.questionImageUrl ? `<img src="${q.questionImageUrl}" class="q-img" />` : ''}
            </div>
            <span class="q-marks">[${marks} Mark${marks > 1 ? 's' : ''}]</span>
          </div>
          <div class="options-grid">
            ${optionsHtml}
          </div>
        </div>
      `;
    }).join('');

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8" />
        <title>${title} - ${subject} (${dept})</title>
        <style>
          @page { size: A4; margin: 15mm; }
          body {
            font-family: 'Segoe UI', Arial, sans-serif;
            color: #111827;
            background: #fff;
            margin: 0;
            padding: 20px;
            font-size: 13px;
            line-height: 1.45;
          }
          .inst-header {
            text-align: center;
            border-bottom: 2px solid #1f2937;
            padding-bottom: 12px;
            margin-bottom: 16px;
          }
          .inst-title {
            font-size: 18px;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            color: #111827;
          }
          .inst-dept {
            font-size: 13px;
            font-weight: 600;
            color: #4b5563;
            margin-top: 2px;
          }
          .paper-meta-table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 10px;
            font-size: 12px;
          }
          .paper-meta-table td {
            padding: 4px 8px;
            border: 1px solid #e5e7eb;
          }
          .meta-label {
            font-weight: 700;
            color: #374151;
            background: #f9fafb;
            width: 18%;
          }
          .meta-val {
            color: #111827;
          }
          .instructions-box {
            background: #f8fafc;
            border: 1px dashed #94a3b8;
            padding: 8px 12px;
            font-size: 11px;
            border-radius: 4px;
            margin: 12px 0 20px 0;
          }
          .question-block {
            margin-bottom: 16px;
            padding-bottom: 12px;
            border-bottom: 1px solid #f1f5f9;
            page-break-inside: avoid;
          }
          .q-header {
            display: flex;
            align-items: flex-start;
            gap: 8px;
            margin-bottom: 8px;
          }
          .q-number {
            font-weight: 800;
            font-size: 13px;
            color: #1e293b;
            min-width: 28px;
          }
          .q-text-wrap {
            flex: 1;
          }
          .q-text {
            font-weight: 600;
            font-size: 13px;
            color: #1e293b;
          }
          .q-marks {
            font-size: 11px;
            font-weight: 700;
            color: #6366f1;
            white-space: nowrap;
          }
          .q-img {
            display: block;
            max-width: 250px;
            max-height: 140px;
            margin-top: 8px;
            border: 1px solid #cbd5e1;
            border-radius: 4px;
          }
          .options-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 6px 16px;
            margin-left: 32px;
            margin-top: 6px;
          }
          .option-item {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 4px 8px;
            background: #f8fafc;
            border: 1px solid #e2e8f0;
            border-radius: 4px;
            font-size: 12px;
          }
          .correct-opt {
            background: #ecfdf5;
            border-color: #a7f3d0;
            font-weight: 600;
          }
          .ans-badge {
            margin-left: auto;
            font-size: 9px;
            font-weight: 700;
            background: #10b981;
            color: #fff;
            padding: 1px 5px;
            border-radius: 3px;
          }
          .opt-key {
            font-weight: 700;
            color: #475569;
          }
          .opt-img {
            max-height: 30px;
            border-radius: 2px;
          }
          .no-print {
            position: fixed;
            top: 15px;
            right: 15px;
            display: flex;
            gap: 10px;
            z-index: 1000;
          }
          .btn-print {
            background: #4f46e5;
            color: #fff;
            border: none;
            padding: 8px 16px;
            border-radius: 6px;
            font-weight: 600;
            font-size: 13px;
            cursor: pointer;
            box-shadow: 0 4px 6px -1px rgba(79, 70, 229, 0.3);
          }
          .btn-close {
            background: #e5e7eb;
            color: #374151;
            border: none;
            padding: 8px 14px;
            border-radius: 6px;
            font-size: 13px;
            cursor: pointer;
          }
          @media print {
            .no-print { display: none !important; }
            body { padding: 0 !important; }
          }
        </style>
      </head>
      <body>
        <div class="no-print">
          <button class="btn-print" onclick="window.print()">🖨️ Print / Save as PDF</button>
          <button class="btn-close" onclick="window.close()">Close</button>
        </div>

        <div class="inst-header">
          <div class="inst-title">Dnyanshree Institute of Engineering & Technology</div>
          <div class="inst-dept">${dept}</div>
          <div style="font-size: 12px; font-weight: 600; color: #6b7280; margin-top: 3px;">
            Autonomous Examination System • Official Question Paper
          </div>
        </div>

        <table class="paper-meta-table">
          <tr>
            <td class="meta-label">Course / Subject:</td>
            <td class="meta-val"><strong>${subject}</strong></td>
            <td class="meta-label">Paper Set:</td>
            <td class="meta-val"><strong>${title}</strong></td>
          </tr>
          <tr>
            <td class="meta-label">Department:</td>
            <td class="meta-val">${dept}</td>
            <td class="meta-label">Duration:</td>
            <td class="meta-val">${duration}</td>
          </tr>
          <tr>
            <td class="meta-label">Total Questions:</td>
            <td class="meta-val">${(paperQuestions || []).length} Questions</td>
            <td class="meta-label">Total Marks:</td>
            <td class="meta-val"><strong>${totalMarks} Marks</strong> (Passing: ${passPercentage}%)</td>
          </tr>
        </table>

        <div class="instructions-box">
          <strong>General Instructions:</strong>
          1. All questions are compulsory. 
          2. Each question contains options (A, B, C, D) with exactly one correct option.
          3. Rough work must not be done on the question sheet.
        </div>

        <div class="questions-container">
          ${questionsHtml || '<p style="text-align:center; padding: 20px; color:#6b7280;">No questions found in this paper set.</p>'}
        </div>
      </body>
      </html>
    `;

    printWindow.document.open();
    printWindow.document.write(htmlContent);
    printWindow.document.close();
  };

  const handlePublishPaper = async () => {
    if (!selectedPaper) return;
    if (questions.length === 0) {
      alert("Cannot publish an empty paper. Please add at least 1 question first.");
      return;
    }

    setLoading(true);

    try {
      await updateDoc(doc(db, 'papers', selectedPaper.id), {
        status: 'published',
        isVisible: true,
        isHidden: false
      });
      setSelectedPaper(prev => ({ ...prev, status: 'published', isVisible: true, isHidden: false }));
      setPapers(prev => prev.map(p => p.id === selectedPaper.id ? { ...p, status: 'published', isVisible: true, isHidden: false } : p));
    } catch (err) {
      console.error("Failed to publish paper:", err);
      alert("Failed to publish: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleToggleExamVisibility = async (exam) => {
    if (!canModifyExam(exam)) {
      alert("Permission Denied: You can only change visibility for exams that you created.");
      return;
    }
    const examPapers = papers.filter(p => p.examId === exam.id);
    const isCurrentlyPublished = (exam.status === 'published' || (examPapers.length > 0 && examPapers.every(p => p.status === 'published'))) && exam.isVisible !== false && !exam.isHidden;
    const nextStatus = isCurrentlyPublished ? 'draft' : 'published';
    const nextVisible = !isCurrentlyPublished;

    setLoading(true);
    try {
      await updateDoc(doc(db, 'exams', exam.id), {
        status: nextStatus,
        isVisible: nextVisible,
        isHidden: !nextVisible
      });
      if (examPapers.length > 0) {
        await Promise.all(examPapers.map(p =>
          updateDoc(doc(db, 'papers', p.id), {
            status: nextStatus,
            isVisible: nextVisible,
            isHidden: !nextVisible
          })
        ));
      }
      setExams(prev => prev.map(ex => ex.id === exam.id ? { ...ex, status: nextStatus, isVisible: nextVisible, isHidden: !nextVisible } : ex));
      setPapers(prev => prev.map(p => p.examId === exam.id ? { ...p, status: nextStatus, isVisible: nextVisible, isHidden: !nextVisible } : p));
    } catch (err) {
      console.error("Failed to toggle exam visibility:", err);
      alert("Failed to toggle visibility: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleTogglePaperVisibility = async (paper, e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    if (!canModifyPaper(paper)) {
      alert("Permission Denied: You can only change visibility for papers that you created.");
      return;
    }
    const isCurrentlyPublished = paper.status === 'published' && paper.isVisible !== false && !paper.isHidden;
    const nextStatus = isCurrentlyPublished ? 'draft' : 'published';
    const nextVisible = !isCurrentlyPublished;

    setLoading(true);
    try {
      await updateDoc(doc(db, 'papers', paper.id), {
        status: nextStatus,
        isVisible: nextVisible,
        isHidden: !nextVisible
      });
      setPapers(prev => prev.map(p => p.id === paper.id ? { ...p, status: nextStatus, isVisible: nextVisible, isHidden: !nextVisible } : p));
      if (selectedPaper && selectedPaper.id === paper.id) {
        setSelectedPaper(prev => ({ ...prev, status: nextStatus, isVisible: nextVisible, isHidden: !nextVisible }));
      }
    } catch (err) {
      console.error("Failed to toggle paper visibility:", err);
      alert("Failed to toggle visibility: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleStartExamSession = async (exam) => {
    if (!canModifyExam(exam)) {
      alert("Permission Denied: You can only start exam sessions for exams that you created.");
      return;
    }
    const examPapers = papers.filter(p => p.examId === exam.id);
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    setLoading(true);
    try {
      // 1. Directly update Firestore so session is immediately active and published
      await updateDoc(doc(db, 'exams', exam.id), {
        isStarted: true,
        examOtp: otp,
        sessionStartedAt: new Date().toISOString(),
        status: 'published',
        isVisible: true,
        isHidden: false
      });
      if (examPapers.length > 0) {
        await Promise.all(examPapers.map(p =>
          updateDoc(doc(db, 'papers', p.id), {
            isStarted: true,
            examOtp: otp,
            sessionStartedAt: new Date().toISOString(),
            status: 'published',
            isVisible: true,
            isHidden: false
          })
        ));
      }

      setExams(prev => prev.map(ex => ex.id === exam.id ? {
        ...ex,
        isStarted: true,
        examOtp: otp,
        sessionStartedAt: new Date().toISOString(),
        status: 'published',
        isVisible: true,
        isHidden: false
      } : ex));
      setPapers(prev => prev.map(p => p.examId === exam.id ? {
        ...p,
        isStarted: true,
        examOtp: otp,
        sessionStartedAt: new Date().toISOString(),
        status: 'published',
        isVisible: true,
        isHidden: false
      } : p));

      // 2. Dispatch FCM notification via backend (best-effort, non-blocking)
      try {
        const token = getAuthToken ? await getAuthToken() : (auth.currentUser ? await auth.currentUser.getIdToken(true) : '');
        if (token && API_BASE_URL) {
          fetch(`${API_BASE_URL}/papers/${exam.id}/start`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ isExam: true, otp })
          }).catch(e => console.warn('Background FCM notify error:', e));
        }
      } catch (fcmErr) {
        console.warn('Failed to dispatch FCM trigger:', fcmErr);
      }

      alert(`Exam session started! Room OTP Key is: ${otp}. Disclose this code to students in the examination room.`);
    } catch (err) {
      console.error("Failed to start exam session:", err);
      alert("Failed to start session: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleEndExamSession = async (exam) => {
    if (!canModifyExam(exam)) {
      alert("Permission Denied: You can only end exam sessions for exams that you created.");
      return;
    }
    if (!window.confirm("Are you sure you want to end this live exam session? Students who have not entered will no longer be able to start.")) return;
    const examPapers = papers.filter(p => p.examId === exam.id);
    setLoading(true);
    try {
      await updateDoc(doc(db, 'exams', exam.id), {
        isStarted: false,
        sessionEndedAt: new Date().toISOString()
      });
      if (examPapers.length > 0) {
        await Promise.all(examPapers.map(p =>
          updateDoc(doc(db, 'papers', p.id), {
            isStarted: false,
            sessionEndedAt: new Date().toISOString()
          })
        ));
      }
      setExams(prev => prev.map(ex => ex.id === exam.id ? {
        ...ex,
        isStarted: false,
        sessionEndedAt: new Date().toISOString()
      } : ex));
      setPapers(prev => prev.map(p => p.examId === exam.id ? {
        ...p,
        isStarted: false,
        sessionEndedAt: new Date().toISOString()
      } : p));
      alert("Exam session ended successfully.");
    } catch (err) {
      console.error("Failed to end exam session:", err);
      alert("Failed to end session: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRegenerateOtp = async (exam) => {
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const examPapers = papers.filter(p => p.examId === exam.id);
    setLoading(true);
    try {
      await updateDoc(doc(db, 'exams', exam.id), {
        examOtp: otp
      });
      if (examPapers.length > 0) {
        await Promise.all(examPapers.map(p =>
          updateDoc(doc(db, 'papers', p.id), {
            examOtp: otp
          })
        ));
      }
      setExams(prev => prev.map(ex => ex.id === exam.id ? { ...ex, examOtp: otp } : ex));
      setPapers(prev => prev.map(p => p.examId === exam.id ? { ...p, examOtp: otp } : p));
      alert(`New Room OTP generated: ${otp}`);
    } catch (err) {
      alert("Failed to regenerate OTP: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleStartPaperSession = async (paper, e) => {
    if (e) e.stopPropagation();
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    setLoading(true);
    try {
      // 1. Directly update Firestore so session is immediately active and published
      await updateDoc(doc(db, 'papers', paper.id), {
        isStarted: true,
        examOtp: otp,
        sessionStartedAt: new Date().toISOString(),
        status: 'published',
        isVisible: true,
        isHidden: false
      });

      if (selectedPaper && selectedPaper.id === paper.id) {
        setSelectedPaper({ ...selectedPaper, isStarted: true, examOtp: otp, status: 'published', isVisible: true, isHidden: false });
      }
      setPapers(prev => prev.map(p => p.id === paper.id ? {
        ...p,
        isStarted: true,
        examOtp: otp,
        sessionStartedAt: new Date().toISOString(),
        status: 'published',
        isVisible: true,
        isHidden: false
      } : p));

      // 2. Dispatch FCM notification via backend (best-effort, non-blocking)
      try {
        const token = getAuthToken ? await getAuthToken() : (auth.currentUser ? await auth.currentUser.getIdToken(true) : '');
        if (token && API_BASE_URL) {
          fetch(`${API_BASE_URL}/papers/${paper.id}/start`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ isExam: false, otp })
          }).catch(e => console.warn('Background FCM notify error:', e));
        }
      } catch (fcmErr) {
        console.warn('Failed to dispatch FCM trigger:', fcmErr);
      }

      alert(`Exam session started! Room OTP Key is: ${otp}`);
    } catch (err) {
      console.error("Failed to start paper session:", err);
      alert("Failed to start session: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleEndPaperSession = async (paper, e) => {
    if (e) e.stopPropagation();
    if (!window.confirm("End this live exam session?")) return;
    setLoading(true);
    try {
      await updateDoc(doc(db, 'papers', paper.id), {
        isStarted: false,
        sessionEndedAt: new Date().toISOString()
      });
      if (selectedPaper && selectedPaper.id === paper.id) {
        setSelectedPaper({ ...selectedPaper, isStarted: false });
      }
      setPapers(prev => prev.map(p => p.id === paper.id ? {
        ...p,
        isStarted: false,
        sessionEndedAt: new Date().toISOString()
      } : p));
    } catch (err) {
      alert("Failed to end session: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRegeneratePaperOtp = async (paper, e) => {
    if (e) e.stopPropagation();
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    setLoading(true);
    try {
      await updateDoc(doc(db, 'papers', paper.id), {
        examOtp: otp
      });
      if (selectedPaper && selectedPaper.id === paper.id) {
        setSelectedPaper({ ...selectedPaper, examOtp: otp });
      }
      setPapers(prev => prev.map(p => p.id === paper.id ? { ...p, examOtp: otp } : p));
      alert(`New Room OTP generated: ${otp}`);
    } catch (err) {
      alert("Failed to regenerate OTP: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDeletePaper = async (paperId, e) => {
    e.stopPropagation();
    if (!window.confirm("Are you sure you want to delete this question paper? This will also delete all questions in this paper!")) {
      return;
    }

    setLoading(true);
    try {
      await deleteDoc(doc(db, 'papers', paperId));
      const qQuery = query(collection(db, 'questions'), where('paperId', '==', paperId));
      const qSnapshot = await getDocs(qQuery);
      const deletePromises = [];
      qSnapshot.forEach((doc) => {
        deletePromises.push(deleteDoc(doc.ref));
      });
      await Promise.all(deletePromises);
      setPapers(prev => prev.filter(p => p.id !== paperId));
      if (selectedPaper && selectedPaper.id === paperId) {
        setSelectedPaper(null);
      }
    } catch (err) {
      console.error("Failed to delete paper:", err);
      alert("Failed to delete paper: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDuplicatePaper = async (paper) => {
    if (!duplicatePaperTitle.trim()) {
      alert('Please enter a title for the duplicate paper set.');
      return;
    }
    setLoading(true);
    try {
      // 1. Create new paper with same fields but new title
      const duplicatePaperData = {
        ...paper,
        title: duplicatePaperTitle.trim(),
        status: 'draft',
        isStarted: false,
        isVisible: false,
        isHidden: false,
        examOtp: '',
        createdAt: new Date().toISOString(),
        createdById: user?.uid || '',
        createdByEmail: user?.email || '',
        createdBy: user?.name || '',
      };
      delete duplicatePaperData.id;
      const newPaperRef = await addDoc(collection(db, 'papers'), duplicatePaperData);
      // 2. Copy all questions from original paper
      const qSnap = await getDocs(query(collection(db, 'questions'), where('paperId', '==', paper.id)));
      await Promise.all(qSnap.docs.map((qDoc, idx) =>
        addDoc(collection(db, 'questions'), {
          ...qDoc.data(),
          paperId: newPaperRef.id,
          order: idx,
        })
      ));
      setPapers(prev => [{ id: newPaperRef.id, ...duplicatePaperData }, ...prev]);
      setDuplicatingPaperId(null);
      setDuplicatePaperTitle('');
      alert(`✅ Paper set duplicated as "${duplicatePaperTitle.trim()}" (draft). ${qSnap.size} questions copied.`);
    } catch (e) {
      alert('Failed to duplicate paper: ' + e.message);
    } finally {
      setLoading(false);
    }
  };

  // Download an entire exam (all paper sets) as an Excel file in the exact upload format
  const handleDownloadExamAsExcel = async (exam, e) => {
    if (e) e.stopPropagation();
    setLoading(true);
    try {
      const ExcelJS = (await import('exceljs')).default;

      // Fetch all paper sets belonging to this exam (check context papers in Supabase mode or fallback to Firestore)
      let examPapers = [];
      if (activeDataSource === 'supabase' && Array.isArray(papers) && papers.length > 0) {
        examPapers = papers.filter(p => p.examId === exam.id);
      }
      if (examPapers.length === 0) {
        try {
          const papersSnap = await getDocs(query(collection(db, 'papers'), where('examId', '==', exam.id)));
          papersSnap.forEach(d => examPapers.push({ id: d.id, ...d.data() }));
        } catch (err) {
          console.warn('Firestore papers fetch failed:', err);
        }
      }
      // If still empty in Supabase mode, check contextPapers directly
      if (examPapers.length === 0 && Array.isArray(contextPapers)) {
        examPapers = contextPapers.filter(p => p.examId === exam.id);
      }
      examPapers.sort((a, b) => (a.title || '').localeCompare(b.title || ''));

      // Fetch all questions for these papers (support Supabase archive route and Firestore fallback)
      const paperIds = examPapers.map(p => p.id);
      const questionsByPaper = {};
      const token = getAuthToken ? await getAuthToken() : (auth.currentUser ? await auth.currentUser.getIdToken() : '');
      const headers = token ? { Authorization: `Bearer ${token}` } : {};

      for (const pid of paperIds) {
        let qs = [];
        if (activeDataSource === 'supabase') {
          try {
            const res = await fetch(`${API_BASE_URL}/admin/archive/paper-questions/${pid}`, { headers });
            if (res.ok) {
              const data = await res.json();
              qs = data.questions || [];
            }
          } catch (err) {
            console.warn(`Failed to fetch archived questions for paper ${pid}:`, err);
          }
        }
        if (qs.length === 0) {
          try {
            const qSnap = await getDocs(query(collection(db, 'questions'), where('paperId', '==', pid)));
            qSnap.forEach(d => qs.push({ id: d.id, ...d.data() }));
            qs.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
          } catch (e) {
            console.warn(`Firestore questions read failed for paper ${pid}:`, e);
          }
        }
        // Fallback for live mode if questions were archived and removed from Firestore
        if (qs.length === 0 && activeDataSource !== 'supabase') {
          try {
            const res = await fetch(`${API_BASE_URL}/admin/archive/paper-questions/${pid}`, { headers });
            if (res.ok) {
              const data = await res.json();
              qs = data.questions || [];
            }
          } catch (err) {}
        }
        questionsByPaper[pid] = qs;
      }

      const wb = new ExcelJS.Workbook();
      wb.creator = 'Proctored Exam System';

      // ── Exam Info sheet (matches upload template exactly) ──────────────────
      const HDR_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
      const LABEL_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6F1' } };
      const INPUT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
      const INPUT_BORDER = { bottom: { style: 'medium', color: { argb: 'FFBFBFBF' } } };

      const info = wb.addWorksheet('Exam Info');
      info.columns = [{ width: 36 }, { width: 30 }, { width: 30 }];

      const r1 = info.addRow(['EXAM CONFIGURATION — Fill Columns B & C', '', '']);
      r1.height = 26;
      ['A1', 'B1', 'C1'].forEach(addr => {
        const c = info.getCell(addr);
        c.fill = HDR_FILL;
        c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
        c.alignment = { vertical: 'middle' };
      });

      const r2 = info.addRow(['Yellow cells are editable. Pick Date (Col B) & Time (Col C) for schedule.', '', '']);
      ['A2', 'B2', 'C2'].forEach(addr => {
        info.getCell(addr).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F5F5' } };
      });
      r2.getCell(1).font = { italic: true, color: { argb: 'FF888888' }, size: 10 };

      const HINT_FONT = { italic: true, color: { argb: 'FF94A3B8' }, size: 9 };
      const addInfoRow = (label, valB = '', hintC = '', isInputC = false) => {
        const r = info.addRow([label, valB, hintC]);
        r.height = 22;
        r.getCell(1).font = { bold: true };
        r.getCell(1).fill = LABEL_FILL;
        r.getCell(1).alignment = { vertical: 'middle' };
        r.getCell(2).fill = INPUT_FILL;
        r.getCell(2).border = INPUT_BORDER;
        r.getCell(2).alignment = { vertical: 'middle' };

        if (isInputC) {
          r.getCell(3).fill = INPUT_FILL;
          r.getCell(3).border = INPUT_BORDER;
          r.getCell(3).alignment = { vertical: 'middle' };
        } else {
          r.getCell(3).font = HINT_FONT;
          r.getCell(3).alignment = { vertical: 'middle' };
        }
      };

      // Rows 3–11 matching the upload parser: B3=examName, B4=subject, B5=dept, B6=sem, B7=duration, B8=start, B9=end, B10=totalQ, B11=passPct
      const startSplit = splitScheduleDateTime(exam.scheduleStart);
      const endSplit = splitScheduleDateTime(exam.scheduleEnd);
      const totalQPerSet = Math.max(...examPapers.map(p => (questionsByPaper[p.id] || []).length), 0);
      addInfoRow('Exam Name *', exam.name || '', '(e.g. Unit 1 Examination)');
      addInfoRow('Subject / Course *', exam.subject || '', '(e.g. Blockchain Technology)');
      addInfoRow('Department * (select from dropdown)', exam.department || '', '(Select from dropdown)');
      addInfoRow('Semester * (select from dropdown)', exam.semester || '', '(Select from dropdown)');
      addInfoRow('Duration (minutes) *', exam.durationMinutes || '45', '(Minutes, e.g. 45 or 60)');
      addInfoRow('Schedule Start Date * (Col B=Date, Col C=Time)', startSplit.date || getTodayDateStr(), startSplit.time, true);
      addInfoRow('Schedule End Date   * (Col B=Date, Col C=Time)', endSplit.date || getTodayDateStr(), endSplit.time, true);
      addInfoRow('Total Questions Per Set *', totalQPerSet || '25', '(e.g. 25 or 30 questions)');
      addInfoRow('Passing Percentage % (e.g. 40)', exam.passingPercentage || 40, '(Minimum % to pass)');

      // Reference sheet for dropdown lists (avoids Excel stripping long inline list formulas)
      const listsSheet = wb.addWorksheet('Lists');
      listsSheet.state = 'hidden';

      const deptList = (departments && departments.length > 0) ? departments : [
        'AI & DS Engineering',
        'Civil Engineering',
        'Civil & Environmental Engineering',
        'Computer Science & Engineering',
        'Electrical Engineering',
        'Electrical & Computer Engineering',
        'Electronics & Telecommunication Engineering',
        'Mechanical Engineering',
        'Mechanical & Mechatronics Engineering',
        'Applied Science & Engineering'
      ];
      deptList.forEach((d, idx) => {
        listsSheet.getCell(`A${idx + 1}`).value = d;
      });

      const semList = [
        'Semester 1', 'Semester 2', 'Semester 3', 'Semester 4',
        'Semester 5', 'Semester 6', 'Semester 7', 'Semester 8'
      ];
      semList.forEach((s, idx) => {
        listsSheet.getCell(`B${idx + 1}`).value = s;
      });

      // Time list: 07:00 AM to 08:00 PM every 15 mins
      TIME_SLOTS.forEach((t, idx) => {
        listsSheet.getCell(`C${idx + 1}`).value = t;
      });

      // Date list: Next 6 months of dates
      DATE_SLOTS.forEach((d, idx) => {
        listsSheet.getCell(`D${idx + 1}`).value = d;
      });

      info.getCell('B5').dataValidation = {
        type: 'list', allowBlank: false,
        formulae: [`Lists!$A$1:$A$${deptList.length}`],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Department', error: 'Please select a department from the dropdown.'
      };
      info.getCell('B6').dataValidation = {
        type: 'list', allowBlank: false,
        formulae: [`Lists!$B$1:$B$${semList.length}`],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Semester', error: 'Please select a semester from the dropdown.'
      };
      info.getCell('B7').dataValidation = {
        type: 'whole', operator: 'greaterThan', formulae: [0],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Duration', error: 'Enter a positive whole number (e.g. 45).'
      };

      // Date dropdown validation for B8 & B9 (displays dropdown arrow in Excel Desktop, Web & Google Sheets)
      const dateValidation = {
        type: 'list',
        allowBlank: false,
        formulae: [`Lists!$D$1:$D$${DATE_SLOTS.length}`],
        showInputMessage: true,
        promptTitle: '📅 Select Exam Date',
        prompt: 'Click the dropdown arrow to pick a date (YYYY-MM-DD), or type directly.',
        showErrorMessage: false,
      };
      info.getCell('B8').dataValidation = dateValidation;
      info.getCell('B9').dataValidation = dateValidation;

      // Time dropdown validations for C8 & C9 (15-min increments from 07:00 AM to 08:00 PM)
      const timeValidation = {
        type: 'list',
        allowBlank: false,
        formulae: [`Lists!$C$1:$C$${TIME_SLOTS.length}`],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Time', error: 'Please select a time from the dropdown.'
      };
      info.getCell('C8').dataValidation = timeValidation;
      info.getCell('C9').dataValidation = timeValidation;
      info.getCell('B10').dataValidation = {
        type: 'whole', operator: 'between', formulae: [1, 200],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Count', error: 'Must be between 1 and 200.'
      };
      info.getCell('B11').dataValidation = {
        type: 'whole', operator: 'between', formulae: [1, 100],
        showErrorMessage: true, errorStyle: 'stop',
        errorTitle: 'Invalid Pass %', error: 'Passing percentage must be between 1 and 100.'
      };

      // ── Set A / B / C / D sheets ────────────────────────────────────────────
      const SET_NAMES = ['Set A', 'Set B', 'Set C', 'Set D'];
      const HDR_FONT = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      const ALT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F8FF' } };

      SET_NAMES.forEach(setName => {
        const sheet = wb.addWorksheet(setName);
        sheet.columns = [
          { width: 5 }, { width: 70 }, { width: 28 }, { width: 28 }, { width: 28 }, { width: 28 }, { width: 17 }, { width: 12 }
        ];

        const hdr = sheet.addRow(['No.', 'Question Text *', 'Option A *', 'Option B *', 'Option C *', 'Option D *', 'Correct (1-4) *', 'Marks']);
        hdr.height = 32;
        hdr.eachCell(cell => {
          cell.fill = HDR_FILL;
          cell.font = HDR_FONT;
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        });
        sheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }];

        // Find the paper matching this set name (Set A, Set B, etc.)
        const setLetter = setName.replace(/set\s*/i, '').trim().toUpperCase(); // e.g. "A"
        const matchingPaper = examPapers.find(p => {
          const t = (p.title || '').trim().toLowerCase();
          const target = setName.toLowerCase();
          return t === target ||
                 t === `set ${setLetter.toLowerCase()}` ||
                 t.endsWith(`set ${setLetter.toLowerCase()}`) ||
                 t.endsWith(` ${setLetter.toLowerCase()}`) ||
                 (t.includes('set') && t.includes(setLetter.toLowerCase()));
        }) || examPapers[SET_NAMES.indexOf(setName)];
        const qs = matchingPaper ? (questionsByPaper[matchingPaper.id] || []) : [];

        // Write questions (up to 100 rows minimum, or actual count)
        const rowCount = Math.max(qs.length, 100);
        for (let i = 0; i < rowCount; i++) {
          const q = qs[i];
          const optA = q?.options?.[0]?.text || '';
          const optB = q?.options?.[1]?.text || '';
          const optC = q?.options?.[2]?.text || '';
          const optD = q?.options?.[3]?.text || '';
          const correct = q != null ? (q.correctOptionIndex + 1) : '';
          const marks = q != null ? (Number(q.marks) > 0 ? Number(q.marks) : 1) : '';

          const row = sheet.addRow([i + 1, q?.questionText || '', optA, optB, optC, optD, correct, marks]);
          row.height = 20;
          row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
          row.getCell(1).font = { color: { argb: 'FF888888' } };
          row.getCell(2).alignment = { wrapText: true, vertical: 'middle' };
          if ((i + 1) % 2 === 0) {
            [2, 3, 4, 5, 6, 7, 8].forEach(col => { row.getCell(col).fill = ALT_FILL; });
          }
          row.getCell(7).dataValidation = {
            type: 'list', allowBlank: true, formulae: ['"1,2,3,4"'],
            showErrorMessage: true, errorStyle: 'stop',
            errorTitle: 'Invalid Answer', error: '1=Option A, 2=Option B, 3=Option C, 4=Option D.'
          };
          row.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' };
          row.getCell(8).alignment = { horizontal: 'center', vertical: 'middle' };
        }
      });

      // Generate and download
      const buf = await wb.xlsx.writeBuffer();
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = (exam.name || 'Exam').replace(/[^a-zA-Z0-9]/g, '_');
      a.href = url;
      a.download = `${safeName}_Questions.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert('Failed to download exam: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteQuestion = async (questionId) => {
    if (!window.confirm("Are you sure you want to delete this question?")) {
      return;
    }

    setLoading(true);
    try {
      await deleteDoc(doc(db, 'questions', questionId));
    } catch (err) {
      console.error("Failed to delete question:", err);
      alert("Failed to delete question: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleUpdatePaperInfo = async (e) => {
    e.preventDefault();
    if (!editPaperTitle || !editPaperSubject || !editPaperDepartment) return;

    setLoading(true);
    try {
      const passPct = Number(editPaperPassingPercentage) > 0 ? Number(editPaperPassingPercentage) : 40;
      await updateDoc(doc(db, 'papers', selectedPaper.id), {
        title: editPaperTitle,
        subject: editPaperSubject,
        department: editPaperDepartment,
        passingPercentage: passPct,
        ...(editPaperDuration ? { durationMinutes: parseInt(editPaperDuration) } : { durationMinutes: null }),
        ...(editPaperScheduleStart ? { scheduleStart: editPaperScheduleStart } : { scheduleStart: null }),
        ...(editPaperScheduleEnd ? { scheduleEnd: editPaperScheduleEnd } : { scheduleEnd: null })
      });
      const paperUpdates = { 
        title: editPaperTitle, 
        subject: editPaperSubject, 
        department: editPaperDepartment, 
        passingPercentage: passPct,
        durationMinutes: editPaperDuration ? parseInt(editPaperDuration) : null, 
        scheduleStart: editPaperScheduleStart || null, 
        scheduleEnd: editPaperScheduleEnd || null 
      };
      setSelectedPaper(prev => ({ ...prev, ...paperUpdates }));
      setPapers(prev => prev.map(p => p.id === selectedPaper.id ? { ...p, ...paperUpdates } : p));
      setShowEditPaperInfo(false);
    } catch (err) {
      console.error("Failed to update paper info:", err);
      alert("Failed to update paper details: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleImportFromBank = async (bankQuestion) => {
    if (!selectedPaper) return;
    setLoading(true);
    try {
      await addDoc(collection(db, 'questions'), {
        paperId: selectedPaper.id,
        questionText: bankQuestion.questionText,
        questionImageUrl: bankQuestion.questionImageUrl || null,
        options: bankQuestion.options,
        correctOptionIndex: bankQuestion.correctOptionIndex,
        marks: Number(bankQuestion.marks) > 0 ? Number(bankQuestion.marks) : 1,
        department: selectedPaper.department || bankQuestion.department,
        subject: selectedPaper.subject || bankQuestion.subject || '',
        order: questions.length,
        importedFromBank: true,
        importedAt: new Date().toISOString(),
      });
      setShowQuestionBank(false);
      alert('✅ Question imported from bank successfully!');
    } catch (e) {
      alert('Failed to import: ' + e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSaveToBank = async (question) => {
    try {
      await addDoc(collection(db, 'question_bank'), {
        questionText: question.questionText,
        questionImageUrl: question.questionImageUrl || null,
        options: question.options,
        correctOptionIndex: question.correctOptionIndex,
        marks: Number(question.marks) > 0 ? Number(question.marks) : 1,
        subject: selectedPaper?.subject || '',
        department: selectedPaper?.department || '',
        tags: [],
        createdById: user?.uid || '',
        createdByEmail: user?.email || '',
        createdBy: user?.name || '',
        createdAt: new Date().toISOString(),
      });
      alert('✅ Question saved to bank!');
    } catch (e) {
      alert('Failed to save to bank: ' + e.message);
    }
  };

  // ── Exam-level handlers ──────────────────────────────────────────────────

  const handleCreateExam = async (e) => {
    e.preventDefault();
    if (!examName || !examSubject || !examDepartment) return;

    const existingConflict = exams.find(ex =>
      ex.department === examDepartment &&
      (ex.semester || 'Semester 7') === (examSemester || 'Semester 7') &&
      ex.subject?.trim().toLowerCase() === examSubject?.trim().toLowerCase()
    );
    if (existingConflict) {
      const confirmProceed = window.confirm(
        `⚠️ SUBJECT CONFLICT DETECTED:\n\n` +
        `An exam named "${existingConflict.name}" already uses the exact subject "${examSubject}" in ${examDepartment} (${examSemester}).\n\n` +
        `The student Android app groups all papers by Subject name into a single exam card. If two exams share the exact same subject, students who finish and submit Unit 1 will be LOCKED OUT of Unit 2 with "Submitted".\n\n` +
        `To keep exams separate for students, please give this exam a distinct subject (e.g. "${examSubject} - ${examName || 'Unit 2'}").\n\n` +
        `Click OK to create anyway, or Cancel to edit the subject.`
      );
      if (!confirmProceed) return;
    }

    setLoading(true);
    try {
      const passPct = Number(examPassingPercentage) > 0 ? Number(examPassingPercentage) : 40;
      const newExamData = {
        name: examName,
        subject: examSubject,
        department: (examDepartments.includes('All') ? 'All' : (examDepartments[0] || examDepartment)),
        departments: examDepartments.length > 0 ? examDepartments : [examDepartment],
        semester: examSemester,
        passingPercentage: passPct,
        ...(examDuration && { durationMinutes: parseInt(examDuration) }),
        ...(examScheduleStart && { scheduleStart: examScheduleStart }),
        ...(examScheduleEnd && { scheduleEnd: examScheduleEnd }),
        status: 'draft',
        isVisible: false,
        isHidden: true,
        createdAt: new Date().toISOString(),
        createdById: user?.uid || null,
        createdBy: user?.name || user?.email || 'Teacher',
        createdByEmail: user?.email || null
      };
      const examRef = await addDoc(collection(db, 'exams'), newExamData);
      setExams(prev => [{ id: examRef.id, ...newExamData }, ...prev]);
      setExpandedExams(prev => ({ ...prev, [examRef.id]: true }));
      setExamName(''); setExamSubject(''); setExamDepartment(user?.department || 'Computer Science & Engineering'); setExamSemester('Semester 7');
      setExamDuration(''); setExamScheduleStart(''); setExamScheduleEnd(''); setExamPassingPercentage('40');
      setShowCreateExam(false);
    } catch (err) {
      alert('Failed to create exam: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleAddPaperSet = async (examId) => {
    if (!newSetTitle.trim()) return;
    const exam = exams.find(ex => ex.id === examId);
    if (!exam) return;
    if (!canModifyExam(exam)) {
      alert("Permission Denied: You can only add paper sets to exams that you created.");
      return;
    }
    const examIsVisible = exam.status === 'published' && exam.isVisible !== false && !exam.isHidden;
    setLoading(true);
    try {
      const paperDocData = {
        title: newSetTitle.trim(),
        examId: examId,
        subject: exam.subject,
        department: exam.department || 'All',
        departments: exam.departments || (exam.department ? [exam.department] : ['All']),
        semester: exam.semester || 'Semester 7',
        passingPercentage: Number(exam.passingPercentage) > 0 ? Number(exam.passingPercentage) : 40,
        ...(exam.durationMinutes && { durationMinutes: exam.durationMinutes }),
        ...(exam.scheduleStart && { scheduleStart: exam.scheduleStart }),
        ...(exam.scheduleEnd && { scheduleEnd: exam.scheduleEnd }),
        status: examIsVisible ? 'published' : 'draft',
        isVisible: examIsVisible,
        isHidden: !examIsVisible,
        createdAt: new Date().toISOString(),
        createdById: exam.createdById || user?.uid || null,
        createdBy: exam.createdBy || user?.name || user?.email || 'Teacher',
        createdByEmail: exam.createdByEmail || user?.email || null
      };
      const paperRef = await addDoc(collection(db, 'papers'), paperDocData);
      setPapers(prev => [{ id: paperRef.id, ...paperDocData }, ...prev]);
      setExpandedExams(prev => ({ ...prev, [examId]: true }));
      setNewSetTitle('');
      setAddingSetToExamId(null);
    } catch (err) {
      alert('Failed to add paper set: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateExam = async (e, examId) => {
    e.preventDefault();
    if (!editExamName || !editExamSubject || !editExamDepartment) return;
    const exam = exams.find(ex => ex.id === examId);
    if (!canModifyExam(exam)) {
      alert("Permission Denied: You can only modify exams that you created.");
      return;
    }

    const existingConflict = exams.find(ex =>
      ex.id !== examId &&
      ex.department === editExamDepartment &&
      (ex.semester || 'Semester 7') === (editExamSemester || 'Semester 7') &&
      ex.subject?.trim().toLowerCase() === editExamSubject?.trim().toLowerCase()
    );
    if (existingConflict) {
      const confirmProceed = window.confirm(
        `⚠️ SUBJECT CONFLICT DETECTED:\n\n` +
        `An exam named "${existingConflict.name}" already uses the subject "${editExamSubject}" in ${editExamDepartment} (${editExamSemester}).\n\n` +
        `The student Android app groups all papers by Subject name into a single exam card. If two exams share the exact same subject, students who finish and submit Unit 1 will be LOCKED OUT of Unit 2 with "Submitted".\n\n` +
        `To keep exams separate for students, please give this exam a distinct subject (e.g. "${editExamSubject} - ${editExamName || 'Unit 2'}").\n\n` +
        `Click OK to update anyway, or Cancel to edit the subject.`
      );
      if (!confirmProceed) return;
    }

    setLoading(true);
    try {
      const passPct = Number(editExamPassingPercentage) > 0 ? Number(editExamPassingPercentage) : 40;
      const updatedExamData = {
        name: editExamName,
        subject: editExamSubject,
        department: (editExamDepartments.includes('All') ? 'All' : (editExamDepartments[0] || editExamDepartment)),
        departments: editExamDepartments.length > 0 ? editExamDepartments : [editExamDepartment],
        semester: editExamSemester,
        passingPercentage: passPct,
        ...(editExamDuration ? { durationMinutes: parseInt(editExamDuration) } : { durationMinutes: null }),
        ...(editExamScheduleStart ? { scheduleStart: editExamScheduleStart } : { scheduleStart: null }),
        ...(editExamScheduleEnd ? { scheduleEnd: editExamScheduleEnd } : { scheduleEnd: null })
      };
      await updateDoc(doc(db, 'exams', examId), updatedExamData);

      // Push shared attributes down to all child papers in one batch
      const examPapers = papers.filter(p => p.examId === examId);
      const childPaperUpdates = {
        subject: editExamSubject,
        department: (editExamDepartments.includes('All') ? 'All' : (editExamDepartments[0] || editExamDepartment)),
        departments: editExamDepartments.length > 0 ? editExamDepartments : [editExamDepartment],
        semester: editExamSemester,
        passingPercentage: passPct,
        ...(editExamDuration ? { durationMinutes: parseInt(editExamDuration) } : { durationMinutes: null }),
        ...(editExamScheduleStart ? { scheduleStart: editExamScheduleStart } : { scheduleStart: null }),
        ...(editExamScheduleEnd ? { scheduleEnd: editExamScheduleEnd } : { scheduleEnd: null })
      };
      await Promise.all(examPapers.map(paper =>
        updateDoc(doc(db, 'papers', paper.id), childPaperUpdates)
      ));

      setExams(prev => prev.map(ex => ex.id === examId ? { ...ex, ...updatedExamData } : ex));
      setPapers(prev => prev.map(p => p.examId === examId ? { ...p, ...childPaperUpdates } : p));
      if (selectedPaper && selectedPaper.examId === examId) {
        setSelectedPaper(prev => ({ ...prev, ...childPaperUpdates }));
      }

      setEditingExamId(null);
      alert(`Exam settings updated and applied to all ${examPapers.length} paper set(s).`);
    } catch (err) {
      alert('Failed to update exam: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteExam = async (examId, e) => {
    e.stopPropagation();
    const exam = exams.find(ex => ex.id === examId);
    if (!canModifyExam(exam)) {
      alert("Permission Denied: You can only delete exams that you created.");
      return;
    }
    const examPapers = papers.filter(p => p.examId === examId);
    if (!window.confirm(`Delete this exam and all ${examPapers.length} paper set(s) + their questions? This cannot be undone.`)) return;
    setLoading(true);
    try {
      for (const paper of examPapers) {
        const qQuery = query(collection(db, 'questions'), where('paperId', '==', paper.id));
        const qSnapshot = await getDocs(qQuery);
        await Promise.all(qSnapshot.docs.map(d => deleteDoc(d.ref)));
        await deleteDoc(doc(db, 'papers', paper.id));
      }
      await deleteDoc(doc(db, 'exams', examId));
      setExams(prev => prev.filter(ex => ex.id !== examId));
      setPapers(prev => prev.filter(p => p.examId !== examId));
      if (selectedPaper && selectedPaper.examId === examId) {
        setSelectedPaper(null);
      }
    } catch (err) {
      alert('Failed to delete exam: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCleanupEmptyExams = async () => {
    try {
      setLoading(true);
      const token = getAuthToken ? await getAuthToken() : (auth.currentUser ? await auth.currentUser.getIdToken(true) : '');
      const prevRes = await fetch(`${API_BASE_URL}/admin/database/prune-empty-exams-preview?days=5`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!prevRes.ok) throw new Error('Failed to fetch preview from backend');
      const prev = await prevRes.json();

      if (prev.emptyExamsToPruneCount === 0) {
        alert('✅ No empty exam templates older than 5 days found in Firebase.');
        setLoading(false);
        return;
      }

      const confirmed = window.confirm(
        `🧹 Remove ${prev.emptyExamsToPruneCount} Empty Exam Templates (>5 Days Old)?\n\n` +
        `These exams are from past weeks and currently have 0 question paper sets.\n` +
        `All active/recent exams (${prev.examsToPreserveCount}) will be preserved.\n` +
        `All past exams remain 100% archived in Supabase Cloud.\n\n` +
        `Proceed to delete these 0-set templates from Firebase?`
      );

      if (!confirmed) {
        setLoading(false);
        return;
      }

      const res = await fetch(`${API_BASE_URL}/admin/database/prune-empty-exams`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ days: 5 })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Cleanup failed');

      alert(`🎉 Successfully removed ${data.deletedExams} empty exam templates from Firebase!`);
      if (refreshExams) refreshExams();
      if (refreshPapers) refreshPapers();
      // Reload local exams state
      getDocs(collection(db, 'exams')).then(snap => {
        const eList = [];
        snap.forEach(d => eList.push({ id: d.id, ...d.data() }));
        setExams(eList.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
      });
    } catch (err) {
      alert('Cleanup Error: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  // Handle Question Image compression
  const handleQuestionFileChange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    try {
      setQuestionCompStat('Compressing image...');
      const res = await compressImageToBase64(file, 800, 0.65);
      setQuestionCompStat(`✅ Compressed: ${res.sizeKb} KB (${res.savedPercent}% saved)`);
      setQuestionFile(res.base64Url);
      setQuestionPreview(res.base64Url);
    } catch (err) {
      console.error(err);
      setQuestionCompStat('❌ Compression failed: ' + err.message);
    }
  };

  // Handle Option Image compression
  const handleOptionFileChange = async (index, e) => {
    const file = e.target.files[0];
    if (!file) return;

    try {
      const updatedOptions = options.map((opt, i) =>
        i === index ? { ...opt, compStat: 'Compressing image...' } : opt
      );
      setOptions(updatedOptions);

      const res = await compressImageToBase64(file, 600, 0.65);

      const nextOptions = options.map((opt, i) =>
        i === index ? {
          ...opt,
          compStat: `✅ ${res.sizeKb} KB (${res.savedPercent}% saved)`,
          file: res.base64Url,
          preview: res.base64Url
        } : opt
      );
      setOptions(nextOptions);
    } catch (err) {
      console.error(err);
      const nextOptions = options.map((opt, i) =>
        i === index ? { ...opt, compStat: '❌ Failed: ' + err.message } : opt
      );
      setOptions(nextOptions);
    }
  };

  const handleAddQuestionSubmit = async (e) => {
    e.preventDefault();
    if (!questionText) return;

    setLoading(true);

    try {
      const questionImageUrl = questionFile || null;
      const optionsData = options.map(opt => ({
        text: opt.text,
        imageUrl: opt.file || null
      }));

      const marksNum = Number(questionMarks) > 0 ? Number(questionMarks) : 1;

      const questionData = {
        paperId: selectedPaper.id,
        questionText,
        questionImageUrl,
        options: optionsData,
        correctOptionIndex: correctOption,
        marks: marksNum,
        department: selectedPaper.department,
        order: questions.length
      };

      await addDoc(collection(db, 'questions'), questionData);

      // Reset fields
      setQuestionText('');
      setQuestionMarks('1');
      setQuestionFile(null);
      setQuestionPreview(null);
      setQuestionCompStat('');
      setOptions([
        { text: '', file: null, preview: null, compStat: '' },
        { text: '', file: null, preview: null, compStat: '' },
        { text: '', file: null, preview: null, compStat: '' },
        { text: '', file: null, preview: null, compStat: '' }
      ]);
      setCorrectOption(0);
    } catch (err) {
      console.error("Failed to add question:", err);
      alert("Failed to add question: " + err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
      
      {/* ── Paper List View ─────────────────────────────────────────────── */}
      {!selectedPaper ? (
        <div>
          {/* Header */}
          <div className="flex-between" style={{ marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
            <div>
              <h3 style={{ fontSize: '1.5rem', margin: 0 }}>MCQ Examination Papers</h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '0.25rem' }}>
                Create an Exam first, then add multiple paper sets under it. All sets share the same subject, department, duration and schedule.
              </p>
            </div>
            <div className="flex-row" style={{ gap: '0.75rem', flexWrap: 'wrap' }}>
              <button
                className="btn btn-secondary"
                style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}
                onClick={handleManualRefresh}
                disabled={loading || isRefreshingPapers}
                title="Sync latest question papers and exams from server"
              >
                {isRefreshingPapers ? '⏳ Syncing...' : '🔄 Refresh Papers'}
              </button>
              <button className="btn btn-primary" onClick={() => { setShowCreateExam(true); setShowCreatePaper(false); }}>
                📋 Create New Exam
              </button>
              <button className="btn btn-secondary" style={{ fontSize: '0.8rem', background: 'linear-gradient(135deg,#059669,#065f46)', color: '#fff' }}
                onClick={() => setShowImportModal(true)}>
                📥 Import from Excel
              </button>
              <button className="btn btn-secondary" style={{ fontSize: '0.8rem' }} onClick={() => { setShowCreatePaper(true); setShowCreateExam(false); }}>
                ➕ Standalone Paper
              </button>
              {isSuperAdmin && (
                <button
                  className="btn btn-secondary"
                  style={{ fontSize: '0.8rem', background: 'rgba(234, 88, 12, 0.12)', color: '#ea580c', border: '1px solid rgba(234, 88, 12, 0.35)', fontWeight: 600 }}
                  onClick={handleCleanupEmptyExams}
                  disabled={loading}
                  title="Remove empty exam templates (>5 days old, 0 sets) from Firebase"
                >
                  🧹 Remove 0-Set Old Exams
                </button>
              )}
            </div>
          </div>

          {/* Excel Import Modal */}
          {showImportModal && (
            <ExamImport
              user={user}
              onClose={() => setShowImportModal(false)}
              onImported={(importedData) => {
                setShowImportModal(false);
                if (importedData?.exam) {
                  setExams(prev => [importedData.exam, ...prev.filter(e => e.id !== importedData.exam.id)]);
                }
                if (Array.isArray(importedData?.papers) && importedData.papers.length > 0) {
                  setPapers(prev => [...importedData.papers, ...prev]);
                  if (importedData.exam?.id) {
                    setExpandedExams(prev => ({ ...prev, [importedData.exam.id]: true }));
                  }
                }
              }}
            />
          )}

          {/* Super Admin Global Filter Controls */}
          {isSuperAdmin && (
            <div className="glass-card" style={{ padding: '1rem 1.25rem', marginBottom: '1.5rem', display: 'flex', gap: '1.25rem', alignItems: 'center', flexWrap: 'wrap', background: 'rgba(79, 70, 229, 0.04)', borderColor: 'rgba(79, 70, 229, 0.2)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontSize: '1.1rem' }}>🛡️</span>
                <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-primary)' }}>Super Admin Filters:</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: 1, minWidth: '220px' }}>
                <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 500 }}>Department:</label>
                <select
                  className="input-field"
                  value={superAdminDeptFilter}
                  onChange={e => setSuperAdminDeptFilter(e.target.value)}
                  style={{ padding: '0.4rem 0.75rem', fontSize: '0.85rem' }}
                >
                  <option value="All">All Departments ({exams.length})</option>
                  {departments.map(d => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: 1, minWidth: '220px' }}>
                <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 500 }}>Faculty Creator:</label>
                <select
                  className="input-field"
                  value={superAdminTeacherFilter}
                  onChange={e => setSuperAdminTeacherFilter(e.target.value)}
                  style={{ padding: '0.4rem 0.75rem', fontSize: '0.85rem' }}
                >
                  <option value="All">All Faculty / Teachers</option>
                  {uniqueCreators.map(c => (
                    <option key={c.id} value={c.id}>{c.name} {c.dept ? `(${c.dept})` : ''}</option>
                  ))}
                </select>
              </div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginLeft: 'auto' }}>
                Showing <strong>{filteredExams.length}</strong> of {exams.length} exams
              </div>
            </div>
          )}

          {/* Teacher Scope Info Banner */}
          {!isSuperAdmin && (
            <div style={{ marginBottom: '1.25rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 1rem', background: 'rgba(99, 102, 241, 0.06)', borderRadius: '10px', border: '1px solid rgba(99, 102, 241, 0.18)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                <span>👨‍🏫</span>
                <span>Logged in as <strong>{user?.name || 'Faculty'}</strong> ({Array.isArray(user?.departments) && user.departments.length > 0 ? user.departments.join(', ') : (user?.department || 'Faculty Department')}) — <em>Showing question papers created by you ({filteredExams.length})</em></span>
              </div>
            </div>
          )}

          {/* Create Exam Form */}
          {showCreateExam && (
            <div className="glass-card" style={{ marginBottom: '2rem', padding: '1.75rem' }}>
              <h4 style={{ marginBottom: '1.25rem' }}>📋 New Exam Configuration</h4>
              <form onSubmit={handleCreateExam}>
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                  <input type="text" className="input-field" placeholder="Exam Name (e.g. Data Structures Mid-Sem)" value={examName} onChange={e => setExamName(e.target.value)} style={{ flex: 2, minWidth: '220px' }} required disabled={loading} />
                  <input type="text" className="input-field" placeholder="Subject / Course Name (e.g. Data Structures)" value={examSubject} onChange={e => setExamSubject(e.target.value)} style={{ flex: 2, minWidth: '200px' }} required disabled={loading} />
                  <select className="input-field" value={examDepartment} onChange={e => setExamDepartment(e.target.value)} style={{ flex: 1, minWidth: '200px' }} required disabled={loading}>
                    {departments.map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>

                  <select className="input-field" value={examSemester} onChange={e => setExamSemester(e.target.value)} style={{ flex: 1, minWidth: '150px' }} required disabled={loading}>
                    <option value="Semester 1">Semester 1</option>
                    <option value="Semester 2">Semester 2</option>
                    <option value="Semester 3">Semester 3</option>
                    <option value="Semester 4">Semester 4</option>
                    <option value="Semester 5">Semester 5</option>
                    <option value="Semester 6">Semester 6</option>
                    <option value="Semester 7">Semester 7</option>
                    <option value="Semester 8">Semester 8</option>
                  </select>
                </div>

                {/* Multi-Branch Selector for Common Subjects */}
                <div style={{ marginBottom: '1rem', background: 'rgba(255,255,255,0.03)', padding: '0.75rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                      🏛️ Target Branches (Select all applicable for Common Subjects like Maths / UHV):
                    </span>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem', background: examDepartments.includes('All') ? 'var(--primary, #6366f1)' : 'transparent', color: examDepartments.includes('All') ? '#fff' : 'inherit' }}
                        onClick={() => {
                          setExamDepartments(['All']);
                          setExamDepartment('All');
                        }}
                      >
                        🌐 All Branches
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
                        onClick={() => {
                          const userDept = user?.department || departments[0] || 'Computer Science & Engineering';
                          setExamDepartments([userDept]);
                          setExamDepartment(userDept);
                        }}
                      >
                        🎯 Only My Dept
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                    {departments.map(d => {
                      const isSelected = examDepartments.includes('All') || examDepartments.includes(d);
                      return (
                        <label
                          key={d}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.35rem',
                            fontSize: '0.75rem',
                            padding: '0.25rem 0.6rem',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            background: isSelected ? 'rgba(99, 102, 241, 0.2)' : 'rgba(255,255,255,0.04)',
                            border: `1px solid ${isSelected ? 'rgba(99, 102, 241, 0.5)' : 'rgba(255,255,255,0.1)'}`,
                            color: isSelected ? '#a5b4fc' : 'var(--text-secondary)'
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={examDepartments.includes('All')}
                            onChange={(e) => {
                              if (e.target.checked) {
                                const next = [...examDepartments.filter(x => x !== 'All'), d];
                                setExamDepartments(next);
                                setExamDepartment(next[0] || 'All');
                              } else {
                                const next = examDepartments.filter(x => x !== d && x !== 'All');
                                setExamDepartments(next.length > 0 ? next : [departments[0]]);
                                setExamDepartment(next[0] || departments[0]);
                              }
                            }}
                          />
                          {d}
                        </label>
                      );
                    })}
                  </div>
                </div>

                {examSubject && exams.some(ex =>
                  ex.department === examDepartment &&
                  (ex.semester || 'Semester 7') === (examSemester || 'Semester 7') &&
                  ex.subject?.trim().toLowerCase() === examSubject?.trim().toLowerCase()
                ) && (
                  <div style={{ padding: '0.65rem 0.9rem', background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.4)', borderRadius: '8px', color: '#fca5a5', fontSize: '0.82rem', width: '100%', marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <span>⚠️ <strong>Subject Conflict:</strong> Another exam in {examDepartment} already has subject "<strong>{examSubject}</strong>". The student app groups papers by Subject; identical subjects will merge into 1 pool and lock students out of Unit 2.</span>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: '0.25rem 0.6rem', fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                      onClick={() => setExamSubject(prev => `${prev.trim()} - ${examName.trim() || 'Unit 2'}`)}
                    >
                      ✨ Differentiate: "{examSubject.trim()} - {examName.trim() || 'Unit 2'}"
                    </button>
                  </div>
                )}
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: '140px' }}>
                    <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Pass % (Threshold)</label>
                    <input type="number" className="input-field" placeholder="e.g. 40" value={examPassingPercentage} onChange={e => setExamPassingPercentage(e.target.value)} min="1" max="100" disabled={loading} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: '140px' }}>
                    <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Duration (mins)</label>
                    <input type="number" className="input-field" placeholder="e.g. 45" value={examDuration} onChange={e => setExamDuration(e.target.value)} min="1" disabled={loading} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: '185px' }}>
                    <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Schedule Start</label>
                    <input type="datetime-local" className="input-field" value={examScheduleStart} onChange={e => setExamScheduleStart(e.target.value)} disabled={loading} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: '185px' }}>
                    <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Schedule End</label>
                    <input type="datetime-local" className="input-field" value={examScheduleEnd} onChange={e => setExamScheduleEnd(e.target.value)} disabled={loading} />
                  </div>
                  <button type="submit" className="btn btn-primary" disabled={loading}>{loading ? 'Creating...' : '✅ Create Exam'}</button>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowCreateExam(false)}>Cancel</button>
                </div>
              </form>
            </div>
          )}

          {/* Legacy standalone paper form */}
          {showCreatePaper && (
            <div className="glass-card" style={{ marginBottom: '2rem', padding: '2rem' }}>
              <h4 style={{ marginBottom: '1rem' }}>Create Standalone Paper (Legacy)</h4>
              <form onSubmit={handleCreatePaperSubmit} style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <input type="text" className="input-field" placeholder="Paper Title (e.g. Set A)" value={paperTitle} onChange={(e) => setPaperTitle(e.target.value)} style={{ flex: 1, minWidth: '200px' }} required disabled={loading} />
                <input type="text" className="input-field" placeholder="Subject / Exam Name (e.g. Data Structures)" value={paperSubject} onChange={(e) => setPaperSubject(e.target.value)} style={{ flex: 1, minWidth: '220px' }} required disabled={loading} />
                <select className="input-field" value={paperDepartment} onChange={(e) => setPaperDepartment(e.target.value)} style={{ flex: 1, minWidth: '200px' }} required disabled={loading}>
                  {departments.map(d => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: '140px' }}>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Duration (mins)</label>
                  <input type="number" className="input-field" placeholder="e.g. 45" value={paperDuration} onChange={(e) => setPaperDuration(e.target.value)} min="1" disabled={loading} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: '180px' }}>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Schedule Start</label>
                  <input type="datetime-local" className="input-field" value={paperScheduleStart} onChange={(e) => setPaperScheduleStart(e.target.value)} disabled={loading} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: '180px' }}>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Schedule End</label>
                  <input type="datetime-local" className="input-field" value={paperScheduleEnd} onChange={(e) => setPaperScheduleEnd(e.target.value)} disabled={loading} />
                </div>
                <button type="submit" className="btn btn-primary" disabled={loading}>{loading ? 'Creating...' : 'Save Paper Draft'}</button>
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreatePaper(false)}>Cancel</button>
              </form>
            </div>
          )}

          {/* Empty State Banner */}
          {filteredExams.length === 0 && (
            <div className="glass-card" style={{ padding: '3.5rem 2rem', textAlign: 'center' }}>
              <div style={{ fontSize: '2.8rem', marginBottom: '0.75rem' }}>📝</div>
              <h4 style={{ fontSize: '1.25rem', marginBottom: '0.5rem', color: 'var(--text-primary)' }}>
                {isSuperAdmin ? 'No Question Papers Found Matching Filters' : 'No Question Papers Created Yet'}
              </h4>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', maxWidth: '520px', margin: '0 auto 1.5rem auto', lineHeight: 1.5 }}>
                {isSuperAdmin
                  ? 'Try selecting "All Departments" and "All Faculty" from the filter bar above.'
                  : `You are currently logged into the ${user?.department || 'Faculty'} console. Papers created by other departments are strictly segregated. Click below to author or import your first question paper.`}
              </p>
              {!isSuperAdmin && (
                <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                  <button className="btn btn-primary" onClick={() => { setShowCreateExam(true); setShowCreatePaper(false); }}>
                    📋 Create Your First Exam
                  </button>
                  <button className="btn btn-secondary" style={{ background: 'linear-gradient(135deg,#059669,#065f46)', color: '#fff' }} onClick={() => setShowImportModal(true)}>
                    📥 Import from Excel
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ── Exam Groups ─────────────────────────────────────────────── */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            {filteredExams.map(exam => {
              const examPapers = papers.filter(p => p.examId === exam.id);
              const isExpanded = !!expandedExams[exam.id];
              const isEditingThisExam = editingExamId === exam.id;
              const isExamStarted = exam.isStarted === true;
              const isExamVisible = (exam.status === 'published' || (examPapers.length > 0 && examPapers.every(p => p.status === 'published'))) && exam.isVisible !== false && !exam.isHidden;
              const anyPublished = examPapers.some(p => p.status === 'published' && p.isVisible !== false && !p.isHidden);
              const canEditThis = canModifyExam(exam);

              return (
                <div key={exam.id} className="glass-card" style={{ padding: '1.5rem' }}>
                  {/* Exam header row */}
                  <div className="flex-between" style={{ alignItems: 'flex-start', marginBottom: (isExpanded || isExamStarted) ? '1.25rem' : '0' }}>
                    <div style={{ flex: 1, cursor: 'pointer' }} onClick={() => setExpandedExams(prev => ({ ...prev, [exam.id]: !prev[exam.id] }))}>
                      <div className="flex-row" style={{ gap: '0.75rem', alignItems: 'center', marginBottom: '0.4rem', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '1.1rem' }}>{isExpanded ? '▼' : '▶'}</span>
                        <h4 style={{ fontSize: '1.15rem', margin: 0 }}>{exam.name}</h4>
                        {isExamStarted ? (
                          <span className="badge badge-success" style={{ background: '#059669', color: '#ffffff', fontWeight: 'bold' }}>
                            🟢 Live in Room (OTP: {exam.examOtp || 'Active'})
                          </span>
                        ) : (
                          <span className={`badge ${isExamVisible ? 'badge-success' : anyPublished ? 'badge-warning' : 'badge-warning'}`} style={!isExamVisible ? { background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' } : {}}>
                            {isExamVisible ? '👁️ Published (Ready to Start)' : anyPublished ? 'Partial Visible' : '🔒 Hidden from App'}
                          </span>
                        )}
                        <span className="badge" style={{ background: 'rgba(99,102,241,0.15)', color: '#818cf8' }}>
                          {examPapers.length} set{examPapers.length !== 1 ? 's' : ''}
                        </span>
                        {isSuperAdmin && exam.createdBy && (
                          <span className="badge" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', fontSize: '0.72rem' }}>
                            👤 By: {exam.createdBy}
                          </span>
                        )}
                      </div>
                      <p style={{ color: 'var(--text-secondary)', fontSize: '0.82rem', margin: 0, paddingLeft: '1.75rem' }}>
                        📚 {exam.subject} &nbsp;|&nbsp; 🏛️ {exam.department} {exam.semester ? `(${exam.semester})` : ''}
                        {exam.durationMinutes && <> &nbsp;|&nbsp; ⏱️ {exam.durationMinutes} min</>}
                        {exam.scheduleStart && <> &nbsp;|&nbsp; 🗓️ {formatScheduleDate(exam.scheduleStart)} → {formatScheduleDate(exam.scheduleEnd)}</>}
                      </p>
                    </div>

                    <div className="flex-row" style={{ gap: '0.5rem', marginLeft: '1rem', alignItems: 'center', flexWrap: 'nowrap' }}>
                      {isExamStarted ? (
                        <button
                          className="btn btn-danger"
                          style={{ fontSize: '0.8rem', padding: '0.4rem 0.85rem', fontWeight: 'bold', whiteSpace: 'nowrap' }}
                          onClick={(e) => { e.stopPropagation(); handleEndExamSession(exam); }}
                          disabled={loading || !canEditThis}
                        >
                          ⏹️ End Session
                        </button>
                      ) : (
                        <button
                          className="btn btn-primary"
                          style={{ fontSize: '0.8rem', padding: '0.4rem 0.85rem', background: 'linear-gradient(135deg,#059669,#047857)', fontWeight: 'bold', whiteSpace: 'nowrap' }}
                          onClick={(e) => { e.stopPropagation(); handleStartExamSession(exam); }}
                          disabled={loading || !canEditThis}
                          title="Start exam session and generate 6-digit room key OTP for students"
                        >
                          ▶️ Start Exam (OTP)
                        </button>
                      )}

                      <button
                        className="btn btn-secondary"
                        style={{
                          fontSize: '0.78rem',
                          padding: '0.35rem 0.75rem',
                          background: isExamVisible ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                          color: isExamVisible ? '#10b981' : '#f87171',
                          border: isExamVisible ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(239, 68, 68, 0.3)',
                          whiteSpace: 'nowrap'
                        }}
                        onClick={(e) => { e.stopPropagation(); handleToggleExamVisibility(exam); }}
                        disabled={loading || !canEditThis}
                        title={isExamVisible ? 'Hide all sets of this exam from student app' : 'Publish and make all sets visible to students'}
                      >
                        {isExamVisible ? '👁️ Visible' : '🔒 Hidden'}
                      </button>

                      <ActionMenu actions={[
                        { icon: '📥', label: 'Download .xlsx', onClick: (e) => handleDownloadExamAsExcel(exam, e) },
                        canEditThis && {
                          icon: '✏️',
                          label: 'Edit Exam Details',
                          onClick: () => {
                            setEditingExamId(exam.id);
                            setEditExamName(exam.name);
                            setEditExamSubject(exam.subject);
                            setEditExamDepartment(exam.department);
                            setEditExamDepartments(Array.isArray(exam.departments) && exam.departments.length > 0 ? exam.departments : [exam.department || 'All']);
                            setEditExamSemester(exam.semester || 'Semester 7');
                            setEditExamDuration(exam.durationMinutes || '');
                            setEditExamScheduleStart(exam.scheduleStart || '');
                            setEditExamScheduleEnd(exam.scheduleEnd || '');
                            setEditExamPassingPercentage(exam.passingPercentage ? String(exam.passingPercentage) : '40');
                            setExpandedExams(prev => ({ ...prev, [exam.id]: true }));
                          }
                        },
                        canEditThis && 'divider',
                        canEditThis && {
                          icon: '🗑️',
                          label: 'Delete Exam',
                          onClick: (e) => handleDeleteExam(exam.id, e),
                          danger: true,
                          disabled: loading
                        }
                      ]} />
                    </div>
                  </div>

                  {/* Prominent Active Exam OTP Room Banner */}
                  {isExamStarted && (
                    <div style={{
                      background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(6, 95, 70, 0.2))',
                      border: '1px solid rgba(16, 185, 129, 0.4)',
                      borderRadius: '10px',
                      padding: '1rem 1.25rem',
                      marginBottom: isExpanded ? '1.25rem' : '0',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '1rem'
                    }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.2rem' }}>
                          <span style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#10b981', letterSpacing: '0.5px' }}>● EXAM IN PROGRESS IN ROOM</span>
                          <span className="badge badge-success" style={{ fontSize: '0.7rem' }}>Students Can Enter</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>Room OTP Key:</span>
                          <span style={{ fontSize: '1.75rem', fontWeight: '900', letterSpacing: '4px', color: '#34d399', fontFamily: 'monospace' }}>
                            {exam.examOtp || '------'}
                          </span>
                        </div>
                      </div>

                      <div className="flex-row" style={{ gap: '0.5rem' }}>
                        <button className="btn btn-secondary" style={{ fontSize: '0.78rem', padding: '0.4rem 0.8rem' }} onClick={() => { navigator.clipboard.writeText(exam.examOtp || ''); alert(`Room OTP ${exam.examOtp} copied!`); }}>
                          📋 Copy OTP
                        </button>
                        <button className="btn btn-secondary" style={{ fontSize: '0.78rem', padding: '0.4rem 0.8rem' }} onClick={() => handleRegenerateOtp(exam)} disabled={loading}>
                          🔄 New OTP
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Inline Edit Exam Settings form */}
                  {isEditingThisExam && (
                    <form onSubmit={e => handleUpdateExam(e, exam.id)} style={{ background: 'rgba(0,0,0,0.15)', borderRadius: '8px', padding: '1.25rem', marginBottom: '1.25rem' }}>
                      <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '0.85rem' }}>
                        ⚡ Saving will update all {examPapers.length} paper set(s) automatically.
                      </p>
                      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                        <input type="text" className="input-field" placeholder="Exam Name" value={editExamName} onChange={e => setEditExamName(e.target.value)} style={{ flex: 2, minWidth: '180px' }} required disabled={loading} />
                        <input type="text" className="input-field" placeholder="Subject / Course" value={editExamSubject} onChange={e => setEditExamSubject(e.target.value)} style={{ flex: 2, minWidth: '180px' }} required disabled={loading} />
                        <select className="input-field" value={editExamDepartment} onChange={e => setEditExamDepartment(e.target.value)} style={{ flex: 1, minWidth: '190px' }} required disabled={loading}>
                          {departments.map(d => (
                            <option key={d} value={d}>{d}</option>
                          ))}
                        </select>
      
                        <select className="input-field" value={editExamSemester} onChange={e => setEditExamSemester(e.target.value)} style={{ flex: 1, minWidth: '140px' }} required disabled={loading}>
                          <option value="Semester 1">Semester 1</option>
                          <option value="Semester 2">Semester 2</option>
                          <option value="Semester 3">Semester 3</option>
                          <option value="Semester 4">Semester 4</option>
                          <option value="Semester 5">Semester 5</option>
                          <option value="Semester 6">Semester 6</option>
                          <option value="Semester 7">Semester 7</option>
                          <option value="Semester 8">Semester 8</option>
                        </select>
                      </div>

                      {/* Multi-Branch Selector for Common Subjects */}
                      <div style={{ marginBottom: '1rem', background: 'rgba(255,255,255,0.03)', padding: '0.75rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                          <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                            🏛️ Target Branches (Select all applicable for Common Subjects like Maths / UHV):
                          </span>
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem', background: editExamDepartments.includes('All') ? 'var(--primary, #6366f1)' : 'transparent', color: editExamDepartments.includes('All') ? '#fff' : 'inherit' }}
                              onClick={() => {
                                setEditExamDepartments(['All']);
                                setEditExamDepartment('All');
                              }}
                            >
                              🌐 All Branches
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
                              onClick={() => {
                                const userDept = user?.department || departments[0] || 'Computer Science & Engineering';
                                setEditExamDepartments([userDept]);
                                setEditExamDepartment(userDept);
                              }}
                            >
                              🎯 Only My Dept
                            </button>
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                          {departments.map(d => {
                            const isSelected = editExamDepartments.includes('All') || editExamDepartments.includes(d);
                            return (
                              <label
                                key={d}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.35rem',
                                  fontSize: '0.75rem',
                                  padding: '0.25rem 0.6rem',
                                  borderRadius: '6px',
                                  cursor: 'pointer',
                                  background: isSelected ? 'rgba(99, 102, 241, 0.2)' : 'rgba(255,255,255,0.04)',
                                  border: `1px solid ${isSelected ? 'rgba(99, 102, 241, 0.5)' : 'rgba(255,255,255,0.1)'}`,
                                  color: isSelected ? '#a5b4fc' : 'var(--text-secondary)'
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  disabled={editExamDepartments.includes('All')}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      const next = [...editExamDepartments.filter(x => x !== 'All'), d];
                                      setEditExamDepartments(next);
                                      setEditExamDepartment(next[0] || 'All');
                                    } else {
                                      const next = editExamDepartments.filter(x => x !== d && x !== 'All');
                                      setEditExamDepartments(next.length > 0 ? next : [departments[0]]);
                                      setEditExamDepartment(next[0] || departments[0]);
                                    }
                                  }}
                                />
                                {d}
                              </label>
                            );
                          })}
                        </div>
                      </div>

                      {editExamSubject && exams.some(ex =>
                        ex.id !== exam.id &&
                        ex.department === editExamDepartment &&
                        (ex.semester || 'Semester 7') === (editExamSemester || 'Semester 7') &&
                        ex.subject?.trim().toLowerCase() === editExamSubject?.trim().toLowerCase()
                      ) && (
                        <div style={{ padding: '0.65rem 0.9rem', background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.4)', borderRadius: '8px', color: '#fca5a5', fontSize: '0.82rem', width: '100%', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                          <span>⚠️ <strong>Subject Conflict:</strong> Another exam in this department already uses subject "<strong>{editExamSubject}</strong>". Differentiate to prevent student app lockouts.</span>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: '0.25rem 0.6rem', fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                            onClick={() => setEditExamSubject(prev => `${prev.trim()} - ${editExamName.trim() || 'Unit 2'}`)}
                          >
                            ✨ Differentiate: "{editExamSubject.trim()} - {editExamName.trim() || 'Unit 2'}"
                          </button>
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: '110px' }}>
                          <label style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Pass %</label>
                          <input type="number" className="input-field" placeholder="40" value={editExamPassingPercentage} onChange={e => setEditExamPassingPercentage(e.target.value)} min="1" max="100" disabled={loading} />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: '130px' }}>
                          <label style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Duration (mins)</label>
                          <input type="number" className="input-field" placeholder="45" value={editExamDuration} onChange={e => setEditExamDuration(e.target.value)} min="1" disabled={loading} />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: '175px' }}>
                          <label style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Schedule Start</label>
                          <input type="datetime-local" className="input-field" value={editExamScheduleStart} onChange={e => setEditExamScheduleStart(e.target.value)} disabled={loading} />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: '175px' }}>
                          <label style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Schedule End</label>
                          <input type="datetime-local" className="input-field" value={editExamScheduleEnd} onChange={e => setEditExamScheduleEnd(e.target.value)} disabled={loading} />
                        </div>
                        <button type="submit" className="btn btn-primary" disabled={loading}>{loading ? 'Saving...' : '💾 Save & Propagate'}</button>
                        <button type="button" className="btn btn-secondary" onClick={() => setEditingExamId(null)}>Cancel</button>
                      </div>
                    </form>
                  )}

                  {/* Expanded paper sets list */}
                  {isExpanded && (
                    <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
                      {examPapers.length === 0 && (
                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', textAlign: 'center', padding: '1rem 0' }}>
                          No paper sets yet. Add one below.
                        </p>
                      )}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginBottom: '1rem' }}>
                        {examPapers.map((paper, idx) => {
                          const isPaperVisible = paper.status === 'published' && paper.isVisible !== false && !paper.isHidden;
                          return (
                            <div key={paper.id} style={{ display: 'flex', flexDirection: 'column' }}>
                              <div className="flex-between" style={{ padding: '0.85rem 1rem', background: 'rgba(0,0,0,0.12)', borderRadius: '8px', border: '1px solid var(--border-color)', ...(duplicatingPaperId === paper.id ? { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 } : {}) }}>
                                <div>
                                  <span style={{ fontWeight: 500, fontSize: '0.92rem' }}>Set {idx + 1}: {paper.title}</span>
                                  <span style={{ marginLeft: '0.75rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Created {formatCreatedDate(paper.createdAt)}</span>
                                </div>
                                <div className="flex-row" style={{ gap: '0.5rem', alignItems: 'center' }}>
                                  <span className={`badge ${isPaperVisible ? 'badge-success' : 'badge-warning'}`} style={{ fontSize: '0.72rem', ...(isPaperVisible ? {} : { background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }) }}>
                                    {isPaperVisible ? '👁️ Visible' : '🔒 Hidden'}
                                  </span>
                                  <button className="btn btn-secondary" style={{ padding: '0.3rem 0.75rem', fontSize: '0.78rem' }} onClick={() => setSelectedPaper(paper)}>
                                    Open
                                  </button>
                                  <ActionMenu actions={[
                                    {
                                      icon: '🖨️',
                                      label: 'Download / Print Set',
                                      onClick: async () => {
                                        try {
                                          let setQuestions = [];
                                          if (activeDataSource === 'supabase') {
                                            const token = getAuthToken ? await getAuthToken() : (auth.currentUser ? await auth.currentUser.getIdToken() : '');
                                            const headers = token ? { Authorization: `Bearer ${token}` } : {};
                                            const res = await fetch(`${API_BASE_URL}/admin/archive/paper-questions/${paper.id}`, { headers });
                                            if (res.ok) {
                                              const data = await res.json();
                                              setQuestions = data.questions || [];
                                            }
                                          } else {
                                            const qSnap = await getDocs(query(collection(db, 'questions'), where('paperId', '==', paper.id)));
                                            qSnap.forEach(d => setQuestions.push({ id: d.id, ...d.data() }));
                                            setQuestions.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
                                          }
                                          handleDownloadPaper(paper, setQuestions);
                                        } catch (err) {
                                          alert('Failed to load questions for download: ' + err.message);
                                        }
                                      }
                                    },
                                    {
                                      icon: isPaperVisible ? '🔒' : '👁️',
                                      label: isPaperVisible ? 'Hide from App' : 'Publish Set',
                                      onClick: (e) => handleTogglePaperVisibility(paper, e),
                                      disabled: loading
                                    },
                                    {
                                      icon: '⧉',
                                      label: 'Duplicate Set',
                                      onClick: () => { setDuplicatingPaperId(paper.id); setDuplicatePaperTitle(paper.title + ' (Copy)'); }
                                    },
                                    'divider',
                                    {
                                      icon: '🗑️',
                                      label: 'Delete Set',
                                      onClick: (e) => handleDeletePaper(paper.id, e),
                                      danger: true,
                                      disabled: loading
                                    }
                                  ]} />
                                </div>
                              </div>
                              {duplicatingPaperId === paper.id && (
                                <div className="flex-row" style={{ gap: '0.5rem', padding: '0.75rem 1rem', background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border-color)', borderTop: 'none', borderBottomLeftRadius: '8px', borderBottomRightRadius: '8px' }}>
                                  <input type="text" className="input-field" value={duplicatePaperTitle} onChange={e => setDuplicatePaperTitle(e.target.value)} style={{ flex: 1, padding: '0.4rem 0.75rem', fontSize: '0.85rem' }} autoFocus />
                                  <button className="btn btn-primary" style={{ padding: '0.4rem 0.75rem', fontSize: '0.8rem' }} onClick={() => handleDuplicatePaper(paper)}>Confirm Duplicate</button>
                                  <button className="btn btn-secondary" style={{ padding: '0.4rem 0.75rem', fontSize: '0.8rem' }} onClick={() => setDuplicatingPaperId(null)}>Cancel</button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Add paper set inline */}
                      {addingSetToExamId === exam.id ? (
                        <div className="flex-row" style={{ gap: '0.75rem', alignItems: 'center' }}>
                          <input type="text" className="input-field" placeholder="Set title (e.g. Set A, Set B...)" value={newSetTitle} onChange={e => setNewSetTitle(e.target.value)} style={{ flex: 1 }} autoFocus disabled={loading} />
                          <button className="btn btn-primary" style={{ whiteSpace: 'nowrap' }} onClick={() => handleAddPaperSet(exam.id)} disabled={loading || !newSetTitle.trim()}>{loading ? 'Adding...' : '✅ Add Set'}</button>
                          <button className="btn btn-secondary" onClick={() => { setAddingSetToExamId(null); setNewSetTitle(''); }}>Cancel</button>
                        </div>
                      ) : (
                        <button className="btn btn-secondary" style={{ fontSize: '0.82rem' }} onClick={() => setAddingSetToExamId(exam.id)}>
                          ➕ Add Paper Set
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* ── Ungrouped / Standalone Papers ──────────────────────────── */}
          {papers.filter(p => !p.examId && (isSuperAdmin || canModifyPaper(p))).length > 0 && (
            <div style={{ marginTop: '2rem' }}>
              <h4 style={{ fontSize: '1rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>📄 Standalone Papers</h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {papers.filter(p => !p.examId && (isSuperAdmin || canModifyPaper(p))).map(paper => {
                  const isPaperVisible = paper.status === 'published' && paper.isVisible !== false && !paper.isHidden;
                  const isPaperStarted = paper.isStarted === true;
                  const canEditPaper = canModifyPaper(paper);
                  return (
                    <div key={paper.id} style={{ display: 'flex', flexDirection: 'column' }}>
                      <div className="glass-card flex-between" style={{ padding: '1.25rem 1.5rem', cursor: 'pointer', ...(duplicatingPaperId === paper.id ? { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 } : {}) }} onClick={() => setSelectedPaper(paper)}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem' }}>
                            <h4 style={{ fontSize: '1.1rem', margin: 0 }}>{paper.title}</h4>
                            {isPaperStarted && (
                              <span className="badge badge-success" style={{ fontSize: '0.72rem' }}>
                                🟢 OTP: {paper.examOtp || 'Active'}
                              </span>
                            )}
                          </div>
                          <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                            Department: <strong>{paper.department}</strong> | Created: {formatCreatedDate(paper.createdAt)}
                          </p>
                        </div>
                        <div className="flex-row" style={{ gap: '0.5rem', alignItems: 'center' }}>
                          {isPaperStarted ? (
                            <button className="btn btn-danger" style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem', whiteSpace: 'nowrap' }} onClick={e => { e.stopPropagation(); handleEndPaperSession(paper, e); }} disabled={loading || !canEditPaper}>
                              ⏹️ End Session
                            </button>
                          ) : (
                            <button className="btn btn-primary" style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem', background: 'linear-gradient(135deg,#059669,#047857)', whiteSpace: 'nowrap' }} onClick={e => { e.stopPropagation(); handleStartPaperSession(paper, e); }} disabled={loading || !canEditPaper}>
                              ▶️ Start Exam (OTP)
                            </button>
                          )}
                          <span className={`badge ${isPaperVisible ? 'badge-success' : 'badge-warning'}`} style={!isPaperVisible ? { background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' } : {}}>
                            {isPaperVisible ? '👁️ Visible' : '🔒 Hidden'}
                          </span>
                          <button className="btn btn-secondary" style={{ padding: '0.4rem 0.85rem', fontSize: '0.85rem' }} onClick={e => { e.stopPropagation(); setSelectedPaper(paper); }}>
                            Open
                          </button>
                          <ActionMenu actions={[
                            {
                              icon: isPaperVisible ? '🔒' : '👁️',
                              label: isPaperVisible ? 'Hide from App' : 'Publish Paper',
                              onClick: (e) => handleTogglePaperVisibility(paper, e),
                              disabled: loading || !canEditPaper
                            },
                            {
                              icon: '⧉',
                              label: 'Duplicate Paper',
                              onClick: () => { setDuplicatingPaperId(paper.id); setDuplicatePaperTitle(paper.title + ' (Copy)'); }
                            },
                            canEditPaper && 'divider',
                            canEditPaper && {
                              icon: '🗑️',
                              label: 'Delete Paper',
                              onClick: (e) => handleDeletePaper(paper.id, e),
                              danger: true,
                              disabled: loading
                            }
                          ]} />
                        </div>
                      </div>
                      {duplicatingPaperId === paper.id && (
                        <div className="flex-row" style={{ gap: '0.5rem', padding: '1rem 1.5rem', background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border-color)', borderTop: 'none', borderBottomLeftRadius: '10px', borderBottomRightRadius: '10px' }}>
                          <input type="text" className="input-field" value={duplicatePaperTitle} onChange={e => setDuplicatePaperTitle(e.target.value)} style={{ flex: 1 }} autoFocus />
                          <button className="btn btn-primary" onClick={() => handleDuplicatePaper(paper)}>Confirm Duplicate</button>
                          <button className="btn btn-secondary" onClick={() => setDuplicatingPaperId(null)}>Cancel</button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {exams.length === 0 && papers.filter(p => !p.examId).length === 0 && (
            <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
              <p style={{ fontSize: '1.1rem', marginBottom: '0.5rem' }}>No exams yet.</p>
              <p style={{ fontSize: '0.85rem' }}>Click <strong>📋 Create New Exam</strong> to get started.</p>
            </div>
          )}
        </div>
      ) : (
        
        /* Selected Paper Detail / Editor View */
        <div>
          <div className="flex-between" style={{ marginBottom: '2rem' }}>
            <button className="btn btn-secondary" onClick={() => setSelectedPaper(null)}>
              ⬅️ Back to Papers List
            </button>
            <div className="flex-row" style={{ gap: '0.75rem', alignItems: 'center' }}>
              <button
                className="btn btn-secondary"
                style={{ background: 'linear-gradient(135deg, #4f46e5, #4338ca)', color: '#fff', fontWeight: 600, border: 'none' }}
                onClick={() => handleDownloadPaper(selectedPaper, questions)}
                title="Download or Print full question paper with marks & answer key"
              >
                🖨️ Download / Print Paper
              </button>

              {selectedPaper.isStarted && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'rgba(16, 185, 129, 0.15)', border: '1px solid #10b981', padding: '0.4rem 0.8rem', borderRadius: '8px' }}>
                  <span style={{ fontSize: '0.8rem', color: '#10b981', fontWeight: 'bold' }}>🟢 Active Room OTP:</span>
                  <strong style={{ fontSize: '1.1rem', color: '#34d399', letterSpacing: '2px', fontFamily: 'monospace' }}>{selectedPaper.examOtp || '------'}</strong>
                  <button className="btn btn-secondary" style={{ padding: '0.2rem 0.5rem', fontSize: '0.72rem' }} onClick={() => { navigator.clipboard.writeText(selectedPaper.examOtp || ''); alert(`Room OTP ${selectedPaper.examOtp} copied!`); }}>
                    Copy
                  </button>
                  <button className="btn btn-secondary" style={{ padding: '0.2rem 0.5rem', fontSize: '0.72rem' }} onClick={(e) => handleRegeneratePaperOtp(selectedPaper, e)} disabled={loading}>
                    🔄
                  </button>
                </div>
              )}

              {selectedPaper.isStarted ? (
                <button className="btn btn-danger" onClick={(e) => handleEndPaperSession(selectedPaper, e)} disabled={loading}>
                  ⏹️ End Live Session
                </button>
              ) : (
                <button className="btn btn-primary" style={{ background: 'linear-gradient(135deg,#059669,#047857)' }} onClick={(e) => handleStartPaperSession(selectedPaper, e)} disabled={loading}>
                  ▶️ Start Session &amp; Generate OTP
                </button>
              )}

              <span className={`badge ${selectedPaper.status === 'published' && selectedPaper.isVisible !== false && !selectedPaper.isHidden ? 'badge-success' : 'badge-warning'}`} style={!(selectedPaper.status === 'published' && selectedPaper.isVisible !== false && !selectedPaper.isHidden) ? { background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' } : {}}>
                {selectedPaper.status === 'published' && selectedPaper.isVisible !== false && !selectedPaper.isHidden ? '👁️ Visible in App' : '🔒 Hidden from App'}
              </span>
              {selectedPaper.status === 'published' && selectedPaper.isVisible !== false && !selectedPaper.isHidden ? (
                <button className="btn btn-secondary" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }} onClick={(e) => handleTogglePaperVisibility(selectedPaper, e)} disabled={loading}>
                  🔒 Hide from App
                </button>
              ) : (
                <button className="btn btn-primary pulse-primary" onClick={handlePublishPaper} disabled={loading}>
                  {loading ? 'Publishing...' : '📢 Publish & Make Visible'}
                </button>
              )}
            </div>
          </div>

          {showEditPaperInfo ? (
            <form onSubmit={handleUpdatePaperInfo} className="glass-card" style={{ marginBottom: '2.5rem', padding: '1.5rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-end', textAlign: 'left' }}>
              <div style={{ flex: 1, minWidth: '200px' }}>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem' }}>Paper Title</label>
                <input
                  type="text"
                  className="input-field"
                  value={editPaperTitle}
                  onChange={(e) => setEditPaperTitle(e.target.value)}
                  required
                />
              </div>
              <div style={{ flex: 1, minWidth: '200px' }}>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem' }}>Subject / Exam Name</label>
                <input
                  type="text"
                  className="input-field"
                  value={editPaperSubject}
                  onChange={(e) => setEditPaperSubject(e.target.value)}
                  required
                />
              </div>
              <div style={{ flex: 1, minWidth: '150px' }}>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem' }}>Department</label>
                <select
                  className="input-field"
                  value={editPaperDepartment}
                  onChange={(e) => setEditPaperDepartment(e.target.value)}
                  required
                >
                  {departments.map(d => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </div>
              <div style={{ flex: 1, minWidth: '120px' }}>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem' }}>Pass %</label>
                <input
                  type="number"
                  className="input-field"
                  placeholder="40"
                  value={editPaperPassingPercentage}
                  onChange={(e) => setEditPaperPassingPercentage(e.target.value)}
                  min="1"
                  max="100"
                />
              </div>
              <div style={{ flex: 1, minWidth: '120px' }}>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem' }}>Duration (mins)</label>
                <input
                  type="number"
                  className="input-field"
                  placeholder="Global default"
                  value={editPaperDuration}
                  onChange={(e) => setEditPaperDuration(e.target.value)}
                  min="1"
                />
              </div>
              <div style={{ flex: 1, minWidth: '170px' }}>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem' }}>Schedule Start</label>
                <input
                  type="datetime-local"
                  className="input-field"
                  value={editPaperScheduleStart}
                  onChange={(e) => setEditPaperScheduleStart(e.target.value)}
                />
              </div>
              <div style={{ flex: 1, minWidth: '170px' }}>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem' }}>Schedule End</label>
                <input
                  type="datetime-local"
                  className="input-field"
                  value={editPaperScheduleEnd}
                  onChange={(e) => setEditPaperScheduleEnd(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem' }}>
                <button type="submit" className="btn btn-primary" style={{ padding: '0.6rem 1.2rem' }} disabled={loading}>
                  Save
                </button>
                <button type="button" className="btn btn-secondary" style={{ padding: '0.6rem 1.2rem' }} onClick={() => setShowEditPaperInfo(false)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="glass-card flex-between" style={{ marginBottom: '2.5rem', textAlign: 'left', padding: '1.5rem' }}>
              <div>
                <h2 className="gradient-text" style={{ fontSize: '1.75rem', marginBottom: '0.5rem' }}>{selectedPaper.title}</h2>
                <p style={{ color: 'var(--text-secondary)' }}>
                  Subject: <strong style={{ color: 'white' }}>{selectedPaper.subject || 'None'}</strong> | Department: <strong style={{ color: 'white' }}>{selectedPaper.department}</strong> | Questions: <strong style={{ color: 'white' }}>{questions.length}</strong> | Total Marks: <strong style={{ color: 'var(--primary)' }}>{questions.reduce((sum, q) => sum + (Number(q.marks) > 0 ? Number(q.marks) : 1), 0)}</strong> | Pass Mark: <strong style={{ color: '#10b981' }}>{selectedPaper.passingPercentage || 40}%</strong>
                  {selectedPaper.durationMinutes && <> | Duration: <strong style={{ color: 'white' }}>{selectedPaper.durationMinutes} mins</strong></>}
                </p>
                {(selectedPaper.scheduleStart || selectedPaper.scheduleEnd) && (
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '0.3rem' }}>
                    📅 Schedule: {formatScheduleDate(selectedPaper.scheduleStart)} → {formatScheduleDate(selectedPaper.scheduleEnd)}
                  </p>
                )}
              </div>
              <button className="btn btn-secondary" onClick={() => setShowEditPaperInfo(true)}>
                ⚙️ Edit Paper Settings
              </button>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '2rem', textAlign: 'left' }}>
            
            {/* Left: Questions List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              <div className="flex-between" style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
                <h3 style={{ fontSize: '1.25rem' }}>
                  Questions ({questions.length})
                </h3>
                {selectedPaper.status === 'draft' && (
                  <button className="btn btn-secondary btn-sm" onClick={() => setShowQuestionBank(true)}>
                    📖 Import from Bank
                  </button>
                )}
              </div>
              
              {questions.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '2rem' }}>
                  No questions in this paper yet. Use the form to add one.
                </p>
              ) : (
                questions.map((q, idx) => (
                  <div key={q.id} className="glass-card" style={{ padding: '1.25rem' }}>
                    <div className="flex-between" style={{ marginBottom: '0.75rem' }}>
                      <span className="badge badge-info" style={{ fontSize: '0.7rem' }}>Q{idx + 1}</span>
                      <div className="flex-row" style={{ gap: '0.5rem', alignItems: 'center' }}>
                        <button 
                          className="btn btn-secondary" 
                          style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }} 
                          onClick={() => moveQuestionUp(idx)} 
                          disabled={idx === 0 || selectedPaper.status !== 'draft'}
                        >
                          ▲
                        </button>
                        <button 
                          className="btn btn-secondary" 
                          style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }} 
                          onClick={() => moveQuestionDown(idx)} 
                          disabled={idx === questions.length - 1 || selectedPaper.status !== 'draft'}
                        >
                          ▼
                        </button>
                        <span className="badge badge-info" style={{ fontSize: '0.75rem', fontWeight: 600 }}>
                          +{Number(q.marks) > 0 ? Number(q.marks) : 1} {Number(q.marks) === 1 ? 'Mark' : 'Marks'}
                        </span>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          Correct: Option {String.fromCharCode(65 + q.correctOptionIndex)}
                        </span>
                        {selectedPaper.status === 'draft' && (
                          <button 
                            type="button"
                            className="btn btn-danger" 
                            style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }} 
                            onClick={() => handleDeleteQuestion(q.id)}
                            disabled={loading}
                          >
                            Delete
                          </button>
                        )}
                        <button 
                          type="button"
                          className="btn btn-secondary" 
                          style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }} 
                          onClick={() => handleSaveToBank(q)} 
                          disabled={loading}
                        >
                          💾 Save to Bank
                        </button>
                      </div>
                    </div>
                    
                    <p style={{ fontWeight: 500, marginBottom: '1rem' }}>{q.questionText}</p>
                    
                    {q.questionImageUrl && (
                      <img 
                        src={q.questionImageUrl} 
                        alt="Question visual" 
                        style={{ maxWidth: '100%', maxHeight: '180px', borderRadius: '8px', marginBottom: '1rem', border: '1px solid var(--border-color)' }}
                      />
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                      {q.options.map((opt, oIdx) => (
                        <div key={oIdx} style={{ 
                          padding: '0.5rem', 
                          background: q.correctOptionIndex === oIdx ? 'rgba(16, 185, 129, 0.15)' : 'rgba(0, 0, 0, 0.15)',
                          border: q.correctOptionIndex === oIdx ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid var(--border-color)',
                          borderRadius: '8px',
                          fontSize: '0.85rem'
                        }}>
                          <strong>{String.fromCharCode(65 + oIdx)}.</strong> {opt.text}
                          {opt.imageUrl && (
                            <img src={opt.imageUrl} alt="" style={{ display: 'block', maxHeight: '40px', marginTop: '0.25rem', borderRadius: '4px' }} />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Right: Add Question Creator */}
            {selectedPaper.status === 'draft' ? (
              <div className="glass-card" style={{ height: 'fit-content' }}>
                <h3 style={{ fontSize: '1.25rem', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
                  Add New Question
                </h3>
                
                <form onSubmit={handleAddQuestionSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                  <div>
                    <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.5rem' }}>
                      Question Statement
                    </label>
                    <textarea
                      className="input-field"
                      placeholder="Type the question statement here..."
                      rows="3"
                      value={questionText}
                      onChange={(e) => setQuestionText(e.target.value)}
                      required
                      disabled={loading}
                      style={{ resize: 'vertical' }}
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.5rem' }}>
                      Question Diagram/Circuit Image (Optional)
                    </label>
                    <input 
                      type="file" 
                      accept="image/*"
                      onChange={handleQuestionFileChange}
                      disabled={loading}
                      style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}
                    />
                    {questionCompStat && (
                      <p style={{ fontSize: '0.75rem', marginTop: '0.25rem', color: 'var(--text-muted)' }}>{questionCompStat}</p>
                    )}
                    {questionPreview && (
                      <div style={{ marginTop: '0.75rem', position: 'relative' }}>
                        <img src={questionPreview} alt="Preview" style={{ maxWidth: '100%', maxHeight: '140px', borderRadius: '8px', border: '1px solid var(--border-color)' }} />
                        <button 
                          type="button" 
                          className="btn btn-danger" 
                          onClick={() => { setQuestionFile(null); setQuestionPreview(null); setQuestionCompStat(''); }}
                          style={{ position: 'absolute', top: 5, right: 5, padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Options fields */}
                  <div>
                    <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.5rem', fontWeight: 600 }}>
                      Answer Options
                    </label>
                    
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                      {options.map((opt, index) => (
                        <div key={index} style={{ padding: '0.75rem', background: 'rgba(0, 0, 0, 0.1)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                          <span style={{ fontSize: '0.8rem', fontWeight: 'bold', color: 'var(--primary)', display: 'block', marginBottom: '0.4rem' }}>
                            Option {String.fromCharCode(65 + index)}
                          </span>
                          <input
                            type="text"
                            className="input-field"
                            placeholder={`Option ${String.fromCharCode(65 + index)} Text`}
                            value={opt.text}
                            onChange={(e) => {
                              const updated = options.map((opt, i) =>
                                i === index ? { ...opt, text: e.target.value } : opt
                              );
                              setOptions(updated);
                            }}
                            required
                            disabled={loading}
                            style={{ marginBottom: '0.5rem' }}
                          />
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(e) => handleOptionFileChange(index, e)}
                            disabled={loading}
                            style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}
                          />
                          {opt.compStat && <p style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{opt.compStat}</p>}
                          {opt.preview && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.25rem' }}>
                              <img src={opt.preview} alt="" style={{ maxHeight: '40px', borderRadius: '4px' }} />
                              <button
                                type="button"
                                className="btn btn-danger"
                                style={{ padding: '0.15rem 0.4rem', fontSize: '0.65rem' }}
                                onClick={() => {
                                  const nextOptions = options.map((o, i) =>
                                    i === index ? { ...o, file: null, preview: null, compStat: '' } : o
                                  );
                                  setOptions(nextOptions);
                                }}
                              >
                                Remove
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Marks & Correct answer selector row */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '1rem', alignItems: 'center' }}>
                    <div>
                      <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.5rem', fontWeight: 600 }}>
                        Marks / Points
                      </label>
                      <input
                        type="number"
                        className="input-field"
                        placeholder="1"
                        value={questionMarks}
                        onChange={(e) => setQuestionMarks(e.target.value)}
                        min="0.5"
                        step="0.5"
                        required
                        disabled={loading}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.5rem', fontWeight: 600 }}>
                        Correct Option
                      </label>
                      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                        {[0, 1, 2, 3].map((num) => (
                          <label key={num} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer', fontSize: '0.9rem' }}>
                            <input
                              type="radio"
                              name="correctOption"
                              checked={correctOption === num}
                              onChange={() => setCorrectOption(num)}
                              disabled={loading}
                            />
                            <span>Option {String.fromCharCode(65 + num)}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>

                  <button type="submit" className="btn btn-primary" style={{ width: '100%', padding: '0.85rem', marginTop: '1rem' }} disabled={loading}>
                    {loading ? 'Processing Upload...' : '📥 Save Question to Paper'}
                  </button>
                </form>
              </div>
            ) : (
              <div className="glass-card" style={{ height: 'fit-content', background: 'rgba(16, 185, 129, 0.05)', borderColor: 'rgba(16, 185, 129, 0.2)' }}>
                <span className="badge badge-success" style={{ marginBottom: '1rem' }}>Published</span>
                <h4 style={{ marginBottom: '0.5rem' }}>Paper Lock Active</h4>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                  This MCQ exam paper is already published and in-use/ready. Questions cannot be added, edited, or deleted once locked to prevent exam configuration drift.
                </p>
              </div>
            )}

          </div>
        </div>
      )}
      
      {showQuestionBank && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '2rem' }}>
          <div className="glass-card" style={{ width: '100%', maxWidth: '800px', maxHeight: '90vh', overflowY: 'auto', background: 'var(--bg-main)' }}>
            <div className="flex-between" style={{ marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '1rem' }}>
              <h3>Import from Question Bank</h3>
              <button className="btn btn-secondary" onClick={() => setShowQuestionBank(false)}>Close</button>
            </div>
            <QuestionBank onImportQuestion={(bankQ) => handleImportFromBank(bankQ)} />
          </div>
        </div>
      )}

    </div>
  );
}

export default PaperUpload;