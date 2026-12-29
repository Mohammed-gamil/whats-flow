const crypto = require('crypto');

const LEASE_DURATION_MS = 24 * 60 * 60 * 1000; // 24-hour signed lease

const TRIAL_ENTITLEMENTS = {
  maxSessions: 1,
  maxMessagesPerDay: 30,
  maxNumberCheckLimit: 10,
  allowDuplicateCheck: false,
  allowAiAutoReply: false,
  allowHotLeadAlerts: false,
  allowIntentRadar: 'teaser',
  allowGroupSuite: false,
  allowMultiSessionCampaign: false,
  allowAutoReact: false,
  allowReadReceipts: false,
  maxVariations: 1,
  maxFollowUpSteps: 1,
  maxFollowUps: 1,
  allowMediaSteps: false,
};

const PLAN_DEFAULTS = {
  'starter-monthly': {
    maxSessions: 1,
    maxMessagesPerDay: 150,
    maxNumberCheckLimit: null,
    allowDuplicateCheck: true,
    allowAiAutoReply: true,
    allowHotLeadAlerts: true,
    allowIntentRadar: true,
    allowGroupSuite: false,
    allowMultiSessionCampaign: false,
    allowAutoReact: false,
    allowReadReceipts: false,
    maxVariations: null,
    maxFollowUpSteps: null,
    maxFollowUps: null,
    allowMediaSteps: false,
  },
  'pro-monthly': {
    maxSessions: 3,
    maxMessagesPerDay: 500,
    maxNumberCheckLimit: null,
    allowDuplicateCheck: true,
    allowAiAutoReply: true,
    allowHotLeadAlerts: true,
    allowIntentRadar: true,
    allowGroupSuite: true,
    allowMultiSessionCampaign: true,
    allowAutoReact: true,
    allowReadReceipts: true,
    maxVariations: null,
    maxFollowUpSteps: null,
    maxFollowUps: null,
    allowMediaSteps: true,
  },
  'agency-monthly': {
    maxSessions: 10,
    maxMessagesPerDay: 2500,
    maxNumberCheckLimit: null,
    allowDuplicateCheck: true,
    allowAiAutoReply: true,
    allowHotLeadAlerts: true,
    allowIntentRadar: true,
    allowGroupSuite: true,
    allowMultiSessionCampaign: true,
    allowAutoReact: true,
    allowReadReceipts: true,
    maxVariations: null,
    maxFollowUpSteps: null,
    maxFollowUps: null,
    allowMediaSteps: true,
  },
  'trial-3d': { ...TRIAL_ENTITLEMENTS },
  'trial-7d': { ...TRIAL_ENTITLEMENTS },
  annual: {
    maxSessions: 5,
    maxMessagesPerDay: 1500,
    maxNumberCheckLimit: null,
    allowDuplicateCheck: true,
    allowAiAutoReply: true,
    allowHotLeadAlerts: true,
    allowIntentRadar: true,
    allowGroupSuite: true,
    allowMultiSessionCampaign: true,
    allowAutoReact: true,
    allowReadReceipts: true,
    maxVariations: null,
    maxFollowUpSteps: null,
    maxFollowUps: null,
    allowMediaSteps: true,
  },
};

function resolveEntitlements(record) {
  const plan = record?.plan || 'pro-monthly';
  const base = PLAN_DEFAULTS[plan] || PLAN_DEFAULTS['pro-monthly'];
  const src = record?.entitlements || record || {};
  const clampNullableInt = (val, fallback, min, max) => {
    if (val === null) return null;
    if (val === undefined) return fallback;
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  };
  const resolvedFollowUps = clampNullableInt(
    src.maxFollowUpSteps !== undefined ? src.maxFollowUpSteps : src.maxFollowUps,
    base.maxFollowUpSteps,
    0,
    20
  );
  const resolvedIntentRadar =
    src.allowIntentRadar === 'teaser' || typeof src.allowIntentRadar === 'boolean'
      ? src.allowIntentRadar
      : base.allowIntentRadar;
  return {
    maxSessions: Math.max(1, Number(src.maxSessions || record?.maxSessions || base.maxSessions)),
    maxMessagesPerDay: Math.max(1, Number(src.maxMessagesPerDay || record?.maxMessagesPerDay || base.maxMessagesPerDay)),
    maxNumberCheckLimit: clampNullableInt(src.maxNumberCheckLimit, base.maxNumberCheckLimit, 1, 10000),
    allowDuplicateCheck:
      src.allowDuplicateCheck !== undefined ? Boolean(src.allowDuplicateCheck) : base.allowDuplicateCheck,
    allowAiAutoReply: src.allowAiAutoReply !== undefined ? Boolean(src.allowAiAutoReply) : base.allowAiAutoReply,
    allowHotLeadAlerts:
      src.allowHotLeadAlerts !== undefined ? Boolean(src.allowHotLeadAlerts) : base.allowHotLeadAlerts,
    allowIntentRadar: resolvedIntentRadar,
    allowGroupSuite: src.allowGroupSuite !== undefined ? Boolean(src.allowGroupSuite) : base.allowGroupSuite,
    allowMultiSessionCampaign:
      src.allowMultiSessionCampaign !== undefined
        ? Boolean(src.allowMultiSessionCampaign)
        : base.allowMultiSessionCampaign,
    allowAutoReact: src.allowAutoReact !== undefined ? Boolean(src.allowAutoReact) : base.allowAutoReact,
    allowReadReceipts: src.allowReadReceipts !== undefined ? Boolean(src.allowReadReceipts) : base.allowReadReceipts,
    maxVariations: clampNullableInt(src.maxVariations, base.maxVariations, 1, 50),
    maxFollowUpSteps: resolvedFollowUps,
    maxFollowUps: resolvedFollowUps,
    allowMediaSteps: src.allowMediaSteps !== undefined ? Boolean(src.allowMediaSteps) : base.allowMediaSteps,
  };
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function generateLicenseKey() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const group = () => {
    const bytes = crypto.randomBytes(4);
    let out = '';
    for (let i = 0; i < 4; i++) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
  };
  return `WA-${group()}-${group()}-${group()}-${group()}`;
}

/**
 * Signs a 24h HWID-bound lease token (including dynamic entitlements) using Ed25519.
 * Token format: `<base64url(payloadJson)>.<base64url(ed25519Signature)>`
 */
function signLease(licenseRecord, hwid, privateKeyPem, nowMs = Date.now()) {
  const now = nowMs;
  const licenseExpiresAt = new Date(licenseRecord.expiresAt).getTime();
  const leaseExp = Math.min(now + LEASE_DURATION_MS, licenseExpiresAt);
  const entitlements = resolveEntitlements(licenseRecord);
  const daysRemaining = Math.max(0, Math.ceil((licenseExpiresAt - now) / 86_400_000));
  const today = new Date(now).toISOString().slice(0, 10);
  const rawUsage = licenseRecord?.usage && typeof licenseRecord.usage === 'object' ? licenseRecord.usage : {};
  const dailyUsed = rawUsage.quotaDate === today ? Math.max(0, Math.floor(Number(rawUsage.dailyUsed) || 0)) : 0;
  const totalUsed = Math.max(0, Math.floor(Number(rawUsage.totalUsed) || 0));

  const payload = {
    v: 2,
    keyId: licenseRecord.key.slice(-8),
    hwid,
    plan: licenseRecord.plan || 'pro-monthly',
    customerName: licenseRecord.customerName || 'Customer',
    maxSeats: licenseRecord.maxSeats || 1,
    entitlements,
    daysRemaining,
    usage: {
      quotaDate: today,
      dailyUsed,
      maxMessagesPerDay: entitlements.maxMessagesPerDay,
      remainingToday: Math.max(0, entitlements.maxMessagesPerDay - dailyUsed),
      totalUsed,
    },
    iat: now,
    exp: leaseExp,
    licenseExpiresAt,
    serverTime: now,
  };

  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto.sign(null, Buffer.from(payloadB64, 'utf8'), privateKeyPem);
  const sigB64 = base64UrlEncode(signature);
  return `${payloadB64}.${sigB64}`;
}

function timingSafeBearerMatch(authHeader, expectedSecret) {
  if (!authHeader || !expectedSecret) return false;
  const prefix = 'Bearer ';
  if (!authHeader.startsWith(prefix)) return false;
  const provided = authHeader.slice(prefix.length).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedSecret, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const PLAN_CATALOG = {
  'starter-monthly': {
    durationDays: 30,
    defaultPriceEgp: 475,
    label: 'Starter Monthly',
    labelAr: 'الباقة الأساسية شهريًا',
    badge: '',
    tagline: 'Essential solo outreach and AI auto-reply',
  },
  'pro-monthly': {
    durationDays: 30,
    defaultPriceEgp: 950,
    label: 'Pro Monthly',
    labelAr: 'باقة برو شهريًا',
    badge: 'Most Popular',
    tagline: 'Multi-session campaigns, Group Suite & media',
  },
  'agency-monthly': {
    durationDays: 30,
    defaultPriceEgp: 2500,
    label: 'Agency Monthly',
    labelAr: 'باقة الشركات شهريًا',
    badge: 'High Volume',
    tagline: '10 WhatsApp sessions & maximum daily scale',
  },
  annual: {
    durationDays: 365,
    defaultPriceEgp: 4499,
    label: 'Annual',
    labelAr: 'الباقة السنوية',
    badge: 'Best Value',
    tagline: 'Full Pro power all year at the lowest rate',
  },
};

function getPlanPricing(plan, env = process.env) {
  const entry = PLAN_CATALOG[plan];
  if (!entry) return null;
  const envKey = `PRICE_EGP_${String(plan).toUpperCase().replace(/-/g, '_')}`;
  const rawPrice = env && env[envKey] !== undefined && String(env[envKey]).trim() !== ''
    ? Number(env[envKey])
    : entry.defaultPriceEgp;
  const priceEgp = Number.isFinite(rawPrice) ? Math.floor(rawPrice) : entry.defaultPriceEgp;
  return {
    plan,
    durationDays: entry.durationDays,
    priceEgp,
    label: entry.label,
    labelAr: entry.labelAr || '',
    badge: entry.badge || '',
    tagline: entry.tagline || '',
    entitlements: PLAN_DEFAULTS[plan] ? { ...PLAN_DEFAULTS[plan] } : null,
  };
}

function listPurchasablePlans(env = process.env) {
  return Object.keys(PLAN_CATALOG)
    .map((plan) => getPlanPricing(plan, env))
    .filter((p) => p && p.priceEgp > 0);
}

function generateOrderId() {
  return `ORD-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
}

function verifyHmacSignature(rawBody, signatureHeader, secret) {
  try {
    if (!secret || typeof secret !== 'string') return false;
    if (!signatureHeader || typeof signatureHeader !== 'string') return false;
    let sig = signatureHeader.trim();
    if (sig.toLowerCase().startsWith('sha256=')) {
      sig = sig.slice(7).trim();
    }
    sig = sig.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sig)) return false;
    const payload = Buffer.isBuffer(rawBody)
      ? rawBody
      : typeof rawBody === 'string'
        ? Buffer.from(rawBody, 'utf8')
        : null;
    if (!payload) return false;
    const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

module.exports = {
  LEASE_DURATION_MS,
  PLAN_DEFAULTS,
  PLAN_CATALOG,
  getPlanPricing,
  listPurchasablePlans,
  resolveEntitlements,
  generateLicenseKey,
  generateOrderId,
  verifyHmacSignature,
  signLease,
  timingSafeBearerMatch,
};
