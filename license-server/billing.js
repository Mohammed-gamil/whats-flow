const { PLAN_CATALOG, getPlanPricing } = require('./crypto');

/**
 * Normalizes phone numbers into wa.me digits format (handles Egyptian 01xxxxxxxxx numbers).
 */
function toWaPhone(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = '2' + digits;
  }
  return digits;
}

/**
 * Builds a plain-text, zero-emoji bilingual WhatsApp delivery URL for a fulfilled order.
 */
function buildWhatsAppDeliveryUrl(order, license) {
  const phone = toWaPhone(order?.customerPhone || license?.billingPhone || '');
  if (!phone) return '';
  const plan = order?.plan || license?.plan || '';
  const key = license?.key || order?.issuedLicenseKey || '';
  const expiresDate = license?.expiresAt ? String(license.expiresAt).slice(0, 10) : '';
  const isRenewal = Boolean(order?.isRenewal);

  const lines = isRenewal
    ? [
        'Whats-Flow License Renewed',
        `Plan: ${plan}`,
        `License Key: ${key}`,
        `New Expiry Date: ${expiresDate}`,
        'Return to the app and click Refresh / Check Renewal to sync your subscription.',
        '',
        'تم تجديد ترخيص Whats-Flow بنجاح',
        `الباقة: ${plan}`,
        `مفتاح الترخيص: ${key}`,
        `تاريخ الانتهاء الجديد: ${expiresDate}`,
        'افتح البرنامج واضغط Refresh / Check Renewal لتفعيل المدة الجديدة.',
      ]
    : [
        'Whats-Flow License Issued',
        `Plan: ${plan}`,
        `License Key: ${key}`,
        `Expiry Date: ${expiresDate}`,
        'Open Whats-Flow > enter your key > Activate.',
        '',
        'تم إصدار ترخيص Whats-Flow بنجاح',
        `الباقة: ${plan}`,
        `مفتاح الترخيص: ${key}`,
        `تاريخ الانتهاء: ${expiresDate}`,
        'افتح البرنامج > أدخل المفتاح > اضغط Activate.',
      ];

  return `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
}

/**
 * Sends a transactional license email via Resend when RESEND_API_KEY and recipient email are present.
 * Never throws; gracefully skips if unconfigured.
 */
async function sendLicenseEmail({ order, license, env = process.env }) {
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  const toEmail = String(order?.customerEmail || license?.billingEmail || license?.customerEmail || '').trim();
  if (!apiKey || !toEmail) {
    return { sent: false, skipped: true };
  }
  const from = String(env.RESEND_FROM || 'Whats-Flow <onboarding@resend.dev>').trim();
  const plan = order?.plan || license?.plan || '';
  const key = license?.key || order?.issuedLicenseKey || '';
  const expiresDate = license?.expiresAt ? String(license.expiresAt).slice(0, 10) : '';
  const isRenewal = Boolean(order?.isRenewal);

  const subject = isRenewal
    ? `Whats-Flow license renewed (${plan})`
    : `Your Whats-Flow license key (${plan})`;

  const text = isRenewal
    ? [
        `Hello ${order?.customerName || 'Customer'},`,
        '',
        `Your Whats-Flow license has been renewed.`,
        `Order ID: ${order?.orderId || ''}`,
        `Plan: ${plan}`,
        `License Key: ${key}`,
        `New Expiry Date: ${expiresDate}`,
        '',
        'Open Whats-Flow and click Refresh / Check Renewal to sync immediately.',
      ].join('\n')
    : [
        `Hello ${order?.customerName || 'Customer'},`,
        '',
        `Thank you for purchasing Whats-Flow.`,
        `Order ID: ${order?.orderId || ''}`,
        `Plan: ${plan}`,
        `License Key: ${key}`,
        `Expiry Date: ${expiresDate}`,
        '',
        'Open Whats-Flow, paste your license key, accept the Terms, and click Activate.',
      ].join('\n');

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [toEmail],
        subject,
        text,
      }),
    });
    if (!res.ok) {
      return { sent: false, skipped: false, status: res.status };
    }
    return { sent: true, skipped: false, status: res.status };
  } catch (err) {
    return { sent: false, skipped: false, error: err?.message || 'email_failed' };
  }
}

function parseVariantPlanMap(env = process.env) {
  const raw = String(env.LS_VARIANT_PLAN_MAP || '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseVariantPriceMap(env = process.env) {
  const raw = String(env.LS_VARIANT_PRICE_MAP || '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseMinorAmount(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

/**
 * Resolves expected server-side currency and minimum minor-unit amount for a Lemon Squeezy variant/plan.
 * Uses LS_VARIANT_PRICE_MAP[variantId] when configured, otherwise defaults to PLAN_CATALOG EGP price * 100.
 */
function resolveExpectedLemonSqueezyPrice(variantId, plan, env = process.env) {
  const priceMap = parseVariantPriceMap(env);
  if (variantId && Object.prototype.hasOwnProperty.call(priceMap, variantId)) {
    const entry = priceMap[variantId];
    const defaultCurrency = String(env.LS_DEFAULT_CURRENCY || 'EGP').trim().toUpperCase() || 'EGP';
    if (typeof entry === 'number') {
      if (Number.isFinite(entry) && entry > 0) {
        return { currency: defaultCurrency, minAmount: Math.floor(entry) };
      }
      return null;
    }
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const currency = String(entry.currency || defaultCurrency).trim().toUpperCase();
      const rawAmount = entry.minAmount !== undefined ? entry.minAmount : entry.amount;
      const minAmount = Number(rawAmount);
      if (currency && Number.isFinite(minAmount) && minAmount > 0) {
        return { currency, minAmount: Math.floor(minAmount) };
      }
    }
    return null;
  }

  const pricing = getPlanPricing(plan, env);
  if (!pricing || !Number.isFinite(pricing.priceEgp) || pricing.priceEgp <= 0) {
    return null;
  }
  return {
    currency: 'EGP',
    minAmount: pricing.priceEgp * 100,
  };
}

/**
 * Validates a normalized Lemon Squeezy paid webhook event against server-side variant mapping,
 * payment status, currency, and expected minimum amount.
 */
function validateLemonSqueezyPaidEvent(evt, env = process.env) {
  if (!evt || typeof evt !== 'object') {
    return { ok: false, code: 'INVALID_WEBHOOK', error: 'Invalid Lemon Squeezy webhook payload.' };
  }
  if (!evt.plan || !Object.prototype.hasOwnProperty.call(PLAN_CATALOG, evt.plan)) {
    return {
      ok: false,
      code: 'UNMAPPED_VARIANT',
      error: 'Lemon Squeezy variant is not mapped to a valid plan in LS_VARIANT_PLAN_MAP.',
    };
  }
  if (evt.paymentStatusPresent && evt.paymentStatus !== 'paid') {
    return {
      ok: false,
      code: 'PAYMENT_NOT_PAID',
      error: `Lemon Squeezy payment status must be "paid" (received "${evt.paymentStatus || ''}").`,
    };
  }

  const expected = resolveExpectedLemonSqueezyPrice(evt.variantId, evt.plan, env);
  if (!expected) {
    return {
      ok: false,
      code: 'INVALID_PLAN_PRICING',
      error: 'Server-side pricing configuration for Lemon Squeezy variant is invalid.',
    };
  }

  if (!evt.paymentCurrency || evt.paymentCurrency !== expected.currency) {
    return {
      ok: false,
      code: 'PAYMENT_CURRENCY_MISMATCH',
      error: `Payment currency "${evt.paymentCurrency || ''}" does not match expected currency "${expected.currency}".`,
    };
  }

  if (!Number.isFinite(evt.paymentAmountMinor) || evt.paymentAmountMinor < expected.minAmount) {
    return {
      ok: false,
      code: 'UNDERPAID_ORDER',
      error: `Paid amount (${evt.paymentAmountMinor ?? 'missing'}) is below expected minimum (${expected.minAmount} ${expected.currency} minor units).`,
    };
  }

  return {
    ok: true,
    expectedCurrency: expected.currency,
    expectedAmountMinor: expected.minAmount,
  };
}

/**
 * Normalizes incoming verified payment webhook payloads into a provider-agnostic structure.
 *
 * Generic `local_webhook` JSON contract:
 * {
 *   "eventId": "evt_unique_123",
 *   "type": "order.paid" | "order.refunded",
 *   "orderId": "ORD-..." (optional; links an existing pending order),
 *   "providerOrderRef": "tx_456" (optional),
 *   "plan": "starter-monthly" | "pro-monthly" | "agency-monthly" | "annual",
 *   "amountEgp": 475 (optional),
 *   "customer": { "name": "...", "phone": "...", "email": "..." },
 *   "licenseKey": "WA-..." (optional; triggers renewal),
 *   "hwid": "..." (optional)
 * }
 */
function normalizeWebhookPayload(provider, body, env = process.env) {
  const payload = body && typeof body === 'object' ? body : {};

  if (provider === 'local_webhook') {
    const eventType = String(payload.type || '').trim();
    const mappedType =
      eventType === 'order.paid'
        ? 'paid'
        : eventType === 'order.refunded'
          ? 'refunded'
          : 'ignored';
    const customer = payload.customer && typeof payload.customer === 'object' ? payload.customer : {};
    return {
      type: mappedType,
      eventId: String(payload.eventId || '').trim().slice(0, 160),
      providerOrderRef: String(payload.providerOrderRef || '').trim().slice(0, 160),
      orderId: String(payload.orderId || '').trim().toUpperCase().slice(0, 64),
      plan: String(payload.plan || '').trim(),
      amountEgp: payload.amountEgp !== undefined ? Number(payload.amountEgp) : undefined,
      customerName: String(customer.name || payload.customerName || 'Customer').trim().slice(0, 120),
      customerPhone: String(customer.phone || payload.customerPhone || '').trim().slice(0, 32),
      customerEmail: String(customer.email || payload.customerEmail || '').trim().slice(0, 160),
      existingLicenseKey: String(payload.licenseKey || payload.existingLicenseKey || '')
        .trim()
        .toUpperCase()
        .slice(0, 64),
      hwid: String(payload.hwid || '').trim().slice(0, 128),
      subscriptionId: String(payload.subscriptionId || '').trim().slice(0, 128),
    };
  }

  if (provider === 'lemonsqueezy') {
    const meta = payload.meta && typeof payload.meta === 'object' ? payload.meta : {};
    const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
    const attrs = data.attributes && typeof data.attributes === 'object' ? data.attributes : {};
    const custom = meta.custom_data && typeof meta.custom_data === 'object' ? meta.custom_data : {};
    const eventName = String(meta.event_name || '').trim();

    let type = 'ignored';
    if (eventName === 'order_created' || eventName === 'subscription_payment_success') {
      type = 'paid';
    } else if (eventName === 'order_refunded' || eventName === 'subscription_payment_refunded') {
      type = 'refunded';
    }

    const dataId = data.id !== undefined ? String(data.id) : '';
    const eventId = eventName && dataId ? `${eventName}:${dataId}` : '';
    const providerOrderRef = eventName.startsWith('order_')
      ? dataId
      : String(attrs.order_id || dataId || '').trim();

    const rawVariantId =
      attrs.first_order_item &&
      attrs.first_order_item.variant_id !== undefined &&
      attrs.first_order_item.variant_id !== null
        ? attrs.first_order_item.variant_id
        : attrs.variant_id;
    const variantId = rawVariantId !== undefined && rawVariantId !== null ? String(rawVariantId).trim() : '';
    const variantMap = parseVariantPlanMap(env);
    const mappedPlan =
      variantId && Object.prototype.hasOwnProperty.call(variantMap, variantId)
        ? String(variantMap[variantId] || '').trim()
        : '';
    const plan = mappedPlan && Object.prototype.hasOwnProperty.call(PLAN_CATALOG, mappedPlan) ? mappedPlan : '';

    const paymentStatusPresent = attrs.status !== undefined && attrs.status !== null;
    const paymentStatus = paymentStatusPresent ? String(attrs.status).trim().toLowerCase() : '';
    const paymentCurrency = String(attrs.currency || '').trim().toUpperCase();
    const hasTotal = attrs.total !== undefined && attrs.total !== null && attrs.total !== '';
    const paymentAmountMinor = hasTotal ? parseMinorAmount(attrs.total) : parseMinorAmount(attrs.subtotal);
    const amountEgp =
      paymentCurrency === 'EGP' && Number.isFinite(paymentAmountMinor)
        ? Math.floor(paymentAmountMinor / 100)
        : undefined;

    return {
      type,
      eventId: eventId.slice(0, 160),
      providerOrderRef: providerOrderRef.slice(0, 160),
      orderId: String(custom.orderId || custom.order_id || '').trim().toUpperCase().slice(0, 64),
      variantId,
      plan,
      amountEgp,
      paymentStatus,
      paymentStatusPresent,
      paymentCurrency,
      paymentAmountMinor,
      customerName: String(attrs.user_name || custom.customerName || 'Customer').trim().slice(0, 120),
      customerPhone: String(custom.customerPhone || custom.phone || '').trim().slice(0, 32),
      customerEmail: String(attrs.user_email || custom.customerEmail || '').trim().slice(0, 160),
      existingLicenseKey: String(custom.licenseKey || custom.license_key || '')
        .trim()
        .toUpperCase()
        .slice(0, 64),
      hwid: String(custom.hwid || '').trim().slice(0, 128),
      subscriptionId: attrs.subscription_id ? String(attrs.subscription_id).trim().slice(0, 128) : '',
    };
  }

  return { type: 'ignored' };
}

module.exports = {
  toWaPhone,
  buildWhatsAppDeliveryUrl,
  sendLicenseEmail,
  normalizeWebhookPayload,
  validateLemonSqueezyPaidEvent,
};
