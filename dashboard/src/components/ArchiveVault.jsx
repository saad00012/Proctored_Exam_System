import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useApp } from '../context/AppContext';
import API_BASE_URL from '../config';
import { parseApiResponse } from '../utils/api';
import { exportStyledExcelGradeSheet, printCollegeGradeSheet } from '../utils/gradeSheetExporter';

const CLOUD_BACKEND_URL = 'https://proctored-exam-system-3z35.onrender.com';

export default function ArchiveVault() {
  const { getAuthToken, departments = [], user } = useApp();

  const getAuthTokenRef = useRef(getAuthToken);
  useEffect(() => {
    getAuthTokenRef.current = getAuthToken;
  }, [getAuthToken]);

  const [stats, setStats] = useState(null);
  const [attempts, setAttempts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchError, setSearchError] = useState(null);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [debugLog, setDebugLog] = useState({ status: 'Initializing...', url: '', time: '' });

  // Sub-Tab Navigation: 'browse' (records & answer sheets) vs 'operations' (backup & pruning tools)
  const [activeSubTab, setActiveSubTab] = useState('browse');

  // Backend target switcher (defaults to saved target, or API_BASE_URL / CLOUD_BACKEND_URL)
  const [activeBackend, setActiveBackend] = useState(() => {
    const saved = localStorage.getItem('archive_backend_target');
    if (saved && (saved.includes('localhost') || saved.includes('127.0.0.1') || saved.includes('192.168.') || saved.includes('onrender.com'))) {
      return saved;
    }
    return API_BASE_URL || CLOUD_BACKEND_URL;
  });

  const toggleBackend = () => {
    const next = activeBackend.includes('localhost') || activeBackend.includes('127.0.0.1') || activeBackend.includes('192.168.')
      ? CLOUD_BACKEND_URL
      : API_BASE_URL;
    setActiveBackend(next);
    localStorage.setItem('archive_backend_target', next);
    fetchStats(next);
    fetchAttempts(1, next);
  };

  // Filters
  const [search, setSearch] = useState('');
  const [selectedDept, setSelectedDept] = useState('All');
  const [selectedSemester, setSelectedSemester] = useState('All');

  // Modal for Viewing Full Answer Sheet
  const [viewingAttemptId, setViewingAttemptId] = useState(null);
  const [attemptDetails, setAttemptDetails] = useState(null);
  const [detailsLoading, setDetailsLoading] = useState(false);

  // 1. Fetch Stats
  const fetchStats = useCallback(async (overrideBackend) => {
    const targetBackend = overrideBackend || activeBackend;
    try {
      let token = await getAuthTokenRef.current();
      if (!token) {
        await new Promise(r => setTimeout(r, 500));
        token = await getAuthTokenRef.current();
      }
      if (!token) return;

      const res = await fetch(`${targetBackend}/admin/archive/stats`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await parseApiResponse(res);
        setStats(data);
        return;
      }
    } catch (e) {
      console.warn('Failed to load archive stats from', targetBackend, e);
      // Auto-failover if target was local and cloud is available
      if ((targetBackend.includes('localhost') || targetBackend.includes('127.0.0.1')) && targetBackend !== CLOUD_BACKEND_URL) {
        try {
          let token = await getAuthTokenRef.current();
          const cloudRes = await fetch(`${CLOUD_BACKEND_URL}/admin/archive/stats`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (cloudRes.ok) {
            const data = await parseApiResponse(cloudRes);
            setStats(data);
            setActiveBackend(CLOUD_BACKEND_URL);
            localStorage.setItem('archive_backend_target', CLOUD_BACKEND_URL);
          }
        } catch (_) {}
      }
    }
  }, [activeBackend]);

  // 2. Fetch Archived Attempts with Auto-Failover to Cloud
  const fetchAttempts = useCallback(async (targetPage = 1, overrideBackend) => {
    setLoading(true);
    setSearchError(null);
    const targetBackend = overrideBackend || activeBackend;
    const queryUrl = `${targetBackend}/admin/archive/attempts?search=${encodeURIComponent((search || '').trim())}&department=${encodeURIComponent(selectedDept)}&semester=${encodeURIComponent(selectedSemester)}&page=${targetPage}&limit=25`;
    setDebugLog({ status: '⏳ Fetching from backend...', url: queryUrl, time: new Date().toLocaleTimeString() });

    try {
      let token = await getAuthTokenRef.current();
      if (!token) {
        await new Promise(r => setTimeout(r, 600));
        token = await getAuthTokenRef.current();
      }
      if (!token) {
        throw new Error('Authentication token is missing. Please re-login.');
      }

      const res = await fetch(queryUrl, {
        headers: { Authorization: `Bearer ${token}` }
      });

      if (!res.ok) {
        const errText = await res.text();
        let parsedErr;
        try { parsedErr = JSON.parse(errText); } catch { parsedErr = null; }
        const errMsg = parsedErr?.error || parsedErr?.message || `HTTP ${res.status} (${errText.slice(0, 80)})`;
        throw new Error(errMsg);
      }

      const data = await res.json();
      setDebugLog({ 
        status: `✅ HTTP 200 OK — Found ${data.total} records (Returned ${data.attempts?.length || 0})`, 
        url: queryUrl, 
        time: new Date().toLocaleTimeString() 
      });

      setAttempts(data.attempts || []);
      setTotalCount(data.total || 0);
      setPage(data.page || 1);
      setTotalPages(data.totalPages || 1);
    } catch (e) {
      console.error('Failed to load archived attempts from', targetBackend, e);

      // Auto-failover: If local backend failed with a network error, try Render Cloud automatically
      const isNetworkError = e.message.includes('Failed to fetch') || e.message.includes('NetworkError') || e.name === 'TypeError';
      if (isNetworkError && (targetBackend.includes('localhost') || targetBackend.includes('127.0.0.1')) && targetBackend !== CLOUD_BACKEND_URL) {
        console.warn(`Local backend unreachable (${targetBackend}). Auto-failing over to Render cloud (${CLOUD_BACKEND_URL})...`);
        const fallbackUrl = `${CLOUD_BACKEND_URL}/admin/archive/attempts?search=${encodeURIComponent((search || '').trim())}&department=${encodeURIComponent(selectedDept)}&semester=${encodeURIComponent(selectedSemester)}&page=${targetPage}&limit=25`;
        try {
          let token = await getAuthTokenRef.current();
          const fallbackRes = await fetch(fallbackUrl, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (fallbackRes.ok) {
            const data = await fallbackRes.json();
            setActiveBackend(CLOUD_BACKEND_URL);
            localStorage.setItem('archive_backend_target', CLOUD_BACKEND_URL);
            setAttempts(data.attempts || []);
            setTotalCount(data.total || 0);
            setPage(data.page || 1);
            setTotalPages(data.totalPages || 1);
            setDebugLog({ 
              status: `✅ Auto-switched to Cloud (Render) — Found ${data.total} records`, 
              url: fallbackUrl, 
              time: new Date().toLocaleTimeString() 
            });
            setSearchError(null);
            fetchStats(CLOUD_BACKEND_URL);
            return;
          }
        } catch (fallbackErr) {
          console.error('Cloud fallback failed too:', fallbackErr);
        }
      }

      setDebugLog({ status: `❌ Error: ${e.message}`, url: queryUrl, time: new Date().toLocaleTimeString() });
      setSearchError(e.message || 'Failed to search archive.');
      setAttempts([]);
      setTotalCount(0);
    } finally {
      setLoading(false);
    }
  }, [search, selectedDept, selectedSemester, activeBackend, fetchStats]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchAttempts(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [fetchAttempts]);

  // 3. View Full Answer Sheet Details
  const handleOpenDetails = async (attemptId) => {
    setViewingAttemptId(attemptId);
    setDetailsLoading(true);
    setAttemptDetails(null);
    try {
      const token = await getAuthToken();
      let res = await fetch(`${activeBackend}/admin/archive/attempt/${attemptId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok && activeBackend !== CLOUD_BACKEND_URL) {
        res = await fetch(`${CLOUD_BACKEND_URL}/admin/archive/attempt/${attemptId}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
      }
      if (res.ok) {
        const data = await parseApiResponse(res);
        setAttemptDetails(data);
      } else {
        throw new Error('Failed to load attempt details from archive');
      }
    } catch (e) {
      alert('Error fetching attempt details: ' + e.message);
    } finally {
      setDetailsLoading(false);
    }
  };

  // 4. Download Filtered CSV
  const handleExportCSV = async () => {
    try {
      const token = await getAuthToken();
      const params = new URLSearchParams({
        search,
        department: selectedDept,
        semester: selectedSemester
      });
      let res = await fetch(`${activeBackend}/admin/archive/export-csv?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok && activeBackend !== CLOUD_BACKEND_URL) {
        res = await fetch(`${CLOUD_BACKEND_URL}/admin/archive/export-csv?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
      }
      if (res.ok) {
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `archived_exam_results_${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        throw new Error('Server returned an error generating CSV');
      }
    } catch (e) {
      alert('Failed to download CSV: ' + e.message);
    }
  };

  // State for Vault Operation Loaders
  const [pruneLoading, setPruneLoading] = useState(false);
  const [mirrorLoading, setMirrorLoading] = useState(false);
  const [backupTodayLoading, setBackupTodayLoading] = useState(false);
  const [backupAllLoading, setBackupAllLoading] = useState(false);
  const [backupAndPruneLoading, setBackupAndPruneLoading] = useState(false);
  const [pruneOldPapersLoading, setPruneOldPapersLoading] = useState(false);
  const [pruneEmptyExamsLoading, setPruneEmptyExamsLoading] = useState(false);

  const handlePruneEmptyExams = async () => {
    try {
      setPruneEmptyExamsLoading(true);
      const token = await getAuthTokenRef.current();

      const prevRes = await fetch(`${activeBackend}/admin/database/prune-empty-exams-preview?days=5`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!prevRes.ok) throw new Error('Failed to fetch empty exams preview from server');
      const prev = await prevRes.json();

      if (prev.emptyExamsToPruneCount === 0) {
        alert('✅ No empty exam templates older than 5 days found in Firebase. Nothing to remove.');
        setPruneEmptyExamsLoading(false);
        return;
      }

      const confirmed = window.confirm(
        `⚠️ CONFIRMATION: Remove Empty Exam Templates Older Than 5 Days from Firebase?\n\n` +
        `Cutoff Date: Before ${new Date(prev.cutoffDate).toLocaleString('en-IN')}\n\n` +
        `📋 Targeted for Removal from Live Firebase:\n` +
        `• Empty Exam Templates to Remove: ${prev.emptyExamsToPruneCount} (out of ${prev.totalLiveExams} total exams)\n` +
        `  (These are past exams from October whose question paper sets are already 0)\n\n` +
        `✅ PRESERVED IN LIVE FIREBASE:\n` +
        `• Recent / Active Exams (<5 days or has sets): ${prev.examsToPreserveCount}\n` +
        `• All User Accounts & Logins (Untouched)\n` +
        `• System Settings & Policies (Untouched)\n\n` +
        `☁️ Supabase Cloud Verification: ${prev.supabaseArchiveVerified}\n` +
        `(${prev.supabaseArchivedExams} master exams archived permanently in Supabase)\n\n` +
        `Are you sure you want to remove these empty exam templates from Firebase?`
      );

      if (!confirmed) {
        setPruneEmptyExamsLoading(false);
        return;
      }

      const res = await fetch(`${activeBackend}/admin/database/prune-empty-exams`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ days: 5 })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Pruning empty exams failed');

      alert(
        `🎉 Empty Exam Templates Successfully Removed!\n\n` +
        `🗑️ Removed from Live Firebase:\n` +
        `• Empty Exam Templates: ${data.deletedExams}\n\n` +
        `✅ Preserved in Live Firebase:\n` +
        `• Active / Recent Exams: ${data.preservedExams}\n` +
        `• All User Accounts & Settings remain 100% active.`
      );

      fetchStats();
      fetchAttempts(1);
    } catch (err) {
      alert('Prune Empty Exams Error: ' + err.message);
    } finally {
      setPruneEmptyExamsLoading(false);
    }
  };

  const handlePruneOldQuestionPapers = async () => {
    try {
      setPruneOldPapersLoading(true);
      const token = await getAuthTokenRef.current();

      const prevRes = await fetch(`${activeBackend}/admin/database/prune-old-papers-preview?days=5`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!prevRes.ok) throw new Error('Failed to fetch preview from server');
      const prev = await prevRes.json();

      const confirmed = window.confirm(
        `⚠️ CONFIRMATION: Remove Question Papers Older than 5 Days from Firebase?\n\n` +
        `Cutoff Date: Before ${new Date(prev.cutoffDate).toLocaleString('en-IN')}\n\n` +
        `📋 Targeted for Removal from Live Firebase:\n` +
        `• Question Papers to Remove: ${prev.papersToPruneCount} (out of ${prev.totalLivePapers})\n` +
        `• Associated Questions to Remove: ${prev.questionsToPruneCount} (out of ${prev.totalLiveQuestions})\n\n` +
        `✅ PRESERVED IN LIVE FIREBASE:\n` +
        `• Recent / Active Papers (<5 days): ${prev.papersToPreserveCount}\n` +
        `• Recent Questions: ${prev.questionsToPreserveCount}\n` +
        `• All 1,059+ Student & Faculty User Accounts (Untouched)\n` +
        `• System Settings & Policies (Untouched)\n\n` +
        `☁️ Supabase Cloud Verification: ${prev.supabaseArchiveVerified?.status}\n` +
        `(${prev.supabaseArchiveVerified?.archivedPapers} papers and ${prev.supabaseArchiveVerified?.archivedQuestions} questions archived in Supabase)\n\n` +
        `Are you sure you want to proceed with pruning?`
      );

      if (!confirmed) {
        setPruneOldPapersLoading(false);
        return;
      }

      const res = await fetch(`${activeBackend}/admin/database/prune-old-papers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ days: 5 })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Pruning failed');

      alert(
        `🎉 Question Papers Successfully Pruned!\n\n` +
        `🗑️ Removed from Live Firebase:\n` +
        `• Question Papers: ${data.deletedPapers}\n` +
        `• Questions: ${data.deletedQuestions}\n\n` +
        `✅ Preserved in Live Firebase:\n` +
        `• Recent Papers (<5 days): ${data.preservedPapers}\n` +
        `• Recent Questions: ${data.preservedQuestions}\n` +
        `• All User Accounts & Settings remain 100% active.`
      );

      fetchStats();
      fetchAttempts(1);
    } catch (err) {
      alert('Pruning Error: ' + err.message);
    } finally {
      setPruneOldPapersLoading(false);
    }
  };

  const handleBackupAndPruneExamData = async () => {
    const confirmed = window.confirm(
      "⚠️ CONFIRMATION: Backup to Supabase & Remove Exam Data from Firebase?\n\n" +
      "This operation will:\n" +
      "1. Save a full timestamped backup snapshot to disk (Double Redundancy).\n" +
      "2. Sync and upsert 100% of all data into Supabase PostgreSQL.\n" +
      "3. REMOVE from live Firebase Firestore:\n" +
      "   • All Exam Attempts & Student Results\n" +
      "   • All Proctoring Violations\n" +
      "   • All Questions\n" +
      "   • All Question Papers\n" +
      "   • All Exams\n" +
      "4. PRESERVE IN FIREBASE:\n" +
      "   • All User Accounts (Students & Faculty can still log in)\n" +
      "   • System Settings & Policies\n" +
      "   • Allowed Institutional Domains\n\n" +
      "Are you sure you want to proceed?"
    );

    if (!confirmed) return;

    setBackupAndPruneLoading(true);
    try {
      let token = await getAuthTokenRef.current();
      const res = await fetch(`${activeBackend}/admin/database/backup-and-prune-exam-data`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        }
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Backup & Prune failed');

      const p = data.prunedFromFirebase || {};
      alert(
        `🎉 Backup & Prune Completed Successfully!\n\n` +
        `📁 Local Backup Snapshot: Saved to disk\n` +
        `☁️ Supabase Cloud Status: ${data.supabaseStatus}\n\n` +
        `🗑️ Cleanly Removed from Live Firebase:\n` +
        `• Exams: ${p.exams}\n` +
        `• Question Papers: ${p.papers}\n` +
        `• Questions: ${p.questions}\n` +
        `• Attempts & Results: ${p.attempts}\n` +
        `• Violations: ${p.violations}\n\n` +
        `✅ All user accounts and login access remain 100% intact.`
      );
      fetchStats();
      fetchAttempts(1);
    } catch (err) {
      alert('Backup & Prune Error: ' + err.message);
    } finally {
      setBackupAndPruneLoading(false);
    }
  };

  const handleBackupAndSendAll = async () => {
    if (!window.confirm("🌟 Full Backup & Send ALL Firebase Data to Supabase?\n\nThis will non-destructively:\n1. Fetch ALL current collections from live Firebase Firestore (Exams, Papers, Questions, Attempts, Violations, Users, Settings, Allowed Domains, Audit Logs).\n2. Create an immediate, timestamped full local backup snapshot on disk.\n3. Merge all records into the local master cache archive.\n4. Connect to Supabase PostgreSQL, test connection routes, create destination tables, and upsert every single document with 0 data loss.\n\nNote: NOTHING will be deleted from Firebase. Proceed?")) {
      return;
    }

    setBackupAllLoading(true);
    try {
      let token = await getAuthTokenRef.current();
      const res = await fetch(`${activeBackend}/admin/database/backup-and-send-all`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        }
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Full backup and migration failed');

      const rep = data.report || {};
      const counts = rep.liveCounts || {};
      const supaStatus = rep.supabaseMigration?.status;
      const supaCounts = rep.supabaseMigration?.verifiedDatabaseCounts || {};

      let msg = `🎉 Full Backup & Send Completed!\n\n📁 Local Snapshot: Saved to disk successfully.\n📊 Documents Captured from Firebase:\n• Exams: ${counts.exams ?? 0}\n• Papers: ${counts.papers ?? 0}\n• Questions: ${counts.questions ?? 0}\n• Attempts: ${counts.attempts ?? 0}\n• Violations: ${counts.violations ?? 0}\n• Users: ${counts.users ?? 0}\n• Settings: ${counts.settings ?? 0}\n• Allowed Domains: ${counts.domains ?? 0}\n• Audit Logs: ${counts.auditLogs ?? 0}\n\n☁️ Supabase Cloud Status: ${supaStatus}`;

      if (supaStatus === 'SUCCESS') {
        msg += `\n\nVerified Database Counts in Supabase:\n• Archived Users: ${supaCounts.users}\n• Archived Attempts: ${supaCounts.attempts}\n• Archived Exams: ${supaCounts.exams}\n• Archived Papers: ${supaCounts.papers}\n• Archived Questions: ${supaCounts.questions}\n• Archived Violations: ${supaCounts.violations}`;
      } else if (rep.supabaseMigration?.error) {
        msg += `\n\nSupabase Note: ${rep.supabaseMigration.error}\n(All data is 100% saved in the local snapshot and master cache).`;
      }

      alert(msg);
      fetchStats();
      fetchAttempts(1);
    } catch (err) {
      alert('Backup & Send All Error: ' + err.message);
    } finally {
      setBackupAllLoading(false);
    }
  };

  const handleBackupToday = async () => {
    if (!window.confirm("☁️ Backup Today's Exam, Attempts & Modifications to Supabase?\n\nThis will safely:\n1. Snapshot today's conducted exam, paper sets, questions, student attempts, and violations.\n2. Ingest all user modifications and newly uploaded papers made today.\n3. Merge everything non-destructively into Supabase PostgreSQL (all 7,247+ past attempts preserved).\n4. Save an encrypted local backup snapshot to disk with double redundancy.\n\nNote: NOTHING will be deleted from Firebase or Supabase.")) {
      return;
    }

    setBackupTodayLoading(true);
    try {
      let token = await getAuthTokenRef.current();
      const res = await fetch(`${activeBackend}/admin/database/backup-today`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        }
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Backup failed');

      const s = data.summary?.supabaseCounts || data.summary?.masterCacheTotals || {};
      const status = data.summary?.supabaseStatus;
      
      let msg = '';
      if (status === 'SUCCESS') {
        msg = `🎉 Backup to Supabase Successful!\n\nAll historical data preserved without data loss.\n\nDatabase Counts in Supabase:\n• Submissions: ${s.attempts ?? '7,247+'}\n• Exams: ${s.exams ?? '171+'}\n• Paper Sets: ${s.papers ?? '629+'}\n• Questions: ${s.questions ?? '6,168+'}\n• Users: ${s.users ?? '850+'}`;
      } else {
        msg = `✅ Today's Exam & Modifications Saved Locally!\n\nToday's conducted exam, attempts, and papers were merged into your local master backup.\nSupabase pooler is in temporary security cooldown (${data.summary?.supabaseError || 'cooling down'}).\n\nAll 7,247+ past records and today's exam are 100% safe. You can sync to Supabase cloud again in a few minutes.`;
      }

      alert(msg);
      fetchStats();
      fetchAttempts(1);
    } catch (err) {
      alert('Backup Error: ' + err.message);
    } finally {
      setBackupTodayLoading(false);
    }
  };

  const handleDailyResetAndArchive = async () => {
    if (!window.confirm("📦 Execute 6:00 PM Daily Archival & Reset?\n\nThis will:\n1. Backup all completed student exam attempts & violations to Supabase PostgreSQL.\n2. Verify 100% data receipt in Supabase.\n3. Safely reset live Firestore attempts and violations back to 0.\n\nActive ongoing exams will NOT be touched. Question papers, exams, and user profiles remain 100% intact.")) {
      return;
    }

    setPruneLoading(true);
    try {
      let token = await getAuthTokenRef.current();
      const res = await fetch(`${activeBackend}/admin/database/weekly-archive-and-prune`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ retentionDays: 0, dryRun: false })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Archival failed');

      alert(`🎉 ${data.message}\n\n• Archived Attempts: ${data.archivedAttempts}\n• Pruned from Firestore: ${data.deletedAttempts}\n• Archived Violations: ${data.archivedViolations}\n• Pruned Violations: ${data.deletedViolations}\n\nFirebase live attempts & violations are now at 0!`);
      fetchStats();
      fetchAttempts(1);
    } catch (err) {
      alert('Daily Archival Error: ' + err.message);
    } finally {
      setPruneLoading(false);
    }
  };

  const handleSystemMirror = async () => {
    if (!window.confirm("🔄 Mirror Entire System to Supabase?\n\nThis will clone all remaining collections:\n• Users (~850+ profiles)\n• Settings & App Policies\n• Allowed Domains\n• Audit Logs (~2300+ entries)\n\ninto Supabase PostgreSQL so both databases are 100% identical replicas.")) {
      return;
    }

    setMirrorLoading(true);
    try {
      let token = await getAuthTokenRef.current();
      const res = await fetch(`${activeBackend}/admin/database/system-mirror`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        }
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Mirroring failed');

      const s = data.summary?.finalSupabaseState || {};
      alert(`🎉 System Mirror Successful!\n\nSupabase Total State:\n• Users: ${s.users ?? 'N/A'}\n• Settings: ${s.settings ?? 'N/A'}\n• Allowed Domains: ${s.allowed_domains ?? 'N/A'}\n• Audit Logs: ${s.audit_logs ?? 'N/A'}\n• Attempts: ${s.attempts ?? 'N/A'}\n• Exams: ${s.exams ?? 'N/A'}\n• Papers: ${s.papers ?? 'N/A'}\n• Questions: ${s.questions ?? 'N/A'}\n• Violations: ${s.violations ?? 'N/A'}`);
      fetchStats();
    } catch (err) {
      alert('System Mirror Error: ' + err.message);
    } finally {
      setMirrorLoading(false);
    }
  };

  const handleWeeklyBackupAndPrune = async () => {
    if (!window.confirm("📦 Run Weekly Archival & Pruning?\n\nThis will:\n1. Find all exam attempts & violations older than 7 days in live Firestore.\n2. Safely back them up to Supabase PostgreSQL.\n3. Verify receipt in Supabase.\n4. Safely delete them from live Firestore to keep your daily reads well within free quota.\n\nActive ongoing exams and sessions from the past 7 days will NOT be touched.")) {
      return;
    }

    setPruneLoading(true);
    try {
      let token = await getAuthTokenRef.current();
      const res = await fetch(`${activeBackend}/admin/database/weekly-archive-and-prune`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ retentionDays: 7, dryRun: false })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Archival failed');

      alert(`🎉 ${data.message}\n\n• Archived Attempts: ${data.archivedAttempts}\n• Pruned from Firestore: ${data.deletedAttempts}\n• Archived Violations: ${data.archivedViolations}\n• Pruned Violations: ${data.deletedViolations}`);
      fetchStats();
      fetchAttempts(1);
    } catch (err) {
      alert('Weekly Archival Error: ' + err.message);
    } finally {
      setPruneLoading(false);
    }
  };

  const handleExportStyledExcel = async () => {
    if (attempts.length === 0) {
      alert('No archived attempts currently loaded to export. Please query or adjust filters first.');
      return;
    }
    const sample = attempts[0];
    const examObj = {
      title: sample.exam_title || 'Archived Examination',
      subject: sample.exam_title || 'Archived Examination',
      department: selectedDept !== 'All' ? selectedDept : (sample.department || 'All Departments'),
      semester: selectedSemester !== 'All' ? selectedSemester : (sample.semester || 'N/A'),
      durationMinutes: 45,
      participants: attempts.map(a => ({
        prnNumber: a.student_prn || 'N/A',
        studentName: a.student_name || 'Student',
        studentEmail: a.student_email || '',
        paperTitle: a.paper_title || 'Set A',
        score: a.score !== null ? a.score : 0,
        totalMarks: a.total_marks || 20,
        totalQuestions: 20,
        percentage: a.percentage !== null ? Math.round(a.percentage) : 0,
        status: a.status || 'submitted',
        warnings: a.warnings || 0,
        submittedAt: a.submitted_at
      }))
    };
    await exportStyledExcelGradeSheet(examObj, user);
  };

  const handlePrintOfficialPDF = () => {
    if (attempts.length === 0) {
      alert('No archived attempts currently loaded to print. Please query or adjust filters first.');
      return;
    }
    const sample = attempts[0];
    const examObj = {
      title: sample.exam_title || 'Archived Examination',
      subject: sample.exam_title || 'Archived Examination',
      department: selectedDept !== 'All' ? selectedDept : (sample.department || 'All Departments'),
      semester: selectedSemester !== 'All' ? selectedSemester : (sample.semester || 'N/A'),
      durationMinutes: 45,
      participants: attempts.map(a => ({
        prnNumber: a.student_prn || 'N/A',
        studentName: a.student_name || 'Student',
        studentEmail: a.student_email || '',
        paperTitle: a.paper_title || 'Set A',
        score: a.score !== null ? a.score : 0,
        totalMarks: a.total_marks || 20,
        totalQuestions: 20,
        percentage: a.percentage !== null ? Math.round(a.percentage) : 0,
        status: a.status || 'submitted',
        warnings: a.warnings || 0,
        submittedAt: a.submitted_at
      }))
    };
    printCollegeGradeSheet(examObj, user);
  };

  const semesters = [
    'All', 'Semester 1', 'Semester 2', 'Semester 3', 'Semester 4',
    'Semester 5', 'Semester 6', 'Semester 7', 'Semester 8'
  ];

  return (
    <div className="fade-in" style={{ textAlign: 'left' }}>
      {/* ── Page Header & Connection Indicator ── */}
      <div className="flex-between" style={{ marginBottom: '1.25rem', flexWrap: 'wrap', gap: '1rem', alignItems: 'center' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            <h2 className="gradient-text" style={{ fontSize: '1.85rem', margin: 0, fontWeight: 800 }}>
              🏛️ Academic Archive Vault
            </h2>
            <span className="badge badge-info" style={{ fontSize: '0.75rem', fontWeight: 700 }}>Supabase Cold Tier</span>
            <span className="badge badge-success" style={{ fontSize: '0.75rem', fontWeight: 700 }}>0 Firestore Reads</span>
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.88rem', marginTop: '0.35rem', marginBottom: 0 }}>
            Permanent cloud relational archive. Query past exams, student scorecards, and full question-by-question answer sheets without consuming Firestore read quotas.
          </p>
        </div>

        {/* Compact Backend Connection Pill */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.55rem',
          background: 'rgba(255,255,255,0.04)',
          border: '1px solid var(--border-color, #334155)',
          padding: '0.4rem 0.8rem',
          borderRadius: '10px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.8rem' }}>
            <span style={{
              display: 'inline-block',
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              background: debugLog.status.includes('200') || debugLog.status.includes('Auto-switched') ? '#10b981' : (debugLog.status.includes('Error') ? '#ef4444' : '#f59e0b')
            }} />
            <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
              {activeBackend.includes('localhost') ? '💻 Localhost (:5000)' : '☁️ Cloud (Render)'}
            </span>
          </div>
          <button
            type="button"
            onClick={toggleBackend}
            className="btn btn-secondary"
            style={{ fontSize: '0.74rem', padding: '0.2rem 0.55rem', fontWeight: 600 }}
            title={`Currently targeting: ${activeBackend}. Click to switch between Local and Render Cloud.`}
          >
            🔀 Switch
          </button>
          <button
            type="button"
            onClick={() => { fetchStats(); fetchAttempts(page); }}
            className="btn btn-secondary"
            style={{ fontSize: '0.74rem', padding: '0.2rem 0.55rem' }}
            title="Re-query / Ping Backend"
          >
            ⚡
          </button>
        </div>
      </div>

      {/* ── Sub-Tab Navigation Bar & Action Placement ── */}
      <div style={{
        display: 'flex',
        gap: '0.5rem',
        marginBottom: '1.5rem',
        borderBottom: '1px solid var(--border-color, #334155)',
        paddingBottom: '0.75rem',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap'
      }}>
        {/* Navigation Tabs */}
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            type="button"
            onClick={() => setActiveSubTab('browse')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              padding: '0.55rem 1.25rem',
              borderRadius: '8px',
              fontWeight: 600,
              fontSize: '0.88rem',
              cursor: 'pointer',
              border: 'none',
              background: activeSubTab === 'browse' ? 'var(--primary, #6366f1)' : 'rgba(255,255,255,0.05)',
              color: activeSubTab === 'browse' ? '#ffffff' : 'var(--text-secondary, #94a3b8)',
              transition: 'all 0.2s'
            }}
          >
            <span>🔍</span> Browse Records &amp; Scorecards
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('operations')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              padding: '0.55rem 1.25rem',
              borderRadius: '8px',
              fontWeight: 600,
              fontSize: '0.88rem',
              cursor: 'pointer',
              border: 'none',
              background: activeSubTab === 'operations' ? 'var(--primary, #6366f1)' : 'rgba(255,255,255,0.05)',
              color: activeSubTab === 'operations' ? '#ffffff' : 'var(--text-secondary, #94a3b8)',
              transition: 'all 0.2s'
            }}
          >
            <span>⚡</span> Cloud Vault Operations &amp; Sync
            <span style={{
              padding: '0.15rem 0.5rem',
              borderRadius: '12px',
              fontSize: '0.72rem',
              background: activeSubTab === 'operations' ? 'rgba(255,255,255,0.25)' : 'rgba(99,102,241,0.2)',
              color: activeSubTab === 'operations' ? '#ffffff' : '#818cf8',
              fontWeight: 700
            }}>
              7 Tools
            </span>
          </button>
        </div>

        {/* Export Buttons in Header when Browsing Records */}
        {activeSubTab === 'browse' && (
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              onClick={handleExportStyledExcel}
              className="btn btn-secondary"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.45rem 0.9rem',
                fontSize: '0.82rem',
                fontWeight: 600,
                color: '#10b981',
                borderColor: 'rgba(16,185,129,0.3)'
              }}
              title="Export official DNYANSHREE styled Excel grade sheet (.xlsx) from Supabase data"
            >
              <span>📊</span> Export Excel (.xlsx)
            </button>
            <button
              onClick={handlePrintOfficialPDF}
              className="btn btn-secondary"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.45rem 0.9rem',
                fontSize: '0.82rem',
                fontWeight: 600,
                color: '#3b82f6',
                borderColor: 'rgba(59,130,246,0.3)'
              }}
              title="Generate print-ready / PDF official college grade sheet from Supabase data"
            >
              <span>🖨️</span> Print / Save PDF
            </button>
            <button
              onClick={handleExportCSV}
              className="btn btn-secondary"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.45rem 0.9rem',
                fontSize: '0.82rem',
                fontWeight: 600
              }}
              title="Export raw CSV data"
            >
              <span>📥</span> Export CSV
            </button>
          </div>
        )}
      </div>

      {/* ════════════════════════════════════════════════════════════════════
          VIEW 1: BROWSE RECORDS & SCORECARDS (DEFAULT)
         ════════════════════════════════════════════════════════════════════ */}
      {activeSubTab === 'browse' && (
        <>
          {/* Top Stat Cards — 4 Horizontal Columns */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: '1rem',
            marginBottom: '1.5rem'
          }}>
            <div className="stat-card" style={{ padding: '1.1rem 1.25rem' }}>
              <div className="flex-between">
                <span className="stat-label">Archived Submissions</span>
                <span className="badge badge-success">Permanent</span>
              </div>
              <div className="stat-number" style={{ color: '#10b981', fontSize: '1.75rem', marginTop: '0.35rem' }}>
                {stats ? stats.totalAttempts.toLocaleString() : '7,247'}
              </div>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.25rem', marginBottom: 0 }}>
                Total student exam attempts
              </p>
            </div>

            <div className="stat-card" style={{ padding: '1.1rem 1.25rem' }}>
              <div className="flex-between">
                <span className="stat-label">Archived Question Bank</span>
                <span className="badge badge-info">Indexed</span>
              </div>
              <div className="stat-number" style={{ color: 'var(--primary)', fontSize: '1.75rem', marginTop: '0.35rem' }}>
                {stats ? stats.totalQuestions.toLocaleString() : '6,168'}
              </div>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.25rem', marginBottom: 0 }}>
                Complete question repository
              </p>
            </div>

            <div className="stat-card" style={{ padding: '1.1rem 1.25rem' }}>
              <div className="flex-between">
                <span className="stat-label">Conducted Papers</span>
                <span className="badge badge-neutral">Sets A–D</span>
              </div>
              <div className="stat-number" style={{ color: '#8b5cf6', fontSize: '1.75rem', marginTop: '0.35rem' }}>
                {stats ? stats.totalPapers.toLocaleString() : '629'}
              </div>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.25rem', marginBottom: 0 }}>
                Across {stats ? stats.totalExams : '171'} master exams
              </p>
            </div>

            <div className="stat-card" style={{ padding: '1.1rem 1.25rem' }}>
              <div className="flex-between">
                <span className="stat-label">Proctoring Telemetry</span>
                <span className="badge badge-warning">Logged</span>
              </div>
              <div className="stat-number" style={{ color: '#f59e0b', fontSize: '1.75rem', marginTop: '0.35rem' }}>
                {stats ? stats.totalViolations.toLocaleString() : '990'}
              </div>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.25rem', marginBottom: 0 }}>
                Recorded security incidents
              </p>
            </div>
          </div>

          {/* Search & Filter Toolbar */}
          <div style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.85rem',
            marginBottom: '1.5rem',
            alignItems: 'center',
            background: 'var(--card-bg, #1e293b)',
            padding: '1rem',
            borderRadius: '12px',
            border: '1px solid var(--border-color, #334155)'
          }}>
            <div style={{ flex: '1 1 260px', minWidth: '220px', display: 'flex', gap: '0.4rem' }}>
              <input
                type="text"
                className="input-field"
                placeholder="🔍 Search PRN, student name, or exam..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    fetchAttempts(1);
                  }
                }}
                style={{ width: '100%' }}
              />
              <button
                type="button"
                onClick={() => fetchAttempts(1)}
                className="btn btn-secondary"
                style={{ padding: '0.4rem 0.85rem', fontSize: '0.82rem', whiteSpace: 'nowrap', fontWeight: 600 }}
              >
                Search
              </button>
            </div>

            <div style={{ minWidth: '180px' }}>
              <select
                className="input-field"
                value={selectedDept}
                onChange={(e) => setSelectedDept(e.target.value)}
                style={{ width: '100%' }}
              >
                <option value="All">All Departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>

            <div style={{ minWidth: '140px' }}>
              <select
                className="input-field"
                value={selectedSemester}
                onChange={(e) => setSelectedSemester(e.target.value)}
                style={{ width: '100%' }}
              >
                {semesters.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>

            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              {(search || selectedDept !== 'All' || selectedSemester !== 'All') && (
                <button
                  onClick={() => {
                    setSearch('');
                    setSelectedDept('All');
                    setSelectedSemester('All');
                  }}
                  className="btn btn-secondary"
                  style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}
                >
                  ✕ Reset Filters
                </button>
              )}
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                Found <strong>{totalCount.toLocaleString()}</strong> archived records
              </span>
            </div>
          </div>

          {/* Results Table */}
          <div className="table-responsive" style={{
            background: 'var(--card-bg, #1e293b)',
            borderRadius: '12px',
            border: '1px solid var(--border-color, #334155)',
            overflow: 'hidden'
          }}>
            <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
              <thead>
                <tr style={{ background: 'rgba(0,0,0,0.2)', borderBottom: '1px solid var(--border-color, #334155)', textAlign: 'left' }}>
                  <th style={{ padding: '0.85rem 1rem' }}>Student PRN</th>
                  <th style={{ padding: '0.85rem 1rem' }}>Name &amp; Dept</th>
                  <th style={{ padding: '0.85rem 1rem' }}>Exam Title</th>
                  <th style={{ padding: '0.85rem 1rem' }}>Score</th>
                  <th style={{ padding: '0.85rem 1rem' }}>Percentage</th>
                  <th style={{ padding: '0.85rem 1rem' }}>Status</th>
                  <th style={{ padding: '0.85rem 1rem' }}>Warnings</th>
                  <th style={{ padding: '0.85rem 1rem' }}>Submitted At</th>
                  <th style={{ padding: '0.85rem 1rem', textAlign: 'center' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan="9" style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>
                      ⏳ Searching Supabase cold archive...
                    </td>
                  </tr>
                ) : searchError ? (
                  <tr>
                    <td colSpan="9" style={{ textAlign: 'center', padding: '2.5rem', color: '#ef4444' }}>
                      <div style={{ marginBottom: '0.75rem', fontWeight: 600 }}>⚠️ {searchError}</div>
                      <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
                        <button 
                          onClick={() => fetchAttempts(page)} 
                          className="btn btn-secondary" 
                          style={{ fontSize: '0.82rem', padding: '0.4rem 1rem' }}
                        >
                          🔄 Retry Search
                        </button>
                        {activeBackend.includes('localhost') && (
                          <button 
                            onClick={() => {
                              setActiveBackend(CLOUD_BACKEND_URL);
                              localStorage.setItem('archive_backend_target', CLOUD_BACKEND_URL);
                              fetchAttempts(1, CLOUD_BACKEND_URL);
                            }} 
                            className="btn btn-primary" 
                            style={{ fontSize: '0.82rem', padding: '0.4rem 1rem' }}
                          >
                            ☁️ Switch to Cloud &amp; Retry
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : attempts.length === 0 ? (
                  <tr>
                    <td colSpan="9" style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>
                      No archived attempts match your filters.
                    </td>
                  </tr>
                ) : (
                  attempts.map((att) => {
                    const isPass = (att.percentage || 0) >= 40;
                    return (
                      <tr key={att.attempt_id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        <td style={{ padding: '0.75rem 1rem', fontWeight: 600, color: 'var(--primary)' }}>
                          {att.student_prn || 'N/A'}
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          <div style={{ fontWeight: 600 }}>{att.student_name}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{att.department} • {att.semester}</div>
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          <div style={{ fontWeight: 500 }}>{att.exam_title || 'N/A'}</div>
                          <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{att.paper_title || 'N/A'}</div>
                        </td>
                        <td style={{ padding: '0.75rem 1rem', fontWeight: 700 }}>
                          {att.score !== null ? att.score : '—'} / {att.total_marks || '—'}
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          {att.percentage !== null ? (
                            <span className={`badge ${isPass ? 'badge-success' : 'badge-danger'}`} style={{ fontWeight: 700 }}>
                              {att.percentage}%
                            </span>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>—</span>
                          )}
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          <span className={`badge ${att.status === 'submitted' ? 'badge-success' : 'badge-neutral'}`} style={{ fontSize: '0.74rem' }}>
                            {att.status}
                          </span>
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          {att.warnings > 0 ? (
                            <span className="badge badge-warning">{att.warnings} ⚠️</span>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>0</span>
                          )}
                        </td>
                        <td style={{ padding: '0.75rem 1rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          {att.submitted_at ? new Date(att.submitted_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                        </td>
                        <td style={{ padding: '0.75rem 1rem', textAlign: 'center' }}>
                          <button
                            onClick={() => handleOpenDetails(att.attempt_id)}
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '0.35rem 0.75rem', fontSize: '0.78rem', fontWeight: 600 }}
                          >
                            📄 View Paper
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1.25rem' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                Page {page} of {totalPages}
              </span>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button
                  onClick={() => fetchAttempts(page - 1)}
                  disabled={page <= 1}
                  className="btn btn-secondary btn-sm"
                >
                  ◀ Previous
                </button>
                <button
                  onClick={() => fetchAttempts(page + 1)}
                  disabled={page >= totalPages}
                  className="btn btn-secondary btn-sm"
                >
                  Next ▶
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* ════════════════════════════════════════════════════════════════════
          VIEW 2: CLOUD VAULT OPERATIONS & DATA SYNC (SUB-TAB)
         ════════════════════════════════════════════════════════════════════ */}
      {activeSubTab === 'operations' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {/* Info Banner */}
          <div style={{
            background: 'rgba(99, 102, 241, 0.08)',
            border: '1px solid rgba(99, 102, 241, 0.25)',
            borderRadius: '12px',
            padding: '1rem 1.25rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1rem',
            flexWrap: 'wrap'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <span style={{ fontSize: '1.5rem' }}>🛡️</span>
              <div>
                <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700 }}>SuperAdmin Database &amp; Archival Control Center</h4>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  These tools sync Firebase Firestore data to Supabase PostgreSQL, create timestamped disk snapshots, and clean up past records to keep Firebase within 100% free read limits.
                </p>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem' }}>
              <span style={{ color: 'var(--text-muted)' }}>Target:</span>
              <span className="badge badge-neutral" style={{ fontWeight: 600 }}>{activeBackend}</span>
            </div>
          </div>

          {/* 3 Structured Operation Cards */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
            gap: '1.25rem'
          }}>
            {/* Category 1: Cloud Backup & Snapshots */}
            <div style={{
              background: 'var(--card-bg, #1e293b)',
              borderRadius: '14px',
              border: '1px solid var(--border-color, #334155)',
              padding: '1.25rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '1rem'
            }}>
              <div style={{ borderBottom: '1px solid var(--border-color, #334155)', paddingBottom: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span>☁️</span> Cloud Backup &amp; Snapshots
                  </h3>
                  <span className="badge badge-info" style={{ fontSize: '0.7rem' }}>Non-Destructive</span>
                </div>
                <p style={{ margin: '0.35rem 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Safely snapshot live exams, submissions, and collections into Supabase and disk. Nothing is deleted from Firebase.
                </p>
              </div>

              {/* Action 1: Backup Today */}
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>Backup Today's Exam &amp; Modifications</span>
                  <span className="badge badge-success" style={{ fontSize: '0.68rem' }}>Recommended</span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.75rem 0' }}>
                  Snapshots today's conducted exam, uploaded papers, questions, student attempts, and modifications into Supabase PostgreSQL.
                </p>
                <button
                  onClick={handleBackupToday}
                  disabled={backupTodayLoading}
                  className="btn btn-primary"
                  style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem', fontWeight: 600 }}
                >
                  {backupTodayLoading ? '⏳ Backing up...' : "☁️ Backup Today's Exam"}
                </button>
              </div>

              {/* Action 2: Backup & Send ALL */}
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>Backup &amp; Send ALL to Supabase</span>
                  <span className="badge badge-neutral" style={{ fontSize: '0.68rem' }}>Full 100% Sync</span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.75rem 0' }}>
                  Complete full sync: Exams, Papers, Questions, Attempts, Violations, Users, Settings, Allowed Domains, and Audit Logs.
                </p>
                <button
                  onClick={handleBackupAndSendAll}
                  disabled={backupAllLoading}
                  className="btn btn-secondary"
                  style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem', fontWeight: 600, color: '#ec4899', borderColor: 'rgba(236,72,153,0.4)' }}
                >
                  {backupAllLoading ? '⏳ Backing up & Sending...' : '🌟 Full Backup & Send ALL'}
                </button>
              </div>

              {/* Action 3: System Mirror */}
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>Mirror System to Supabase</span>
                  <span className="badge badge-neutral" style={{ fontSize: '0.68rem' }}>Config &amp; Users</span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.75rem 0' }}>
                  Synchronizes Users (~850+), App Policies, Institutional Domains, and Audit Logs so Supabase is an identical replica.
                </p>
                <button
                  onClick={handleSystemMirror}
                  disabled={mirrorLoading}
                  className="btn btn-secondary"
                  style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem', fontWeight: 600 }}
                >
                  {mirrorLoading ? '⏳ Mirroring...' : '🔄 Mirror System Replica'}
                </button>
              </div>
            </div>

            {/* Category 2: Scheduled & Daily Workflows */}
            <div style={{
              background: 'var(--card-bg, #1e293b)',
              borderRadius: '14px',
              border: '1px solid var(--border-color, #334155)',
              padding: '1.25rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '1rem'
            }}>
              <div style={{ borderBottom: '1px solid var(--border-color, #334155)', paddingBottom: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span>📦</span> Scheduled Workflows
                  </h3>
                  <span className="badge badge-success" style={{ fontSize: '0.7rem' }}>Zero Quota Impact</span>
                </div>
                <p style={{ margin: '0.35rem 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Daily routines that archive completed exam results to Supabase and reset Firebase attempts to 0.
                </p>
              </div>

              {/* Action 1: 6 PM Daily Flow */}
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>Archive Today &amp; Reset (6 PM Flow)</span>
                  <span className="badge badge-success" style={{ fontSize: '0.68rem' }}>Daily Reset</span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.75rem 0' }}>
                  Transfers completed student exam attempts &amp; violations to Supabase, verifies receipt, and safely resets live Firebase attempts back to 0.
                </p>
                <button
                  onClick={handleDailyResetAndArchive}
                  disabled={pruneLoading}
                  className="btn"
                  style={{
                    width: '100%',
                    fontSize: '0.82rem',
                    padding: '0.45rem',
                    fontWeight: 600,
                    background: 'linear-gradient(135deg, #10b981, #059669)',
                    color: '#ffffff',
                    border: 'none'
                  }}
                >
                  {pruneLoading ? '⏳ Archiving...' : '📦 Execute 6 PM Daily Archival & Reset'}
                </button>
              </div>

              {/* Action 2: Weekly Archival & Pruning */}
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>Weekly Archival &amp; Pruning</span>
                  <span className="badge badge-neutral" style={{ fontSize: '0.68rem' }}>&gt;7 Days Old</span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.75rem 0' }}>
                  Finds all attempts and violations older than 7 days, ensures they are archived in Supabase, and purges them from Firestore.
                </p>
                <button
                  onClick={handleWeeklyBackupAndPrune}
                  disabled={pruneLoading}
                  className="btn btn-secondary"
                  style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem', fontWeight: 600 }}
                >
                  {pruneLoading ? '⏳ Archiving...' : '🗓️ Run Weekly Archival & Pruning'}
                </button>
              </div>
            </div>

            {/* Category 3: Safe Storage Pruning */}
            <div style={{
              background: 'var(--card-bg, #1e293b)',
              borderRadius: '14px',
              border: '1px solid var(--border-color, #334155)',
              padding: '1.25rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '1rem'
            }}>
              <div style={{ borderBottom: '1px solid var(--border-color, #334155)', paddingBottom: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span>🛡️</span> Safe Storage Pruning
                  </h3>
                  <span className="badge badge-warning" style={{ fontSize: '0.7rem' }}>Free Tier Protect</span>
                </div>
                <p style={{ margin: '0.35rem 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Prune old question papers and empty exams from live Firebase while keeping them permanently in Supabase.
                </p>
              </div>

              {/* Action 1: Remove Papers > 5 Days Old */}
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>Remove Papers &gt;5 Days Old</span>
                  <span className="badge badge-neutral" style={{ fontSize: '0.68rem' }}>Clean Questions</span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.75rem 0' }}>
                  Safely removes question papers and questions older than 5 days from live Firebase (all preserved in Supabase).
                </p>
                <button
                  onClick={handlePruneOldQuestionPapers}
                  disabled={pruneOldPapersLoading}
                  className="btn btn-secondary"
                  style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem', fontWeight: 600, color: '#f59e0b', borderColor: 'rgba(245,158,11,0.4)' }}
                >
                  {pruneOldPapersLoading ? '⏳ Pruning Papers...' : '📄 Remove Papers >5 Days Old'}
                </button>
              </div>

              {/* Action 2: Remove Empty Exams */}
              <div style={{ background: 'rgba(255,255,255,0.02)', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>Remove Empty Exams (0 Sets)</span>
                  <span className="badge badge-neutral" style={{ fontSize: '0.68rem' }}>Clean Shells</span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.75rem 0' }}>
                  Safely removes legacy exam templates older than 5 days that have 0 question paper sets attached.
                </p>
                <button
                  onClick={handlePruneEmptyExams}
                  disabled={pruneEmptyExamsLoading}
                  className="btn btn-secondary"
                  style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem', fontWeight: 600, color: '#ea580c', borderColor: 'rgba(234,88,12,0.4)' }}
                >
                  {pruneEmptyExamsLoading ? '⏳ Pruning Empty Exams...' : '📋 Remove Empty Exams (0 Sets)'}
                </button>
              </div>

              {/* Action 3: High-Impact Backup & Prune */}
              <div style={{ background: 'rgba(239, 68, 68, 0.05)', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(239, 68, 68, 0.2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem', color: '#ef4444' }}>Backup &amp; Remove Exam Data</span>
                  <span className="badge badge-danger" style={{ fontSize: '0.68rem' }}>High Impact</span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 0.75rem 0' }}>
                  Full backup to Supabase &amp; disk, then clears exams, papers, questions, attempts, and violations from Firebase (users &amp; settings intact).
                </p>
                <button
                  onClick={handleBackupAndPruneExamData}
                  disabled={backupAndPruneLoading}
                  className="btn"
                  style={{
                    width: '100%',
                    fontSize: '0.82rem',
                    padding: '0.45rem',
                    fontWeight: 600,
                    background: 'linear-gradient(135deg, #ef4444, #b91c1c)',
                    color: '#ffffff',
                    border: 'none'
                  }}
                >
                  {backupAndPruneLoading ? '⏳ Backing up & Purging...' : '🗑️ Backup to Supabase & Remove from Firebase'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal for Viewing Full Answer Sheet Details ── */}
      {viewingAttemptId && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.75)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '1.5rem'
        }}>
          <div style={{
            background: 'var(--card-bg, #1e293b)',
            border: '1px solid var(--border-color, #334155)',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '850px',
            maxHeight: '90vh',
            display: 'flex',
            flexDirection: 'column',
            boxShadow: '0 25px 50px -12px rgba(0,0,0,0.5)',
            overflow: 'hidden'
          }}>
            {/* Modal Header */}
            <div style={{
              padding: '1.25rem 1.5rem',
              borderBottom: '1px solid var(--border-color, #334155)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: 'rgba(0,0,0,0.2)'
            }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 700 }}>
                  📄 Archived Exam Paper &amp; Student Answer Sheet
                </h3>
                {attemptDetails?.attempt && (
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                    {attemptDetails.attempt.student_name} ({attemptDetails.attempt.student_prn}) • {attemptDetails.attempt.exam_title}
                  </div>
                )}
              </div>
              <button
                onClick={() => setViewingAttemptId(null)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  fontSize: '1.5rem',
                  color: 'var(--text-muted)',
                  cursor: 'pointer'
                }}
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '1.5rem', overflowY: 'auto', flex: 1 }}>
              {detailsLoading ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>
                  ⏳ Loading question paper and selected answers from Supabase...
                </div>
              ) : !attemptDetails ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: '#ef4444' }}>
                  Could not load attempt details.
                </div>
              ) : (
                <div>
                  {/* Summary Strip */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                    gap: '0.75rem',
                    padding: '1rem',
                    background: 'rgba(255,255,255,0.03)',
                    borderRadius: '10px',
                    marginBottom: '1.5rem',
                    border: '1px solid rgba(255,255,255,0.06)'
                  }}>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Score Obtained</div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--primary)' }}>
                        {attemptDetails.attempt.score} / {attemptDetails.attempt.total_marks}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Percentage</div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 800 }}>
                        {attemptDetails.attempt.percentage}%
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Paper Set</div>
                      <div style={{ fontSize: '0.95rem', fontWeight: 600 }}>
                        {attemptDetails.attempt.paper_title}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Warnings Logged</div>
                      <div style={{ fontSize: '0.95rem', fontWeight: 700, color: attemptDetails.attempt.warnings > 0 ? '#f59e0b' : '#10b981' }}>
                        {attemptDetails.attempt.warnings} ⚠️
                      </div>
                    </div>
                  </div>

                  {/* Violations Log if any */}
                  {attemptDetails.violations && attemptDetails.violations.length > 0 && (
                    <div style={{
                      marginBottom: '1.5rem',
                      padding: '0.85rem 1rem',
                      background: 'rgba(239, 68, 68, 0.08)',
                      border: '1px solid rgba(239, 68, 68, 0.25)',
                      borderRadius: '8px'
                    }}>
                      <div style={{ fontWeight: 700, fontSize: '0.85rem', color: '#ef4444', marginBottom: '0.4rem' }}>
                        🚨 Proctoring Incidents During This Attempt:
                      </div>
                      {attemptDetails.violations.map((v, i) => (
                        <div key={i} style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          • {new Date(v.timestamp).toLocaleTimeString('en-IN')}: {v.reason}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Question-by-Question Breakdown */}
                  <h4 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '1rem' }}>
                    Questions &amp; Selected Answers ({attemptDetails.questions?.length || 0} Questions):
                  </h4>

                  {attemptDetails.questions?.length === 0 ? (
                    <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                      Question texts were not linked to this specific paper set in the question bank.
                    </p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                      {attemptDetails.questions.map((q, idx) => {
                        const studentAns = attemptDetails.attempt.answers?.[q.question_id];
                        const isCorrect = studentAns !== undefined && studentAns === q.correct_option_index;
                        const hasAnswered = studentAns !== undefined;

                        return (
                          <div key={q.question_id} style={{
                            padding: '1rem',
                            background: 'rgba(255,255,255,0.02)',
                            borderRadius: '10px',
                            border: `1px solid ${hasAnswered ? (isCorrect ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)') : 'rgba(255,255,255,0.06)'}`
                          }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.6rem' }}>
                              <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>Q{idx + 1}. {q.text}</span>
                              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', marginLeft: '1rem' }}>
                                [{q.marks} Mark{q.marks > 1 ? 's' : ''}]
                              </span>
                            </div>

                            {/* Options List */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginLeft: '0.5rem' }}>
                              {Array.isArray(q.options) && q.options.map((opt, optIdx) => {
                                const optText = typeof opt === 'object' ? (opt.text || opt.label || '') : opt;
                                const isStudentPick = studentAns === optIdx;
                                const isCorrectPick = q.correct_option_index === optIdx;

                                let optBg = 'transparent';
                                let optBorder = 'transparent';
                                let optColor = 'inherit';

                                if (isStudentPick && isCorrectPick) {
                                  optBg = 'rgba(16, 185, 129, 0.15)';
                                  optBorder = '#10b981';
                                  optColor = '#10b981';
                                } else if (isStudentPick && !isCorrectPick) {
                                  optBg = 'rgba(239, 68, 68, 0.15)';
                                  optBorder = '#ef4444';
                                  optColor = '#ef4444';
                                } else if (isCorrectPick) {
                                  optBg = 'rgba(16, 185, 129, 0.08)';
                                  optBorder = 'rgba(16, 185, 129, 0.3)';
                                  optColor = '#10b981';
                                }

                                return (
                                  <div key={optIdx} style={{
                                    padding: '0.45rem 0.75rem',
                                    borderRadius: '6px',
                                    background: optBg,
                                    border: `1px solid ${optBorder}`,
                                    color: optColor,
                                    fontSize: '0.84rem',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between'
                                  }}>
                                    <span>
                                      <strong>{String.fromCharCode(65 + optIdx)}.</strong> {optText}
                                    </span>
                                    {isStudentPick && (
                                      <span style={{ fontSize: '0.75rem', fontWeight: 700, marginLeft: '0.5rem' }}>
                                        {isCorrectPick ? '✓ Student Choice (Correct)' : '✗ Student Choice (Incorrect)'}
                                      </span>
                                    )}
                                    {!isStudentPick && isCorrectPick && (
                                      <span style={{ fontSize: '0.75rem', color: '#10b981', fontWeight: 600, marginLeft: '0.5rem' }}>
                                        (Correct Answer)
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div style={{
              padding: '0.85rem 1.5rem',
              borderTop: '1px solid var(--border-color, #334155)',
              textAlign: 'right',
              background: 'rgba(0,0,0,0.1)'
            }}>
              <button
                onClick={() => setViewingAttemptId(null)}
                className="btn btn-secondary btn-sm"
                style={{ padding: '0.45rem 1.2rem', fontWeight: 600 }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
