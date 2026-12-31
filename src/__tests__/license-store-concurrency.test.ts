import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

const { LicenseStore } = require('../../license-server/store');
const { PLAN_DEFAULTS, resolveEntitlements } = require('../../license-server/crypto');
import { verifyLeaseToken } from '../lib/license/license-verifier';

function invokeHandler(
  handleRequest: (req: any, res: any) => Promise<void>,
  opts: { method: string; url: string; body?: Record<string, any>; headers?: Record<string, string> }
): Promise<{ statusCode: number; headers: Record<string, any>; body: any }> {
  return new Promise((resolve, reject) => {
    const rawStr = opts.body !== undefined ? JSON.stringify(opts.body) : '';
    const stream = rawStr ? Readable.from([Buffer.from(rawStr, 'utf8')]) : Readable.from([]);
    const req = Object.assign(stream, {
      method: opts.method,
      url: opts.url,
      headers: {
        host: 'localhost:4100',
        'content-type': 'application/json',
        ...(opts.headers || {}),
      },
      socket: { remoteAddress: '127.0.0.1' },
    });

    const res: any = {
      statusCode: 200,
      headers: {},
      writeHead(code: number, headers?: Record<string, any>) {
        this.statusCode = code;
        this.headers = headers || {};
      },
      end(chunk?: any) {
        const text = chunk ? Buffer.from(chunk).toString('utf8') : '';
        let parsed: any = text;
        try {
          parsed = text ? JSON.parse(text) : {};
        } catch {
          parsed = text;
        }
        resolve({ statusCode: this.statusCode, headers: this.headers, body: parsed });
      },
    };

    Promise.resolve(handleRequest(req, res)).catch(reject);
  });
}

describe('LicenseStore Concurrency & Atomic Seat Validation', () => {
  const savedEnv = { ...process.env };
  const tmpDirs: string[] = [];

  function makeTmpDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-lic-conc-'));
    tmpDirs.push(dir);
    return dir;
  }

  function makeLicense(overrides: Record<string, any> = {}) {
    const now = new Date().toISOString();
    return {
      key: 'WA-CONC-1111-2222-3333',
      customerName: 'Concurrency Test',
      plan: 'pro-monthly',
      status: 'active',
      maxSeats: 1,
      entitlements: { ...PLAN_DEFAULTS['pro-monthly'] },
      hwids: [],
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      ...overrides,
    };
  }

  beforeEach(() => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
  });

  afterAll(() => {
    process.env = savedEnv;
    for (const dir of tmpDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  });

  it('prevents concurrent POST /api/license/activate seat bypass on a 1-seat license via api/index.js', async () => {
    const srvDir = makeTmpDir();
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    process.env.LICENSE_DATA_DIR = srvDir;
    process.env.ADMIN_API_SECRET = 'admin-test';
    process.env.LICENSE_PRIVATE_KEY_B64 = Buffer.from(privateKey, 'utf8').toString('base64');

    const seedStore = new LicenseStore(srvDir);
    await seedStore.create(makeLicense({ key: 'WA-SEAT-1111-2222-3333', maxSeats: 1 }));

    let handleRequest: any;
    jest.isolateModules(() => {
      handleRequest = require('../../license-server/api/index.js');
    });

    const [r1, r2] = await Promise.all([
      invokeHandler(handleRequest, {
        method: 'POST',
        url: '/api/license/activate',
        body: { licenseKey: 'WA-SEAT-1111-2222-3333', hwid: 'MARKER_HWID_1', deviceName: 'PC-1', appVersion: '2.1.0' },
      }),
      invokeHandler(handleRequest, {
        method: 'POST',
        url: '/api/license/activate',
        body: { licenseKey: 'WA-SEAT-1111-2222-3333', hwid: 'MARKER_HWID_2', deviceName: 'PC-2', appVersion: '2.1.0' },
      }),
    ]);

    const responses = [r1, r2];
    const okResponses = responses.filter((r) => r.statusCode === 200);
    const rejectedResponses = responses.filter((r) => r.statusCode === 403);

    expect(okResponses).toHaveLength(1);
    expect(rejectedResponses).toHaveLength(1);
    expect(rejectedResponses[0].body.code).toBe('DEVICE_LIMIT_REACHED');
    expect(okResponses[0].body.success).toBe(true);
    expect(okResponses[0].body.leaseToken).toBeTruthy();

    const winningHwid = r1.statusCode === 200 ? 'MARKER_HWID_1' : 'MARKER_HWID_2';
    const leaseCheck = verifyLeaseToken(okResponses[0].body.leaseToken, winningHwid, publicKey);
    expect(leaseCheck.valid).toBe(true);

    const persisted = JSON.parse(fs.readFileSync(path.join(srvDir, 'licenses.json'), 'utf8'));
    const savedLicense = persisted.licenses['WA-SEAT-1111-2222-3333'];
    expect(savedLicense.hwids).toHaveLength(1);
    expect(savedLicense.hwids[0].hwid).toBe(winningHwid);
  });

  it('deduplicates concurrent activations and overlapping verify/sync for the same HWID', async () => {
    const srvDir = makeTmpDir();
    const { privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    process.env.LICENSE_DATA_DIR = srvDir;
    process.env.ADMIN_API_SECRET = 'admin-test';
    process.env.LICENSE_PRIVATE_KEY_B64 = Buffer.from(privateKey, 'utf8').toString('base64');

    const seedStore = new LicenseStore(srvDir);
    await seedStore.create(makeLicense({ key: 'WA-DUPH-1111-2222-3333', maxSeats: 2 }));

    let handleRequest: any;
    jest.isolateModules(() => {
      handleRequest = require('../../license-server/api/index.js');
    });

    // Overlapping activations from the exact same HWID
    const actResults = await Promise.all([
      invokeHandler(handleRequest, {
        method: 'POST',
        url: '/api/license/activate',
        body: { licenseKey: 'WA-DUPH-1111-2222-3333', hwid: 'SAME_DEVICE_HWID_1', appVersion: '2.1.0' },
      }),
      invokeHandler(handleRequest, {
        method: 'POST',
        url: '/api/license/activate',
        body: { licenseKey: 'WA-DUPH-1111-2222-3333', hwid: 'SAME_DEVICE_HWID_1', appVersion: '2.1.1' },
      }),
      invokeHandler(handleRequest, {
        method: 'POST',
        url: '/api/license/activate',
        body: { licenseKey: 'WA-DUPH-1111-2222-3333', hwid: 'SAME_DEVICE_HWID_1', appVersion: '2.1.2' },
      }),
    ]);

    for (const res of actResults) {
      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
    }

    // Overlapping verify and sync with usage increments on the already-bound HWID
    const [verRes, sync1, sync2] = await Promise.all([
      invokeHandler(handleRequest, {
        method: 'POST',
        url: '/api/license/verify',
        body: { licenseKey: 'WA-DUPH-1111-2222-3333', hwid: 'SAME_DEVICE_HWID_1', appVersion: '2.1.3' },
      }),
      invokeHandler(handleRequest, {
        method: 'POST',
        url: '/api/license/sync',
        body: { licenseKey: 'WA-DUPH-1111-2222-3333', hwid: 'SAME_DEVICE_HWID_1', usageDelta: 10, batchId: 'b-1' },
      }),
      invokeHandler(handleRequest, {
        method: 'POST',
        url: '/api/license/sync',
        body: { licenseKey: 'WA-DUPH-1111-2222-3333', hwid: 'SAME_DEVICE_HWID_1', usageDelta: 15, batchId: 'b-2' },
      }),
    ]);

    expect(verRes.statusCode).toBe(200);
    expect(sync1.statusCode).toBe(200);
    expect(sync2.statusCode).toBe(200);

    const persisted = JSON.parse(fs.readFileSync(path.join(srvDir, 'licenses.json'), 'utf8'));
    const saved = persisted.licenses['WA-DUPH-1111-2222-3333'];
    expect(saved.hwids).toHaveLength(1);
    expect(saved.hwids[0].hwid).toBe('SAME_DEVICE_HWID_1');
    expect(saved.usage.dailyUsed).toBe(25);
    expect(saved.usage.totalUsed).toBe(25);
  });

  it('preserves all existing error codes on /api/license/* endpoints', async () => {
    const srvDir = makeTmpDir();
    const { privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    process.env.LICENSE_DATA_DIR = srvDir;
    process.env.ADMIN_API_SECRET = 'admin-test';
    process.env.LICENSE_PRIVATE_KEY_B64 = Buffer.from(privateKey, 'utf8').toString('base64');

    const seedStore = new LicenseStore(srvDir);
    await seedStore.create(makeLicense({ key: 'WA-REVK-1111-2222-3333', status: 'revoked' }));
    await seedStore.create(
      makeLicense({ key: 'WA-EXPD-1111-2222-3333', expiresAt: new Date(Date.now() - 60_000).toISOString() })
    );
    await seedStore.create(makeLicense({ key: 'WA-MISM-1111-2222-3333', hwids: [] }));

    let handleRequest: any;
    jest.isolateModules(() => {
      handleRequest = require('../../license-server/api/index.js');
    });

    const invalidRes = await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/license/activate',
      body: { licenseKey: 'WA-NONE-1111-2222-3333', hwid: 'HWID_TEST_0001' },
    });
    expect(invalidRes.statusCode).toBe(403);
    expect(invalidRes.body.code).toBe('INVALID_KEY');

    const revokedRes = await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/license/activate',
      body: { licenseKey: 'WA-REVK-1111-2222-3333', hwid: 'HWID_TEST_0001' },
    });
    expect(revokedRes.statusCode).toBe(403);
    expect(revokedRes.body.code).toBe('REVOKED');

    const expiredRes = await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/license/verify',
      body: { licenseKey: 'WA-EXPD-1111-2222-3333', hwid: 'HWID_TEST_0001' },
    });
    expect(expiredRes.statusCode).toBe(403);
    expect(expiredRes.body.code).toBe('EXPIRED');

    const mismatchRes = await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/license/sync',
      body: { licenseKey: 'WA-MISM-1111-2222-3333', hwid: 'HWID_TEST_0001' },
    });
    expect(mismatchRes.statusCode).toBe(403);
    expect(mismatchRes.body.code).toBe('HWID_MISMATCH');
    expect(mismatchRes.body.hardStopReason).toBe('HWID_MISMATCH');

    const deactMissing = await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/license/deactivate',
      body: { licenseKey: 'WA-NONE-1111-2222-3333', hwid: 'HWID_TEST_0001' },
    });
    expect(deactMissing.statusCode).toBe(404);
    expect(deactMissing.body.code).toBe('INVALID_KEY');
  });

  it('serializes concurrent recordUsage increments without lost updates and deduplicates batchIds', async () => {
    const store = new LicenseStore(makeTmpDir());
    const lic = makeLicense({ key: 'WA-USAG-1111-2222-3333' });
    await store.create(lic);
    const ent = resolveEntitlements(lic);
    const now = Date.now();

    // Inject async yield into _readJson to widen any race window if locking were missing
    const origReadJson = store._readJson.bind(store);
    store._readJson = async (...args: any[]) => {
      await new Promise((r) => setTimeout(r, 5));
      return origReadJson(...args);
    };

    const calls = [
      store.recordUsage(lic.key, 5, 'batch-1', ent, now),
      store.recordUsage(lic.key, 7, 'batch-2', ent, now),
      store.recordUsage(lic.key, 11, 'batch-3', ent, now),
      store.recordUsage(lic.key, 7, 'batch-2', ent, now), // duplicate batchId
      store.recordUsage(lic.key, 13, 'batch-4', ent, now),
    ];

    const results = await Promise.all(calls);
    const appliedCount = results.filter((r) => r && r.applied).length;
    expect(appliedCount).toBe(4);

    const finalRecord = await store.get(lic.key);
    expect(finalRecord.usage.dailyUsed).toBe(36);
    expect(finalRecord.usage.totalUsed).toBe(36);
  });

  it('serializes concurrent create, mergeTelemetry, and createOrder mutations without lost writes', async () => {
    const store = new LicenseStore(makeTmpDir());
    const origReadJson = store._readJson.bind(store);
    store._readJson = async (...args: any[]) => {
      await new Promise((r) => setTimeout(r, 5));
      return origReadJson(...args);
    };

    await Promise.all([
      store.create(makeLicense({ key: 'WA-PAR1-1111-2222-3333' })),
      store.create(makeLicense({ key: 'WA-PAR2-1111-2222-3333' })),
      store.create(makeLicense({ key: 'WA-PAR3-1111-2222-3333' })),
    ]);
    expect((await store.list()).length).toBe(3);

    await Promise.all([
      store.mergeTelemetry('WA-PAR1-1111-2222-3333', 'HWID_1', { messagesSent: 10 }),
      store.mergeTelemetry('WA-PAR1-1111-2222-3333', 'HWID_1', { messagesSent: 20 }),
      store.mergeTelemetry('WA-PAR1-1111-2222-3333', 'HWID_1', { messagesSent: 30 }),
    ]);
    const tm = await store.getTelemetry();
    expect(tm.global.messagesSent).toBe(60);
    expect(tm.byLicense['WA-PAR1-1111-2222-3333'].messagesSent).toBe(60);

    await Promise.all([
      store.createOrder({ provider: 'manual_instapay', plan: 'starter-monthly', transferRef: 'R1' }),
      store.createOrder({ provider: 'manual_vf_cash', plan: 'pro-monthly', transferRef: 'R2' }),
      store.createOrder({ provider: 'local_webhook', plan: 'agency-monthly', transferRef: 'R3' }),
    ]);
    expect((await store.listOrders()).length).toBe(3);
  });

  it('completes fulfillPaidOrder, rejectOrder, revokeOrder, and startTrial without lock deadlocks', async () => {
    const store = new LicenseStore(makeTmpDir());
    const now = Date.now();

    // New purchase fulfillment
    const order1 = await store.createOrder({
      provider: 'manual_instapay',
      plan: 'starter-monthly',
      customerName: 'Alice',
      transferRef: 'REF-1',
    });
    const fulfilled1 = await store.fulfillPaidOrder(order1.orderId, now);
    expect(fulfilled1.ok).toBe(true);
    expect(fulfilled1.license.key).toMatch(/^WA-/);

    // Renewal fulfillment (calls _updateUnlocked + _updateOrderUnlocked inside _withLock)
    const renewOrder = await store.createOrder({
      provider: 'manual_vf_cash',
      plan: 'pro-monthly',
      customerName: 'Alice',
      existingLicenseKey: fulfilled1.license.key,
      transferRef: 'REF-2',
    });
    const renewed = await store.fulfillPaidOrder(renewOrder.orderId, now);
    expect(renewed.ok).toBe(true);
    expect(renewed.isRenewal).toBe(true);
    expect(renewed.license.plan).toBe('pro-monthly');

    // Revoke order (calls _updateUnlocked + _updateOrderUnlocked inside _withLock)
    const revoked = await store.revokeOrder(renewOrder.orderId, now);
    expect(revoked.ok).toBe(true);
    expect(revoked.order.status).toBe('refunded');
    expect(revoked.license.status).toBe('revoked');

    // Reject order (calls _updateOrderUnlocked inside _withLock)
    const orderToReject = await store.createOrder({
      provider: 'manual_instapay',
      plan: 'starter-monthly',
      transferRef: 'REF-BAD',
    });
    const rejected = await store.rejectOrder(orderToReject.orderId, 'Invalid receipt');
    expect(rejected.ok).toBe(true);
    expect(rejected.order.status).toBe('rejected');

    // Concurrent startTrial on the same HWID (calls _createUnlocked inside _withLock)
    const [t1, t2] = await Promise.all([
      store.startTrial({ hwid: 'TRIAL_HWID_RACE_1', customerName: 'Trial User' }, now),
      store.startTrial({ hwid: 'TRIAL_HWID_RACE_1', customerName: 'Trial User' }, now),
    ]);
    const trialResults = [t1, t2];
    expect(trialResults.filter((r) => r.ok)).toHaveLength(1);
    expect(trialResults.filter((r) => !r.ok && r.code === 'TRIAL_ALREADY_USED')).toHaveLength(1);
  });
});
