jest.mock('../../../database/models/db', () => {
  throw new Error('default database forbidden');
});
jest.mock('dotenv', () => {
  throw new Error('Sandbox integration must not load .env');
});

import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import jwt from 'jsonwebtoken';
import { QueryTypes, Sequelize } from 'sequelize';
import request from 'supertest';
import { ResetDemoSandboxSlotUseCase } from '../../../application/use-cases/ResetDemoSandboxSlotUseCase';
import type { DemoCheckoutProviderPort } from '../../../domain/ports/DemoCheckoutPorts';
import { Role } from '../../../domain/Role';
import { getDemoCheckoutProvider, setDemoCheckoutProvider } from '../../demoCheckout/provider';
import {
  type DemoSandboxRuntimeHandle,
  setActiveDemoSandboxRuntime,
} from '../../maintenance/demoSandboxRuntime';
import { apiAuthMiddleware } from '../../middlewares/auth';
import * as ses from '../../middlewares/demoSandboxSession';
import errorHandler from '../../middlewares/errorHandler';
import { SequelizeDemoSandboxResetAdapter } from '../../persistence/SequelizeDemoSandboxResetAdapter';
import { SequelizeDemoSandboxSlotRepository } from '../../repositories/SequelizeDemoSandboxSlotRepository';
import { createDemoRouter } from '../../routes/api/demo';
import { AUTH_COOKIE } from '../../security/cookieOptions';
import * as ck from '../../security/demoSandboxCookies';
import { accessTokenSignOptions } from '../../security/jwtOptions';
import { getJwtSecret } from '../../security/JwtSecret';
import {
  createDemoSandboxConnections,
  type ManagedDemoSandboxConnections,
} from '../DemoSandboxConnections';
import { createDemoSandboxProductRepositories } from '../DemoSandboxProductRepositories';
import { DEMO_SANDBOX_EXPECTED_COUNTS as COUNTS } from '../demoSandboxSeedData';

type Mig = { up: (arg: { context: unknown }) => Promise<void> };
type Visitor = { auth: string; refresh: string; csrf: string; slotId: string; leaseId: string };

const [CONTAINER, PORT, CONTROL_DB] = ['m3d-sandbox-cut2-mysql', 33318, 'm3d_sandbox_cut2_control'];
const SLOT_DBS = ['m3d_sandbox_cut2_slot_1', 'm3d_sandbox_cut2_slot_2'] as const;
const SLOT_IDS = ['slot-1', 'slot-2'] as const;
const SLOT_USERS = ['m3d_cut2_1', 'm3d_cut2_2'] as const;
const [A, R, C] = [ck.DEMO_AUTH_COOKIE, ck.DEMO_REFRESH_COOKIE, ck.DEMO_CSRF_COOKIE];
const SANDBOX_SECRET = crypto.randomBytes(32).toString('hex');
const SLOT_MIGRATIONS: readonly Mig[] = [
  require('../../../database/migrations/20260724000000-baseline'),
  require('../../../database/migrations/20260828000000-orders'),
  require('../../../database/migrations/20260901000000-refresh-token-rotation'),
  require('../../../database/migrations/20260902000000-email-confirmation'),
  require('../../../database/migrations/20260927000000-custom-commission-requests'),
  require('../../../database/migrations/20261127000000-custom-commission-requests-user-and-phone'),
  require('../../../database/migrations/20270101000000-product-archived-at'),
  require('../../../database/slot-migrations/20261102000000-demo-sandbox-fence'),
  require('../../../database/slot-migrations/20261103000000-demo-sandbox-reset-receipt'),
  require('../../../database/slot-migrations/20261226000000-demo-checkout-payment'),
  require('../../../database/slot-migrations/20261227000000-demo-checkout-grace'),
  require('../../../database/slot-migrations/20261227000001-demo-checkout-attempts'),
];
const CONTROL_MIGRATION: Mig = require('../../../database/migrations/20261026000000-demo-sandbox-slots');
// Allowlisted DDL: schema and account names are literals that must match the names derived above.
const FIXTURE_SQL = {
  isolation: {
    createDatabases: [
      'CREATE DATABASE `m3d_sandbox_cut2_control`',
      'CREATE DATABASE `m3d_sandbox_cut2_slot_1`',
      'CREATE DATABASE `m3d_sandbox_cut2_slot_2`',
    ],
    slotAccounts: [
      {
        createUser: "CREATE USER 'm3d_cut2_1'@'%' IDENTIFIED BY ?",
        grant:
          "GRANT SELECT, INSERT, UPDATE, DELETE ON `m3d_sandbox_cut2_slot_1`.* TO 'm3d_cut2_1'@'%'",
      },
      {
        createUser: "CREATE USER 'm3d_cut2_2'@'%' IDENTIFIED BY ?",
        grant:
          "GRANT SELECT, INSERT, UPDATE, DELETE ON `m3d_sandbox_cut2_slot_2`.* TO 'm3d_cut2_2'@'%'",
      },
    ],
  },
  heartbeat: {
    createDatabases: [
      'CREATE DATABASE `m3d_sandbox_cut2_control_heartbeat`',
      'CREATE DATABASE `m3d_sandbox_cut2_slot_1_heartbeat`',
      'CREATE DATABASE `m3d_sandbox_cut2_slot_2_heartbeat`',
    ],
    slotAccounts: [
      {
        createUser: "CREATE USER 'm3d_cut2_1_heartbeat'@'%' IDENTIFIED BY ?",
        grant:
          "GRANT SELECT, INSERT, UPDATE, DELETE ON `m3d_sandbox_cut2_slot_1_heartbeat`.* TO 'm3d_cut2_1_heartbeat'@'%'",
      },
      {
        createUser: "CREATE USER 'm3d_cut2_2_heartbeat'@'%' IDENTIFIED BY ?",
        grant:
          "GRANT SELECT, INSERT, UPDATE, DELETE ON `m3d_sandbox_cut2_slot_2_heartbeat`.* TO 'm3d_cut2_2_heartbeat'@'%'",
      },
    ],
  },
} as const;

const opened: Sequelize[] = [];
let controlDb: Sequelize;
let connections: ManagedDemoSandboxConnections;
let closeConnections: (() => Promise<void>) | undefined;
let slotRepo: SequelizeDemoSandboxSlotRepository;
let resetAdapter: SequelizeDemoSandboxResetAdapter;
let runtime: DemoSandboxRuntimeHandle;
let app: Express;
let visitorA: Visitor;
let visitorB: Visitor;

function readConfig() {
  const required = {
    M3D_SANDBOX_TEST_AUTHORIZATION: CONTAINER,
    M3D_SANDBOX_TEST_HOST: '127.0.0.1',
    M3D_SANDBOX_TEST_PORT: String(PORT),
    M3D_SANDBOX_TEST_CONTROL_DATABASE: CONTROL_DB,
    M3D_SANDBOX_TEST_DATABASE_A: SLOT_DBS[0],
    M3D_SANDBOX_TEST_DATABASE_B: SLOT_DBS[1],
  };
  for (const [k, exp] of Object.entries(required)) {
    if (process.env[k] !== exp) throw new Error(`Explicit sandbox config required: ${k}`);
  }
  const passwords = [
    process.env.M3D_SANDBOX_TEST_ADMIN_PASSWORD,
    process.env.M3D_SANDBOX_TEST_PASSWORD_A,
    process.env.M3D_SANDBOX_TEST_PASSWORD_B,
  ];
  if (passwords.some((v) => !v || !/^[a-f0-9]{64}$/.test(v)) || new Set(passwords).size !== 3) {
    throw new Error('Three distinct 64-hex sandbox passwords must be supplied explicitly');
  }
  const uuid = process.env.M3D_SANDBOX_TEST_SERVER_UUID;
  if (!uuid || !/^[a-f0-9-]{36}$/.test(uuid)) throw new Error('Explicit sandbox UUID required');
  return { passwords: passwords as string[], uuid };
}

function adminConn(password: string, database = '', poolMax = 1): Sequelize {
  const conn = new Sequelize(database, 'root', password, {
    dialect: 'mysql',
    host: '127.0.0.1',
    port: PORT,
    logging: false,
    pool: { min: 0, max: poolMax },
    retry: { max: 0 },
  });
  opened.push(conn);
  return conn;
}

const sel = <T extends object>(conn: Sequelize, sql: string, replacements?: unknown[]) =>
  conn.query<T>(sql, { replacements, type: QueryTypes.SELECT });

async function countRows(conn: Sequelize, table: string, where = ''): Promise<number> {
  const rows = await sel<{ n: number }>(
    conn,
    `SELECT COUNT(*) AS n FROM \`${table}\`${where ? ` WHERE ${where}` : ''}`,
  );
  return Number(rows[0].n);
}

const parseCk = (raw: string[] | string | undefined): Record<string, string> =>
  Object.fromEntries(
    (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((s) => s.split(';')[0].split('='))
      .map(([k, ...v]) => [k.trim(), decodeURIComponent(v.join('='))]),
  );

type Method = 'get' | 'put' | 'post' | 'patch' | 'delete';
const send = (
  m: Method,
  path: string,
  opts: { ck?: string | string[]; csrf?: string; body?: object; idem?: string; ip?: string } = {},
) => {
  let req = request(app)[m](path);
  if (opts.ip) req = req.set('X-Forwarded-For', opts.ip);
  if (opts.ck) req = req.set('Cookie', Array.isArray(opts.ck) ? opts.ck : [opts.ck]);
  if (opts.csrf) req = req.set('x-csrf-token', opts.csrf);
  if (opts.idem) req = req.set('Idempotency-Key', opts.idem);
  return opts.body ? req.send(opts.body) : req;
};

async function openVisitor(ip: string): Promise<Visitor> {
  const res = await send('post', '/api/demo/session', { ip });
  expect(res.status).toBe(201);
  const c = parseCk(res.headers['set-cookie']);
  const claims = ses.verifyDemoSandboxAccessToken(c[A], SANDBOX_SECRET);
  expect(claims).not.toBeNull();
  return {
    auth: c[A],
    refresh: c[R],
    csrf: c[C],
    slotId: claims!.slotId,
    leaseId: claims!.leaseId,
  };
}

async function setupFixture(scope: 'isolation' | 'heartbeat') {
  const suffix = scope === 'heartbeat' ? '_heartbeat' : '';
  const controlDatabase = `${CONTROL_DB}${suffix}`;
  const slotDatabases = SLOT_DBS.map((name) => `${name}${suffix}`);
  const slotUsers = SLOT_USERS.map((name) => `${name}${suffix}`);
  const { passwords, uuid } = readConfig();
  const root = adminConn(passwords[0]);
  expect(await sel<{ uuid: string }>(root, 'SELECT @@server_uuid AS uuid')).toEqual([{ uuid }]);

  const fixtureDatabases = [controlDatabase, ...slotDatabases];
  // Report every existing schema first; strict CREATE DATABASE still rejects a concurrent creator.
  const existing = await sel<{ schemaName: string }>(
    root,
    'SELECT SCHEMA_NAME AS schemaName FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (?)',
    [fixtureDatabases],
  );
  if (existing.length > 0) {
    throw new Error(
      `Disposable fixture schemas already exist: ${existing.map((row) => row.schemaName).join(', ')}`,
    );
  }
  const { createDatabases, slotAccounts } = FIXTURE_SQL[scope];
  for (const statement of createDatabases) await root.query(statement);
  controlDb = adminConn(passwords[0], controlDatabase, 2);
  await CONTROL_MIGRATION.up({ context: controlDb.getQueryInterface() });

  for (const [index, dbName] of slotDatabases.entries()) {
    const qi = adminConn(passwords[0], dbName).getQueryInterface();
    for (const mig of SLOT_MIGRATIONS) await mig.up({ context: qi });
    try {
      await root.query(slotAccounts[index].createUser, { replacements: [passwords[index + 1]] });
    } catch {
      throw new Error('Disposable slot account creation failed; credential SQL omitted');
    }
    await root.query(slotAccounts[index].grant);
  }

  connections = createDemoSandboxConnections({
    host: '127.0.0.1',
    port: PORT,
    controlPlaneDatabase: controlDatabase,
    slots: SLOT_IDS.map((slotId, i) => ({
      slotId,
      database: slotDatabases[i],
      username: slotUsers[i],
      password: passwords[i + 1],
    })),
  });
  closeConnections = () => connections.closeAll();
  slotRepo = new SequelizeDemoSandboxSlotRepository(controlDb);
  await slotRepo.registerConfiguredSlots(SLOT_IDS, 5);
  resetAdapter = new SequelizeDemoSandboxResetAdapter(connections);
  for (const slotId of SLOT_IDS) await resetAdapter.reset(slotId, 0, crypto.randomUUID());

  runtime = {
    ready: Promise.resolve(),
    stop: () => connections.closeAll(),
    slotRepository: slotRepo,
    connections,
    repositories: createDemoSandboxProductRepositories(connections),
    jwtSecret: SANDBOX_SECRET,
    leasePolicy: {
      idleTimeoutMs: ck.DEMO_SANDBOX_IDLE_TIMEOUT_MS,
      maxLifetimeMs: ck.DEMO_SANDBOX_MAX_LIFETIME_MS,
    },
  };
  const lim = {
    sessionLimiterMax: 20,
    sessionCeilingMax: 50,
    refreshLimiterMax: 20,
    commissionLimiterMax: 20,
  };
  app = express().set('trust proxy', 1).use(express.json(), cookieParser());
  app.use('/api/demo', createDemoRouter(lim));
  app.get('/api/prod-probe', apiAuthMiddleware, (_req, res) => res.json({ ok: true }));
  app.use(errorHandler);
}

async function teardownFixture() {
  setActiveDemoSandboxRuntime(null);
  try {
    await closeConnections?.();
  } finally {
    closeConnections = undefined;
    await Promise.allSettled(opened.splice(0).map((conn) => conn.close()));
  }
}

describe('Demo Sandbox HTTP & MySQL 8.0 isolation', () => {
  beforeAll(() => setupFixture('isolation'), 60_000);
  afterAll(teardownFixture);

  it('1. fails closed with 404 when runtime is disabled', async () => {
    setActiveDemoSandboxRuntime(null);
    const checks = [
      send('post', '/api/demo/session'),
      send('get', '/api/demo/products'),
      send('put', '/api/demo/cart', { body: { items: [] } }),
      send('post', '/api/demo/orders'),
      send('post', '/api/demo/custom-commission-requests', { body: {} }),
      send('get', '/api/demo/orders/checkout/options'),
      send('post', '/api/demo/orders/checkout', { body: {} }),
      send('get', '/api/demo/orders/1/payment'),
      send('post', '/api/demo/orders/1/payment/retry', { body: {} }),
    ];
    for (const pending of checks) expect((await pending).status).toBe(404);
  });

  it('2. isolates two concurrent Buyer slots end-to-end with zero main-DB leakage', async () => {
    setActiveDemoSandboxRuntime(runtime);
    visitorA = await openVisitor('198.51.100.11');
    const ckA = [`${A}=${visitorA.auth}`, `${C}=${visitorA.csrf}`];
    const prodA = await send('get', '/api/demo/products', { ck: ckA });
    expect([prodA.status, prodA.body.products.length]).toEqual([200, COUNTS.products]);

    const [cA, oA] = [
      await send('put', '/api/demo/cart', {
        ck: ckA,
        csrf: visitorA.csrf,
        body: { items: [{ productId: 1, quantity: 2 }] },
      }),
      await send('post', '/api/demo/orders', {
        ck: ckA,
        csrf: visitorA.csrf,
        idem: 'cut2d-order-1',
      }),
    ];
    const [mA, cmA] = [
      await send('get', '/api/demo/orders/mine', { ck: ckA }),
      await send('post', '/api/demo/custom-commission-requests', {
        ck: ckA,
        csrf: visitorA.csrf,
        body: {
          name: 'Ana',
          email: 'ana@example.invalid',
          phone: '+54 9 11 0000-8888',
          idea: 'Figura 15cm',
          idProduct: 1,
        },
      }),
    ];
    expect([cA.status, oA.status, mA.status, mA.body.orders.length, cmA.status]).toEqual([
      200,
      201,
      200,
      COUNTS.orders + 1,
      201,
    ]);

    visitorB = await openVisitor('198.51.100.12');
    expect(visitorB.slotId).not.toBe(visitorA.slotId);
    const ckB = [`${A}=${visitorB.auth}`, `${C}=${visitorB.csrf}`];
    const [pB, cB, mB, cA2, cmMineA, cmMineB] = await Promise.all([
      send('get', '/api/demo/products', { ck: ckB }),
      send('get', '/api/demo/cart', { ck: ckB }),
      send('get', '/api/demo/orders/mine', { ck: ckB }),
      send('get', '/api/demo/cart', { ck: ckA }),
      send('get', '/api/demo/custom-commission-requests/mine', { ck: ckA }),
      send('get', '/api/demo/custom-commission-requests/mine', { ck: ckB }),
    ]);
    expect([
      pB.body.products.length,
      cB.body.items.length,
      mB.body.orders.length,
      cmMineA.status,
      cmMineA.body.length,
      cmMineB.status,
      cmMineB.body.length,
    ]).toEqual([COUNTS.products, 0, COUNTS.orders, 200, 2, 200, 1]);
    expect(cA2.body.items.length).toBe(0);

    const [connA, connB] = [connections.get(visitorA.slotId), connections.get(visitorB.slotId)];
    expect([
      await countRows(connA, 'Order'),
      await countRows(connA, 'CustomCommissionRequest'),
      await countRows(connA, 'ShoppingCart', "cart_status = 'ACTIVE'"),
      await countRows(connB, 'Order'),
      await countRows(connB, 'CustomCommissionRequest'),
    ]).toEqual([
      COUNTS.orders + 1,
      COUNTS.customCommissionRequests + 1,
      0,
      COUNTS.orders,
      COUNTS.customCommissionRequests,
    ]);
    const ctrlTables = await sel<Record<string, string>>(controlDb, 'SHOW TABLES');
    expect(ctrlTables.map((row) => Object.values(row)[0])).toEqual(['DemoSandboxSlot']);
  }, 30_000);

  it('3. rejects cross-token auth, cross-slot CSRF (cookie+header), and ADMIN role', async () => {
    const prodTok = jwt.sign(
      { userId: 1, idRole: Role.USER, typ: 'access' },
      getJwtSecret(),
      accessTokenSignOptions(900),
    );
    const [p2d, d2p] = await Promise.all([
      send('get', '/api/demo/products', { ck: `${A}=${prodTok}` }),
      send('get', '/api/prod-probe', { ck: `${AUTH_COOKIE}=${visitorA.auth}` }),
    ]);
    expect([p2d.status, d2p.status]).toEqual([401, 401]);

    const crossCk = [`${A}=${visitorA.auth}`, `${C}=${visitorB.csrf}`];
    const [xCart, xOrd] = await Promise.all([
      send('put', '/api/demo/cart', {
        ck: crossCk,
        csrf: visitorB.csrf,
        body: { items: [{ productId: 1, quantity: 1 }] },
      }),
      send('post', '/api/demo/orders', {
        ck: crossCk,
        csrf: visitorB.csrf,
        idem: 'cut2d-cross-csrf',
      }),
    ]);
    expect([xCart.status, xOrd.status]).toEqual([403, 403]);

    const absExp = new Date(Date.now() + 60_000);
    const badRoleCl = {
      userId: 2,
      slotId: visitorA.slotId,
      leaseId: visitorA.leaseId,
      role: 99 as Role,
    };
    const acc = ses.signDemoSandboxAccessToken(badRoleCl, SANDBOX_SECRET);
    const ref = ses.signDemoSandboxRefreshToken(badRoleCl, SANDBOX_SECRET, absExp);
    const [gRes, rRes] = await Promise.all([
      send('get', '/api/demo/products', { ck: `${A}=${acc}` }),
      send('post', '/api/demo/session/refresh', { ck: `${R}=${ref}` }),
    ]);
    expect([gRes.status, rRes.status]).toEqual([403, 403]);
  });

  it('3b. switches slot A to STAFF, isolates inbox/catalog writes from slot B, and enforces 403 on delete/ADMIN', async () => {
    const sw = await send('post', '/api/demo/session/role', {
      ck: [`${A}=${visitorA.auth}`, `${C}=${visitorA.csrf}`],
      csrf: visitorA.csrf,
      body: { role: 'STAFF' },
    });
    expect([sw.status, sw.body.role, sw.body.user.idUser]).toEqual([200, 'STAFF', 2]);
    const c = parseCk(sw.headers['set-cookie']);
    visitorA = { ...visitorA, auth: c[A], refresh: c[R], csrf: c[C] };
    const ckStaff = [`${A}=${visitorA.auth}`, `${C}=${visitorA.csrf}`];

    const [inboxA, buyerInboxB, ordersA, buyerOrdersB] = await Promise.all([
      send('get', '/api/demo/custom-commission-requests', { ck: ckStaff }),
      send('get', '/api/demo/custom-commission-requests', { ck: `${A}=${visitorB.auth}` }),
      send('get', '/api/demo/orders', { ck: ckStaff }),
      send('get', '/api/demo/orders', { ck: `${A}=${visitorB.auth}` }),
    ]);
    expect([
      inboxA.status,
      inboxA.body.length,
      buyerInboxB.status,
      ordersA.status,
      ordersA.body.length,
      ordersA.body[0]?.customer?.displayName,
      buyerOrdersB.status,
    ]).toEqual([
      200,
      COUNTS.customCommissionRequests + 1,
      403,
      200,
      COUNTS.orders + 1,
      'Demo B.',
      403,
    ]);
    expect(JSON.stringify(ordersA.body)).not.toContain('sandbox.mundo3d.invalid');

    const created = await request(app)
      .post('/api/demo/products')
      .set('Cookie', ckStaff)
      .set('x-csrf-token', visitorA.csrf)
      .field('nameProduct', 'Busto Staff 3D')
      .field('price', '7900')
      .field('descriptionProduct', 'Alta STAFF aislada')
      .field('idCategory', '1')
      .field('idFranchise', '1')
      .field('stock', '3')
      .attach('image', Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
        filename: 'preview.png',
        contentType: 'image/png',
      });
    expect([created.status, created.body.image]).toEqual([201, null]);
    const pid = created.body.idProduct as number;

    const [
      upd,
      stk,
      delProd,
      usrAdm,
      staffMe,
      staffCartGet,
      staffCartPut,
      staffOrdPost,
      staffMine,
      staffCommMine,
    ] = await Promise.all([
      send('put', `/api/demo/products/${pid}`, {
        ck: ckStaff,
        csrf: visitorA.csrf,
        body: { nameProduct: 'Busto Staff Edit', price: 8200 },
      }),
      send('patch', `/api/demo/products/${pid}/stock`, {
        ck: ckStaff,
        csrf: visitorA.csrf,
        body: { delta: 2 },
      }),
      send('delete', `/api/demo/products/${pid}`, { ck: ckStaff, csrf: visitorA.csrf }),
      send('get', '/api/demo/users', { ck: ckStaff }),
      send('get', '/api/demo/users/me', { ck: ckStaff }),
      send('get', '/api/demo/cart', { ck: ckStaff }),
      send('put', '/api/demo/cart', {
        ck: ckStaff,
        csrf: visitorA.csrf,
        body: { items: [{ productId: 1, quantity: 1 }] },
      }),
      send('post', '/api/demo/orders', {
        ck: ckStaff,
        csrf: visitorA.csrf,
        idem: 'staff-blocked-order',
      }),
      send('get', '/api/demo/orders/mine', { ck: ckStaff }),
      send('get', '/api/demo/custom-commission-requests/mine', { ck: ckStaff }),
    ]);
    expect([
      upd.status,
      stk.status,
      stk.body.stock,
      delProd.status,
      usrAdm.status,
      staffMe.status,
      staffMe.body.idUser,
      staffMe.body.idRole,
      staffCartGet.status,
      staffCartPut.status,
      staffOrdPost.status,
      staffMine.status,
      staffCommMine.status,
    ]).toEqual([200, 200, 5, 403, 403, 200, 2, Role.STAFF, 403, 403, 403, 403, 403]);

    const [connA, connB] = [connections.get(visitorA.slotId), connections.get(visitorB.slotId)];
    expect([await countRows(connA, 'Product'), await countRows(connB, 'Product')]).toEqual([
      COUNTS.products + 1,
      COUNTS.products,
    ]);

    // Switch visitor A to ADMIN inside the same lease and verify slot-scoped
    // ADMIN capabilities (users, taxonomy CRUD, order payment/cancel, delete product)
    // while buyer-only routes still return 403 and slot B stays untouched.
    const toAdmin = await send('post', '/api/demo/session/role', {
      ck: ckStaff,
      csrf: visitorA.csrf,
      body: { role: 'ADMIN' },
    });
    expect([toAdmin.status, toAdmin.body.role, toAdmin.body.user.idUser]).toEqual([
      200,
      'ADMIN',
      3,
    ]);
    const adminCk = parseCk(toAdmin.headers['set-cookie']);
    visitorA = {
      ...visitorA,
      auth: adminCk[A],
      refresh: adminCk[R],
      csrf: adminCk[C],
    };
    const ckAdmin = [`${A}=${visitorA.auth}`, `${C}=${visitorA.csrf}`];

    const [
      adminUsers,
      adminMe,
      adminCartGet,
      adminOrdPost,
      adminCatCreate,
      adminFranCreate,
      adminConfirmOrd,
      adminDeleteProd,
    ] = await Promise.all([
      send('get', '/api/demo/users', { ck: ckAdmin }),
      send('get', '/api/demo/users/me', { ck: ckAdmin }),
      send('get', '/api/demo/cart', { ck: ckAdmin }),
      send('post', '/api/demo/orders', {
        ck: ckAdmin,
        csrf: visitorA.csrf,
        idem: 'admin-blocked-order',
      }),
      send('post', '/api/demo/categories', {
        ck: ckAdmin,
        csrf: visitorA.csrf,
        body: { nameCategory: 'Dioramas Demo' },
      }),
      send('post', '/api/demo/franchises', {
        ck: ckAdmin,
        csrf: visitorA.csrf,
        body: { nameFranchise: 'Ghibli Demo' },
      }),
      send('post', '/api/demo/orders/1/confirm-payment', { ck: ckAdmin, csrf: visitorA.csrf }),
      send('delete', `/api/demo/products/${pid}`, { ck: ckAdmin, csrf: visitorA.csrf }),
    ]);

    expect([
      adminUsers.status,
      adminUsers.body.count,
      adminMe.status,
      adminMe.body.idRole,
      adminCartGet.status,
      adminOrdPost.status,
      adminCatCreate.status,
      adminFranCreate.status,
      adminConfirmOrd.status,
      adminConfirmOrd.body.status,
      adminDeleteProd.status,
    ]).toEqual([200, COUNTS.users, 200, Role.ADMIN, 403, 403, 201, 201, 200, 'PAID', 204]);
    expect(JSON.stringify(adminUsers.body)).not.toContain(visitorB.slotId.toLowerCase());
    expect([await countRows(connA, 'Category'), await countRows(connB, 'Category')]).toEqual([
      COUNTS.categories + 1,
      COUNTS.categories,
    ]);
    expect([await countRows(connA, 'Franchise'), await countRows(connB, 'Franchise')]).toEqual([
      COUNTS.franchises + 1,
      COUNTS.franchises,
    ]);
    // Deleting archives the product: it stays in slot A, off sale.
    expect([await countRows(connA, 'Product'), await countRows(connB, 'Product')]).toEqual([
      COUNTS.products + 1,
      COUNTS.products,
    ]);
    expect(await countRows(connA, 'Product', 'archived_at IS NULL')).toBe(COUNTS.products);
  }, 30_000);

  it('4. revokes tokens on DELETE /session, fences reset to available gen 1, and keeps slot B alive', async () => {
    const del = await send('delete', '/api/demo/session', {
      ck: [`${A}=${visitorA.auth}`, `${C}=${visitorA.csrf}`],
      csrf: visitorA.csrf,
    });
    expect(del.status).toBe(204);
    const slotSql = 'SELECT status, generation FROM `DemoSandboxSlot` WHERE slot_id = ?';
    const drained = await sel<{ status: string; generation: number }>(controlDb, slotSql, [
      visitorA.slotId,
    ]);
    expect(drained[0].status).toBe('draining');

    const connA = connections.get(visitorA.slotId);
    expect(await countRows(connA, 'RememberToken', 'revoked_at IS NOT NULL')).toBeGreaterThan(0);
    expect(await countRows(connA, 'RememberToken', 'revoked_at IS NULL')).toBe(0);

    const [afterProd, afterRef] = await Promise.all([
      send('get', '/api/demo/products', { ck: `${A}=${visitorA.auth}` }),
      send('post', '/api/demo/session/refresh', { ck: `${R}=${visitorA.refresh}` }),
    ]);
    expect([afterProd.status, afterRef.status]).toEqual([401, 401]);

    const resetUc = new ResetDemoSandboxSlotUseCase(
      slotRepo,
      resetAdapter,
      { now: () => new Date() },
      { next: () => crypto.randomUUID() },
    );
    await expect(resetUc.execute(visitorA.slotId, visitorA.leaseId)).resolves.toBe('available');
    expect(await sel(controlDb, slotSql, [visitorA.slotId])).toEqual([
      { status: 'available', generation: 1 },
    ]);
    expect([
      await countRows(connA, 'Product'),
      await countRows(connA, 'User'),
      await countRows(connA, 'Order'),
      await countRows(connA, 'OrderItem'),
      await countRows(connA, 'CustomCommissionRequest'),
      await countRows(connA, 'ShoppingCart'),
    ]).toEqual([
      COUNTS.products,
      COUNTS.users,
      COUNTS.orders,
      COUNTS.orderItems,
      COUNTS.customCommissionRequests,
      0,
    ]);

    const sesB = await send('get', '/api/demo/session', { ck: `${A}=${visitorB.auth}` });
    expect(sesB.status).toBe(200);
  }, 30_000);

  it('5. runs a demo-only shipping checkout with retry and replay, isolates it, and resets it away', async () => {
    setActiveDemoSandboxRuntime(runtime);
    const buyer = await openVisitor('198.51.100.13');
    expect(buyer.slotId).not.toBe(visitorB.slotId);
    const auth = [`${A}=${buyer.auth}`, `${C}=${buyer.csrf}`];
    const authB = [`${A}=${visitorB.auth}`, `${C}=${visitorB.csrf}`];
    const write = { ck: auth, csrf: buyer.csrf };
    const [conn, sibling] = [connections.get(buyer.slotId), connections.get(visitorB.slotId)];
    const product = async (db: Sequelize) => {
      const [row] = await sel<{ price: string; stock: number }>(
        db,
        'SELECT price, stock FROM `Product` WHERE id_product = 1',
      );
      return { price: Number(row.price), stock: Number(row.stock) };
    };
    const orderCounts = async (db: Sequelize) => [
      await countRows(db, 'Order'),
      await countRows(db, 'OrderItem'),
      await countRows(db, 'DemoCheckoutPayment'),
    ];
    const [seed, siblingSeed] = [await product(conn), await product(sibling)];
    const items = [{ productId: 1, quantity: 2 }];
    const shipping = 3500;
    const total = Math.round((seed.price * 2 + shipping) * 100) / 100;
    const body = {
      delivery: 'shipping',
      address: 'centro',
      method: 'card',
      outcome: 'rejected',
      items,
    };

    const prodTok = jwt.sign(
      { userId: 1, idRole: Role.USER, typ: 'access' },
      getJwtSecret(),
      accessTokenSignOptions(900),
    );
    const foreign = await send('post', '/api/demo/orders/checkout', {
      ck: [`${AUTH_COOKIE}=${prodTok}`, `${A}=${prodTok}`, `${C}=${buyer.csrf}`],
      csrf: buyer.csrf,
      idem: 'demo-checkout-foreign',
      body,
    });
    expect(foreign.status).toBe(401);

    const options = await send('get', '/api/demo/orders/checkout/options', { ck: auth });
    expect([options.status, options.body.mercadoPago]).toEqual([200, false]);
    const cart = await send('put', '/api/demo/cart', { ...write, body: { items } });
    expect(cart.status).toBe(200);

    const checkout = () =>
      send('post', '/api/demo/orders/checkout', { ...write, idem: 'demo-checkout-1', body });
    const rejected = await checkout();
    expect([rejected.status, rejected.body]).toEqual([
      201,
      {
        orderId: expect.any(Number),
        status: 'rejected',
        delivery: 'shipping',
        address: 'centro',
        method: 'card',
        shipping,
        total,
      },
    ]);
    const orderId = rejected.body.orderId as number;
    const replay = await checkout();
    expect([replay.status, replay.body]).toEqual([201, rejected.body]);
    // One product line (two units) plus a non-stock shipping line.
    const placed = [COUNTS.orders + 1, COUNTS.orderItems + 2, 1];
    expect(await orderCounts(conn)).toEqual(placed);
    expect((await product(conn)).stock).toBe(seed.stock - 2);

    const retry = (idem: string) =>
      send('post', `/api/demo/orders/${orderId}/payment/retry`, {
        ...write,
        idem,
        body: { outcome: 'pending' },
      });
    const reopened = await retry('demo-retry-1');
    expect([reopened.status, reopened.body]).toEqual([
      200,
      { ...rejected.body, status: 'pending' },
    ]);
    const retryReplay = await retry('demo-retry-1');
    expect([retryReplay.status, retryReplay.body]).toEqual([200, reopened.body]);
    const card = { id: 'aurora-credit', installments: 3 };
    const pay = () =>
      send('post', `/api/demo/orders/${orderId}/payment/card`, {
        ...write,
        body: { card, outcome: 'approved' },
      });
    const approved = await pay();
    expect([approved.status, approved.body]).toEqual([
      200,
      {
        ...rejected.body,
        status: 'approved',
        card: expect.objectContaining({ ...card, financedTotal: total }),
      },
    ]);
    const payReplay = await pay();
    expect([payReplay.status, payReplay.body]).toEqual([200, approved.body]);
    // Reads the stored journal back: the same key with another outcome is a conflict.
    const changedReplay = await send('post', `/api/demo/orders/${orderId}/payment/retry`, {
      ...write,
      idem: 'demo-retry-1',
      body: { outcome: 'rejected' },
    });
    expect([changedReplay.status, changedReplay.body.code]).toEqual([
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
    ]);
    const secondRetry = await retry('demo-retry-2');
    expect([secondRetry.status, secondRetry.body.code]).toEqual([409, 'PAYMENT_NOT_RETRYABLE']);
    const lateReplay = await checkout();
    expect([lateReplay.status, lateReplay.body]).toEqual([201, approved.body]);

    expect(await orderCounts(conn)).toEqual(placed);
    expect((await product(conn)).stock).toBe(seed.stock - 2);
    const rows = await sel<Record<string, unknown>>(
      conn,
      'SELECT o.order_status, p.payment_status, p.attempt, p.shipping, p.total, p.lease_id, ' +
        'p.attempts ' +
        'FROM `Order` o JOIN `DemoCheckoutPayment` p ON p.id_order = o.id_order ' +
        'WHERE o.id_order = ?',
      [orderId],
    );
    const { attempts, ...paymentRow } = rows[0]!;
    expect(rows).toHaveLength(1);
    // MySQL returns the JSON column parsed, MariaDB as text.
    const journal = typeof attempts === 'string' ? JSON.parse(attempts) : attempts;
    const unhosted = {
      method: 'card',
      preferenceId: null,
      paymentId: null,
      redirectUrl: null,
      preferenceStartsAt: null,
      preferenceExpiresAt: null,
      claimToken: null,
      claimExpiresAt: null,
    };
    expect(journal).toEqual([
      {
        ...unhosted,
        attempt: 1,
        retryKey: null,
        requestedOutcome: 'rejected',
        status: 'rejected',
      },
      {
        ...unhosted,
        card,
        attempt: 2,
        retryKey: 'demo-retry-1',
        requestedOutcome: 'pending',
        status: 'approved',
      },
    ]);
    expect(paymentRow).toEqual({
      order_status: 'PAID',
      payment_status: 'approved',
      attempt: 2,
      shipping: shipping.toFixed(2),
      total: total.toFixed(2),
      lease_id: buyer.leaseId,
    });

    // The order's own total must include shipping and agree with the payment total.
    const [detail, mine] = await Promise.all([
      send('get', `/api/demo/orders/${orderId}`, { ck: auth }),
      send('get', '/api/demo/orders/mine', { ck: auth }),
    ]);
    const listed = (mine.body.orders as { idOrder: number; totalAmount: number }[]).find(
      (order) => order.idOrder === orderId,
    );
    expect([detail.status, detail.body.status, detail.body.totalAmount]).toEqual([
      200,
      'PAID',
      approved.body.total,
    ]);
    expect(detail.body.items).toHaveLength(2);
    expect(detail.body.items).toContainEqual(
      expect.objectContaining({
        idProduct: null,
        productName: 'Envío',
        quantity: 1,
        unitPrice: shipping,
      }),
    );
    expect([mine.status, listed?.totalAmount]).toEqual([200, approved.body.total]);

    const absent = await send('get', `/api/demo/orders/${orderId}/payment`, { ck: authB });
    expect([absent.status, absent.body.code]).toEqual([404, 'PAYMENT_NOT_FOUND']);
    expect(await orderCounts(sibling)).toEqual([COUNTS.orders, COUNTS.orderItems, 0]);
    expect(await product(sibling)).toEqual(siblingSeed);

    const closed = await send('delete', '/api/demo/session', write);
    expect(closed.status).toBe(204);
    const reset = new ResetDemoSandboxSlotUseCase(
      slotRepo,
      resetAdapter,
      { now: () => new Date() },
      { next: () => crypto.randomUUID() },
    );
    await expect(reset.execute(buyer.slotId, buyer.leaseId)).resolves.toBe('available');
    expect(await orderCounts(conn)).toEqual([COUNTS.orders, COUNTS.orderItems, 0]);
    expect(await product(conn)).toEqual(seed);
    const afterReset = await send('get', `/api/demo/orders/${orderId}/payment`, { ck: auth });
    expect(afterReset.status).toBe(401);
  }, 30_000);

  it('5b. settles a buyer QR anonymously once without affecting the other slot', async () => {
    setActiveDemoSandboxRuntime(runtime);
    const buyer = await openVisitor('198.51.100.15');
    expect(buyer.slotId).not.toBe(visitorB.slotId);
    const auth = [`${A}=${buyer.auth}`, `${C}=${buyer.csrf}`];
    const write = { ck: auth, csrf: buyer.csrf };
    const [conn, sibling] = [connections.get(buyer.slotId), connections.get(visitorB.slotId)];
    const snapshot = async (db: Sequelize) => {
      const [product] = await sel<{ stock: number; price: string }>(
        db,
        'SELECT stock, price FROM `Product` WHERE id_product = 1',
      );
      return {
        stock: Number(product.stock),
        price: Number(product.price),
        orders: await countRows(db, 'Order'),
        items: await countRows(db, 'OrderItem'),
        payments: await countRows(db, 'DemoCheckoutPayment'),
      };
    };
    const seed = await snapshot(conn);
    const siblingSeed = await snapshot(sibling);
    const items = [{ productId: 1, quantity: 2 }];
    expect((await send('put', '/api/demo/cart', { ...write, body: { items } })).status).toBe(200);
    const checkout = await send('post', '/api/demo/orders/checkout', {
      ...write,
      idem: 'demo-qr-checkout',
      body: { delivery: 'pickup', method: 'qr', items },
    });
    expect(checkout.status).toBe(201);
    expect(checkout.body).toMatchObject({
      orderId: expect.any(Number),
      status: 'pending',
      method: 'qr',
      total: seed.price * 2,
    });
    const orderId = checkout.body.orderId as number;
    const placed = await snapshot(conn);
    expect(placed).toEqual({
      ...seed,
      stock: seed.stock - 2,
      orders: seed.orders + 1,
      items: seed.items + 1,
      payments: seed.payments + 1,
    });

    const issuePath = `/api/demo/orders/${orderId}/payment/qr`;
    expect((await send('post', issuePath, { ck: auth })).status).toBe(403);
    const issued = await send('post', issuePath, write);
    expect(issued.status).toBe(200);
    expect(issued.body.token).toEqual(expect.any(String));
    expect(issued.body.token.length).toBeGreaterThan(0);
    expect(Date.parse(issued.body.expiresAt)).toBeGreaterThan(Date.now());
    const token = issued.body.token as string;
    const preview = await send('post', '/api/demo/qr/preview', { body: { token } });
    expect([preview.status, preview.body]).toEqual([
      200,
      {
        orderId,
        amount: checkout.body.total.toFixed(2),
        expiresAt: issued.body.expiresAt,
        serverNow: expect.any(String),
      },
    ]);
    const resolve = (outcome: string) =>
      send('post', '/api/demo/qr/resolve', { body: { token, outcome } });
    const approved = await resolve('approved');
    expect([approved.status, approved.body]).toEqual([200, { status: 'approved' }]);
    const second = await resolve('rejected');
    expect(second.status).toBeGreaterThanOrEqual(400);
    expect(second.status).toBeLessThan(500);

    const [detail, payment] = await Promise.all([
      send('get', `/api/demo/orders/${orderId}`, { ck: auth }),
      send('get', `/api/demo/orders/${orderId}/payment`, { ck: auth }),
    ]);
    expect([detail.status, detail.body.status, payment.status, payment.body.status]).toEqual([
      200,
      'PAID',
      200,
      'approved',
    ]);
    const [row] = await sel<{ order_status: string; payment_status: string }>(
      conn,
      'SELECT o.order_status, p.payment_status FROM `Order` o ' +
        'JOIN `DemoCheckoutPayment` p ON p.id_order = o.id_order WHERE o.id_order = ?',
      [orderId],
    );
    expect(row).toEqual({ order_status: 'PAID', payment_status: 'approved' });
    expect(await snapshot(conn)).toEqual(placed);
    expect(await snapshot(sibling)).toEqual(siblingSeed);
    expect((await send('get', '/api/demo/session', { ck: `${A}=${visitorB.auth}` })).status).toBe(
      200,
    );

    expect((await send('delete', '/api/demo/session', write)).status).toBe(204);
    const reset = new ResetDemoSandboxSlotUseCase(
      slotRepo,
      resetAdapter,
      { now: () => new Date() },
      { next: () => crypto.randomUUID() },
    );
    await expect(reset.execute(buyer.slotId, buyer.leaseId)).resolves.toBe('available');
    expect(await snapshot(conn)).toEqual(seed);
  }, 30_000);

  it('5c. switches methods, shows results to the workshop and restocks a cancelled order once', async () => {
    setActiveDemoSandboxRuntime(runtime);
    const buyer = await openVisitor('198.51.100.16');
    const write = { ck: [`${A}=${buyer.auth}`, `${C}=${buyer.csrf}`], csrf: buyer.csrf };
    const conn = connections.get(buyer.slotId);
    const stock = async () => {
      const [row] = await sel<{ stock: number }>(
        conn,
        'SELECT stock FROM `Product` WHERE id_product = 1',
      );
      return Number(row!.stock);
    };
    const place = async (idem: string) => {
      const items = [{ productId: 1, quantity: 1 }];
      expect((await send('put', '/api/demo/cart', { ...write, body: { items } })).status).toBe(200);
      const placed = await send('post', '/api/demo/orders/checkout', {
        ...write,
        idem,
        body: { delivery: 'pickup', method: 'card', outcome: 'rejected', items },
      });
      expect(placed.status).toBe(201);
      return placed.body.orderId as number;
    };
    const retry = (id: number, idem: string, body: object) =>
      send('post', `/api/demo/orders/${id}/payment/retry`, { ...write, idem, body });
    const cancel = (id: number) => send('post', `/api/demo/orders/${id}/cancel`, write);
    const seed = await stock();

    const switched = await place('switch-1');
    const transfer = { method: 'transfer', outcome: 'rejected' };
    expect((await retry(switched, 'switch-r1', transfer)).body).toMatchObject({
      method: 'transfer',
      status: 'rejected',
    });
    expect((await retry(switched, 'switch-r1', { method: 'qr' })).status).toBe(409);
    expect((await send('get', `/api/demo/orders/${switched}/payment`, write)).body.method).toBe(
      'transfer',
    );
    expect(await stock()).toBe(seed - 1);
    expect((await cancel(switched)).status).toBe(200);
    expect(await stock()).toBe(seed);

    // Seeded order 1 has no payment row: cancelling it must not deadlock with a checkout.
    const [seeded] = await sel<{ order_status: string; units: string }>(
      conn,
      'SELECT o.order_status, COALESCE(SUM(i.quantity), 0) AS units FROM `Order` o ' +
        'LEFT JOIN `OrderItem` i ON i.id_order = o.id_order AND i.id_product = 1 ' +
        'WHERE o.id_order = 1 GROUP BY o.order_status',
    );
    expect(seeded!.order_status).toBe('AWAITING_PAYMENT');
    const [seededCancel, bought] = await Promise.all([cancel(1), place('seeded-race')]);
    expect(seededCancel.status).toBe(200);
    expect((await cancel(bought)).status).toBe(200);
    const base = seed + Number(seeded!.units);
    expect(await stock()).toBe(base);

    let sold = 0;
    for (let round = 0; round < 6; round += 1) {
      const id = await place(`race-${round}`);
      const pay = () => retry(id, `race-r${round}`, { method: 'card', outcome: 'approved' });
      const calls = round % 2 ? [pay(), cancel(id), cancel(id)] : [cancel(id), cancel(id), pay()];
      const statuses = (await Promise.all(calls)).map((res) => res.status).sort();
      expect(statuses).toEqual([200, 409, 409]);
      const { body } = await send('get', `/api/demo/orders/${id}`, write);
      if (body.status === 'PAID') sold += 1;
      else expect(body.status).toBe('CANCELLED');
      expect(await stock()).toBe(base - sold);
    }

    const role = await send('post', '/api/demo/session/role', {
      ...write,
      body: { role: 'ADMIN' },
    });
    expect(role.status).toBe(200);
    const cookies = (role.headers['set-cookie'] as unknown as string[]).map(
      (c) => c.split(';')[0]!,
    );
    const orders = await send('get', '/api/demo/orders', { ck: cookies });
    expect(orders.status).toBe(200);
    expect(
      (orders.body as { idOrder: number }[]).find((order) => order.idOrder === switched),
    ).toMatchObject({ status: 'CANCELLED', payment: { method: 'transfer', status: 'rejected' } });

    const reset = new ResetDemoSandboxSlotUseCase(
      slotRepo,
      resetAdapter,
      { now: () => new Date() },
      { next: () => crypto.randomUUID() },
    );
    const csrf = cookies.find((c) => c.startsWith(`${C}=`))?.slice(C.length + 1) ?? buyer.csrf;
    expect((await send('delete', '/api/demo/session', { ck: cookies, csrf })).status).toBe(204);
    await expect(reset.execute(buyer.slotId, buyer.leaseId)).resolves.toBe('available');
  }, 60_000);

  it('6. claims one hosted preference within one grace window and replays without repeating it', async () => {
    setActiveDemoSandboxRuntime(runtime);
    const buyer = await openVisitor('198.51.100.14');
    const auth = [`${A}=${buyer.auth}`, `${C}=${buyer.csrf}`];
    const write = { ck: auth, csrf: buyer.csrf };
    const conn = connections.get(buyer.slotId);
    const items = [{ productId: 1, quantity: 2 }];
    const checkout = () =>
      send('post', '/api/demo/orders/checkout', {
        ...write,
        idem: 'demo-hosted-1',
        body: { delivery: 'pickup', method: 'mercadopago', items },
      });
    const state = async () => {
      const [product] = await sel<{ stock: number }>(
        conn,
        'SELECT stock FROM `Product` WHERE id_product = 1',
      );
      const [slot] = await sel<{ idle: Date; absolute: Date }>(
        controlDb,
        'SELECT idle_expires_at AS idle, absolute_expires_at AS absolute ' +
          'FROM `DemoSandboxSlot` WHERE slot_id = ?',
        [buyer.slotId],
      );
      const payments = await sel<{ attempts: unknown }>(
        conn,
        'SELECT attempts FROM `DemoCheckoutPayment`',
      );
      return {
        stock: Number(product.stock),
        orders: await countRows(conn, 'Order'),
        orderItems: await countRows(conn, 'OrderItem'),
        graces: await sel<{ leaseId: string; deadline: Date }>(
          conn,
          'SELECT lease_id AS leaseId, deadline FROM `DemoCheckoutGrace`',
        ),
        idle: slot.idle.getTime(),
        absolute: slot.absolute.getTime(),
        // MySQL returns the JSON column parsed, MariaDB as text.
        journals: payments.map(({ attempts }) =>
          typeof attempts === 'string' ? JSON.parse(attempts) : attempts,
        ),
      };
    };

    const cart = await send('put', '/api/demo/cart', { ...write, body: { items } });
    expect(cart.status).toBe(200);
    const seed = await state();
    expect([seed.graces, seed.journals]).toEqual([[], []]);

    const preference = {
      reference: 'pref-hosted-1',
      redirectUrl: 'https://sandbox.example/hosted-1',
    };
    // Captured rather than asserted inside the provider: the use case swallows its errors.
    let during: { state: Awaited<ReturnType<typeof state>>; replay: request.Response } | undefined;
    const createCheckout = jest.fn<
      ReturnType<DemoCheckoutProviderPort['createCheckout']>,
      Parameters<DemoCheckoutProviderPort['createCheckout']>
    >(async () => {
      // The guard stops a broken claim from recursing through the in-flight replay.
      if (createCheckout.mock.calls.length === 1) {
        during = { state: await state(), replay: await checkout() };
      }
      return preference;
    });
    const previousProvider = getDemoCheckoutProvider();
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout });
    try {
      const before = Date.now();
      const first = await checkout();
      const after = Date.now();
      expect([first.status, first.body.status, first.body.redirectUrl]).toEqual([
        201,
        'pending',
        preference.redirectUrl,
      ]);
      expect(createCheckout).toHaveBeenCalledTimes(1);
      const [input] = createCheckout.mock.calls[0]!;
      expect(input).toMatchObject({
        slotId: buyer.slotId,
        leaseId: buyer.leaseId,
        orderId: first.body.orderId,
        attempt: 1,
      });

      expect(during).toBeDefined();
      const { state: claimed, replay: inFlight } = during!;
      expect(claimed.journals).toEqual([
        [
          expect.objectContaining({
            claimToken: expect.any(String),
            claimExpiresAt: expect.any(String),
            preferenceStartsAt: input.startsAt,
            preferenceExpiresAt: input.expiresAt,
            preferenceId: null,
            redirectUrl: null,
          }),
        ],
      ]);
      expect([inFlight.status, inFlight.body.status, inFlight.body.redirectUrl]).toEqual([
        201,
        'pending',
        undefined,
      ]);

      // One ten minute grace, which is both the idle deadline and the preference expiry.
      expect(claimed.graces).toHaveLength(1);
      expect(claimed.graces[0]!.leaseId).toBe(buyer.leaseId);
      const deadline = claimed.graces[0]!.deadline.getTime();
      expect(deadline).toBeGreaterThanOrEqual(before + 600_000);
      expect(deadline).toBeLessThanOrEqual(after + 600_000);
      expect(deadline).toBeLessThanOrEqual(claimed.absolute);
      expect([claimed.idle, Date.parse(input.expiresAt)]).toEqual([deadline, deadline]);

      const replay = await checkout();
      expect([replay.status, replay.body]).toEqual([201, first.body]);
      const linked = await send('get', `/api/demo/orders/${first.body.orderId}/payment`, {
        ck: auth,
      });
      expect([linked.status, linked.body.redirectUrl]).toEqual([200, preference.redirectUrl]);
      expect(createCheckout).toHaveBeenCalledTimes(1);

      const settled = await state();
      expect(settled.journals).toEqual([
        [
          expect.objectContaining({
            preferenceId: preference.reference,
            redirectUrl: preference.redirectUrl,
            preferenceExpiresAt: input.expiresAt,
            claimToken: null,
            claimExpiresAt: null,
          }),
        ],
      ]);
      expect([settled.graces, settled.idle, settled.absolute]).toEqual([
        claimed.graces,
        deadline,
        claimed.absolute,
      ]);
      expect([settled.stock, settled.orders, settled.orderItems]).toEqual([
        seed.stock - 2,
        seed.orders + 1,
        seed.orderItems + 1,
      ]);
    } finally {
      setDemoCheckoutProvider(previousProvider);
    }
  }, 30_000);
});

describe('Demo Sandbox HTTP & MySQL 8.0 heartbeat contention', () => {
  beforeAll(() => setupFixture('heartbeat'), 60_000);
  afterAll(teardownFixture);

  it('renews a lease, expires it after four minutes and only reassigns a verified reset slot', async () => {
    setActiveDemoSandboxRuntime(runtime);
    const blocker = await openVisitor('198.51.100.30');
    const availableSlotId = SLOT_IDS.find((slotId) => slotId !== blocker.slotId);
    expect(availableSlotId).toBeDefined();
    const allocate = (ip: string) => send('post', '/api/demo/session', { ip });
    // Hold one slot leased and synchronize both requests before they reach the two-connection pool.
    const claim = slotRepo.claimAvailableSlot.bind(slotRepo);
    let count = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = jest.spyOn(slotRepo, 'claimAvailableSlot').mockImplementation(async (...args) => {
      if (++count === 2) release();
      await barrier;
      return claim(...args);
    });
    let attempts;
    try {
      attempts = await Promise.all([allocate('198.51.100.31'), allocate('198.51.100.32')]);
    } finally {
      spy.mockRestore();
    }
    expect(attempts.map((res) => res.status).sort()).toEqual([201, 503]);
    const created = attempts.find((res) => res.status === 201)!;
    const rejected = attempts.find((res) => res.status === 503)!;
    expect(rejected.body.code).toBe('DEMO_SANDBOX_BUSY');
    expect(rejected.headers['retry-after']).toBe('30');
    const cookies = parseCk(created.headers['set-cookie']);
    const auth = { ck: [`${A}=${cookies[A]}`, `${C}=${cookies[C]}`], csrf: cookies[C] };
    const lease = ses.verifyDemoSandboxAccessToken(cookies[A], SANDBOX_SECRET)!;
    try {
      expect(lease.slotId).toBe(availableSlotId);
      const initial = Date.parse(String(created.body.lease.idleExpiresAt));
      const allocatedAt = Date.parse(String(created.body.lease.allocatedAt));
      const absolute = Date.parse(String(created.body.lease.absoluteExpiresAt));
      expect(initial - allocatedAt).toBe(240_000);
      expect(absolute - allocatedAt).toBe(2_700_000);
      const before = Date.now();
      const heartbeat = await send('get', '/api/demo/session', auth);
      const after = Date.now();
      expect(heartbeat.status).toBe(200);
      const renewed = Date.parse(String(heartbeat.body.lease.idleExpiresAt));
      expect(renewed).toBeGreaterThan(initial);
      expect(renewed - before).toBeGreaterThanOrEqual(240_000);
      expect(renewed - after).toBeLessThanOrEqual(240_000);
      expect(Date.parse(String(heartbeat.body.lease.absoluteExpiresAt))).toBe(absolute);
      expect(
        (await slotRepo.expireDueLeases(new Date(renewed - 1))).map((slot) => slot.id),
      ).not.toContain(lease.slotId);
      expect((await slotRepo.expireDueLeases(new Date(renewed))).map((slot) => slot.id)).toContain(
        lease.slotId,
      );
      expect((await send('get', '/api/demo/session', auth)).status).toBe(401);
      expect((await allocate('198.51.100.33')).status).toBe(503);
      const reset = new ResetDemoSandboxSlotUseCase(
        slotRepo,
        resetAdapter,
        { now: () => new Date(renewed) },
        { next: () => crypto.randomUUID() },
      );
      await expect(reset.execute(lease.slotId, lease.leaseId)).resolves.toBe('available');
      const replacement = await openVisitor('198.51.100.34');
      try {
        expect(replacement.slotId).toBe(lease.slotId);
        expect(replacement.leaseId).not.toBe(lease.leaseId);
      } finally {
        await send('delete', '/api/demo/session', {
          ck: [`${A}=${replacement.auth}`, `${C}=${replacement.csrf}`],
          csrf: replacement.csrf,
        });
      }
    } finally {
      await send('delete', '/api/demo/session', auth);
      await send('delete', '/api/demo/session', {
        ck: [`${A}=${blocker.auth}`, `${C}=${blocker.csrf}`],
        csrf: blocker.csrf,
      });
    }
  }, 30_000);
});
