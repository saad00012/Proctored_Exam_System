import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { collection, doc, getDoc, setDoc, onSnapshot, query, where, getDocs } from 'firebase/firestore';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { db, auth } from '../firebase';
import API_BASE_URL from '../config';
import { trackDocumentReads, setTelemetryUser, setTelemetryAuthToken } from '../utils/telemetry';

const AppContext = createContext(null);

const DEFAULT_DEPARTMENTS = [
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

export function AppProvider({ children }) {
  const [user, setUser] = useState(null);
  const [role, setRole] = useState('teacher'); // 'superadmin' or 'teacher'
  const [authLoading, setAuthLoading] = useState(true);

  // Shared Data
  const [students, setStudents] = useState([]);
  const [teachers, setTeachers] = useState([]);
  const [attempts, setAttempts] = useState([]);
  const [papers, setPapers] = useState([]);
  const [exams, setExams] = useState([]);
  const [departments, setDepartments] = useState(DEFAULT_DEPARTMENTS);
  const [questions, setQuestions] = useState([]);
  const [allowedDomains, setAllowedDomains] = useState(['dnyanshree.edu.in']);
  
  // Policies & Settings
  const [defaultDuration, setDefaultDuration] = useState(45);
  const [warningThreshold, setWarningThreshold] = useState(3);

  // System Maintenance Mode State
  const [maintenanceConfig, setMaintenanceConfig] = useState({
    enabled: false,
    message: 'System upgrade in progress. Regular services will resume shortly.',
    estimatedEndTime: '',
    updatedAt: null,
    updatedBy: 'Admin'
  });

  // Inactivity & Sleep / Auto-Pause Mode state (to avoid runaway read charges)
  const [isLiveSyncActive, setIsLiveSyncActive] = useState(true);
  const [isIdlePaused, setIsIdlePaused] = useState(false);
  const [pauseReason, setPauseReason] = useState(null); // 'idle' | 'background' | 'manual'

  // Exam History load state
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [hasHistoryLoaded, setHasHistoryLoaded] = useState(false);

  // On-Demand Users load state (Lazy loading 950+ student accounts to avoid heavy startup reads)
  const [isUsersLoading, setIsUsersLoading] = useState(false);
  const [hasUsersLoaded, setHasUsersLoaded] = useState(false);

  // ── Unified Data Source Toggle (Firebase Live vs Supabase Cold Archive) ──────
  const [activeDataSource, setActiveDataSourceState] = useState(() => {
    return localStorage.getItem('preferred_data_source') || 'firebase';
  });


  // Helper to fetch fresh ID token
  const getAuthToken = useCallback(async (forceRefresh = false) => {
    try {
      if (auth && auth.currentUser) {
        return await auth.currentUser.getIdToken(forceRefresh);
      }
    } catch (e) {
      console.warn('Could not get token:', e);
    }
    return user?.token || '';
  }, [user]);

  const [supabaseOverview, setSupabaseOverview] = useState({
    activeExams: 0,
    submittedExams: 7247,
    malpractices: 990,
    totalExams: 171,
    totalPapers: 629,
    totalQuestions: 6168,
    totalStudents: 850
  });
  const [supabaseExams, setSupabaseExams] = useState([]);
  const [supabasePapers, setSupabasePapers] = useState([]);

  // Unified state setters that update both live and cold archive representations in memory
  // so that creating, updating time, deleting, or starting exams immediately updates the UI with 0 extra reads
  const setUnifiedPapers = useCallback((updater) => {
    setPapers(prev => typeof updater === 'function' ? updater(prev) : updater);
    setSupabasePapers(prev => typeof updater === 'function' ? updater(prev) : updater);
  }, []);

  const setUnifiedExams = useCallback((updater) => {
    setExams(prev => typeof updater === 'function' ? updater(prev) : updater);
    setSupabaseExams(prev => typeof updater === 'function' ? updater(prev) : updater);
  }, []);
  const [archiveParticipantsCache, setArchiveParticipantsCache] = useState({});
  const [isSupabaseLoading, setIsSupabaseLoading] = useState(false);
  const [hasSupabaseLoaded, setHasSupabaseLoaded] = useState(false);
  const archiveLoadingRef = useRef(false);
  const hasAttemptedArchiveLoad = useRef(false);

  const loadSupabaseArchiveData = useCallback(async () => {
    if (archiveLoadingRef.current) return;
    archiveLoadingRef.current = true;
    setIsSupabaseLoading(true);
    try {
      const token = await getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};

      const [resOverview, resExams] = await Promise.all([
        fetch(`${API_BASE_URL}/admin/archive/overview?t=${Date.now()}`, { headers, cache: 'no-store' }).catch(() => null),
        fetch(`${API_BASE_URL}/admin/archive/exams-and-papers?t=${Date.now()}`, { headers, cache: 'no-store' }).catch(() => null)
      ]);

      if (resOverview && resOverview.ok) {
        const oData = await resOverview.json();
        setSupabaseOverview(oData);
      }
      if (resExams && resExams.ok) {
        const eData = await resExams.json();
        if (Array.isArray(eData.exams) && eData.exams.length > 0) {
          setSupabaseExams(eData.exams);
        }
        if (Array.isArray(eData.papers) && eData.papers.length > 0) {
          setSupabasePapers(eData.papers);
        }
      }
    } catch (e) {
      console.warn('Error loading Supabase archive data in AppContext:', e);
    } finally {
      setHasSupabaseLoaded(true);
      setIsSupabaseLoading(false);
      archiveLoadingRef.current = false;
    }
  }, [getAuthToken]);

  const setActiveDataSource = useCallback((source) => {
    setActiveDataSourceState(source);
    localStorage.setItem('preferred_data_source', source);
    if (source === 'supabase') {
      loadSupabaseArchiveData();
    }
  }, [loadSupabaseArchiveData]);

  useEffect(() => {
    if (activeDataSource === 'supabase' && !hasAttemptedArchiveLoad.current && user) {
      hasAttemptedArchiveLoad.current = true;
      loadSupabaseArchiveData();
    }
  }, [activeDataSource, user, loadSupabaseArchiveData]);

  // Dynamic Department Actions
  const addDepartment = useCallback(async (deptName) => {
    const trimmed = (deptName || '').trim();
    if (!trimmed) throw new Error('Department name cannot be empty.');
    if (departments.some(d => d.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`Department "${trimmed}" already exists.`);
    }

    const updatedList = [...departments, trimmed];
    if (db) {
      await setDoc(doc(db, 'settings', 'departments'), {
        list: updatedList,
        updatedAt: new Date().toISOString(),
        updatedBy: user?.email || 'admin'
      }, { merge: true });
    }
    setDepartments(updatedList);
    return updatedList;
  }, [departments, user]);

  const updateDepartment = useCallback(async (oldName, newName) => {
    const trimmedNew = (newName || '').trim();
    if (!trimmedNew) throw new Error('New department name cannot be empty.');
    if (oldName.toLowerCase() !== trimmedNew.toLowerCase() && departments.some(d => d.toLowerCase() === trimmedNew.toLowerCase())) {
      throw new Error(`Department "${trimmedNew}" already exists.`);
    }

    const updatedList = departments.map(d => d === oldName ? trimmedNew : d);
    if (db) {
      await setDoc(doc(db, 'settings', 'departments'), {
        list: updatedList,
        updatedAt: new Date().toISOString(),
        updatedBy: user?.email || 'admin'
      }, { merge: true });
    }
    setDepartments(updatedList);
    return updatedList;
  }, [departments, user]);

  const deleteDepartment = useCallback(async (deptName) => {
    if (departments.length <= 1) {
      throw new Error('At least one department must remain configured.');
    }
    const updatedList = departments.filter(d => d !== deptName);
    if (db) {
      await setDoc(doc(db, 'settings', 'departments'), {
        list: updatedList,
        updatedAt: new Date().toISOString(),
        updatedBy: user?.email || 'admin'
      }, { merge: true });
    }
    setDepartments(updatedList);
    return updatedList;
  }, [departments, user]);

  // Firestore sync for settings/departments
  useEffect(() => {
    if (!db) return;
    const deptDocRef = doc(db, 'settings', 'departments');
    const unsubDept = onSnapshot(deptDocRef, (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        if (Array.isArray(data.list) && data.list.length > 0) {
          const missingDefaults = DEFAULT_DEPARTMENTS.filter(
            d => !data.list.some(existing => existing.trim().toLowerCase() === d.trim().toLowerCase())
          );
          if (missingDefaults.length > 0) {
            const mergedList = [...data.list, ...missingDefaults];
            setDepartments(mergedList);
            setDoc(deptDocRef, {
              list: mergedList,
              updatedAt: new Date().toISOString(),
              updatedBy: 'system-auto-merge'
            }, { merge: true }).catch(err => console.warn('Auto-merge departments error:', err));
          } else {
            setDepartments(data.list);
          }
        }
      } else {
        // Initialize with default list if not yet present in database
        setDoc(deptDocRef, {
          list: DEFAULT_DEPARTMENTS,
          updatedAt: new Date().toISOString()
        }, { merge: true }).catch(err => console.warn('Init departments error:', err));
      }
    }, (err) => console.error('Error syncing departments in AppContext:', err));

    return () => unsubDept();
  }, []);

  // Firestore sync for settings/system_maintenance
  useEffect(() => {
    if (!db) return;
    const maintDocRef = doc(db, 'settings', 'system_maintenance');
    const unsubMaint = onSnapshot(maintDocRef, (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        setMaintenanceConfig({
          enabled: Boolean(d.enabled),
          message: d.message || 'System upgrade in progress. Regular services will resume shortly.',
          estimatedEndTime: d.estimatedEndTime || '',
          updatedAt: d.updatedAt || null,
          updatedBy: d.updatedBy || 'Admin'
        });
      } else {
        setMaintenanceConfig({
          enabled: false,
          message: 'System upgrade in progress. Regular services will resume shortly.',
          estimatedEndTime: '',
          updatedAt: null,
          updatedBy: 'Admin'
        });
      }
    }, (err) => console.warn('Maintenance sync notice:', err.message));

    return () => unsubMaint();
  }, []);

  // Auth Observer
  useEffect(() => {
    if (!auth) {
      setAuthLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        const token = await firebaseUser.getIdToken();
        let userRole = 'teacher';
        let userName = firebaseUser.displayName || 'Teacher';
        let userDept = 'Computer Science & Engineering';
        let userDepts = ['Computer Science & Engineering'];

        try {
          if (db) {
            const userDocRef = doc(db, 'users', firebaseUser.uid);
            const userDocSnap = await getDoc(userDocRef);
            if (userDocSnap.exists()) {
              const data = userDocSnap.data();
              userRole = data.role || 'teacher';
              userName = data.name || userName;
              userDept = data.department || userDept;
              if (Array.isArray(data.departments) && data.departments.length > 0) {
                userDepts = data.departments;
              } else if (data.department) {
                userDepts = [data.department];
              }
              if (userRole === 'student') {
                await signOut(auth);
                setUser(null);
                alert('Access Denied: Student accounts cannot access the Teacher/Admin Dashboard.');
                setAuthLoading(false);
                return;
              }
            } else {
              const isAdminEmail = firebaseUser.email?.toLowerCase().startsWith('admin');
              const autoRole = isAdminEmail ? 'superadmin' : 'teacher';
              const autoDept = isAdminEmail ? 'Administration' : 'Computer Science & Engineering';

              await setDoc(userDocRef, {
                uid: firebaseUser.uid,
                email: firebaseUser.email,
                name: userName,
                role: autoRole,
                department: autoDept,
                departments: [autoDept],
                semester: 'N/A',
                prnNumber: 'N/A',
                createdAt: new Date().toISOString()
              }, { merge: true });
              userRole = autoRole;
              userDept = autoDept;
              userDepts = [autoDept];
            }
          }
        } catch (e) {
          console.warn('Could not sync Firestore profile on auth change:', e);
        }

        const emailLower = (firebaseUser.email || '').toLowerCase();
        const isSuperAdmin = userRole === 'superadmin' || 
                             userRole === 'admin' || 
                             emailLower.startsWith('admin') || 
                             emailLower.includes('admin') || 
                             emailLower === 'yash.chiplunkar@dnyanshree.edu.in';
        const finalRole = isSuperAdmin ? 'superadmin' : 'teacher';
        setRole(finalRole);

        const activeUserObj = {
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          name: userName,
          role: finalRole,
          department: userDept,
          departments: userDepts,
          token
        };
        setUser(activeUserObj);
        setTelemetryUser(activeUserObj, finalRole);
        setTelemetryAuthToken(token); // Inject auth token so telemetry events can be authenticated
      } else {
        setUser(null);
      }
      setAuthLoading(false);
    });

    return () => unsubscribe();
  }, []);

  // ─────────────────────────────────────────────────────────────────────────────
  // INACTIVITY & TAB VISIBILITY DETECTOR (Auto-Pauses Live Sync to Save Quota)
  // ─────────────────────────────────────────────────────────────────────────────
  const resumeLiveSync = useCallback(() => {
    setIsIdlePaused(false);
    setPauseReason(null);
    setIsLiveSyncActive(true);
  }, []);

  const toggleLiveSync = useCallback(() => {
    setIsLiveSyncActive(prev => {
      const next = !prev;
      if (!next) {
        setIsIdlePaused(false);
        setPauseReason('manual');
      } else {
        setPauseReason(null);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!user) return;

    let idleTimer = null;
    let bgTimer = null;
    const IDLE_TIMEOUT_MS = 1 * 60 * 1000; // 1 minute no user interaction
    const BG_GRACE_PERIOD_MS = 1 * 60 * 1000; // 1 minute grace period for background tab

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      // Auto-wake if paused due to idle and user returns to typing/mouse
      if (isIdlePaused && pauseReason === 'idle') {
        setIsIdlePaused(false);
        setPauseReason(null);
        setIsLiveSyncActive(true);
      }
      idleTimer = setTimeout(() => {
        setIsIdlePaused(true);
        setPauseReason('idle');
        setIsLiveSyncActive(false);
        console.log('⏸️ [Proctor Console] Auto-paused live sync due to 1m inactivity to save Firestore reads.');
      }, IDLE_TIMEOUT_MS);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        // Tab minimized or in background — 1 min grace period:
        // If teacher returns within 1 minute, listener was NEVER dropped (0 reconnect penalty!)
        // If teacher is away > 1 min, disconnect completely to save reads.
        if (bgTimer) clearTimeout(bgTimer);
        bgTimer = setTimeout(() => {
          setIsIdlePaused(true);
          setPauseReason('background');
          setIsLiveSyncActive(false);
          console.log('⏸️ [Proctor Console] Auto-paused live sync: Tab hidden in background for >1 min.');
        }, BG_GRACE_PERIOD_MS);
      } else {
        // Tab restored to foreground
        if (bgTimer) {
          clearTimeout(bgTimer);
          bgTimer = null;
        }
        if (isIdlePaused && pauseReason === 'background') {
          setIsIdlePaused(false);
          setPauseReason(null);
          setIsLiveSyncActive(true);
          console.log('▶️ [Proctor Console] Resumed live sync on tab return.');
        }
        resetIdleTimer();
      }
    };

    const activityEvents = ['mousemove', 'keydown', 'mousedown', 'touchstart', 'scroll'];
    activityEvents.forEach(evt => window.addEventListener(evt, resetIdleTimer, { passive: true }));
    document.addEventListener('visibilitychange', handleVisibilityChange);

    resetIdleTimer();

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (bgTimer) clearTimeout(bgTimer);
      activityEvents.forEach(evt => window.removeEventListener(evt, resetIdleTimer));
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user, isIdlePaused, pauseReason]);

  // ─────────────────────────────────────────────────────────────────────────────
  // SOLUTION C: ONE-TIME STATIC DATA LOADERS & ON-DEMAND LAZY LOADERS
  // Heavy collections (950+ users, 6,100+ questions, past attempts) are strictly
  // loaded ON-DEMAND when their specific tab is opened, with in-memory caching.
  // ─────────────────────────────────────────────────────────────────────────────
  const refreshUsers = useCallback(async () => {
    if (!db) return { students: [], teachers: [] };
    setIsUsersLoading(true);
    try {
      const snap = await getDocs(collection(db, 'users'));
      trackDocumentReads(snap.size, 'users');
      const studentList = [];
      const teacherList = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        const depts = Array.isArray(data.departments) && data.departments.length > 0
          ? data.departments
          : (data.department ? [data.department] : []);
        const item = { id: docSnap.id, uid: docSnap.id, departments: depts, ...data };
        if (data.role === 'teacher') {
          teacherList.push(item);
        } else {
          studentList.push({
            id: docSnap.id,
            uid: docSnap.id,
            name: data.name || (data.email ? data.email.split('@')[0] : 'Unknown Student'),
            prnNumber: data.prnNumber || 'N/A',
            email: data.email || '',
            department: data.department || 'N/A',
            course: data.course || data.department || 'N/A',
            semester: data.semester || 'N/A',
            role: data.role || 'student',
            ...data
          });
        }
      });
      setStudents(studentList);
      setTeachers(teacherList);
      setHasUsersLoaded(true);
      return { students: studentList, teachers: teacherList };
    } catch (err) {
      console.error('Error fetching users in AppContext:', err);
      return { students: [], teachers: [] };
    } finally {
      setIsUsersLoading(false);
    }
  }, []);

  // On-Demand loader for users (students & teachers)
  // Ensures 950+ student accounts are ONLY fetched when accessing User Management or Students Directory,
  // and stays cached in AppContext memory for 0-read subsequent tab switches.
  const loadUsersOnDemand = useCallback(async (force = false) => {
    if (!db) return;
    if (hasUsersLoaded && !force && (students.length > 0 || teachers.length > 0)) {
      return { students, teachers };
    }
    return await refreshUsers();
  }, [hasUsersLoaded, students, teachers, refreshUsers]);

  const refreshPapers = useCallback(async () => {
    if (!db) return;
    try {
      const snap = await getDocs(collection(db, 'papers'));
      trackDocumentReads(snap.size, 'papers');
      const list = [];
      snap.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() });
      });
      setPapers(list);
    } catch (err) {
      console.error('Error fetching papers in AppContext:', err);
    }
  }, []);

  const refreshExams = useCallback(async () => {
    if (!db) return;
    try {
      const snap = await getDocs(collection(db, 'exams'));
      trackDocumentReads(snap.size, 'overview');
      const list = [];
      snap.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() });
      });
      setExams(list);
    } catch (err) {
      console.error('Error fetching exams in AppContext:', err);
    }
  }, []);

  const refreshQuestions = useCallback(async () => {
    if (!db) return;
    try {
      const snap = await getDocs(collection(db, 'questions'));
      trackDocumentReads(snap.size, 'questionbank');
      const list = [];
      snap.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() });
      });
      setQuestions(list);
    } catch (err) {
      console.error('Error fetching questions in AppContext:', err);
    }
  }, []);

  // On-Demand loader for recent attempts (strictly past 2 days / 48 hours for faculty view)
  const loadHistoricalAttempts = useCallback(async () => {
    if (!db) return [];
    setIsHistoryLoading(true);
    try {
      // 7-day cutoff (168 hours) — ensures Monday morning dashboard queries cleanly capture Friday, Saturday, and Sunday exams
      const cutoff7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const attemptsQuery = query(
        collection(db, 'exam_attempts'),
        where('startedAt', '>=', cutoff7d)
      );

      const snap = await getDocs(attemptsQuery);
      trackDocumentReads(snap.size, 'history');
      const list = [];
      snap.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() });
      });
      setAttempts(list);
      setHasHistoryLoaded(true);
      return list;
    } catch (e) {
      console.error('Failed to load recent attempts:', e);
      return [];
    } finally {
      setIsHistoryLoading(false);
    }
  }, []);

  const refreshAllStaticData = useCallback(async () => {
    // If Supabase archive mode is active, papers and exams are already provided by master archive with 0 Firestore reads.
    if (activeDataSource === 'supabase') {
      return;
    }
    // In Firebase Live mode, load only the current question papers and exams sets.
    // Heavy collections (950+ student users, 6,100+ questions, past attempts) are loaded strictly ON-DEMAND when their tabs are opened.
    await Promise.all([
      refreshPapers(),
      refreshExams()
    ]);
  }, [activeDataSource, refreshPapers, refreshExams]);

  // Initial load of static collections once when user logs in
  const hasLoadedStaticDataRef = useRef(false);
  useEffect(() => {
    if (!db || !user?.uid || hasLoadedStaticDataRef.current) return;
    hasLoadedStaticDataRef.current = true;
    refreshAllStaticData();

    // Fetch allowed domains once
    getDocs(collection(db, 'allowed_domains')).then((snapshot) => {
      const domains = [];
      snapshot.forEach((docSnap) => {
        if (docSnap.data().isActive !== false) {
          domains.push(docSnap.id);
        }
      });
      if (domains.length > 0) setAllowedDomains(domains);
    }).catch(err => console.error('Error fetching allowed_domains:', err));
  }, [user?.uid, refreshAllStaticData]);

  // ─────────────────────────────────────────────────────────────────────────────
  // SOLUTION A: DATE-SCOPED LIVE ATTEMPTS LISTENER (Today / Rolling 24 Hours Only)
  // ─────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!db || !user?.uid || !isLiveSyncActive) return;

    // Rolling 24-hour cutoff — captures any ongoing exam without loading past months
    const cutoffDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const attemptsQuery = query(
      collection(db, 'exam_attempts'),
      where('startedAt', '>=', cutoffDate)
    );

    const unsubAttempts = onSnapshot(attemptsQuery, (snapshot) => {
      // In onSnapshot, initial load charges snapshot.size reads; subsequent updates charge docChanges().length reads
      const readCount = snapshot.docChanges().length > 0 ? snapshot.docChanges().length : snapshot.size;
      if (readCount > 0) {
        trackDocumentReads(readCount, 'live');
      }

      const liveList = [];
      snapshot.forEach((docSnap) => {
        liveList.push({ id: docSnap.id, ...docSnap.data() });
      });

      setAttempts(prev => {
        const cutoff7dMs = Date.now() - (7 * 24 * 60 * 60 * 1000);
        // If history is not yet populated, use live list
        if (prev.length === 0) return liveList;

        const liveMap = new Map(liveList.map(item => [item.id, item]));
        // Keep records within 7 days
        const updated = prev
          .filter(oldItem => {
            const t = new Date(oldItem.startedAt || oldItem.submittedAt || 0).getTime();
            return !t || t >= cutoff7dMs;
          })
          .map(oldItem => liveMap.has(oldItem.id) ? liveMap.get(oldItem.id) : oldItem);

        const existingIds = new Set(updated.map(p => p.id));
        liveList.forEach(item => {
          if (!existingIds.has(item.id)) updated.push(item);
        });
        return updated;
      });
    }, (err) => console.error('Error syncing 24h exam_attempts in AppContext:', err));

    return () => unsubAttempts();
  }, [user?.uid, isLiveSyncActive]);

  // Global Policies loader
  const hasLoadedPoliciesRef = useRef(false);
  useEffect(() => {
    if (!user?.uid || hasLoadedPoliciesRef.current) return;
    hasLoadedPoliciesRef.current = true;
    const loadConfig = async () => {
      try {
        const token = await getAuthToken();
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const response = await fetch(`${API_BASE_URL}/admin/policies`, { headers });
        if (response.ok) {
          const data = await response.json();
          setDefaultDuration(data.defaultDuration || 45);
          setWarningThreshold(data.warningThreshold || 3);
        }
      } catch (err) {
        console.error('Failed to load settings config from API:', err);
      }
    };
    loadConfig();
  }, [user?.uid, getAuthToken]);

  const value = useMemo(() => ({
    user,
    setUser,
    role,
    setRole,
    authLoading,
    departments,
    addDepartment,
    updateDepartment,
    deleteDepartment,
    students,
    teachers,
    attempts,
    setAttempts,
    papers: activeDataSource === 'supabase' && supabasePapers.length > 0 ? supabasePapers : papers,
    exams: activeDataSource === 'supabase' && supabaseExams.length > 0 ? supabaseExams : exams,
    setPapers: setUnifiedPapers,
    setExams: setUnifiedExams,
    rawFirebasePapers: papers,
    rawFirebaseExams: exams,
    questions,
    papersCount: (activeDataSource === 'supabase' && supabasePapers.length > 0 ? supabasePapers : papers).length,
    allowedDomains,
    setAllowedDomains,
    defaultDuration,
    setDefaultDuration,
    warningThreshold,
    setWarningThreshold,
    getAuthToken,
    // Realtime Sync & Auto-Pause controls
    isLiveSyncActive,
    isIdlePaused,
    pauseReason,
    resumeLiveSync,
    toggleLiveSync,
    // Unified Data Source Controls
    activeDataSource,
    setActiveDataSource,
    supabaseOverview,
    supabaseExams,
    supabasePapers,
    archiveParticipantsCache,
    setArchiveParticipantsCache,
    isSupabaseLoading,
    loadSupabaseArchiveData,
    // On-Demand Users Loader & State
    loadUsersOnDemand,
    isUsersLoading,
    hasUsersLoaded,
    // Static Data Refreshers
    refreshAllStaticData,
    refreshUsers,
    refreshPapers,
    refreshExams,
    refreshQuestions,
    // Historical Attempts Loader
    loadHistoricalAttempts,
    isHistoryLoading,
    hasHistoryLoaded,
    // System Maintenance
    maintenanceConfig,
    setMaintenanceConfig
  }), [
    user,
    role,
    authLoading,
    departments,
    addDepartment,
    updateDepartment,
    deleteDepartment,
    students,
    teachers,
    loadUsersOnDemand,
    isUsersLoading,
    hasUsersLoaded,
    attempts,
    papers,
    exams,
    activeDataSource,
    setActiveDataSource,
    supabaseOverview,
    supabaseExams,
    supabasePapers,
    archiveParticipantsCache,
    setArchiveParticipantsCache,
    isSupabaseLoading,
    loadSupabaseArchiveData,
    questions,
    allowedDomains,
    defaultDuration,
    warningThreshold,
    getAuthToken,
    isLiveSyncActive,
    isIdlePaused,
    pauseReason,
    resumeLiveSync,
    toggleLiveSync,
    refreshAllStaticData,
    refreshUsers,
    refreshPapers,
    refreshExams,
    refreshQuestions,
    loadHistoricalAttempts,
    isHistoryLoading,
    hasHistoryLoaded,
    maintenanceConfig
  ]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}
