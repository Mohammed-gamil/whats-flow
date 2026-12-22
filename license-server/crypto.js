const crypto = require('crypto');

const LEASE_DURATION_MS = 24 * 60 * 60 * 1000; // 24-hour signed lease

const PLAN_DEFAULTS = {
  'starter-monthly': {
    maxSessions: 1,
    maxMessagesPerDay: 150,
    allowAiAutoReply: true,
    allowGroupSuite: false,
    allowMultiSessionCampaign: false,
    allowAutoReact: false,
    allowReadReceipts: false,
    maxVariations: 2,
    maxFollowUpSteps: 1,
    allowMediaSteps: false,
  },
  'pro-monthly': {
    maxSessions: 3,
    maxMessagesPerDay: 500,
    allowAiAutoReply: true,
    allowGroupSuite: true,
    allowMultiSessionCampaign: true,
    allowAutoReact: true,
    allowReadReceipts: true,
    maxVariations: 5,
    maxFollowUpSteps: 3,
    allowMediaSteps: true,
  },
  'agency-monthly': {
    maxSessions: 10,
    maxMessagesPerDay: 2500,
    allowAiAutoReply: true,
    allowGroupSuite: true,
    allowMultiSessionCampaign: true,
    allowAutoReact: true,
    allowReadReceipts: true,
    maxVariations: 20,
    maxFollowUpSteps: 10,
    allowMediaSteps: true,
  },
  'trial-7d': {
    maxSessions: 1,
    maxMessagesPerDay: 50,
    allowAiAutoReply: true,
    allowGroupSuite: false,
    allowMultiSessionCampaign: false,
    allowAutoReact: false,
    allowReadReceipts: false,
    maxVariations: 2,
    maxFollowUpSteps: 1,
    allowMediaSteps: false,
  },
  annual: {
    maxSessions: 5,
    maxMessagesPerDay: 1500,
    allowAiAutoReply: true,
    allowGroupSuite: true,
    allowMultiSessionCampaign: true,
    allowAutoReact: true,
    allowReadReceipts: true,
    maxVariations: 15,
    maxFollowUpSteps: 8,
    allowMediaSteps: true,
  },
};

function resolveEntitlements(record) {
  const plan = record?.plan || 'pro-monthly';
  const base = PLAN_DEFAULTS[plan] || PLAN_DEFAULTS['pro-monthly'];
  const src = record?.entitlements || record || {};
  const clampInt = (val, fallback, min, max) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  };
  return {
    maxSessions: Math.max(1, Number(src.maxSessions || record?.maxSessions || base.maxSessions)),
    maxMessagesPerDay: Math.max(1, Number(src.maxMessagesPerDay || record?.maxMessagesPerDay || base.maxMessagesPerDay)),
    allowAiAutoReply: src.allowAiAutoReply !== undefined ? Boolean(src.allowAiAutoReply) : base.allowAiAutoReply,
    allowGroupSuite: src.allowGroupSuite !== undefined ? Boolean(src.allowGroupSuite) : base.allowGroupSuite,
    allowMultiSessionCampaign:
      src.allowMultiSessionCampaign !== undefined
        ? Boolean(src.allowMultiSessionCampaign)
        : base.allowMultiSessionCampaign,
    allowAutoReact: src.allowAutoReact !== undefined ? Boolean(src.allowAutoReact) : base.allowAutoReact,
    allowReadReceipts: src.allowReadReceipts !== undefined ? Boolean(src.allowReadReceipts) : base.allowReadReceipts,
    maxVariations: clampInt(src.maxVariations, base.maxVariations, 1, 50),
    maxFollowUpSteps: clampInt(src.maxFollowUpSteps, base.maxFollowUpSteps, 0, 20),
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

module.exports = {
  LEASE_DURATION_MS,
  PLAN_DEFAULTS,
  resolveEntitlements,
  generateLicenseKey,
  signLease,
  timingSafeBearerMatch,
};
