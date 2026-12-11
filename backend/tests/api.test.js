const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const app = require('../src/index');
const { pool } = require('../src/pgDb');
const { redis } = require('../src/redis');

let server;
let baseUrl;

async function request(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {}
  return { status: res.status, json, text };
}

describe('Proctored Exam Backend API', () => {
  before(async () => {
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (pool && typeof pool.end === 'function') {
      await pool.end().catch(() => {});
    }
    if (redis && typeof redis.quit === 'function') {
      await redis.quit().catch(() => {});
    }
  });

  it('GET / returns online status', async () => {
    const res = await request('/');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'online');
  });

  it('GET /ping returns ok', async () => {
    const res = await request('/ping');
    assert.equal(res.status, 200);
  });

  it('GET /health reports database connectivity', async () => {
    const res = await request('/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'healthy');
    assert.equal(res.json.postgresConnected, true);
  });

  it('GET /maintenance-status returns maintenance config', async () => {
    const res = await request('/maintenance-status');
    assert.equal(res.status, 200);
    assert.equal(typeof res.json.enabled, 'boolean');
  });

  it('GET /admin/app-version returns app version payload', async () => {
    const res = await request('/admin/app-version');
    assert.equal(res.status, 200);
    assert.ok('latestVersionCode' in res.json);
    assert.ok('minRequiredVersionCode' in res.json);
  });

  it('GET /api/departments returns department list', async () => {
    const res = await request('/api/departments');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.list));
    assert.ok(res.json.list.length > 0);
  });

  it('GET /api/check-domain allows dnyanshree.edu.in and rejects unknown domains', async () => {
    const okRes = await request('/api/check-domain?domain=dnyanshree.edu.in');
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.allowed, true);

    const badRes = await request('/api/check-domain?domain=not-a-college.example');
    assert.equal(badRes.status, 200);
    assert.equal(badRes.json.allowed, false);
  });

  it('POST /register-check validates domain whitelist', async () => {
    const okRes = await request('/register-check', {
      method: 'POST',
      body: JSON.stringify({
        email: 'student@dnyanshree.edu.in',
        phoneNumber: '9876543210',
        prnNumber: '24067971249999'
      })
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.allowed, true);

    const badRes = await request('/register-check', {
      method: 'POST',
      body: JSON.stringify({
        email: 'student@gmail.com',
        phoneNumber: '9876543210',
        prnNumber: '24067971249999'
      })
    });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.json.allowed, false);
  });

  it('Protected routes reject unauthenticated requests', async () => {
    const endpoints = [
      ['GET', '/api/me'],
      ['GET', '/api/student/lobby'],
      ['GET', '/api/student/attempt-status?paperId=p1'],
      ['GET', '/student/results'],
      ['POST', '/start-exam']
    ];
    for (const [method, path] of endpoints) {
      const res = await request(path, {
        method,
        ...(method === 'POST' ? { body: JSON.stringify({ paperId: 'p1' }) } : {})
      });
      assert.ok(
        res.status === 401 || res.status === 403,
        `Expected 401/403 for ${method} ${path}, got ${res.status}`
      );
    }
  });
});
