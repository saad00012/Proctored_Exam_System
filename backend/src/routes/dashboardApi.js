const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const {
  pool,
  mapUserRow,
  mapExamRow,
  mapPaperRow,
  mapQuestionRow,
  mapAttemptRow
} = require('../pgDb');
const { verifyToken, isAdmin, isTeacherOrAdmin, isHodOrAdmin } = require('../middleware/auth');
const { getOrSetCache, invalidateCache, publishLiveEvent, liveEventBus } = require('../redis');
const { admin } = require('../firebase');

// 0. Authenticated current user profile (replaces client-side Firestore users/{uid} lookup)
router.get('/api/me', verifyToken, async (req, res) => {
  try {
    const uRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [req.user.uid]);
    if (uRes.rows.length > 0) {
      return res.json({ user: mapUserRow(uRes.rows[0]) });
    }
    return res.json({ user: req.user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 0.1 Public domain whitelist check (for Login / Registration)
router.get('/api/check-domain', async (req, res) => {
  const domain = String(req.query.domain || '').trim().toLowerCase();
  if (!domain) return res.json({ allowed: false });
  try {
    const dRes = await pool.query('SELECT is_active FROM public.allowed_domains WHERE LOWER(domain) = $1 LIMIT 1', [domain]);
    const allowed = dRes.rows.length > 0 && dRes.rows[0].is_active !== false;
    res.json({ allowed, domain });
  } catch (err) {
    res.status(500).json({ allowed: false, error: err.message });
  }
});

// 1. Single-call Dashboard Bootstrap (replaces multiple Firestore getDocs/onSnapshot on login)
router.get('/api/bootstrap', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Faculty or Admin privileges required.' });
  }

  try {
    const [examsRes, papersRes, settingsRes, domainsRes] = await Promise.all([
      pool.query('SELECT * FROM public.exams ORDER BY created_at DESC'),
      pool.query('SELECT * FROM public.papers ORDER BY created_at DESC'),
      pool.query('SELECT doc_id, raw_data FROM public.settings'),
      pool.query('SELECT domain, is_active FROM public.allowed_domains')
    ]);

    const settingsMap = {};
    settingsRes.rows.forEach(r => {
      settingsMap[r.doc_id] = r.raw_data || {};
    });

    const allowedDomains = domainsRes.rows
      .filter(d => d.is_active !== false)
      .map(d => d.domain);

    res.json({
      exams: examsRes.rows.map(mapExamRow),
      papers: papersRes.rows.map(mapPaperRow),
      departments: Array.isArray(settingsMap.departments?.list) ? settingsMap.departments.list : [],
      maintenance: settingsMap.system_maintenance || { enabled: false },
      policies: settingsMap.config || { defaultDuration: 45, warningThreshold: 3 },
      allowedDomains: allowedDomains.length > 0 ? allowedDomains : ['dnyanshree.edu.in']
    });
  } catch (err) {
    console.error('Error in /api/bootstrap:', err);
    res.status(500).json({ error: err.message });
  }
});

// 2. Real-Time SSE Live Stream for LiveMonitor (backed by Valkey Pub/Sub + 0 Firestore reads)
router.get('/api/live-stream', async (req, res) => {
  // Support token via Authorization header or ?token= query param (for EventSource)
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.split('Bearer ')[1]
    : req.query.token;

  if (!token || !admin) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const decoded = await admin.auth().verifyIdToken(token);
    const uRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [decoded.uid]);
    const userObj = uRes.rows.length > 0 ? mapUserRow(uRes.rows[0]) : { email: decoded.email, role: 'student' };
    if (!isTeacherOrAdmin(userObj)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
  } catch (_) {
    return res.status(403).json({ error: 'Forbidden: Invalid token' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (type, data) => {
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Send initial 24h attempts snapshot
  try {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const attRes = await pool.query(
      'SELECT * FROM public.exam_attempts WHERE started_at >= $1 OR updated_at >= $1 ORDER BY updated_at DESC',
      [cutoff]
    );
    sendEvent('snapshot', { attempts: attRes.rows.map(mapAttemptRow) });
  } catch (err) {
    sendEvent('error', { message: err.message });
  }

  // Forward Valkey Pub/Sub events to SSE client
  const onLiveEvent = async (evt) => {
    try {
      if (evt.payload?.attemptId) {
        const aRes = await pool.query('SELECT * FROM public.exam_attempts WHERE id = $1 LIMIT 1', [evt.payload.attemptId]);
        if (aRes.rows.length > 0) {
          sendEvent('attempt_upsert', { attempt: mapAttemptRow(aRes.rows[0]) });
          return;
        }
      }
      sendEvent(evt.type || 'update', evt.payload || {});
    } catch (_) {}
  };

  liveEventBus.on('event', onLiveEvent);

  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    liveEventBus.off('event', onLiveEvent);
  });
});

// 3. Recent Attempts (last 7 days for Exam History)
router.get('/api/attempts/recent', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const days = parseInt(req.query.days, 10) || 7;
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const attRes = await pool.query(
      'SELECT * FROM public.exam_attempts WHERE started_at >= $1 ORDER BY started_at DESC',
      [cutoff]
    );
    res.json({ attempts: attRes.rows.map(mapAttemptRow) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Users Directory (on-demand)
router.get('/api/users', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const uRes = await pool.query('SELECT * FROM public.users ORDER BY created_at DESC');
    const users = uRes.rows.map(mapUserRow);
    const teachers = users.filter(u => u.role === 'teacher' || u.role === 'hod');
    const students = users.filter(u => u.role !== 'teacher' && u.role !== 'hod' && u.role !== 'admin' && u.role !== 'superadmin');
    res.json({ students, teachers, users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4.5 HOD Department Overview (department-scoped KPIs & summaries)
router.get('/api/hod/overview', verifyToken, async (req, res) => {
  if (!isHodOrAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: HOD or Admin privileges required.' });
  }
  try {
    const targetDept = (isAdmin(req.user) && req.query.department)
      ? String(req.query.department).trim()
      : String(req.user.department || '').trim();

    if (!targetDept || targetDept === 'Unassigned') {
      return res.status(400).json({ error: 'No department assigned to this HOD account.' });
    }

    const deptLower = targetDept.toLowerCase();

    const [usersRes, examsRes, papersRes, attemptsRes, violationsRes] = await Promise.all([
      pool.query('SELECT * FROM public.users WHERE LOWER(COALESCE(department, \'\')) = $1', [deptLower]),
      pool.query('SELECT * FROM public.exams WHERE LOWER(COALESCE(department, \'\')) = $1 ORDER BY created_at DESC', [deptLower]),
      pool.query('SELECT * FROM public.papers WHERE LOWER(COALESCE(department, \'\')) = $1 ORDER BY created_at DESC', [deptLower]),
      pool.query(
        `SELECT a.* FROM public.attempts a
         LEFT JOIN public.exams e ON a.exam_id = e.doc_id
         WHERE LOWER(COALESCE(e.department, '')) = $1
         ORDER BY a.started_at DESC LIMIT 200`,
        [deptLower]
      ),
      pool.query(
        `SELECT v.* FROM public.violations v
         LEFT JOIN public.exams e ON v.exam_id = e.doc_id
         WHERE LOWER(COALESCE(e.department, '')) = $1
         ORDER BY v.timestamp DESC LIMIT 200`,
        [deptLower]
      )
    ]);

    const users = usersRes.rows.map(mapUserRow);
    const faculty = users.filter(u => u.role === 'teacher' || u.role === 'hod');
    const students = users.filter(u => u.role !== 'teacher' && u.role !== 'hod' && u.role !== 'admin' && u.role !== 'superadmin');
    const exams = examsRes.rows.map(mapExamRow);
    const papers = papersRes.rows.map(mapPaperRow);
    const attempts = attemptsRes.rows.map(mapAttemptRow);

    const activeSessions = attempts.filter(a => a.status === 'in_progress' || a.status === 'active').length;
    const completedAttempts = attempts.filter(a => typeof a.score === 'number');
    const avgScore = completedAttempts.length > 0
      ? Math.round((completedAttempts.reduce((acc, a) => acc + a.score, 0) / completedAttempts.length) * 10) / 10
      : 0;

    res.json({
      department: targetDept,
      kpis: {
        totalStudents: students.length,
        totalFaculty: faculty.length,
        totalExams: exams.length,
        totalPapers: papers.length,
        activeSessions,
        avgScore,
        totalViolations: violationsRes.rows.length
      },
      faculty,
      students,
      exams,
      papers,
      recentAttempts: attempts.slice(0, 20)
    });
  } catch (err) {
    console.error('Error in /api/hod/overview:', err);
    res.status(500).json({ error: err.message });
  }
});

// 5. Departments CRUD
router.put('/api/settings/departments', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admin privileges required.' });
  const { list } = req.body;
  if (!Array.isArray(list) || list.length === 0) {
    return res.status(400).json({ error: 'Departments list must be a non-empty array.' });
  }
  try {
    const payload = {
      list,
      updatedAt: new Date().toISOString(),
      updatedBy: req.user.email || 'admin'
    };
    await pool.query(
      `INSERT INTO public.settings (doc_id, raw_data, updated_at)
       VALUES ('departments', $1, NOW())
       ON CONFLICT (doc_id) DO UPDATE SET raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
      [JSON.stringify(payload)]
    );
    res.json({ success: true, list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. Exams CRUD
router.post('/api/exams', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.body.id || crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const d = {
      ...req.body,
      id,
      createdById: req.body.createdById || req.user.uid,
      createdBy: req.body.createdBy || req.user.name,
      createdByEmail: req.body.createdByEmail || req.user.email,
      createdAt: req.body.createdAt || new Date().toISOString()
    };
    await pool.query(
      `INSERT INTO public.exams (
         id, name, title, subject, department, departments, semester, status,
         duration_minutes, passing_percentage, is_visible, is_started, is_hidden,
         schedule_start, schedule_end, exam_otp, created_by, created_by_id, created_by_email,
         raw_data, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,NOW(),NOW())
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, title = EXCLUDED.title, subject = EXCLUDED.subject,
         department = EXCLUDED.department, departments = EXCLUDED.departments, semester = EXCLUDED.semester,
         status = EXCLUDED.status, duration_minutes = EXCLUDED.duration_minutes,
         passing_percentage = EXCLUDED.passing_percentage, is_visible = EXCLUDED.is_visible,
         is_started = EXCLUDED.is_started, is_hidden = EXCLUDED.is_hidden,
         schedule_start = EXCLUDED.schedule_start, schedule_end = EXCLUDED.schedule_end,
         exam_otp = EXCLUDED.exam_otp, raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
      [
        id, d.name || d.title || '', d.title || d.name || '', d.subject || '',
        d.department || 'Unassigned', JSON.stringify(d.departments || (d.department ? [d.department] : [])),
        d.semester || 'N/A', d.status || 'draft',
        parseInt(d.durationMinutes, 10) || 45, Number(d.passingPercentage) || 40,
        d.isVisible !== false, Boolean(d.isStarted), Boolean(d.isHidden),
        d.scheduleStart || null, d.scheduleEnd || null, d.examOtp || null,
        d.createdBy, d.createdById, d.createdByEmail, JSON.stringify(d)
      ]
    );
    await invalidateCache(`exam_meta:${id}`);
    res.json({ success: true, exam: d });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/api/exams/:id', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.params.id;
    const u = req.body || {};
    await pool.query(
      `UPDATE public.exams SET
         name = COALESCE($2, name),
         title = COALESCE($3, title),
         subject = COALESCE($4, subject),
         department = COALESCE($5, department),
         departments = COALESCE($6, departments),
         semester = COALESCE($7, semester),
         status = COALESCE($8, status),
         duration_minutes = COALESCE($9, duration_minutes),
         passing_percentage = COALESCE($10, passing_percentage),
         is_visible = COALESCE($11, is_visible),
         is_started = COALESCE($12, is_started),
         is_hidden = COALESCE($13, is_hidden),
         schedule_start = COALESCE($14, schedule_start),
         schedule_end = COALESCE($15, schedule_end),
         exam_otp = COALESCE($16, exam_otp),
         raw_data = COALESCE(raw_data, '{}'::jsonb) || $17::jsonb,
         updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        u.name ?? null, u.title ?? null, u.subject ?? null, u.department ?? null,
        u.departments ? JSON.stringify(u.departments) : null,
        u.semester ?? null, u.status ?? null,
        u.durationMinutes !== undefined ? parseInt(u.durationMinutes, 10) : null,
        u.passingPercentage !== undefined ? Number(u.passingPercentage) : null,
        u.isVisible !== undefined ? Boolean(u.isVisible) : null,
        u.isStarted !== undefined ? Boolean(u.isStarted) : null,
        u.isHidden !== undefined ? Boolean(u.isHidden) : null,
        u.scheduleStart ?? null, u.scheduleEnd ?? null, u.examOtp ?? null,
        JSON.stringify(u)
      ]
    );
    await invalidateCache(`exam_meta:${id}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/exams/:id', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.params.id;
    await pool.query('DELETE FROM public.questions WHERE paper_id IN (SELECT id FROM public.papers WHERE exam_id = $1)', [id]);
    await pool.query('DELETE FROM public.papers WHERE exam_id = $1', [id]);
    await pool.query('DELETE FROM public.exams WHERE id = $1', [id]);
    await invalidateCache('published_papers');
    await invalidateCache(`exam_meta:${id}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Papers CRUD
router.post('/api/papers', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.body.id || crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const d = {
      ...req.body,
      id,
      createdById: req.body.createdById || req.user.uid,
      createdBy: req.body.createdBy || req.user.name,
      createdByEmail: req.body.createdByEmail || req.user.email,
      createdAt: req.body.createdAt || new Date().toISOString()
    };
    await pool.query(
      `INSERT INTO public.papers (
         id, exam_id, title, set_name, subject, department, departments, semester, status,
         duration_minutes, passing_percentage, total_questions, question_count,
         is_visible, is_started, is_hidden, schedule_start, schedule_end, exam_otp,
         created_by, created_by_id, created_by_email, raw_data, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,NOW(),NOW())
       ON CONFLICT (id) DO UPDATE SET
         exam_id = EXCLUDED.exam_id, title = EXCLUDED.title, set_name = EXCLUDED.set_name,
         subject = EXCLUDED.subject, department = EXCLUDED.department, departments = EXCLUDED.departments,
         semester = EXCLUDED.semester, status = EXCLUDED.status, duration_minutes = EXCLUDED.duration_minutes,
         passing_percentage = EXCLUDED.passing_percentage, total_questions = EXCLUDED.total_questions,
         question_count = EXCLUDED.question_count, is_visible = EXCLUDED.is_visible,
         is_started = EXCLUDED.is_started, is_hidden = EXCLUDED.is_hidden,
         schedule_start = EXCLUDED.schedule_start, schedule_end = EXCLUDED.schedule_end,
         exam_otp = EXCLUDED.exam_otp, raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
      [
        id, d.examId || null, d.title || '', d.setName || null, d.subject || '',
        d.department || 'Unassigned', JSON.stringify(d.departments || (d.department ? [d.department] : [])),
        d.semester || 'N/A', d.status || 'draft',
        parseInt(d.durationMinutes, 10) || 45, Number(d.passingPercentage) || 40,
        parseInt(d.totalQuestions, 10) || 0, parseInt(d.questionCount || d.totalQuestions, 10) || 0,
        d.isVisible !== false, Boolean(d.isStarted), Boolean(d.isHidden),
        d.scheduleStart || null, d.scheduleEnd || null, d.examOtp || null,
        d.createdBy, d.createdById, d.createdByEmail, JSON.stringify(d)
      ]
    );
    await invalidateCache('published_papers');
    await invalidateCache(`paper_meta:${id}`);
    res.json({ success: true, paper: d });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/api/papers/:id', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.params.id;
    const u = req.body || {};
    await pool.query(
      `UPDATE public.papers SET
         exam_id = COALESCE($2, exam_id),
         title = COALESCE($3, title),
         set_name = COALESCE($4, set_name),
         subject = COALESCE($5, subject),
         department = COALESCE($6, department),
         departments = COALESCE($7, departments),
         semester = COALESCE($8, semester),
         status = COALESCE($9, status),
         duration_minutes = COALESCE($10, duration_minutes),
         passing_percentage = COALESCE($11, passing_percentage),
         total_questions = COALESCE($12, total_questions),
         question_count = COALESCE($13, question_count),
         is_visible = COALESCE($14, is_visible),
         is_started = COALESCE($15, is_started),
         is_hidden = COALESCE($16, is_hidden),
         schedule_start = COALESCE($17, schedule_start),
         schedule_end = COALESCE($18, schedule_end),
         exam_otp = COALESCE($19, exam_otp),
         raw_data = COALESCE(raw_data, '{}'::jsonb) || $20::jsonb,
         updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        u.examId ?? null, u.title ?? null, u.setName ?? null, u.subject ?? null, u.department ?? null,
        u.departments ? JSON.stringify(u.departments) : null,
        u.semester ?? null, u.status ?? null,
        u.durationMinutes !== undefined ? parseInt(u.durationMinutes, 10) : null,
        u.passingPercentage !== undefined ? Number(u.passingPercentage) : null,
        u.totalQuestions !== undefined ? parseInt(u.totalQuestions, 10) : null,
        u.questionCount !== undefined ? parseInt(u.questionCount, 10) : null,
        u.isVisible !== undefined ? Boolean(u.isVisible) : null,
        u.isStarted !== undefined ? Boolean(u.isStarted) : null,
        u.isHidden !== undefined ? Boolean(u.isHidden) : null,
        u.scheduleStart ?? null, u.scheduleEnd ?? null, u.examOtp ?? null,
        JSON.stringify(u)
      ]
    );
    await invalidateCache('published_papers');
    await invalidateCache(`paper_meta:${id}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/papers/:id', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.params.id;
    await pool.query('DELETE FROM public.questions WHERE paper_id = $1', [id]);
    await pool.query('DELETE FROM public.papers WHERE id = $1', [id]);
    await invalidateCache('published_papers');
    await invalidateCache(`paper_meta:${id}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8. Questions CRUD (supports ?paperId= filter or full list)
router.get('/api/questions', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const { paperId } = req.query;
    const qRes = paperId
      ? await pool.query('SELECT * FROM public.questions WHERE paper_id = $1 ORDER BY order_index ASC, id ASC', [paperId])
      : await pool.query('SELECT * FROM public.questions ORDER BY order_index ASC, created_at ASC');
    res.json({ questions: qRes.rows.map(mapQuestionRow) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/questions', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.body.id || crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const q = { ...req.body, id, createdAt: req.body.createdAt || new Date().toISOString() };
    await pool.query(
      `INSERT INTO public.questions (id, paper_id, question_text, question_image_url, options, correct_option_index, marks, subject, order_index, raw_data, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
       ON CONFLICT (id) DO UPDATE SET
         paper_id = EXCLUDED.paper_id, question_text = EXCLUDED.question_text,
         question_image_url = EXCLUDED.question_image_url, options = EXCLUDED.options,
         correct_option_index = EXCLUDED.correct_option_index, marks = EXCLUDED.marks,
         subject = EXCLUDED.subject, order_index = EXCLUDED.order_index, raw_data = EXCLUDED.raw_data`,
      [
        id, q.paperId || null, q.questionText || '', q.questionImageUrl || null,
        JSON.stringify(q.options || []),
        q.correctOptionIndex !== undefined ? parseInt(q.correctOptionIndex, 10) : null,
        Number(q.marks) > 0 ? Number(q.marks) : 1,
        q.subject || null, parseInt(q.order, 10) || 0, JSON.stringify(q)
      ]
    );
    if (q.paperId) await invalidateCache(`paper_questions:${q.paperId}`);
    res.json({ success: true, question: q });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/api/questions/:id', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.params.id;
    const u = req.body || {};
    const qRes = await pool.query(
      `UPDATE public.questions SET
         question_text = COALESCE($2, question_text),
         question_image_url = COALESCE($3, question_image_url),
         options = COALESCE($4, options),
         correct_option_index = COALESCE($5, correct_option_index),
         marks = COALESCE($6, marks),
         subject = COALESCE($7, subject),
         order_index = COALESCE($8, order_index),
         raw_data = COALESCE(raw_data, '{}'::jsonb) || $9::jsonb
       WHERE id = $1
       RETURNING paper_id`,
      [
        id,
        u.questionText ?? null,
        u.questionImageUrl ?? null,
        u.options ? JSON.stringify(u.options) : null,
        u.correctOptionIndex !== undefined ? parseInt(u.correctOptionIndex, 10) : null,
        u.marks !== undefined ? Number(u.marks) : null,
        u.subject ?? null,
        u.order !== undefined ? parseInt(u.order, 10) : null,
        JSON.stringify(u)
      ]
    );
    if (qRes.rows.length > 0 && qRes.rows[0].paper_id) {
      await invalidateCache(`paper_questions:${qRes.rows[0].paper_id}`);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/questions/:id', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const qRes = await pool.query('DELETE FROM public.questions WHERE id = $1 RETURNING paper_id', [req.params.id]);
    if (qRes.rows.length > 0 && qRes.rows[0].paper_id) {
      await invalidateCache(`paper_questions:${qRes.rows[0].paper_id}`);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9. Question Bank CRUD
router.get('/api/question-bank', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const resQb = await pool.query('SELECT * FROM public.question_bank ORDER BY created_at DESC');
    const items = resQb.rows.map(r => ({
      ...(r.raw_data || {}),
      id: r.id,
      subject: r.subject,
      department: r.department,
      semester: r.semester,
      questionText: r.question_text,
      options: r.options || [],
      correctOptionIndex: r.correct_option_index,
      marks: Number(r.marks) || 1,
      createdBy: r.created_by
    }));
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/question-bank', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    const id = req.body.id || crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const q = { ...req.body, id, createdBy: req.body.createdBy || req.user.name, createdAt: new Date().toISOString() };
    await pool.query(
      `INSERT INTO public.question_bank (id, subject, department, semester, question_text, options, correct_option_index, marks, created_by, raw_data, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
       ON CONFLICT (id) DO UPDATE SET
         subject = EXCLUDED.subject, department = EXCLUDED.department, semester = EXCLUDED.semester,
         question_text = EXCLUDED.question_text, options = EXCLUDED.options,
         correct_option_index = EXCLUDED.correct_option_index, marks = EXCLUDED.marks, raw_data = EXCLUDED.raw_data`,
      [
        id, q.subject || null, q.department || null, q.semester || null,
        q.questionText || '', JSON.stringify(q.options || []),
        q.correctOptionIndex !== undefined ? parseInt(q.correctOptionIndex, 10) : null,
        Number(q.marks) > 0 ? Number(q.marks) : 1, q.createdBy, JSON.stringify(q)
      ]
    );
    res.json({ success: true, item: q });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/question-bank/:id', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) return res.status(403).json({ error: 'Forbidden' });
  try {
    await pool.query('DELETE FROM public.question_bank WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 0.2 Public departments list (for Registration dropdown)
router.get('/api/departments', async (req, res) => {
  try {
    const dRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['departments']);
    const list = Array.isArray(dRes.rows[0]?.raw_data?.list) ? dRes.rows[0].raw_data.list : [];
    res.json({ list });
  } catch (err) {
    res.status(500).json({ list: [], error: err.message });
  }
});

// 0.3 Update current user's FCM token and/or emailVerified status
router.post('/api/me/fcm-token', verifyToken, async (req, res) => {
  try {
    const { fcmToken, emailVerified } = req.body || {};
    const patch = {};
    if (typeof fcmToken === 'string' && fcmToken.trim()) {
      patch.fcmToken = fcmToken.trim();
    }
    if (typeof emailVerified === 'boolean') {
      patch.emailVerified = emailVerified;
    }
    if (Object.keys(patch).length > 0) {
      await pool.query(
        `UPDATE public.users
         SET raw_data = COALESCE(raw_data, '{}'::jsonb) || $2::jsonb, updated_at = NOW()
         WHERE uid = $1`,
        [req.user.uid, JSON.stringify(patch)]
      );
      await invalidateCache(`user_profile:${req.user.uid}`);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 0.4 Student Lobby Bootstrap (replaces Firestore users, papers, exam_attempts, settings/config reads in Android MainScreen)
router.get('/api/student/lobby', verifyToken, async (req, res) => {
  try {
    const uid = req.user.uid;
    const [uRes, papersList, attRes, cfgRes] = await Promise.all([
      pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [uid]),
      getOrSetCache('published_papers', 30, async () => {
        const pRes = await pool.query("SELECT * FROM public.papers WHERE status = 'published'");
        return pRes.rows.map(mapPaperRow);
      }),
      pool.query('SELECT * FROM public.exam_attempts WHERE student_id = $1', [uid]),
      getOrSetCache('settings:config', 600, async () => {
        const cRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['config']);
        return cRes.rows.length > 0 ? cRes.rows[0].raw_data : {};
      })
    ]);

    let userObj;
    if (uRes.rows.length > 0) {
      userObj = mapUserRow(uRes.rows[0]);
    } else {
      const email = req.user.email || '';
      const fallbackName = req.user.name && req.user.name !== 'Student'
        ? req.user.name
        : (email ? email.split('@')[0] : 'Student');
      const domain = email.includes('@') ? email.split('@')[1] : '';
      userObj = {
        uid,
        name: fallbackName,
        email,
        role: 'student',
        department: 'Unassigned',
        semester: 'N/A',
        prnNumber: 'N/A',
        collegeDomain: domain
      };
      await pool.query(
        `INSERT INTO public.users (uid, name, email, role, college_domain, department, departments, semester, prn_number, raw_data, created_at, updated_at)
         VALUES ($1, $2, $3, 'student', $4, 'Unassigned', '["Unassigned"]'::jsonb, 'N/A', 'N/A', $5, NOW(), NOW())
         ON CONFLICT (uid) DO NOTHING`,
        [uid, fallbackName, email, domain, JSON.stringify(userObj)]
      );
      await invalidateCache(`user_profile:${uid}`);
    }

    const warningThreshold = Number(cfgRes?.warningThreshold) > 0 ? Number(cfgRes.warningThreshold) : 3;

    res.json({
      user: userObj,
      papers: papersList || [],
      attempts: attRes.rows.map(mapAttemptRow),
      warningThreshold
    });
  } catch (err) {
    console.error('Error in /api/student/lobby:', err);
    res.status(500).json({ error: err.message });
  }
});

// 0.5 Student Attempt Status (used for real-time Device Admin bypass polling)
router.get('/api/student/attempt-status', verifyToken, async (req, res) => {
  try {
    const paperId = String(req.query.paperId || '').trim();
    if (!paperId) return res.status(400).json({ error: 'paperId is required' });
    const attemptId = `${req.user.uid}_${paperId}`;
    const aRes = await pool.query('SELECT status, raw_data FROM public.exam_attempts WHERE id = $1 LIMIT 1', [attemptId]);
    if (aRes.rows.length === 0) {
      return res.json({ exists: false, deviceAdminBypass: false, status: 'unstarted' });
    }
    const row = aRes.rows[0];
    return res.json({
      exists: true,
      deviceAdminBypass: Boolean(row.raw_data?.deviceAdminBypass),
      status: row.status || 'started'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
