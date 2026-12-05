import React, { useState, useEffect, useMemo, useRef } from 'react';
import { getLocalSessionMetrics, flushTelemetryToFirestore } from '../utils/telemetry';
import { useApp } from '../context/AppContext';
import API_BASE_URL from '../config';

/**
 * ResourceAnalytics — Zero-Firebase-Read Telemetry Dashboard
 * ============================================================
 * All data is loaded from the backend API (Redis-backed).
 * Zero Firestore reads are consumed to view this dashboard.
 * 
 * Live updates via Server-Sent Events from /admin/telemetry/stream.
 */
export default function ResourceAnalytics() {
  const { getAuthToken } = useApp();

  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [telemetryData, setTelemetryData] = useState(null);
  const [availableDates, setAvailableDates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [localSession, setLocalSession] = useState(getLocalSessionMetrics());
  const [isSyncing, setIsSyncing] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [liveError, setLiveError] = useState(null);

  // Filter state
  const [facultySearch, setFacultySearch] = useState('');
  const [selectedRoleFilter, setSelectedRoleFilter] = useState('All');
  const [inspectActor, setInspectActor] = useState(null);

  const sseRef = useRef(null);
  const isToday = selectedDate === new Date().toISOString().split('T')[0];

  // ── Fetch telemetry for a specific date ──────────────────────────────────────
  const fetchBreakdown = async (date, token) => {
    try {
      setLoading(true);
      const res = await fetch(`${API_BASE_URL}/admin/telemetry/breakdown?date=${date}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setTelemetryData(data);
      } else {
        setTelemetryData(null);
      }
    } catch (err) {
      console.warn('Telemetry fetch error:', err.message);
      setTelemetryData(null);
    } finally {
      setLoading(false);
    }
  };

  // ── Fetch available dates ─────────────────────────────────────────────────────
  const fetchDates = async (token) => {
    try {
      const res = await fetch(`${API_BASE_URL}/admin/telemetry/dates`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setAvailableDates(data.dates || []);
      }
    } catch (_) {}
  };

  // ── Live SSE stream for today's data ─────────────────────────────────────────
  const connectSSE = async (token) => {
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }

    if (!isToday) return; // Only stream today's data

    // SSE with auth requires a token in the URL as EventSource can't set headers
    // We use a short-lived query param approach (token in query string is acceptable for SSE)
    const url = `${API_BASE_URL}/admin/telemetry/stream?token=${encodeURIComponent(token)}`;
    
    // Note: We use fetch-based SSE reading because EventSource doesn't support custom headers.
    // For simplicity, just poll every 10s for non-today dates, and poll every 10s for today too.
    // The backend SSE endpoint sends every 10s anyway.
    
    // Simple polling approach (works without exposing token in URL)
    const pollInterval = setInterval(async () => {
      try {
        const freshToken = await getAuthToken();
        const r = await fetch(`${API_BASE_URL}/admin/telemetry/breakdown?date=${selectedDate}`, {
          headers: { Authorization: `Bearer ${freshToken}` },
        });
        if (r.ok) {
          const data = await r.json();
          setTelemetryData(data);
          setIsLive(true);
          setLiveError(null);
        }
      } catch (err) {
        setLiveError('Live update paused. Reconnecting...');
        setIsLive(false);
      }
    }, 10000); // Every 10 seconds

    sseRef.current = { close: () => clearInterval(pollInterval) };
    setIsLive(true);
  };

  // ── Initial load ──────────────────────────────────────────────────────────────
  useEffect(() => {
    let mounted = true;
    (async () => {
      const token = await getAuthToken();
      if (!mounted) return;
      await Promise.all([fetchBreakdown(selectedDate, token), fetchDates(token)]);
      if (isToday) connectSSE(token);
      // Auto-flush any pending client telemetry
      flushTelemetryToFirestore().catch(() => {});
    })();
    return () => {
      mounted = false;
      if (sseRef.current) { sseRef.current.close(); sseRef.current = null; }
    };
  }, []);

  // ── Re-fetch when date changes ────────────────────────────────────────────────
  useEffect(() => {
    if (sseRef.current) { sseRef.current.close(); sseRef.current = null; }
    setIsLive(false);
    (async () => {
      const token = await getAuthToken();
      await fetchBreakdown(selectedDate, token);
      if (isToday) connectSSE(token);
    })();
  }, [selectedDate]);

  // ── Keep local session badge fresh ───────────────────────────────────────────
  useEffect(() => {
    const timer = setInterval(() => setLocalSession(getLocalSessionMetrics()), 3000);
    return () => clearInterval(timer);
  }, []);

  // ── Manual sync ───────────────────────────────────────────────────────────────
  const handleManualSync = async () => {
    setIsSyncing(true);
    await flushTelemetryToFirestore();
    setTimeout(async () => {
      setLocalSession(getLocalSessionMetrics());
      const token = await getAuthToken();
      await fetchBreakdown(selectedDate, token);
      setIsSyncing(false);
    }, 800);
  };

  // ── Tab name formatter ────────────────────────────────────────────────────────
  const formatTabName = (tabKey) => {
    const map = {
      live: '📡 Live Monitor',
      history: '📚 Exam History',
      overview: '📊 Overview',
      papers: '📝 Question Papers',
      students: '👥 Students Directory',
      users: '🔐 User Management',
      questionbank: '📖 Question Bank',
      settings: '⚙️ Faculty Settings',
      maintenance: '🗄️ Database & Policies',
      archive: '🏛️ Archive Vault',
      auditlog: '📋 Audit Log',
      broadcast: '📢 Broadcast Notice',
      download: '📲 Download App',
      help: '❓ Help & Support',
      analytics: '📊 Resource Consumption',
      dashboard: '🖥️ Dashboard (General)',
    };
    return map[tabKey] || tabKey;
  };

  // ── Derived values ────────────────────────────────────────────────────────────
  const actorList = useMemo(() => {
    if (!telemetryData?.actors) return [];
    return telemetryData.actors;
  }, [telemetryData]);

  const filteredActors = useMemo(() => {
    return actorList.filter((a) => {
      if (selectedRoleFilter !== 'All' && (a.role || 'faculty') !== selectedRoleFilter) return false;
      if (facultySearch.trim()) {
        const q = facultySearch.toLowerCase();
        const name = (a.name || '').toLowerCase();
        const email = (a.email || '').toLowerCase();
        if (!name.includes(q) && !email.includes(q)) return false;
      }
      return true;
    });
  }, [actorList, facultySearch, selectedRoleFilter]);

  const tabList = useMemo(() => {
    if (!telemetryData?.tabs) return [];
    return telemetryData.tabs;
  }, [telemetryData]);

  const colList = useMemo(() => {
    if (!telemetryData?.collections) return [];
    return telemetryData.collections;
  }, [telemetryData]);

  const totalReads = telemetryData?.totalReads || 0;
  const totalWrites = telemetryData?.totalWrites || 0;
  const totalDeletes = telemetryData?.totalDeletes || 0;
  const totalOps = telemetryData?.totalOps || 0;

  const DAILY_FREE_QUOTA = 50000;
  const quotaUsedPercent = Math.min(Math.round((totalReads / DAILY_FREE_QUOTA) * 100), 100);
  const remainingFreeReads = Math.max(DAILY_FREE_QUOTA - totalReads, 0);
  const billedReads = Math.max(totalReads - DAILY_FREE_QUOTA, 0);
  const estimatedBillUsd = (billedReads / 100000) * 0.06;
  const estimatedBillInr = Math.round(estimatedBillUsd * 87 * 100) / 100;

  // ── CSV Export ───────────────────────────────────────────────────────────────
  const handleExportCSV = () => {
    if (actorList.length === 0) {
      alert('No telemetry data available for this date.');
      return;
    }
    const headers = ['Actor / User', 'Email', 'Role', 'Source', 'Reads', 'Writes', 'Deletes', 'Total Ops'];
    const rows = actorList.map(a => [
      `"${(a.name || a.email || '').replace(/"/g, '""')}"`,
      `"${(a.email || '').replace(/"/g, '""')}"`,
      `"${a.role || 'unknown'}"`,
      `"${a.source || 'unknown'}"`,
      a.reads || 0,
      a.writes || 0,
      a.deletes || 0,
      a.total || 0,
    ].join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `firebase_telemetry_${selectedDate}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', textAlign: 'left' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 className="gradient-text" style={{ fontSize: '2rem', marginBottom: '0.35rem' }}>
            📊 Resource & Read Consumption
          </h2>
          <p style={{ color: 'var(--text-secondary)' }}>
            Zero-Firebase-read attribution — data stored in Redis, not Firestore.
            {isLive && isToday && <span style={{ color: '#10b981', fontWeight: 600, marginLeft: '0.5rem' }}>🟢 Live</span>}
            {liveError && <span style={{ color: '#f59e0b', fontWeight: 600, marginLeft: '0.5rem' }}>⚠️ {liveError}</span>}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button
            onClick={handleManualSync}
            disabled={isSyncing}
            className="btn btn-secondary"
            style={{ fontSize: '0.8rem', padding: '0.45rem 0.85rem' }}
            title="Push latest in-memory session reads to backend immediately"
          >
            {isSyncing ? '⏳ Syncing...' : '🔄 Sync Latest'}
          </button>

          <button
            onClick={handleExportCSV}
            className="btn btn-secondary"
            style={{ fontSize: '0.8rem', padding: '0.45rem 0.85rem' }}
            title="Export telemetry to CSV"
          >
            📥 Export CSV
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', background: 'var(--bg-secondary)', padding: '0.2rem 0.6rem', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
            <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Date:</label>
            <select
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="input-field"
              style={{ padding: '0.35rem 0.6rem', border: 'none', background: 'transparent', width: 'auto' }}
            >
              {/* Always include today + available dates */}
              {[...new Set([new Date().toISOString().split('T')[0], ...availableDates])].map(d => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="input-field"
              style={{ padding: '0.35rem 0.6rem', border: 'none', background: 'transparent', width: 'auto' }}
            />
          </div>
        </div>
      </div>

      {/* Quota Meter Banner */}
      <div className="glass-card" style={{
        borderLeft: quotaUsedPercent > 80 ? '4px solid #ef4444' : quotaUsedPercent > 50 ? '4px solid #f59e0b' : '4px solid #10b981',
        padding: '1.25rem'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
          <div>
            <span style={{ fontWeight: 700, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              🎯 Daily Firebase Free Quota Meter (Spark Plan)
              <span style={{
                fontSize: '0.75rem', padding: '0.15rem 0.55rem', borderRadius: '12px',
                background: quotaUsedPercent > 80 ? 'rgba(239,68,68,0.2)' : 'rgba(16,185,129,0.2)',
                color: quotaUsedPercent > 80 ? '#ef4444' : '#10b981'
              }}>
                {quotaUsedPercent}% Used
              </span>
            </span>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
              Firebase provides <strong>50,000 free reads/day</strong>. Remaining: <strong style={{ color: remainingFreeReads < 5000 ? '#ef4444' : '#10b981' }}>{remainingFreeReads.toLocaleString()}</strong>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Estimated Cost Beyond Quota:</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 800, color: billedReads > 0 ? '#ef4444' : '#10b981' }}>
              {billedReads > 0 ? `₹${estimatedBillInr} ($${estimatedBillUsd.toFixed(3)})` : '₹0.00 (100% Free)'}
            </div>
          </div>
        </div>
        <div style={{ width: '100%', height: '10px', background: 'var(--bg-secondary)', borderRadius: '6px', overflow: 'hidden' }}>
          <div style={{
            width: `${quotaUsedPercent}%`, height: '100%',
            background: quotaUsedPercent > 80 ? 'linear-gradient(90deg,#f59e0b,#ef4444)' : 'linear-gradient(90deg,#6366f1,#10b981)',
            borderRadius: '6px', transition: 'width 0.5s ease'
          }} />
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid-cols-4" style={{ gap: '1.25rem' }}>
        <div className="glass-card" style={{ borderLeft: '4px solid #6366f1' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem', fontWeight: 600 }}>Firestore Reads</div>
          <div style={{ fontSize: '2rem', fontWeight: 800, color: '#6366f1' }}>{totalReads.toLocaleString()}</div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>{selectedDate}</div>
        </div>

        <div className="glass-card" style={{ borderLeft: '4px solid #f59e0b' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem', fontWeight: 600 }}>Firestore Writes</div>
          <div style={{ fontSize: '2rem', fontWeight: 800, color: '#f59e0b' }}>{totalWrites.toLocaleString()}</div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>Writes + Updates</div>
        </div>

        <div className="glass-card" style={{ borderLeft: '4px solid #10b981' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem', fontWeight: 600 }}>Active Actors</div>
          <div style={{ fontSize: '2rem', fontWeight: 800, color: '#10b981' }}>{actorList.length}</div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>Faculty + Students</div>
        </div>

        <div className="glass-card" style={{ borderLeft: '4px solid #ec4899' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem', fontWeight: 600 }}>Your Live Session</div>
          <div style={{ fontSize: '2rem', fontWeight: 800, color: '#ec4899' }}>{(localSession.totalReads || 0).toLocaleString()}</div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>Tab: <strong>{formatTabName(localSession.activeTab)}</strong></div>
        </div>
      </div>

      {/* Main Grid */}
      <div className="grid-cols-1-2" style={{ gap: '1.5rem', alignItems: 'flex-start' }}>

        {/* Left column: Tab breakdown + Collection breakdown */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>

          {/* Reads by Dashboard Tab */}
          <div className="glass-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>📑 Reads by Dashboard Tab</h3>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{tabList.length} tabs</span>
            </div>
            {loading ? (
              <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '1.5rem' }}>Loading...</p>
            ) : tabList.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
                <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>📭</div>
                <p>No tab activity recorded for {selectedDate}.</p>
                <button onClick={handleManualSync} className="btn btn-secondary btn-sm" style={{ marginTop: '0.5rem' }}>Sync Now</button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {tabList.map(({ tab, reads, total }) => {
                  const percent = totalReads > 0 ? Math.round((reads / totalReads) * 100) : 0;
                  return (
                    <div key={tab} style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                        <span style={{ fontWeight: 600 }}>{formatTabName(tab)}</span>
                        <span style={{ color: 'var(--text-secondary)' }}><strong>{reads.toLocaleString()}</strong> reads ({percent}%)</span>
                      </div>
                      <div style={{ width: '100%', height: '8px', background: 'var(--bg-secondary)', borderRadius: '4px', overflow: 'hidden' }}>
                        <div style={{
                          width: `${Math.min(percent, 100)}%`, height: '100%',
                          background: tab === 'live' ? '#ef4444' : tab === 'history' ? '#f59e0b' : tab === 'users' ? '#8b5cf6' : 'var(--primary)',
                          borderRadius: '4px', transition: 'width 0.3s'
                        }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Reads by Firestore Collection (backend operations) */}
          {colList.length > 0 && (
            <div className="glass-card">
              <div style={{ marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
                <h3 style={{ margin: 0, fontSize: '1.05rem' }}>🗄️ Backend Reads by Collection</h3>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.3rem' }}>Server-side Firestore operations attributed per collection</div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {colList.map(({ collection, reads, writes, deletes }) => (
                  <div key={collection} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.85rem', padding: '0.4rem 0' }}>
                    <span style={{ fontWeight: 600, fontFamily: 'monospace', color: '#6366f1' }}>{collection}</span>
                    <div style={{ display: 'flex', gap: '0.75rem', fontSize: '0.78rem' }}>
                      <span style={{ color: '#6366f1' }}>📖 {reads || 0}</span>
                      <span style={{ color: '#f59e0b' }}>✏️ {writes || 0}</span>
                      <span style={{ color: '#ef4444' }}>🗑️ {deletes || 0}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right column: Actors breakdown table */}
        <div className="glass-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>👤 Reads by Actor</h3>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>Faculty, admins & server-side student ops</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input
                type="text"
                placeholder="Search..."
                value={facultySearch}
                onChange={(e) => setFacultySearch(e.target.value)}
                className="input-field"
                style={{ padding: '0.3rem 0.6rem', fontSize: '0.78rem', width: '130px' }}
              />
              <select
                value={selectedRoleFilter}
                onChange={(e) => setSelectedRoleFilter(e.target.value)}
                className="input-field"
                style={{ padding: '0.3rem 0.6rem', fontSize: '0.78rem', width: 'auto' }}
              >
                <option value="All">All Roles</option>
                <option value="faculty">Faculty</option>
                <option value="teacher">Teachers</option>
                <option value="superadmin">Admins</option>
                <option value="student">Students</option>
                <option value="system">System / Background</option>
                <option value="guest">Guests / Unregistered</option>
              </select>
            </div>
          </div>

          {loading ? (
            <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '1.5rem' }}>Loading actor breakdown...</p>
          ) : filteredActors.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
              <p>No actor activity matching current filter.</p>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="custom-table" style={{ width: '100%', fontSize: '0.85rem' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Actor</th>
                    <th style={{ textAlign: 'left' }}>Role</th>
                    <th style={{ textAlign: 'center' }}>Source</th>
                    <th style={{ textAlign: 'right' }}>Reads</th>
                    <th style={{ textAlign: 'right' }}>Writes</th>
                    <th style={{ textAlign: 'center' }}>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredActors.map((a) => (
                    <tr key={a.actorId} style={{ cursor: 'pointer' }} onClick={() => setInspectActor(a)}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{a.name || a.email}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{a.email}</div>
                      </td>
                      <td>
                        <span style={{
                          padding: '0.2rem 0.5rem', borderRadius: '6px', fontSize: '0.72rem', fontWeight: 700,
                          background: a.role === 'superadmin' || a.role === 'admin' 
                            ? 'rgba(79,70,229,0.15)' 
                            : a.role === 'system' 
                            ? 'rgba(245,158,11,0.15)' 
                            : a.role === 'guest'
                            ? 'rgba(156,163,175,0.15)'
                            : a.role === 'student' 
                            ? 'rgba(239,68,68,0.12)' 
                            : 'rgba(16,185,129,0.15)',
                          color: a.role === 'superadmin' || a.role === 'admin' 
                            ? '#818cf8' 
                            : a.role === 'system' 
                            ? '#f59e0b' 
                            : a.role === 'guest'
                            ? '#9ca3af'
                            : a.role === 'student' 
                            ? '#f87171' 
                            : '#10b981'
                        }}>
                          {a.role || 'unknown'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span style={{
                          padding: '0.2rem 0.5rem', borderRadius: '6px', fontSize: '0.7rem', fontWeight: 600,
                          background: a.source === 'worker'
                            ? 'rgba(245,158,11,0.12)'
                            : a.source === 'backend' 
                            ? 'rgba(99,102,241,0.12)' 
                            : 'rgba(16,185,129,0.12)',
                          color: a.source === 'worker'
                            ? '#f59e0b'
                            : a.source === 'backend' 
                            ? '#6366f1' 
                            : '#10b981'
                        }}>
                          {a.source === 'worker' ? '🤖 worker' : a.source === 'backend' ? '⚙️ server' : '🖥️ dashboard'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 700, color: (a.reads || 0) > 2000 ? '#ef4444' : 'inherit' }}>
                        {(a.reads || 0).toLocaleString()}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 600, color: '#f59e0b' }}>
                        {(a.writes || 0).toLocaleString()}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <button
                          className="btn btn-secondary btn-sm"
                          style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem' }}
                          onClick={(e) => { e.stopPropagation(); setInspectActor(a); }}
                        >
                          🔍 Details
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Actor Drill-down Modal */}
      {inspectActor && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center',
          justifyContent: 'center', zIndex: 1000, padding: '1rem'
        }}>
          <div style={{
            background: 'var(--bg-card, #1e293b)', borderRadius: '16px',
            border: '1px solid var(--border-color)', maxWidth: '480px',
            width: '100%', padding: '1.75rem', boxShadow: '0 20px 40px rgba(0,0,0,0.5)'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.2rem' }}>👤 {inspectActor.name || inspectActor.email}</h3>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  {inspectActor.email} • {inspectActor.role || 'unknown'} • {inspectActor.source === 'worker' ? '🤖 Background Worker' : inspectActor.source === 'backend' ? '⚙️ Server-side' : '🖥️ Dashboard'}
                </div>
              </div>
              <button onClick={() => setInspectActor(null)} className="btn btn-secondary btn-sm" style={{ padding: '0.25rem 0.6rem' }}>✕</button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '0.75rem', marginBottom: '1.25rem' }}>
              {[
                { label: 'Reads', value: inspectActor.reads || 0, color: '#6366f1', icon: '📖' },
                { label: 'Writes', value: inspectActor.writes || 0, color: '#f59e0b', icon: '✏️' },
                { label: 'Deletes', value: inspectActor.deletes || 0, color: '#ef4444', icon: '🗑️' },
              ].map(({ label, value, color, icon }) => (
                <div key={label} style={{ background: 'var(--bg-secondary)', padding: '0.75rem', borderRadius: '8px', textAlign: 'center' }}>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{icon} {label}</div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 800, color }}>{value.toLocaleString()}</div>
                </div>
              ))}
            </div>

            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', background: 'var(--bg-secondary)', padding: '0.75rem 1rem', borderRadius: '8px' }}>
              <strong>Total Operations:</strong> {(inspectActor.total || 0).toLocaleString()}
            </div>

            <div style={{ marginTop: '1.5rem', display: 'flex', justifyContent: 'flex-end' }}>
              <button onClick={() => setInspectActor(null)} className="btn btn-primary btn-sm">Done</button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
