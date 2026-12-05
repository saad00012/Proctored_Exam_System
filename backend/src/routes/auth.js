const express = require('express');
const router = express.Router();
const { pool } = require('../pgDb');
const { verifyToken } = require('../middleware/auth');
const { getMaintenanceConfig } = require('../middleware/maintenance');
const { invalidateCache } = require('../redis');

// 1. Health Check
router.get('/health', async (req, res) => {
  let pgOk = false;
  try {
    await pool.query('SELECT 1');
    pgOk = true;
  } catch (_) {}
  res.json({
    status: pgOk ? 'healthy' : 'degraded',
    postgresConnected: pgOk,
    timestamp: new Date().toISOString()
  });
});

// 1.1 Public Maintenance Status Check
router.get('/maintenance-status', async (req, res) => {
  try {
    const config = await getMaintenanceConfig();
    res.json(config);
  } catch (err) {
    res.json({ enabled: false, message: 'Online' });
  }
});

// 2. Validate email domain, mobile, and PRN uniqueness before registration
router.post('/register-check', async (req, res) => {
  const maintenance = await getMaintenanceConfig();
  if (maintenance && maintenance.enabled) {
    return res.status(503).json({
      allowed: false,
      error: maintenance.message || 'System Maintenance: Student registration is temporarily paused during scheduled updates.',
      code: 'SYSTEM_MAINTENANCE'
    });
  }

  const { email, phoneNumber, prnNumber } = req.body;
  if (!email || !phoneNumber) {
    return res.status(400).json({ error: 'Email and phone number are required.' });
  }

  const domain = email.substring(email.lastIndexOf('@') + 1).trim().toLowerCase();

  try {
    const domRes = await pool.query(
      'SELECT is_active FROM public.allowed_domains WHERE LOWER(domain) = $1 LIMIT 1',
      [domain]
    );
    if (domRes.rows.length === 0 || domRes.rows[0].is_active === false) {
      return res.status(400).json({ allowed: false, error: `Email domain @${domain} is not whitelisted or is inactive.` });
    }

    if (prnNumber) {
      const cleanPrn = String(prnNumber).trim().toUpperCase();
      if (cleanPrn !== 'N/A' && cleanPrn.length > 0) {
        const prnRes = await pool.query(
          'SELECT uid FROM public.users WHERE UPPER(prn_number) = $1 LIMIT 1',
          [cleanPrn]
        );
        if (prnRes.rows.length > 0) {
          return res.status(400).json({
            allowed: false,
            error: `PRN ${cleanPrn} is already registered with another account. Please login or contact administration.`
          });
        }
      }
    }

    return res.json({ allowed: true, domain });
  } catch (error) {
    console.error('Error in /register-check:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// 3. Create/Update Profile (called after registration in Firebase Auth)
router.post('/create-profile', verifyToken, async (req, res) => {
  const { name, phoneNumber, role, department, semester, prnNumber } = req.body;
  if (!name) {
    return res.status(400).json({ error: 'Name is required.' });
  }

  const email = req.user.email || '';
  const uid = req.user.uid;
  const domain = email.substring(email.lastIndexOf('@') + 1);

  const isAdminAccount = role === 'superadmin' || role === 'admin' || email.toLowerCase().startsWith('admin');
  const isTeacherAccount = role === 'teacher' || role === 'faculty';
  const cleanPrn = isAdminAccount || isTeacherAccount ? 'N/A' : (prnNumber ? String(prnNumber).trim().toUpperCase() : 'N/A');

  if (cleanPrn !== 'N/A') {
    try {
      const dupRes = await pool.query(
        'SELECT uid, email FROM public.users WHERE UPPER(prn_number) = $1 AND uid <> $2 LIMIT 1',
        [cleanPrn, uid]
      );
      if (dupRes.rows.length > 0) {
        return res.status(400).json({
          error: `PRN ${cleanPrn} is already assigned to another account (${dupRes.rows[0].email}).`
        });
      }
    } catch (err) {
      console.warn('Could not verify PRN uniqueness in /create-profile:', err.message);
    }
  }

  const finalRole = isAdminAccount ? 'superadmin' : (isTeacherAccount ? 'teacher' : 'student');
  const finalDept = isAdminAccount ? 'Administration' : (department || 'Unassigned');
  const finalSem = isAdminAccount || isTeacherAccount ? 'N/A' : (semester || 'N/A');
  const userProfile = {
    uid,
    name,
    email,
    phoneNumber: phoneNumber || '',
    role: finalRole,
    collegeDomain: domain,
    department: finalDept,
    semester: finalSem,
    prnNumber: cleanPrn,
    createdAt: new Date().toISOString()
  };

  try {
    await pool.query(
      `INSERT INTO public.users (uid, name, email, phone_number, role, college_domain, department, departments, semester, prn_number, raw_data, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())
       ON CONFLICT (uid) DO UPDATE SET
         name = EXCLUDED.name,
         phone_number = EXCLUDED.phone_number,
         department = EXCLUDED.department,
         departments = EXCLUDED.departments,
         semester = EXCLUDED.semester,
         prn_number = EXCLUDED.prn_number,
         raw_data = EXCLUDED.raw_data,
         updated_at = NOW()`,
      [uid, name, email, phoneNumber || '', finalRole, domain, finalDept, JSON.stringify([finalDept]), finalSem, cleanPrn, JSON.stringify(userProfile)]
    );

    await invalidateCache(`user_profile:${uid}`);

    return res.json({
      message: 'Profile created successfully.',
      user: userProfile
    });
  } catch (error) {
    console.error('Error in /create-profile:', error);
    return res.status(500).json({ error: 'Failed to create user profile in database.' });
  }
});

module.exports = router;
