require('./loggerSetup');
const express = require('express');
const cors = require('cors');
require('dotenv').config();

const requestLogger = require('./middleware/logger');
const authRoutes = require('./routes/auth');
const examRoutes = require('./routes/exam');
const violationRoutes = require('./routes/violations');
const paperRoutes = require('./routes/papers');
const teacherRoutes = require('./routes/teacher');
const adminRoutes = require('./routes/admin');
const archiveRoutes = require('./routes/archive');
const dashboardApiRoutes = require('./routes/dashboardApi');
const { startSweepService } = require('./services/sweepService');
const { startWeeklyBackupService } = require('./services/weeklyBackupService');

const app = express();
app.set('trust proxy', 1); // Required behind Render/reverse proxies so express-rate-limit reads real client IP
app.set('etag', false); // Disable 304 caching for live dashboard updates
const PORT = process.env.PORT || 5000;
const rateLimit = require('express-rate-limit');

const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  'https://exam.dnyanshree.edu.in',
  'http://exam.dnyanshree.edu.in',
  ...(process.env.DASHBOARD_URL ? [process.env.DASHBOARD_URL] : [])
];

// Standard Middlewares
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.some(o => origin.startsWith(o)) || origin.includes('dnyanshree.edu.in')) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  }
}));
app.use(express.json());
app.use(requestLogger);

// Root Health Check Endpoint
app.get('/', (req, res) => {
  res.json({
    status: 'online',
    service: 'Proctored Exam Backend API',
    timestamp: new Date().toISOString()
  });
});

// Rate Limiters
// General limiter skips all exam endpoints to support shared NAT/hotspots/lab networks
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 2000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    // Exam routes require individual Firebase Auth tokens; do not rate-limit by IP
    const examPaths = [
      '/start-exam',
      '/auto-submit',
      '/sync-batch-answers',
      '/report-violation',
      '/submit-answer',
      '/student/results',
      '/api/student/',
      '/api/me',
      '/heartbeat',
      '/papers',
      '/ping'
    ];
    return examPaths.some(path => req.path.startsWith(path));
  }
});

const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/broadcast-notice' || req.path === '/app-version' || req.path === '/maintenance'
});

app.use(generalLimiter);
app.use('/admin', adminLimiter);

// ── Route-Level Telemetry Attribution Middleware ──────────────────────────────
// Records which authenticated user triggered which backend route.
// Excludes telemetry routes themselves (avoid infinite loop).
// Cost: 0 Firebase reads. Data stored in Redis.
const { recordBackendOp: _recordRouteOp } = require('./middleware/telemetry');
app.use((req, res, next) => {
  // Only track authenticated routes (req.user populated by verifyToken)
  res.on('finish', () => {
    if (req.path.includes('/telemetry/')) return; // Skip telemetry self-reporting

    let userReq = req;
    if (!req.user) {
      if (req.path === '/register-check') {
        userReq = {
          user: {
            uid: 'anonymous_registration',
            email: req.body?.email || 'unregistered@student',
            role: 'guest',
            name: 'Registration Check'
          }
        };
      } else {
        return; // Skip health checks and static pings
      }
    }

    // Map path to a logical collection name for attribution
    const path = req.path;
    let collection = 'api';
    if (path.includes('start-exam') || path.includes('heartbeat') || path.includes('auto-submit')) collection = 'exam_session';
    else if (path.includes('violation')) collection = 'violations';
    else if (path.includes('papers')) collection = 'papers';
    else if (path.includes('users') || path.includes('register-check')) collection = 'users';
    else if (path.includes('archive')) collection = 'archive';
    else if (path.includes('audit')) collection = 'audit_logs';
    else if (path.includes('broadcast')) collection = 'settings';

    const method = req.method;
    const op = method === 'GET' ? 'read' : method === 'DELETE' ? 'delete' : 'write';

    // Fire-and-forget (never block the response)
    _recordRouteOp(userReq, op, collection, 1).catch(() => {});
  });
  next();
});

// Mount Routes
app.use('/', authRoutes);
app.use('/', examRoutes);
app.use('/', violationRoutes);
app.use('/', paperRoutes);
app.use('/teacher', teacherRoutes);
app.use('/admin', adminRoutes);
app.use('/', archiveRoutes);
app.use('/', dashboardApiRoutes);

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('Unhandled Server Error:', err);
  res.status(500).json({ error: 'Internal Server Error' });
});

// Start Background Auto-Submit Sweep (Throttled to 3 minutes to avoid burning Firestore read quotas)
startSweepService(180000);

// Start Automated Weekly Archival Service
startWeeklyBackupService();














// Start Server
app.listen(PORT, () => {
  console.log(`🚀 Proctored Exam API Server running on http://localhost:${PORT}`);
});

module.exports = app;
