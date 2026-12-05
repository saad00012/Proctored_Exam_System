import React, { useState } from 'react';
import { signInWithEmailAndPassword, createUserWithEmailAndPassword, updateProfile, signOut } from 'firebase/auth';
import { auth } from '../firebase';
import API_BASE_URL from '../config';
import { useApp } from '../context/AppContext';

function Login({ onLoginSuccess }) {
  const { departments = [] } = useApp() || {};
  const [isLogin, setIsLogin] = useState(true);
  const [name, setName] = useState('');
  const [department, setDepartment] = useState(departments[0] || 'AI & DS Engineering');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (isLogin) {
      // Sign In Flow
      if (!email || !password) {
        setError('Please fill in all fields.');
        return;
      }

      setLoading(true);

      try {
        const userCredential = await signInWithEmailAndPassword(auth, email, password);
        const user = userCredential.user;
        
        const token = await user.getIdToken();

        // Prevent student accounts from entering teacher dashboard via VPS API
        const meRes = await fetch(`${API_BASE_URL}/api/me`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (meRes.ok) {
          const meData = await meRes.json();
          if (meData.user?.role === 'student') {
            await signOut(auth);
            setError('Access Denied: Student accounts cannot access the Teacher Dashboard. Please use the mobile app.');
            setLoading(false);
            return;
          }
        }
        
        console.log("✅ Logged in successfully with Firebase Auth.");
        onLoginSuccess({
          uid: user.uid,
          email: user.email,
          name: user.displayName || 'Teacher',
          token: token
        });
      } catch (err) {
        console.error("Sign-in error:", err);
        setError(err.message || 'Authentication failed. Please check your credentials.');
      } finally {
        setLoading(false);
      }
    } else {
      // Registration Flow (Faculty / Admin Sign Up)
      const isAdminEmail = email.trim().toLowerCase().startsWith('admin');
      if (!name || !email || !password || (!department && !isAdminEmail)) {
        setError('All required fields must be filled.');
        return;
      }

      const domain = email.substring(email.lastIndexOf("@") + 1).trim().toLowerCase();
      setLoading(true);

      try {
        // 1. Verify email domain matches allowed domains via VPS API
        const domRes = await fetch(`${API_BASE_URL}/api/check-domain?domain=${encodeURIComponent(domain)}`);
        const domData = await domRes.json().catch(() => ({ allowed: false }));
        if (!domData.allowed) {
          setError(`Registration blocked: @${domain} is not a whitelisted college domain.`);
          setLoading(false);
          return;
        }

        // 2. Create Firebase Auth user
        const userCredential = await createUserWithEmailAndPassword(auth, email, password);
        const user = userCredential.user;

        // 3. Set display name profile
        await updateProfile(user, { displayName: name });
        
        const token = await user.getIdToken();

        // 4. Create user profile via backend API to delegate role assignment and verification
        const profileResponse = await fetch(`${API_BASE_URL}/create-profile`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            name: name,
            phoneNumber: '0000000000',
            role: isAdminEmail ? 'superadmin' : 'teacher',
            department: isAdminEmail ? 'Administration' : department,
            semester: 'N/A'
          })
        });

        if (!profileResponse.ok) {
          const errData = await profileResponse.json();
          throw new Error(errData.error || 'Failed to create user profile on backend.');
        }

        console.log(`✅ ${isAdminEmail ? 'Admin' : 'Faculty'} registered & logged in successfully with Firebase.`);
        
        onLoginSuccess({
          uid: user.uid,
          email: user.email,
          name: name,
          token: token
        });
      } catch (err) {
        console.error("Registration error:", err);
        setError(err.message || 'Registration failed. Please check your details.');
      } finally {
        setLoading(false);
      }
    }
  };

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: '100vh',
      padding: '1rem'
    }}>
      <div className="glass-card" style={{
        maxWidth: '420px',
        width: '100%',
        padding: '2.5rem',
        textAlign: 'center'
      }}>
        <div style={{ marginBottom: '2rem' }}>
          <h1 style={{ fontSize: '2rem', fontWeight: 800, letterSpacing: '-0.03em', marginBottom: '0.5rem' }}>
            DIET <span style={{ color: 'var(--primary)' }}>Proctor</span>
          </h1>
          <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
            {isLogin ? 'Sign in to Teacher Management Portal' : 'Register New Faculty Account'}
          </p>
        </div>

        {error && (
          <div style={{
            background: 'var(--color-danger-bg)',
            border: '1px solid rgba(239, 68, 68, 0.2)',
            color: '#fca5a5',
            padding: '0.75rem',
            borderRadius: '10px',
            fontSize: '0.85rem',
            marginBottom: '1.5rem',
            textAlign: 'left'
          }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', textAlign: 'left' }}>
          
          {!isLogin && (
            <>
              <div>
                <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
                  Full Name
                </label>
                <input
                  type="text"
                  className="input-field"
                  placeholder="e.g. Prof. Ramesh Patil"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={loading}
                  required
                />
              </div>
              
              {email.trim().toLowerCase().startsWith('admin') ? (
                <div style={{
                  padding: '0.75rem',
                  borderRadius: '8px',
                  background: 'rgba(79, 70, 229, 0.1)',
                  border: '1px solid rgba(79, 70, 229, 0.25)',
                  fontSize: '0.82rem',
                  color: 'var(--primary)',
                  textAlign: 'left'
                }}>
                  👑 <strong>Super Admin Account</strong><br/>
                  <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                    Scope: College-wide Administration (No course/semester required)
                  </span>
                </div>
              ) : (
                <div>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
                    Faculty Department
                  </label>
                  <select
                    className="input-field"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    disabled={loading}
                    required
                  >
                    {departments.map((d) => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )}

          <div>
            <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
              College Email
            </label>
            <input
              type="email"
              className="input-field"
              placeholder="e.g. name@dnyanshree.edu.in"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={loading}
              required
            />
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
              <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 500 }}>
                Password
              </label>
              {isLogin && (
                <button
                  type="button"
                  onClick={async () => {
                    if (!email.trim()) {
                      setError('Please enter your college email above first, then click Forgot Password.');
                      return;
                    }
                    setLoading(true);
                    setError('');
                    try {
                      const { sendPasswordResetEmail } = await import('firebase/auth');
                      await sendPasswordResetEmail(auth, email.trim());
                      alert(`Password reset link sent! Check your inbox for ${email.trim()}.`);
                    } catch (err) {
                      setError(err.message || 'Failed to send password reset email.');
                    } finally {
                      setLoading(false);
                    }
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--primary)',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    padding: 0,
                    textDecoration: 'underline'
                  }}
                  disabled={loading}
                >
                  Forgot Password?
                </button>
              )}
            </div>
            <input
              type="password"
              className="input-field"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={loading}
              required
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary pulse-primary"
            style={{ width: '100%', marginTop: '1rem', padding: '0.85rem' }}
            disabled={loading}
          >
            {loading ? 'Processing...' : isLogin ? 'Sign In' : 'Create Account'}
          </button>
        </form>

        <div style={{ marginTop: '2rem', borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
          <button 
            type="button" 
            className="btn btn-secondary" 
            style={{ width: '100%', padding: '0.6rem', fontSize: '0.85rem' }}
            onClick={() => {
              setIsLogin(!isLogin);
              setError('');
            }}
            disabled={loading}
          >
            {isLogin ? 'Create an account' : 'Already have an account? Sign In'}
          </button>
          <div style={{ marginTop: '1.5rem', paddingTop: '1.25rem', borderTop: '1px solid var(--border-color)' }}>
            <a
              href="/download"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '0.75rem 1rem',
                borderRadius: '12px',
                background: 'linear-gradient(135deg, rgba(79, 70, 229, 0.08), rgba(99, 102, 241, 0.04))',
                border: '1px solid rgba(79, 70, 229, 0.2)',
                textDecoration: 'none',
                color: 'var(--text-primary)',
                transition: 'all 0.2s ease'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', textAlign: 'left' }}>
                <div style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '10px',
                  background: 'rgba(79, 70, 229, 0.15)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '1.2rem',
                  flexShrink: 0
                }}>
                  📱
                </div>
                <div>
                  <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--primary)' }}>
                    Student Mobile App
                  </div>
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                    Download Latest APK (v3.0)
                  </div>
                </div>
              </div>
              <span style={{ fontSize: '0.9rem', color: 'var(--primary)', fontWeight: 'bold' }}>
                ↓
              </span>
            </a>
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.75rem', textAlign: 'center' }}>
            Restricted to whitelisted college email domains.
          </p>
        </div>
      </div>
    </div>
  );
}

export default Login;
