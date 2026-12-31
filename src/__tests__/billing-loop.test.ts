import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

const { LicenseStore } = require('../../license-server/store');
const { PLAN_DEFAULTS, resolveEntitlements, verifyHmacSignature } = require('../../license-server/crypto');
const { toWaPhone } = require('../../license-server/billing');
import * as verifier from '@/lib/license/license-verifier';
import { enforceFeatureEntitlement } from '@/lib/license/entitlements';
import { POST as checkNumbersPost } from '@/server/api/whatsapp/check-numbers/route';
import { POST as overlapPost } from '@/server/api/whatsapp/leads/overlap/route';
import { CsvAutomationRunner } from '@/services/csv-automation-runner';
import { NextRequest } from 'next/server';

function invokeServer(
  handleRequest: (req: any, res: any) => Promise<void>,
  opts: { method: string; url: string; body?: string | Record<string, any>; headers?: Record<string, string> }
): Promise<{ statusCode: number; headers: Record<string, any>; body: any; rawBody: string }> {
  return new Promise((resolve, reject) => {
    const rawStr =
      typeof opts.body === 'string'
        ? opts.body
        : opts.body !== undefined
          ? JSON.stringify(opts.body)
          : '';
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
        resolve({ statusCode: this.statusCode, headers: this.headers, body: parsed, rawBody: text });
      },
    };

    Promise.resolve(handleRequest(req, res)).catch(reject);
  });
}

describe('Closed-Loop Billing & Trial System', () => {
  const savedEnv = { ...process.env };
  let tmpDirs: string[] = [];

  function makeTmpDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-billing-'));
    tmpDirs.push(dir);
    return dir;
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

  it('enforces 1 PC = 1 trial in store and via server endpoint', async () => {
    const storeDir = makeTmpDir();
    const store = new LicenseStore(storeDir);
    const now = Date.now();

    const first = await store.startTrial({ hwid: 'HWID-AAAA1111' }, now);
    expect(first.ok).toBe(true);
    expect(first.license.plan).toBe('trial-3d');
    expect(first.license.hwids[0].hwid).toBe('HWID-AAAA1111');
    const days = Math.round((Date.parse(first.license.expiresAt) - now) / 86_400_000);
    expect(days).toBe(3);

    const ent = resolveEntitlements(first.license);
    expect(ent.maxMessagesPerDay).toBe(30);
    expect(ent.maxNumberCheckLimit).toBe(10);
    expect(ent.allowDuplicateCheck).toBe(false);
    expect(ent.maxVariations).toBe(1);
    expect(ent.maxFollowUpSteps).toBe(1);
    expect(ent.maxFollowUps).toBe(1);
    expect(ent.allowAiAutoReply).toBe(false);
    expect(ent.allowHotLeadAlerts).toBe(false);
    expect(ent.allowIntentRadar).toBe('teaser');

    // Verify all paid plans retain full unrestricted access
    for (const paidPlan of ['starter-monthly', 'pro-monthly', 'agency-monthly', 'annual']) {
      const paidEnt = resolveEntitlements({ plan: paidPlan });
      expect(paidEnt.maxNumberCheckLimit).toBeNull();
      expect(paidEnt.allowDuplicateCheck).toBe(true);
      expect(paidEnt.maxVariations).toBeNull();
      expect(paidEnt.maxFollowUps).toBeNull();
      expect(paidEnt.allowAiAutoReply).toBe(true);
      expect(paidEnt.allowHotLeadAlerts).toBe(true);
      expect(paidEnt.allowIntentRadar).toBe(true);
    }

    const repeat = await store.startTrial({ hwid: 'HWID-AAAA1111' }, now);
    expect(repeat.ok).toBe(false);
    expect(repeat.code).toBe('TRIAL_ALREADY_USED');

    const otherPc = await store.startTrial({ hwid: 'HWID-BBBB2222' }, now);
    expect(otherPc.ok).toBe(true);

    // Via HTTP server handler
    const srvDir = makeTmpDir();
    const { privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    process.env.LICENSE_DATA_DIR = srvDir;
    process.env.WEBHOOK_SECRET = 'test-secret';
    process.env.ADMIN_API_SECRET = 'admin-test';
    process.env.LICENSE_PRIVATE_KEY_B64 = Buffer.from(privateKey, 'utf8').toString('base64');
    delete process.env.TRIAL_DAYS;

    let srv: any;
    jest.isolateModules(() => {
      srv = require('../../license-server/server');
    });

    const r1 = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/license/start-trial',
      body: { hwid: 'HWID-SRV-11111111', customerPhone: '01011112222' },
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.body.success).toBe(true);
    expect(r1.body.licenseKey).toMatch(/^WA-/);
    expect(r1.body.leaseToken).toBeTruthy();
    expect(r1.body.daysRemaining).toBe(3);
    expect(r1.body.license.plan).toBe('trial-3d');
    expect(r1.body.license.entitlements.maxMessagesPerDay).toBe(30);
    expect(r1.body.license.entitlements.maxNumberCheckLimit).toBe(10);
    expect(r1.body.license.entitlements.allowDuplicateCheck).toBe(false);
    expect(r1.body.license.entitlements.maxVariations).toBe(1);
    expect(r1.body.license.entitlements.maxFollowUps).toBe(1);
    expect(r1.body.license.entitlements.allowAiAutoReply).toBe(false);
    expect(r1.body.license.entitlements.allowHotLeadAlerts).toBe(false);
    expect(r1.body.license.entitlements.allowIntentRadar).toBe('teaser');

    const r2 = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/license/start-trial',
      body: { hwid: 'HWID-SRV-11111111' },
    });
    expect(r2.statusCode).toBe(403);
    expect(r2.body.code).toBe('TRIAL_ALREADY_USED');
  });

  it('enforces trial backend guards for number check, duplicates, variations, follow-ups, and AI', async () => {
    const trialStatusSpy = jest.spyOn(verifier, 'getLocalLicenseStatus').mockReturnValue({
      valid: true,
      code: 'ACTIVE',
      hwid: 'HW-TRIAL-PC',
      plan: 'trial-3d',
      expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      daysRemaining: 3,
      serverUrl: 'https://whatsapp-agent-license-server.vercel.app',
      entitlements: {
        maxSessions: 1,
        maxMessagesPerDay: 30,
        maxNumberCheckLimit: 10,
        allowDuplicateCheck: false,
        maxVariations: 1,
        maxFollowUpSteps: 1,
        maxFollowUps: 1,
        allowAiAutoReply: false,
        allowHotLeadAlerts: false,
        allowIntentRadar: 'teaser',
        allowGroupSuite: false,
      },
    });

    try {
      // Feature gates
      expect(enforceFeatureEntitlement('ai').allowed).toBe(false);
      expect(enforceFeatureEntitlement('duplicates').allowed).toBe(false);
      expect(enforceFeatureEntitlement('hot_lead_alerts').allowed).toBe(false);
      expect(enforceFeatureEntitlement('intent_radar').allowed).toBe(false);

      // Number checker rejects > 10 numbers with structured payload
      const phones11 = Array.from({ length: 11 }, (_, i) => `010000000${String(i).padStart(2, '0')}`);
      const checkReq = new NextRequest('http://localhost/api/whatsapp/check-numbers', {
        method: 'POST',
        body: JSON.stringify({ phones: phones11 }),
        headers: { 'content-type': 'application/json' },
      });
      const checkRes = await checkNumbersPost(checkReq);
      expect(checkRes.status).toBe(403);
      const checkJson = await checkRes.json();
      expect(checkJson.limitReached).toBe(true);
      expect(checkJson.maxAllowed).toBe(10);
      expect(checkJson.upgradeRequired).toBe(true);

      // Overlap / duplicate check returns TRIAL_FEATURE_LOCKED
      const ovReq = new NextRequest('http://localhost/api/whatsapp/leads/overlap', {
        method: 'POST',
        body: JSON.stringify({ phones: ['01012345678'] }),
        headers: { 'content-type': 'application/json' },
      });
      const ovRes = await overlapPost(ovReq);
      const ovJson = await ovRes.json();
      expect(ovJson.locked).toBe(true);
      expect(ovJson.reason).toBe('TRIAL_FEATURE_LOCKED');

      // Campaign runner rejects >1 variation and >1 follow-up step
      const runner = CsvAutomationRunner.getInstance();
      jest.spyOn(runner as any, 'loadState').mockResolvedValue(undefined);
      await expect(
        runner.start([
          {
            id: '1',
            recipientId: '1',
            recipientContact: '201000000001',
            rowData: { __id: '1' },
            assignedVariation: { id: 'v1', title: 'Var 1', content: 'A' },
            resolvedMessage: 'A',
            status: 'queued',
          },
          {
            id: '2',
            recipientId: '2',
            recipientContact: '201000000002',
            rowData: { __id: '2' },
            assignedVariation: { id: 'v2', title: 'Var 2', content: 'B' },
            resolvedMessage: 'B',
            status: 'queued',
          },
        ])
      ).rejects.toThrow(/1 message variation/i);

      await expect(
        runner.start([
          {
            id: '1',
            recipientId: '1',
            recipientContact: '201000000001',
            rowData: { __id: '1' },
            assignedVariation: { id: 'v1', title: 'Var 1', content: 'A' },
            resolvedMessage: 'A',
            status: 'queued',
            resolvedSteps: [
              { content: 'Follow 1', delayBeforeSeconds: 2 },
              { content: 'Follow 2', delayBeforeSeconds: 2 },
            ],
          },
        ])
      ).rejects.toThrow(/1 follow-up step/i);
    } finally {
      trialStatusSpy.mockRestore();
    }
  });

  it('approves orders idempotently without double-extending expiresAt', async () => {
    const store = new LicenseStore(makeTmpDir());
    const now = Date.now();
    const order = await store.createOrder({
      provider: 'manual_instapay',
      plan: 'starter-monthly',
      customerName: 'Tarek',
      customerPhone: '01012345678',
      transferRef: 'REF-1001',
    });

    const first = await store.fulfillPaidOrder(order.orderId, now);
    expect(first.ok).toBe(true);
    expect(first.alreadyProcessed).toBe(false);
    expect(first.isRenewal).toBe(false);
    expect(first.license.key).toMatch(/^WA-/);
    const days = Math.round((Date.parse(first.license.expiresAt) - now) / 86_400_000);
    expect(days).toBe(30);

    const countBefore = (await store.list()).length;
    const second = await store.fulfillPaidOrder(order.orderId, now + 5000);
    expect(second.ok).toBe(true);
    expect(second.alreadyProcessed).toBe(true);
    expect(second.license.expiresAt).toBe(first.license.expiresAt);
    expect((await store.list()).length).toBe(countBefore);
  });

  it('renews existing keys, handles expired renewals, upgrades entitlements, and protects against crash replay', async () => {
    const store = new LicenseStore(makeTmpDir());
    const now = Date.now();
    const tenDaysLater = new Date(now + 10 * 86_400_000).toISOString();

    await store.create({
      key: 'WA-RENEW-1111-2222',
      customerName: 'Mona',
      plan: 'starter-monthly',
      status: 'active',
      maxSeats: 1,
      entitlements: { ...PLAN_DEFAULTS['starter-monthly'] },
      hwids: [],
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      expiresAt: tenDaysLater,
    });

    // Active renewal + upgrade starter -> pro
    const renewOrder = await store.createOrder({
      provider: 'manual_vf_cash',
      plan: 'pro-monthly',
      customerName: 'Mona',
      customerPhone: '01000000001',
      existingLicenseKey: 'WA-RENEW-1111-2222',
      transferRef: 'VF-99',
    });
    const res = await store.fulfillPaidOrder(renewOrder.orderId, now);
    expect(res.ok).toBe(true);
    expect(res.isRenewal).toBe(true);
    expect(res.license.key).toBe('WA-RENEW-1111-2222');
    expect(res.license.plan).toBe('pro-monthly');
    expect(res.license.entitlements.maxSessions).toBe(PLAN_DEFAULTS['pro-monthly'].maxSessions);
    expect(Date.parse(res.license.expiresAt)).toBe(Date.parse(tenDaysLater) + 30 * 86_400_000);
    expect((await store.list()).length).toBe(1);

    // Renewal of an expired license extends from now
    await store.create({
      key: 'WA-EXPD-1111-2222',
      customerName: 'Omar',
      plan: 'starter-monthly',
      status: 'active',
      maxSeats: 1,
      entitlements: { ...PLAN_DEFAULTS['starter-monthly'] },
      hwids: [],
      createdAt: new Date(now - 60 * 86_400_000).toISOString(),
      updatedAt: new Date(now - 60 * 86_400_000).toISOString(),
      expiresAt: new Date(now - 10 * 86_400_000).toISOString(),
    });
    const expOrder = await store.createOrder({
      provider: 'manual_instapay',
      plan: 'starter-monthly',
      existingLicenseKey: 'WA-EXPD-1111-2222',
      transferRef: 'IP-22',
    });
    const expRes = await store.fulfillPaidOrder(expOrder.orderId, now);
    expect(expRes.ok).toBe(true);
    expect(Date.parse(expRes.license.expiresAt)).toBe(now + 30 * 86_400_000);

    // Crash safety: license already has lastOrderId === order.orderId while order is still pending
    const crashOrder = await store.createOrder({
      provider: 'manual_instapay',
      plan: 'starter-monthly',
      existingLicenseKey: 'WA-EXPD-1111-2222',
      transferRef: 'IP-CRASH',
    });
    const preExpiry = expRes.license.expiresAt;
    await store.update('WA-EXPD-1111-2222', { lastOrderId: crashOrder.orderId });
    const crashRes = await store.fulfillPaidOrder(crashOrder.orderId, now);
    expect(crashRes.ok).toBe(true);
    expect(crashRes.license.expiresAt).toBe(preExpiry);
  });

  it('handles reject and revoke/refund transitions properly', async () => {
    const store = new LicenseStore(makeTmpDir());
    const pendingToReject = await store.createOrder({
      provider: 'manual_instapay',
      plan: 'starter-monthly',
      transferRef: 'BAD-REF',
    });
    const rej = await store.rejectOrder(pendingToReject.orderId, 'Transfer not found');
    expect(rej.ok).toBe(true);
    expect(rej.order.status).toBe('rejected');

    const tryPay = await store.fulfillPaidOrder(pendingToReject.orderId);
    expect(tryPay.ok).toBe(false);
    expect(tryPay.code).toBe('ORDER_NOT_PAYABLE');

    const paidOrder = await store.createOrder({
      provider: 'manual_vf_cash',
      plan: 'starter-monthly',
      transferRef: 'GOOD-REF',
    });
    const fulfilled = await store.fulfillPaidOrder(paidOrder.orderId);
    expect(fulfilled.ok).toBe(true);

    const rev1 = await store.revokeOrder(paidOrder.orderId);
    expect(rev1.ok).toBe(true);
    expect(rev1.alreadyProcessed).toBe(false);
    expect(rev1.order.status).toBe('refunded');
    expect(rev1.license.status).toBe('revoked');

    const rev2 = await store.revokeOrder(paidOrder.orderId);
    expect(rev2.ok).toBe(true);
    expect(rev2.alreadyProcessed).toBe(true);
  });

  it('verifies HMAC signatures strictly and deduplicates webhook deliveries', async () => {
    const secret = 'test-secret';
    const raw = '{"eventId":"evt_1","type":"order.paid"}';
    const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');

    expect(verifyHmacSignature(raw, sig, secret)).toBe(true);
    expect(verifyHmacSignature(raw, `sha256=${sig}`, secret)).toBe(true);
    expect(verifyHmacSignature(raw + ' ', sig, secret)).toBe(false);
    expect(verifyHmacSignature(raw, '', secret)).toBe(false);
    expect(verifyHmacSignature(raw, 'abcd', secret)).toBe(false);

    const srvDir = makeTmpDir();
    const { privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    process.env.LICENSE_DATA_DIR = srvDir;
    process.env.WEBHOOK_SECRET = secret;
    process.env.ADMIN_API_SECRET = 'admin-test';
    process.env.LICENSE_PRIVATE_KEY_B64 = Buffer.from(privateKey, 'utf8').toString('base64');

    let srv: any;
    jest.isolateModules(() => {
      srv = require('../../license-server/server');
    });

    const payloadStr = JSON.stringify({
      eventId: 'evt_1',
      type: 'order.paid',
      plan: 'starter-monthly',
      customer: { name: 'A', phone: '01000000000' },
    });
    const validSig = crypto.createHmac('sha256', secret).update(payloadStr).digest('hex');

    // Invalid signature rejected before any store write
    const bad = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/local_webhook',
      body: payloadStr,
      headers: { 'x-signature': '0'.repeat(64) },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.body.code).toBe('INVALID_SIGNATURE');
    expect((await srv.store.listOrders()).length).toBe(0);

    // Valid signature fulfills order
    const ok1 = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/local_webhook',
      body: payloadStr,
      headers: { 'x-signature': validSig },
    });
    expect(ok1.statusCode).toBe(200);
    expect(ok1.body.success).toBe(true);
    expect(ok1.body.licenseKey).toMatch(/^WA-/);

    // Duplicate delivery returns duplicate:true without creating a second order/license
    const ok2 = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/local_webhook',
      body: payloadStr,
      headers: { 'x-signature': validSig },
    });
    expect(ok2.statusCode).toBe(200);
    expect(ok2.body.duplicate).toBe(true);
    expect((await srv.store.listOrders()).length).toBe(1);
    expect((await srv.store.list()).length).toBe(1);
  });

  it('keeps public checkout status private while pending', async () => {
    const srvDir = makeTmpDir();
    const { privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    process.env.LICENSE_DATA_DIR = srvDir;
    process.env.ADMIN_API_SECRET = 'admin-test';
    process.env.LICENSE_PRIVATE_KEY_B64 = Buffer.from(privateKey, 'utf8').toString('base64');

    let srv: any;
    jest.isolateModules(() => {
      srv = require('../../license-server/server');
    });

    const created = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/checkout/orders',
      body: {
        plan: 'starter-monthly',
        paymentMethod: 'instapay',
        customerName: 'Nour',
        customerPhone: '01099887766',
        customerEmail: 'nour@example.com',
        transferRef: 'REF-PRIVATE-1',
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.body.orderId).toMatch(/^ORD-[A-F0-9]{24}$/);

    const status = await invokeServer(srv.handleRequest, {
      method: 'GET',
      url: `/api/checkout/status?orderId=${encodeURIComponent(created.body.orderId)}`,
    });
    expect(status.statusCode).toBe(200);
    expect(status.body.status).toBe('pending');
    expect('customerPhone' in status.body).toBe(false);
    expect('customerEmail' in status.body).toBe(false);
    expect('issuedLicenseKey' in status.body).toBe(false);
  });

  it('enforces strict variant mapping, paid totals, and pending-order plan parity for Lemon Squeezy webhooks', async () => {
    const secret = 'ls-webhook-secret';
    const srvDir = makeTmpDir();
    const { privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    process.env.LICENSE_DATA_DIR = srvDir;
    process.env.WEBHOOK_SECRET = secret;
    process.env.ADMIN_API_SECRET = 'admin-test';
    process.env.LICENSE_PRIVATE_KEY_B64 = Buffer.from(privateKey, 'utf8').toString('base64');
    process.env.LS_VARIANT_PLAN_MAP = JSON.stringify({
      MAPPED_STARTER: 'starter-monthly',
      MAPPED_AGENCY: 'agency-monthly',
    });
    delete process.env.LS_VARIANT_PRICE_MAP;

    let srv: any;
    jest.isolateModules(() => {
      srv = require('../../license-server/server');
    });

    const sign = (raw: string) => crypto.createHmac('sha256', secret).update(raw).digest('hex');

    // 1. Unmapped variant with custom_data.plan override -> 400
    const unmappedPayload = JSON.stringify({
      meta: { event_name: 'order_created', custom_data: { plan: 'agency-monthly' } },
      data: {
        id: 'LS_UNMAPPED_1',
        attributes: { variant_id: 'UNMAPPED_VARIANT', total: 100, currency: 'USD', status: 'paid' },
      },
    });
    const unmappedRes = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: unmappedPayload,
      headers: { 'x-signature': sign(unmappedPayload) },
    });
    expect(unmappedRes.statusCode).toBe(400);
    expect(unmappedRes.body.code).toBe('UNMAPPED_VARIANT');

    // 2. Underpaid mapped variant -> 400
    const underpaidPayload = JSON.stringify({
      meta: { event_name: 'order_created' },
      data: {
        id: 'LS_UNDERPAID_1',
        attributes: { variant_id: 'MAPPED_STARTER', total: 100, currency: 'EGP', status: 'paid' },
      },
    });
    const underpaidRes = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: underpaidPayload,
      headers: { 'x-signature': sign(underpaidPayload) },
    });
    expect(underpaidRes.statusCode).toBe(400);
    expect(underpaidRes.body.code).toBe('UNDERPAID_ORDER');

    // 3. Pending order plan mismatch via custom_data.orderId -> 400
    const pendingAgency = await srv.store.createOrder({
      provider: 'manual_instapay',
      plan: 'agency-monthly',
      customerName: 'Agency Buyer',
      customerPhone: '01012345678',
    });
    const mismatchPayload = JSON.stringify({
      meta: { event_name: 'order_created', custom_data: { orderId: pendingAgency.orderId } },
      data: {
        id: 'LS_MISMATCH_1',
        attributes: { variant_id: 'MAPPED_STARTER', total: 47500, currency: 'EGP', status: 'paid' },
      },
    });
    const mismatchRes = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: mismatchPayload,
      headers: { 'x-signature': sign(mismatchPayload) },
    });
    expect(mismatchRes.statusCode).toBe(400);
    expect(mismatchRes.body.code).toBe('ORDER_PLAN_MISMATCH');
    expect((await srv.store.list()).length).toBe(0);

    // 4. Valid mapped variant with matching amount fulfills and ignores custom_data.plan override
    const validPayload = JSON.stringify({
      meta: { event_name: 'order_created', custom_data: { plan: 'agency-monthly' } },
      data: {
        id: 'LS_VALID_1',
        attributes: {
          first_order_item: { variant_id: 'MAPPED_STARTER' },
          total: 47500,
          currency: 'EGP',
          status: 'paid',
          user_name: 'Starter Buyer',
          user_email: 'starter@example.com',
        },
      },
    });
    const validRes = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: validPayload,
      headers: { 'x-signature': sign(validPayload) },
    });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.body.success).toBe(true);
    const issued = await srv.store.get(validRes.body.licenseKey);
    expect(issued.plan).toBe('starter-monthly');
  });

  it('normalizes Egyptian local numbers to WhatsApp format', () => {
    expect(toWaPhone('01012345678')).toBe('201012345678');
  });
});
