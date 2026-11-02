import { doc, setDoc, increment } from 'firebase/firestore';
import { db } from '../firebase';

// In-memory session tracking for current client
const sessionMetrics = {
  activeTab: 'overview',
  userEmail: 'anonymous',
  userName: 'Anonymous',
  userRole: 'faculty',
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
    archive: 0
  },
  totalReads: 0,
  lastSyncAt: Date.now()
};

// Queue for buffered sync to prevent write spam
let pendingWrites = {
  readsToAdd: 0,
  tabBreakdown: {}
};
let syncTimer = null;

/**
 * Configure user info for the telemetry session
 */
export function setTelemetryUser(user, role) {
  if (!user) return;
  sessionMetrics.userEmail = user.email || user.uid || 'unknown';
  sessionMetrics.userName = user.name || (user.email ? user.email.split('@')[0] : 'User');
  sessionMetrics.userRole = role || 'faculty';
}

/**
 * Update the active tab currently being viewed
 */
export function setTelemetryActiveTab(tabName) {
  if (tabName) {
    sessionMetrics.activeTab = tabName;
  }
}

/**
 * Record document reads and attribute them to the current user and active tab
 * @param {number} count Number of documents read
 * @param {string} [customTab] Optional override for tab attribution
 */
export function trackDocumentReads(count = 1, customTab = null) {
  if (!count || count <= 0) return;
  const tab = customTab || sessionMetrics.activeTab || 'overview';

  // 1. Update in-memory session stats
  sessionMetrics.totalReads += count;
  sessionMetrics.tabReads[tab] = (sessionMetrics.tabReads[tab] || 0) + count;

  // 2. Buffer for Firestore telemetry sync
  pendingWrites.readsToAdd += count;
  pendingWrites.tabBreakdown[tab] = (pendingWrites.tabBreakdown[tab] || 0) + count;

  // Debounce syncing to Firestore: batch every 20 seconds or when buffer > 150 reads
  if (pendingWrites.readsToAdd >= 150) {
    flushTelemetryToFirestore();
  } else if (!syncTimer) {
    syncTimer = setTimeout(() => {
      flushTelemetryToFirestore();
    }, 20000);
  }
}

/**
 * Flushes telemetry data to Firestore collection `usage_telemetry`
 * Document ID format: `YYYY-MM-DD` (one daily doc, with faculty sub-fields or map)
 */
export async function flushTelemetryToFirestore() {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }

  if (pendingWrites.readsToAdd === 0 || !db) return;

  const readsToCommit = pendingWrites.readsToAdd;
  const breakdownToCommit = { ...pendingWrites.tabBreakdown };
  pendingWrites.readsToAdd = 0;
  pendingWrites.tabBreakdown = {};

  try {
    const today = new Date().toISOString().split('T')[0]; // e.g. "2026-10-31"
    const telemetryDocRef = doc(db, 'usage_telemetry', today);

    // Sanitize email key for Firestore field path (replace dots, @ and special chars with underscores)
    const rawEmail = sessionMetrics.userEmail || 'unknown';
    const sanitizedEmail = rawEmail.replace(/[@.]/g, '_');

    // Build atomic increment updates
    const updates = {
      date: today,
      lastUpdated: new Date().toISOString(),
      totalSystemReads: increment(readsToCommit),
      [`users.${sanitizedEmail}.name`]: sessionMetrics.userName,
      [`users.${sanitizedEmail}.email`]: sessionMetrics.userEmail,
      [`users.${sanitizedEmail}.role`]: sessionMetrics.userRole,
      [`users.${sanitizedEmail}.totalReads`]: increment(readsToCommit),
      [`users.${sanitizedEmail}.lastActive`]: new Date().toISOString(),
      [`users.${sanitizedEmail}.lastTab`]: sessionMetrics.activeTab
    };

    // Increment per tab for user and system
    for (const [tab, count] of Object.entries(breakdownToCommit)) {
      updates[`tabs.${tab}`] = increment(count);
      updates[`users.${sanitizedEmail}.tabs.${tab}`] = increment(count);
    }

    await setDoc(telemetryDocRef, updates, { merge: true });
    sessionMetrics.lastSyncAt = Date.now();
  } catch (err) {
    console.warn('⚠️ Telemetry sync warning:', err.message);
    // On error, restore buffered counts to retry on next cycle
    pendingWrites.readsToAdd += readsToCommit;
    for (const [tab, count] of Object.entries(breakdownToCommit)) {
      pendingWrites.tabBreakdown[tab] = (pendingWrites.tabBreakdown[tab] || 0) + count;
    }
  }
}

// Flush immediately when browser tab unloads or closes
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    if (pendingWrites.readsToAdd > 0) {
      flushTelemetryToFirestore();
    }
  });
}

/**
 * Returns the current client's live session metrics (for real-time badge)
 */
export function getLocalSessionMetrics() {
  return { ...sessionMetrics };
}
