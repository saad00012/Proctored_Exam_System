import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { auth } from '../firebase';
import API_BASE_URL from '../config';
import { setTelemetryUser, setTelemetryAuthToken } from '../utils/telemetry';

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
  const [role, setRole] = useState('teacher');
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

  // Live Sync & Auto-Pause state
  const [isLiveSyncActive, setIsLiveSyncActive] = useState(true);
  const [isIdlePaused, setIsIdlePaused] = useState(false);
  const [pauseReason, setPauseReason] = useState(null);

  // Exam History load state
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [hasHistoryLoaded, setHasHistoryLoaded] = useState(false);

  // On-Demand Users load state
  const [isUsersLoading, setIsUsersLoading] = useState(false);
  const [hasUsersLoaded, setHasUsersLoaded] = useState(false);

  // Unified Data Source Toggle (Live PostgreSQL vs Archive)
  const [activeDataSource, setActiveDataSourceState] = useState(() => {
    return localStorage.getItem('preferred_data_source') || 'firebase';
  });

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
    submittedExams: 0,
    malpractices: 0,
    totalExams: 0,
    totalPapers: 0,
    totalQuestions: 0,
    totalStudents: 0
  });
  const [supabaseExams, setSupabaseExams] = useState([]);
  const [supabasePapers, setSupabasePapers] = useState([]);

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

  // Dynamic Department Actions via VPS API
  const saveDepartmentsRemote = useCallback(async (updatedList) => {
    const token = await getAuthToken();
    const res = await fetch(`${API_BASE_URL}/api/settings/departments`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ list: updatedList })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Failed to update departments');
    }
  }, [getAuthToken]);

  const addDepartment = useCallback(async (deptName) => {
    const trimmed = (deptName || '').trim();
    if (!trimmed) throw new Error('Department name cannot be empty.');
    if (departments.some(d => d.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`Department "${trimmed}" already exists.`);
    }
    const updatedList = [...departments, trimmed];
    await saveDepartmentsRemote(updatedList);
    setDepartments(updatedList);
    return updatedList;
  }, [departments, saveDepartmentsRemote]);

  const updateDepartment = useCallback(async (oldName, newName) => {
    const trimmedNew = (newName || '').trim();
    if (!trimmedNew) throw new Error('New department name cannot be empty.');
    if (oldName.toLowerCase() !== trimmedNew.toLowerCase() && departments.some(d => d.toLowerCase() === trimmedNew.toLowerCase())) {
      throw new Error(`Department "${trimmedNew}" already exists.`);
    }
    const updatedList = departments.map(d => d === oldName ? trimmedNew : d);
    await saveDepartmentsRemote(updatedList);
    setDepartments(updatedList);
    return updatedList;
  }, [departments, saveDepartmentsRemote]);

  const deleteDepartment = useCallback(async (deptName) => {
    if (departments.length <= 1) {
      throw new Error('At least one department must remain configured.');
    }
    const updatedList = departments.filter(d => d !== deptName);
    await saveDepartmentsRemote(updatedList);
    setDepartments(updatedList);
    return updatedList;
  }, [departments, saveDepartmentsRemote]);

  // Auth Observer (uses Firebase Auth + VPS /api/me, zero Firestore reads)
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
          const meRes = await fetch(`${API_BASE_URL}/api/me`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (meRes.ok) {
            const meData = await meRes.json();
            const profile = meData.user || {};
            userRole = profile.role || 'teacher';
            userName = profile.name || userName;
            userDept = profile.department || userDept;
            if (Array.isArray(profile.departments) && profile.departments.length > 0) {
              userDepts = profile.departments;
            } else if (profile.department) {
              userDepts = [profile.department];
            }
            if (userRole === 'student') {
              await signOut(auth);
              setUser(null);
              alert('Access Denied: Student accounts cannot access the Teacher/Admin Dashboard.');
              setAuthLoading(false);
              return;
            }
          }
        } catch (e) {
          console.warn('Could not fetch /api/me on auth change:', e);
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
        setTelemetryAuthToken(token);
      } else {
        setUser(null);
      }
      setAuthLoading(false);
    });

    return () => unsubscribe();
  }, []);

  // Inactivity & Tab Visibility Detector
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
    const IDLE_TIMEOUT_MS = 2 * 60 * 1000;
    const BG_GRACE_PERIOD_MS = 1 * 60 * 1000;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (isIdlePaused && pauseReason === 'idle') {
        setIsIdlePaused(false);
        setPauseReason(null);
        setIsLiveSyncActive(true);
      }
      idleTimer = setTimeout(() => {
        setIsIdlePaused(true);
        setPauseReason('idle');
        setIsLiveSyncActive(false);
      }, IDLE_TIMEOUT_MS);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (bgTimer) clearTimeout(bgTimer);
        bgTimer = setTimeout(() => {
          setIsIdlePaused(true);
          setPauseReason('background');
          setIsLiveSyncActive(false);
        }, BG_GRACE_PERIOD_MS);
      } else {
        if (bgTimer) {
          clearTimeout(bgTimer);
          bgTimer = null;
        }
        if (isIdlePaused && pauseReason === 'background') {
          setIsIdlePaused(false);
          setPauseReason(null);
          setIsLiveSyncActive(true);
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

  // Bootstrap loader (single API call replaces all startup Firestore queries)
  const loadBootstrap = useCallback(async () => {
    try {
      const token = await getAuthToken();
      if (!token) return;
      const res = await fetch(`${API_BASE_URL}/api/bootstrap`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.exams)) setExams(data.exams);
      if (Array.isArray(data.papers)) setPapers(data.papers);
      if (Array.isArray(data.departments) && data.departments.length > 0) {
        const missingDefaults = DEFAULT_DEPARTMENTS.filter(
          d => !data.departments.some(existing => existing.trim().toLowerCase() === d.trim().toLowerCase())
        );
        setDepartments([...data.departments, ...missingDefaults]);
      }
      if (data.maintenance) setMaintenanceConfig(data.maintenance);
      if (data.policies) {
        setDefaultDuration(data.policies.defaultDuration || 45);
        setWarningThreshold(data.policies.warningThreshold || 3);
      }
      if (Array.isArray(data.allowedDomains) && data.allowedDomains.length > 0) {
        setAllowedDomains(data.allowedDomains);
      }
    } catch (err) {
      console.error('Error loading bootstrap in AppContext:', err);
    }
  }, [getAuthToken]);

  const refreshPapers = useCallback(async () => {
    await loadBootstrap();
  }, [loadBootstrap]);

  const refreshExams = useCallback(async () => {
    await loadBootstrap();
  }, [loadBootstrap]);

  const refreshAllStaticData = useCallback(async () => {
    if (activeDataSource === 'supabase') return;
    await loadBootstrap();
  }, [activeDataSource, loadBootstrap]);

  const refreshUsers = useCallback(async () => {
    setIsUsersLoading(true);
    try {
      const token = await getAuthToken();
      const res = await fetch(`${API_BASE_URL}/api/users`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) return { students: [], teachers: [] };
      const data = await res.json();
      const sList = data.students || [];
      const tList = data.teachers || [];
      setStudents(sList);
      setTeachers(tList);
      setHasUsersLoaded(true);
      return { students: sList, teachers: tList };
    } catch (err) {
      console.error('Error fetching users in AppContext:', err);
      return { students: [], teachers: [] };
    } finally {
      setIsUsersLoading(false);
    }
  }, [getAuthToken]);

  const loadUsersOnDemand = useCallback(async (force = false) => {
    if (hasUsersLoaded && !force && (students.length > 0 || teachers.length > 0)) {
      return { students, teachers };
    }
    return await refreshUsers();
  }, [hasUsersLoaded, students, teachers, refreshUsers]);

  const refreshQuestions = useCallback(async (paperId = null) => {
    try {
      const token = await getAuthToken();
      const url = paperId
        ? `${API_BASE_URL}/api/questions?paperId=${encodeURIComponent(paperId)}`
        : `${API_BASE_URL}/api/questions`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) return [];
      const data = await res.json();
      const qList = data.questions || [];
      setQuestions(qList);
      return qList;
    } catch (err) {
      console.error('Error fetching questions in AppContext:', err);
      return [];
    }
  }, [getAuthToken]);

  const loadHistoricalAttempts = useCallback(async () => {
    setIsHistoryLoading(true);
    try {
      const token = await getAuthToken();
      const res = await fetch(`${API_BASE_URL}/api/attempts/recent?days=7`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) return [];
      const data = await res.json();
      const list = data.attempts || [];
      setAttempts(list);
      setHasHistoryLoaded(true);
      return list;
    } catch (e) {
      console.error('Failed to load recent attempts:', e);
      return [];
    } finally {
      setIsHistoryLoading(false);
    }
  }, [getAuthToken]);

  // Initial bootstrap once when user logs in
  const hasLoadedStaticDataRef = useRef(false);
  useEffect(() => {
    if (!user?.uid || hasLoadedStaticDataRef.current) return;
    hasLoadedStaticDataRef.current = true;
    loadBootstrap();
  }, [user?.uid, loadBootstrap]);

  // Real-Time SSE Live Attempts Stream (replaces Firestore onSnapshot — 0 Firestore reads!)
  useEffect(() => {
    if (!user?.uid || !isLiveSyncActive) return;

    let es = null;
    let cancelled = false;

    (async () => {
      const token = await getAuthToken();
      if (cancelled || !token) return;

      es = new EventSource(`${API_BASE_URL}/api/live-stream?token=${encodeURIComponent(token)}`);

      es.addEventListener('snapshot', (e) => {
        try {
          const data = JSON.parse(e.data);
          if (Array.isArray(data.attempts)) {
            setAttempts(prev => {
              if (prev.length === 0) return data.attempts;
              const liveMap = new Map(data.attempts.map(item => [item.id, item]));
              const cutoff7dMs = Date.now() - (7 * 24 * 60 * 60 * 1000);
              const updated = prev
                .filter(oldItem => {
                  const t = new Date(oldItem.startedAt || oldItem.submittedAt || 0).getTime();
                  return !t || t >= cutoff7dMs;
                })
                .map(oldItem => liveMap.has(oldItem.id) ? liveMap.get(oldItem.id) : oldItem);
              const existingIds = new Set(updated.map(p => p.id));
              data.attempts.forEach(item => {
                if (!existingIds.has(item.id)) updated.push(item);
              });
              return updated;
            });
          }
        } catch (_) {}
      });

      es.addEventListener('attempt_upsert', (e) => {
        try {
          const data = JSON.parse(e.data);
          const att = data.attempt;
          if (!att || !att.id) return;
          setAttempts(prev => {
            const idx = prev.findIndex(item => item.id === att.id);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = att;
              return copy;
            }
            return [att, ...prev];
          });
        } catch (_) {}
      });

      es.addEventListener('attempt_cleared', () => {
        loadHistoricalAttempts();
      });

      es.onerror = () => {
        // EventSource auto-reconnects seamlessly
      };
    })();

    return () => {
      cancelled = true;
      if (es) es.close();
    };
  }, [user?.uid, isLiveSyncActive, getAuthToken, loadHistoricalAttempts]);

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
    isLiveSyncActive,
    isIdlePaused,
    pauseReason,
    resumeLiveSync,
    toggleLiveSync,
    activeDataSource,
    setActiveDataSource,
    supabaseOverview,
    supabaseExams,
    supabasePapers,
    archiveParticipantsCache,
    setArchiveParticipantsCache,
    isSupabaseLoading,
    loadSupabaseArchiveData,
    loadUsersOnDemand,
    isUsersLoading,
    hasUsersLoaded,
    refreshAllStaticData,
    refreshUsers,
    refreshPapers,
    refreshExams,
    refreshQuestions,
    loadHistoricalAttempts,
    isHistoryLoading,
    hasHistoryLoaded,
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
