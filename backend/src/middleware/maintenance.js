const pool = require('../supabase');

// In-memory cache for maintenance settings (TTL: 15 seconds)
let maintenanceCache = {
  data: {
    enabled: false,
    message: 'System upgrade in progress. Regular services will resume shortly.',
    estimatedEndTime: '',
    updatedAt: null,
    updatedBy: 'Admin'
  },
  cachedAt: 0
};

const getMaintenanceConfig = async () => {
  const now = Date.now();
  if (maintenanceCache.cachedAt && (now - maintenanceCache.cachedAt < 15000)) {
    return maintenanceCache.data;
  }

  try {
    if (pool) {
      const res = await pool.query('SELECT raw_data FROM public.settings WHERE doc_id = $1 LIMIT 1', ['system_maintenance']);
      if (res.rows.length > 0 && res.rows[0].raw_data) {
        const d = res.rows[0].raw_data;
        maintenanceCache.data = {
          enabled: Boolean(d.enabled),
          message: d.message || 'System upgrade in progress. Regular services will resume shortly.',
          estimatedEndTime: d.estimatedEndTime || '',
          updatedAt: d.updatedAt || null,
          updatedBy: d.updatedBy || 'Admin'
        };
      } else {
        maintenanceCache.data = {
          enabled: false,
          message: 'System upgrade in progress. Regular services will resume shortly.',
          estimatedEndTime: '',
          updatedAt: null,
          updatedBy: 'Admin'
        };
      }
    }
  } catch (err) {
    console.warn('Could not read maintenance config from PostgreSQL:', err.message);
  }
  maintenanceCache.cachedAt = now;
  return maintenanceCache.data;
};

const setMaintenanceCache = (data) => {
  maintenanceCache.data = data;
  maintenanceCache.cachedAt = Date.now();
};

module.exports = {
  getMaintenanceConfig,
  setMaintenanceCache
};
