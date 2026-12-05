const { admin, db } = require('../firebase');
const { getOrSetCache, invalidateCache } = require('../redis');
const { recordBackendOp } = require('./telemetry');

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

// Helper to check if a user has faculty/teacher/admin privileges
const isTeacherOrAdmin = (user) => {
  if (!user) return false;
  const role = (user.role || '').toLowerCase();
  const email = (user.email || '').toLowerCase();
  return (
    role === 'teacher' ||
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

const isAdminOrTeacher = isTeacherOrAdmin;

// Helper middleware for Firebase ID token verification with server-side domain verification
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid Authorization header.' });
  }

  const token = authHeader.split('Bearer ')[1];

  if (!admin || !db) {
    console.error('❌ Firebase not initialized. Cannot verify token.');
    return res.status(500).json({ error: 'Internal Server Error: Database not connected.' });
  }

  try {
    const decodedToken = await admin.auth().verifyIdToken(token);
    const email = decodedToken.email;
    if (!email) {
      return res.status(400).json({ error: 'Forbidden: Firebase token does not contain an email address.' });
    }

    const domain = email.substring(email.lastIndexOf('@') + 1);
    
    // Server-side Domain Whitelist re-validation (Cached for 1 hour to save 1 read per request)
    const domainData = await getOrSetCache(`allowed_domain:${domain}`, 3600, async () => {
      const domainDoc = await db.collection('allowed_domains').doc(domain).get();
      recordBackendOp(req, 'read', 'allowed_domains', 1).catch(() => {});
      return domainDoc.exists ? domainDoc.data() : { isActive: false };
    });

    if (!domainData || !domainData.isActive) {
      return res.status(403).json({ error: `Forbidden: Email domain @${domain} is not whitelisted or is inactive.` });
    }

    // Attach decoded user info
    req.user = decodedToken;
    
    // Fetch role & details from Firestore user profile (Cached for 5 minutes to avoid reads on every heartbeat/poll)
    const data = await getOrSetCache(`user_profile:${decodedToken.uid}`, 300, async () => {
      const userDoc = await db.collection('users').doc(decodedToken.uid).get();
      recordBackendOp(req, 'read', 'users', 1).catch(() => {});
      return userDoc.exists ? userDoc.data() : null;
    });

    if (data) {
      if (data.suspended) {
        return res.status(403).json({ error: 'Forbidden: Your account has been suspended by the administrator. Contact your exam coordinator.' });
      }
      const rawRole = (data.role || '').toLowerCase();
      req.user.role = (rawRole === 'teacher' || rawRole === 'admin' || rawRole === 'superadmin' || rawRole === 'faculty') 
        ? rawRole 
        : (data.role || 'student');
      req.user.name = data.name || decodedToken.name || (email ? email.split('@')[0] : 'User');
      req.user.department = data.department || 'Unassigned';
      req.user.semester = data.semester || 'N/A';
      req.user.prnNumber = data.prnNumber || 'N/A';

      // Auto-sync email verification status from token if updated
      if (decodedToken.email_verified && !data.emailVerified) {
        db.collection('users').doc(decodedToken.uid).update({ emailVerified: true }).catch(() => {});
      }
    } else {
      // Auto-heal: If user doc is missing in Firestore, resolve from Firebase Auth
      let resolvedName = decodedToken.name || (email ? email.split('@')[0] : 'User');
      try {
        const authRecord = await admin.auth().getUser(decodedToken.uid);
        if (authRecord.displayName) {
          resolvedName = authRecord.displayName;
        }
      } catch (e) {
        // fallback
      }

      const isSuperAdminEmail = email.toLowerCase() === 'school@dnyanshree.edu.in' || email.toLowerCase() === 'admin@dnyanshree.edu.in' || email.toLowerCase() === 'yash.chiplunkar@dnyanshree.edu.in';
      const isTeacherEmail = isSuperAdminEmail || email.toLowerCase().startsWith('admin') || email.toLowerCase().startsWith('teacher') || email.toLowerCase().includes('admin');
      const defaultRole = isSuperAdminEmail ? 'superadmin' : (isTeacherEmail ? 'teacher' : 'student');

      req.user.role = defaultRole;
      req.user.name = resolvedName;
      req.user.department = 'Unassigned';
      req.user.semester = 'N/A';
      req.user.prnNumber = 'N/A';

      // Heal user doc in Firestore in background using merge to protect concurrent writes
      db.collection('users').doc(decodedToken.uid).set({
        uid: decodedToken.uid,
        name: resolvedName,
        email: email,
        role: defaultRole,
        department: 'Unassigned',
        semester: 'N/A',
        prnNumber: 'N/A',
        collegeDomain: domain,
        emailVerified: !!decodedToken.email_verified,
        createdAt: new Date().toISOString()
      }, { merge: true }).catch(err => console.warn('Could not auto-heal user doc in Firestore:', err.message));
    }

    // Role-based System Maintenance Gate: If maintenance is ON, only Admins proceed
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
    const msg = String(error?.message || '');
    const isQuotaOrDbError =
      error?.code === 8 ||
      error?.code === 7 ||
      error?.code === 14 ||
      msg.includes('RESOURCE_EXHAUSTED') ||
      msg.includes('Quota exceeded') ||
      msg.includes('PERMISSION_DENIED') ||
      msg.includes('UNAVAILABLE') ||
      msg.includes('DEADLINE_EXCEEDED');

    if (isQuotaOrDbError) {
      console.error('❌ Firestore service unavailable during auth check:', msg);
      return res.status(503).json({
        error: 'Firebase Firestore quota exceeded or billing restricted. Please check Firebase Usage & Billing.'
      });
    }

    console.error('❌ Token verification failed:', msg);
    return res.status(403).json({ error: 'Forbidden: Invalid token.' });
  }
};

// Async route wrapper utility to prevent uncaught exceptions
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = {
  isAdmin,
  isTeacherOrAdmin,
  isAdminOrTeacher,
  verifyToken,
  asyncHandler
};
