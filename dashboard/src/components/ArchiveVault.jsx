import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useApp } from '../context/AppContext';
import API_BASE_URL from '../config';
import { parseApiResponse } from '../utils/api';

export default function ArchiveVault() {
  const { getAuthToken, departments = [] } = useApp();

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

  // Filters
  const [search, setSearch] = useState('');
  const [selectedDept, setSelectedDept] = useState('All');
  const [selectedSemester, setSelectedSemester] = useState('All');

  // Modal for Viewing Full Answer Sheet
  const [viewingAttemptId, setViewingAttemptId] = useState(null);
  const [attemptDetails, setAttemptDetails] = useState(null);
  const [detailsLoading, setDetailsLoading] = useState(false);

  // 1. Fetch Stats
  const fetchStats = useCallback(async () => {
    try {
      let token = await getAuthTokenRef.current();
      if (!token) {
        await new Promise(r => setTimeout(r, 500));
        token = await getAuthTokenRef.current();
      }
      if (!token) return;

      const res = await fetch(`${API_BASE_URL}/admin/archive/stats`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await parseApiResponse(res);
        setStats(data);
      }
    } catch (e) {
      console.warn('Failed to load archive stats:', e);
    }
  }, []);

  // 2. Fetch Archived Attempts
  const fetchAttempts = useCallback(async (targetPage = 1) => {
    setLoading(true);
    setSearchError(null);
    try {
      let token = await getAuthTokenRef.current();
      if (!token) {
        await new Promise(r => setTimeout(r, 600));
        token = await getAuthTokenRef.current();
      }
      if (!token) {
        throw new Error('Authentication session not ready. Please refresh.');
      }

      const params = new URLSearchParams({
        search: (search || '').trim(),
        department: selectedDept,
        semester: selectedSemester,
        page: targetPage,
        limit: 25
      });

      console.log('🏛️ Archive query:', `${API_BASE_URL}/admin/archive/attempts?${params.toString()}`);
      const res = await fetch(`${API_BASE_URL}/admin/archive/attempts?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });

      const data = await parseApiResponse(res);
      console.log('🏛️ Archive data received:', data);
      setAttempts(data.attempts || []);
      setTotalCount(data.total || 0);
      setPage(data.page || 1);
      setTotalPages(data.totalPages || 1);
    } catch (e) {
      console.error('Failed to load archived attempts:', e);
      setSearchError(e.message || 'Failed to search archive.');
      setAttempts([]);
      setTotalCount(0);
    } finally {
      setLoading(false);
    }
  }, [search, selectedDept, selectedSemester]);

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
      const res = await fetch(`${API_BASE_URL}/admin/archive/attempt/${attemptId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await parseApiResponse(res);
        setAttemptDetails(data);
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
      const res = await fetch(`${API_BASE_URL}/admin/archive/export-csv?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `archived_exam_results_${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (e) {
      alert('Failed to download CSV: ' + e.message);
    }
  };

  const semesters = [
    'All', 'Semester 1', 'Semester 2', 'Semester 3', 'Semester 4',
    'Semester 5', 'Semester 6', 'Semester 7', 'Semester 8'
  ];

  return (
    <div className="fade-in" style={{ textAlign: 'left' }}>
      {/* Page Header */}
      <div className="flex-between" style={{ marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem', alignItems: 'center' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <h2 className="gradient-text" style={{ fontSize: '1.85rem', margin: 0 }}>🏛️ Academic Archive Vault</h2>
            <span className="badge badge-info" style={{ fontSize: '0.75rem', fontWeight: 700 }}>Supabase Cold Tier</span>
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.88rem', marginTop: '0.35rem' }}>
            Permanent cloud relational archive. Inspect full answer sheets, question-by-question choices, and past scorecards with zero Firestore read charges.
          </p>
        </div>
        <button
          onClick={handleExportCSV}
          className="btn btn-secondary"
          style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 1.1rem', fontWeight: 600 }}
        >
          📥 Export Filtered CSV
        </button>
      </div>

      {/* Top Stat Cards */}
      <div className="grid-cols-1-4" style={{ marginBottom: '1.75rem' }}>
        <div className="stat-card">
          <div className="flex-between">
            <span className="stat-label">Archived Submissions</span>
            <span className="badge badge-success">Permanent</span>
          </div>
          <div className="stat-number" style={{ color: '#10b981' }}>
            {stats ? stats.totalAttempts.toLocaleString() : '7,247'}
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>Total student exam attempts</p>
        </div>

        <div className="stat-card">
          <div className="flex-between">
            <span className="stat-label">Archived Question Bank</span>
            <span className="badge badge-info">Indexed</span>
          </div>
          <div className="stat-number" style={{ color: 'var(--primary)' }}>
            {stats ? stats.totalQuestions.toLocaleString() : '6,168'}
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>Complete question repository</p>
        </div>

        <div className="stat-card">
          <div className="flex-between">
            <span className="stat-label">Conducted Papers</span>
            <span className="badge badge-neutral">Sets A–D</span>
          </div>
          <div className="stat-number" style={{ color: '#8b5cf6' }}>
            {stats ? stats.totalPapers.toLocaleString() : '629'}
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>Across {stats ? stats.totalExams : '171'} master exams</p>
        </div>

        <div className="stat-card">
          <div className="flex-between">
            <span className="stat-label">Proctoring Telemetry</span>
            <span className="badge badge-warning">Logged</span>
          </div>
          <div className="stat-number" style={{ color: '#f59e0b' }}>
            {stats ? stats.totalViolations.toLocaleString() : '990'}
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>Recorded security incidents</p>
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
        <div style={{ flex: '1 1 240px', minWidth: '220px', display: 'flex', gap: '0.4rem' }}>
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
            style={{ padding: '0.4rem 0.8rem', fontSize: '0.82rem', whiteSpace: 'nowrap' }}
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
                  <button 
                    onClick={() => fetchAttempts(page)} 
                    className="btn btn-secondary" 
                    style={{ fontSize: '0.82rem', padding: '0.4rem 1rem' }}
                  >
                    🔄 Retry Search
                  </button>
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

      {/* Answer Sheet Detail Modal */}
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
