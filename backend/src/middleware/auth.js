const { admin } = require('../firebase');
const { pool, mapUserRow } = require('../pgDb');
const { getOrSetCache } = require('../redis');

// Helper to check if a user has Admin/SuperAdmin privileges ONLY
const isAdmin = (user) => {
  if (!user) return false;
  const role = (user.role || '').toLowerCase();
  const email = (user.email || '').toLowerCase();
  return (
    role === 'admin' ||
    role === 'superadmin' ||
    (user.uid && user.uid.startsWith('mock-uid-admin')) ||
    email.startsWith('admin') ||
    email.includes('admin') ||
    email === 'school@dnyanshree.edu.in' ||
    email === 'yash.chiplunkar@dnyanshree.edu.in'
  );
};

// Helper to check if a user has faculty/teacher/hod/admin privileges
const isTeacherOrAdmin = (user) => {
  if (!user) return false;
  const role = (user.role || '').toLowerCase();
  const email = (user.email || '').toLowerCase();
  return (
    role === 'teacher' ||
    role === 'hod' ||
    role === 'admin' ||
    role === 'superadmin' ||
    role === 'faculty' ||
    (user.uid && (user.uid.startsWith('mock-uid-teacher') || user.uid.startsWith('mock-uid-admin'))) ||
    email.startsWith('admin') ||
    email.startsWith('teacher') ||
    email.includes('admin') ||
    email.includes('faculty') ||
    email === 'school@dnyanshree.edu.in' ||
    email === 'yash.chiplunkar@dnyanshree.edu.in'
  );
};

// Helper to check if a user has HOD or Admin privileges
const isHodOrAdmin = (user) => {
  if (!user) return false;
  const role = (user.role || '').toLowerCase();
  return role === 'hod' || isAdmin(user);
};

const isAdminOrTeacher = isTeacherOrAdmin;

// Helper middleware for Firebase ID token verification with PostgreSQL + Valkey domain & user resolution
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid Authorization header.' });
  }

  const token = authHeader.split('Bearer ')[1];

  if (!admin || !pool) {
    console.error('❌ Auth or PostgreSQL not initialized.');
    return res.status(500).json({ error: 'Internal Server Error: Auth or Database not connected.' });
  }

  try {
    const decodedToken = await admin.auth().verifyIdToken(token);
    const email = decodedToken.email;
    if (!email) {
      return res.status(400).json({ error: 'Forbidden: Firebase token does not contain an email address.' });
    }

    const domain = email.substring(email.lastIndexOf('@') + 1).toLowerCase();

    // Domain whitelist check (cached 1h in Valkey/memory)
    const domainData = await getOrSetCache(`allowed_domain:${domain}`, 3600, async () => {
      const domRes = await pool.query(
        'SELECT is_active, raw_data FROM public.allowed_domains WHERE LOWER(domain) = $1 LIMIT 1',
        [domain]
      );
      if (domRes.rows.length > 0) {
        return { isActive: domRes.rows[0].is_active !== false };
      }
      return { isActive: false };
    });

    if (!domainData || !domainData.isActive) {
      return res.status(403).json({ error: `Forbidden: Email domain @${domain} is not whitelisted or is inactive.` });
    }

    req.user = decodedToken;

    // Fetch role & details from PostgreSQL user profile (cached 5m in Valkey/memory)
    const data = await getOrSetCache(`user_profile:${decodedToken.uid}`, 300, async () => {
      const uRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [decodedToken.uid]);
      return uRes.rows.length > 0 ? mapUserRow(uRes.rows[0]) : null;
    });

    if (data) {
      if (data.suspended) {
        return res.status(403).json({ error: 'Forbidden: Your account has been suspended by the administrator. Contact your exam coordinator.' });
      }
      const rawRole = (data.role || '').toLowerCase();
      req.user.role = (rawRole === 'teacher' || rawRole === 'hod' || rawRole === 'admin' || rawRole === 'superadmin' || rawRole === 'faculty')
        ? rawRole
        : (data.role || 'student');
      req.user.name = data.name || decodedToken.name || (email ? email.split('@')[0] : 'User');
      req.user.department = data.department || 'Unassigned';
      req.user.semester = data.semester || 'N/A';
      req.user.prnNumber = data.prnNumber || 'N/A';

      if (decodedToken.email_verified && !data.emailVerified) {
        pool.query('UPDATE public.users SET email_verified = true, updated_at = NOW() WHERE uid = $1', [decodedToken.uid]).catch(() => {});
      }
    } else {
      // Auto-heal: create user profile in PostgreSQL from Firebase Auth token
      let resolvedName = decodedToken.name || (email ? email.split('@')[0] : 'User');
      try {
        const authRecord = await admin.auth().getUser(decodedToken.uid);
        if (authRecord.displayName) resolvedName = authRecord.displayName;
      } catch (_) {}

      const emailLow = email.toLowerCase();
      const isSuperAdminEmail = emailLow === 'school@dnyanshree.edu.in' || emailLow === 'admin@dnyanshree.edu.in' || emailLow === 'yash.chiplunkar@dnyanshree.edu.in';
      const isTeacherEmail = isSuperAdminEmail || emailLow.startsWith('admin') || emailLow.startsWith('teacher') || emailLow.includes('admin');
      const defaultRole = isSuperAdminEmail ? 'superadmin' : (isTeacherEmail ? 'teacher' : 'student');

      req.user.role = defaultRole;
      req.user.name = resolvedName;
      req.user.department = 'Unassigned';
      req.user.semester = 'N/A';
      req.user.prnNumber = 'N/A';

      const newProfile = {
        uid: decodedToken.uid,
        name: resolvedName,
        email,
        role: defaultRole,
        department: 'Unassigned',
        semester: 'N/A',
        prnNumber: 'N/A',
        collegeDomain: domain,
        emailVerified: !!decodedToken.email_verified,
        createdAt: new Date().toISOString()
      };

      pool.query(
        `INSERT INTO public.users (uid, name, email, role, department, departments, semester, prn_number, college_domain, email_verified, raw_data, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'Unassigned', '["Unassigned"]'::jsonb, 'N/A', 'N/A', $5, $6, $7, NOW(), NOW())
         ON CONFLICT (uid) DO NOTHING`,
        [decodedToken.uid, resolvedName, email, defaultRole, domain, !!decodedToken.email_verified, JSON.stringify(newProfile)]
      ).catch(err => console.warn('Could not auto-heal user in PostgreSQL:', err.message));
    }

    // Role-based System Maintenance Gate
    const { getMaintenanceConfig } = require('./maintenance');
    const maintenance = await getMaintenanceConfig();
    if (maintenance && maintenance.enabled && !isAdmin(req.user)) {
      return res.status(503).json({
        error: maintenance.message || 'System Maintenance: The exam portal is undergoing maintenance. Access is temporarily restricted to administrators.',
        code: 'SYSTEM_MAINTENANCE',
        maintenance: {
          enabled: true,
          message: maintenance.message,
          estimatedEndTime: maintenance.estimatedEndTime
        }
      });
    }

    next();
  } catch (error) {
    console.error('❌ Token verification failed:', error.message);
    return res.status(403).json({ error: 'Forbidden: Invalid token.' });
  }
};

module.exports = {
  verifyToken,
  isAdmin,
  isTeacherOrAdmin,
  isAdminOrTeacher,
  isHodOrAdmin
};
