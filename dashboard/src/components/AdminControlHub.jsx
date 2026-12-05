import React, { useState } from 'react';
import DepartmentManagement from './DepartmentManagement';
import BroadcastNotice from './BroadcastNotice';
import AuditLog from './AuditLog';
import ResourceAnalytics from './ResourceAnalytics';

export default function AdminControlHub({
  initialSubTab = 'policies',
  // Global policies props
  defaultDuration,
  setDefaultDuration,
  warningThreshold,
  setWarningThreshold,
  handleSavePolicies,
  policyLoading,
  // Maintenance props
  maintForm,
  setMaintForm,
  maintLoading,
  handleSaveMaintenanceSettings,
  // App updates props
  appVersionConfig,
  setAppVersionConfig,
  appVersionLoading,
  handleSaveAppVersion,
  // Danger zone props
  dbActionLoading,
  handleClearAllViolations,
  handleClearAllAttempts,
  handleClearAllPapers
}) {
  const [activeSubTab, setActiveSubTab] = useState(initialSubTab);

  // Danger zone confirmation modal state
  const [confirmModalAction, setConfirmModalAction] = useState(null); // 'violations' | 'attempts' | 'papers'
  const [confirmInputText, setConfirmInputText] = useState('');

  const SUB_TABS = [
    { id: 'policies', label: 'Departments & Policies', icon: '🏛️' },
    { id: 'maintenance', label: 'Maintenance Mode', icon: '🛠️', badge: maintForm?.enabled ? 'Active' : null },
    { id: 'broadcast', label: 'Broadcast Notices', icon: '📢' },
    { id: 'app_updates', label: 'APK & App Updates', icon: '📱' },
    { id: 'auditlog', label: 'Audit Trail', icon: '📋' },
    { id: 'analytics', label: 'Resource Analytics', icon: '📊' },
    { id: 'danger_zone', label: 'Danger Zone', icon: '⚠️', isDanger: true }
  ];

  const handleExecuteDangerAction = async () => {
    if (confirmInputText.trim().toUpperCase() !== 'CONFIRM') {
      alert('Please type "CONFIRM" exactly to execute this destructive operation.');
      return;
    }
    const action = confirmModalAction;
    setConfirmModalAction(null);
    setConfirmInputText('');

    if (action === 'violations') {
      await handleClearAllViolations();
    } else if (action === 'attempts') {
      await handleClearAllAttempts();
    } else if (action === 'papers') {
      await handleClearAllPapers();
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem', textAlign: 'left' }}>
      {/* Header & Sub-tab Pill Navigation */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 className="gradient-text" style={{ fontSize: '1.85rem', fontWeight: 800, margin: '0 0 0.35rem 0', letterSpacing: '-0.02em' }}>
            ⚙️ Admin Control Hub
          </h2>
          <p style={{ color: 'var(--text-secondary)', margin: 0, fontSize: '0.92rem' }}>
            Central administrative suite for policies, live proctoring maintenance, app version gating, and security telemetry.
          </p>
        </div>

        {/* Sub-tab Pill Switcher */}
        <div style={{
          display: 'inline-flex',
          background: 'rgba(255, 255, 255, 0.65)',
          backdropFilter: 'blur(12px)',
          borderRadius: '24px',
          padding: '0.25rem',
          border: '1px solid var(--border-color)',
          flexWrap: 'wrap',
          gap: '0.25rem',
          boxShadow: 'var(--shadow-xs)'
        }}>
          {SUB_TABS.map((tab) => {
            const isActive = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSubTab(tab.id)}
                style={{
                  background: isActive
                    ? (tab.isDanger ? '#dc2626' : (tab.id === 'maintenance' && maintForm?.enabled ? '#f59e0b' : 'var(--primary)'))
                    : 'transparent',
                  color: isActive ? '#ffffff' : (tab.isDanger ? '#dc2626' : 'var(--text-secondary)'),
                  border: 'none',
                  borderRadius: '20px',
                  padding: '0.45rem 0.95rem',
                  fontSize: '0.82rem',
                  fontWeight: isActive ? 700 : 600,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  boxShadow: isActive ? '0 2px 8px rgba(0,0,0,0.15)' : 'none'
                }}
              >
                <span aria-hidden="true">{tab.icon}</span>
                {tab.label}
                {tab.badge && (
                  <span style={{
                    fontSize: '0.65rem',
                    background: '#ef4444',
                    color: '#fff',
                    padding: '0.1rem 0.4rem',
                    borderRadius: '10px',
                    fontWeight: 800
                  }}>
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Sub-Tab 1: Departments & Policies ── */}
      {activeSubTab === 'policies' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
          <DepartmentManagement />

          <div className="glass-card" style={{ padding: '1.75rem' }}>
            <h3 style={{ margin: '0 0 0.5rem 0', display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.2rem', fontWeight: 700 }}>
              ⚙️ Global Examination Policies
            </h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', marginBottom: '1.25rem' }}>
              Standard system-wide defaults applied automatically when faculty schedule new exams across all branches.
            </p>
            <form onSubmit={handleSavePolicies} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1.25rem', alignItems: 'end' }}>
              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Default Exam Duration (Minutes)
                </label>
                <input
                  type="number"
                  className="input-field"
                  value={defaultDuration}
                  onChange={(e) => setDefaultDuration(e.target.value)}
                  min="5"
                  max="180"
                  required
                />
              </div>
              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Violation Warning Threshold (Lockout Limit)
                </label>
                <input
                  type="number"
                  className="input-field"
                  value={warningThreshold}
                  onChange={(e) => setWarningThreshold(e.target.value)}
                  min="1"
                  max="10"
                  required
                />
              </div>
              <div>
                <button type="submit" className="btn btn-primary" style={{ padding: '0.65rem 1.35rem', fontWeight: 700 }} disabled={policyLoading}>
                  {policyLoading ? 'Saving...' : '💾 Save Global Policies'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Sub-Tab 2: System Maintenance Mode ── */}
      {activeSubTab === 'maintenance' && (
        <div className="glass-card" style={{
          borderLeft: maintForm?.enabled ? '4px solid #f59e0b' : '4px solid #10b981',
          background: maintForm?.enabled ? 'rgba(245, 158, 11, 0.05)' : 'var(--glass-bg)',
          padding: '1.75rem'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.85rem', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.2rem', fontWeight: 700 }}>
                🛠️ System Maintenance Mode
                <span style={{
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  padding: '0.2rem 0.65rem',
                  borderRadius: '12px',
                  background: maintForm?.enabled ? 'rgba(239, 68, 68, 0.15)' : 'rgba(16, 185, 129, 0.15)',
                  color: maintForm?.enabled ? '#ef4444' : '#10b981',
                  border: maintForm?.enabled ? '1px solid rgba(239, 68, 68, 0.3)' : '1px solid rgba(16, 185, 129, 0.3)'
                }}>
                  {maintForm?.enabled ? '● MAINTENANCE ACTIVE (STUDENT & FACULTY LOCKED)' : '● NORMAL OPERATIONAL'}
                </span>
              </h3>
              <p style={{ margin: '0.35rem 0 0 0', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                When active, the exam system returns HTTP 503 to students and faculty. <strong>Administrators have uninterrupted full access.</strong>
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveMaintenanceSettings} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.75rem',
              padding: '0.95rem 1.15rem',
              borderRadius: '10px',
              background: maintForm?.enabled ? 'rgba(239, 68, 68, 0.08)' : 'var(--bg-secondary)',
              border: '1px solid var(--border-color)'
            }}>
              <input
                type="checkbox"
                id="maintToggle"
                style={{ width: '1.25rem', height: '1.25rem', cursor: 'pointer', accentColor: '#f59e0b' }}
                checked={maintForm?.enabled || false}
                onChange={(e) => setMaintForm(prev => ({ ...prev, enabled: e.target.checked }))}
              />
              <label htmlFor="maintToggle" style={{ cursor: 'pointer', fontWeight: 700, fontSize: '0.95rem' }}>
                {maintForm?.enabled ? 'Disable Normal Access for Faculty & Students' : 'Enable System Maintenance Mode'}
              </label>
            </div>

            <div className="grid-cols-2" style={{ gap: '1.25rem' }}>
              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Maintenance Notice to Faculty &amp; Students
                </label>
                <textarea
                  className="input-field"
                  rows="3"
                  value={maintForm?.message || ''}
                  onChange={(e) => setMaintForm(prev => ({ ...prev, message: e.target.value }))}
                  placeholder="e.g. System upgrade in progress. Regular services will resume shortly."
                  required
                />
              </div>
              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Estimated Completion Time / Message
                </label>
                <input
                  type="text"
                  className="input-field"
                  value={maintForm?.estimatedEndTime || ''}
                  onChange={(e) => setMaintForm(prev => ({ ...prev, estimatedEndTime: e.target.value }))}
                  placeholder="e.g. Today at 2:00 PM IST or in 45 minutes"
                />
                <small style={{ color: 'var(--text-secondary)', fontSize: '0.75rem', marginTop: '0.35rem', display: 'block' }}>
                  Shown to students on mobile app launch &amp; portal login screens.
                </small>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem' }}>
              {maintForm?.enabled && (
                <button
                  type="button"
                  className="btn"
                  style={{ background: 'rgba(16, 185, 129, 0.1)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', padding: '0.6rem 1.25rem', fontWeight: 700 }}
                  disabled={maintLoading}
                  onClick={() => handleSaveMaintenanceSettings(null, false)}
                >
                  Turn Off Maintenance
                </button>
              )}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={maintLoading}
                style={{
                  background: maintForm?.enabled ? '#f59e0b' : 'var(--primary)',
                  borderColor: maintForm?.enabled ? '#f59e0b' : 'var(--primary)',
                  padding: '0.65rem 1.5rem',
                  fontWeight: 700
                }}
              >
                {maintLoading ? 'Saving...' : maintForm?.enabled ? '⚠️ Update Active Maintenance' : '💾 Save Maintenance Settings'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ── Sub-Tab 3: Broadcast Notices ── */}
      {activeSubTab === 'broadcast' && (
        <BroadcastNotice />
      )}

      {/* ── Sub-Tab 4: App & APK Updates ── */}
      {activeSubTab === 'app_updates' && (
        <div className="glass-card" style={{ padding: '1.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.2rem', fontWeight: 700 }}>
              📱 App Version &amp; Update Controls
            </h3>
            <span className={`badge ${appVersionConfig?.forceUpdate ? 'badge-danger' : 'badge-success'}`}>
              {appVersionConfig?.forceUpdate ? '🔒 Mandatory Force Update Active' : '🟢 Normal Mode (No Lockout)'}
            </span>
          </div>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', marginBottom: '1.5rem' }}>
            Control student APK updates. When <strong>Force Update</strong> is enabled, any student running an app version below the minimum required version code will be locked out with a mandatory update screen.
          </p>

          <form onSubmit={handleSaveAppVersion} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Minimum Required Version Code
                </label>
                <input
                  type="number"
                  className="input-field"
                  value={appVersionConfig?.minRequiredVersionCode ?? 1}
                  onChange={(e) => setAppVersionConfig({ ...appVersionConfig, minRequiredVersionCode: parseInt(e.target.value) || 1 })}
                  min="1"
                  required
                />
                <small style={{ color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: '0.25rem', display: 'block' }}>
                  Apps with Version Code below this will be blocked if Force Update is ON.
                </small>
              </div>

              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Latest Released Version Code
                </label>
                <input
                  type="number"
                  className="input-field"
                  value={appVersionConfig?.latestVersionCode ?? 1}
                  onChange={(e) => setAppVersionConfig({ ...appVersionConfig, latestVersionCode: parseInt(e.target.value) || 1 })}
                  min="1"
                  required
                />
              </div>

              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Latest Version Name (e.g., 4.0)
                </label>
                <input
                  type="text"
                  className="input-field"
                  value={appVersionConfig?.latestVersionName || '1.0'}
                  onChange={(e) => setAppVersionConfig({ ...appVersionConfig, latestVersionName: e.target.value })}
                  required
                />
              </div>
            </div>

            <div>
              <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                Direct APK Download URL / Release Link
              </label>
              <input
                type="url"
                className="input-field"
                placeholder="https://drive.google.com/... or https://exam.dnyanshree.edu.in/download"
                value={appVersionConfig?.apkDownloadUrl || ''}
                onChange={(e) => setAppVersionConfig({ ...appVersionConfig, apkDownloadUrl: e.target.value })}
              />
              <small style={{ color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: '0.25rem', display: 'block' }}>
                Tapping "Update App" on the student's phone opens this link directly.
              </small>
            </div>

            <div>
              <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                Release Notes / Update Message
              </label>
              <textarea
                className="input-field"
                rows="2"
                placeholder="Describe what changed in this version..."
                value={appVersionConfig?.releaseNotes || ''}
                onChange={(e) => setAppVersionConfig({ ...appVersionConfig, releaseNotes: e.target.value })}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.85rem 1rem', background: 'rgba(255,255,255,0.03)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
              <input
                type="checkbox"
                id="forceUpdateToggle"
                style={{ width: '1.2rem', height: '1.2rem', cursor: 'pointer', accentColor: '#ef4444' }}
                checked={appVersionConfig?.forceUpdate || false}
                onChange={(e) => setAppVersionConfig({ ...appVersionConfig, forceUpdate: e.target.checked })}
              />
              <label htmlFor="forceUpdateToggle" style={{ cursor: 'pointer', fontSize: '0.9rem', fontWeight: 700, color: appVersionConfig?.forceUpdate ? '#ef4444' : 'var(--text-primary)' }}>
                {appVersionConfig?.forceUpdate ? '⚠️ Force Update is ENABLED (Older apps cannot be used)' : 'Enable Force Update (Lock older apps until updated)'}
              </label>
            </div>

            <button type="submit" className="btn btn-primary" style={{ width: 'fit-content', padding: '0.65rem 1.5rem', fontWeight: 700 }} disabled={appVersionLoading}>
              {appVersionLoading ? 'Saving...' : '💾 Save App Update Settings'}
            </button>
          </form>
        </div>
      )}

      {/* ── Sub-Tab 5: Audit Trail & Security Logs ── */}
      {activeSubTab === 'auditlog' && (
        <AuditLog />
      )}

      {/* ── Sub-Tab 6: Resource Analytics ── */}
      {activeSubTab === 'analytics' && (
        <ResourceAnalytics />
      )}

      {/* ── Sub-Tab 7: Danger Zone & Database Maintenance ── */}
      {activeSubTab === 'danger_zone' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
          <div style={{
            background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.12), rgba(185, 28, 28, 0.04))',
            border: '1px solid rgba(239, 68, 68, 0.4)',
            borderRadius: '16px',
            padding: '1.25rem 1.5rem',
            display: 'flex',
            alignItems: 'center',
            gap: '1rem',
            boxShadow: '0 4px 20px rgba(239, 68, 68, 0.08)'
          }}>
            <span style={{ fontSize: '2.2rem' }}>⚠️</span>
            <div>
              <strong style={{ color: '#ef4444', fontSize: '1.05rem', fontWeight: 800 }}>Restricted Danger Zone (SuperAdmin Only)</strong>
              <p style={{ margin: '0.25rem 0 0 0', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                The operations below perform destructive resets of live Firebase data for fresh semester exam cycles. Historical records stored in the Supabase master archive are permanently safe and unaffected.
              </p>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1.5rem' }}>
            {/* Card 1: Violations Purge */}
            <div className="glass-card" style={{ borderColor: 'rgba(239, 68, 68, 0.3)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '1.6rem' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h4 style={{ margin: 0, color: '#f87171', fontSize: '1.05rem', fontWeight: 700 }}>🗑️ Purge Proctoring Violations</h4>
                  <span className="badge badge-warning" style={{ fontSize: '0.72rem' }}>Safe Cleanup</span>
                </div>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem', lineHeight: '1.55' }}>
                  Deletes live incident alerts and face/tab violations from Firestore to clear space. <strong>Student exam attempts, answers, and scorecards are preserved.</strong>
                </p>
              </div>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setConfirmModalAction('violations')}
                disabled={dbActionLoading}
                style={{ background: '#dc2626', borderColor: '#b91c1c', marginTop: '1.25rem', width: '100%', padding: '0.65rem', fontWeight: 700 }}
              >
                {dbActionLoading ? '⏳ Processing...' : '🗑️ Purge Violations from Firebase'}
              </button>
            </div>

            {/* Card 2: Clear Attempts */}
            <div className="glass-card" style={{ borderColor: 'rgba(239, 68, 68, 0.3)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '1.6rem' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h4 style={{ margin: 0, color: '#ef4444', fontSize: '1.05rem', fontWeight: 700 }}>🗑️ Reset All Student Attempts</h4>
                  <span className="badge badge-danger" style={{ fontSize: '0.72rem' }}>Semester Reset</span>
                </div>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem', lineHeight: '1.55' }}>
                  Clears all student attempt records and violations from Firebase for fresh semester runs. <strong>Question papers and registered users are preserved.</strong>
                </p>
              </div>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setConfirmModalAction('attempts')}
                disabled={dbActionLoading}
                style={{ background: '#b91c1c', borderColor: '#991b1b', marginTop: '1.25rem', width: '100%', padding: '0.65rem', fontWeight: 700 }}
              >
                {dbActionLoading ? '⏳ Processing...' : '🗑️ Reset Student Attempts'}
              </button>
            </div>

            {/* Card 3: Clear Papers */}
            <div className="glass-card" style={{ borderColor: 'rgba(239, 68, 68, 0.3)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '1.6rem' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h4 style={{ margin: 0, color: '#ef4444', fontSize: '1.05rem', fontWeight: 700 }}>🗑️ Delete Question Papers &amp; Sets</h4>
                  <span className="badge badge-danger" style={{ fontSize: '0.72rem' }}>High Impact</span>
                </div>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem', lineHeight: '1.55' }}>
                  Permanently deletes all question paper sets and questions from live Firebase. Past exam archives in Supabase remain intact.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setConfirmModalAction('papers')}
                disabled={dbActionLoading}
                style={{ background: '#7f1d1d', borderColor: '#5b1212', marginTop: '1.25rem', width: '100%', padding: '0.65rem', fontWeight: 700 }}
              >
                {dbActionLoading ? '⏳ Processing...' : '🗑️ Delete All Papers & Questions'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Typed Confirmation Modal for Danger Zone Operations ── */}
      {confirmModalAction && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.85)',
          backdropFilter: 'blur(8px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 99999,
          padding: '1.5rem'
        }}>
          <div style={{
            background: 'var(--bg-card, #ffffff)',
            border: '2px solid #ef4444',
            borderRadius: '16px',
            maxWidth: '520px',
            width: '100%',
            padding: '2rem',
            boxShadow: '0 25px 60px -15px rgba(0, 0, 0, 0.5)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1rem' }}>
              <span style={{ fontSize: '2rem' }}>⚠️</span>
              <h3 style={{ margin: 0, color: '#ef4444', fontSize: '1.25rem', fontWeight: 800 }}>
                High-Impact Confirmation Required
              </h3>
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.6, marginBottom: '1.25rem' }}>
              You are about to execute: <strong style={{ color: 'var(--text-primary)' }}>
                {confirmModalAction === 'violations' && 'Purge All Proctoring Violations from Firebase'}
                {confirmModalAction === 'attempts' && 'Reset All Student Exam Attempts & Logs'}
                {confirmModalAction === 'papers' && 'Permanently Delete All Live Papers & Questions'}
              </strong>.
            </p>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.84rem', marginBottom: '1.25rem' }}>
              To prevent accidental deletion, type <strong style={{ color: '#ef4444' }}>CONFIRM</strong> below to proceed:
            </p>
            <input
              type="text"
              className="input-field"
              placeholder='Type "CONFIRM" to unlock'
              value={confirmInputText}
              onChange={(e) => setConfirmInputText(e.target.value)}
              style={{ marginBottom: '1.5rem', textAlign: 'center', fontWeight: 700, letterSpacing: '0.1em' }}
              autoFocus
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setConfirmModalAction(null);
                  setConfirmInputText('');
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={confirmInputText.trim().toUpperCase() !== 'CONFIRM'}
                onClick={handleExecuteDangerAction}
                style={{ fontWeight: 700 }}
              >
                Proceed with Deletion
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
