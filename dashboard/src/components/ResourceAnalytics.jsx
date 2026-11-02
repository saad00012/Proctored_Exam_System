import React, { useState, useEffect, useMemo } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { getLocalSessionMetrics, flushTelemetryToFirestore } from '../utils/telemetry';

export default function ResourceAnalytics() {
  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [telemetryData, setTelemetryData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [localSession, setLocalSession] = useState(getLocalSessionMetrics());
  const [isSyncing, setIsSyncing] = useState(false);

  // Search & Filter state for faculty table
  const [facultySearch, setFacultySearch] = useState('');
  const [selectedRoleFilter, setSelectedRoleFilter] = useState('All'); // 'All' | 'superadmin' | 'faculty'
  const [inspectFaculty, setInspectFaculty] = useState(null); // When clicking a faculty row to inspect breakdown

  // Automatically trigger an immediate flush when admin opens this tab so latest data displays
  useEffect(() => {
    flushTelemetryToFirestore().catch(() => {});
  }, []);

  const handleManualSync = async () => {
    setIsSyncing(true);
    await flushTelemetryToFirestore();
    setTimeout(() => {
      setLocalSession(getLocalSessionMetrics());
      setIsSyncing(false);
    }, 500);
  };

  // Listen to the selected day's telemetry doc
  useEffect(() => {
    if (!db) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const docRef = doc(db, 'usage_telemetry', selectedDate);
    const unsub = onSnapshot(docRef, (snap) => {
      if (snap.exists()) {
        setTelemetryData(snap.data());
      } else {
        setTelemetryData(null);
      }
      setLoading(false);
    }, (err) => {
      console.warn('Telemetry load notice:', err.message);
      setLoading(false);
    });

    return () => unsub();
  }, [selectedDate]);

  // Keep live local session counter fresh every 3s
  useEffect(() => {
    const timer = setInterval(() => {
      setLocalSession(getLocalSessionMetrics());
    }, 3000);
    return () => clearInterval(timer);
  }, []);

  // Format tab names nicely with emojis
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
      analytics: '📊 Resource Consumption'
    };
    return map[tabKey] || tabKey;
  };

  // Convert users map to sorted array
  const facultyList = useMemo(() => {
    if (!telemetryData || !telemetryData.users) return [];
    return Object.entries(telemetryData.users).map(([key, data]) => ({
      key,
      ...data
    })).sort((a, b) => (b.totalReads || 0) - (a.totalReads || 0));
  }, [telemetryData]);

  // Filtered faculty list
  const filteredFacultyList = useMemo(() => {
    return facultyList.filter((f) => {
      if (selectedRoleFilter !== 'All' && (f.role || 'faculty') !== selectedRoleFilter) {
        return false;
      }
      if (facultySearch.trim()) {
        const q = facultySearch.toLowerCase();
        const name = (f.name || '').toLowerCase();
        const email = (f.email || '').toLowerCase();
        if (!name.includes(q) && !email.includes(q)) return false;
      }
      return true;
    });
  }, [facultyList, facultySearch, selectedRoleFilter]);

  // Convert tab breakdown to sorted array
  const tabList = useMemo(() => {
    if (!telemetryData || !telemetryData.tabs) return [];
    return Object.entries(telemetryData.tabs).map(([tab, count]) => ({
      tab,
      count
    })).sort((a, b) => b.count - a.count);
  }, [telemetryData]);

  const totalSystemReads = telemetryData?.totalSystemReads || 0;

  // Firebase Spark Tier Free Daily Quota limit is 50,000 document reads/day
  const DAILY_FREE_QUOTA = 50000;
  const quotaUsedPercent = Math.min(Math.round((totalSystemReads / DAILY_FREE_QUOTA) * 100), 100);
  const remainingFreeReads = Math.max(DAILY_FREE_QUOTA - totalSystemReads, 0);

  // Estimated Cost calculation (Blaze Tier: $0.06 per 100,000 reads above 50,000)
  const billedReads = Math.max(totalSystemReads - DAILY_FREE_QUOTA, 0);
  const estimatedBillUsd = (billedReads / 100000) * 0.06;
  const estimatedBillInr = Math.round(estimatedBillUsd * 87 * 100) / 100;

  // Export CSV of telemetry
  const handleExportTelemetryCSV = () => {
    if (facultyList.length === 0) {
      alert('No telemetry data available for this date to export.');
      return;
    }

    const headers = ['Faculty Name', 'Email', 'Role', 'Total Reads', 'Highest Tab', 'Last Active Time', 'Last Active Tab'];
    const rows = facultyList.map(f => {
      const highestTabEntry = f.tabs ? Object.entries(f.tabs).sort((a, b) => b[1] - a[1])[0] : null;
      const highestTabLabel = highestTabEntry ? `${formatTabName(highestTabEntry[0])} (${highestTabEntry[1]})` : 'N/A';
      return [
        `"${(f.name || f.email || '').replace(/"/g, '""')}"`,
        `"${(f.email || '').replace(/"/g, '""')}"`,
        `"${f.role || 'faculty'}"`,
        f.totalReads || 0,
        `"${highestTabLabel.replace(/"/g, '""')}"`,
        `"${f.lastActive ? new Date(f.lastActive).toLocaleString('en-IN') : 'N/A'}"`,
        `"${formatTabName(f.lastTab || 'N/A')}"`
      ].join(',');
    });

    const csvContent = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `firebase_reads_attribution_${selectedDate}.csv`;
    link.click();
    URL.revokeObjectURL(link);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', textAlign: 'left' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 className="gradient-text" style={{ fontSize: '2rem', marginBottom: '0.35rem' }}>
            📊 Resource & Read Consumption
          </h2>
          <p style={{ color: 'var(--text-secondary)' }}>
            Real-time attribution showing exactly which faculty and which dashboard tabs are consuming Firestore document reads.
          </p>
        </div>

        {/* Date Selector & Action Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button
            onClick={handleManualSync}
            disabled={isSyncing}
            className="btn btn-secondary"
            style={{ fontSize: '0.8rem', padding: '0.45rem 0.85rem' }}
            title="Push latest in-memory session counter to database immediately"
          >
            {isSyncing ? '⏳ Syncing...' : '🔄 Sync Latest Reads'}
          </button>

          <button
            onClick={handleExportTelemetryCSV}
            className="btn btn-secondary"
            style={{ fontSize: '0.8rem', padding: '0.45rem 0.85rem' }}
            title="Export usage audit to CSV"
          >
            📥 Export CSV
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', background: 'var(--bg-secondary)', padding: '0.2rem 0.6rem', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
            <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Date:</label>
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

      {/* Top Quota Meter Banner */}
      <div className="glass-card" style={{
        borderLeft: quotaUsedPercent > 80 ? '4px solid #ef4444' : quotaUsedPercent > 50 ? '4px solid #f59e0b' : '4px solid #10b981',
        padding: '1.25rem'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
          <div>
            <span style={{ fontWeight: 700, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              🎯 Daily Firebase Free Quota Meter (Spark Plan)
              <span style={{
                fontSize: '0.75rem',
                padding: '0.15rem 0.55rem',
                borderRadius: '12px',
                background: quotaUsedPercent > 80 ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 185, 129, 0.2)',
                color: quotaUsedPercent > 80 ? '#ef4444' : '#10b981'
              }}>
                {quotaUsedPercent}% Used
              </span>
            </span>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
              Firebase provides <strong>50,000 free document reads/day</strong>. Remaining free reads today: <strong style={{ color: remainingFreeReads < 5000 ? '#ef4444' : '#10b981' }}>{remainingFreeReads.toLocaleString()}</strong>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Estimated Cost Beyond Quota:</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 800, color: billedReads > 0 ? '#ef4444' : '#10b981' }}>
              {billedReads > 0 ? `₹${estimatedBillInr} ($${estimatedBillUsd.toFixed(3)})` : '₹0.00 (100% Free)'}
            </div>
          </div>
        </div>

        {/* Progress Bar */}
        <div style={{ width: '100%', height: '10px', background: 'var(--bg-secondary)', borderRadius: '6px', overflow: 'hidden' }}>
          <div style={{
            width: `${quotaUsedPercent}%`,
            height: '100%',
            background: quotaUsedPercent > 80 ? 'linear-gradient(90deg, #f59e0b, #ef4444)' : 'linear-gradient(90deg, #6366f1, #10b981)',
            borderRadius: '6px',
            transition: 'width 0.5s ease'
          }} />
        </div>
      </div>

      {/* 4 Cards: Total Daily Reads, Active Faculty, Highest Tab, Current Live Session */}
      <div className="grid-cols-4" style={{ gap: '1.25rem' }}>
        <div className="glass-card" style={{ borderLeft: '4px solid #6366f1' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem', fontWeight: 600 }}>
            Total System Reads
          </div>
          <div style={{ fontSize: '2rem', fontWeight: 800, color: '#6366f1' }}>
            {totalSystemReads.toLocaleString()}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            {selectedDate}
          </div>
        </div>

        <div className="glass-card" style={{ borderLeft: '4px solid #10b981' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem', fontWeight: 600 }}>
            Active Faculty Members
          </div>
          <div style={{ fontSize: '2rem', fontWeight: 800, color: '#10b981' }}>
            {facultyList.length}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            Accounts triggering queries
          </div>
        </div>

        <div className="glass-card" style={{ borderLeft: '4px solid #ec4899' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem', fontWeight: 600 }}>
            Highest Consuming Tab
          </div>
          <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#ec4899', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {tabList[0] ? formatTabName(tabList[0].tab) : 'None'}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            {tabList[0] ? `${tabList[0].count.toLocaleString()} reads (${Math.round((tabList[0].count / (totalSystemReads || 1)) * 100)}%)` : '-'}
          </div>
        </div>

        <div className="glass-card" style={{ borderLeft: '4px solid #f59e0b' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '0.35rem', fontWeight: 600 }}>
            Your Live Session
          </div>
          <div style={{ fontSize: '2rem', fontWeight: 800, color: '#f59e0b' }}>
            {(localSession.totalReads || 0).toLocaleString()}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            Tab: <strong>{formatTabName(localSession.activeTab)}</strong>
          </div>
        </div>
      </div>

      {/* Main Grid: Reads by Tab & Reads by Faculty */}
      <div className="grid-cols-1-2" style={{ gap: '1.5rem', alignItems: 'flex-start' }}>
        
        {/* Breakdown by Dashboard Tab */}
        <div className="glass-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.05rem' }}>
              📑 Reads by Dashboard Tab
            </h3>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              {tabList.length} tabs monitored
            </span>
          </div>

          {loading ? (
            <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '1.5rem' }}>Loading tab usage...</p>
          ) : tabList.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
              <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>📭</div>
              <p>No read activity recorded for {selectedDate}.</p>
              <button onClick={handleManualSync} className="btn btn-secondary btn-sm" style={{ marginTop: '0.5rem' }}>
                Force Sync Current Session
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {tabList.map(({ tab, count }) => {
                const percent = totalSystemReads > 0 ? Math.round((count / totalSystemReads) * 100) : 0;
                return (
                  <div key={tab} style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                      <span style={{ fontWeight: 600 }}>{formatTabName(tab)}</span>
                      <span style={{ color: 'var(--text-secondary)' }}>
                        <strong>{count.toLocaleString()}</strong> ({percent}%)
                      </span>
                    </div>
                    <div style={{ width: '100%', height: '8px', background: 'var(--bg-secondary)', borderRadius: '4px', overflow: 'hidden' }}>
                      <div style={{
                        width: `${Math.min(percent, 100)}%`,
                        height: '100%',
                        background: tab === 'live' ? '#ef4444' : tab === 'history' ? '#f59e0b' : tab === 'users' ? '#8b5cf6' : 'var(--primary)',
                        borderRadius: '4px',
                        transition: 'width 0.3s'
                      }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Breakdown by Faculty Member */}
        <div className="glass-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.05rem' }}>
              👤 Reads by Faculty Member
            </h3>

            {/* Filter & Search Bar */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input
                type="text"
                placeholder="Search faculty..."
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
                <option value="faculty">Faculty Only</option>
                <option value="superadmin">Admins Only</option>
              </select>
            </div>
          </div>

          {loading ? (
            <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '1.5rem' }}>Loading faculty breakdown...</p>
          ) : filteredFacultyList.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
              <p>No faculty activity recorded matching current filter.</p>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="custom-table" style={{ width: '100%', fontSize: '0.85rem' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Faculty / User</th>
                    <th style={{ textAlign: 'left' }}>Role</th>
                    <th style={{ textAlign: 'right' }}>Total Reads</th>
                    <th style={{ textAlign: 'right' }}>Highest Tab</th>
                    <th style={{ textAlign: 'right' }}>Last Active</th>
                    <th style={{ textAlign: 'center' }}>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredFacultyList.map((f) => {
                    const highestTabEntry = f.tabs ? Object.entries(f.tabs).sort((a, b) => b[1] - a[1])[0] : null;
                    const highestTabLabel = highestTabEntry ? `${formatTabName(highestTabEntry[0])} (${highestTabEntry[1].toLocaleString()})` : '-';
                    const lastActiveTime = f.lastActive ? new Date(f.lastActive).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '-';

                    return (
                      <tr key={f.key} style={{ cursor: 'pointer' }} onClick={() => setInspectFaculty(f)}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{f.name || f.email}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{f.email}</div>
                          {f.lastTab && (
                            <div style={{ fontSize: '0.72rem', color: '#6366f1', marginTop: '0.15rem' }}>
                              Currently on: {formatTabName(f.lastTab)}
                            </div>
                          )}
                        </td>
                        <td>
                          <span style={{
                            padding: '0.2rem 0.5rem',
                            borderRadius: '6px',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            background: f.role === 'superadmin' ? 'rgba(79, 70, 229, 0.15)' : 'rgba(16, 185, 129, 0.15)',
                            color: f.role === 'superadmin' ? '#818cf8' : '#10b981'
                          }}>
                            {f.role || 'faculty'}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 700, color: f.totalReads > 2000 ? '#ef4444' : 'inherit' }}>
                          {f.totalReads?.toLocaleString() || 0}
                        </td>
                        <td style={{ textAlign: 'right', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                          {highestTabLabel}
                        </td>
                        <td style={{ textAlign: 'right', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          {lastActiveTime}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectFaculty(f);
                            }}
                          >
                            🔍 Breakdown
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

      </div>

      {/* Drill-down Faculty Modal */}
      {inspectFaculty && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '1rem'
        }}>
          <div style={{
            background: 'var(--bg-card, #1e293b)',
            borderRadius: '16px',
            border: '1px solid var(--border-color)',
            maxWidth: '520px',
            width: '100%',
            padding: '1.75rem',
            boxShadow: '0 20px 40px rgba(0,0,0,0.5)',
            textAlign: 'left'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.2rem' }}>👤 {inspectFaculty.name || inspectFaculty.email}</h3>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{inspectFaculty.email} • {inspectFaculty.role || 'faculty'}</div>
              </div>
              <button onClick={() => setInspectFaculty(null)} className="btn btn-secondary btn-sm" style={{ padding: '0.25rem 0.6rem' }}>
                ✕ Close
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', background: 'var(--bg-secondary)', padding: '0.75rem 1rem', borderRadius: '8px', marginBottom: '1.25rem' }}>
              <div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Total Reads Triggered:</div>
                <div style={{ fontSize: '1.4rem', fontWeight: 800, color: '#6366f1' }}>{inspectFaculty.totalReads?.toLocaleString() || 0}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Last Active Time:</div>
                <div style={{ fontSize: '0.9rem', fontWeight: 600, marginTop: '0.3rem' }}>
                  {inspectFaculty.lastActive ? new Date(inspectFaculty.lastActive).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'N/A'}
                </div>
              </div>
            </div>

            <h4 style={{ fontSize: '0.9rem', marginBottom: '0.75rem' }}>Tab-by-Tab Consumption Breakdown:</h4>
            {inspectFaculty.tabs && Object.keys(inspectFaculty.tabs).length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', maxHeight: '250px', overflowY: 'auto' }}>
                {Object.entries(inspectFaculty.tabs)
                  .sort((a, b) => b[1] - a[1])
                  .map(([tab, count]) => {
                    const facultyTotal = inspectFaculty.totalReads || 1;
                    const pct = Math.round((count / facultyTotal) * 100);
                    return (
                      <div key={tab} style={{ background: 'var(--bg-secondary)', padding: '0.6rem 0.85rem', borderRadius: '8px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', marginBottom: '0.3rem' }}>
                          <span style={{ fontWeight: 600 }}>{formatTabName(tab)}</span>
                          <span><strong>{count.toLocaleString()}</strong> ({pct}%)</span>
                        </div>
                        <div style={{ width: '100%', height: '6px', background: 'rgba(255,255,255,0.08)', borderRadius: '3px', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', background: 'var(--primary)', borderRadius: '3px' }} />
                        </div>
                      </div>
                    );
                  })}
              </div>
            ) : (
              <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>No individual tab data recorded for this user.</p>
            )}

            <div style={{ marginTop: '1.5rem', display: 'flex', justifyContent: 'flex-end' }}>
              <button onClick={() => setInspectFaculty(null)} className="btn btn-primary btn-sm">
                Done
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
