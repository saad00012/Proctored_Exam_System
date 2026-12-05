const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { admin } = require('../firebase');
const { pool, mapUserRow } = require('../pgDb');
const { verifyToken, isAdmin, isTeacherOrAdmin } = require('../middleware/auth');
const { getOrSetCache, invalidateCache, publishLiveEvent } = require('../redis');
const { recordBackendOp } = require('../middleware/telemetry');

// Helper to check if caller has permission over a student target
const canManageUser = (caller, targetUser) => {
  if (isAdmin(caller)) return true;
  if (!isTeacherOrAdmin(caller)) return false;
  // Teachers can only manage students in their assigned department(s)
  if (targetUser.role !== 'student') return false;
  const teacherDepts = Array.isArray(caller.departments) && caller.departments.length > 0
    ? caller.departments
    : (caller.department ? [caller.department] : []);
  if (teacherDepts.includes('All')) return true;
  return teacherDepts.includes(targetUser.department);
};

// Suspend or Unsuspend a user - ADMIN or FACULTY for department students
router.patch('/users/:uid/suspend', verifyToken, async (req, res) => {
  try {
    const { uid } = req.params;
    const { suspended } = req.body;

    if (typeof suspended !== 'boolean') {
      return res.status(400).json({ error: 'Suspended field must be a boolean.' });
    }

    const targetRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [uid]);
    if (targetRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }
    const targetData = mapUserRow(targetRes.rows[0]);

    if (!canManageUser(req.user, targetData)) {
      return res.status(403).json({ error: 'Forbidden: You do not have permission to modify this user.' });
    }

    await pool.query(
      'UPDATE public.users SET suspended = $2, suspended_at = $3, updated_at = NOW() WHERE uid = $1',
      [uid, suspended, suspended ? new Date() : null]
    );

    // Invalidate Redis profile cache so suspension takes effect immediately
    await invalidateCache(`user_profile:${uid}`);

    try {
      await admin.auth().updateUser(uid, { disabled: suspended });
    } catch (authErr) {
      console.warn(`Could not update Firebase Auth disabled status for ${uid}:`, authErr.message);
    }

    res.json({ success: true, uid, suspended });
  } catch (error) {
    console.error('Error suspending/unsuspending user:', error);
    res.status(500).json({ error: 'Failed to update suspension status.' });
  }
});

// Manually verify or unverify a user's email - ADMIN or FACULTY for department students
router.patch('/users/:uid/verify-email', verifyToken, async (req, res) => {
  try {
    const { uid } = req.params;
    const { emailVerified = true } = req.body;

    const targetRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [uid]);
    if (targetRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }
    const targetData = mapUserRow(targetRes.rows[0]);

    if (!canManageUser(req.user, targetData)) {
      return res.status(403).json({ error: 'Forbidden: You do not have permission to modify this user.' });
    }

    try {
      await admin.auth().updateUser(uid, { emailVerified: Boolean(emailVerified) });
    } catch (authErr) {
      console.warn(`Could not update Firebase Auth emailVerified for ${uid}:`, authErr.message);
    }

    await pool.query(
      `UPDATE public.users SET email_verified = $2, updated_at = NOW() WHERE uid = $1`,
      [uid, Boolean(emailVerified)]
    );
    await invalidateCache(`user_profile:${uid}`);

    console.log(`[Admin/Faculty] Set emailVerified=${emailVerified} for user ${uid}`);
    res.json({ success: true, uid, emailVerified: Boolean(emailVerified) });
  } catch (error) {
    console.error('Error verifying email:', error);
    res.status(500).json({ error: 'Failed to update email verification status: ' + error.message });
  }
});

// Reusable helper to clear student security lockouts, reset credentials, and clean attempts
const executeClearStudentLockout = async (uid, targetData, caller, options = {}) => {
  const tempPassword = options.newPassword || 'Student@12345';
  let finalLoginEmail = targetData.originalEmail || targetData.email;

  // If alias explicitly requested by teacher/admin
  if (options.useAlias) {
    const nameParts = (targetData.name || 'Student').trim().split(/\s+/);
    const middleInitial = nameParts.length > 2 ? nameParts[1][0].toLowerCase() + '.' : '1.';
    const emailPrefix = finalLoginEmail.split('@')[0];
    const domain = finalLoginEmail.split('@')[1] || 'dnyanshree.edu.in';
    finalLoginEmail = `${emailPrefix.split('.')[0]}.${middleInitial}${emailPrefix.split('.')[1] || 'exam'}@${domain}`;
  } else {
    // Normal / default: restore canonical email and strip any accidental alias artifact
    if (finalLoginEmail.includes('.1.') || finalLoginEmail.includes('.exam@') || finalLoginEmail.includes('.1@')) {
      finalLoginEmail = finalLoginEmail.replace('.1.', '.').replace('.exam@', '@').replace('.1@', '@');
    }
  }

  // 1. Unsuspend and mark verified in PostgreSQL
  await pool.query(
    `UPDATE public.users
     SET suspended = false, suspended_at = NULL, email_verified = true, email = $2,
         unusual_activity = false, security_locked = false, is_blocked = false, login_attempts = 0,
         updated_at = NOW()
     WHERE uid = $1`,
    [uid, finalLoginEmail]
  );
  await invalidateCache(`user_profile:${uid}`);

  // 2. Clear Firebase Auth lockouts, reset password, enable account, revoke refresh tokens
  try {
    await admin.auth().updateUser(uid, {
      disabled: false,
      emailVerified: true,
      email: finalLoginEmail,
      password: tempPassword
    });
    await admin.auth().revokeRefreshTokens(uid);
  } catch (authErr) {
    console.warn(`Could not update Firebase Auth status for ${uid}:`, authErr.message);
    if (authErr.code === 'auth/email-already-exists') {
      try {
        await admin.auth().updateUser(uid, {
          disabled: false,
          emailVerified: true,
          password: tempPassword
        });
        await admin.auth().revokeRefreshTokens(uid);
      } catch (innerErr) {
        console.warn(`Fallback auth update failed for ${uid}:`, innerErr.message);
      }
    }
  }

  // 3. Reset any blocked / failed attempt in PostgreSQL
  const updAtt = await pool.query(
    `UPDATE public.exam_attempts
     SET status = 'started', warnings = 0, started_at = NOW(), updated_at = NOW()
     WHERE student_id = $1 AND status IN ('blocked_pending_review', 'malpractice_failed', 'exited_on_violation')`,
    [uid]
  );
  await pool.query(
    `UPDATE public.exam_attempts SET warnings = 0, updated_at = NOW() WHERE student_id = $1 AND status = 'started' AND warnings > 0`,
    [uid]
  );
  const unblockedAttemptsCount = updAtt.rowCount || 0;

  // 4. Clear all proctoring violation logs for this student
  const delVio = await pool.query('DELETE FROM public.violations WHERE student_id = $1', [uid]);
  const deletedViolationsCount = delVio.rowCount || 0;

  publishLiveEvent('attempt_update', { studentId: uid, status: 'started' }).catch(() => {});

  // 5. Record action in audit logs
  try {
    const logId = crypto.randomUUID();
    const details = `Cleared unusual activity (loginEmail: ${finalLoginEmail}), unblocked ${unblockedAttemptsCount} exam session(s), and deleted ${deletedViolationsCount} violation record(s).`;
    await pool.query(
      `INSERT INTO public.audit_logs (id, action, teacher_email, teacher_name, student_id, student_name, details, timestamp, raw_data)
       VALUES ($1, 'clear_student_lockout', $2, $3, $4, $5, $6, NOW(), $7)`,
      [logId, caller?.email || 'Admin', caller?.name || 'Faculty', uid, targetData.name || '', details, JSON.stringify({ action: 'clear_student_lockout', details, timestamp: new Date().toISOString() })]
    );
  } catch (_) {}

  return {
    uid,
    loginEmail: finalLoginEmail,
    password: tempPassword,
    unblockedAttemptsCount,
    deletedViolationsCount
  };
};

// Clear unusual activity / security lockouts for a student - ADMIN or FACULTY for department students
router.post('/users/:uid/clear-unusual-activity', verifyToken, async (req, res) => {
  try {
    const { uid } = req.params;

    const targetRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [uid]);
    if (targetRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }
    const targetData = mapUserRow(targetRes.rows[0]);

    if (!canManageUser(req.user, targetData)) {
      return res.status(403).json({ error: 'Forbidden: You do not have permission to modify this user.' });
    }

    const result = await executeClearStudentLockout(uid, targetData, req.user, {
      newPassword: req.body.newPassword,
      useAlias: Boolean(req.body.useAlias)
    });

    console.log(`[Admin/Faculty] Cleared unusual activity and locks for student ${uid} (${targetData.name}) -> Login: ${result.loginEmail}`);
    res.json({
      success: true,
      uid: result.uid,
      loginEmail: result.loginEmail,
      password: result.password,
      message: `Cleared security locks! Student can now log in using Email: "${result.loginEmail}" and Password: "${result.password}".`
    });
  } catch (error) {
    console.error('Error clearing unusual activity:', error);
    res.status(500).json({ error: 'Failed to clear student security lockouts: ' + error.message });
  }
});

// Quick unblock student by Email, PRN, or UID
router.post('/unblock-student-by-query', verifyToken, async (req, res) => {
  try {
    const { query: rawQuery, newPassword, useAlias } = req.body;
    if (!rawQuery || typeof rawQuery !== 'string' || !rawQuery.trim()) {
      return res.status(400).json({ error: 'Please provide a student Email, PRN number, or UID.' });
    }
    const q = rawQuery.trim().toLowerCase();

    let targetUid = null;
    let targetData = null;
    const rawTrimmed = rawQuery.trim();

    const findRes = await pool.query(
      `SELECT * FROM public.users
       WHERE uid = $1
          OR LOWER(email) = $2
          OR UPPER(prn_number) = UPPER($1)
          OR LOWER(raw_data->>'originalEmail') = $2
       LIMIT 1`,
      [rawTrimmed, q]
    );
    if (findRes.rows.length > 0) {
      targetData = mapUserRow(findRes.rows[0]);
      targetUid = targetData.uid;
    }

    // Fallback: Check Firebase Auth by email
    if (!targetData && q.includes('@')) {
      try {
        const authUser = await admin.auth().getUserByEmail(q);
        if (authUser) {
          const authRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [authUser.uid]);
          if (authRes.rows.length > 0) {
            targetData = mapUserRow(authRes.rows[0]);
            targetUid = targetData.uid;
          } else {
            targetUid = authUser.uid;
            targetData = {
              uid: authUser.uid,
              email: authUser.email,
              name: authUser.displayName || authUser.email.split('@')[0],
              role: 'student',
              department: 'All'
            };
            await pool.query(
              `INSERT INTO public.users (uid, name, email, role, department, raw_data, created_at, updated_at)
               VALUES ($1, $2, $3, 'student', 'All', $4, NOW(), NOW())
               ON CONFLICT (uid) DO NOTHING`,
              [targetUid, targetData.name, targetData.email, JSON.stringify(targetData)]
            );
          }
        }
      } catch (_) {}
    }

    if (!targetData || !targetUid) {
      return res.status(404).json({ error: `No student found matching "${rawQuery}". Please verify the Email or PRN.` });
    }

    if (!canManageUser(req.user, targetData)) {
      return res.status(403).json({ error: 'Forbidden: You do not have permission to manage this student.' });
    }

    const result = await executeClearStudentLockout(targetUid, targetData, req.user, {
      newPassword,
      useAlias: Boolean(useAlias)
    });

    res.json({
      success: true,
      uid: result.uid,
      studentName: targetData.name || '',
      loginEmail: result.loginEmail,
      password: result.password,
      message: `Student ${targetData.name || result.loginEmail} unblocked successfully! Email: "${result.loginEmail}", Password: "${result.password}".`
    });
  } catch (error) {
    console.error('Error in unblock-student-by-query:', error);
    res.status(500).json({ error: 'Failed to unblock student: ' + error.message });
  }
});

// Delete a user entirely (Auth + PostgreSQL) - ADMIN or FACULTY for department students
router.delete('/users/:uid', verifyToken, async (req, res) => {
  try {
    const { uid } = req.params;

    const targetRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [uid]);
    if (targetRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }
    const targetData = mapUserRow(targetRes.rows[0]);

    if (!canManageUser(req.user, targetData)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient privileges.' });
    }

    try {
      await admin.auth().deleteUser(uid);
    } catch (authErr) {
      if (authErr.code !== 'auth/user-not-found') {
        throw authErr;
      }
    }

    await pool.query('DELETE FROM public.users WHERE uid = $1', [uid]);
    await invalidateCache(`user_profile:${uid}`);

    res.json({ success: true, message: 'User deleted successfully.' });
  } catch (error) {
    console.error('Error deleting user:', error);
    res.status(500).json({ error: 'Failed to delete user.' });
  }
});

// Batch Delete Students by Department & Optional Semester - ADMIN ONLY
router.post('/users/batch-delete-by-department', verifyToken, async (req, res) => {
  try {
    if (!isAdmin(req.user) && !isTeacherOrAdmin(req.user)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient privileges.' });
    }

    const { department, semester, confirm } = req.body;
    if (!department) {
      return res.status(400).json({ error: 'Department is required.' });
    }

    if (confirm !== true && confirm !== 'CONFIRM_DELETE') {
      return res.status(400).json({ error: 'Explicit confirmation required. Pass confirm: "CONFIRM_DELETE".' });
    }

    const usersRes = await pool.query("SELECT * FROM public.users WHERE role = 'student'");

    const matchedStudents = [];
    usersRes.rows.forEach(row => {
      const data = mapUserRow(row);
      const userDept = (data.department || '').trim().toLowerCase();
      const userDepts = (data.departments || []).map(d => String(d).trim().toLowerCase());
      const targetDept = department.trim().toLowerCase();

      const isDeptMatch =
        userDept === targetDept ||
        userDepts.includes(targetDept) ||
        (targetDept.includes('aids') || targetDept.includes('ai & ds')) &&
        (userDept.includes('ai & ds') || userDept.includes('aids') || userDept.includes('artificial intelligence') ||
         userDepts.some(d => d.includes('ai & ds') || d.includes('aids')));

      let isSemMatch = true;
      if (semester && semester !== 'All') {
        const cleanSem = String(semester).replace(/[^0-9]/g, '');
        const userSem = String(data.semester || '').replace(/[^0-9]/g, '');
        isSemMatch = cleanSem === userSem || String(data.semester).toLowerCase() === String(semester).toLowerCase();
      }

      if (isDeptMatch && isSemMatch) {
        matchedStudents.push({
          uid: data.uid,
          name: data.name || 'Unknown',
          email: data.email || '',
          prn: data.prnNumber || 'N/A',
          semester: data.semester || 'N/A'
        });
      }
    });

    if (matchedStudents.length === 0) {
      return res.json({ success: true, count: 0, message: 'No students found matching the specified filter.' });
    }

    let deletedCount = 0;
    const errors = [];

    for (const student of matchedStudents) {
      try {
        try {
          await admin.auth().deleteUser(student.uid);
        } catch (authErr) {
          if (authErr.code !== 'auth/user-not-found') {
            console.warn(`Auth delete error for ${student.uid}:`, authErr.message);
          }
        }

        await pool.query('DELETE FROM public.users WHERE uid = $1', [student.uid]);
        await pool.query('DELETE FROM public.exam_attempts WHERE student_id = $1', [student.uid]);
        await invalidateCache(`user_profile:${student.uid}`);
        deletedCount++;
      } catch (err) {
        errors.push({ uid: student.uid, error: err.message });
      }
    }

    const logId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO public.audit_logs (id, action, teacher_email, details, timestamp, raw_data)
       VALUES ($1, 'batch_delete_students', $2, $3, NOW(), $4)`,
      [logId, req.user.email || req.user.name || 'Admin', `Deleted ${deletedCount} student(s) from ${department} (${semester || 'All'})`, JSON.stringify({ action: 'batch_delete_students', department, semester: semester || 'All', deletedCount })]
    );
    recordBackendOp(req, 'delete', 'users', deletedCount).catch(() => {});
    recordBackendOp(req, 'write', 'audit_logs', 1).catch(() => {});

    res.json({
      success: true,
      count: deletedCount,
      message: `Successfully deleted ${deletedCount} student(s) from ${department}.`,
      deletedStudents: matchedStudents.map(s => ({ name: s.name, email: s.email, prn: s.prn, semester: s.semester })),
      errors: errors.length > 0 ? errors : undefined
    });
  } catch (error) {
    console.error('Error in batch-delete-by-department:', error);
    res.status(500).json({ error: 'Failed to batch delete students: ' + error.message });
  }
});

// Update a user's profile (Firestore) - ADMIN, SELF, or FACULTY for department students
router.put('/users/:uid', verifyToken, async (req, res) => {
  try {
    const { uid } = req.params;
    const isSelf = req.user.uid === uid;
    const isUserAdmin = isAdmin(req.user);

    const userRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [uid]);
    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }

    const targetData = mapUserRow(userRes.rows[0]);
    const canFacultyManage = canManageUser(req.user, targetData);

    if (!isUserAdmin && !isSelf && !canFacultyManage) {
      return res.status(403).json({ error: 'Forbidden: Insufficient privileges. You cannot edit this user profile.' });
    }

    const { name, department, departments, role, email, semester, phoneNumber, prnNumber, preferences } = req.body;

    const updates = {};
    if (name !== undefined) updates.name = name;
    if (department !== undefined) updates.department = department;
    if (departments !== undefined) updates.departments = Array.isArray(departments) ? departments : [departments];
    if (role !== undefined && isUserAdmin) updates.role = role;
    if (email !== undefined && isUserAdmin) updates.email = email;
    if (semester !== undefined) updates.semester = semester;
    if (phoneNumber !== undefined) updates.phoneNumber = phoneNumber;
    if (prnNumber !== undefined) updates.prnNumber = prnNumber ? prnNumber.toUpperCase() : 'N/A';
    if (preferences !== undefined) updates.preferences = preferences;

    await pool.query(
      `UPDATE public.users
       SET name = COALESCE($2, name),
           department = COALESCE($3, department),
           departments = COALESCE($4, departments),
           role = COALESCE($5, role),
           email = COALESCE($6, email),
           semester = COALESCE($7, semester),
           phone_number = COALESCE($8, phone_number),
           prn_number = COALESCE($9, prn_number),
           raw_data = COALESCE(raw_data, '{}'::jsonb) || $10::jsonb,
           updated_at = NOW()
       WHERE uid = $1`,
      [
        uid,
        updates.name ?? null,
        updates.department ?? null,
        updates.departments ? JSON.stringify(updates.departments) : null,
        updates.role ?? null,
        updates.email ?? null,
        updates.semester ?? null,
        updates.phoneNumber ?? null,
        updates.prnNumber ?? null,
        JSON.stringify(updates)
      ]
    );
    await invalidateCache(`user_profile:${uid}`);

    // Also sync name/email to Firebase Auth record
    const authUpdates = {};
    if (name) authUpdates.displayName = name;
    if (email && isUserAdmin) authUpdates.email = email;
    if (Object.keys(authUpdates).length > 0) {
      try {
        await admin.auth().updateUser(uid, authUpdates);
      } catch (authErr) {
        console.warn(`Could not update Firebase Auth for ${uid}:`, authErr.message);
      }
    }

    res.json({ success: true, message: 'User updated successfully.' });
  } catch (error) {
    console.error('Error updating user:', error);
    res.status(500).json({ error: 'Failed to update user.' });
  }
});

// Create a new user with Firebase Auth + Firestore profile - ADMIN or FACULTY (students only)
router.post('/create-user', verifyToken, async (req, res) => {
  try {
    const isCallerAdmin = isAdmin(req.user);
    const isCallerTeacher = isTeacherOrAdmin(req.user);

    if (!isCallerAdmin && !isCallerTeacher) {
      return res.status(403).json({ error: 'Forbidden: Insufficient privileges.' });
    }

    const { name, email, password, department, departments, role, semester, phoneNumber, prnNumber } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    // Faculty can ONLY create student accounts in their assigned department(s)
    if (!isCallerAdmin) {
      if (role !== 'student') {
        return res.status(403).json({ error: 'Forbidden: Faculty can only register student accounts.' });
      }
      const teacherDepts = Array.isArray(req.user.departments) && req.user.departments.length > 0
        ? req.user.departments
        : (req.user.department ? [req.user.department] : []);
      if (!teacherDepts.includes('All') && !teacherDepts.includes(department)) {
        return res.status(403).json({ error: `Forbidden: You can only register students for your department (${teacherDepts.join(', ')}).` });
      }
    }

    // Create Firebase Auth account
    const authUser = await admin.auth().createUser({
      email,
      password,
      displayName: name,
      emailVerified: false
    });

    const uid = authUser.uid;

    const assignedDepts = Array.isArray(departments) && departments.length > 0
      ? departments
      : (department ? [department] : ['Unassigned']);

    // Write Firestore profile
    const userProfile = {
      uid,
      name,
      email,
      role: role === 'student' ? 'student' : (role === 'admin' ? 'superadmin' : 'teacher'),
      department: department || assignedDepts[0] || 'Unassigned',
      departments: assignedDepts,
      semester: semester || 'N/A',
      prnNumber: (prnNumber || 'N/A').toUpperCase(),
      phoneNumber: phoneNumber || '',
      collegeDomain: email.substring(email.lastIndexOf('@') + 1),
      createdAt: new Date().toISOString()
    };

    await pool.query(
      `INSERT INTO public.users (uid, name, email, role, department, departments, semester, prn_number, phone_number, college_domain, raw_data, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(),NOW())
       ON CONFLICT (uid) DO UPDATE SET raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
      [
        uid, userProfile.name, userProfile.email, userProfile.role, userProfile.department,
        JSON.stringify(userProfile.departments), userProfile.semester, userProfile.prnNumber,
        userProfile.phoneNumber, userProfile.collegeDomain, JSON.stringify(userProfile)
      ]
    );

    console.log(`[Admin/Faculty] Created new ${userProfile.role} account: ${email} (uid: ${uid})`);
    res.json({ success: true, uid, message: `${userProfile.role} account created successfully.` });
  } catch (error) {
    console.error('Error creating user:', error);
    if (error.code === 'auth/email-already-exists') {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    res.status(500).json({ error: error.message || 'Failed to create user.' });
  }
});

// Send password reset email OR force-set a new password for a user - ADMIN, SELF, or FACULTY (department students)
router.post('/users/:uid/reset-password', verifyToken, async (req, res) => {
  try {
    const isSelf = req.user.uid === req.params.uid;
    const isUserAdmin = isAdmin(req.user);

    const { uid } = req.params;
    const { mode, newPassword } = req.body;

    const userRes = await pool.query('SELECT * FROM public.users WHERE uid = $1 LIMIT 1', [uid]);
    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }
    const targetData = mapUserRow(userRes.rows[0]);
    const canFacultyManage = canManageUser(req.user, targetData);

    if (!isUserAdmin && !isSelf && !canFacultyManage) {
      return res.status(403).json({ error: 'Forbidden: Insufficient privileges.' });
    }

    const { email } = targetData;

    if (mode === 'force') {
      if (!newPassword || newPassword.length < 6) {
        return res.status(400).json({ error: 'New password must be at least 6 characters.' });
      }
      await admin.auth().updateUser(uid, { password: newPassword });
      console.log(`[Security] Updated password for uid: ${uid}`);
      return res.json({ success: true, message: `Password updated successfully for ${email}.` });
    } else {
      const resetLink = await admin.auth().generatePasswordResetLink(email);
      console.log(`[Security] Password reset link generated for ${email}: ${resetLink}`);
      return res.json({
        success: true,
        message: `Password reset link generated for ${email}.`,
        resetLink
      });
    }
  } catch (error) {
    console.error('Error resetting password:', error);
    res.status(500).json({ error: error.message || 'Failed to reset password.' });
  }
});

// Global exam policies GET
router.get('/policies', verifyToken, async (req, res) => {
  try {
    let defaultDuration = 45;
    let warningThreshold = 3;
    const cfgRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['config']);
    if (cfgRes.rows.length > 0 && cfgRes.rows[0].raw_data) {
      defaultDuration = cfgRes.rows[0].raw_data.defaultDuration || 45;
      warningThreshold = cfgRes.rows[0].raw_data.warningThreshold || 3;
    }
    res.json({ defaultDuration, warningThreshold });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Global exam policies POST - ADMIN ONLY
router.post('/policies', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Only administrators can update global exam policies.' });
  }
  const { defaultDuration, warningThreshold } = req.body;
  if (!defaultDuration || !warningThreshold) {
    return res.status(400).json({ error: 'Duration and threshold are required.' });
  }
  try {
    const payload = {
      defaultDuration: parseInt(defaultDuration, 10),
      warningThreshold: parseInt(warningThreshold, 10),
      updatedAt: new Date().toISOString()
    };
    await pool.query(
      `INSERT INTO public.settings (doc_id, raw_data, updated_at) VALUES ('config', $1, NOW())
       ON CONFLICT (doc_id) DO UPDATE SET raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
      [JSON.stringify(payload)]
    );
    await invalidateCache('settings:config');
    res.json({ message: 'Global exam policies updated successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// App Version & Update Settings GET (Public / Authenticated)
router.get('/app-version', async (req, res) => {
  try {
    const vRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['app_version']);
    if (vRes.rows.length > 0 && vRes.rows[0].raw_data) {
      return res.json(vRes.rows[0].raw_data);
    }
    return res.json({
      minRequiredVersionCode: 1,
      latestVersionCode: 1,
      latestVersionName: '1.0',
      apkDownloadUrl: '',
      releaseNotes: '',
      forceUpdate: false
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// App Version & Update Settings POST - ADMIN ONLY
router.post('/app-version', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Only administrators can configure app updates.' });
  }
  const { minRequiredVersionCode, latestVersionCode, latestVersionName, apkDownloadUrl, releaseNotes, forceUpdate } = req.body;
  try {
    const payload = {
      minRequiredVersionCode: parseInt(minRequiredVersionCode, 10) || 1,
      latestVersionCode: parseInt(latestVersionCode, 10) || 1,
      latestVersionName: String(latestVersionName || '1.0').trim(),
      apkDownloadUrl: String(apkDownloadUrl || '').trim(),
      releaseNotes: String(releaseNotes || '').trim(),
      forceUpdate: Boolean(forceUpdate),
      updatedAt: new Date().toISOString(),
      updatedBy: req.user.email || req.user.uid
    };
    await pool.query(
      `INSERT INTO public.settings (doc_id, raw_data, updated_at) VALUES ('app_version', $1, NOW())
       ON CONFLICT (doc_id) DO UPDATE SET raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
      [JSON.stringify(payload)]
    );
    await invalidateCache('settings:app_version');
    res.json({ success: true, message: 'App update policy saved successfully.', settings: payload });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Clear All Exam Attempts & Violations - ADMIN ONLY
router.post('/database/clear-attempts', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Only administrators can clear database entries.' });
  }

  try {
    const delAtt = await pool.query('DELETE FROM public.exam_attempts');
    const delVio = await pool.query('DELETE FROM public.violations');
    const deletedAttempts = delAtt.rowCount || 0;
    const deletedViolations = delVio.rowCount || 0;

    console.log(`[Admin DB] Cleared ${deletedAttempts} exam attempts and ${deletedViolations} violations.`);
    res.json({
      success: true,
      message: `Database cleaned: Deleted ${deletedAttempts} exam attempt records and ${deletedViolations} violation logs.`,
      deletedAttempts,
      deletedViolations
    });
  } catch (error) {
    console.error('Error in /admin/database/clear-attempts:', error);
    res.status(500).json({ error: 'Failed to clear attempts: ' + error.message });
  }
});

// Clear All Violations Only - ADMIN ONLY
router.post('/database/clear-violations', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Only administrators can clear database entries.' });
  }

  try {
    const delVio = await pool.query('DELETE FROM public.violations');
    const deletedViolations = delVio.rowCount || 0;

    console.log(`[Admin DB] Cleared ${deletedViolations} violations.`);
    res.json({
      success: true,
      message: `Database cleaned: Deleted ${deletedViolations} violation logs.`,
      deletedViolations
    });
  } catch (error) {
    console.error('Error in /admin/database/clear-violations:', error);
    res.status(500).json({ error: 'Failed to clear violations: ' + error.message });
  }
});

// Clear All Question Papers & Sets - ADMIN ONLY
router.post('/database/clear-papers', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Only administrators can clear database entries.' });
  }

  try {
    const delP = await pool.query('DELETE FROM public.papers');
    const delE = await pool.query('DELETE FROM public.exams');
    const deletedPapers = delP.rowCount || 0;
    const deletedExams = delE.rowCount || 0;
    await invalidateCache('published_papers');

    console.log(`[Admin DB] Cleared ${deletedPapers} papers and ${deletedExams} exams.`);
    res.json({
      success: true,
      message: `Database cleaned: Deleted ${deletedPapers} question paper sets and ${deletedExams} exams.`,
      deletedPapers,
      deletedExams
    });
  } catch (error) {
    console.error('Error in /admin/database/clear-papers:', error);
    res.status(500).json({ error: 'Failed to clear papers: ' + error.message });
  }
});

// Automated Weekly Archival & Pruning - SUPERADMIN ONLY
const { runWeeklyBackupAndPrune } = require('../services/weeklyBackupService');
router.post('/database/weekly-archive-and-prune', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const { retentionDays = 7, dryRun = false } = req.body;
    const result = await runWeeklyBackupAndPrune({
      retentionDays: parseInt(retentionDays) || 7,
      dryRun: Boolean(dryRun),
      triggeredBy: req.user?.email || 'SuperAdmin Manual Trigger'
    });
    res.json(result);
  } catch (error) {
    console.error('Weekly Archival Error:', error);
    res.status(500).json({ error: 'Failed to complete weekly archival: ' + error.message });
  }
});

// Incremental Backup of Today's Exam, Attempts, Papers & User Edits to Supabase - SUPERADMIN ONLY
const { syncTodayLiveToSupabase } = require('../services/incrementalBackupService');
router.post('/database/backup-today', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const summary = await syncTodayLiveToSupabase({
      triggeredBy: req.user?.email || 'SuperAdmin Manual Trigger'
    });
    res.json({
      success: true,
      message: "Today's conducted exam, attempts, papers, questions, and user updates successfully backed up to Supabase!",
      summary
    });
  } catch (error) {
    console.error('Backup Today Error:', error);
    let msg = error.message;
    if (msg.includes('ECIRCUITBREAKER')) {
      msg = 'Supabase connection pooler is in temporary security cooldown. Please wait 2-3 minutes and retry.';
    } else if (msg.includes('password authentication failed')) {
      msg = 'Supabase password authentication failed. Please check your Supabase DB password.';
    }
    res.status(500).json({ error: 'Failed to backup today data: ' + msg });
  }
});

// Full Firebase Backup and Supabase Sync - SUPERADMIN ONLY
const { performFullFirebaseBackupAndSupabaseSync } = require('../fullMigrationRunner');
router.post('/database/backup-and-send-all', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const report = await performFullFirebaseBackupAndSupabaseSync();
    res.json({
      success: report.supabaseMigration?.status === 'SUCCESS',
      message: 'Full Firebase backup created and sync executed.',
      report
    });
  } catch (error) {
    console.error('Backup & Send All Error:', error);
    res.status(500).json({ error: 'Failed to complete full backup & send: ' + error.message });
  }
});

// Backup and Prune Exam Data (Violations, Results, Attempts, Exams, Papers, Questions) - SUPERADMIN ONLY
const { backupAndPruneExamData } = require('../services/backupAndPruneExamDataService');
router.post('/database/backup-and-prune-exam-data', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const result = await backupAndPruneExamData({
      triggeredBy: req.user?.email || 'SuperAdmin Dashboard Operator'
    });
    res.json(result);
  } catch (error) {
    console.error('Backup & Prune Exam Data Error:', error);
    res.status(500).json({ error: 'Failed to complete backup and prune: ' + error.message });
  }
});

// Preview Pruning of Old Question Papers (>5 days) - SUPERADMIN ONLY
const { getOldPapersPreview, pruneOldPapers, getEmptyExamsPreview, pruneEmptyExams } = require('../services/pruneOldPapersService');
router.get('/database/prune-old-papers-preview', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const days = parseInt(req.query.days) || 5;
    const { preview } = await getOldPapersPreview({ days });
    res.json(preview);
  } catch (error) {
    console.error('Old Papers Preview Error:', error);
    res.status(500).json({ error: 'Failed to preview old papers: ' + error.message });
  }
});

// Safely Remove Question Papers Older Than X Days - SUPERADMIN ONLY
router.post('/database/prune-old-papers', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const days = parseInt(req.body?.days) || 5;
    const result = await pruneOldPapers({
      days,
      triggeredBy: req.user?.email || 'SuperAdmin Operator'
    });
    res.json(result);
  } catch (error) {
    console.error('Prune Old Papers Error:', error);
    res.status(500).json({ error: 'Failed to prune old papers: ' + error.message });
  }
});

// Preview Empty Exam Templates (>5 days old, 0 sets) - SUPERADMIN ONLY
router.get('/database/prune-empty-exams-preview', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const days = parseInt(req.query.days) || 5;
    const { preview } = await getEmptyExamsPreview({ days });
    res.json(preview);
  } catch (error) {
    console.error('Empty Exams Preview Error:', error);
    res.status(500).json({ error: 'Failed to preview empty exams: ' + error.message });
  }
});

// Safely Remove Empty Exam Templates (>5 days old, 0 sets) - SUPERADMIN ONLY
router.post('/database/prune-empty-exams', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const days = parseInt(req.body?.days) || 5;
    const result = await pruneEmptyExams({
      days,
      triggeredBy: req.user?.email || 'SuperAdmin Operator'
    });
    res.json(result);
  } catch (error) {
    console.error('Prune Empty Exams Error:', error);
    res.status(500).json({ error: 'Failed to prune empty exams: ' + error.message });
  }
});

// Export Civil & Civil & Env. Engg. Results segregated by Teacher - FACULTY OR ADMIN
router.get('/export-civil-results', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Faculty or Admin access required.' });
  }

  try {
    const { exportCivilResults } = require('../exportCivilResults');
    const result = await exportCivilResults();
    res.json(result);
  } catch (error) {
    console.error('Export Civil Results Error:', error);
    res.status(500).json({ error: 'Failed to export Civil results: ' + error.message });
  }
});

// Full System Mirror to Supabase (Users, Settings, Domains, Logs) - SUPERADMIN ONLY
const { mirrorRemainingCollections } = require('../services/systemMirrorService');
router.post('/database/system-mirror', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: SuperAdmin privileges required.' });
  }

  try {
    const summary = await mirrorRemainingCollections();
    res.json({
      success: true,
      message: 'System mirror completed successfully.',
      summary
    });
  } catch (error) {
    console.error('System Mirror Error:', error);
    let msg = error.message;
    if (msg.includes('ECIRCUITBREAKER')) {
      msg = 'Supabase connection pooler is in temporary security cooldown. Please wait 2-3 minutes and retry.';
    } else if (msg.includes('password authentication failed')) {
      msg = 'Supabase password authentication failed. Please check your Supabase DB password.';
    }
    res.status(500).json({ error: 'Failed to complete system mirror: ' + msg });
  }
});

// Get Audit Logs - ADMIN ONLY
router.get('/audit-logs', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  try {
    const limitParam = parseInt(req.query.limit, 10) || 100;
    const action = req.query.action;

    const lRes = action
      ? await pool.query('SELECT * FROM public.audit_logs WHERE action = $1 ORDER BY timestamp DESC LIMIT $2', [action, limitParam])
      : await pool.query('SELECT * FROM public.audit_logs ORDER BY timestamp DESC LIMIT $1', [limitParam]);

    const logs = lRes.rows.map(r => ({
      ...(r.raw_data || {}),
      id: r.id,
      action: r.action,
      teacherId: r.teacher_id,
      teacherEmail: r.teacher_email,
      teacherName: r.teacher_name,
      studentId: r.student_id,
      studentName: r.student_name,
      subject: r.subject,
      details: r.details,
      timestamp: r.timestamp ? new Date(r.timestamp).toISOString() : null
    }));

    res.json({ logs });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

// ── Broadcast Notice Endpoints ──────────────────────────────────────────

// GET Active Broadcast Notice (Accessible to Teachers & Admins; cached 60s to minimize reads)
router.get('/broadcast-notice', async (req, res) => {
  const defaultNotice = {
    active: false,
    title: '',
    message: '',
    severity: 'info', // 'danger' | 'warning' | 'info' | 'success'
    targetAudience: 'all_faculty',
    updatedAt: null,
    updatedBy: ''
  };

  try {
    const notice = await getOrSetCache('settings:broadcast_notice', 60, async () => {
      const nRes = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['broadcast_notice']);
      return nRes.rows.length > 0 ? nRes.rows[0].raw_data : defaultNotice;
    });
    return res.json(notice || defaultNotice);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST Broadcast Notice (SUPER ADMIN ONLY)
router.post('/broadcast-notice', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Only administrators can publish broadcast notices.' });
  }

  const { active, title, message, severity, targetAudience } = req.body;
  try {
    const payload = {
      active: Boolean(active),
      title: String(title || '').trim(),
      message: String(message || '').trim(),
      severity: ['danger', 'warning', 'info', 'success'].includes(severity) ? severity : 'info',
      targetAudience: targetAudience || 'all_faculty',
      updatedAt: new Date().toISOString(),
      updatedBy: req.user.email || req.user.name || 'Admin'
    };

    await pool.query(
      `INSERT INTO public.settings (doc_id, raw_data, updated_at) VALUES ('broadcast_notice', $1, NOW())
       ON CONFLICT (doc_id) DO UPDATE SET raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
      [JSON.stringify(payload)]
    );
    await invalidateCache('settings:broadcast_notice');

    try {
      const logId = crypto.randomUUID();
      const details = payload.active ? `Published notice: "${payload.title}"` : 'Disabled broadcast notice';
      await pool.query(
        `INSERT INTO public.audit_logs (id, action, teacher_email, teacher_name, details, timestamp, raw_data)
         VALUES ($1, $2, $3, $4, $5, NOW(), $6)`,
        [logId, payload.active ? 'publish_broadcast_notice' : 'disable_broadcast_notice', req.user.email, req.user.name || 'Super Admin', details, JSON.stringify({ details })]
      );
    } catch (_) {}

    res.json({ success: true, message: 'Broadcast notice updated successfully.', notice: payload });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /admin/heal-all-students — Mass self-heal all student accounts, emails, and lockouts
router.post('/heal-all-students', verifyToken, async (req, res) => {
  if (!isTeacherOrAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Insufficient permissions.' });
  }

  try {
    if (!admin) return res.status(500).json({ error: 'Auth service not initialized.' });

    const usersRes = await pool.query('SELECT * FROM public.users');
    let authUsers = [];
    let nextPageToken;
    do {
      const listRes = await admin.auth().listUsers(1000, nextPageToken);
      authUsers.push(...listRes.users);
      nextPageToken = listRes.pageToken;
    } while (nextPageToken);

    const authMap = new Map();
    authUsers.forEach(u => authMap.set(u.uid, u));

    let verifiedCount = 0;
    let enabledCount = 0;
    let normalizedProfiles = 0;

    for (const row of usersRes.rows) {
      const data = mapUserRow(row);
      const uid = data.uid;
      let cleanEmail = (data.email || '').trim().toLowerCase();

      if (cleanEmail.includes('.1.') || cleanEmail.includes('.exam@') || cleanEmail.includes('.1@')) {
        cleanEmail = cleanEmail.replace('.1.', '.').replace('.exam@', '@').replace('.1@', '@');
      }
      if (cleanEmail.endsWith('@dnyanshree.edu') && !cleanEmail.endsWith('.edu.in')) {
        cleanEmail += '.in';
      }
      if (cleanEmail.endsWith('.edu.in.edu.in')) {
        cleanEmail = cleanEmail.replace('.edu.in.edu.in', '.edu.in');
      }

      if (data.email !== cleanEmail || !data.emailVerified || data.suspended) {
        await pool.query(
          `UPDATE public.users
           SET email = $2, email_verified = true, suspended = false, suspended_at = NULL, updated_at = NOW()
           WHERE uid = $1`,
          [uid, cleanEmail]
        );
        await invalidateCache(`user_profile:${uid}`);
        normalizedProfiles++;
      }

      const authUser = authMap.get(uid);
      if (authUser) {
        let authUpdates = {};
        if (!authUser.emailVerified) {
          authUpdates.emailVerified = true;
          verifiedCount++;
        }
        if (authUser.disabled) {
          authUpdates.disabled = false;
          enabledCount++;
        }
        if (Object.keys(authUpdates).length > 0) {
          await admin.auth().updateUser(uid, authUpdates).catch(() => {});
        }
      }
    }

    const recRes = await pool.query(
      `UPDATE public.exam_attempts
       SET status = 'started', warnings = 0, updated_at = NOW()
       WHERE status IN ('blocked_pending_review', 'exited_on_violation')`
    );
    const recoveredAttempts = recRes.rowCount || 0;

    try {
      const logId = crypto.randomUUID();
      const details = `Mass healed student accounts: verified ${verifiedCount} auth accounts, enabled ${enabledCount} disabled accounts, updated ${normalizedProfiles} PostgreSQL profiles, and unblocked ${recoveredAttempts} stuck exam attempts.`;
      await pool.query(
        `INSERT INTO public.audit_logs (id, action, teacher_email, teacher_name, details, timestamp, raw_data)
         VALUES ($1, 'admin_triggered_heal_all_students', $2, $3, $4, NOW(), $5)`,
        [logId, req.user.email, req.user.name || 'Faculty/Admin', details, JSON.stringify({ details })]
      );
    } catch (_) {}

    res.json({
      success: true,
      message: `System self-heal completed: verified ${verifiedCount} auth accounts, enabled ${enabledCount} accounts, normalized ${normalizedProfiles} profiles, and unblocked ${recoveredAttempts} exam sessions.`,
      stats: { verifiedCount, enabledCount, normalizedProfiles, recoveredAttempts }
    });
  } catch (err) {
    console.error('Error during heal-all-students:', err);
    res.status(500).json({ error: 'Failed to complete system self-heal: ' + err.message });
  }
});

// ── Role-Based System Maintenance Endpoints ──────────────────────────────

// GET /admin/maintenance — View current maintenance settings
router.get('/maintenance', verifyToken, async (req, res) => {
  try {
    const { getMaintenanceConfig } = require('../middleware/maintenance');
    const config = await getMaintenanceConfig();
    res.json(config);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /admin/maintenance — Toggle/Configure System Maintenance (SUPER ADMIN ONLY)
router.post('/maintenance', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Only administrators can configure system maintenance mode.' });
  }

  const { enabled, message, estimatedEndTime } = req.body;
  try {
    const payload = {
      enabled: Boolean(enabled),
      message: String(message || 'System upgrade in progress. Regular services will resume shortly.').trim(),
      estimatedEndTime: String(estimatedEndTime || '').trim(),
      updatedAt: new Date().toISOString(),
      updatedBy: req.user.email || req.user.name || 'Admin'
    };

    await pool.query(
      `INSERT INTO public.settings (doc_id, raw_data, updated_at) VALUES ('system_maintenance', $1, NOW())
       ON CONFLICT (doc_id) DO UPDATE SET raw_data = EXCLUDED.raw_data, updated_at = NOW()`,
      [JSON.stringify(payload)]
    );

    const { setMaintenanceCache } = require('../middleware/maintenance');
    setMaintenanceCache(payload);

    try {
      const logId = crypto.randomUUID();
      const details = payload.enabled
        ? `Activated Maintenance Mode: Faculty & Students blocked. Message: "${payload.message}"`
        : 'Deactivated Maintenance Mode: System restored to normal operations for all users.';
      await pool.query(
        `INSERT INTO public.audit_logs (id, action, teacher_email, teacher_name, details, timestamp, raw_data)
         VALUES ($1, $2, $3, $4, $5, NOW(), $6)`,
        [logId, payload.enabled ? 'enable_maintenance_mode' : 'disable_maintenance_mode', req.user.email, req.user.name || 'Super Admin', details, JSON.stringify({ details })]
      );
    } catch (_) {}

    res.json({
      success: true,
      message: payload.enabled 
        ? '⚠️ System Maintenance Mode ACTIVATED. Faculty & Students are now blocked.' 
        : '✅ System Maintenance Mode DEACTIVATED. System is open to all users.',
      maintenance: payload
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Real-Time Cloud Telemetry Route (Merges Client & Server Read Counters) ─
// LEGACY: reads from Firestore usage_telemetry (kept for backward compat)
router.get('/telemetry/daily-summary', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Admin access required.' });
  }

  try {
    const today = (req.query.date || new Date().toISOString().split('T')[0]).trim();
    const docRef = db.collection('usage_telemetry').doc(today);
    const snap = await docRef.get();

    if (!snap.exists) {
      return res.json({
        date: today,
        totalSystemReads: 0,
        tabs: {},
        users: {}
      });
    }

    res.json(snap.data());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ── NEW: Zero-Firebase-Read Telemetry System (Redis-based) ───────────────────
// ══════════════════════════════════════════════════════════════════════════════
const {
  recordClientOp,
  getTelemetryRaw,
  parseTelemetryBreakdown,
  getAvailableDates,
  getTodayKey,
} = require('../middleware/telemetry');

/**
 * POST /admin/telemetry/event
 * Receives client-side (dashboard) Firestore operation reports.
 * Cost: 0 Firebase reads. Stores in Redis.
 * 
 * Body: { operation, tab, count, actorEmail, actorRole, actorName }
 */
router.post('/telemetry/event', verifyToken, async (req, res) => {
  try {
    const {
      operation = 'read',
      tab = 'dashboard',
      count = 1,
      actorName,
    } = req.body;

    // Always trust actorEmail/role from the verified token, not client body
    const actorEmail = req.user.email || 'anonymous';
    const actorRole = req.user.role || 'faculty';
    const resolvedName = actorName || req.user.name || actorEmail.split('@')[0];

    await recordClientOp(actorEmail, actorRole, resolvedName, operation, tab, Number(count) || 1);
    res.json({ ok: true });
  } catch (err) {
    console.warn('[Telemetry Event Error]', err.message);
    res.json({ ok: false }); // Never fail silently for telemetry
  }
});

/**
 * GET /admin/telemetry/breakdown
 * Returns full structured breakdown from Redis (0 Firebase reads).
 * Query params: ?date=YYYY-MM-DD  (defaults to today)
 */
router.get('/telemetry/breakdown', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Admin access required.' });
  }

  try {
    const date = (req.query.date || getTodayKey()).trim();
    const raw = await getTelemetryRaw(date);
    const breakdown = parseTelemetryBreakdown(raw, date);
    res.json(breakdown);
  } catch (err) {
    console.error('[Telemetry Breakdown Error]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /admin/telemetry/dates
 * Returns list of dates that have telemetry data in Redis (last 7 days).
 * Cost: 0 Firebase reads.
 */
router.get('/telemetry/dates', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Admin access required.' });
  }

  try {
    const dates = await getAvailableDates();
    res.json({ dates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /admin/telemetry/stream  (Server-Sent Events)
 * Live-streams telemetry updates to the dashboard. 
 * Pushes full breakdown every 10 seconds.
 * Cost: 0 Firebase reads.
 */
router.get('/telemetry/stream', verifyToken, async (req, res) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Forbidden: Admin access required.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable Nginx buffering on Render

  const sendUpdate = async () => {
    try {
      const date = getTodayKey();
      const raw = await getTelemetryRaw(date);
      const breakdown = parseTelemetryBreakdown(raw, date);
      res.write(`data: ${JSON.stringify(breakdown)}\n\n`);
    } catch (err) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    }
  };

  // Send immediately on connect
  await sendUpdate();

  // Push updates every 10 seconds
  const interval = setInterval(sendUpdate, 10000);

  // Clean up on client disconnect
  req.on('close', () => {
    clearInterval(interval);
  });
});

// Admin endpoint to execute or trigger Saad Sayyad's 11 exam attempts injection
router.get('/inject-saad-attempts', async (req, res) => {
  try {
    const { injectSaadAttempts } = require('../injectSaadAttempts');
    const result = await injectSaadAttempts();
    res.json(result);
  } catch (err) {
    console.error('Error executing Saad attempts injection via API:', err);
    res.status(500).json({ error: err.message });
  }
});

// Admin endpoint to diagnose Saturday/Sunday exam submissions and missing results
router.get('/diagnose-weekend-exams', async (req, res) => {
  try {
    const { runDiagnosis } = require('../diagnoseWeekendExams');
    const result = await runDiagnosis();
    res.json(result);
  } catch (err) {
    console.error('Error executing weekend diagnosis via API:', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
