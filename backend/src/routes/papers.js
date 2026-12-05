const express = require('express');
const router = express.Router();
const { admin } = require('../firebase');
const { pool, mapPaperRow, mapExamRow } = require('../pgDb');
const { verifyToken } = require('../middleware/auth');
const { getOrSetCache, invalidateCache, publishLiveEvent } = require('../redis');

const parseScheduleDate = (dateStr) => {
  if (!dateStr) return null;
  let str = String(dateStr).trim();
  if (!str.includes('Z') && !str.includes('+') && !str.match(/-\d\d:\d\d$/) && !str.includes('GMT')) {
    str = str.replace(' ', 'T');
    if (str.length === 16) str += ':00';
    str += '+05:30';
  }
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
};

// Endpoint to list all published papers
router.get('/papers', verifyToken, async (req, res) => {
  try {
    const rawPublishedPapers = await getOrSetCache('published_papers', 30, async () => {
      const pRes = await pool.query("SELECT * FROM public.papers WHERE status = 'published'");
      return pRes.rows.map(mapPaperRow);
    }) || [];

    let papersList = [];
    rawPublishedPapers.forEach(data => {
      if (req.user.role === 'student') {
        const studentDept = req.user.department || '';
        const paperDepts = Array.isArray(data.departments) && data.departments.length > 0
          ? data.departments
          : (data.department ? [data.department] : ['All']);

        const deptMatches = studentDept === 'All' ||
                            data.department === 'All' ||
                            paperDepts.includes('All') ||
                            paperDepts.some(d => d.trim().toLowerCase() === studentDept.trim().toLowerCase()) ||
                            (data.department && data.department.trim().toLowerCase() === studentDept.trim().toLowerCase());
        if (!deptMatches) return;
      } else if (req.user.role === 'teacher') {
        if (req.user.department && req.user.department !== 'All') {
          const teacherDept = req.user.department;
          const paperDepts = Array.isArray(data.departments) && data.departments.length > 0
            ? data.departments
            : (data.department ? [data.department] : ['All']);
          const matches = data.department === teacherDept || paperDepts.includes(teacherDept) || data.createdById === req.user.uid;
          if (!matches) return;
        }
      }
      papersList.push(data);
    });

    if (req.user.role === 'student') {
      const now = new Date();
      papersList = papersList.filter(paper => {
        if (paper.status !== 'published') return false;
        if (paper.isVisible === false) return false;
        if (paper.isHidden === true) return false;
        if (!paper.isStarted) {
          const sStart = parseScheduleDate(paper.scheduleStart);
          const sEnd = parseScheduleDate(paper.scheduleEnd);
          if (sStart && now < sStart) return false;
          if (sEnd && now > sEnd) return false;
        }
        if (paper.semester && req.user.semester && String(paper.semester) !== String(req.user.semester)) return false;
        return true;
      });
    }

    res.json({ papers: papersList });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Start an exam session and send FCM to relevant students
router.patch('/papers/:id/start', verifyToken, async (req, res) => {
  try {
    if (req.user && req.user.role === 'student') {
      return res.status(403).json({ error: 'Forbidden: Students cannot start exam sessions.' });
    }

    const paperId = req.params.id;
    const { isExam, otp } = req.body;
    const sessionStartedAt = new Date().toISOString();

    let docData = null;

    if (isExam) {
      const exRes = await pool.query('SELECT * FROM public.exams WHERE id = $1 LIMIT 1', [paperId]);
      if (exRes.rows.length === 0) return res.status(404).json({ error: 'Exam not found' });
      docData = mapExamRow(exRes.rows[0]);

      await pool.query(
        `UPDATE public.exams
         SET is_started = true, exam_otp = $2, status = 'published', is_visible = true, is_hidden = false,
             raw_data = COALESCE(raw_data, '{}'::jsonb) || $3::jsonb, updated_at = NOW()
         WHERE id = $1`,
        [paperId, otp, JSON.stringify({ isStarted: true, examOtp: otp, sessionStartedAt, status: 'published', isVisible: true, isHidden: false })]
      );

      await pool.query(
        `UPDATE public.papers
         SET is_started = true, exam_otp = $2, status = 'published', is_visible = true, is_hidden = false,
             raw_data = COALESCE(raw_data, '{}'::jsonb) || $3::jsonb, updated_at = NOW()
         WHERE exam_id = $1`,
        [paperId, otp, JSON.stringify({ isStarted: true, examOtp: otp, sessionStartedAt, status: 'published', isVisible: true, isHidden: false })]
      );
    } else {
      const pRes = await pool.query('SELECT * FROM public.papers WHERE id = $1 LIMIT 1', [paperId]);
      if (pRes.rows.length === 0) return res.status(404).json({ error: 'Paper not found' });
      docData = mapPaperRow(pRes.rows[0]);

      await pool.query(
        `UPDATE public.papers
         SET is_started = true, exam_otp = $2, status = 'published', is_visible = true, is_hidden = false,
             raw_data = COALESCE(raw_data, '{}'::jsonb) || $3::jsonb, updated_at = NOW()
         WHERE id = $1`,
        [paperId, otp, JSON.stringify({ isStarted: true, examOtp: otp, sessionStartedAt, status: 'published', isVisible: true, isHidden: false })]
      );
    }

    await invalidateCache('published_papers');
    await invalidateCache(`paper_meta:${paperId}`);
    publishLiveEvent('paper_started', { id: paperId, isExam: Boolean(isExam), otp }).catch(() => {});

    // Send FCM notification to students of this department/semester
    try {
      if (admin && docData) {
        const params = [docData.department];
        let sql = `SELECT fcm_token FROM public.users WHERE role = 'student' AND department = $1 AND fcm_token IS NOT NULL AND fcm_token <> ''`;
        if (docData.semester && docData.semester !== 'All' && docData.semester !== 'N/A') {
          params.push(docData.semester);
          sql += ` AND semester = $2`;
        }
        const stRes = await pool.query(sql, params);
        const tokens = stRes.rows.map(r => r.fcm_token).filter(Boolean);

        if (tokens.length > 0) {
          for (let i = 0; i < tokens.length; i += 500) {
            const batch = tokens.slice(i, i + 500);
            await admin.messaging().sendEachForMulticast({
              tokens: batch,
              notification: {
                title: `📝 Exam Started: ${docData.subject || docData.title || docData.name}`,
                body: `Your ${docData.department} exam is now open. Enter the OTP from your teacher to begin.`
              },
              android: {
                priority: 'high',
                notification: { channelId: 'exam_alerts' }
              }
            });
          }
        }
      }
    } catch (fcmErr) {
      console.warn('FCM notification failed (non-critical):', fcmErr.message);
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
