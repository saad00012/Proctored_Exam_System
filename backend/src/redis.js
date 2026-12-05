let Redis = null;
try {
  Redis = require('ioredis');
} catch (_) {
  console.warn('⚠️ [Redis Cache] ioredis package not installed. Running in direct DB mode.');
}

let redis = null;

// Skip Render-private internal Redis hostnames (e.g. red-xxxx) when running locally outside Render
let isRenderInternalHostLocally = false;
if (process.env.REDIS_URL && !process.env.RENDER) {
  try {
    const parsedHost = new URL(process.env.REDIS_URL).hostname;
    if (parsedHost.startsWith('red-') && !parsedHost.includes('.')) {
      isRenderInternalHostLocally = true;
    }
  } catch (_) {}
}

if (Redis && process.env.REDIS_URL && !isRenderInternalHostLocally) {
  try {
    redis = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1,      // Prevents request hanging if Redis has any network hiccup
      enableReadyCheck: false,
      connectTimeout: 4000,
      lazyConnect: true,
      family: 4                      // Enforces IPv4 for reliable cloud routing
    });

    redis.connect()
      .then(() => {
        console.log('🚀 [Redis Cache] Connected to Redis. Active memory caching enabled.');
      })
      .catch((err) => {
        console.warn('⚠️ [Redis Cache] Connection error (transparently falling back to Firestore):', err.message);
      });

    redis.on('error', (err) => {
      // Log warning without throwing unhandled exceptions
      console.warn('⚠️ [Redis Warning]:', err.message);
    });
  } catch (err) {
    console.warn('⚠️ [Redis Init Error]:', err.message);
  }
} else if (isRenderInternalHostLocally) {
  console.log('ℹ️ [Redis Cache] Render-internal REDIS_URL skipped on localhost. Running in direct DB mode.');
} else if (Redis) {
  console.log('ℹ️ [Redis Cache] REDIS_URL not configured. Running in direct DB mode.');
}

// Bounded in-memory TTL cache fallback when Redis is unavailable (prevents Firestore read spikes)
const memoryCache = new Map();
const MAX_MEMORY_CACHE_ENTRIES = 2000;

function getFromMemoryCache(key) {
  const entry = memoryCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return undefined;
  }
  return entry.value;
}

function setMemoryCache(key, value, ttlSeconds) {
  if (memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, {
    value,
    expiresAt: Date.now() + (Math.max(1, Number(ttlSeconds) || 60) * 1000)
  });
}

/**
 * Universal safe cache fetcher
 * 1. Checks Redis first (< 2ms)
 * 2. If Miss or Redis unavailable: checks bounded in-memory cache, otherwise runs fallbackFn()
 * 3. Caches result in Redis (or memory fallback) with TTL in seconds
 */
async function getOrSetCache(key, ttlSeconds, fallbackFn) {
  if (!redis || redis.status !== 'ready') {
    const memHit = getFromMemoryCache(key);
    if (memHit !== undefined) {
      return memHit;
    }
    const freshData = await fallbackFn();
    if (freshData !== null && freshData !== undefined) {
      setMemoryCache(key, freshData, ttlSeconds);
    }
    return freshData;
  }

  try {
    const cached = await redis.get(key);
    if (cached !== null && cached !== undefined) {
      return JSON.parse(cached);
    }
  } catch (err) {
    console.warn(`[Redis Get Error] for ${key}:`, err.message);
  }

  // Fetch fresh data from Firestore
  const freshData = await fallbackFn();
  if (freshData !== null && freshData !== undefined) {
    try {
      await redis.set(key, JSON.stringify(freshData), 'EX', ttlSeconds);
    } catch (err) {
      console.warn(`[Redis Set Error] for ${key}:`, err.message);
    }
  }
  return freshData;
}

/**
 * Invalidate a cached key (e.g. when an admin suspends a user or changes a paper)
 */
async function invalidateCache(key) {
  memoryCache.delete(key);
  if (!redis || redis.status !== 'ready') return;
  try {
    await redis.del(key);
  } catch (err) {
    console.warn(`[Redis Invalidate Error] for ${key}:`, err.message);
  }
}

const EventEmitter = require('events');
const liveEventBus = new EventEmitter();
liveEventBus.setMaxListeners(200);

const LIVE_CHANNEL = 'proctor:live_events';

/**
 * Publish a live proctoring event (attempt_update, violation, paper_update, etc.)
 * Uses Valkey/Redis Pub/Sub when ready, and local EventEmitter as instant fallback.
 */
async function publishLiveEvent(eventType, payload = {}) {
  const event = {
    type: eventType,
    payload,
    timestamp: Date.now()
  };

  if (redis && redis.status === 'ready') {
    try {
      await redis.publish(LIVE_CHANNEL, JSON.stringify(event));
      return;
    } catch (_) {}
  }
  liveEventBus.emit('event', event);
}

let redisSubscriber = null;
if (redis && Redis) {
  try {
    redisSubscriber = redis.duplicate();
    redisSubscriber.subscribe(LIVE_CHANNEL).catch(() => {});
    redisSubscriber.on('message', (_channel, message) => {
      try {
        const parsed = JSON.parse(message);
        liveEventBus.emit('event', parsed);
      } catch (_) {}
    });
    redisSubscriber.on('error', () => {});
  } catch (_) {}
}

module.exports = { redis, getOrSetCache, invalidateCache, publishLiveEvent, liveEventBus };
