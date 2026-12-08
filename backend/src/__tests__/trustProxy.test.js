const request = require('supertest');
const express = require('express');
const app = require('../app');

// Proxy-Aware Runtime + Proxy-Aware Login Rate Limiting.
// Render terminates TLS at exactly one edge hop, so the app must trust
// precisely that hop: req.ip (and the rate-limiter key derived from it)
// then resolves to the real client address carried in X-Forwarded-For,
// and one abusive client can never lock every other client out.
describe('trust proxy — proxy-aware runtime and rate limiting', () => {
  const ENV_KEYS = [
    'NODE_ENV',
    'LOGIN_LIMIT_MAX',
    'LOGIN_LIMIT_WINDOW',
    'CORS_ORIGIN',
    'PUBLIC_APP_URL',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_FROM',
    'JWT_SECRET',
    'PROXY_SHARED_SECRET',
  ];
  const original = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) original[key] = process.env[key];
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    jest.resetModules();
  });

  // Loads the real login limiter middleware with the NODE_ENV==='test'
  // short-circuit (loginLimiter.ts) disabled, so express-rate-limit runs
  // for real. Env is restored by afterEach.
  function loadRealLoginLimiter({ max }) {
    process.env.NODE_ENV = 'production';
    process.env.LOGIN_LIMIT_MAX = String(max);
    process.env.LOGIN_LIMIT_WINDOW = '60000';
    let middleware;
    jest.isolateModules(() => {
      middleware = require('../infrastructure/middlewares/loginLimiter').default;
    });
    return middleware;
  }

  // `status` models the login outcome. It matters because loginLimiter now
  // sets skipSuccessfulRequests: only failed attempts spend the budget, so a
  // stub that always answered 200 would be refunded every hit and could
  // never reach the cap.
  function buildProxyApp({ trustProxy, limiter, status = 200 }) {
    const proxyApp = express();
    if (trustProxy !== undefined) proxyApp.set('trust proxy', trustProxy);
    proxyApp.post('/login', limiter, (req, res) => res.status(status).json({ ip: req.ip }));
    return proxyApp;
  }

  it.each(['198.51.100.23', '192.0.2.10, 198.51.100.23'])(
    'resolves the authenticated Pages client behind Caddy with XFF %s',
    async (xff) => {
      process.env.PROXY_SHARED_SECRET = 'valid-proxy-secret';
      const proxyApp = express();
      proxyApp.set('trust proxy', 1);
      proxyApp.use(require('../infrastructure/middlewares/trustedProxyIp').default);
      proxyApp.get('/', (req, res) => res.json({ ip: req.ip }));

      for (const [secret, expected] of [
        ['valid-proxy-secret', '203.0.113.7'],
        ['wrong-secret', '198.51.100.23'],
        [undefined, '198.51.100.23'],
      ]) {
        let call = request(proxyApp)
          .get('/')
          .set('X-Forwarded-For', xff)
          .set('X-Forwarded-Client-IP', '203.0.113.7');
        if (secret) call = call.set('X-Proxy-Secret', secret);
        const response = await call;
        expect(response.body.ip).toBe(expected);
      }
    },
  );

  it('the exported production app trusts exactly one proxy hop', () => {
    expect(app.get('trust proxy')).toBe(1);
  });

  it('resolves req.ip from the forwarded client IP when trusting one hop', async () => {
    const limiter = loadRealLoginLimiter({ max: 100 });
    const proxyApp = buildProxyApp({ trustProxy: 1, limiter });

    const res = await request(proxyApp).post('/login').set('X-Forwarded-For', '203.0.113.7');

    expect(res.status).toBe(200);
    expect(res.body.ip).toBe('203.0.113.7');
  });

  it('ignores a client-forged leading hop and uses the proxy-appended client IP', async () => {
    const limiter = loadRealLoginLimiter({ max: 100 });
    const proxyApp = buildProxyApp({ trustProxy: 1, limiter });

    // Client forged "1.2.3.4"; Render's edge appended the true client IP last.
    const res = await request(proxyApp)
      .post('/login')
      .set('X-Forwarded-For', '1.2.3.4, 198.51.100.23');

    expect(res.body.ip).toBe('198.51.100.23');
  });

  it('rate-limits each forwarded client IP in its own bucket: one client at the cap does not 429 another', async () => {
    const limiter = loadRealLoginLimiter({ max: 2 });
    // 401: only failed attempts count against the budget now.
    const proxyApp = buildProxyApp({ trustProxy: 1, limiter, status: 401 });
    const clientA = '203.0.113.10';
    const clientB = '203.0.113.20';

    // Client A exhausts its budget of 2 failures, so its 3rd attempt is refused.
    const a1 = await request(proxyApp).post('/login').set('X-Forwarded-For', clientA);
    const a2 = await request(proxyApp).post('/login').set('X-Forwarded-For', clientA);
    const a3 = await request(proxyApp).post('/login').set('X-Forwarded-For', clientA);
    expect([a1.status, a2.status, a3.status]).toEqual([401, 401, 429]);

    // Client B, a different forwarded IP, gets its own fresh bucket (proves
    // the limiter key really is the forwarded IP, not a shared/proxy value).
    const b1 = await request(proxyApp).post('/login').set('X-Forwarded-For', clientB);
    expect(b1.status).toBe(401);
  });

  describe('app.js trustedProxyIp + express-rate-limit integration', () => {
    function loadAppWithProxySecret({ max, proxySecret }) {
      process.env.NODE_ENV = 'production';
      process.env.CORS_ORIGIN = 'https://example.pages.dev';
      process.env.PUBLIC_APP_URL = 'https://example.pages.dev';
      process.env.SMTP_HOST = 'smtp.example.com';
      process.env.SMTP_PORT = '587';
      process.env.SMTP_SECURE = 'false';
      process.env.SMTP_FROM = 'no-reply@example.com';
      process.env.JWT_SECRET = 'test-jwt-secret';
      process.env.PROXY_SHARED_SECRET = proxySecret;
      process.env.LOGIN_LIMIT_MAX = String(max);
      process.env.LOGIN_LIMIT_WINDOW = '60000';
      let isolatedApp;
      jest.isolateModules(() => {
        isolatedApp = require('../app');
      });
      return isolatedApp;
    }

    it('isolates rate-limit buckets per X-Forwarded-Client-IP when X-Proxy-Secret is valid', async () => {
      const isolatedApp = loadAppWithProxySecret({
        max: 2,
        proxySecret: 'valid-proxy-secret',
      });

      const a1 = await request(isolatedApp)
        .post('/api/users/login')
        .set('X-Forwarded-For', '10.0.0.1')
        .set('X-Proxy-Secret', 'valid-proxy-secret')
        .set('X-Forwarded-Client-IP', '203.0.113.10')
        .send({});
      const a2 = await request(isolatedApp)
        .post('/api/users/login')
        .set('X-Forwarded-For', '10.0.0.1')
        .set('X-Proxy-Secret', 'valid-proxy-secret')
        .set('X-Forwarded-Client-IP', '203.0.113.10')
        .send({});
      const a3 = await request(isolatedApp)
        .post('/api/users/login')
        .set('X-Forwarded-For', '10.0.0.1')
        .set('X-Proxy-Secret', 'valid-proxy-secret')
        .set('X-Forwarded-Client-IP', '203.0.113.10')
        .send({});

      expect([a1.status, a2.status, a3.status]).toEqual([400, 400, 429]);

      // Different authenticated client IP behind the same proxy edge gets its own bucket.
      const b1 = await request(isolatedApp)
        .post('/api/users/login')
        .set('X-Forwarded-For', '10.0.0.1')
        .set('X-Proxy-Secret', 'valid-proxy-secret')
        .set('X-Forwarded-Client-IP', '203.0.113.20')
        .send({});
      expect(b1.status).toBe(400);
    }, 15000);

    it('prevents unauthenticated spoofed X-Forwarded-Client-IP headers from bypassing rate limits', async () => {
      const isolatedApp = loadAppWithProxySecret({
        max: 2,
        proxySecret: 'valid-proxy-secret',
      });

      const s1 = await request(isolatedApp)
        .post('/api/users/login')
        .set('X-Forwarded-For', '198.51.100.99')
        .set('X-Proxy-Secret', 'wrong-secret')
        .set('X-Forwarded-Client-IP', '203.0.113.31')
        .send({});
      const s2 = await request(isolatedApp)
        .post('/api/users/login')
        .set('X-Forwarded-For', '198.51.100.99')
        .set('X-Forwarded-Client-IP', '203.0.113.32')
        .send({});
      const s3 = await request(isolatedApp)
        .post('/api/users/login')
        .set('X-Forwarded-For', '198.51.100.99')
        .set('X-Proxy-Secret', 'wrong-secret')
        .set('X-Forwarded-Client-IP', '203.0.113.33')
        .send({});

      // All three share the real X-Forwarded-For bucket (198.51.100.99), so 3rd is 429.
      expect([s1.status, s2.status, s3.status]).toEqual([400, 400, 429]);
    }, 15000);
  });
});
