const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');

const { normalizeWebhookPayload, validateLemonSqueezyPaidEvent } = require('./billing');

function signPayload(raw, secret) {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex');
}

function invokeServer(handleRequest, { method, url, body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const rawStr =
      typeof body === 'string'
        ? body
        : body !== undefined
          ? JSON.stringify(body)
          : '';
    const stream = rawStr ? Readable.from([Buffer.from(rawStr, 'utf8')]) : Readable.from([]);
    const req = Object.assign(stream, {
      method,
      url,
      headers: {
        host: 'localhost:4100',
        'content-type': 'application/json',
        ...headers,
      },
      socket: { remoteAddress: '127.0.0.1' },
    });

    const res = {
      statusCode: 200,
      headers: {},
      writeHead(code, respHeaders) {
        this.statusCode = code;
        this.headers = respHeaders || {};
      },
      end(chunk) {
        const text = chunk ? Buffer.from(chunk).toString('utf8') : '';
        let parsed = text;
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

function loadFreshServer(envOverrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-ls-webhook-'));
  const { privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const savedEnv = { ...process.env };
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.WEBHOOK_SECRET_LEMONSQUEEZY;
  delete process.env.LS_VARIANT_PLAN_MAP;
  delete process.env.LS_VARIANT_PRICE_MAP;
  delete process.env.LS_DEFAULT_CURRENCY;

  Object.assign(process.env, {
    LICENSE_DATA_DIR: tmpDir,
    WEBHOOK_SECRET: 'test-webhook-secret',
    ADMIN_API_SECRET: 'test-admin-secret',
    LICENSE_PRIVATE_KEY_B64: Buffer.from(privateKey, 'utf8').toString('base64'),
    ...envOverrides,
  });

  const serverPath = require.resolve('./server');
  delete require.cache[serverPath];
  const srv = require('./server');

  return {
    srv,
    cleanup() {
      process.env = savedEnv;
      delete require.cache[serverPath];
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('normalizeWebhookPayload ignores client custom_data.plan when variant is unmapped', () => {
  const evt = normalizeWebhookPayload(
    'lemonsqueezy',
    {
      meta: {
        event_name: 'order_created',
        custom_data: { plan: 'agency-monthly', customerName: 'Attacker' },
      },
      data: {
        id: 'ORD_1',
        attributes: {
          variant_id: 'UNMAPPED_VARIANT',
          total: 100,
          currency: 'USD',
          status: 'paid',
          user_name: 'Attacker',
          user_email: 'attacker@example.invalid',
        },
      },
    },
    { LS_VARIANT_PLAN_MAP: JSON.stringify({ MAPPED_STARTER: 'starter-monthly' }) }
  );

  assert.equal(evt.type, 'paid');
  assert.equal(evt.variantId, 'UNMAPPED_VARIANT');
  assert.equal(evt.plan, '');
  assert.equal(evt.paymentStatus, 'paid');
  assert.equal(evt.paymentStatusPresent, true);
  assert.equal(evt.paymentCurrency, 'USD');
  assert.equal(evt.paymentAmountMinor, 100);
  assert.equal(evt.amountEgp, undefined);
});

test('normalizeWebhookPayload resolves mapped variant from first_order_item or attrs.variant_id and ignores custom_data.plan override', () => {
  const env = { LS_VARIANT_PLAN_MAP: JSON.stringify({ '101': 'starter-monthly', '202': 'pro-monthly' }) };

  const orderEvt = normalizeWebhookPayload(
    'lemonsqueezy',
    {
      meta: { event_name: 'order_created', custom_data: { plan: 'agency-monthly' } },
      data: {
        id: '1001',
        attributes: {
          first_order_item: { variant_id: 101 },
          total: 47500,
          currency: 'egp',
          status: 'PAID',
        },
      },
    },
    env
  );
  assert.equal(orderEvt.variantId, '101');
  assert.equal(orderEvt.plan, 'starter-monthly');
  assert.equal(orderEvt.paymentStatus, 'paid');
  assert.equal(orderEvt.paymentCurrency, 'EGP');
  assert.equal(orderEvt.paymentAmountMinor, 47500);
  assert.equal(orderEvt.amountEgp, 475);

  const subEvt = normalizeWebhookPayload(
    'lemonsqueezy',
    {
      meta: { event_name: 'subscription_payment_success', custom_data: { plan: 'annual' } },
      data: {
        id: '2002',
        attributes: {
          variant_id: 202,
          subtotal: 95000,
          currency: 'EGP',
          status: 'paid',
          subscription_id: 'sub_123',
        },
      },
    },
    env
  );
  assert.equal(subEvt.variantId, '202');
  assert.equal(subEvt.plan, 'pro-monthly');
  assert.equal(subEvt.paymentAmountMinor, 95000);
  assert.equal(subEvt.amountEgp, 950);
});

test('normalizeWebhookPayload does not fall back to subtotal when total is explicitly 0', () => {
  const env = { LS_VARIANT_PLAN_MAP: JSON.stringify({ MAPPED_STARTER: 'starter-monthly' }) };
  const evt = normalizeWebhookPayload(
    'lemonsqueezy',
    {
      meta: { event_name: 'order_created' },
      data: {
        id: 'ZERO_1',
        attributes: {
          variant_id: 'MAPPED_STARTER',
          total: 0,
          subtotal: 47500,
          currency: 'EGP',
          status: 'paid',
        },
      },
    },
    env
  );
  assert.equal(evt.paymentAmountMinor, 0);
  const check = validateLemonSqueezyPaidEvent(evt, env);
  assert.equal(check.ok, false);
  assert.equal(check.code, 'UNDERPAID_ORDER');
});

test('validateLemonSqueezyPaidEvent enforces status, currency, and expected amount including LS_VARIANT_PRICE_MAP', () => {
  const baseEnv = {
    LS_VARIANT_PLAN_MAP: JSON.stringify({ MAPPED_STARTER: 'starter-monthly' }),
  };

  const validEgp = normalizeWebhookPayload(
    'lemonsqueezy',
    {
      meta: { event_name: 'order_created' },
      data: {
        id: '1',
        attributes: { variant_id: 'MAPPED_STARTER', total: 47500, currency: 'EGP', status: 'paid' },
      },
    },
    baseEnv
  );
  assert.equal(validateLemonSqueezyPaidEvent(validEgp, baseEnv).ok, true);

  const nonPaid = { ...validEgp, paymentStatus: 'pending', paymentStatusPresent: true };
  assert.equal(validateLemonSqueezyPaidEvent(nonPaid, baseEnv).code, 'PAYMENT_NOT_PAID');

  const wrongCurrency = { ...validEgp, paymentCurrency: 'USD' };
  assert.equal(validateLemonSqueezyPaidEvent(wrongCurrency, baseEnv).code, 'PAYMENT_CURRENCY_MISMATCH');

  const underpaid = { ...validEgp, paymentAmountMinor: 47499 };
  assert.equal(validateLemonSqueezyPaidEvent(underpaid, baseEnv).code, 'UNDERPAID_ORDER');

  // With LS_VARIANT_PRICE_MAP for USD and discount floor
  const usdEnv = {
    ...baseEnv,
    LS_VARIANT_PRICE_MAP: JSON.stringify({
      MAPPED_STARTER: { currency: 'USD', minAmount: 800 },
    }),
  };
  const validUsd = normalizeWebhookPayload(
    'lemonsqueezy',
    {
      meta: { event_name: 'order_created' },
      data: {
        id: '2',
        attributes: { variant_id: 'MAPPED_STARTER', total: 800, currency: 'USD', status: 'paid' },
      },
    },
    usdEnv
  );
  assert.equal(validateLemonSqueezyPaidEvent(validUsd, usdEnv).ok, true);

  const underpaidUsd = { ...validUsd, paymentAmountMinor: 799 };
  assert.equal(validateLemonSqueezyPaidEvent(underpaidUsd, usdEnv).code, 'UNDERPAID_ORDER');
});

test('POST /api/webhooks/payment/lemonsqueezy rejects unmapped variant and custom_data.plan override with HTTP 400', async () => {
  const secret = 'ls-secret-1';
  const { srv, cleanup } = loadFreshServer({
    WEBHOOK_SECRET: secret,
    LS_VARIANT_PLAN_MAP: JSON.stringify({ MAPPED_STARTER: 'starter-monthly' }),
  });

  try {
    const payload = JSON.stringify({
      meta: {
        event_name: 'order_created',
        custom_data: { plan: 'agency-monthly', customerName: 'Inert Marker' },
      },
      data: {
        id: 'MARKER_1',
        attributes: {
          variant_id: 'UNMAPPED_VARIANT',
          total: 100,
          currency: 'USD',
          status: 'paid',
          user_name: 'Inert Marker',
          user_email: 'marker@example.invalid',
        },
      },
    });

    const res = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: payload,
      headers: { 'x-signature': signPayload(payload, secret) },
    });

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'UNMAPPED_VARIANT');
    assert.equal((await srv.store.listOrders()).length, 0);
    assert.equal((await srv.store.list()).length, 0);
  } finally {
    cleanup();
  }
});

test('POST /api/webhooks/payment/lemonsqueezy rejects underpaid totals, wrong currency, and non-paid status with HTTP 400', async () => {
  const secret = 'ls-secret-2';
  const { srv, cleanup } = loadFreshServer({
    WEBHOOK_SECRET: secret,
    LS_VARIANT_PLAN_MAP: JSON.stringify({ MAPPED_STARTER: 'starter-monthly' }),
  });

  try {
    const cases = [
      {
        id: 'UNDERPAID_1',
        attrs: { variant_id: 'MAPPED_STARTER', total: 100, currency: 'EGP', status: 'paid' },
        expectedCode: 'UNDERPAID_ORDER',
      },
      {
        id: 'CURRENCY_1',
        attrs: { variant_id: 'MAPPED_STARTER', total: 47500, currency: 'USD', status: 'paid' },
        expectedCode: 'PAYMENT_CURRENCY_MISMATCH',
      },
      {
        id: 'STATUS_1',
        attrs: { variant_id: 'MAPPED_STARTER', total: 47500, currency: 'EGP', status: 'pending' },
        expectedCode: 'PAYMENT_NOT_PAID',
      },
    ];

    for (const c of cases) {
      const payload = JSON.stringify({
        meta: { event_name: 'order_created' },
        data: { id: c.id, attributes: c.attrs },
      });
      const res = await invokeServer(srv.handleRequest, {
        method: 'POST',
        url: '/api/webhooks/payment/lemonsqueezy',
        body: payload,
        headers: { 'x-signature': signPayload(payload, secret) },
      });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.code, c.expectedCode);
    }

    assert.equal((await srv.store.listOrders()).length, 0);
    assert.equal((await srv.store.list()).length, 0);
  } finally {
    cleanup();
  }
});

test('POST /api/webhooks/payment/lemonsqueezy enforces pending-order plan parity on custom_data.orderId', async () => {
  const secret = 'ls-secret-3';
  const { srv, cleanup } = loadFreshServer({
    WEBHOOK_SECRET: secret,
    LS_VARIANT_PLAN_MAP: JSON.stringify({
      MAPPED_STARTER: 'starter-monthly',
      MAPPED_AGENCY: 'agency-monthly',
    }),
  });

  try {
    // Create a pending order for agency-monthly
    const pendingAgency = await srv.store.createOrder({
      provider: 'manual_instapay',
      plan: 'agency-monthly',
      customerName: 'Buyer',
      customerPhone: '01012345678',
    });

    // Attempt to fulfill agency-monthly pending order using a cheaper starter-monthly Lemon Squeezy payment
    const mismatchPayload = JSON.stringify({
      meta: {
        event_name: 'order_created',
        custom_data: { orderId: pendingAgency.orderId },
      },
      data: {
        id: 'LS_MISMATCH_1',
        attributes: {
          first_order_item: { variant_id: 'MAPPED_STARTER' },
          total: 47500,
          currency: 'EGP',
          status: 'paid',
          user_name: 'Buyer',
          user_email: 'buyer@example.com',
        },
      },
    });

    const badRes = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: mismatchPayload,
      headers: { 'x-signature': signPayload(mismatchPayload, secret) },
    });

    assert.equal(badRes.statusCode, 400);
    assert.equal(badRes.body.code, 'ORDER_PLAN_MISMATCH');
    const stillPending = await srv.store.getOrder(pendingAgency.orderId);
    assert.equal(stillPending.status, 'pending');
    assert.equal((await srv.store.list()).length, 0);

    // Matching agency-monthly payment fulfills the pending order
    const matchPayload = JSON.stringify({
      meta: {
        event_name: 'order_created',
        custom_data: { orderId: pendingAgency.orderId },
      },
      data: {
        id: 'LS_MATCH_1',
        attributes: {
          first_order_item: { variant_id: 'MAPPED_AGENCY' },
          total: 250000,
          currency: 'EGP',
          status: 'paid',
          user_name: 'Buyer',
          user_email: 'buyer@example.com',
        },
      },
    });

    const okRes = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: matchPayload,
      headers: { 'x-signature': signPayload(matchPayload, secret) },
    });

    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.body.success, true);
    assert.equal(okRes.body.orderId, pendingAgency.orderId);
    assert.match(okRes.body.licenseKey, /^WA-/);
    const issued = await srv.store.get(okRes.body.licenseKey);
    assert.equal(issued.plan, 'agency-monthly');
  } finally {
    cleanup();
  }
});

test('POST /api/webhooks/payment/lemonsqueezy fulfills valid subscription_payment_success and revokes on refund', async () => {
  const secret = 'ls-secret-4';
  const { srv, cleanup } = loadFreshServer({
    WEBHOOK_SECRET: secret,
    LS_VARIANT_PLAN_MAP: JSON.stringify({ SUB_PRO: 'pro-monthly' }),
  });

  try {
    const subPayload = JSON.stringify({
      meta: {
        event_name: 'subscription_payment_success',
        custom_data: { plan: 'agency-monthly' }, // must be ignored in favor of SUB_PRO -> pro-monthly
      },
      data: {
        id: 'INV_9001',
        attributes: {
          order_id: 'LS_ORD_9001',
          subscription_id: 'SUB_9001',
          variant_id: 'SUB_PRO',
          total: 95000,
          currency: 'EGP',
          status: 'paid',
          user_name: 'Subscriber',
          user_email: 'sub@example.com',
        },
      },
    });

    const res = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: subPayload,
      headers: { 'x-signature': signPayload(subPayload, secret) },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    const license = await srv.store.get(res.body.licenseKey);
    assert.equal(license.plan, 'pro-monthly');

    const refundPayload = JSON.stringify({
      meta: { event_name: 'subscription_payment_refunded' },
      data: {
        id: 'INV_9001',
        attributes: {
          order_id: 'LS_ORD_9001',
          status: 'refunded',
        },
      },
    });

    const refundRes = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/webhooks/payment/lemonsqueezy',
      body: refundPayload,
      headers: { 'x-signature': signPayload(refundPayload, secret) },
    });

    assert.equal(refundRes.statusCode, 200);
    assert.equal(refundRes.body.status, 'refunded');
    const revokedLicense = await srv.store.get(res.body.licenseKey);
    assert.equal(revokedLicense.status, 'revoked');
  } finally {
    cleanup();
  }
});
