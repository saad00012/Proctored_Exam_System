/**
 * Firebase Operation Telemetry Middleware
 * ========================================
 * Zero-Firebase-read monitoring that sits between your routes and Firestore.
 * 
 * HOW IT WORKS:
 * - Every Firestore read/write/delete done by backend routes is counted here.
 * - Counts are stored in Redis (not Firestore) → viewing telemetry costs 0 Firebase reads.
 * - Dashboard client-side operations are reported via POST /admin/telemetry/event.
 * - Android/student reads are attributed via verifyToken (req.user) on backend routes.
 * 
 * STORAGE:
 * - Redis hash keys: `telemetry:v2:${date}` with sub-fields per actor/operation
 * - In-memory fallback when Redis is unavailable (data lost on restart, still works)
 * - Supabase NOT used here (keep it simple, Redis is already connected)
 */

const { redis } = require('../redis');

// In-memory fallback when Redis is down
const memTelemetry = new Map();

// TTL for Redis telemetry keys (keep 7 days of data)
const TELEMETRY_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Get today's date key (IST timezone aware)
 */
function getTodayKey() {
  const now = new Date();
  // IST = UTC+5:30
  const istOffset = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(now.getTime() + istOffset);
  return istDate.toISOString().split('T')[0]; // e.g. "2026-11-13"
}

/**
 * Sanitize a field name for Redis hash field (no colons or spaces in field names)
 */
function sanitizeField(str) {
  return (str || 'unknown').replace(/[:.@\s]/g, '_').substring(0, 80);
}

/**
 * Increment a telemetry counter in Redis.
 * Falls back to in-memory map when Redis is unavailable.
 * 
 * @param {string} date       - "YYYY-MM-DD"
 * @param {string} field      - Redis hash field key
 * @param {number} amount     - Amount to increment by (default 1)
 */
async function incrTelemetry(date, field, amount = 1) {
  const redisKey = `telemetry:v2:${date}`;
  
  if (redis && redis.status === 'ready') {
    try {
      await redis.hincrby(redisKey, field, amount);
      // Set expiry only on first write each day (cost: 1 Redis command)
      await redis.expire(redisKey, TELEMETRY_TTL_SECONDS);
      return;
    } catch (err) {
      // Fall through to memory fallback
    }
  }

  // In-memory fallback
  const mapKey = `${date}:${field}`;
  memTelemetry.set(mapKey, (memTelemetry.get(mapKey) || 0) + amount);
}

/**
 * Read all telemetry fields for a given date from Redis or memory.
 * @param {string} date - "YYYY-MM-DD"
 * @returns {Object} - flat object of field → count
 */
async function getTelemetryRaw(date) {
  const redisKey = `telemetry:v2:${date}`;

  if (redis && redis.status === 'ready') {
    try {
      const raw = await redis.hgetall(redisKey);
      if (raw) {
        // Convert string values to numbers
        const result = {};
        for (const [k, v] of Object.entries(raw)) {
          result[k] = parseInt(v, 10) || 0;
        }
        return result;
      }
    } catch (err) {
      console.warn('[Telemetry] Redis read error:', err.message);
    }
  }

  // Memory fallback: reconstruct for the given date
  const prefix = `${date}:`;
  const result = {};
  for (const [key, val] of memTelemetry.entries()) {
    if (key.startsWith(prefix)) {
      result[key.slice(prefix.length)] = val;
    }
  }
  return result;
}

/**
 * Record a backend Firestore operation for telemetry.
 * 
 * This is called manually in route handlers using:
 *   recordBackendOp(req, 'read', 'exams', count)
 * 
 * @param {Object} req        - Express request (needs req.user populated by verifyToken)
 * @param {string} operation  - 'read' | 'write' | 'delete' | 'listen'
 * @param {string} collection - Firestore collection name
 * @param {number} count      - Number of documents (default 1)
 */
async function recordBackendOp(req, operation, collection, count = 1) {
  if (!req || count <= 0) return;

  const date = getTodayKey();
  const actor = req.user || {};
  const actorId = sanitizeField(actor.uid || actor.email || 'anonymous');
  const actorEmail = sanitizeField(actor.email || actor.uid || 'anonymous');
  const actorRole = sanitizeField(actor.role || 'unknown');
  const col = sanitizeField(collection || 'unknown');
  const op = operation || 'read';

  // Increment counters (all stored as flat hash fields in Redis)
  const promises = [
    // Global totals
    incrTelemetry(date, `total_${op}s`, count),
    incrTelemetry(date, 'total_ops', count),

    // Per-actor totals
    incrTelemetry(date, `actor:${actorId}:${op}s`, count),
    incrTelemetry(date, `actor:${actorId}:total_ops`, count),

    // Actor metadata (store as 1 to signal "seen")
    incrTelemetry(date, `actor_meta:${actorId}:email`, 0).then(() =>
      setTelemetryMeta(date, `actor_meta:${actorId}:email`, actorEmail)
    ),
    setTelemetryMeta(date, `actor_meta:${actorId}:role`, actorRole),
    setTelemetryMeta(date, `actor_meta:${actorId}:source`, 'backend'),

    // Per-collection totals
    incrTelemetry(date, `collection:${col}:${op}s`, count),
  ];

  await Promise.allSettled(promises);
}

/**
 * Record a system/background worker operation (e.g. Auto-Sweep or Backup)
 * @param {string} serviceName - e.g. 'sweepService'
 * @param {string} operation   - 'read' | 'write' | 'delete'
 * @param {string} collection  - Firestore collection
 * @param {number} count       - Number of documents
 */
async function recordSystemOp(serviceName, operation, collection, count = 1) {
  if (count <= 0) return;

  const date = getTodayKey();
  const actorId = sanitizeField(`system_${serviceName}`);
  const actorEmail = `${serviceName}@system.internal`;
  const actorName = `⚙️ System (${serviceName})`;
  const col = sanitizeField(collection || 'system');
  const op = operation || 'read';

  const promises = [
    incrTelemetry(date, `total_${op}s`, count),
    incrTelemetry(date, 'total_ops', count),
    incrTelemetry(date, `actor:${actorId}:${op}s`, count),
    incrTelemetry(date, `actor:${actorId}:total_ops`, count),
    incrTelemetry(date, `collection:${col}:${op}s`, count),

    setTelemetryMeta(date, `actor_meta:${actorId}:email`, actorEmail),
    setTelemetryMeta(date, `actor_meta:${actorId}:role`, 'system'),
    setTelemetryMeta(date, `actor_meta:${actorId}:name`, actorName),
    setTelemetryMeta(date, `actor_meta:${actorId}:source`, 'worker'),
  ];

  await Promise.allSettled(promises);
}

/**
 * Record a client-side (dashboard) operation received via POST /admin/telemetry/event
 */
async function recordClientOp(actorEmail, actorRole, actorName, operation, tabName, count = 1) {
  if (count <= 0) return;

  const date = getTodayKey();
  const actorId = sanitizeField(actorEmail || 'anonymous_client');
  const col = sanitizeField(tabName || 'dashboard');
  const op = operation || 'read';

  const promises = [
    incrTelemetry(date, `total_${op}s`, count),
    incrTelemetry(date, 'total_ops', count),
    incrTelemetry(date, `actor:${actorId}:${op}s`, count),
    incrTelemetry(date, `actor:${actorId}:total_ops`, count),
    incrTelemetry(date, `tab:${col}:${op}s`, count),
    incrTelemetry(date, `tab:${col}:total_ops`, count),

    // Actor metadata
    setTelemetryMeta(date, `actor_meta:${actorId}:email`, sanitizeField(actorEmail)),
    setTelemetryMeta(date, `actor_meta:${actorId}:role`, sanitizeField(actorRole || 'faculty')),
    setTelemetryMeta(date, `actor_meta:${actorId}:name`, sanitizeField(actorName || actorEmail)),
    setTelemetryMeta(date, `actor_meta:${actorId}:source`, 'dashboard'),
  ];

  await Promise.allSettled(promises);
}

/**
 * Set a string metadata field (non-numeric) in Redis hash
 */
async function setTelemetryMeta(date, field, value) {
  if (!value || value === 'unknown') return;
  const redisKey = `telemetry:v2:${date}`;

  if (redis && redis.status === 'ready') {
    try {
      await redis.hset(redisKey, field, value);
      return;
    } catch (_) {}
  }

  // Memory fallback: store as string
  memTelemetry.set(`${date}:${field}`, value);
}

/**
 * Parse raw telemetry hash into structured breakdown object.
 * Returns:
 * {
 *   date, totalReads, totalWrites, totalDeletes, totalOps,
 *   actors: [{ actorId, email, role, name, source, reads, writes, deletes, total }],
 *   tabs:   [{ tab, reads, writes, total }],
 *   collections: [{ collection, reads, writes, deletes }]
 * }
 */
function parseTelemetryBreakdown(raw, date) {
  const result = {
    date,
    totalReads: raw['total_reads'] || 0,
    totalWrites: raw['total_writes'] || 0,
    totalDeletes: raw['total_deletes'] || 0,
    totalListens: raw['total_listens'] || 0,
    totalOps: raw['total_ops'] || 0,
    actors: [],
    tabs: [],
    collections: []
  };

  // Parse actors
  const actorIds = new Set();
  const tabNames = new Set();
  const colNames = new Set();

  for (const key of Object.keys(raw)) {
    if (key.startsWith('actor:')) {
      const parts = key.split(':');
      if (parts.length >= 3) actorIds.add(parts[1]);
    } else if (key.startsWith('tab:')) {
      const parts = key.split(':');
      if (parts.length >= 3) tabNames.add(parts[1]);
    } else if (key.startsWith('collection:')) {
      const parts = key.split(':');
      if (parts.length >= 3) colNames.add(parts[1]);
    }
  }

  for (const actorId of actorIds) {
    result.actors.push({
      actorId,
      email: raw[`actor_meta:${actorId}:email`] || actorId,
      role: raw[`actor_meta:${actorId}:role`] || 'unknown',
      name: raw[`actor_meta:${actorId}:name`] || actorId,
      source: raw[`actor_meta:${actorId}:source`] || 'unknown',
      reads: raw[`actor:${actorId}:reads`] || 0,
      writes: raw[`actor:${actorId}:writes`] || 0,
      deletes: raw[`actor:${actorId}:deletes`] || 0,
      listens: raw[`actor:${actorId}:listens`] || 0,
      total: raw[`actor:${actorId}:total_ops`] || 0,
    });
  }

  for (const tab of tabNames) {
    result.tabs.push({
      tab,
      reads: raw[`tab:${tab}:reads`] || 0,
      writes: raw[`tab:${tab}:writes`] || 0,
      total: raw[`tab:${tab}:total_ops`] || 0,
    });
  }

  for (const col of colNames) {
    result.collections.push({
      collection: col,
      reads: raw[`collection:${col}:reads`] || 0,
      writes: raw[`collection:${col}:writes`] || 0,
      deletes: raw[`collection:${col}:deletes`] || 0,
    });
  }

  // Sort all by total descending
  result.actors.sort((a, b) => b.total - a.total);
  result.tabs.sort((a, b) => b.total - a.total);
  result.collections.sort((a, b) => (b.reads + b.writes + b.deletes) - (a.reads + a.writes + a.deletes));

  return result;
}

/**
 * Get available telemetry dates (last 7 days that have data in Redis)
 */
async function getAvailableDates() {
  const dates = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().split('T')[0];
    dates.push(dateStr);
  }

  if (redis && redis.status === 'ready') {
    const result = [];
    for (const date of dates) {
      try {
        const exists = await redis.exists(`telemetry:v2:${date}`);
        if (exists) result.push(date);
      } catch (_) {}
    }
    return result;
  }

  // Memory fallback
  return dates.filter(date => {
    for (const key of memTelemetry.keys()) {
      if (key.startsWith(date)) return true;
    }
    return false;
  });
}

module.exports = {
  recordBackendOp,
  recordSystemOp,
  recordClientOp,
  getTelemetryRaw,
  parseTelemetryBreakdown,
  getAvailableDates,
  getTodayKey,
};
