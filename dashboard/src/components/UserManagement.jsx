import React, { useState, useEffect, useRef, useCallback } from 'react';
import { auth } from '../firebase';
import API_BASE_URL from '../config';
import { useApp } from '../context/AppContext';
import { parseApiResponse } from '../utils/api';


// ── Compact ⋮ action menu for table rows ────────────────────────────────────
function ActionMenu({ actions }) {
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const ref = useRef(null);
  const buttonRef = useRef(null);

  const toggleOpen = (e) => {
    e.stopPropagation();
    if (!open && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setOpenUpward(spaceBelow < 250 && rect.top > 250);
    }
    setOpen(prev => !prev);
  };

  useEffect(() => {
    if (!open) return;
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-block" }}>
      <button
        ref={buttonRef}
        onClick={toggleOpen}
        style={{
          background: "transparent",
          border: "1px solid var(--border-color)",
          borderRadius: "6px",
          cursor: "pointer",
          padding: "0.3rem 0.55rem",
          fontSize: "1rem",
          color: "var(--text-secondary)",
          lineHeight: 1,
          transition: "background 0.15s"
        }}
        title="Actions"
      >
        ?
      </button>
      {open && (
        <div style={{
          position: "absolute",
          right: 0,
          ...(openUpward ? { bottom: "calc(100% + 4px)" } : { top: "calc(100% + 4px)" }),
          background: "#ffffff",
          border: "1px solid rgba(0, 0, 0, 0.12)",
          borderRadius: "10px",
          boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.2), 0 8px 10px -6px rgba(0, 0, 0, 0.1)",
          minWidth: "185px",
          zIndex: 9999,
          overflow: "hidden"
        }}>
          {actions.map((action, i) => action === "divider" ? (
            <div key={i} style={{ height: "1px", background: "rgba(0, 0, 0, 0.08)", margin: "3px 0" }} />
          ) : (
            <button
              key={i}
              onClick={(e) => { e.stopPropagation(); setOpen(false); action.onClick(); }}
              disabled={action.disabled}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                width: "100%",
                padding: "0.6rem 1rem",
                background: "transparent",
                border: "none",
                cursor: action.disabled ? "not-allowed" : "pointer",
                fontSize: "0.84rem",
                fontWeight: 500,
                color: action.danger ? "#dc2626" : action.success ? "#059669" : "#1e293b",
                opacity: action.disabled ? 0.5 : 1,
                textAlign: "left",
                transition: "background 0.12s"
              }}
              onMouseEnter={e => { if (!action.disabled) e.currentTarget.style.background = "#f1f5f9"; }}
              onMouseLeave={e => { e.currentTarget.style.background = "transparent"; }}
            >
              <span style={{ fontSize: "0.95rem", width: "20px", textAlign: "center" }}>{action.icon}</span>
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UserManagement({ user }) {
  const {
    departments = [],
    students: contextStudents = [],
    teachers: contextTeachers = [],
    attempts: contextAttempts = [],
    refreshUsers,
    loadUsersOnDemand,
    isUsersLoading,
    hasUsersLoaded
  } = useApp();
  const isSuperAdmin = user?.role === 'superadmin' || 
                       user?.role === 'admin' || 
                       user?.email?.toLowerCase().startsWith('admin') || 
                       user?.email?.toLowerCase().includes('admin') || 
                       user?.email === 'yash.chiplunkar@dnyanshree.edu.in';

  // Faculty user's allowed departments
  const facultyDepts = Array.isArray(user?.departments) && user.departments.length > 0
    ? user.departments
    : (user?.department ? [user.department] : []);
  const availableDepts = isSuperAdmin ? departments : facultyDepts;

  const [activeTab, setActiveTab] = useState(isSuperAdmin ? 'teachers' : 'students'); // 'teachers' | 'students'
  const [teachers, setTeachers] = useState([]);
  const [students, setStudents] = useState([]);
  const [attempts, setAttempts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  const getAuthToken = async () => {
    try {
      if (auth && auth.currentUser) {
        return await auth.currentUser.getIdToken(true);
      }
    } catch (e) {
      console.warn("Could not get fresh token:", e);
    }
    return user?.token || '';
  };

  const handleToggleSuspend = async (targetUser) => {
    const targetId = targetUser.uid || targetUser.id;
    const newSuspended = !targetUser.suspended;
    const action = newSuspended ? 'suspend' : 'unsuspend';
    if (!window.confirm(`Are you sure you want to ${action} ${targetUser.name || targetUser.email}?`)) return;
    setActionLoading(true);
    try {
      const token = await getAuthToken();
      const res = await fetch(`${API_BASE_URL}/admin/users/${targetId}/suspend`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ suspended: newSuspended })
      });
      await parseApiResponse(res);
      // Optimistically update local state without burning reads
      setStudents(prev => prev.map(s => ((s.uid === targetId || s.id === targetId) ? { ...s, suspended: newSuspended } : s)));
      setTeachers(prev => prev.map(t => ((t.uid === targetId || t.id === targetId) ? { ...t, suspended: newSuspended } : t)));
      showToast(`${targetUser.name} has been ${action}ed successfully.`, newSuspended ? 'danger' : 'success');
    } catch (err) {
      showToast('Error: ' + err.message, 'danger');
    } finally {
      setActionLoading(false);
    }
  };

  const handleToggleVerifyEmail = async (targetUser) => {
    const targetId = targetUser.uid || targetUser.id;
    const newStatus = !targetUser.emailVerified;
    const action = newStatus ? 'verify' : 'unverify';
    if (!window.confirm(`Are you sure you want to mark email as ${newStatus ? 'VERIFIED' : 'UNVERIFIED'} for ${targetUser.name || targetUser.email}?\n\nThis will allow the student to log in without needing email link verification.`)) return;
    setActionLoading(true);
    try {
      const token = await getAuthToken();
      const res = await fetch(`${API_BASE_URL}/admin/users/${targetId}/verify-email`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ emailVerified: newStatus })
      });
      await parseApiResponse(res);
      // Optimistically update local state without burning reads
      setStudents(prev => prev.map(s => ((s.uid === targetId || s.id === targetId) ? { ...s, emailVerified: newStatus } : s)));
      setTeachers(prev => prev.map(t => ((t.uid === targetId || t.id === targetId) ? { ...t, emailVerified: newStatus } : t)));
      showToast(`${targetUser.name}'s email has been ${newStatus ? 'verified' : 'unverified'} successfully.`, 'success');
    } catch (err) {
      showToast('Error: ' + err.message, 'danger');
    } finally {
      setActionLoading(false);
    }
  };

  const [quickUnblockQuery, setQuickUnblockQuery] = useState('');
  const [quickUnblockLoading, setQuickUnblockLoading] = useState(false);

  const handleClearUnusualActivity = async (targetUser) => {
    const confirmed = window.confirm(
      `Clear unusual activity and unlock ${targetUser.name || targetUser.email}?\n\n` +
      `This will:\n` +
      `1. Restore official institutional email\n` +
      `2. Reset password to "Student@12345"\n` +
      `3. Unsuspend and mark account verified\n` +
      `4. Clear proctoring violations and unblock active exam sessions`
    );
    if (!confirmed) return;
    setActionLoading(true);
    try {
      const token = await getAuthToken();
      const res = await fetch(`${API_BASE_URL}/admin/users/${targetUser.uid || targetUser.id}/clear-unusual-activity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ useAlias: false, newPassword: 'Student@12345' })
      });
      const data = await parseApiResponse(res);
      window.alert(
        `✅ STUDENT UNLOCKED SUCCESSFULLY!\n\n` +
        `Student Name: ${targetUser.name}\n` +
        `Login Email: ${data.loginEmail}\n` +
        `Password: ${data.password}\n\n` +
        `⚠️ IMPORTANT FOR "UNUSUAL ACTIVITY":\n` +
        `If the student's phone still shows "unusual activity", Google Identity Toolkit has temporarily blocked the Campus Wi-Fi IP address.\n\n` +
        `➡️ FIX: Tell the student to TURN OFF Campus Wi-Fi, TURN ON Mobile Data (4G/5G) or Hotspot, and sign in!\n` +
        `They will be able to log in immediately with the credentials above.`
      );
    } catch (err) {
      showToast('Error: ' + err.message, 'danger');
    } finally {
      setActionLoading(false);
    }
  };

  const handleQuickUnblockByQuery = async (e) => {
    if (e) e.preventDefault();
    if (!quickUnblockQuery.trim()) {
      showToast('Please enter a student Email or PRN number', 'danger');
      return;
    }
    setQuickUnblockLoading(true);
    try {
      const token = await getAuthToken();
      const res = await fetch(`${API_BASE_URL}/admin/unblock-student-by-query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: quickUnblockQuery.trim(), newPassword: 'Student@12345', useAlias: false })
      });
      const data = await parseApiResponse(res);
      window.alert(
        `✅ STUDENT UNLOCKED SUCCESSFULLY!\n\n` +
        `Student: ${data.studentName || 'Student'}\n` +
        `Login Email: ${data.loginEmail}\n` +
        `Password: ${data.password}\n\n` +
        `⚠️ IMPORTANT FOR "UNUSUAL ACTIVITY":\n` +
        `If the student's phone still shows "unusual activity", Google Identity Toolkit has temporarily blocked the Campus Wi-Fi IP address.\n\n` +
        `➡️ FIX: Tell the student to TURN OFF Campus Wi-Fi, TURN ON Mobile Data (4G/5G) or Hotspot, and sign in!`
      );
      setQuickUnblockQuery('');
      showToast(`Student ${data.studentName || data.loginEmail} unblocked!`, 'success');
    } catch (err) {
      showToast('Error: ' + err.message, 'danger');
      window.alert('Failed to unblock: ' + err.message);
    } finally {
      setQuickUnblockLoading(false);
    }
  };

  // Search & Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDept, setSelectedDept] = useState(isSuperAdmin ? 'All' : (availableDepts[0] || 'All'));
  const [selectedSem, setSelectedSem] = useState('All');

  // Create User form state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createRole, setCreateRole] = useState(isSuperAdmin ? 'teacher' : 'student');
  const [newName, setNewName] = useState('');
  const [newPrn, setNewPrn] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newDept, setNewDept] = useState(availableDepts[0] || departments[0] || 'Computer Science & Engineering');
  const [newDepts, setNewDepts] = useState([availableDepts[0] || departments[0] || 'Computer Science & Engineering']);
  const [newSem, setNewSem] = useState('Semester 7');
  const [newPhone, setNewPhone] = useState('');

  // Sync newDepts when departments load
  useEffect(() => {
    if (availableDepts.length > 0 && (!newDepts || newDepts.length === 0)) {
      setNewDepts([availableDepts[0]]);
      setNewDept(availableDepts[0]);
    }
  }, [availableDepts]);

  const toggleNewDept = (dept) => {
    if (newDepts.includes(dept)) {
      if (newDepts.length > 1) {
        setNewDepts(newDepts.filter(d => d !== dept));
      }
    } else {
      setNewDepts([...newDepts, dept]);
    }
  };

  // Edit User modal state
  const [editUser, setEditUser] = useState(null);

  // Password reset modal state
  const [resettingUser, setResettingUser] = useState(null);
  const [resetPasswordMode, setResetPasswordMode] = useState('email'); // 'email' | 'force'
  const [newForcedPassword, setNewForcedPassword] = useState('');
  const [generatedResetLink, setGeneratedResetLink] = useState('');

  // Delete modal state
  const [deletingUser, setDeletingUser] = useState(null);

  // Toast Alerts
  const [toast, setToast] = useState(null); // { message: '', type: 'success'|'danger'|'info' }

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(null);
    }, 4500);
  };

  const semesters = [
    'Semester 1',
    'Semester 2',
    'Semester 3',
    'Semester 4',
    'Semester 5',
    'Semester 6',
    'Semester 7',
    'Semester 8'
  ];

  // Load users from context & refresh on demand (no continuous full-collection streaming)
  useEffect(() => {
    if (contextStudents.length > 0 || contextTeachers.length > 0) {
      setStudents(contextStudents);
      setTeachers(contextTeachers);
    }
  }, [contextStudents, contextTeachers]);

  const loadUsers = useCallback(async (force = false) => {
    setLoading(true);
    try {
      if (loadUsersOnDemand) {
        const res = await loadUsersOnDemand(force);
        if (res) {
          if (res.students) setStudents(res.students);
          if (res.teachers) setTeachers(res.teachers);
        }
      } else if (refreshUsers) {
        await refreshUsers();
      }
    } catch (err) {
      console.error('Error fetching users in UserManagement:', err);
    } finally {
      setLoading(false);
    }
  }, [loadUsersOnDemand, refreshUsers]);

  useEffect(() => {
    if (!hasUsersLoaded && !isUsersLoading && contextStudents.length === 0 && contextTeachers.length === 0) {
      loadUsers(false);
    }
  }, [hasUsersLoaded, isUsersLoading, contextStudents.length, contextTeachers.length, loadUsers]);

  const getStudentExamsCount = (uid) => {
    return contextAttempts.filter((a) => a.studentId === uid).length;
  };

  // CREATE USER API CALL
  const handleCreateUserSubmit = async (e) => {
    e.preventDefault();
    if (!newName || !newEmail || !newPassword) {
      showToast('Please fill out Name, Email, and Password.', 'danger');
      return;
    }
    if (newPassword.length < 6) {
      showToast('Password must be at least 6 characters.', 'danger');
      return;
    }

    setActionLoading(true);
    try {
      const assignedDepts = createRole === 'teacher' ? newDepts : (createRole === 'admin' ? ['Administration'] : [newDept]);
      const payload = {
        name: newName,
        email: newEmail.trim().toLowerCase(),
        password: newPassword,
        role: createRole,
        department: createRole === 'admin' ? 'Administration' : (createRole === 'teacher' ? (newDepts[0] || 'Unassigned') : newDept),
        departments: assignedDepts,
        semester: createRole === 'student' ? newSem : 'N/A',
        prnNumber: createRole === 'student' ? (newPrn.trim().toUpperCase() || 'N/A') : 'N/A',
        phoneNumber: newPhone
      };

      const token = await getAuthToken();
      const response = await fetch(`${API_BASE_URL}/admin/create-user`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to create user');
      }

      showToast(`${createRole === 'admin' ? 'Admin' : createRole === 'hod' ? 'HOD' : createRole === 'teacher' ? 'Teacher' : 'Student'} created successfully!`, 'success');
      setShowCreateModal(false);
      // Reset form
      setNewName('');
      setNewPrn('');
      setNewEmail('');
      setNewPassword('');
      setNewPhone('');
      setNewDepts([departments[0] || 'Computer Science & Engineering']);
      loadUsers(true);
    } catch (err) {
      console.error(err);
      showToast(err.message, 'danger');
    } finally {
      setActionLoading(false);
    }
  };

  // EDIT USER API CALL
  const handleEditUserSubmit = async (e) => {
    e.preventDefault();
    if (!editUser.name) {
      showToast('Name is required.', 'danger');
      return;
    }

    setActionLoading(true);
    try {
      const editDepts = Array.isArray(editUser.departments) && editUser.departments.length > 0
        ? editUser.departments
        : (editUser.department ? [editUser.department] : []);

      const payload = {
        name: editUser.name,
        department: editUser.department || editDepts[0] || 'Unassigned',
        departments: editUser.role === 'teacher' ? editDepts : [editUser.department || 'Unassigned'],
        role: editUser.role,
        email: editUser.email,
        semester: editUser.role === 'student' ? editUser.semester : 'N/A',
        prnNumber: editUser.role === 'student' ? (editUser.prnNumber ? editUser.prnNumber.trim().toUpperCase() : 'N/A') : 'N/A',
        phoneNumber: editUser.phoneNumber || ''
      };

      const token = await getAuthToken();
      const response = await fetch(`${API_BASE_URL}/admin/users/${editUser.uid}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to update user profile');
      }

      showToast('User profile updated successfully!', 'success');
      setEditUser(null);
      loadUsers(true);
    } catch (err) {
      console.error(err);
      showToast(err.message, 'danger');
    } finally {
      setActionLoading(false);
    }
  };

  // PASSWORD RESET API CALL
  const handlePasswordResetSubmit = async (e) => {
    e.preventDefault();
    if (resetPasswordMode === 'force' && (!newForcedPassword || newForcedPassword.length < 6)) {
      showToast('New password must be at least 6 characters.', 'danger');
      return;
    }

    setActionLoading(true);
    setGeneratedResetLink('');
    try {
      const payload = {
        mode: resetPasswordMode,
        newPassword: resetPasswordMode === 'force' ? newForcedPassword : undefined
      };

      const token = await getAuthToken();
      const response = await fetch(`${API_BASE_URL}/admin/users/${resettingUser.uid}/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to request password reset');
      }

      if (resetPasswordMode === 'email') {
        if (data.resetLink) {
          setGeneratedResetLink(data.resetLink);
          showToast('Password reset link generated successfully!', 'success');
        } else {
          showToast('Password reset email requested successfully!', 'success');
          setResettingUser(null);
        }
      } else {
        showToast('Password forced successfully to new value!', 'success');
        setResettingUser(null);
        setNewForcedPassword('');
      }
    } catch (err) {
      console.error(err);
      showToast(err.message, 'danger');
    } finally {
      setActionLoading(false);
    }
  };

  // DELETE USER API CALL
  const handleDeleteUserConfirm = async () => {
    setActionLoading(true);
    try {
      const token = await getAuthToken();
      const response = await fetch(`${API_BASE_URL}/admin/users/${deletingUser.uid}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to delete user');
      }

      const delId = deletingUser.uid || deletingUser.id;
      showToast(`User ${deletingUser.name} deleted successfully from database.`, 'success');
      setStudents(prev => prev.filter(s => (s.uid || s.id) !== delId));
      setTeachers(prev => prev.filter(t => (t.uid || t.id) !== delId));
      setDeletingUser(null);
    } catch (err) {
      console.error(err);
      showToast(err.message, 'danger');
    } finally {
      setActionLoading(false);
    }
  };

  const [batchDeleteLoading, setBatchDeleteLoading] = useState(false);

  const handleBatchDeleteByFilter = async () => {
    if (selectedDept === 'All') {
      window.alert('Please select a specific Department first (e.g. "AI & DS Engineering") to prevent deleting all students across the whole college.');
      return;
    }

    const deptStudentsCount = filteredStudents.length;
    if (deptStudentsCount === 0) {
      window.alert('No students found matching the selected filter.');
      return;
    }

    const confirmMsg = `⚠️ IRREVERSIBLE ACTION:\n\nAre you sure you want to permanently delete ALL ${deptStudentsCount} student(s) currently registered under:\nDepartment: ${selectedDept}\nSemester: ${selectedSem}\n\nThis will permanently delete their Firebase Auth login accounts, Firestore profiles, and exam attempts.\n\nType "DELETE" to confirm:`;
    
    const userInput = window.prompt(confirmMsg);
    if (userInput !== 'DELETE') {
      if (userInput !== null) window.alert('Deletion cancelled. Confirmation text did not match.');
      return;
    }

    setBatchDeleteLoading(true);
    try {
      const token = await getAuthToken();
      const res = await fetch(`${API_BASE_URL}/admin/users/batch-delete-by-department`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          department: selectedDept,
          semester: selectedSem,
          confirm: 'CONFIRM_DELETE'
        })
      });
      const data = await parseApiResponse(res);
      window.alert(`✅ BATCH DELETE COMPLETE:\n\n${data.message}`);
      showToast(data.message, 'success');
      if (refreshUsers) refreshUsers();
      loadUsers();
    } catch (err) {
      showToast('Batch delete failed: ' + err.message, 'danger');
      window.alert('Batch delete failed: ' + err.message);
    } finally {
      setBatchDeleteLoading(false);
    }
  };

  // Filters logic
  const filteredTeachers = teachers.filter((t) => {
    const matchesSearch =
      t.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      t.email.toLowerCase().includes(searchQuery.toLowerCase());
    const teacherDepts = Array.isArray(t.departments) && t.departments.length > 0
      ? t.departments
      : (t.department ? [t.department] : []);
    const matchesDept = selectedDept === 'All' || teacherDepts.includes(selectedDept) || t.department === selectedDept;
    return matchesSearch && matchesDept;
  });

  const filteredStudents = students.filter((s) => {
    // If not Super Admin, strictly restrict to faculty's department(s)
    if (!isSuperAdmin) {
      const isAllowed = facultyDepts.includes('All') || facultyDepts.includes(s.department);
      if (!isAllowed) return false;
    }

    const matchesSearch =
      s.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      s.email.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (s.prnNumber || '').toLowerCase().includes(searchQuery.toLowerCase());
    const matchesDept = selectedDept === 'All' || s.department === selectedDept;
    const matchesSem = selectedSem === 'All' || s.semester === selectedSem;
    return matchesSearch && matchesDept && matchesSem;
  });

  return (
    <div className="fade-in" style={{ textAlign: 'left', position: 'relative' }}>
      
      {/* Toast Alert Header banner */}
      {toast && (
        <div style={{
          position: 'fixed',
          top: '20px',
          right: '20px',
          zIndex: 9999,
          background: toast.type === 'success' ? 'var(--color-success-bg)' :
                      toast.type === 'danger' ? 'var(--color-danger-bg)' : 'var(--color-info-bg)',
          color: toast.type === 'success' ? 'var(--color-success-text)' :
                 toast.type === 'danger' ? 'var(--color-danger-text)' : 'var(--color-info-text)',
          borderLeft: `5px solid ${
            toast.type === 'success' ? 'var(--color-success)' :
            toast.type === 'danger' ? 'var(--color-danger)' : 'var(--color-info)'
          }`,
          padding: '1rem 1.5rem',
          borderRadius: '8px',
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          alignItems: 'center',
          gap: '1rem',
          fontWeight: 500,
          animation: 'slideIn 0.3s ease'
        }}>
          <span>{toast.message}</span>
          <button 
            onClick={() => setToast(null)} 
            style={{ 
              background: 'none', 
              border: 'none', 
              color: 'inherit', 
              cursor: 'pointer', 
              fontWeight: 700 
            }}
          >
            ✕
          </button>
        </div>
      )}

      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2>{isSuperAdmin ? 'User Administration' : 'Department Student Management'}</h2>
          <p>{isSuperAdmin 
            ? 'Create faculty accounts, manage student scopes, and configure credential recoveries.' 
            : `Manage, edit, verify, or reset credentials for students in your department (${facultyDepts.join(', ')}).`}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button 
            className="btn btn-secondary" 
            onClick={() => loadUsers(true)}
            disabled={loading || isUsersLoading}
            title="Refresh user directory"
          >
            {loading || isUsersLoading ? '⏳ Refreshing...' : '🔄 Refresh'}
          </button>
          <button className="btn btn-primary" onClick={() => { setCreateRole(isSuperAdmin && activeTab === 'teachers' ? 'teacher' : 'student'); setShowCreateModal(true); }}>
            ➕ {isSuperAdmin ? 'Register User' : 'Register Student'}
          </button>
        </div>
      </div>

      {/* Tabs Row (Only shown if Super Admin; for Faculty, it is purely Students) */}
      {isSuperAdmin && (
        <div style={{
          display: 'flex',
          borderBottom: '1px solid var(--border-color)',
          marginBottom: '1.5rem',
          gap: '0.5rem'
        }}>
          <button 
            onClick={() => { setActiveTab('teachers'); setSearchQuery(''); setSelectedDept('All'); setSelectedSem('All'); }}
            style={{
              padding: '0.8rem 1.5rem',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === 'teachers' ? '3px solid var(--primary)' : '3px solid transparent',
              color: activeTab === 'teachers' ? 'var(--text-primary)' : 'var(--text-muted)',
              fontWeight: 600,
              cursor: 'pointer',
              fontSize: '1rem',
              transition: 'var(--transition-fast)'
            }}
          >
            👩‍🏫 Teachers <span className="badge badge-info" style={{ marginLeft: '0.25rem' }}>{teachers.length}</span>
          </button>
          <button 
            onClick={() => { setActiveTab('students'); setSearchQuery(''); setSelectedDept('All'); setSelectedSem('All'); }}
            style={{
              padding: '0.8rem 1.5rem',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === 'students' ? '3px solid var(--primary)' : '3px solid transparent',
              color: activeTab === 'students' ? 'var(--text-primary)' : 'var(--text-muted)',
              fontWeight: 600,
              cursor: 'pointer',
              fontSize: '1rem',
              transition: 'var(--transition-fast)'
            }}
          >
            👨‍🎓 Students <span className="badge badge-warning" style={{ marginLeft: '0.25rem' }}>{students.length}</span>
          </button>
        </div>
      )}

      {/* Emergency Student Unlock Bar */}
      {activeTab === 'students' && (
        <div className="glass-card" style={{ padding: '1rem 1.25rem', marginBottom: '1.25rem', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.35)', borderRadius: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.95rem', color: '#10b981', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <span>⚡</span> Emergency Student Unlock & Password Reset
              </div>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                Instantly resets password to <strong>Student@12345</strong>, clears proctoring lockouts, and unlocks login.
              </p>
            </div>
            <form onSubmit={handleQuickUnblockByQuery} style={{ display: 'flex', gap: '0.5rem', flex: '1 1 320px', maxWidth: '500px' }}>
              <input
                type="text"
                className="input-field"
                placeholder="Enter Student Email or PRN (e.g. devyani.karanjkar@...)"
                value={quickUnblockQuery}
                onChange={(e) => setQuickUnblockQuery(e.target.value)}
                style={{ flex: 1, padding: '0.45rem 0.75rem', fontSize: '0.85rem' }}
              />
              <button
                type="submit"
                className="btn btn-primary"
                style={{ padding: '0.45rem 1rem', fontSize: '0.85rem', background: '#10b981', borderColor: '#10b981', whiteSpace: 'nowrap' }}
                disabled={quickUnblockLoading}
              >
                {quickUnblockLoading ? 'Unblocking...' : '⚡ Quick Unblock'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Filters Card */}
      <div className="glass-card" style={{ padding: '1.25rem', marginBottom: '1.5rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: '1 1 250px' }}>
          <input 
            type="text" 
            className="input-field" 
            placeholder={`🔍 Search ${activeTab} by name, email, or PRN...`} 
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div style={{ minWidth: '180px' }}>
          <select 
            className="input-field"
            value={selectedDept}
            onChange={(e) => setSelectedDept(e.target.value)}
          >
            {isSuperAdmin && <option value="All">All Departments</option>}
            {availableDepts.map(d => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </div>

        {activeTab === 'students' && (
          <div style={{ minWidth: '150px' }}>
            <select 
              className="input-field"
              value={selectedSem}
              onChange={(e) => setSelectedSem(e.target.value)}
            >
              <option value="All">All Semesters</option>
              {semesters.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
        )}

        {activeTab === 'students' && isSuperAdmin && (
          <div style={{ marginLeft: 'auto' }}>
            <button
              onClick={handleBatchDeleteByFilter}
              disabled={batchDeleteLoading || filteredStudents.length === 0}
              className="btn"
              style={{
                background: 'rgba(239, 68, 68, 0.15)',
                color: '#ef4444',
                border: '1px solid rgba(239, 68, 68, 0.4)',
                padding: '0.55rem 1.1rem',
                fontSize: '0.85rem',
                fontWeight: 600,
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem',
                cursor: filteredStudents.length === 0 ? 'not-allowed' : 'pointer',
                transition: 'all 0.15s ease'
              }}
              title="Permanently delete all students matching current department & semester filter"
            >
              <span>🗑️</span>
              {batchDeleteLoading 
                ? 'Deleting Students...' 
                : `Batch Delete ${selectedDept === 'All' ? 'Filtered Students' : selectedDept.replace(' Engineering', '')} (${filteredStudents.length})`}
            </button>
          </div>
        )}
      </div>

      {/* Table view */}
      {(loading || isUsersLoading) && (teachers.length === 0 && students.length === 0) ? (
        <div className="glass-card" style={{ padding: '3.5rem 2rem', textAlign: 'center' }}>
          <div style={{ fontSize: '2.5rem', marginBottom: '0.75rem' }}>⏳</div>
          <div style={{ fontWeight: 600, fontSize: '1.1rem', color: 'var(--text-primary)' }}>Loading User Directory...</div>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '0.35rem' }}>
            Retrieving registered students & faculty accounts on demand.
          </p>
        </div>
      ) : (
        <div className="glass-card" style={{ padding: 0, overflow: 'visible' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ background: 'rgba(255, 255, 255, 0.05)', borderBottom: '1px solid var(--border-color)' }}>
                {activeTab === 'students' && <th style={{ padding: '1rem 1.5rem', fontWeight: 600 }}>PRN</th>}
                <th style={{ padding: '1rem 1.5rem', fontWeight: 600 }}>Name</th>
                <th style={{ padding: '1rem 1.5rem', fontWeight: 600 }}>Email Address</th>
                <th style={{ padding: '1rem 1.5rem', fontWeight: 600 }}>Department</th>
                {activeTab === 'students' ? (
                  <>
                    <th style={{ padding: '1rem 1.5rem', fontWeight: 600, textAlign: 'center' }}>Sem</th>
                    <th style={{ padding: '1rem 1.5rem', fontWeight: 600, textAlign: 'center' }}>Exams</th>
                  </>
                ) : null}
                <th style={{ padding: '1rem 1.5rem', fontWeight: 600, textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {activeTab === 'teachers' ? (
                filteredTeachers.length === 0 ? (
                  <tr>
                    <td colSpan="4" style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>No teachers match the criteria.</td>
                  </tr>
                ) : (
                  filteredTeachers.map(t => (
                    <tr key={t.uid} style={{ borderBottom: '1px solid var(--border-color)' }}>
                      <td style={{ padding: '1rem 1.5rem', fontWeight: 500 }}>
                        {t.name}
                        {t.suspended && (
                          <span className="badge badge-danger" style={{ marginLeft: '0.5rem', fontSize: '0.7rem' }}>
                            Suspended
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '1rem 1.5rem', color: 'var(--text-secondary)' }}>{t.email}</td>
                      <td style={{ padding: '1rem 1.5rem' }}>
                        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                          {(Array.isArray(t.departments) && t.departments.length > 0 ? t.departments : (t.department ? [t.department] : ['Unassigned'])).map(d => (
                            <span key={d} className="badge badge-info" style={{ fontSize: '0.72rem' }}>{d}</span>
                          ))}
                        </div>
                      </td>
                      <td style={{ padding: '1rem 1.5rem', textAlign: 'right' }}>
                        <ActionMenu actions={[
                          { icon: '✏️', label: 'Edit', onClick: () => setEditUser(t) },
                          { icon: t.suspended ? '✓' : '⊘', label: t.suspended ? 'Unsuspend' : 'Suspend', onClick: () => handleToggleSuspend(t), disabled: actionLoading },
                          { icon: '🔑', label: 'Reset Password', onClick: () => { setResettingUser(t); setResetPasswordMode('email'); setGeneratedResetLink(''); } },
                          'divider',
                          { icon: '🗑️', label: 'Delete User', onClick: () => setDeletingUser(t), danger: true },
                        ]} />
                      </td>
                    </tr>
                  ))
                )
              ) : (
                filteredStudents.length === 0 ? (
                  <tr>
                    <td colSpan="7" style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>No students match the criteria.</td>
                  </tr>
                ) : (
                  filteredStudents.map(s => (
                    <tr key={s.uid} style={{ borderBottom: '1px solid var(--border-color)' }}>
                      <td style={{ padding: '1rem 1.5rem', fontWeight: 600, color: 'var(--primary)' }}>{s.prnNumber || 'N/A'}</td>
                      <td style={{ padding: '1rem 1.5rem', fontWeight: 500 }}>
                        {s.name}
                        {s.suspended && (
                          <span className="badge badge-danger" style={{ marginLeft: '0.5rem', fontSize: '0.7rem' }}>
                            Suspended
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '1rem 1.5rem', color: 'var(--text-secondary)' }}>
                        {s.email}
                        {s.emailVerified ? (
                          <span className="badge badge-success" style={{ marginLeft: '0.4rem', fontSize: '0.65rem' }}>✓ Verified</span>
                        ) : (
                          <span className="badge badge-warning" style={{ marginLeft: '0.4rem', fontSize: '0.65rem', background: '#fef3c7', color: '#92400e' }}>⏳ Unverified</span>
                        )}
                      </td>
                      <td style={{ padding: '1rem 1.5rem' }}>
                        <span className="badge badge-warning" style={{ fontSize: '0.75rem', color: '#78350f', background: '#fef3c7' }}>{s.department}</span>
                      </td>
                      <td style={{ padding: '1rem 1.5rem', textAlign: 'center', fontWeight: 600 }}>{s.semester ? s.semester.replace('Semester ', 'S') : 'N/A'}</td>
                      <td style={{ padding: '1rem 1.5rem', textAlign: 'center', fontWeight: 600 }}>
                        <span className="badge badge-info" style={{ borderRadius: '50%', width: '22px', height: '22px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.75rem' }}>
                          {getStudentExamsCount(s.uid)}
                        </span>
                      </td>
                      <td style={{ padding: '1rem 1.5rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          className="btn btn-secondary"
                          style={{
                            padding: '0.25rem 0.55rem',
                            fontSize: '0.75rem',
                            marginRight: '0.5rem',
                            color: '#10b981',
                            borderColor: 'rgba(16, 185, 129, 0.45)',
                            background: 'rgba(16, 185, 129, 0.08)'
                          }}
                          onClick={() => handleClearUnusualActivity(s)}
                          disabled={actionLoading}
                          title="Instant unblock, reset password to Student@12345, and clear proctoring locks"
                        >
                          ⚡ Quick Unblock
                        </button>
                        <ActionMenu actions={[
                          { icon: '🔓', label: 'Clear Lockout / Unusual Activity', onClick: () => handleClearUnusualActivity(s), disabled: actionLoading, success: true },
                          { icon: s.emailVerified ? '✉️' : '✅', label: s.emailVerified ? 'Revoke Verification' : 'Verify Email', onClick: () => handleToggleVerifyEmail(s), disabled: actionLoading, success: !s.emailVerified },
                          { icon: '✏️', label: 'Edit', onClick: () => setEditUser(s) },
                          { icon: s.suspended ? '✓' : '⊘', label: s.suspended ? 'Unsuspend' : 'Suspend', onClick: () => handleToggleSuspend(s), disabled: actionLoading },
                          { icon: '🔑', label: 'Reset Password', onClick: () => { setResettingUser(s); setResetPasswordMode('email'); setGeneratedResetLink(''); } },
                          'divider',
                          { icon: '🗑️', label: 'Delete User', onClick: () => setDeletingUser(s), danger: true },
                        ]} />
                      </td>
                    </tr>
                  ))
                )
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* CREATE MODAL */}
      {showCreateModal && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000
        }}>
          <div className="glass-card fade-in" style={{ padding: '2rem', width: '90%', maxWidth: '450px' }}>
            <h3 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '1rem' }}>Register New User Profile</h3>
            
            {isSuperAdmin && (
              <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem' }}>
                <button 
                  type="button"
                  className={`btn ${createRole === 'teacher' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, padding: '0.4rem', fontSize: '0.8rem' }}
                  onClick={() => setCreateRole('teacher')}
                >
                  Teacher
                </button>
                <button 
                  type="button"
                  className={`btn ${createRole === 'hod' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, padding: '0.4rem', fontSize: '0.8rem' }}
                  onClick={() => setCreateRole('hod')}
                >
                  HOD
                </button>
                <button 
                  type="button"
                  className={`btn ${createRole === 'student' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, padding: '0.4rem', fontSize: '0.8rem' }}
                  onClick={() => setCreateRole('student')}
                >
                  Student
                </button>
                <button 
                  type="button"
                  className={`btn ${createRole === 'admin' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, padding: '0.4rem', fontSize: '0.8rem' }}
                  onClick={() => setCreateRole('admin')}
                >
                  Admin
                </button>
              </div>
            )}

            <form onSubmit={handleCreateUserSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Full Name</label>
                <input 
                  type="text" 
                  className="input-field" 
                  placeholder="e.g. Ramesh Deshmukh" 
                  value={newName} 
                  onChange={(e) => setNewName(e.target.value)} 
                  required
                />
              </div>

              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Email Address</label>
                <input 
                  type="email" 
                  className="input-field" 
                  placeholder={createRole === 'admin' ? 'e.g. admin@dnyanshree.edu.in' : 'e.g. ramesh@dnyanshree.edu.in'} 
                  value={newEmail} 
                  onChange={(e) => setNewEmail(e.target.value)} 
                  required
                />
              </div>

              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Initial Password</label>
                <input 
                  type="password" 
                  className="input-field" 
                  placeholder="At least 6 characters" 
                  value={newPassword} 
                  onChange={(e) => setNewPassword(e.target.value)} 
                  required
                />
              </div>

              {createRole === 'admin' ? (
                <div style={{
                  padding: '0.75rem',
                  borderRadius: '8px',
                  background: 'rgba(79, 70, 229, 0.1)',
                  border: '1px solid rgba(79, 70, 229, 0.25)',
                  fontSize: '0.82rem',
                  color: 'var(--primary)'
                }}>
                  👑 <strong>Super Admin Scope:</strong> College Administration (No course/semester required)
                </div>
              ) : createRole === 'teacher' ? (
                <div>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                    Assigned Teaching Branch(es):
                  </label>
                  <p style={{ fontSize: '0.74rem', color: 'var(--text-muted)', margin: '0 0 0.4rem 0' }}>
                    Select all academic departments this faculty member teaches:
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: '140px', overflowY: 'auto', padding: '0.5rem', background: 'rgba(0,0,0,0.12)', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                    {departments.map(d => (
                      <label key={d} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.82rem', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={newDepts.includes(d)}
                          onChange={() => toggleNewDept(d)}
                        />
                        <span>{d}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ) : (
                <div>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Department</label>
                  <select 
                    className="input-field"
                    value={newDept}
                    onChange={(e) => setNewDept(e.target.value)}
                  >
                    {availableDepts.map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
              )}

              {createRole === 'student' && (
                <>
                  <div>
                    <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>PRN Number / Roll No.</label>
                    <input 
                      type="text" 
                      className="input-field" 
                      placeholder="e.g. 210101001" 
                      value={newPrn} 
                      onChange={(e) => setNewPrn(e.target.value)} 
                      required
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Semester</label>
                    <select 
                      className="input-field"
                      value={newSem}
                      onChange={(e) => setNewSem(e.target.value)}
                    >
                      {semesters.map(s => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Phone Number</label>
                    <input 
                      type="text" 
                      className="input-field" 
                      placeholder="e.g. +919876543210" 
                      value={newPhone} 
                      onChange={(e) => setNewPhone(e.target.value)} 
                    />
                  </div>
                </>
              )}

              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.75rem' }}>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={actionLoading}>
                  {actionLoading ? 'Creating...' : '➕ Create Account'}
                </button>
                <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setShowCreateModal(false)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT MODAL */}
      {editUser && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000
        }}>
          <div className="glass-card fade-in" style={{ padding: '2rem', width: '90%', maxWidth: '450px' }}>
            <h3 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '1rem' }}>Edit {editUser.role === 'teacher' ? 'Teacher' : 'Student'} Profile</h3>
            
            <form onSubmit={handleEditUserSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Full Name</label>
                <input 
                  type="text" 
                  className="input-field" 
                  value={editUser.name} 
                  onChange={(e) => setEditUser({ ...editUser, name: e.target.value })} 
                  required
                />
              </div>

              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Email Address</label>
                <input 
                  type="email" 
                  className="input-field" 
                  value={editUser.email} 
                  onChange={(e) => setEditUser({ ...editUser, email: e.target.value })} 
                  required
                />
              </div>

              {editUser.role === 'student' && (
                <div>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>PRN Number / Roll No.</label>
                  <input 
                    type="text" 
                    className="input-field" 
                    placeholder="e.g. 210101001" 
                    value={editUser.prnNumber || ''} 
                    onChange={(e) => setEditUser({ ...editUser, prnNumber: e.target.value })} 
                  />
                </div>
              )}

              {editUser.role === 'teacher' ? (
                <div>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                    Assigned Teaching Branch(es):
                  </label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: '140px', overflowY: 'auto', padding: '0.5rem', background: 'rgba(0,0,0,0.12)', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                    {departments.map(d => {
                      const current = Array.isArray(editUser.departments) && editUser.departments.length > 0
                        ? editUser.departments
                        : (editUser.department ? [editUser.department] : []);
                      const isChecked = current.includes(d);
                      return (
                        <label key={d} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.82rem', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => {
                              let updated;
                              if (isChecked) {
                                updated = current.length > 1 ? current.filter(x => x !== d) : current;
                              } else {
                                updated = [...current, d];
                              }
                              setEditUser({
                                ...editUser,
                                departments: updated,
                                department: updated[0] || editUser.department
                              });
                            }}
                          />
                          <span>{d}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Department</label>
                  <select 
                    className="input-field"
                    value={editUser.department}
                    onChange={(e) => setEditUser({ ...editUser, department: e.target.value })}
                  >
                    {availableDepts.map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
              )}

              {editUser.role === 'student' && (
                <>
                  <div>
                    <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Semester</label>
                    <select 
                      className="input-field"
                      value={editUser.semester || 'Semester 7'}
                      onChange={(e) => setEditUser({ ...editUser, semester: e.target.value })}
                    >
                      {semesters.map(s => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Phone Number</label>
                    <input 
                      type="text" 
                      className="input-field" 
                      value={editUser.phoneNumber || ''} 
                      onChange={(e) => setEditUser({ ...editUser, phoneNumber: e.target.value })} 
                    />
                  </div>
                </>
              )}

              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.75rem' }}>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={actionLoading}>
                  {actionLoading ? 'Saving...' : '💾 Save Changes'}
                </button>
                <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setEditUser(null)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* PASSWORD RESET MODAL */}
      {resettingUser && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000
        }}>
          <div className="glass-card fade-in" style={{ padding: '2rem', width: '90%', maxWidth: '450px' }}>
            <h3 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '0.5rem' }}>Reset Password</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', marginBottom: '1.25rem' }}>
              Configure credential recovery settings for <strong>{resettingUser.name}</strong> ({resettingUser.email}).
            </p>

            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem' }}>
              <button 
                type="button"
                className={`btn ${resetPasswordMode === 'email' ? 'btn-primary' : 'btn-secondary'}`}
                style={{ flex: 1, padding: '0.4rem', fontSize: '0.85rem' }}
                onClick={() => { setResetPasswordMode('email'); setGeneratedResetLink(''); }}
              >
                Reset Link / Email
              </button>
              <button 
                type="button"
                className={`btn ${resetPasswordMode === 'force' ? 'btn-primary' : 'btn-secondary'}`}
                style={{ flex: 1, padding: '0.4rem', fontSize: '0.85rem' }}
                onClick={() => { setResetPasswordMode('force'); setGeneratedResetLink(''); }}
              >
                Force New Password
              </button>
            </div>

            <form onSubmit={handlePasswordResetSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {resetPasswordMode === 'email' ? (
                <div>
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    Generating a password reset link lets Firebase securely verify the user's identity. 
                    A link will be generated that you can copy and send to the user directly.
                  </p>
                  
                  {generatedResetLink && (
                    <div style={{ marginTop: '1rem', padding: '0.75rem', background: 'rgba(0,0,0,0.2)', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                      <label style={{ fontSize: '0.75rem', color: 'var(--primary)', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Reset URL (Copy and Share):</label>
                      <input 
                        type="text" 
                        readOnly 
                        className="input-field" 
                        value={generatedResetLink} 
                        onClick={(e) => e.target.select()}
                        style={{ fontSize: '0.8rem', background: 'rgba(255,255,255,0.05)', color: 'var(--text-primary)' }}
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.3rem' }}>Set New Password</label>
                  <input 
                    type="password" 
                    className="input-field" 
                    placeholder="Enter at least 6 characters" 
                    value={newForcedPassword} 
                    onChange={(e) => setNewForcedPassword(e.target.value)} 
                    required
                  />
                  <p style={{ fontSize: '0.75rem', color: 'var(--color-warning-text)', marginTop: '0.4rem', lineHeight: 1.3 }}>
                    ⚠️ This immediately overwrites the user's password in Firebase. Make sure to share the new password with them.
                  </p>
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.75rem' }}>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={actionLoading}>
                  {actionLoading ? 'Processing...' : resetPasswordMode === 'email' ? '🔗 Generate Link' : '💾 Update Password'}
                </button>
                <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setResettingUser(null)}>Done / Close</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE CONFIRM MODAL */}
      {deletingUser && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000
        }}>
          <div className="glass-card fade-in" style={{ padding: '2rem', width: '90%', maxWidth: '400px', border: '1px solid rgba(239, 68, 68, 0.4)' }}>
            <h3 style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--color-danger)', marginBottom: '0.75rem' }}>Confirm Delete User</h3>
            <p style={{ color: 'var(--text-primary)', fontSize: '0.9rem', lineHeight: 1.5, marginBottom: '1.25rem' }}>
              Are you sure you want to completely delete the account for <strong>{deletingUser.name}</strong> ({deletingUser.email})? 
              <br /><br />
              This will remove their profile from the database and **permanently delete their login credentials** from Firebase Auth. This action cannot be undone.
            </p>

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <button className="btn btn-danger" style={{ flex: 1 }} onClick={handleDeleteUserConfirm} disabled={actionLoading}>
                {actionLoading ? 'Deleting...' : '🗑️ Yes, Delete User'}
              </button>
              <button className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setDeletingUser(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default UserManagement;
