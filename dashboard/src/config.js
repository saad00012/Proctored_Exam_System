// Centralized API configuration for the dashboard
// When running locally on localhost/LAN, use local backend on port 5000; in production use Render URL
const isLocalhost = typeof window !== 'undefined' && (
  window.location.hostname === 'localhost' || 
  window.location.hostname === '127.0.0.1' ||
  window.location.hostname === '0.0.0.0' ||
  window.location.hostname.startsWith('192.168.') ||
  window.location.hostname.startsWith('10.') ||
  window.location.hostname.endsWith('.local')
);

const API_BASE_URL = isLocalhost 
  ? (typeof window !== 'undefined' && window.location.hostname.startsWith('192.168.') 
      ? `http://${window.location.hostname}:5000` 
      : 'http://localhost:5000') 
  : (import.meta.env.VITE_API_URL || 'https://proctored-exam-system-3z35.onrender.com');

export default API_BASE_URL;
