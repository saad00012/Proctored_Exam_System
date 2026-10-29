const express = require('express');
const router = express.Router();
const pool = require('../supabase');
const { verifyToken, isAdmin } = require('../middleware/auth');

// All archive routes strictly require SuperAdmin privileges
const requireAdmin = (req, res, next) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Access Denied: SuperAdmin privileges required for Archive Vault.' });
  }
  next();
};

// 1. Archive Stats Summary
router.get('/admin/archive/stats', verifyToken, requireAdmin, async (req, res) => {
  try {
    const [attRes, exRes, pRes, qRes, vRes] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM archived_attempts;'),
      pool.query('SELECT COUNT(*) FROM archived_exams;'),
      pool.query('SELECT COUNT(*) FROM archived_papers;'),
      pool.query('SELECT COUNT(*) FROM archived_questions;'),
      pool.query('SELECT COUNT(*) FROM archived_violations;')
    ]);

    res.json({
      totalAttempts: parseInt(attRes.rows[0].count),
      totalExams: parseInt(exRes.rows[0].count),
      totalPapers: parseInt(pRes.rows[0].count),
      totalQuestions: parseInt(qRes.rows[0].count),
      totalViolations: parseInt(vRes.rows[0].count)
    });
  } catch (err) {
    console.error('Archive stats error:', err);
    res.status(500).json({ error: 'Failed to fetch archive stats: ' + err.message });
  }
});

// 2. Search & Paginate Archived Attempts
router.get('/admin/archive/attempts', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { search = '', department = 'All', semester = 'All', page = 1, limit = 50 } = req.query;
    const offset = (Math.max(1, parseInt(page)) - 1) * parseInt(limit);
    const pageLimit = Math.min(200, Math.max(1, parseInt(limit)));

    const conditions = [];
    const params = [];
    let pIdx = 1;

    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      conditions.push(`(student_name ILIKE $${pIdx} OR student_prn ILIKE $${pIdx} OR student_email ILIKE $${pIdx} OR exam_title ILIKE $${pIdx})`);
      params.push(term);
      pIdx++;
    }

    if (department && department !== 'All') {
      conditions.push(`department = $${pIdx}`);
      params.push(department);
      pIdx++;
    }

    if (semester && semester !== 'All') {
      conditions.push(`semester = $${pIdx}`);
      params.push(semester);
      pIdx++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Count query
    const countSql = `SELECT COUNT(*) FROM archived_attempts ${whereClause};`;
    const countRes = await pool.query(countSql, params);
    const total = parseInt(countRes.rows[0].count);

    // Data query
    const dataSql = `
      SELECT 
        attempt_id, student_id, student_prn, student_name, student_email,
        department, semester, exam_id, exam_title, paper_id, paper_title,
        score, total_marks, percentage, status, warnings, elapsed_time,
        started_at, submitted_at, archived_at
      FROM archived_attempts
      ${whereClause}
      ORDER BY submitted_at DESC NULLS LAST, started_at DESC
      LIMIT $${pIdx} OFFSET $${pIdx + 1};
    `;

    const dataParams = [...params, pageLimit, offset];
    const dataRes = await pool.query(dataSql, dataParams);

    res.json({
      attempts: dataRes.rows,
      total,
      page: parseInt(page),
      totalPages: Math.ceil(total / pageLimit)
    });
  } catch (err) {
    console.error('Archive search error:', err);
    res.status(500).json({ error: 'Failed to search archived attempts: ' + err.message });
  }
});

// 3. View Full Attempt Details & Answers with Questions
router.get('/admin/archive/attempt/:id', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const attRes = await pool.query('SELECT * FROM archived_attempts WHERE attempt_id = $1;', [id]);
    if (attRes.rows.length === 0) {
      return res.status(404).json({ error: 'Archived attempt not found.' });
    }

    const attempt = attRes.rows[0];

    // Fetch related questions for this paper if paper_id exists
    let questions = [];
    if (attempt.paper_id) {
      const qRes = await pool.query('SELECT * FROM archived_questions WHERE paper_id = $1;', [attempt.paper_id]);
      questions = qRes.rows;
    }

    // Fetch violations for this attempt
    const vRes = await pool.query('SELECT * FROM archived_violations WHERE attempt_id = $1 ORDER BY timestamp ASC;', [id]);

    res.json({
      attempt,
      questions,
      violations: vRes.rows
    });
  } catch (err) {
    console.error('Archive attempt details error:', err);
    res.status(500).json({ error: 'Failed to retrieve attempt details: ' + err.message });
  }
});

// 4. Export Filtered CSV
router.get('/admin/archive/export-csv', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { search = '', department = 'All', semester = 'All' } = req.query;

    const conditions = [];
    const params = [];
    let pIdx = 1;

    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      conditions.push(`(student_name ILIKE $${pIdx} OR student_prn ILIKE $${pIdx} OR student_email ILIKE $${pIdx} OR exam_title ILIKE $${pIdx})`);
      params.push(term);
      pIdx++;
    }

    if (department && department !== 'All') {
      conditions.push(`department = $${pIdx}`);
      params.push(department);
      pIdx++;
    }

    if (semester && semester !== 'All') {
      conditions.push(`semester = $${pIdx}`);
      params.push(semester);
      pIdx++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const sql = `
      SELECT 
        student_prn, student_name, student_email, department, semester,
        exam_title, paper_title, score, total_marks, percentage, status, warnings,
        started_at, submitted_at
      FROM archived_attempts
      ${whereClause}
      ORDER BY submitted_at DESC NULLS LAST;
    `;

    const dataRes = await pool.query(sql, params);

    const headers = [
      'PRN', 'Name', 'Email', 'Department', 'Semester',
      'Exam Title', 'Paper Set', 'Score', 'Total Marks', 'Percentage', 'Status', 'Warnings',
      'Started At', 'Submitted At'
    ];

    const csvRows = [headers.map(h => `"${h}"`).join(',')];

    dataRes.rows.forEach(r => {
      const row = [
        r.student_prn || 'N/A',
        r.student_name || 'N/A',
        r.student_email || '',
        r.department || 'N/A',
        r.semester || 'N/A',
        r.exam_title || 'N/A',
        r.paper_title || 'N/A',
        r.score !== null ? r.score : 'N/A',
        r.total_marks !== null ? r.total_marks : 'N/A',
        r.percentage !== null ? r.percentage + '%' : 'N/A',
        r.status || 'unknown',
        r.warnings || 0,
        r.started_at ? new Date(r.started_at).toLocaleString('en-IN') : 'N/A',
        r.submitted_at ? new Date(r.submitted_at).toLocaleString('en-IN') : 'N/A'
      ];
      csvRows.push(row.map(c => `"${String(c).replace(/"/g, '""')}"`).join(','));
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=archived_exam_results_${Date.now()}.csv`);
    res.send(csvRows.join('\n'));
  } catch (err) {
    console.error('Archive CSV export error:', err);
    res.status(500).json({ error: 'Failed to export CSV: ' + err.message });
  }
});

module.exports = router;
