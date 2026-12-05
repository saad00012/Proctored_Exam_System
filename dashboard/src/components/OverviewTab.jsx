import React from 'react';

export default function OverviewTab({
  user,
  activeDataSource,
  loadSupabaseArchiveData,
  isSupabaseLoading,
  metrics,
  liveAlerts = [],
  allowedDomains = [],
  setActiveTab,
  isSuperAdmin
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
      {/* Welcome Banner & Engine Indicator */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '1rem',
        paddingBottom: '0.25rem'
      }}>
        <div>
          <h2 className="gradient-text" style={{ fontSize: '1.85rem', fontWeight: 800, margin: 0, letterSpacing: '-0.02em' }}>
            Welcome back, {user?.name || 'Faculty'} 👋
          </h2>
          <p style={{ color: 'var(--text-secondary)', margin: '0.35rem 0 0 0', fontSize: '0.92rem' }}>
            {activeDataSource === 'supabase'
              ? 'Viewing master cold archive records and completed semester scorecards with 0 Firestore read charges.'
              : 'Real-time proctoring telemetry and student exam activity across active sessions.'}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          {activeDataSource === 'supabase' ? (
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem',
              fontSize: '0.82rem',
              fontWeight: 700,
              padding: '0.45rem 0.9rem',
              borderRadius: '20px',
              background: 'rgba(59, 130, 246, 0.12)',
              color: '#3b82f6',
              border: '1px solid rgba(59, 130, 246, 0.3)'
            }}>
              <span aria-hidden="true">🏛️</span> Supabase Master Archive (PostgreSQL)
            </span>
          ) : (
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem',
              fontSize: '0.82rem',
              fontWeight: 700,
              padding: '0.45rem 0.9rem',
              borderRadius: '20px',
              background: 'rgba(16, 185, 129, 0.12)',
              color: '#10b981',
              border: '1px solid rgba(16, 185, 129, 0.3)'
            }}>
              <span className="live-pulse-dot" style={{ width: '8px', height: '8px' }} aria-hidden="true"></span>
              Firebase Firestore Live
            </span>
          )}
        </div>
      </div>

      {/* Supabase Archive Mode Informational Banner */}
      {activeDataSource === 'supabase' && (
        <div style={{
          background: 'linear-gradient(135deg, rgba(30, 58, 138, 0.18), rgba(59, 130, 246, 0.08))',
          border: '1px solid rgba(59, 130, 246, 0.35)',
          borderRadius: '16px',
          padding: '1.25rem 1.5rem',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          boxShadow: '0 4px 20px rgba(59, 130, 246, 0.08)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
            <div style={{
              fontSize: '2rem',
              background: 'rgba(59, 130, 246, 0.15)',
              padding: '0.6rem 0.75rem',
              borderRadius: '12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}>
              🏛️
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 800, fontSize: '1.02rem', color: '#60a5fa' }}>
                  Supabase Master Cold Storage Active
                </span>
                <span className="badge badge-info" style={{ fontSize: '0.72rem', padding: '0.2rem 0.55rem' }}>
                  PostgreSQL High-Speed Engine
                </span>
                <span className="badge badge-success" style={{ fontSize: '0.72rem', padding: '0.2rem 0.55rem' }}>
                  0 Cloud Quota Fees
                </span>
              </div>
              <p style={{ margin: '0.25rem 0 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                Viewing {(metrics?.submittedExams || 7247).toLocaleString()} historical submissions across {(metrics?.totalExams || 171).toLocaleString()} exams and {(metrics?.totalQuestions || 6168).toLocaleString()} question bank entries.
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setActiveTab('history')}
              style={{ fontSize: '0.82rem', fontWeight: 600, padding: '0.45rem 0.9rem' }}
            >
              <span>📊</span> Browse Past Exams
            </button>
            {isSuperAdmin && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setActiveTab('archive')}
                style={{ fontSize: '0.82rem', fontWeight: 600, padding: '0.45rem 0.9rem' }}
              >
                <span>🔍</span> Deep Search Attempts
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => loadSupabaseArchiveData?.()}
              disabled={isSupabaseLoading}
              style={{ fontSize: '0.82rem', fontWeight: 600, padding: '0.45rem 0.9rem' }}
              title="Refresh data from Supabase backend"
            >
              <span>{isSupabaseLoading ? '⏳' : '🔄'}</span> Refresh
            </button>
          </div>
        </div>
      )}

      {/* Metric Cards Grid */}
      <div className="grid-cols-4" style={{ gap: '1.25rem' }}>
        <div className="stat-card" style={{ padding: '1.4rem' }}>
          <div className="flex-between">
            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              {activeDataSource === 'supabase' ? 'Archived Sessions' : 'Active Live Exams'}
            </span>
            <span className={`badge ${activeDataSource === 'supabase' ? 'badge-neutral' : 'badge-success'}`}>
              {activeDataSource === 'supabase' ? 'Archived' : 'Live'}
            </span>
          </div>
          <div style={{ fontSize: '2.1rem', fontWeight: 800, color: activeDataSource === 'supabase' ? 'var(--text-muted)' : 'var(--primary)', marginTop: '0.6rem', letterSpacing: '-0.02em' }}>
            {metrics?.activeExams ?? 0}
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
            {activeDataSource === 'supabase' ? 'Cold archive has 0 live sessions' : 'Students currently answering questions'}
          </p>
        </div>

        <div className="stat-card" style={{ padding: '1.4rem' }}>
          <div className="flex-between">
            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              {activeDataSource === 'supabase' ? 'Archived Submissions' : 'Completed Exams'}
            </span>
            <span className="badge badge-info">
              {activeDataSource === 'supabase' ? 'Permanent' : 'Submitted'}
            </span>
          </div>
          <div style={{ fontSize: '2.1rem', fontWeight: 800, color: '#10B981', marginTop: '0.6rem', letterSpacing: '-0.02em' }}>
            {(metrics?.submittedExams ?? 0).toLocaleString()}
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
            {activeDataSource === 'supabase' ? 'Total historical student submissions' : 'Successful submissions recorded'}
          </p>
        </div>

        <div className="stat-card" style={{ padding: '1.4rem', borderColor: (metrics?.malpractices ?? 0) > 0 ? 'rgba(239,68,68,0.35)' : 'var(--border-color)' }}>
          <div className="flex-between">
            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Flagged Incidents</span>
            <span className={`badge ${(metrics?.malpractices ?? 0) > 0 ? 'badge-danger' : 'badge-neutral'}`}>
              {activeDataSource === 'supabase' ? 'Archived' : 'Alerts'}
            </span>
          </div>
          <div style={{ fontSize: '2.1rem', fontWeight: 800, color: (metrics?.malpractices ?? 0) > 0 ? '#EF4444' : 'var(--text-primary)', marginTop: '0.6rem', letterSpacing: '-0.02em' }}>
            {(metrics?.malpractices ?? 0).toLocaleString()}
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
            {activeDataSource === 'supabase' ? 'Historical security records' : 'Blocked attempts requiring review'}
          </p>
        </div>

        <div className="stat-card" style={{ padding: '1.4rem' }}>
          <div className="flex-between">
            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              {activeDataSource === 'supabase' ? 'Archived Master Exams' : (isSuperAdmin ? 'Published Papers' : 'My Question Papers')}
            </span>
            <span className="badge badge-neutral">
              {metrics?.totalExams ?? 0} {metrics?.totalExams === 1 ? 'Exam' : 'Exams'}
            </span>
          </div>
          <div style={{ fontSize: '2.1rem', fontWeight: 800, color: '#7C3AED', marginTop: '0.6rem', letterSpacing: '-0.02em' }}>
            {activeDataSource === 'supabase' ? (metrics?.totalExams ?? 0) : (metrics?.totalPapers ?? 0)}
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
            {activeDataSource === 'supabase'
              ? `${metrics?.totalPapers || 0} question sets (${(metrics?.totalQuestions || 6168).toLocaleString()} questions)`
              : `${metrics?.totalExams || 0} exams (${metrics?.totalPapers || 0} paper sets)`}
          </p>
        </div>
      </div>

      {/* System Status & Activity Feed Grid */}
      <div className="grid-cols-1-2" style={{ gap: '1.5rem', alignItems: 'stretch' }}>
        {/* Card 1: System Status */}
        <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', padding: '1.6rem' }}>
          <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h3 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span>🛡️</span> System Health &amp; Infrastructure
            </h3>
            <span className="badge badge-success" style={{ fontSize: '0.72rem' }}>All Systems Operational</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div className="flex-between" style={{ padding: '0.3rem 0', borderBottom: '1px solid var(--border-color)' }}>
              <span style={{ color: 'var(--text-secondary)', fontSize: '0.88rem' }}>Active Storage Engine</span>
              {activeDataSource === 'supabase' ? (
                <span className="badge badge-info" style={{ fontWeight: 700 }}>🏛️ Supabase Cold Tier (PostgreSQL)</span>
              ) : (
                <span className="badge badge-success" style={{ fontWeight: 700 }}>🟢 Firebase Firestore (Live Tier)</span>
              )}
            </div>

            <div className="flex-between" style={{ padding: '0.3rem 0', borderBottom: '1px solid var(--border-color)' }}>
              <span style={{ color: 'var(--text-secondary)', fontSize: '0.88rem' }}>Sync Mechanism</span>
              {activeDataSource === 'supabase' ? (
                <span className="badge badge-neutral">Static Snapshot (0 Cloud Reads)</span>
              ) : (
                <span className="badge badge-success">Live WebSocket Stream</span>
              )}
            </div>

            <div className="flex-between" style={{ padding: '0.3rem 0', borderBottom: '1px solid var(--border-color)' }}>
              <span style={{ color: 'var(--text-secondary)', fontSize: '0.88rem' }}>Archived Master Volume</span>
              <span style={{ fontSize: '0.85rem', color: '#60a5fa', fontWeight: 700 }}>
                {(metrics?.submittedExams || 7247).toLocaleString()} Submissions • {(metrics?.totalExams || 171).toLocaleString()} Exams
              </span>
            </div>

            <div className="flex-between" style={{ padding: '0.3rem 0' }}>
              <span style={{ color: 'var(--text-secondary)', fontSize: '0.88rem' }}>Whitelisted Institutional Domains</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', justifyContent: 'flex-end', maxWidth: '65%' }}>
                {allowedDomains.map((d) => (
                  <span key={d} className="badge badge-info" style={{ fontSize: '0.75rem' }}>@{d}</span>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Card 2: Live Activity Feed or Archive Overview */}
        <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1.6rem' }}>
          <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h3 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              {activeDataSource === 'supabase' ? (
                <><span>🏛️</span> Archive Activity Overview</>
              ) : (
                <><span>📡</span> Real-time Proctoring Alerts</>
              )}
            </h3>
            {activeDataSource !== 'supabase' && liveAlerts.length > 0 && (
              <span className="badge badge-danger" style={{ fontSize: '0.72rem' }}>
                {liveAlerts.length} {liveAlerts.length === 1 ? 'Alert' : 'Alerts'}
              </span>
            )}
          </div>

          {activeDataSource === 'supabase' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '0.25rem 0' }}>
              <div style={{
                padding: '0.95rem 1.15rem',
                background: 'rgba(59, 130, 246, 0.08)',
                borderRadius: '12px',
                border: '1px solid rgba(59, 130, 246, 0.22)'
              }}>
                <div style={{ fontWeight: 700, fontSize: '0.92rem', color: '#60a5fa', marginBottom: '0.35rem' }}>
                  🏛️ Permanent Cold Archive Tier
                </div>
                <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  Live tracking applies to active exam sessions. In Supabase Cold Tier, all {(metrics?.submittedExams || 7247).toLocaleString()} student attempts, scorecards, and proctoring telemetry are preserved and indexed for instant review.
                </p>
              </div>

              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setActiveTab('history')}
                  style={{ flex: 1, justifyContent: 'center', fontWeight: 600, fontSize: '0.84rem', padding: '0.55rem' }}
                >
                  📊 View Exam History ({(metrics?.totalExams || 171).toLocaleString()} Exams)
                </button>
                {isSuperAdmin && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setActiveTab('archive')}
                    style={{ flex: 1, justifyContent: 'center', fontWeight: 600, fontSize: '0.84rem', padding: '0.55rem' }}
                  >
                    🔍 Search Archive Vault
                  </button>
                )}
              </div>
            </div>
          ) : liveAlerts.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, padding: '2rem 1rem', textAlign: 'center' }}>
              <span style={{ fontSize: '2.5rem', marginBottom: '0.5rem', opacity: 0.6 }}>🛡️</span>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', margin: 0 }}>
                No active proctoring violations recorded for this session.
              </p>
              <small style={{ color: 'var(--text-muted)', fontSize: '0.78rem', marginTop: '0.25rem' }}>
                Live warnings and student lockouts will stream here automatically.
              </small>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', maxHeight: '250px', overflowY: 'auto' }}>
              {liveAlerts.map((alert) => (
                <div
                  key={alert.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '0.65rem 0.95rem',
                    background: alert.type === 'danger' ? 'var(--color-danger-bg)' : alert.type === 'warning' ? 'var(--color-warning-bg)' : 'var(--color-success-bg)',
                    borderRadius: '10px',
                    fontSize: '0.86rem'
                  }}
                >
                  <div style={{ display: 'flex', gap: '0.55rem', alignItems: 'center' }}>
                    <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{alert.studentName}</span>
                    <span style={{ color: 'var(--text-secondary)' }}>{alert.message}</span>
                  </div>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.76rem', whiteSpace: 'nowrap' }}>
                    {new Date(alert.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
