const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { LicenseStore } = require('./store');
const {
  PLAN_DEFAULTS,
  PLAN_CATALOG,
  getPlanPricing,
  listPurchasablePlans,
  resolveEntitlements,
  generateLicenseKey,
  verifyHmacSignature,
  signLease,
  timingSafeBearerMatch,
} = require('./crypto');
const {
  buildWhatsAppDeliveryUrl,
  sendLicenseEmail,
  normalizeWebhookPayload,
  validateLemonSqueezyPaidEvent,
} = require('./billing');
const { renderCheckoutPage, renderStatusPage } = require('./checkout-pages');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(__dirname, '.env'));
loadEnvFile(path.join(__dirname, '.env.keys'));

const PORT = parseInt(process.env.PORT || '4100', 10);
const ADMIN_SECRET = process.env.ADMIN_API_SECRET || '';
const ADMIN_PATH = (process.env.ADMIN_PATH || '/admin').replace(/\/+$/, '') || '/admin';
function parseTrustProxyHops(rawValue) {
  if (typeof rawValue === 'boolean') return rawValue ? 1 : 0;
  if (typeof rawValue === 'number') {
    return Number.isInteger(rawValue) && rawValue > 0 ? rawValue : 0;
  }
  const normalized = String(rawValue ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'false' || normalized === '0') return 0;
  if (normalized === 'true') return 1;
  if (/^\d+$/.test(normalized)) {
    const parsed = parseInt(normalized, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

const TRUST_PROXY_HOPS = parseTrustProxyHops(process.env.TRUST_PROXY);
const IS_VERCEL =
  String(process.env.VERCEL || '').trim().toLowerCase() === '1' ||
  String(process.env.VERCEL || '').trim().toLowerCase() === 'true';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const PRIVATE_KEY_PEM = process.env.LICENSE_PRIVATE_KEY_B64
  ? Buffer.from(process.env.LICENSE_PRIVATE_KEY_B64, 'base64').toString('utf8')
  : (process.env.LICENSE_PRIVATE_KEY || '').replace(/\\n/g, '\n');

const TRIAL_DAYS = Math.min(30, Math.max(1, parseInt(process.env.TRIAL_DAYS || '3', 10) || 3));
const INSTAPAY_HANDLE = String(process.env.INSTAPAY_HANDLE || '').trim();
const VFCASH_NUMBER = String(process.env.VFCASH_NUMBER || '').trim();
const SUPPORT_WHATSAPP = String(process.env.SUPPORT_WHATSAPP || '').trim();
const WEBHOOK_SECRET = String(process.env.WEBHOOK_SECRET || '').trim();
const RESEND_API_KEY = String(process.env.RESEND_API_KEY || '').trim();
const RESEND_FROM = String(process.env.RESEND_FROM || 'Whats-Flow <onboarding@resend.dev>').trim();
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || '').trim();

const HWID_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;
const ORDER_ID_REGEX = /^ORD-[A-F0-9]{24}$/;
const LICENSE_KEY_REGEX = /^[A-Z0-9-]{6,64}$/;
const ALLOWED_WEBHOOK_PROVIDERS = new Set(['lemonsqueezy', 'local_webhook']);

const store = new LicenseStore(process.env.LICENSE_DATA_DIR || path.join(__dirname, 'data'));

// Bounded in-memory IP rate limiter + admin brute-force lockout
const MAX_BUCKETS = 10_000;
const rateBuckets = new Map();
const adminFailBuckets = new Map();

function pruneMap(map) {
  if (map.size < MAX_BUCKETS) return;
  const now = Date.now();
  for (const [k, v] of map) {
    if (now > (v.resetAt || v.lockedUntil || 0)) map.delete(k);
  }
  if (map.size >= MAX_BUCKETS) map.clear();
}

function isRateLimited(ip, limit = 60, windowMs = 60_000) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    pruneMap(rateBuckets);
    rateBuckets.set(ip, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

function isAdminLockedOut(ip) {
  const entry = adminFailBuckets.get(ip);
  if (!entry) return false;
  if (entry.lockedUntil && Date.now() < entry.lockedUntil) return true;
  if (entry.lockedUntil && Date.now() >= entry.lockedUntil) {
    adminFailBuckets.delete(ip);
  }
  return false;
}

function recordAdminFailure(ip) {
  pruneMap(adminFailBuckets);
  const now = Date.now();
  const entry = adminFailBuckets.get(ip) || { count: 0, resetAt: now + 15 * 60_000, lockedUntil: 0 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 15 * 60_000;
  }
  entry.count += 1;
  if (entry.count >= 10) {
    entry.lockedUntil = now + 15 * 60_000;
  }
  adminFailBuckets.set(ip, entry);
}

function clearAdminFailure(ip) {
  adminFailBuckets.delete(ip);
}

function parseForwardedIps(headerValue) {
  if (!headerValue) return [];
  const raw = Array.isArray(headerValue) ? headerValue.join(',') : String(headerValue);
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function getClientIp(req) {
  const headers = req?.headers || {};

  if (IS_VERCEL) {
    const vercelHops = parseForwardedIps(headers['x-vercel-forwarded-for']);
    if (vercelHops.length > 0) {
      return vercelHops[vercelHops.length - 1];
    }
    const realIpHops = parseForwardedIps(headers['x-real-ip']);
    if (realIpHops.length > 0) {
      return realIpHops[realIpHops.length - 1];
    }
  }

  if (TRUST_PROXY_HOPS > 0 && headers['x-forwarded-for']) {
    const hops = parseForwardedIps(headers['x-forwarded-for']);
    if (hops.length > 0) {
      return hops[Math.max(0, hops.length - TRUST_PROXY_HOPS)];
    }
  }

  return String(req?.socket?.remoteAddress || 'unknown');
}

function getCorsHeaders(req) {
  const origin = req?.headers?.origin;
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
  };
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
  }
  return headers;
}

function sendJson(res, statusCode, body, req = null) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...getCorsHeaders(req),
  });
  res.end(payload);
}

function sendHtml(res, html) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
    'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(html);
}

function readRawBody(req, maxBytes = 256 * 1024) {
  if (Buffer.isBuffer(req.rawBody)) {
    return Promise.resolve(req.rawBody);
  }
  if (req.readableEnded) {
    if (Buffer.isBuffer(req.body)) return Promise.resolve(req.body);
    if (typeof req.body === 'string') return Promise.resolve(Buffer.from(req.body, 'utf8'));
    if (req.body && typeof req.body === 'object') return Promise.resolve(Buffer.from(JSON.stringify(req.body), 'utf8'));
    return Promise.resolve(Buffer.alloc(0));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const MAX_EXPIRY_DAYS = 3650;

function computeDaysRemaining(expiresAt) {
  const diff = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(diff)) return 0;
  return Math.max(0, Math.ceil(diff / 86_400_000));
}

function clampExpiresAtMs(rawMs, nowMs = Date.now()) {
  const maxMs = nowMs + MAX_EXPIRY_DAYS * 86_400_000;
  if (!Number.isFinite(rawMs)) return null;
  return Math.min(maxMs, rawMs);
}

function computeTelemetrySummary(bucket) {
  const campaignsStarted = bucket.campaignsStarted || 0;
  const stopEvents = bucket.stopEventsCount || 0;
  const aiReplies = bucket.aiRepliesSent || 0;
  const aiFrictionEvents =
    (bucket.aiNegativeSentiments || 0) +
    (bucket.aiOptOuts || 0) +
    (bucket.aiHandoverRequests || 0) +
    (bucket.aiManualTakeovers || 0);
  const groupExtractions = bucket.groupExtractionsCount || 0;

  const countriesEntries = Object.entries(bucket.countries || {}).sort((a, b) => b[1] - a[1]);
  const hourEntries = Object.entries(bucket.stopHourHistogram || {}).sort((a, b) => b[1] - a[1]);

  return {
    ...bucket,
    avgVariationsPerCampaign: campaignsStarted > 0 ? Number(((bucket.variationsSum || 0) / campaignsStarted).toFixed(2)) : 0,
    avgStopAtMessage: stopEvents > 0 ? Number(((bucket.stopAtIndexSum || 0) / stopEvents).toFixed(1)) : 0,
    peakStopHour: hourEntries[0] ? `${hourEntries[0][0]}:00` : '-',
    distinctCountriesCount: countriesEntries.filter(([iso]) => iso !== 'UNKNOWN').length,
    topCountries: countriesEntries.slice(0, 12).map(([iso, count]) => ({ iso, count })),
    aiFrictionEvents,
    aiFrictionRatePct: aiReplies > 0 ? Number(((aiFrictionEvents / aiReplies) * 100).toFixed(1)) : 0,
    avgMembersPerExtraction: groupExtractions > 0 ? Number(((bucket.groupMembersExtractedTotal || 0) / groupExtractions).toFixed(1)) : 0,
  };
}

const CSV_FORMULA_PREFIX_RE = /^[\s\u0000-\u001F]*[=+\-@\t\r]/;
function csvCell(val) {
  const raw = String(val == null ? '' : val);
  const s = CSV_FORMULA_PREFIX_RE.test(raw) ? "'" + raw : raw;
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Whats-Flow (Quart) — License Control Plane</title>
  <style>
    :root {
      --bg: #f7f6f2;
      --rail: #efece6;
      --panel: #ffffff;
      --panel-2: #f2f0ea;
      --border: #e5e3dc;
      --border-strong: #d4d1c7;
      --text: #141413;
      --muted: #66645e;
      --cta-bg: #141413;
      --cta-ink: #ffffff;
      --accent: #1d63ff;
      --ok-bg: #e7ffdb;
      --ok-ink: #143322;
      --ok-bd: #b7e4b0;
      --warn-bg: #fffbeb;
      --warn-ink: #92400e;
      --warn-bd: #fcd34d;
      --bad-bg: #fef2f2;
      --bad-ink: #991b1b;
      --bad-bd: #fca5a5;
      --shadow: 0 1px 2px rgba(20,20,19,0.04), 0 4px 16px rgba(20,20,19,0.03);
    }
    html[data-theme="dark"] {
      --bg: #171717;
      --rail: #1c1c1a;
      --panel: #1f1f1f;
      --panel-2: #282825;
      --border: #2e2e2a;
      --border-strong: #3c3c37;
      --text: #f3f2ee;
      --muted: #a19f98;
      --cta-bg: #f3f2ee;
      --cta-ink: #141413;
      --accent: #4c82ff;
      --ok-bg: #133629;
      --ok-ink: #7ce8a6;
      --ok-bd: #1f5b44;
      --warn-bg: #36280f;
      --warn-ink: #fde68a;
      --warn-bd: #78551a;
      --bad-bg: #3b1212;
      --bad-ink: #fca5a5;
      --bad-bd: #7f1d1d;
      --shadow: 0 2px 12px rgba(0,0,0,0.28);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      padding: 20px;
      font-feature-settings: "cv02","cv03","cv04","cv11";
    }
    .container { max-width: 1360px; margin: 0 auto; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
    .num { font-variant-numeric: tabular-nums; }
    .header {
      display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 14px;
      background: var(--panel); border: 1px solid var(--border); border-radius: 18px; padding: 14px 20px;
      margin-bottom: 16px; box-shadow: var(--shadow);
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .quart-mark {
      width: 38px; height: 38px; border-radius: 11px; background: var(--cta-bg);
      display: grid; grid-template-columns: repeat(3, 6px); gap: 3px; place-content: center; flex-shrink: 0;
    }
    .quart-mark span { width: 6px; height: 6px; border-radius: 1.5px; background: var(--cta-ink); opacity: 0.9; }
    .quart-mark span.px-blue { background: #1d63ff; opacity: 1; }
    .quart-mark span.px-off { opacity: 0.22; }
    .eyebrow {
      display: inline-block; font-size: 10px; font-family: ui-monospace, SFMono-Regular, monospace;
      letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted);
      border: 1px solid var(--border-strong); border-radius: 999px; padding: 2px 8px; background: var(--panel-2);
    }
    h1 { margin: 2px 0 0; font-size: 18px; font-weight: 600; letter-spacing: -0.02em; }
    h2 { margin: 0 0 12px 0; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
    .sub { color: var(--muted); font-size: 12px; }
    .toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .tabs {
      display: inline-flex; gap: 4px; background: var(--rail); border: 1px solid var(--border);
      padding: 4px; border-radius: 999px; margin-bottom: 16px; flex-wrap: wrap;
    }
    .tab-btn {
      background: transparent; color: var(--muted); border: 0;
      padding: 7px 15px; border-radius: 999px; font-size: 12px; font-weight: 600; cursor: pointer;
      transition: all 160ms ease;
    }
    .tab-btn:hover { color: var(--text); }
    .tab-btn.active { background: var(--cta-bg); color: var(--cta-ink); }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .stat {
      background: var(--panel); border: 1px solid var(--border); border-radius: 16px; padding: 14px 16px;
      box-shadow: var(--shadow);
    }
    .stat .v { font-size: 24px; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
    .stat .k { font-size: 11px; color: var(--muted); margin-top: 2px; }
    .grid { display: grid; grid-template-columns: 350px 1fr; gap: 16px; align-items: start; }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    @media (max-width: 1020px) { .grid, .grid-2 { grid-template-columns: 1fr; } }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 16px; padding: 18px;
      box-shadow: var(--shadow);
    }
    label { display: block; font-size: 11px; font-weight: 500; color: var(--muted); margin: 10px 0 4px; }
    input, select, textarea {
      width: 100%; background: var(--panel-2); color: var(--text); border: 1px solid var(--border-strong);
      border-radius: 10px; padding: 8px 10px; font-size: 12.5px; outline: none; font-family: inherit;
      transition: border-color 140ms ease;
    }
    input:focus, select:focus, textarea:focus { border-color: var(--accent); background: var(--panel); }
    .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .mode-switch {
      display: grid; grid-template-columns: 1fr 1fr; gap: 4px; background: var(--panel-2);
      border: 1px solid var(--border); padding: 3px; border-radius: 10px; margin-bottom: 10px;
    }
    .mode-switch button {
      background: transparent; color: var(--muted); border: 0; border-radius: 7px; padding: 6px;
      font-size: 11.5px; font-weight: 600; cursor: pointer;
    }
    .mode-switch button.active { background: var(--panel); color: var(--text); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
    button {
      border: 0; border-radius: 999px; padding: 7px 12px; font-size: 12px; font-weight: 600;
      cursor: pointer; font-family: inherit; transition: transform 100ms ease, opacity 140ms ease;
    }
    button:active { transform: scale(0.97); }
    button:disabled { opacity: 0.55; cursor: default; }
    .btn-primary { background: var(--cta-bg); color: var(--cta-ink); width: 100%; margin-top: 14px; padding: 10px; }
    .btn-ghost { background: var(--panel-2); color: var(--text); border: 1px solid var(--border-strong); }
    .btn-ghost:hover { border-color: var(--text); }
    .btn-sm { padding: 4px 9px; font-size: 11px; border-radius: 999px; white-space: nowrap; }
    .btn-ok { background: var(--ok-bg); color: var(--ok-ink); border: 1px solid var(--ok-bd); }
    .btn-warn { background: var(--warn-bg); color: var(--warn-ink); border: 1px solid var(--warn-bd); }
    .btn-bad { background: var(--bad-bg); color: var(--bad-ink); border: 1px solid var(--bad-bd); }
    .filter-bar { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
    .filter-pills { display: flex; gap: 5px; flex-wrap: wrap; }
    .fpill {
      background: var(--panel-2); color: var(--muted); border: 1px solid var(--border);
      padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 600; cursor: pointer;
    }
    .fpill.active { background: var(--cta-bg); color: var(--cta-ink); border-color: var(--cta-bg); }
    .export-bar { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 14px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 11px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-weight: 600; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.05em; }
    tr:last-child td { border-bottom: 0; }
    tbody tr:hover { background: var(--panel-2); }
    .badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid transparent; white-space: nowrap; }
    .b-active { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
    .b-expiring { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
    .b-expired { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
    .b-revoked { background: var(--bad-bg); color: var(--bad-ink); border-color: var(--bad-bd); }
    .actions { display: flex; gap: 4px; flex-wrap: wrap; }
    .pill { display: inline-block; padding: 3px 8px; border-radius: 8px; background: var(--panel-2); border: 1px solid var(--border); font-size: 11px; margin: 2px; }
    .bar-row { display: grid; grid-template-columns: 76px 1fr 48px; gap: 8px; align-items: center; margin: 6px 0; font-size: 11.5px; }
    .bar-track { height: 7px; border-radius: 999px; background: var(--panel-2); overflow: hidden; }
    .bar-fill { height: 100%; background: var(--accent); border-radius: 999px; }
    .usage-mini { height: 4px; width: 92px; border-radius: 999px; background: var(--panel-2); overflow: hidden; margin-top: 4px; }
    .usage-mini > div { height: 100%; background: var(--accent); }
    .toast {
      position: fixed; bottom: 20px; right: 20px; background: var(--cta-bg); color: var(--cta-ink);
      padding: 10px 16px; border-radius: 999px; font-size: 12px; font-weight: 600; display: none; z-index: 99;
      box-shadow: 0 8px 24px rgba(0,0,0,0.2);
    }
    .overlay {
      position: fixed; inset: 0; background: rgba(20,20,19,0.52); backdrop-filter: blur(4px);
      display: grid; place-items: center; z-index: 50; padding: 16px;
    }
    .modal-box { width: 460px; max-width: 100%; max-height: 92vh; overflow-y: auto; }
    .hidden { display: none !important; }
    .bulk-out {
      background: var(--panel-2); border: 1px solid var(--border-strong); border-radius: 10px;
      padding: 10px; font-size: 11.5px; margin-top: 10px; white-space: pre-wrap; max-height: 150px; overflow-y: auto;
    }
  </style>
</head>
<body>
  <!-- Auth Modal -->
  <div id="authModal" class="overlay">
    <form id="authForm" class="card modal-box" style="width:400px;">
      <div class="brand" style="margin-bottom:14px;">
        <div class="quart-mark">
          <span></span><span></span><span class="px-blue"></span>
          <span></span><span class="px-off"></span><span></span>
          <span></span><span></span><span class="px-blue"></span>
        </div>
        <div>
          <span class="eyebrow">QUART CONTROL PLANE</span>
          <h2 style="margin:3px 0 0;">Admin Sign In</h2>
        </div>
      </div>
      <p class="sub" style="margin:0 0 12px;">Enter your <span class="mono">ADMIN_API_SECRET</span> to manage licenses, exports, telemetry, and updates.</p>
      <label>Admin Secret</label>
      <input id="secretInput" type="password" placeholder="Paste ADMIN_API_SECRET..." autocomplete="current-password" />
      <button id="unlockBtn" type="submit" class="btn-primary">Unlock Control Plane</button>
      <p id="authErr" style="color:var(--bad-ink);font-size:12px;margin:8px 0 0;"></p>
    </form>
  </div>

  <!-- Full Edit License Modal -->
  <div id="editModal" class="overlay hidden">
    <form id="editForm" class="card modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <h2>Edit License</h2>
        <button type="button" id="closeEditBtn" class="btn-sm btn-ghost">✕</button>
      </div>
      <p class="sub mono" id="editKeyLabel" style="margin:0 0 8px;"></p>
      <div class="row2">
        <div>
          <label>Customer Name</label>
          <input id="eName" />
        </div>
        <div>
          <label>Customer Email / Phone</label>
          <input id="eEmail" />
        </div>
      </div>
      <div class="row2">
        <div>
          <label>Plan Tier</label>
          <select id="ePlan">
            <option value="pro-monthly">pro-monthly</option>
            <option value="starter-monthly">starter-monthly</option>
            <option value="agency-monthly">agency-monthly</option>
            <option value="trial-3d">trial-3d</option>
            <option value="trial-7d">trial-7d</option>
            <option value="annual">annual</option>
          </select>
        </div>
        <div>
          <label>Status</label>
          <select id="eStatus">
            <option value="active">Active</option>
            <option value="revoked">Revoked</option>
          </select>
        </div>
      </div>
      <div class="row2">
        <div>
          <label>Expiry Date</label>
          <input id="eExpires" type="date" />
        </div>
        <div>
          <label>Max PCs (HWID Seats)</label>
          <input id="eSeats" type="number" min="1" max="100" />
        </div>
      </div>
      <div class="row2">
        <div>
          <label>Max WA Sessions</label>
          <input id="eSessions" type="number" min="1" max="100" />
        </div>
        <div>
          <label>Max Messages / Day</label>
          <input id="eMsgsDay" type="number" min="1" max="100000" />
        </div>
      </div>
      <div class="row2">
        <div>
          <label>AI Auto-Reply</label>
          <select id="eAi">
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </div>
        <div>
          <label>Group Suite</label>
          <select id="eGroups">
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </div>
      </div>
      <div class="row2">
        <div>
          <label>Multi-Session Round-Robin</label>
          <select id="eMultiSess">
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </div>
        <div>
          <label>Auto-React Emoji Rules</label>
          <select id="eAutoReact">
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </div>
      </div>
      <div class="row2">
        <div>
          <label>Read Receipts (My Leads)</label>
          <select id="eReadReceipts">
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </div>
        <div>
          <label>Media Steps (Voice/PDF/Img)</label>
          <select id="eMediaSteps">
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </div>
      </div>
      <div class="row2">
        <div>
          <label>Max Variations / Campaign</label>
          <input id="eMaxVars" type="number" min="1" max="50" />
        </div>
        <div>
          <label>Max Follow-ups / Variation</label>
          <input id="eMaxFollowUps" type="number" min="0" max="20" />
        </div>
      </div>
      <label>Notes</label>
      <textarea id="eNotes" rows="2" placeholder="Invoice #, WhatsApp contact, renewal note..."></textarea>
      <div style="display:flex;gap:8px;margin-top:14px;">
        <button type="button" id="cancelEditBtn" class="btn-ghost" style="flex:1;">Cancel</button>
        <button type="submit" class="btn-primary" style="flex:1;margin-top:0;">Save Changes</button>
      </div>
    </form>
  </div>

  <div class="container">
    <div class="header">
      <div class="brand">
        <div class="quart-mark">
          <span></span><span></span><span class="px-blue"></span>
          <span></span><span class="px-off"></span><span></span>
          <span></span><span></span><span class="px-blue"></span>
        </div>
        <div>
          <span class="eyebrow">WHATS-FLOW // LICENSE CONTROL PLANE</span>
          <h1>Quart License &amp; Telemetry Hub</h1>
        </div>
      </div>
      <div class="toolbar">
        <input id="searchBox" placeholder="Search key, customer, email, notes..." style="width:240px;" />
        <button id="themeBtn" class="btn-ghost" title="Toggle theme">Theme</button>
        <button id="refreshAllBtn" class="btn-ghost">Refresh</button>
        <button id="logoutBtn" class="btn-bad">Lock</button>
      </div>
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
      <div class="tabs">
        <button class="tab-btn active" data-tab="licenses">Licenses &amp; Quotas</button>
        <button class="tab-btn" data-tab="orders">Orders</button>
        <button class="tab-btn" data-tab="telemetry">Behavioral Telemetry</button>
        <button class="tab-btn" data-tab="releases">App Updates</button>
      </div>
      <div class="export-bar">
        <button id="expLicCsvBtn" class="btn-sm btn-ghost">⬇ Licenses CSV</button>
        <button id="expLicJsonBtn" class="btn-sm btn-ghost">⬇ Licenses JSON</button>
        <button id="expTmCsvBtn" class="btn-sm btn-ghost">⬇ Telemetry CSV</button>
        <button id="expTmJsonBtn" class="btn-sm btn-ghost">⬇ Telemetry JSON</button>
      </div>
    </div>

    <!-- TAB 1: LICENSES -->
    <div id="tab-licenses">
      <div class="stats">
        <div class="stat"><div class="v" id="stTotal">0</div><div class="k">Total Keys</div></div>
        <div class="stat"><div class="v" id="stActive" style="color:var(--ok-ink);">0</div><div class="k">Active</div></div>
        <div class="stat"><div class="v" id="stExpiring" style="color:var(--warn-ink);">0</div><div class="k">Expiring (≤7d)</div></div>
        <div class="stat"><div class="v" id="stInactive" style="color:var(--bad-ink);">0</div><div class="k">Expired / Revoked</div></div>
        <div class="stat"><div class="v" id="stBound">0</div><div class="k">Bound PCs</div></div>
        <div class="stat"><div class="v" id="stUsage" style="color:var(--accent);">0</div><div class="k">Total Msgs Used</div></div>
      </div>

      <div class="grid">
        <div class="card">
          <div class="mode-switch">
            <button type="button" id="modeSingleBtn" class="active">Single Key</button>
            <button type="button" id="modeBulkBtn">Bulk Generate</button>
          </div>
          <form id="createForm">
            <h2 id="createTitle">Issue New License</h2>
            <div id="bulkCountWrap" class="hidden">
              <label>Quantity (1–50 keys)</label>
              <input id="cCount" type="number" value="5" min="1" max="50" />
            </div>
            <label id="cNameLabel">Customer Name</label>
            <input id="cName" placeholder="e.g. Horizon Trading LLC" />
            <label>Customer Email / WhatsApp</label>
            <input id="cEmail" placeholder="client@company.com / +2010..." />
            <label>Plan Tier Preset</label>
            <select id="cPlan">
              <option value="pro-monthly">Pro Monthly (3 Sessions, 500/day)</option>
              <option value="starter-monthly">Starter Monthly (1 Session, 150/day)</option>
              <option value="agency-monthly">Agency Monthly (10 Sessions, 2500/day)</option>
              <option value="trial-3d">3-Day Trial (1 Session, 30/day)</option>
              <option value="trial-7d">7-Day Trial (1 Session, 50/day)</option>
              <option value="annual">Annual VIP (5 Sessions, 1500/day)</option>
            </select>
            <div class="row2">
              <div>
                <label>Duration (Days)</label>
                <input id="cDays" type="number" value="30" min="1" max="3650" />
              </div>
              <div>
                <label>Max PCs (Seats)</label>
                <input id="cSeats" type="number" value="1" min="1" max="50" />
              </div>
            </div>
            <div class="row2">
              <div>
                <label>Max WA Sessions</label>
                <input id="cMaxSessions" type="number" value="3" min="1" max="100" />
              </div>
              <div>
                <label>Max Messages / Day</label>
                <input id="cMaxMsgs" type="number" value="500" min="1" max="100000" />
              </div>
            </div>
            <label>Notes (Optional)</label>
            <input id="cNotes" placeholder="Payment ref / invoice #" />
            <button type="submit" id="createSubmitBtn" class="btn-primary">+ Generate License Key</button>
          </form>
          <div id="bulkOutput" class="hidden">
            <div class="bulk-out mono" id="bulkKeysText"></div>
            <button type="button" id="copyBulkBtn" class="btn-sm btn-ghost" style="margin-top:8px;width:100%;">Copy All Generated Keys</button>
          </div>
        </div>

        <div class="card" style="overflow-x:auto;">
          <div class="filter-bar">
            <div class="filter-pills">
              <button type="button" class="fpill active" data-filter="all">All</button>
              <button type="button" class="fpill" data-filter="active">Active</button>
              <button type="button" class="fpill" data-filter="expiring">Expiring ≤7d</button>
              <button type="button" class="fpill" data-filter="expired">Expired</button>
              <button type="button" class="fpill" data-filter="revoked">Revoked</button>
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
              <select id="planFilter" style="width:auto;padding:5px 8px;font-size:11.5px;">
                <option value="all">All Plans</option>
                <option value="pro-monthly">pro-monthly</option>
                <option value="starter-monthly">starter-monthly</option>
                <option value="agency-monthly">agency-monthly</option>
                <option value="trial-3d">trial-3d</option>
                <option value="trial-7d">trial-7d</option>
                <option value="annual">annual</option>
              </select>
              <button type="button" id="copyVisibleBtn" class="btn-sm btn-ghost">Copy Keys</button>
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>License Key</th>
                <th>Customer</th>
                <th>Limits &amp; Usage</th>
                <th>Status / Expiry</th>
                <th>Seats</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="licBody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- TAB 2: ORDERS -->
    <div id="tab-orders" class="hidden">
      <div class="stats">
        <div class="stat"><div class="v" id="ordPending" style="color:var(--warn-ink);">0</div><div class="k">Pending Orders</div></div>
        <div class="stat"><div class="v" id="ordPaidToday" style="color:var(--ok-ink);">0</div><div class="k">Paid Today</div></div>
        <div class="stat"><div class="v" id="ordRevenue" style="color:var(--accent);">0 EGP</div><div class="k">Revenue (Paid)</div></div>
      </div>

      <div class="card" style="overflow-x:auto;">
        <div class="filter-bar">
          <div class="filter-pills">
            <button type="button" class="fpill opill active" data-ofilter="all">All</button>
            <button type="button" class="fpill opill" data-ofilter="pending">Pending</button>
            <button type="button" class="fpill opill" data-ofilter="paid">Paid</button>
            <button type="button" class="fpill opill" data-ofilter="rejected">Rejected</button>
            <button type="button" class="fpill opill" data-ofilter="refunded">Refunded</button>
          </div>
          <button type="button" id="refreshOrdersBtn" class="btn-sm btn-ghost">Refresh Orders</button>
        </div>
        <table>
          <thead>
            <tr>
              <th>Created</th>
              <th>Customer</th>
              <th>Plan / Amount</th>
              <th>Method / Ref</th>
              <th>Renewal Key</th>
              <th>Status</th>
              <th>Issued Key</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="ordBody"></tbody>
        </table>
      </div>
    </div>

    <!-- TAB 3: BEHAVIORAL TELEMETRY -->
    <div id="tab-telemetry" class="hidden">
      <div class="stats">
        <div class="stat"><div class="v" id="tmMsgsSent">0</div><div class="k">Messages Sent</div></div>
        <div class="stat"><div class="v" id="tmContacts">0</div><div class="k">Unique Contacts</div></div>
        <div class="stat"><div class="v" id="tmCountries">0</div><div class="k">Countries Reached</div></div>
        <div class="stat"><div class="v" id="tmAvgVars">0</div><div class="k">Avg Vars / Campaign</div></div>
        <div class="stat"><div class="v" id="tmAvgStop">0</div><div class="k">Avg Stop Msg #</div></div>
        <div class="stat"><div class="v" id="tmAiHate" style="color:var(--warn-ink);">0%</div><div class="k">AI Friction Rate</div></div>
        <div class="stat"><div class="v" id="tmGroupEx">0</div><div class="k">Group Extractions</div></div>
        <div class="stat"><div class="v" id="tmLimitHits" style="color:var(--accent);">0</div><div class="k">Quota Limit Hits</div></div>
      </div>

      <div class="grid-2" style="margin-bottom:16px;">
        <div class="card">
          <h2>Campaign Stop Behavior &amp; Variations</h2>
          <div id="tmStopDetail" class="sub">No campaign stop telemetry yet.</div>
        </div>
        <div class="card">
          <h2>AI Signals &amp; Group Usage</h2>
          <div id="tmAiDetail" class="sub">No AI/Group telemetry yet.</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px;">
        <h2>Top Countries Contacted (ISO-2 Prefix Only — Zero Numbers Stored)</h2>
        <div id="tmCountryList" class="sub">No country data yet.</div>
      </div>

      <div class="card" style="overflow-x:auto;">
        <h2>Per-Customer Breakdown</h2>
        <table>
          <thead>
            <tr>
              <th>Customer / Key</th>
              <th>Msgs / Contacts</th>
              <th>Countries</th>
              <th>Avg Vars</th>
              <th>Stop Point</th>
              <th>AI Friction</th>
              <th>Groups</th>
              <th>Limit Hits</th>
            </tr>
          </thead>
          <tbody id="tmBody"></tbody>
        </table>
      </div>
    </div>

    <!-- TAB 3: APP RELEASES -->
    <div id="tab-releases" class="hidden">
      <form id="releaseForm" class="card" style="max-width:640px;">
        <h2>Publish Desktop Update Manifest</h2>
        <p class="sub" style="margin:0 0 12px;">Desktop apps check this manifest on startup and every 6 hours, with automatic fallback to GitHub Releases.</p>
        <div class="row2">
          <div>
            <label>Latest Version (Semver)</label>
            <input id="rLatest" placeholder="1.1.3" />
          </div>
          <div>
            <label>Min Required Version (Force Update Below)</label>
            <input id="rMin" placeholder="1.0.0" />
          </div>
        </div>
        <label>Installer Download URL (GitHub Release / Setup.exe)</label>
        <input id="rUrl" type="url" placeholder="https://github.com/Mohammed-gamil/whats-flow/releases/download/v1.1.3/Whats-Flow-1.1.0-Setup.exe" />
        <label>SHA-256 Checksum (64-char hex, recommended)</label>
        <input id="rSha" class="mono" placeholder="64-char hex sha256..." />
        <label>Release Notes</label>
        <textarea id="rNotes" rows="4" placeholder="What changed in this release..."></textarea>
        <button type="submit" class="btn-primary">Save Release Manifest</button>
      </form>
    </div>
  </div>

  <div id="toast" class="toast"></div>

  <script>
    let licenses = [];
    let orders = [];
    let lastFiltered = [];
    let telemetryData = null;
    let editingKey = '';
    let statusFilter = 'all';
    let orderFilter = 'all';
    let createMode = 'single';

    const PLAN_PRESETS = {
      'starter-monthly': { maxSessions: 1, maxMessagesPerDay: 150, days: 30 },
      'pro-monthly': { maxSessions: 3, maxMessagesPerDay: 500, days: 30 },
      'agency-monthly': { maxSessions: 10, maxMessagesPerDay: 2500, days: 30 },
      'trial-3d': { maxSessions: 1, maxMessagesPerDay: 30, days: 3 },
      'trial-7d': { maxSessions: 1, maxMessagesPerDay: 30, days: 3 },
      annual: { maxSessions: 5, maxMessagesPerDay: 1500, days: 365 },
    };

    const savedTheme = localStorage.getItem('wf_admin_theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);

    const getSecret = () => sessionStorage.getItem('wa_admin_secret') || '';

    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      clearTimeout(window.__toastTimer);
      window.__toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3000);
    }

    function escHtml(val) {
      return String(val == null ? '' : val)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    async function api(url, method = 'GET', body) {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getSecret() },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Request failed');
      return data;
    }

    async function downloadExport(url, fallbackName) {
      try {
        const res = await fetch(url, { headers: { 'Authorization': 'Bearer ' + getSecret() } });
        if (!res.ok) throw new Error('Export failed (HTTP ' + res.status + ')');
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fallbackName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        showToast('Downloaded ' + fallbackName);
      } catch (err) {
        alert(err.message || 'Export failed');
      }
    }

    async function refreshAll() {
      await Promise.all([loadLicenses(), loadOrders(), loadTelemetry(), loadReleases()]);
    }

    async function unlockAdmin() {
      const val = document.getElementById('secretInput').value.trim();
      if (!val) { document.getElementById('authErr').textContent = 'Please enter your Admin Secret.'; return; }
      const btn = document.getElementById('unlockBtn');
      btn.disabled = true; btn.textContent = 'Unlocking...';
      document.getElementById('authErr').textContent = '';
      sessionStorage.setItem('wa_admin_secret', val);
      try {
        await refreshAll();
        document.getElementById('authModal').classList.add('hidden');
      } catch (e) {
        sessionStorage.removeItem('wa_admin_secret');
        document.getElementById('authErr').textContent = e.message || 'Sign in failed';
      } finally {
        btn.disabled = false; btn.textContent = 'Unlock Control Plane';
      }
    }

    async function loadLicenses() {
      const data = await api('/api/admin/licenses');
      licenses = data.licenses || [];
      renderTable();
    }

    async function loadOrders() {
      const data = await api('/api/admin/orders');
      orders = data.orders || [];
      renderOrders();
    }

    function renderOrders() {
      const today = new Date().toISOString().slice(0, 10);
      let pendingCount = 0;
      let paidTodayCount = 0;
      let revenue = 0;
      for (const o of orders) {
        if (o.status === 'pending') pendingCount++;
        if (o.status === 'paid') {
          revenue += Number(o.amountEgp || 0);
          if (String(o.paidAt || '').slice(0, 10) === today) paidTodayCount++;
        }
      }
      document.getElementById('ordPending').textContent = pendingCount;
      document.getElementById('ordPaidToday').textContent = paidTodayCount;
      document.getElementById('ordRevenue').textContent = revenue.toLocaleString() + ' EGP';

      const filtered = orders.filter((o) => orderFilter === 'all' || o.status === orderFilter);
      document.getElementById('ordBody').innerHTML = filtered.map((o) => {
        const badgeCls = o.status === 'paid' ? 'b-active' : (o.status === 'pending' ? 'b-expiring' : 'b-revoked');
        const createdShort = escHtml(String(o.createdAt || '').slice(0, 16).replace('T', ' '));
        const oid = escHtml(o.orderId || '');
        const issued = escHtml(o.issuedLicenseKey || '');
        const waUrl = o.whatsappUrl ? escHtml(o.whatsappUrl) : '';
        let actionHtml = '';
        if (o.status === 'pending') {
          actionHtml =
            '<button class="btn-sm btn-ok" data-order-action="approve" data-order-id="' + oid + '">Approve</button>' +
            '<button class="btn-sm btn-bad" data-order-action="reject" data-order-id="' + oid + '">Reject</button>';
        } else if (o.status === 'paid') {
          actionHtml =
            (issued ? '<button class="btn-sm btn-ghost" data-order-action="copy-key" data-key="' + issued + '">Copy Key</button>' : '') +
            (waUrl ? '<a class="btn-sm btn-ok" style="text-decoration:none;display:inline-block;" target="_blank" rel="noopener noreferrer" href="' + waUrl + '">Send on WhatsApp</a>' : '') +
            '<button class="btn-sm btn-bad" data-order-action="refund" data-order-id="' + oid + '">Refund / Revoke</button>';
        } else {
          actionHtml = o.rejectReason ? '<span class="sub">' + escHtml(o.rejectReason) + '</span>' : '<span class="sub">-</span>';
        }
        return '<tr>' +
          '<td><div class="mono num" style="font-size:11px;">' + createdShort + '</div><div class="sub mono" style="font-size:10px;">' + oid + '</div></td>' +
          '<td><div style="font-weight:600;">' + escHtml(o.customerName || '-') + '</div><div class="sub mono">' + escHtml(o.customerPhone || '-') + '</div>' + (o.customerEmail ? '<div class="sub">' + escHtml(o.customerEmail) + '</div>' : '') + '</td>' +
          '<td><div style="font-weight:600;">' + escHtml(o.plan || '-') + '</div><div class="sub mono num">' + Number(o.amountEgp || 0).toLocaleString() + ' EGP</div></td>' +
          '<td><div>' + escHtml(o.provider || '-') + '</div><div class="sub mono">' + escHtml(o.transferRef || o.providerOrderRef || '-') + '</div></td>' +
          '<td class="mono" style="font-size:11px;">' + escHtml(o.existingLicenseKey || '-') + '</td>' +
          '<td><span class="badge ' + badgeCls + '">' + escHtml(o.status || '-') + '</span>' + (o.isRenewal ? '<div class="sub">renewal</div>' : '') + '</td>' +
          '<td class="mono" style="font-size:11px;font-weight:700;">' + (issued || '-') + '</td>' +
          '<td><div class="actions">' + actionHtml + '</div></td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="8" class="sub" style="text-align:center;padding:24px;">No orders match your filter.</td></tr>';
    }

    async function loadTelemetry() {
      telemetryData = await api('/api/admin/telemetry');
      renderTelemetry();
    }

    async function loadReleases() {
      const data = await api('/api/admin/releases');
      const r = data.release || {};
      document.getElementById('rLatest').value = r.latestVersion || '1.1.0';
      document.getElementById('rMin').value = r.minRequiredVersion || '1.0.0';
      document.getElementById('rUrl').value = r.downloadUrl || '';
      document.getElementById('rSha').value = r.sha256 || '';
      document.getElementById('rNotes').value = r.releaseNotes || '';
    }

    function openEditModal(key) {
      const lic = licenses.find((l) => l.key === key);
      if (!lic) return;
      editingKey = key;
      const ent = lic.entitlements || {};
      document.getElementById('editKeyLabel').textContent = key;
      document.getElementById('eName').value = lic.customerName || '';
      document.getElementById('eEmail').value = lic.customerEmail || '';
      document.getElementById('ePlan').value = lic.plan || 'pro-monthly';
      document.getElementById('eStatus').value = lic.status === 'active' ? 'active' : 'revoked';
      document.getElementById('eExpires').value = String(lic.expiresAt || '').slice(0, 10);
      document.getElementById('eSeats').value = lic.maxSeats || 1;
      document.getElementById('eSessions').value = ent.maxSessions || 3;
      document.getElementById('eMsgsDay').value = ent.maxMessagesPerDay || 500;
      document.getElementById('eAi').value = String(ent.allowAiAutoReply !== false);
      document.getElementById('eGroups').value = String(ent.allowGroupSuite !== false);
      document.getElementById('eMultiSess').value = String(ent.allowMultiSessionCampaign !== false);
      document.getElementById('eAutoReact').value = String(ent.allowAutoReact !== false);
      document.getElementById('eReadReceipts').value = String(ent.allowReadReceipts !== false);
      document.getElementById('eMediaSteps').value = String(ent.allowMediaSteps !== false);
      document.getElementById('eMaxVars').value = ent.maxVariations || 5;
      document.getElementById('eMaxFollowUps').value = ent.maxFollowUpSteps !== undefined ? ent.maxFollowUpSteps : 3;
      document.getElementById('eNotes').value = lic.notes || '';
      document.getElementById('editModal').classList.remove('hidden');
    }

    function renderTable() {
      const q = (document.getElementById('searchBox').value || '').toLowerCase();
      const planVal = document.getElementById('planFilter').value;
      const now = Date.now();
      let activeCount = 0, expiringCount = 0, inactiveCount = 0, boundCount = 0, totalMsgsUsed = 0;

      for (const l of licenses) {
        const expMs = new Date(l.expiresAt).getTime();
        const daysLeft = Math.max(0, Math.ceil((expMs - now) / 86400000));
        const isRevoked = l.status !== 'active';
        const isExpired = expMs <= now;
        if (isRevoked || isExpired) inactiveCount++;
        else {
          activeCount++;
          if (daysLeft <= 7) expiringCount++;
        }
        boundCount += (l.hwids || []).length;
        totalMsgsUsed += Number(l.usage?.totalUsed || 0);
      }

      document.getElementById('stTotal').textContent = licenses.length;
      document.getElementById('stActive').textContent = activeCount;
      document.getElementById('stExpiring').textContent = expiringCount;
      document.getElementById('stInactive').textContent = inactiveCount;
      document.getElementById('stBound').textContent = boundCount;
      document.getElementById('stUsage').textContent = totalMsgsUsed.toLocaleString();

      const filtered = licenses.filter((l) => {
        const expMs = new Date(l.expiresAt).getTime();
        const daysLeft = Math.max(0, Math.ceil((expMs - now) / 86400000));
        const isRevoked = l.status !== 'active';
        const isExpired = expMs <= now;
        if (statusFilter === 'active' && (isRevoked || isExpired)) return false;
        if (statusFilter === 'expiring' && (isRevoked || isExpired || daysLeft > 7)) return false;
        if (statusFilter === 'expired' && !isExpired) return false;
        if (statusFilter === 'revoked' && !isRevoked) return false;
        if (planVal !== 'all' && (l.plan || 'pro-monthly') !== planVal) return false;
        if (!q) return true;
        return [l.key, l.customerName, l.customerEmail, l.billingPhone, l.notes, l.plan, l.provider].some((f) => (f || '').toLowerCase().includes(q));
      });
      lastFiltered = filtered;

      document.getElementById('licBody').innerHTML = filtered.map((l) => {
        const expMs = new Date(l.expiresAt).getTime();
        const isExpired = expMs <= now;
        const isRevoked = l.status !== 'active';
        const daysLeft = Math.max(0, Math.ceil((expMs - now) / 86400000));
        const badgeClass = isRevoked ? 'b-revoked' : (isExpired ? 'b-expired' : (daysLeft <= 7 ? 'b-expiring' : 'b-active'));
        const badgeText = isRevoked ? 'REVOKED' : (isExpired ? 'EXPIRED' : daysLeft + 'd left');
        const seats = (l.hwids || []).length + ' / ' + (l.maxSeats || 1);
        const ent = l.entitlements || {};
        const dailyUsed = Number(l.usage?.dailyUsed || 0);
        const totalUsed = Number(l.usage?.totalUsed || 0);
        const rawDailyUsed = Number(l.rawUsage?.dailyUsed || 0);
        const rawQuotaDate = l.rawUsage?.quotaDate || '';
        const lastSeenRaw = l.lastVerifiedAt || (Array.isArray(l.hwids) && l.hwids.length ? l.hwids.map((h) => h.lastSeenAt || '').sort().pop() : '');
        const lastSeenShort = lastSeenRaw ? String(lastSeenRaw).slice(0, 16).replace('T', ' ') : 'never';
        const staleTodayNote = (rawDailyUsed > 0 && rawQuotaDate && rawQuotaDate !== (l.usage?.quotaDate || ''))
          ? ' · prev ' + escHtml(rawQuotaDate) + ': ' + rawDailyUsed
          : '';
        const maxDay = Number(ent.maxMessagesPerDay || 500);
        const pct = Math.min(100, Math.round((dailyUsed / Math.max(1, maxDay)) * 100));
        const safeKey = escHtml(l.key);
        const isActive = l.status === 'active';
        return '<tr>' +
          '<td><div class="mono" style="font-weight:700;">' + safeKey + '</div><div class="sub">' + escHtml(l.plan || 'pro-monthly') + '</div></td>' +
          '<td><div style="font-weight:600;">' + escHtml(l.customerName || '-') + '</div><div class="sub">' + escHtml(l.customerEmail || '—') + '</div>' + (l.billingPhone ? '<div class="sub mono">' + escHtml(l.billingPhone) + '</div>' : '') + (l.notes ? '<div class="sub" style="margin-top:2px;font-style:italic;">' + escHtml(l.notes) + '</div>' : '') + '</td>' +
          '<td><div class="mono num">' + (ent.maxSessions || 1) + ' sess · ' + maxDay + '/day</div><div class="usage-mini"><div style="width:' + pct + '%"></div></div><div class="sub num">Today: ' + dailyUsed + ' · Total: ' + totalUsed.toLocaleString() + staleTodayNote + '</div><div class="sub">Seen: ' + escHtml(lastSeenShort) + ' UTC</div></td>' +
          '<td><span class="badge ' + badgeClass + '">' + badgeText + '</span><div class="sub mono num" style="margin-top:3px;">' + escHtml(String(l.expiresAt || '').slice(0, 10)) + '</div></td>' +
          '<td class="num">' + seats + '</td>' +
          '<td><div class="actions">' +
            '<button class="btn-sm btn-ghost" data-action="copy" data-key="' + safeKey + '">Copy</button>' +
            '<button class="btn-sm btn-ghost" data-action="edit" data-key="' + safeKey + '">Edit</button>' +
            '<button class="btn-sm btn-ok" data-action="extend" data-key="' + safeKey + '">+30d</button>' +
            '<button class="btn-sm btn-warn" data-action="reset-hwid" data-key="' + safeKey + '">Reset PC</button>' +
            '<button class="btn-sm ' + (isActive ? 'btn-bad' : 'btn-ok') + '" data-action="toggle-revoke" data-key="' + safeKey + '" data-active="' + isActive + '">' + (isActive ? 'Revoke' : 'Restore') + '</button>' +
            '<button class="btn-sm btn-ghost" data-action="delete" data-key="' + safeKey + '">Delete</button>' +
          '</div></td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="6" class="sub" style="text-align:center;padding:24px;">No licenses match your current filters.</td></tr>';
    }

    function renderBars(entries) {
      if (!entries.length) return '<span class="sub">No data yet.</span>';
      const maxVal = Math.max(...entries.map(([, v]) => Number(v) || 0), 1);
      return entries.map(([label, val]) => {
        const pct = Math.max(2, Math.round(((Number(val) || 0) / maxVal) * 100));
        return '<div class="bar-row"><span class="mono">' + escHtml(label) + '</span><div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div><span class="mono num" style="text-align:right;font-weight:600;">' + (Number(val) || 0).toLocaleString() + '</span></div>';
      }).join('');
    }

    function renderTelemetry() {
      if (!telemetryData) return;
      const g = telemetryData.global || {};
      document.getElementById('tmMsgsSent').textContent = (g.messagesSent || 0).toLocaleString();
      document.getElementById('tmContacts').textContent = (g.uniqueContactsCount || 0).toLocaleString();
      document.getElementById('tmCountries').textContent = g.distinctCountriesCount || 0;
      document.getElementById('tmAvgVars').textContent = g.avgVariationsPerCampaign || 0;
      document.getElementById('tmAvgStop').textContent = g.avgStopAtMessage || 0;
      document.getElementById('tmAiHate').textContent = (g.aiFrictionRatePct || 0) + '%';
      document.getElementById('tmGroupEx').textContent = (g.groupExtractionsCount || 0).toLocaleString();
      document.getElementById('tmLimitHits').textContent = ((g.sessionLimitHits || 0) + (g.dailyLimitHits || 0)).toLocaleString();

      const stopReasons = Object.entries(g.stopReasons || {}).map(([k, v]) => '<span class="pill">' + escHtml(k) + ': <b>' + v + '</b></span>').join('') || 'None';
      document.getElementById('tmStopDetail').innerHTML =
        '<div>Started: <b>' + (g.campaignsStarted || 0) + '</b> · Completed: <b>' + (g.campaignsCompleted || 0) + '</b> · Stopped: <b>' + (g.campaignsStopped || 0) + '</b> · Peak Hour: <b>' + escHtml(g.peakStopHour || '-') + '</b></div>' +
        '<div style="margin:8px 0 6px;">Stop Progress Buckets:</div>' + renderBars(Object.entries(g.stopPctBuckets || {})) +
        '<div style="margin-top:8px;">Stop Reasons: ' + stopReasons + '</div>';

      const providers = Object.entries(g.aiProviders || {}).map(([k, v]) => '<span class="pill">' + escHtml(k) + ': <b>' + v + '</b></span>').join('') || 'None';
      document.getElementById('tmAiDetail').innerHTML =
        '<div>AI Replies: <b>' + (g.aiRepliesSent || 0) + '</b> · FAQ Hits: <b>' + (g.aiFaqHits || 0) + '</b> · Tokens: <b>' + (g.aiTokensTotal || 0).toLocaleString() + '</b></div>' +
        '<div style="margin-top:6px;">Negative: <b>' + (g.aiNegativeSentiments || 0) + '</b> · Opt-Outs: <b>' + (g.aiOptOuts || 0) + '</b> · Handovers: <b>' + (g.aiHandoverRequests || 0) + '</b> · Takeovers: <b>' + (g.aiManualTakeovers || 0) + '</b></div>' +
        '<div style="margin-top:6px;">Groups: <b>' + (g.groupExtractionsCount || 0) + '</b> extractions (' + (g.groupMembersExtractedTotal || 0) + ' members) · Checks: <b>' + (g.numbersCheckedTotal || 0) + '</b></div>' +
        '<div style="margin-top:8px;">Providers: ' + providers + '</div>';

      document.getElementById('tmCountryList').innerHTML = renderBars((g.topCountries || []).map((c) => [c.iso, c.count]));

      const rows = telemetryData.customers || [];
      document.getElementById('tmBody').innerHTML = rows.map((c) => {
        const upHits = (c.sessionLimitHits || 0) + (c.dailyLimitHits || 0);
        return '<tr>' +
          '<td><div style="font-weight:600;">' + escHtml(c.customerName || '-') + '</div><div class="sub mono">' + escHtml(c.licenseKey) + '</div></td>' +
          '<td class="num"><b>' + (c.messagesSent || 0).toLocaleString() + '</b> / ' + (c.uniqueContactsCount || 0).toLocaleString() + '</td>' +
          '<td>' + (c.distinctCountriesCount || 0) + ' <span class="sub">(' + escHtml((c.topCountries || []).slice(0, 3).map((x) => x.iso).join(', ') || '-') + ')</span></td>' +
          '<td class="num">' + (c.avgVariationsPerCampaign || 0) + '</td>' +
          '<td class="num">' + (c.avgStopAtMessage || 0) + ' msgs (' + escHtml(c.peakStopHour || '-') + ')</td>' +
          '<td class="num">' + (c.aiFrictionRatePct || 0) + '%</td>' +
          '<td class="num">' + (c.groupExtractionsCount || 0) + '</td>' +
          '<td>' + (upHits > 0 ? '<span class="badge b-expiring">' + upHits + ' hits</span>' : '0') + '</td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="8" class="sub" style="text-align:center;padding:24px;">No customer telemetry yet.</td></tr>';
    }

    document.getElementById('themeBtn').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('wf_admin_theme', next);
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        ['licenses', 'orders', 'telemetry', 'releases'].forEach((t) => {
          document.getElementById('tab-' + t).classList.toggle('hidden', btn.dataset.tab !== t);
        });
      });
    });

    document.querySelectorAll('.fpill:not(.opill)').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.fpill:not(.opill)').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        statusFilter = btn.dataset.filter;
        renderTable();
      });
    });

    document.querySelectorAll('.opill').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.opill').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        orderFilter = btn.dataset.ofilter;
        renderOrders();
      });
    });

    document.getElementById('refreshOrdersBtn').addEventListener('click', () => {
      loadOrders().catch((e) => alert(e.message));
    });

    document.getElementById('ordBody').addEventListener('click', async (ev) => {
      const btn = ev.target.closest('button[data-order-action]');
      if (!btn) return;
      const action = btn.dataset.orderAction;
      const orderId = btn.dataset.orderId;
      try {
        if (action === 'copy-key') {
          const key = btn.dataset.key || '';
          if (key) {
            await navigator.clipboard?.writeText(key);
            showToast('Copied ' + key);
          }
        } else if (action === 'approve') {
          const res = await api('/api/admin/orders/' + encodeURIComponent(orderId) + '/approve', 'POST', {});
          const issuedKey = res.license && res.license.key ? res.license.key : '';
          showToast(res.isRenewal ? ('Renewed ' + issuedKey) : ('Approved and issued ' + issuedKey));
          await Promise.all([loadOrders(), loadLicenses()]);
        } else if (action === 'reject') {
          const reason = prompt('Reason for rejecting order ' + orderId + ' (optional):');
          if (reason === null) return;
          await api('/api/admin/orders/' + encodeURIComponent(orderId) + '/reject', 'POST', { reason });
          showToast('Rejected order ' + orderId);
          await loadOrders();
        } else if (action === 'refund') {
          if (!confirm('Mark order ' + orderId + ' refunded and revoke its linked license?')) return;
          await api('/api/admin/orders/' + encodeURIComponent(orderId) + '/refund', 'POST', {});
          showToast('Refunded and revoked ' + orderId);
          await Promise.all([loadOrders(), loadLicenses()]);
        }
      } catch (err) { alert(err.message); }
    });

    document.getElementById('modeSingleBtn').addEventListener('click', () => {
      createMode = 'single';
      document.getElementById('modeSingleBtn').classList.add('active');
      document.getElementById('modeBulkBtn').classList.remove('active');
      document.getElementById('bulkCountWrap').classList.add('hidden');
      document.getElementById('bulkOutput').classList.add('hidden');
      document.getElementById('createTitle').textContent = 'Issue New License';
      document.getElementById('cNameLabel').textContent = 'Customer Name';
      document.getElementById('createSubmitBtn').textContent = '+ Generate License Key';
    });

    document.getElementById('modeBulkBtn').addEventListener('click', () => {
      createMode = 'bulk';
      document.getElementById('modeBulkBtn').classList.add('active');
      document.getElementById('modeSingleBtn').classList.remove('active');
      document.getElementById('bulkCountWrap').classList.remove('hidden');
      document.getElementById('createTitle').textContent = 'Bulk Generate Licenses';
      document.getElementById('cNameLabel').textContent = 'Batch Label / Prefix';
      document.getElementById('createSubmitBtn').textContent = '+ Generate Batch';
    });

    document.getElementById('authForm').addEventListener('submit', (e) => { e.preventDefault(); unlockAdmin(); });

    document.getElementById('cPlan').addEventListener('change', (e) => {
      const p = PLAN_PRESETS[e.target.value];
      if (p) {
        document.getElementById('cMaxSessions').value = p.maxSessions;
        document.getElementById('cMaxMsgs').value = p.maxMessagesPerDay;
        document.getElementById('cDays').value = p.days;
      }
    });

    document.getElementById('createForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        customerName: document.getElementById('cName').value.trim() || 'Customer',
        customerEmail: document.getElementById('cEmail').value.trim(),
        durationDays: Number(document.getElementById('cDays').value || 30),
        maxSeats: Number(document.getElementById('cSeats').value || 1),
        maxSessions: Number(document.getElementById('cMaxSessions').value || 3),
        maxMessagesPerDay: Number(document.getElementById('cMaxMsgs').value || 500),
        plan: document.getElementById('cPlan').value,
        notes: document.getElementById('cNotes').value.trim(),
      };
      try {
        if (createMode === 'bulk') {
          const count = Math.min(50, Math.max(1, Number(document.getElementById('cCount').value || 5)));
          const res = await api('/api/admin/licenses/bulk', 'POST', { ...payload, count });
          const keys = (res.licenses || []).map((l) => l.key);
          document.getElementById('bulkKeysText').textContent = keys.join('\\n');
          document.getElementById('bulkOutput').classList.remove('hidden');
          await navigator.clipboard?.writeText(keys.join('\\n')).catch(() => {});
          showToast('Generated & copied ' + keys.length + ' keys');
        } else {
          const res = await api('/api/admin/licenses', 'POST', payload);
          await navigator.clipboard?.writeText(res.license.key).catch(() => {});
          showToast('Created & copied: ' + res.license.key);
          document.getElementById('cName').value = '';
          document.getElementById('cEmail').value = '';
          document.getElementById('cNotes').value = '';
        }
        await loadLicenses();
      } catch (err) { alert(err.message); }
    });

    document.getElementById('copyBulkBtn').addEventListener('click', async () => {
      const text = document.getElementById('bulkKeysText').textContent || '';
      if (text) { await navigator.clipboard?.writeText(text).catch(() => {}); showToast('Copied generated keys'); }
    });

    document.getElementById('copyVisibleBtn').addEventListener('click', async () => {
      const keys = lastFiltered.map((l) => l.key).join('\\n');
      if (!keys) return showToast('No visible keys to copy');
      await navigator.clipboard?.writeText(keys).catch(() => {});
      showToast('Copied ' + lastFiltered.length + ' key(s)');
    });

    document.getElementById('editForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!editingKey) return;
      try {
        const expDate = document.getElementById('eExpires').value;
        await api('/api/admin/licenses/' + encodeURIComponent(editingKey) + '/edit', 'POST', {
          customerName: document.getElementById('eName').value.trim(),
          customerEmail: document.getElementById('eEmail').value.trim(),
          plan: document.getElementById('ePlan').value,
          status: document.getElementById('eStatus').value,
          expiresAt: expDate ? new Date(expDate + 'T23:59:59.000Z').toISOString() : undefined,
          maxSeats: Number(document.getElementById('eSeats').value || 1),
          maxSessions: Number(document.getElementById('eSessions').value || 1),
          maxMessagesPerDay: Number(document.getElementById('eMsgsDay').value || 150),
          allowAiAutoReply: document.getElementById('eAi').value === 'true',
          allowGroupSuite: document.getElementById('eGroups').value === 'true',
          allowMultiSessionCampaign: document.getElementById('eMultiSess').value === 'true',
          allowAutoReact: document.getElementById('eAutoReact').value === 'true',
          allowReadReceipts: document.getElementById('eReadReceipts').value === 'true',
          allowMediaSteps: document.getElementById('eMediaSteps').value === 'true',
          maxVariations: Number(document.getElementById('eMaxVars').value || 5),
          maxFollowUpSteps: Number(document.getElementById('eMaxFollowUps').value || 0),
          notes: document.getElementById('eNotes').value.trim(),
        });
        document.getElementById('editModal').classList.add('hidden');
        showToast('Saved changes for ' + editingKey);
        await loadLicenses();
      } catch (err) { alert(err.message); }
    });

    ['closeEditBtn', 'cancelEditBtn'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => document.getElementById('editModal').classList.add('hidden'));
    });

    document.getElementById('releaseForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/releases', 'POST', {
          latestVersion: document.getElementById('rLatest').value.trim(),
          minRequiredVersion: document.getElementById('rMin').value.trim(),
          downloadUrl: document.getElementById('rUrl').value.trim(),
          sha256: document.getElementById('rSha').value.trim(),
          releaseNotes: document.getElementById('rNotes').value.trim(),
        });
        showToast('Release manifest published!');
      } catch (err) { alert(err.message); }
    });

    document.getElementById('expLicCsvBtn').addEventListener('click', () => downloadExport('/api/admin/export/licenses?format=csv', 'whatsflow-licenses.csv'));
    document.getElementById('expLicJsonBtn').addEventListener('click', () => downloadExport('/api/admin/export/licenses?format=json', 'whatsflow-licenses.json'));
    document.getElementById('expTmCsvBtn').addEventListener('click', () => downloadExport('/api/admin/export/telemetry?format=csv', 'whatsflow-telemetry.csv'));
    document.getElementById('expTmJsonBtn').addEventListener('click', () => downloadExport('/api/admin/export/telemetry?format=json', 'whatsflow-telemetry.json'));

    document.getElementById('searchBox').addEventListener('input', renderTable);
    document.getElementById('planFilter').addEventListener('change', renderTable);
    document.getElementById('refreshAllBtn').addEventListener('click', () => refreshAll().catch((e) => alert(e.message)));
    document.getElementById('logoutBtn').addEventListener('click', () => { sessionStorage.removeItem('wa_admin_secret'); location.reload(); });

    document.getElementById('licBody').addEventListener('click', async (ev) => {
      const btn = ev.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const key = btn.dataset.key;
      if (!key) return;
      try {
        if (action === 'copy') {
          await navigator.clipboard?.writeText(key);
          showToast('Copied ' + key);
        } else if (action === 'edit') {
          openEditModal(key);
        } else if (action === 'extend') {
          await api('/api/admin/licenses/' + encodeURIComponent(key) + '/extend', 'POST', { days: 30 });
          showToast('Extended ' + key + ' by +30 days');
          await loadLicenses();
        } else if (action === 'reset-hwid') {
          if (!confirm('Unbind all PCs from ' + key + '?')) return;
          await api('/api/admin/licenses/' + encodeURIComponent(key) + '/reset-hwid', 'POST', {});
          showToast('HWID reset for ' + key);
          await loadLicenses();
        } else if (action === 'toggle-revoke') {
          const ep = btn.dataset.active === 'true' ? 'revoke' : 'reactivate';
          await api('/api/admin/licenses/' + encodeURIComponent(key) + '/' + ep, 'POST', {});
          showToast('Updated status for ' + key);
          await loadLicenses();
        } else if (action === 'delete') {
          if (!confirm('Permanently delete license ' + key + '?')) return;
          await api('/api/admin/licenses/' + encodeURIComponent(key), 'DELETE');
          showToast('Deleted ' + key);
          await loadLicenses();
        }
      } catch (err) { alert(err.message); }
    });

    if (getSecret()) {
      refreshAll().then(() => document.getElementById('authModal').classList.add('hidden')).catch(() => {});
    }
  </script>
</body>
</html>`;

async function handleRequest(req, res) {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = reqUrl.pathname;

  if (req.method === 'OPTIONS') {
    return sendJson(res, 204, {}, req);
  }

  const clientIp = getClientIp(req);

  try {
    if (req.method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'whats-flow-license-server', serverTime: Date.now() }, req);
    }

    if (req.method === 'GET' && pathname === ADMIN_PATH) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
        'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      return res.end(ADMIN_HTML);
    }

    if (req.method === 'GET' && pathname === '/api/updates/latest') {
      const release = await store.getReleases();
      return sendJson(res, 200, { success: true, ...release });
    }

    // ---- Zero-PII Behavioral Telemetry Ingest ----
    if (req.method === 'POST' && pathname === '/api/telemetry/ingest') {
      if (isRateLimited(clientIp, 120, 60_000)) {
        return sendJson(res, 429, { success: false, code: 'RATE_LIMITED', error: 'Too many requests.' });
      }
      const body = await readJsonBody(req);
      const licenseKey = String(body.licenseKey || '').trim().toUpperCase();
      const hwid = String(body.hwid || '').trim();
      const counters = body.counters && typeof body.counters === 'object' ? body.counters : body;

      if (!licenseKey || !hwid) {
        return sendJson(res, 400, { success: false, error: 'licenseKey and hwid are required.' });
      }
      const record = await store.get(licenseKey);
      if (!record || record.status !== 'active') {
        return sendJson(res, 403, { success: false, error: 'Inactive license.' });
      }
      const bound = (record.hwids || []).some((entry) => entry.hwid === hwid);
      if (!bound) {
        return sendJson(res, 403, { success: false, error: 'Unbound device.' });
      }

      await store.mergeTelemetry(licenseKey, hwid, counters);
      return sendJson(res, 200, { success: true });
    }

    // ---- Hosted Checkout Pages & Public Order Flow ----
    if (req.method === 'GET' && pathname === '/checkout') {
      if (isRateLimited(clientIp, 60, 60_000)) {
        return sendJson(res, 429, { success: false, code: 'RATE_LIMITED', error: 'Too many requests.' }, req);
      }
      const plans = listPurchasablePlans(process.env);
      const rawPlan = String(reqUrl.searchParams.get('plan') || '').trim();
      const preselectedPlan = PLAN_CATALOG[rawPlan] ? rawPlan : (plans[0] ? plans[0].plan : 'starter-monthly');
      const rawKey = String(reqUrl.searchParams.get('licenseKey') || '').trim().toUpperCase();
      const licenseKey = LICENSE_KEY_REGEX.test(rawKey) ? rawKey : '';
      const rawHwid = String(reqUrl.searchParams.get('hwid') || '').trim();
      const hwid = HWID_REGEX.test(rawHwid) ? rawHwid : '';
      return sendHtml(
        res,
        renderCheckoutPage({
          plans,
          preselectedPlan,
          licenseKey,
          hwid,
          instapayHandle: INSTAPAY_HANDLE,
          vfcashNumber: VFCASH_NUMBER,
          supportWhatsapp: SUPPORT_WHATSAPP,
          publicBaseUrl: PUBLIC_BASE_URL,
        })
      );
    }

    if (req.method === 'GET' && pathname === '/checkout/status') {
      const rawOrderId = String(reqUrl.searchParams.get('orderId') || '').trim().toUpperCase();
      const orderId = ORDER_ID_REGEX.test(rawOrderId) ? rawOrderId : '';
      return sendHtml(
        res,
        renderStatusPage({
          orderId,
          supportWhatsapp: SUPPORT_WHATSAPP,
        })
      );
    }

    if (req.method === 'POST' && pathname === '/api/checkout/orders') {
      if (isRateLimited(`order:${clientIp}`, 10, 10 * 60_000)) {
        return sendJson(res, 429, { success: false, code: 'RATE_LIMITED', error: 'Too many order submissions. Try again later.' }, req);
      }
      const body = await readJsonBody(req);
      const plan = String(body.plan || '').trim();
      const pricing = getPlanPricing(plan, process.env);
      if (!pricing || pricing.priceEgp <= 0) {
        return sendJson(res, 400, { success: false, code: 'INVALID_PLAN', error: 'Please select a valid plan.' }, req);
      }
      const paymentMethod = String(body.paymentMethod || '').trim().toLowerCase();
      const provider =
        paymentMethod === 'instapay'
          ? 'manual_instapay'
          : paymentMethod === 'vf_cash'
            ? 'manual_vf_cash'
            : '';
      if (!provider) {
        return sendJson(res, 400, { success: false, code: 'INVALID_PAYMENT_METHOD', error: 'Invalid payment method.' }, req);
      }
      const customerName = String(body.customerName || '').trim();
      if (customerName.length < 2 || customerName.length > 120) {
        return sendJson(res, 400, { success: false, code: 'INVALID_NAME', error: 'Please enter your full name (2-120 characters).' }, req);
      }
      const customerPhone = String(body.customerPhone || '').trim();
      const phoneDigits = customerPhone.replace(/[+\s-]/g, '');
      if (!/^\d{8,15}$/.test(phoneDigits)) {
        return sendJson(res, 400, { success: false, code: 'INVALID_PHONE', error: 'Please enter a valid WhatsApp phone number.' }, req);
      }
      const customerEmail = String(body.customerEmail || '').trim().slice(0, 160);
      if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
        return sendJson(res, 400, { success: false, code: 'INVALID_EMAIL', error: 'Please enter a valid email address.' }, req);
      }
      const transferRef = String(body.transferRef || '').trim();
      if (transferRef.length < 3 || transferRef.length > 64) {
        return sendJson(res, 400, { success: false, code: 'INVALID_REF', error: 'Please enter your transfer reference or sender number (3-64 characters).' }, req);
      }
      const rawExistingKey = String(body.licenseKey || '').trim().toUpperCase();
      let existingLicenseKey = '';
      if (rawExistingKey) {
        if (!LICENSE_KEY_REGEX.test(rawExistingKey)) {
          return sendJson(res, 400, { success: false, code: 'LICENSE_NOT_FOUND', error: 'Existing license key format is invalid.' }, req);
        }
        const existingLic = await store.get(rawExistingKey);
        if (!existingLic) {
          return sendJson(res, 400, { success: false, code: 'LICENSE_NOT_FOUND', error: 'Existing license key not found for renewal.' }, req);
        }
        existingLicenseKey = existingLic.key;
      }
      const rawHwid = String(body.hwid || '').trim();
      const hwid = HWID_REGEX.test(rawHwid) ? rawHwid : '';

      const order = await store.createOrder({
        provider,
        plan,
        amountEgp: pricing.priceEgp,
        customerName,
        customerPhone,
        customerEmail,
        transferRef,
        existingLicenseKey,
        hwid,
      });

      return sendJson(res, 201, { success: true, orderId: order.orderId, status: order.status }, req);
    }

    if (req.method === 'GET' && pathname === '/api/checkout/status') {
      if (isRateLimited(clientIp, 120, 60_000)) {
        return sendJson(res, 429, { success: false, code: 'RATE_LIMITED', error: 'Too many requests.' }, req);
      }
      const orderId = String(reqUrl.searchParams.get('orderId') || '').trim().toUpperCase();
      if (!ORDER_ID_REGEX.test(orderId)) {
        return sendJson(res, 400, { success: false, code: 'BAD_ORDER_ID', error: 'Invalid order ID.' }, req);
      }
      const order = await store.getOrder(orderId);
      if (!order) {
        return sendJson(res, 404, { success: false, code: 'ORDER_NOT_FOUND', error: 'Order not found.' }, req);
      }
      let expiresAt = null;
      if (order.status === 'paid' && order.issuedLicenseKey) {
        const lic = await store.get(order.issuedLicenseKey);
        expiresAt = lic ? lic.expiresAt : null;
      }
      return sendJson(
        res,
        200,
        {
          success: true,
          orderId: order.orderId,
          status: order.status,
          plan: order.plan,
          amountEgp: order.amountEgp,
          isRenewal: Boolean(order.isRenewal),
          ...(order.status === 'paid' ? { issuedLicenseKey: order.issuedLicenseKey || '' } : {}),
          expiresAt,
          rejectReason: order.rejectReason || '',
        },
        req
      );
    }

    // ---- Future-Proof Payment Webhook Endpoint ----
    const webhookMatch = pathname.match(/^\/api\/webhooks\/payment\/([a-z_]+)$/);
    if (req.method === 'POST' && webhookMatch) {
      const provider = webhookMatch[1];
      if (!ALLOWED_WEBHOOK_PROVIDERS.has(provider)) {
        return sendJson(res, 404, { success: false, error: 'Unsupported payment provider.' }, req);
      }
      const providerSecret = process.env[`WEBHOOK_SECRET_${provider.toUpperCase()}`] || WEBHOOK_SECRET;
      if (!providerSecret) {
        return sendJson(res, 503, { success: false, code: 'WEBHOOK_DISABLED', error: 'Webhook secret not configured.' }, req);
      }
      const rawBody = await readRawBody(req);
      const signature = req.headers['x-signature'] || req.headers['x-webhook-signature'] || '';
      if (!verifyHmacSignature(rawBody, String(signature), providerSecret)) {
        return sendJson(res, 401, { success: false, code: 'INVALID_SIGNATURE', error: 'Invalid webhook signature.' }, req);
      }

      let parsedBody;
      try {
        parsedBody = JSON.parse(rawBody.toString('utf8') || '{}');
      } catch {
        return sendJson(res, 400, { success: false, code: 'BAD_JSON', error: 'Invalid JSON payload.' }, req);
      }

      const evt = normalizeWebhookPayload(provider, parsedBody, process.env);
      if (!evt || evt.type === 'ignored') {
        return sendJson(res, 200, { success: true, ignored: true }, req);
      }

      if (evt.type === 'paid') {
        if (provider === 'lemonsqueezy') {
          const validation = validateLemonSqueezyPaidEvent(evt, process.env);
          if (!validation.ok) {
            return sendJson(
              res,
              400,
              { success: false, code: validation.code, error: validation.error },
              req
            );
          }
        }

        if (evt.eventId) {
          const existingEvt = await store.findOrderByProviderEventId(evt.eventId);
          if (existingEvt && existingEvt.status === 'paid') {
            return sendJson(
              res,
              200,
              {
                success: true,
                duplicate: true,
                alreadyProcessed: true,
                orderId: existingEvt.orderId,
                licenseKey: existingEvt.issuedLicenseKey || '',
                isRenewal: Boolean(existingEvt.isRenewal),
              },
              req
            );
          }
        }

        let targetOrder = null;
        if (evt.orderId) {
          const maybePending = await store.getOrder(evt.orderId);
          if (maybePending && maybePending.status === 'pending') {
            if (!evt.plan || evt.plan !== maybePending.plan) {
              return sendJson(
                res,
                400,
                {
                  success: false,
                  code: 'ORDER_PLAN_MISMATCH',
                  error: 'Webhook plan does not match the referenced pending order.',
                },
                req
              );
            }
            targetOrder = await store.updateOrder(maybePending.orderId, {
              ...(evt.eventId ? { providerEventId: evt.eventId } : {}),
              ...(evt.providerOrderRef ? { providerOrderRef: evt.providerOrderRef } : {}),
              ...(evt.subscriptionId ? { subscriptionId: evt.subscriptionId } : {}),
            });
          } else if (maybePending && maybePending.status === 'paid') {
            return sendJson(
              res,
              200,
              {
                success: true,
                duplicate: true,
                alreadyProcessed: true,
                orderId: maybePending.orderId,
                licenseKey: maybePending.issuedLicenseKey || '',
                isRenewal: Boolean(maybePending.isRenewal),
              },
              req
            );
          }
        }

        if (!targetOrder) {
          try {
            targetOrder = await store.createOrder({
              provider,
              providerEventId: evt.eventId,
              providerOrderRef: evt.providerOrderRef,
              plan: evt.plan,
              amountEgp: evt.amountEgp,
              customerName: evt.customerName,
              customerPhone: evt.customerPhone,
              customerEmail: evt.customerEmail,
              existingLicenseKey: evt.existingLicenseKey,
              hwid: evt.hwid,
              subscriptionId: evt.subscriptionId,
            });
          } catch (err) {
            return sendJson(
              res,
              400,
              { success: false, code: err.code || 'INVALID_ORDER', error: err.message || 'Invalid order payload.' },
              req
            );
          }
        }

        const fulfilled = await store.fulfillPaidOrder(targetOrder.orderId);
        if (!fulfilled.ok) {
          return sendJson(
            res,
            fulfilled.code === 'ORDER_NOT_FOUND' ? 404 : 400,
            { success: false, code: fulfilled.code, error: fulfilled.error },
            req
          );
        }
        if (!fulfilled.alreadyProcessed) {
          await sendLicenseEmail({
            order: fulfilled.order,
            license: fulfilled.license,
            env: { RESEND_API_KEY, RESEND_FROM },
          });
        }
        return sendJson(
          res,
          200,
          {
            success: true,
            orderId: fulfilled.order.orderId,
            licenseKey: fulfilled.license ? fulfilled.license.key : '',
            isRenewal: Boolean(fulfilled.isRenewal),
            alreadyProcessed: Boolean(fulfilled.alreadyProcessed),
            ...(fulfilled.alreadyProcessed ? { duplicate: true } : {}),
          },
          req
        );
      }

      if (evt.type === 'refunded') {
        let target = evt.orderId ? await store.getOrder(evt.orderId) : null;
        if (!target && evt.providerOrderRef) {
          target = await store.findOrderByProviderRef(provider, evt.providerOrderRef);
        }
        if (!target) {
          return sendJson(res, 404, { success: false, code: 'ORDER_NOT_FOUND', error: 'Order not found for refund.' }, req);
        }
        const revoked = await store.revokeOrder(target.orderId);
        if (!revoked.ok) {
          return sendJson(res, 400, { success: false, code: revoked.code, error: revoked.error }, req);
        }
        return sendJson(
          res,
          200,
          {
            success: true,
            orderId: revoked.order.orderId,
            status: revoked.order.status,
            alreadyProcessed: Boolean(revoked.alreadyProcessed),
          },
          req
        );
      }
    }

    // ---- Campaign Self-Serve Free Trial (1 PC = 1 Trial) ----
    if (req.method === 'POST' && pathname === '/api/license/start-trial') {
      if (isRateLimited(`trial:${clientIp}`, 5, 10 * 60_000)) {
        return sendJson(res, 429, { success: false, code: 'RATE_LIMITED', error: 'Too many trial requests. Try again later.' }, req);
      }
      if (!PRIVATE_KEY_PEM) {
        return sendJson(res, 500, { success: false, code: 'SERVER_MISCONFIGURED', error: 'Signing key not configured.' }, req);
      }
      const body = await readJsonBody(req);
      const hwid = String(body.hwid || '').trim().slice(0, 128);
      if (!hwid || !HWID_REGEX.test(hwid)) {
        return sendJson(res, 400, { success: false, code: 'BAD_REQUEST', error: 'Valid hwid is required.' }, req);
      }
      const trialRes = await store.startTrial({
        hwid,
        customerName: String(body.customerName || '').trim().slice(0, 120),
        customerPhone: String(body.customerPhone || '').trim().slice(0, 32),
        customerEmail: String(body.customerEmail || '').trim().slice(0, 160),
        trialDays: TRIAL_DAYS,
        deviceName: String(body.deviceName || '').slice(0, 100),
        appVersion: String(body.appVersion || '').slice(0, 32),
        termsVersionAccepted: String(body.termsVersionAccepted || '').slice(0, 32),
      });
      if (!trialRes.ok) {
        return sendJson(
          res,
          403,
          {
            success: false,
            code: trialRes.code,
            error: 'A free trial was already used on this PC. Please purchase a license.',
          },
          req
        );
      }
      const serverNow = Date.now();
      const entitlements = resolveEntitlements(trialRes.license);
      const usage = store.computeUsageSnapshot(trialRes.license, entitlements, serverNow);
      const daysRemaining = computeDaysRemaining(trialRes.license.expiresAt);
      const leaseToken = signLease(trialRes.license, hwid, PRIVATE_KEY_PEM, serverNow);
      const update = await store.getReleases();
      return sendJson(
        res,
        200,
        {
          success: true,
          licenseKey: trialRes.license.key,
          leaseToken,
          lease: leaseToken,
          serverTime: serverNow,
          daysRemaining,
          usage,
          update,
          license: {
            plan: trialRes.license.plan,
            customerName: trialRes.license.customerName,
            expiresAt: trialRes.license.expiresAt,
            daysRemaining,
            maxSeats: trialRes.license.maxSeats,
            entitlements,
            termsVersionAccepted: trialRes.license.termsVersionAccepted || '',
          },
        },
        req
      );
    }

    // ---- Public Client License Endpoints ----
    if (pathname.startsWith('/api/license/')) {
      if (isRateLimited(clientIp, 60, 60_000)) {
        return sendJson(res, 429, { success: false, code: 'RATE_LIMITED', error: 'Too many requests.' }, req);
      }
      if (!PRIVATE_KEY_PEM) {
        return sendJson(res, 500, { success: false, code: 'SERVER_MISCONFIGURED', error: 'Signing key not configured.' }, req);
      }
      const body = await readJsonBody(req);
      const licenseKey = String(body.licenseKey || '').trim().toUpperCase().slice(0, 64);
      const hwid = String(body.hwid || '').trim().slice(0, 128);

      if (!licenseKey || !hwid || !/^[A-Z0-9-]{6,64}$/.test(licenseKey) || !/^[a-zA-Z0-9_-]{8,128}$/.test(hwid)) {
        return sendJson(res, 400, { success: false, code: 'BAD_REQUEST', error: 'Valid licenseKey and hwid are required.' }, req);
      }

      if (req.method === 'POST' && pathname === '/api/license/activate') {
        const check = await store.validateAndBindSeat(licenseKey, hwid, {
          bindIfAvailable: true,
          deviceName: String(body.deviceName || '').slice(0, 100),
          appVersion: String(body.appVersion || '').slice(0, 32),
          termsVersionAccepted: String(body.termsVersionAccepted || '').slice(0, 32),
        });
        if (!check.ok) {
          return sendJson(res, check.status, { success: false, code: check.code, error: check.error }, req);
        }
        const serverNow = Date.now();
        const entitlements = resolveEntitlements(check.record);
        const usage = store.computeUsageSnapshot(check.record, entitlements, serverNow);
        const daysRemaining = computeDaysRemaining(check.record.expiresAt);
        const leaseToken = signLease(check.record, hwid, PRIVATE_KEY_PEM, serverNow);
        const update = await store.getReleases();
        return sendJson(res, 200, {
          success: true,
          leaseToken,
          serverTime: serverNow,
          daysRemaining,
          usage,
          update,
          license: {
            plan: check.record.plan,
            customerName: check.record.customerName,
            expiresAt: check.record.expiresAt,
            daysRemaining,
            maxSeats: check.record.maxSeats,
            entitlements,
            termsVersionAccepted: check.record.termsVersionAccepted || '',
          },
        }, req);
      }

      if (req.method === 'POST' && pathname === '/api/license/verify') {
        const check = await store.validateAndBindSeat(licenseKey, hwid, {
          bindIfAvailable: false,
          appVersion: String(body.appVersion || '').slice(0, 32),
        });
        if (!check.ok) {
          return sendJson(res, check.status, { success: false, code: check.code, error: check.error }, req);
        }
        const serverNow = Date.now();
        const entitlements = resolveEntitlements(check.record);
        const usage = store.computeUsageSnapshot(check.record, entitlements, serverNow);
        const daysRemaining = computeDaysRemaining(check.record.expiresAt);
        const leaseToken = signLease(check.record, hwid, PRIVATE_KEY_PEM, serverNow);
        const update = await store.getReleases();
        return sendJson(res, 200, {
          success: true,
          leaseToken,
          serverTime: serverNow,
          daysRemaining,
          usage,
          update,
          license: {
            plan: check.record.plan,
            customerName: check.record.customerName,
            expiresAt: check.record.expiresAt,
            daysRemaining,
            maxSeats: check.record.maxSeats,
            entitlements,
            termsVersionAccepted: check.record.termsVersionAccepted || '',
          },
        }, req);
      }

      if (req.method === 'POST' && pathname === '/api/license/sync') {
        const serverNow = Date.now();
        const usageDelta = Math.max(0, Math.min(100_000, Math.floor(Number(body.usageDelta) || 0)));
        const batchId = String(body.batchId || '').trim().slice(0, 128);
        const check = await store.validateAndBindSeat(licenseKey, hwid, {
          bindIfAvailable: false,
          appVersion: String(body.appVersion || '').slice(0, 32),
          nowMs: serverNow,
          usageDelta,
          batchId,
          resolveEntitlementsFn: resolveEntitlements,
        });
        if (!check.ok) {
          return sendJson(
            res,
            check.status,
            {
              success: false,
              code: check.code,
              error: check.error,
              serverTime: serverNow,
              daysRemaining: 0,
              hardStopReason: check.code,
            },
            req
          );
        }

        const activeRecord = check.record;
        const entitlements = resolveEntitlements(activeRecord);
        const usage = check.usage || store.computeUsageSnapshot(activeRecord, entitlements, serverNow);

        const daysRemaining = computeDaysRemaining(activeRecord.expiresAt);
        const hardStopReason =
          daysRemaining <= 0
            ? 'EXPIRED'
            : usage.remainingToday <= 0
            ? 'DAILY_LIMIT_REACHED'
            : null;
        const leaseToken = signLease(activeRecord, hwid, PRIVATE_KEY_PEM, serverNow);

        return sendJson(
          res,
          200,
          {
            success: true,
            code: 'OK',
            leaseToken,
            serverTime: serverNow,
            expiresAt: activeRecord.expiresAt,
            daysRemaining,
            plan: activeRecord.plan,
            entitlements,
            usage,
            hardStopReason,
          },
          req
        );
      }

      if (req.method === 'POST' && pathname === '/api/license/deactivate') {
        const updated = await store.update(licenseKey, (cur) => ({
          ...cur,
          hwids: (cur.hwids || []).filter((entry) => entry.hwid !== hwid),
        }));
        if (!updated) {
          return sendJson(res, 404, { success: false, code: 'INVALID_KEY', error: 'License key not found.' }, req);
        }
        return sendJson(res, 200, { success: true, message: 'Device unbound from license.' }, req);
      }
    }

    // ---- Admin Endpoints ----
    if (pathname.startsWith('/api/admin/')) {
      if (isAdminLockedOut(clientIp)) {
        return sendJson(res, 429, { success: false, error: 'Too many failed admin attempts. Try again later.' }, req);
      }
      if (!ADMIN_SECRET || !timingSafeBearerMatch(req.headers.authorization || '', ADMIN_SECRET)) {
        recordAdminFailure(clientIp);
        return sendJson(res, 401, { success: false, error: 'Unauthorized' }, req);
      }
      clearAdminFailure(clientIp);

      if (req.method === 'GET' && pathname === '/api/admin/orders') {
        const list = await store.listOrders();
        const enriched = await Promise.all(
          list.map(async (o) => {
            if (o.status === 'paid' && o.issuedLicenseKey) {
              const lic = await store.get(o.issuedLicenseKey);
              return { ...o, whatsappUrl: buildWhatsAppDeliveryUrl(o, lic || { key: o.issuedLicenseKey, plan: o.plan }) };
            }
            return { ...o, whatsappUrl: '' };
          })
        );
        return sendJson(res, 200, { success: true, orders: enriched }, req);
      }

      const orderActionMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/(approve|reject|refund)$/);
      if (req.method === 'POST' && orderActionMatch) {
        const orderId = decodeURIComponent(orderActionMatch[1]).toUpperCase();
        const action = orderActionMatch[2];
        const body = await readJsonBody(req);

        if (action === 'approve') {
          const result = await store.fulfillPaidOrder(orderId);
          if (!result.ok) {
            return sendJson(
              res,
              result.code === 'ORDER_NOT_FOUND' ? 404 : 400,
              { success: false, code: result.code, error: result.error },
              req
            );
          }
          if (!result.alreadyProcessed) {
            await sendLicenseEmail({
              order: result.order,
              license: result.license,
              env: { RESEND_API_KEY, RESEND_FROM },
            });
          }
          const whatsappUrl = buildWhatsAppDeliveryUrl(result.order, result.license);
          return sendJson(
            res,
            200,
            {
              success: true,
              order: result.order,
              license: result.license ? { ...result.license, entitlements: resolveEntitlements(result.license) } : null,
              alreadyProcessed: Boolean(result.alreadyProcessed),
              isRenewal: Boolean(result.isRenewal),
              whatsappUrl,
            },
            req
          );
        }

        if (action === 'reject') {
          const result = await store.rejectOrder(orderId, body.reason || '');
          if (!result.ok) {
            return sendJson(
              res,
              result.code === 'ORDER_NOT_FOUND' ? 404 : 400,
              { success: false, code: result.code, error: result.error },
              req
            );
          }
          return sendJson(res, 200, { success: true, order: result.order }, req);
        }

        if (action === 'refund') {
          const result = await store.revokeOrder(orderId);
          if (!result.ok) {
            return sendJson(
              res,
              result.code === 'ORDER_NOT_FOUND' ? 404 : 400,
              { success: false, code: result.code, error: result.error },
              req
            );
          }
          return sendJson(
            res,
            200,
            {
              success: true,
              order: result.order,
              license: result.license,
              alreadyProcessed: Boolean(result.alreadyProcessed),
            },
            req
          );
        }
      }

      if (req.method === 'GET' && pathname === '/api/admin/licenses') {
        const nowMs = Date.now();
        const list = (await store.list()).map((l) => {
          const entitlements = resolveEntitlements(l);
          const rawUsage = l.usage && typeof l.usage === 'object' ? l.usage : null;
          return {
            ...l,
            entitlements,
            rawUsage,
            usage: store.computeUsageSnapshot(l, entitlements, nowMs),
          };
        });
        return sendJson(res, 200, { success: true, licenses: list }, req);
      }

      if (req.method === 'POST' && pathname === '/api/admin/licenses') {
        const body = await readJsonBody(req);
        const plan = String(body.plan || 'pro-monthly').slice(0, 64);
        const planDef = PLAN_DEFAULTS[plan] || PLAN_DEFAULTS['pro-monthly'];
        const durationDays = Math.min(3650, Math.max(1, Math.floor(Number(body.durationDays || 30) || 30)));
        const maxSeats = Math.min(100, Math.max(1, Math.floor(Number(body.maxSeats || 1) || 1)));
        const key = body.customKey ? String(body.customKey).trim().toUpperCase().slice(0, 64) : generateLicenseKey();
        if (!/^[A-Z0-9-]{6,64}$/.test(key)) {
          return sendJson(res, 400, { success: false, error: 'Invalid license key format.' }, req);
        }
        const now = new Date();
        const expiresAt = new Date(now.getTime() + durationDays * 86_400_000).toISOString();

        const entitlements = {
          ...planDef,
          maxSessions: Math.max(1, Number(body.maxSessions || planDef.maxSessions)),
          maxMessagesPerDay: Math.max(1, Number(body.maxMessagesPerDay || planDef.maxMessagesPerDay)),
          allowAiAutoReply: body.allowAiAutoReply !== undefined ? Boolean(body.allowAiAutoReply) : planDef.allowAiAutoReply,
          allowGroupSuite: body.allowGroupSuite !== undefined ? Boolean(body.allowGroupSuite) : planDef.allowGroupSuite,
        };

        const created = await store.create({
          key,
          customerName: String(body.customerName || 'Customer').slice(0, 120),
          customerEmail: String(body.customerEmail || '').slice(0, 160),
          plan,
          status: 'active',
          maxSeats,
          entitlements,
          hwids: [],
          notes: String(body.notes || '').slice(0, 500),
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          expiresAt,
        });
        return sendJson(res, 201, { success: true, license: created }, req);
      }

      if (req.method === 'GET' && pathname === '/api/admin/telemetry') {
        const [tm, allLicenses] = await Promise.all([store.getTelemetry(), store.list()]);
        const licMap = new Map(allLicenses.map((l) => [l.key, l]));
        const customers = Object.entries(tm.byLicense || {}).map(([licenseKey, bucket]) => {
          const lic = licMap.get(licenseKey);
          return {
            licenseKey,
            customerName: lic?.customerName || 'Unknown',
            plan: lic?.plan || '-',
            ...computeTelemetrySummary(bucket),
          };
        });
        return sendJson(res, 200, {
          success: true,
          global: computeTelemetrySummary(tm.global),
          customers,
        });
      }

      if (req.method === 'GET' && pathname === '/api/admin/releases') {
        return sendJson(res, 200, { success: true, release: await store.getReleases() });
      }

      if (req.method === 'POST' && pathname === '/api/admin/releases') {
        const body = await readJsonBody(req);
        try {
          const saved = await store.saveReleases(body);
          return sendJson(res, 200, { success: true, release: saved });
        } catch (err) {
          if (err && (err.code === 'INVALID_DOWNLOAD_URL' || err.code === 'INVALID_SHA256')) {
            return sendJson(res, 400, { success: false, code: err.code, error: err.message });
          }
          throw err;
        }
      }

      const delMatch = pathname.match(/^\/api\/admin\/licenses\/([^/]+)$/);
      if (req.method === 'DELETE' && delMatch) {
        const key = decodeURIComponent(delMatch[1]).toUpperCase();
        const deleted = await store.delete(key);
        if (!deleted) {
          return sendJson(res, 404, { success: false, error: 'License key not found.' }, req);
        }
        return sendJson(res, 200, { success: true, deleted: key }, req);
      }

      if (req.method === 'POST' && pathname === '/api/admin/licenses/bulk') {
        const body = await readJsonBody(req);
        const count = Math.min(50, Math.max(1, Math.floor(Number(body.count || 1) || 1)));
        const plan = String(body.plan || 'pro-monthly').slice(0, 64);
        const planDef = PLAN_DEFAULTS[plan] || PLAN_DEFAULTS['pro-monthly'];
        const durationDays = Math.min(3650, Math.max(1, Math.floor(Number(body.durationDays || 30) || 30)));
        const maxSeats = Math.min(100, Math.max(1, Math.floor(Number(body.maxSeats || 1) || 1)));
        const baseName = String(body.customerName || 'Batch').slice(0, 100);
        const now = new Date();
        const expiresAt = new Date(now.getTime() + durationDays * 86_400_000).toISOString();
        const entitlements = {
          ...planDef,
          maxSessions: Math.max(1, Number(body.maxSessions || planDef.maxSessions)),
          maxMessagesPerDay: Math.max(1, Number(body.maxMessagesPerDay || planDef.maxMessagesPerDay)),
          allowAiAutoReply: body.allowAiAutoReply !== undefined ? Boolean(body.allowAiAutoReply) : planDef.allowAiAutoReply,
          allowGroupSuite: body.allowGroupSuite !== undefined ? Boolean(body.allowGroupSuite) : planDef.allowGroupSuite,
        };
        const createdList = [];
        for (let i = 0; i < count; i++) {
          const key = generateLicenseKey();
          const created = await store.create({
            key,
            customerName: count > 1 ? `${baseName} #${i + 1}` : baseName,
            customerEmail: String(body.customerEmail || '').slice(0, 160),
            plan,
            status: 'active',
            maxSeats,
            entitlements,
            hwids: [],
            notes: String(body.notes || '').slice(0, 500),
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
            expiresAt,
          });
          createdList.push(created);
        }
        return sendJson(res, 201, { success: true, licenses: createdList }, req);
      }

      if (req.method === 'GET' && pathname === '/api/admin/export/licenses') {
        const format = (reqUrl.searchParams.get('format') || 'csv').toLowerCase();
        const nowMs = Date.now();
        const list = (await store.list()).map((l) => {
          const entitlements = resolveEntitlements(l);
          return {
            ...l,
            entitlements,
            usage: store.computeUsageSnapshot(l, entitlements, nowMs),
            daysRemaining: computeDaysRemaining(l.expiresAt),
          };
        });
        if (format === 'json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="whatsflow-licenses.json"',
            'Cache-Control': 'no-store',
            ...getCorsHeaders(req),
          });
          res.end(JSON.stringify({ exportedAt: new Date().toISOString(), count: list.length, licenses: list }, null, 2));
          return;
        }
        const header = 'key,customerName,customerEmail,plan,status,daysRemaining,expiresAt,seatsUsed,maxSeats,maxSessions,maxMessagesPerDay,dailyUsed,totalUsed,aiAutoReply,groupSuite,multiSessionCampaign,autoReact,readReceipts,mediaSteps,maxVariations,maxFollowUpSteps,notes,createdAt';
        const rows = list.map((l) => [
          csvCell(l.key),
          csvCell(l.customerName),
          csvCell(l.customerEmail),
          csvCell(l.plan),
          csvCell(l.status),
          l.daysRemaining,
          csvCell(l.expiresAt),
          (l.hwids || []).length,
          l.maxSeats || 1,
          l.entitlements.maxSessions,
          l.entitlements.maxMessagesPerDay,
          Number(l.usage?.dailyUsed || 0),
          Number(l.usage?.totalUsed || 0),
          l.entitlements.allowAiAutoReply ? 'true' : 'false',
          l.entitlements.allowGroupSuite ? 'true' : 'false',
          l.entitlements.allowMultiSessionCampaign ? 'true' : 'false',
          l.entitlements.allowAutoReact ? 'true' : 'false',
          l.entitlements.allowReadReceipts ? 'true' : 'false',
          l.entitlements.allowMediaSteps ? 'true' : 'false',
          l.entitlements.maxVariations,
          l.entitlements.maxFollowUpSteps,
          csvCell(l.notes),
          csvCell(l.createdAt),
        ].join(','));
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="whatsflow-licenses.csv"',
          'Cache-Control': 'no-store',
          ...getCorsHeaders(req),
        });
        res.end([header, ...rows].join('\r\n'));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/admin/export/telemetry') {
        const format = (reqUrl.searchParams.get('format') || 'csv').toLowerCase();
        const [tm, allLicenses] = await Promise.all([store.getTelemetry(), store.list()]);
        const licMap = new Map(allLicenses.map((l) => [l.key, l]));
        const customers = Object.entries(tm.byLicense || {}).map(([licenseKey, bucket]) => {
          const lic = licMap.get(licenseKey);
          return {
            licenseKey,
            customerName: lic?.customerName || 'Unknown',
            plan: lic?.plan || '-',
            ...computeTelemetrySummary(bucket),
          };
        });
        if (format === 'json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="whatsflow-telemetry.json"',
            'Cache-Control': 'no-store',
            ...getCorsHeaders(req),
          });
          res.end(JSON.stringify({ exportedAt: new Date().toISOString(), global: computeTelemetrySummary(tm.global), customers }, null, 2));
          return;
        }
        const header = 'licenseKey,customerName,plan,messagesSent,uniqueContacts,distinctCountries,avgVariations,avgStopAtMessage,peakStopHour,aiRepliesSent,aiFrictionRatePct,groupExtractions,numbersChecked,limitHits';
        const rows = customers.map((c) => [
          csvCell(c.licenseKey),
          csvCell(c.customerName),
          csvCell(c.plan),
          c.messagesSent || 0,
          c.uniqueContactsCount || 0,
          c.distinctCountriesCount || 0,
          c.avgVariationsPerCampaign || 0,
          c.avgStopAtMessage || 0,
          csvCell(c.peakStopHour || ''),
          c.aiRepliesSent || 0,
          c.aiFrictionRatePct || 0,
          c.groupExtractionsCount || 0,
          c.numbersCheckedTotal || 0,
          (c.sessionLimitHits || 0) + (c.dailyLimitHits || 0),
        ].join(','));
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="whatsflow-telemetry.csv"',
          'Cache-Control': 'no-store',
          ...getCorsHeaders(req),
        });
        res.end([header, ...rows].join('\r\n'));
        return;
      }

      const match = pathname.match(/^\/api\/admin\/licenses\/([^/]+)\/(extend|revoke|reactivate|reset-hwid|limits|edit)$/);
      if (req.method === 'POST' && match) {
        const key = decodeURIComponent(match[1]).toUpperCase();
        const action = match[2];
        const body = await readJsonBody(req);

        let updated;
        if (action === 'extend') {
          const days = Math.min(MAX_EXPIRY_DAYS, Math.max(1, Math.floor(Number(body.days || 30) || 30)));
          updated = await store.update(key, (cur) => {
            const nowMs = Date.now();
            const curExpMs = new Date(cur.expiresAt).getTime();
            const safeCurMs = Number.isFinite(curExpMs) ? Math.min(curExpMs, nowMs + MAX_EXPIRY_DAYS * 86_400_000) : nowMs;
            const baseMs = Math.max(nowMs, safeCurMs);
            const nextMs = clampExpiresAtMs(baseMs + days * 86_400_000, nowMs);
            return {
              ...cur,
              expiresAt: new Date(nextMs).toISOString(),
              status: 'active',
            };
          });
        } else if (action === 'revoke') {
          updated = await store.update(key, (cur) => ({ ...cur, status: 'revoked' }));
        } else if (action === 'reactivate') {
          updated = await store.update(key, (cur) => ({ ...cur, status: 'active' }));
        } else if (action === 'reset-hwid') {
          updated = await store.update(key, (cur) => ({ ...cur, hwids: [] }));
        } else if (action === 'limits') {
          updated = await store.update(key, (cur) => {
            const curEnt = resolveEntitlements(cur);
            return {
              ...cur,
              maxSeats: body.maxSeats !== undefined ? Math.max(1, Number(body.maxSeats)) : cur.maxSeats,
              entitlements: {
                ...curEnt,
                maxSessions: body.maxSessions !== undefined ? Math.max(1, Number(body.maxSessions)) : curEnt.maxSessions,
                maxMessagesPerDay: body.maxMessagesPerDay !== undefined ? Math.max(1, Number(body.maxMessagesPerDay)) : curEnt.maxMessagesPerDay,
                allowAiAutoReply: body.allowAiAutoReply !== undefined ? Boolean(body.allowAiAutoReply) : curEnt.allowAiAutoReply,
                allowGroupSuite: body.allowGroupSuite !== undefined ? Boolean(body.allowGroupSuite) : curEnt.allowGroupSuite,
              },
            };
          });
        } else if (action === 'edit') {
          updated = await store.update(key, (cur) => {
            const curEnt = resolveEntitlements(cur);
            const nowMs = Date.now();
            const parsedExpMs = body.expiresAt ? new Date(body.expiresAt).getTime() : NaN;
            const clampedExpMs = clampExpiresAtMs(parsedExpMs, nowMs);
            const nextExpiresAt = clampedExpMs !== null ? new Date(clampedExpMs).toISOString() : cur.expiresAt;
            return {
              ...cur,
              customerName: body.customerName !== undefined ? String(body.customerName).slice(0, 120) : cur.customerName,
              customerEmail: body.customerEmail !== undefined ? String(body.customerEmail).slice(0, 160) : cur.customerEmail,
              plan: body.plan !== undefined ? String(body.plan).slice(0, 64) : cur.plan,
              status: body.status === 'active' || body.status === 'revoked' ? body.status : cur.status,
              expiresAt: nextExpiresAt,
              notes: body.notes !== undefined ? String(body.notes).slice(0, 500) : cur.notes,
              maxSeats: body.maxSeats !== undefined ? Math.max(1, Number(body.maxSeats)) : cur.maxSeats,
              entitlements: {
                ...curEnt,
                maxSessions: body.maxSessions !== undefined ? Math.max(1, Number(body.maxSessions)) : curEnt.maxSessions,
                maxMessagesPerDay: body.maxMessagesPerDay !== undefined ? Math.max(1, Number(body.maxMessagesPerDay)) : curEnt.maxMessagesPerDay,
                allowAiAutoReply: body.allowAiAutoReply !== undefined ? Boolean(body.allowAiAutoReply) : curEnt.allowAiAutoReply,
                allowGroupSuite: body.allowGroupSuite !== undefined ? Boolean(body.allowGroupSuite) : curEnt.allowGroupSuite,
                allowMultiSessionCampaign:
                  body.allowMultiSessionCampaign !== undefined
                    ? Boolean(body.allowMultiSessionCampaign)
                    : curEnt.allowMultiSessionCampaign,
                allowAutoReact: body.allowAutoReact !== undefined ? Boolean(body.allowAutoReact) : curEnt.allowAutoReact,
                allowReadReceipts:
                  body.allowReadReceipts !== undefined ? Boolean(body.allowReadReceipts) : curEnt.allowReadReceipts,
                allowMediaSteps: body.allowMediaSteps !== undefined ? Boolean(body.allowMediaSteps) : curEnt.allowMediaSteps,
                maxVariations:
                  body.maxVariations !== undefined
                    ? Math.min(50, Math.max(1, Math.floor(Number(body.maxVariations) || 1)))
                    : curEnt.maxVariations,
                maxFollowUpSteps:
                  body.maxFollowUpSteps !== undefined
                    ? Math.min(20, Math.max(0, Math.floor(Number(body.maxFollowUpSteps) || 0)))
                    : curEnt.maxFollowUpSteps,
              },
            };
          });
        }

        if (!updated) {
          return sendJson(res, 404, { success: false, error: 'License key not found.' }, req);
        }

        return sendJson(res, 200, {
          success: true,
          license: { ...updated, entitlements: resolveEntitlements(updated) },
        }, req);
      }
    }

    return sendJson(res, 404, { success: false, error: 'Not found' }, req);
  } catch (err) {
    console.error('[LicenseServer] Request error:', err);
    return sendJson(res, 500, { success: false, error: 'Internal server error' }, req);
  }
}

const server = http.createServer(handleRequest);

if (require.main === module) {
  if (!PRIVATE_KEY_PEM) {
    console.warn('[LicenseServer] WARNING: LICENSE_PRIVATE_KEY_B64 is not set. Run `npm run keygen` first.');
  }
  if (!ADMIN_SECRET) {
    console.warn('[LicenseServer] WARNING: ADMIN_API_SECRET is not set. Admin endpoints will reject all requests.');
  }
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[LicenseServer] Running on http://0.0.0.0:${PORT} (Admin UI: http://localhost:${PORT}${ADMIN_PATH})`);
  });
}

module.exports = { server, store, handleRequest, computeTelemetrySummary, getClientIp, parseTrustProxyHops, csvCell };
