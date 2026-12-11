import React, { useState, useEffect, useMemo } from 'react';
import API_BASE_URL from '../config';
import { auth } from '../firebase';
import LiveMonitor from './LiveMonitor';

export default function HodDashboard({
  user,
  activeTab,
  exams = [],
  papers = [],
  students = [],
  teachers = [],
  attempts = [],
}) {
  const [overviewData, setOverviewData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('All');

  const department = user?.department || 'Unassigned';

  useEffect(() => {
    let cancelled = false;
    const fetchHodOverview = async () => {
      if (!department || department === 'Unassigned') {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError('');
      try {
        const token = await auth.currentUser?.getIdToken();
        const res = await fetch(`${API_BASE_URL}/api/hod/overview`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load department overview');
        if (!cancelled) setOverviewData(data);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchHodOverview();
    return () => {
      cancelled = true;
    };
  }, [department]);

  const deptLower = department.toLowerCase();

  const deptFaculty = useMemo(() => {
    if (overviewData?.faculty) return overviewData.faculty;
    return teachers.filter((t) => (t.department || '').toLowerCase() === deptLower);
  }, [overviewData, teachers, deptLower]);

  const deptStudents = useMemo(() => {
    if (overviewData?.students) return overviewData.students;
    return students.filter((s) => (s.department || '').toLowerCase() === deptLower);
  }, [overviewData, students, deptLower]);

  const deptExams = useMemo(() => {
    if (overviewData?.exams) return overviewData.exams;
    return exams.filter((e) => (e.department || '').toLowerCase() === deptLower);
  }, [overviewData, exams, deptLower]);

  const deptPapers = useMemo(() => {
    if (overviewData?.papers) return overviewData.papers;
    return papers.filter((p) => (p.department || '').toLowerCase() === deptLower);
  }, [overviewData, papers, deptLower]);

  const kpis = overviewData?.kpis || {
    totalStudents: deptStudents.length,
    totalFaculty: deptFaculty.length,
    totalExams: deptExams.length,
    totalPapers: deptPapers.length,
    activeSessions: attempts.filter(
      (a) => (a.status === 'in_progress' || a.status === 'active') &&
             deptExams.some((e) => e.id === a.examId)
    ).length,
    avgScore: 0,
    totalViolations: 0,
  };

  if (!department || department === 'Unassigned') {
    return (
      <div className="card" style={{ padding: '2rem', textAlign: 'center' }}>
        <h2 style={{ marginBottom: '0.5rem' }}>No Department Assigned</h2>
        <p style={{ color: 'var(--text-muted)' }}>
          Your HOD account is not currently assigned to a department. Please contact a Super Admin to assign your department in User Management.
        </p>
      </div>
    );
  }

  if (activeTab === 'hod-monitor') {
    return (
      <div>
        <div className="card" style={{ marginBottom: '1rem', padding: '1rem 1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{department} — Live Proctoring Monitor</h2>
            <p style={{ margin: '0.25rem 0 0', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              Showing active exam sessions and violations for {department}
            </p>
          </div>
          <span className="badge badge-info">{kpis.activeSessions} Active</span>
        </div>
        <LiveMonitor exams={deptExams} departmentFilter={department} />
      </div>
    );
  }

  if (activeTab === 'hod-faculty') {
    const filteredFaculty = deptFaculty.filter(
      (f) =>
        (f.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (f.email || '').toLowerCase().includes(searchQuery.toLowerCase())
    );

    return (
      <div className="card" style={{ padding: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h2 style={{ margin: 0 }}>{department} — Faculty Directory</h2>
            <p style={{ margin: '0.25rem 0 0', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              {deptFaculty.length} faculty members in {department}
            </p>
          </div>
          <input
            type="text"
            className="input"
            placeholder="Search faculty by name or email..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ maxWidth: '280px' }}
          />
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table className="table" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Exams Created</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredFaculty.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-muted)' }}>
                    No faculty members found in {department}.
                  </td>
                </tr>
              ) : (
                filteredFaculty.map((f) => {
                  const examCount = deptExams.filter(
                    (e) => e.createdBy === f.uid || e.createdByEmail === f.email
                  ).length;
                  return (
                    <tr key={f.uid || f.id || f.email}>
                      <td style={{ fontWeight: 600 }}>{f.name || 'Unnamed'}</td>
                      <td>{f.email}</td>
                      <td>
                        <span className={`badge ${f.role === 'hod' ? 'badge-warning' : 'badge-info'}`}>
                          {(f.role || 'teacher').toUpperCase()}
                        </span>
                      </td>
                      <td>{examCount}</td>
                      <td>
                        <span className={`badge ${f.suspended ? 'badge-danger' : 'badge-success'}`}>
                          {f.suspended ? 'Suspended' : 'Active'}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (activeTab === 'hod-students') {
    const semesters = ['All', ...Array.from(new Set(deptStudents.map((s) => s.semester || 'N/A').filter(Boolean)))];
    const filteredStudents = deptStudents.filter((s) => {
      const matchesSearch =
        (s.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (s.email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (s.rollNumber || '').toLowerCase().includes(searchQuery.toLowerCase());
      const matchesSem = semesterFilter === 'All' || (s.semester || 'N/A') === semesterFilter;
      return matchesSearch && matchesSem;
    });

    return (
      <div className="card" style={{ padding: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h2 style={{ margin: 0 }}>{department} — Student Directory</h2>
            <p style={{ margin: '0.25rem 0 0', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              {deptStudents.length} students enrolled in {department}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <select
              className="input"
              value={semesterFilter}
              onChange={(e) => setSemesterFilter(e.target.value)}
              style={{ width: 'auto' }}
            >
              {semesters.map((sem) => (
                <option key={sem} value={sem}>
                  {sem === 'All' ? 'All Semesters' : `Sem ${sem}`}
                </option>
              ))}
            </select>
            <input
              type="text"
              className="input"
              placeholder="Search name, email, roll no..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ maxWidth: '250px' }}
            />
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table className="table" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Roll No</th>
                <th>Email</th>
                <th>Semester</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredStudents.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-muted)' }}>
                    No students found in {department}.
                  </td>
                </tr>
              ) : (
                filteredStudents.map((s) => (
                  <tr key={s.uid || s.id || s.email}>
                    <td style={{ fontWeight: 600 }}>{s.name || 'Unnamed'}</td>
                    <td>{s.rollNumber || '—'}</td>
                    <td>{s.email}</td>
                    <td>{s.semester || 'N/A'}</td>
                    <td>
                      <span className={`badge ${s.suspended ? 'badge-danger' : 'badge-success'}`}>
                        {s.suspended ? 'Suspended' : 'Active'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (activeTab === 'hod-exams') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        <div className="card" style={{ padding: '1.5rem' }}>
          <h2 style={{ margin: '0 0 0.25rem' }}>{department} — Exams ({deptExams.length})</h2>
          <p style={{ margin: '0 0 1rem', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
            All scheduled and completed exams for {department}
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table className="table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Subject</th>
                  <th>Duration</th>
                  <th>Total Marks</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {deptExams.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-muted)' }}>
                      No exams found for {department}.
                    </td>
                  </tr>
                ) : (
                  deptExams.map((e) => (
                    <tr key={e.id}>
                      <td style={{ fontWeight: 600 }}>{e.title || 'Untitled Exam'}</td>
                      <td>{e.subject || '—'}</td>
                      <td>{e.duration ? `${e.duration} min` : '—'}</td>
                      <td>{e.totalMarks ?? '—'}</td>
                      <td>
                        <span className={`badge ${e.isActive ? 'badge-success' : 'badge-secondary'}`}>
                          {e.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card" style={{ padding: '1.5rem' }}>
          <h3 style={{ margin: '0 0 0.75rem' }}>{department} — Question Papers ({deptPapers.length})</h3>
          <div style={{ overflowX: 'auto' }}>
            <table className="table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>Paper Title</th>
                  <th>Subject</th>
                  <th>Questions</th>
                </tr>
              </thead>
              <tbody>
                {deptPapers.length === 0 ? (
                  <tr>
                    <td colSpan={3} style={{ textAlign: 'center', padding: '1.25rem', color: 'var(--text-muted)' }}>
                      No question papers found for {department}.
                    </td>
                  </tr>
                ) : (
                  deptPapers.map((p) => (
                    <tr key={p.id}>
                      <td style={{ fontWeight: 600 }}>{p.title || p.name || 'Untitled Paper'}</td>
                      <td>{p.subject || '—'}</td>
                      <td>{Array.isArray(p.questions) ? p.questions.length : (p.questionCount ?? '—')}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // Default: 'hod-overview'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div className="card" style={{ padding: '1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>{department} — Department Overview</h2>
          <p style={{ margin: '0.25rem 0 0', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
            Head of Department: <strong>{user?.name || user?.email}</strong>
          </p>
        </div>
        {loading && <span className="badge badge-info">Syncing department data...</span>}
        {error && <span className="badge badge-danger">{error}</span>}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem' }}>
        <div className="card" style={{ padding: '1.25rem' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>Total Students</div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, marginTop: '0.25rem' }}>{kpis.totalStudents}</div>
        </div>
        <div className="card" style={{ padding: '1.25rem' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>Department Faculty</div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, marginTop: '0.25rem' }}>{kpis.totalFaculty}</div>
        </div>
        <div className="card" style={{ padding: '1.25rem' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>Department Exams</div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, marginTop: '0.25rem' }}>{kpis.totalExams}</div>
        </div>
        <div className="card" style={{ padding: '1.25rem' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>Active Sessions</div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, marginTop: '0.25rem', color: 'var(--primary)' }}>{kpis.activeSessions}</div>
        </div>
        <div className="card" style={{ padding: '1.25rem' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>Avg Score</div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, marginTop: '0.25rem' }}>{kpis.avgScore}</div>
        </div>
        <div className="card" style={{ padding: '1.25rem' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>Total Violations</div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, marginTop: '0.25rem', color: kpis.totalViolations > 0 ? '#ef4444' : 'inherit' }}>
            {kpis.totalViolations}
          </div>
        </div>
      </div>

      <div className="card" style={{ padding: '1.5rem' }}>
        <h3 style={{ margin: '0 0 0.75rem' }}>Recent Department Exams</h3>
        <div style={{ overflowX: 'auto' }}>
          <table className="table" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>Exam Title</th>
                <th>Subject</th>
                <th>Duration</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {deptExams.slice(0, 8).map((e) => (
                <tr key={e.id}>
                  <td style={{ fontWeight: 600 }}>{e.title || 'Untitled'}</td>
                  <td>{e.subject || '—'}</td>
                  <td>{e.duration ? `${e.duration} min` : '—'}</td>
                  <td>
                    <span className={`badge ${e.isActive ? 'badge-success' : 'badge-secondary'}`}>
                      {e.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                </tr>
              ))}
              {deptExams.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ textAlign: 'center', padding: '1.25rem', color: 'var(--text-muted)' }}>
                    No exams recorded for {department} yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
