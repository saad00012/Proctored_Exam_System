/**
 * Dashboard Telemetry Utility  — Zero-Firebase-Read Architecture
 * ================================================================
 * Tracks all dashboard Firestore reads/writes in-memory and reports
 * them to the backend via POST /admin/telemetry/event (not Firestore).
 * 
 * WHY: Sending telemetry TO Firestore costs Firebase reads to view.
 *      Sending to our backend → stored in Redis → costs 0 Firebase reads.
 * 
 * BACKWARD COMPATIBILITY:
 * - All previously exported functions still exist with same signatures.
 * - `flushTelemetryToFirestore` now POSTs to backend (name kept for compat).
 * - `getLocalSessionMetrics` still works for real-time local badge.
 */

import API_BASE_URL from '../config';

// ─── Session State ────────────────────────────────────────────────────────────

const sessionMetrics = {
  activeTab: 'overview',
  userEmail: 'anonymous',
  userName: 'Anonymous',
  userRole: 'faculty',
  authToken: null,         // Firebase ID token for authenticating the report
  tabReads: {
    overview: 0,
    live: 0,
    history: 0,
    papers: 0,
    questionbank: 0,
    students: 0,
    users: 0,
    settings: 0,
    maintenance: 0,
    auditlog: 0,
    broadcast: 0,
    archive: 0,
    analytics: 0,
  },
  totalReads: 0,
  totalWrites: 0,
  totalDeletes: 0,
  lastSyncAt: Date.now(),
};

// Pending buffer (batched every 15 seconds for responsiveness, not 60s)
let pendingBuffer = {
  readsToAdd: 0,
  writesToAdd: 0,
  deletesToAdd: 0,
  tabBreakdown: {},     // { tabName: { reads, writes, deletes } }
};

let syncTimer = null;
let isFlushing = false;

// ─── Configuration ────────────────────────────────────────────────────────────

/**
 * Set authenticated user info and auth token for telemetry reporting.
 * Call this once after login (AppContext already calls this via setTelemetryUser).
 */
export function setTelemetryUser(user, role) {
  if (!user) return;
  sessionMetrics.userEmail = user.email || user.uid || 'unknown';
  sessionMetrics.userName = user.name || user.displayName || (user.email ? user.email.split('@')[0] : 'User');
  sessionMetrics.userRole = role || 'faculty';
}

/**
 * Inject the Firebase ID token so telemetry reports can be authenticated.
 * Call this after getAuthToken() resolves in AppContext.
 */
export function setTelemetryAuthToken(token) {
  sessionMetrics.authToken = token;
}

/**
 * Update the active tab for attribution.
 */
export function setTelemetryActiveTab(tabName) {
  if (tabName) sessionMetrics.activeTab = tabName;
}

// ─── Tracking Functions ───────────────────────────────────────────────────────

/**
 * Track Firestore document READS and attribute to current tab.
 * Drop-in replacement for the old API — same signature.
 * @param {number} count       - Number of documents read
 * @param {string} [customTab] - Override tab attribution
 */
export function trackDocumentReads(count = 1, customTab = null) {
  if (!count || count <= 0) return;
  const tab = customTab || sessionMetrics.activeTab || 'overview';

  sessionMetrics.totalReads += count;
  sessionMetrics.tabReads[tab] = (sessionMetrics.tabReads[tab] || 0) + count;

  pendingBuffer.readsToAdd += count;
  if (!pendingBuffer.tabBreakdown[tab]) pendingBuffer.tabBreakdown[tab] = { reads: 0, writes: 0, deletes: 0 };
  pendingBuffer.tabBreakdown[tab].reads += count;

  scheduleBatchFlush();
}

/**
 * Track Firestore WRITE operations (setDoc, updateDoc, addDoc).
 * @param {number} count - Number of documents written
 * @param {string} [customTab]
 */
export function trackDocumentWrites(count = 1, customTab = null) {
  if (!count || count <= 0) return;
  const tab = customTab || sessionMetrics.activeTab || 'overview';

  sessionMetrics.totalWrites += count;

  pendingBuffer.writesToAdd += count;
  if (!pendingBuffer.tabBreakdown[tab]) pendingBuffer.tabBreakdown[tab] = { reads: 0, writes: 0, deletes: 0 };
  pendingBuffer.tabBreakdown[tab].writes += count;

  scheduleBatchFlush();
}

/**
 * Track Firestore DELETE operations.
 * @param {number} count - Number of documents deleted
 * @param {string} [customTab]
 */
export function trackDocumentDeletes(count = 1, customTab = null) {
  if (!count || count <= 0) return;
  const tab = customTab || sessionMetrics.activeTab || 'overview';

  sessionMetrics.totalDeletes += count;

  pendingBuffer.deletesToAdd += count;
  if (!pendingBuffer.tabBreakdown[tab]) pendingBuffer.tabBreakdown[tab] = { reads: 0, writes: 0, deletes: 0 };
  pendingBuffer.tabBreakdown[tab].deletes += count;

  scheduleBatchFlush();
}

// ─── Flush / Sync ─────────────────────────────────────────────────────────────

function scheduleBatchFlush() {
  if (!syncTimer) {
    // Flush after 15 seconds of inactivity (more responsive than 60s)
    syncTimer = setTimeout(() => {
      flushTelemetryToFirestore().catch(() => {});
    }, 15000);
  }
}

/**
 * Send buffered telemetry events to backend via POST /admin/telemetry/event.
 * Name kept as "flushTelemetryToFirestore" for backward compatibility with
 * components that import and call this directly (ResourceAnalytics.jsx).
 * 
 * Cost: 0 Firebase reads. Data stored in Redis on backend.
 */
export async function flushTelemetryToFirestore() {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }

  const totalOps = pendingBuffer.readsToAdd + pendingBuffer.writesToAdd + pendingBuffer.deletesToAdd;
  if (totalOps === 0) return;
  if (isFlushing) return; // Prevent double-flush

  isFlushing = true;

  // Snapshot and clear buffer
  const reads = pendingBuffer.readsToAdd;
  const writes = pendingBuffer.writesToAdd;
  const deletes = pendingBuffer.deletesToAdd;
  const tabSnapshot = { ...pendingBuffer.tabBreakdown };

  pendingBuffer.readsToAdd = 0;
  pendingBuffer.writesToAdd = 0;
  pendingBuffer.deletesToAdd = 0;
  pendingBuffer.tabBreakdown = {};

  try {
    const token = sessionMetrics.authToken;
    if (!token) {
      // No auth token yet — restore buffer and retry later
      pendingBuffer.readsToAdd += reads;
      pendingBuffer.writesToAdd += writes;
      pendingBuffer.deletesToAdd += deletes;
      for (const [tab, counts] of Object.entries(tabSnapshot)) {
        if (!pendingBuffer.tabBreakdown[tab]) pendingBuffer.tabBreakdown[tab] = { reads: 0, writes: 0, deletes: 0 };
        pendingBuffer.tabBreakdown[tab].reads += counts.reads || 0;
        pendingBuffer.tabBreakdown[tab].writes += counts.writes || 0;
        pendingBuffer.tabBreakdown[tab].deletes += counts.deletes || 0;
      }
      return;
    }

    // Send one batch event per tab that had activity
    const tabEntries = Object.entries(tabSnapshot);

    if (tabEntries.length === 0 && reads > 0) {
      // Fallback: send as single event under current active tab
      tabEntries.push([sessionMetrics.activeTab || 'overview', { reads, writes: 0, deletes: 0 }]);
    }

    const sendPromises = tabEntries.map(([tab, counts]) => {
      const tabTotal = (counts.reads || 0) + (counts.writes || 0) + (counts.deletes || 0);
      if (tabTotal === 0) return Promise.resolve();

      // Dominant operation for this tab batch
      const op = counts.reads > 0 ? 'read' : counts.writes > 0 ? 'write' : 'delete';

      return fetch(`${API_BASE_URL}/admin/telemetry/event`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({
          operation: op,
          tab,
          count: tabTotal,
          actorName: sessionMetrics.userName,
        }),
      }).catch(() => {}); // Fire and forget — never break the UI
    });

    await Promise.allSettled(sendPromises);
    sessionMetrics.lastSyncAt = Date.now();
  } catch (err) {
    // Restore buffer on failure so data isn't lost
    pendingBuffer.readsToAdd += reads;
    pendingBuffer.writesToAdd += writes;
    pendingBuffer.deletesToAdd += deletes;
    for (const [tab, counts] of Object.entries(tabSnapshot)) {
      if (!pendingBuffer.tabBreakdown[tab]) pendingBuffer.tabBreakdown[tab] = { reads: 0, writes: 0, deletes: 0 };
      pendingBuffer.tabBreakdown[tab].reads += counts.reads || 0;
      pendingBuffer.tabBreakdown[tab].writes += counts.writes || 0;
      pendingBuffer.tabBreakdown[tab].deletes += counts.deletes || 0;
    }
  } finally {
    isFlushing = false;
  }
}

// ─── Accessors ────────────────────────────────────────────────────────────────

/**
 * Returns the current client's live session metrics for the live badge.
 * Same API as before — backward compatible.
 */
export function getLocalSessionMetrics() {
  return { ...sessionMetrics };
}

// ─── Beforeunload flush ───────────────────────────────────────────────────────

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    const totalOps = pendingBuffer.readsToAdd + pendingBuffer.writesToAdd + pendingBuffer.deletesToAdd;
    if (totalOps > 0 && sessionMetrics.authToken) {
      // Use fetch with keepalive:true for reliable tab-close reporting
      // sendBeacon can't set Authorization header, so we use fetch+keepalive
      const payload = JSON.stringify({
        operation: pendingBuffer.readsToAdd > 0 ? 'read' : pendingBuffer.writesToAdd > 0 ? 'write' : 'delete',
        tab: sessionMetrics.activeTab || 'overview',
        count: totalOps,
        actorName: sessionMetrics.userName,
      });
      fetch(`${API_BASE_URL}/admin/telemetry/event`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${sessionMetrics.authToken}`,
        },
        body: payload,
        keepalive: true, // Key flag: allows request to outlive page close
      }).catch(() => {});
    }
  });
}
