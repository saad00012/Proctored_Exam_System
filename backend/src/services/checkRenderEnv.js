const fs = require('fs');

async function checkRenderEnv() {
  const result = {
    hasRedisUrl: Boolean(process.env.REDIS_URL),
    redisUrlValue: process.env.REDIS_URL ? process.env.REDIS_URL.replace(/:[^:@]+@/, ':****@') : null,
    hasRedissUrl: Boolean(process.env.REDISS_URL),
    allRedisRelatedKeys: Object.keys(process.env).filter(k => k.toLowerCase().includes('redis')),
    renderEnvVarsDetected: {
      IS_PULL_REQUEST: process.env.IS_PULL_REQUEST,
      RENDER: process.env.RENDER,
      RENDER_SERVICE_ID: process.env.RENDER_SERVICE_ID,
      RENDER_SERVICE_NAME: process.env.RENDER_SERVICE_NAME,
      RENDER_SERVICE_TYPE: process.env.RENDER_SERVICE_TYPE
    }
  };

  fs.writeFileSync('C:/Users/Admin/Desktop/Major Projects/Proctored Exam app/backend/render_check.json', JSON.stringify(result, null, 2));
}

checkRenderEnv();
