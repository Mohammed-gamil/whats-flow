const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const os = require('os');
const { getHardwareId } = require('./hwid');
const { LICENSE_PUBLIC_KEY_PEM, DEFAULT_LICENSE_SERVER_URL, MASTER_LICENSE_KEY_HASH } = require('./public-key');
const { assertSafeOutboundUrl, createPinnedLookup } = require('./outbound-url');

const LEASE_MAX_CLOCK_DRIFT_MS = 5 * 60 * 1000; // 5 min tolerance
const APP_SALT = 'wa-sales-agent-ed25519-vault-v1';

const DEFAULT_ENTITLEMENTS = {
  maxSessions: 3,
  maxMessagesPerDay: 500,
  allowAiAutoReply: true,
  allowGroupSuite: true,
};

const UNLIMITED_ENTITLEMENTS = {
  maxSessions: 50,
  maxMessagesPerDay: 50000,
  allowAiAutoReply: true,
  allowGroupSuite: true,
};

function normalizeEntitlements(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_ENTITLEMENTS };
  return {
    maxSessions: Math.max(1, Math.floor(Number(raw.maxSessions) || DEFAULT_ENTITLEMENTS.maxSessions)),
    maxMessagesPerDay: Math.max(1, Math.floor(Number(raw.maxMessagesPerDay) || DEFAULT_ENTITLEMENTS.maxMessagesPerDay)),
    allowAiAutoReply: raw.allowAiAutoReply !== undefined ? Boolean(raw.allowAiAutoReply) : true,
    allowGroupSuite: raw.allowGroupSuite !== undefined ? Boolean(raw.allowGroupSuite) : true,
  };
}

function isMasterLicenseKey(key) {
  if (!key || typeof key !== 'string' || !MASTER_LICENSE_KEY_HASH) return false;
  const clean = key.trim().toUpperCase();
  if (!clean) return false;
  const digest = crypto.createHash('sha256').update(clean).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(MASTER_LICENSE_KEY_HASH, 'hex'));
  } catch {
    return false;
  }
}

function base64UrlDecode(str) {
  let padded = str.replace(/-/g, '+').replace(/_/g, '/');
  while (padded.length % 4) padded += '=';
  return Buffer.from(padded, 'base64');
}

function deriveStorageKey(hwid) {
  return crypto.createHash('sha256').update(`${hwid}:${APP_SALT}`).digest();
}

function encryptData(obj, hwid) {
  const key = deriveStorageKey(hwid);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(json), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

function decryptData(buf, hwid) {
  if (!buf || buf.length < 29) return null;
  const key = deriveStorageKey(hwid);
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

function verifyLeaseToken(leaseToken, expectedHwid, publicKeyPem = LICENSE_PUBLIC_KEY_PEM, lastSeenServerTime = 0) {
  if (!leaseToken || typeof leaseToken !== 'string') {
    return { valid: false, code: 'NO_LEASE', error: 'No active license lease found.' };
  }
  const parts = leaseToken.split('.');
  if (parts.length !== 2) {
    return { valid: false, code: 'INVALID_LEASE', error: 'Malformed license lease.' };
  }
  const [payloadB64, sigB64] = parts;

  let sigOk = false;
  try {
    const sigBuf = base64UrlDecode(sigB64);
    sigOk = crypto.verify(null, Buffer.from(payloadB64, 'utf8'), publicKeyPem, sigBuf);
  } catch {
    sigOk = false;
  }

  if (!sigOk) {
    return { valid: false, code: 'TAMPERED_LEASE', error: 'License signature verification failed.' };
  }

  let payload;
  try {
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    return { valid: false, code: 'INVALID_LEASE', error: 'Corrupted license payload.' };
  }

  if (payload.hwid !== expectedHwid) {
    return { valid: false, code: 'HWID_MISMATCH', error: 'License is bound to a different PC.' };
  }

  const now = Date.now();
  const minAllowedNow = Math.max(lastSeenServerTime || 0, payload.serverTime || 0) - LEASE_MAX_CLOCK_DRIFT_MS;
  if (now < minAllowedNow) {
    return { valid: false, code: 'CLOCK_ROLLBACK', error: 'System clock rollback detected. Connect to internet to re-sync.' };
  }

  if (!payload.licenseExpiresAt || now >= payload.licenseExpiresAt) {
    return { valid: false, code: 'EXPIRED', error: 'Your monthly license has expired. Please renew.' };
  }

  if (!payload.exp || now >= payload.exp) {
    return { valid: false, code: 'LEASE_EXPIRED', error: '24-hour offline lease expired. Re-verifying with server...' };
  }

  return {
    valid: true,
    code: 'ACTIVE',
    payload,
    daysRemaining: Math.max(0, Math.ceil((payload.licenseExpiresAt - now) / 86_400_000)),
  };
}

async function postJson(targetUrl, bodyObj, timeoutMs = 10000) {
  const safe = await assertSafeOutboundUrl(targetUrl, {
    allowLoopbackHttp: false,
    label: 'License Server URL',
  });
  return new Promise((resolve, reject) => {
    const parsed = safe.url;
    const lib = parsed.protocol === 'https:' ? https : http;
    const payload = JSON.stringify(bodyObj);

    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'POST',
        lookup: createPinnedLookup(safe.pinnedAddress, safe.pinnedFamily),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        timeout: timeoutMs,
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c.toString('utf8'); });
        res.on('end', () => {
          try {
            const json = JSON.parse(raw || '{}');
            resolve({ statusCode: res.statusCode || 500, data: json });
          } catch {
            reject(new Error(`Invalid JSON response from license server (${res.statusCode})`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('License server connection timed out.'));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function maskKey(key) {
  if (!key) return '';
  const trimmed = String(key).trim();
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 7)}••••-${trimmed.slice(-4)}`;
}

class LicenseManager {
  constructor(dataDir, publicKeyPem = LICENSE_PUBLIC_KEY_PEM) {
    this.dataDir = dataDir || process.env.LICENSE_DATA_DIR || process.cwd();
    this.filePath = path.join(this.dataDir, 'license.dat');
    this.publicKeyPem = publicKeyPem;
  }

  isDevBypassEnabled() {
    return process.env.NODE_ENV !== 'production' && process.env.LICENSE_DEV_BYPASS === 'true';
  }

  readStored() {
    const hwid = getHardwareId();
    try {
      if (!fs.existsSync(this.filePath)) return null;
      const buf = fs.readFileSync(this.filePath);
      return decryptData(buf, hwid);
    } catch {
      return null;
    }
  }

  writeStored(state) {
    const hwid = getHardwareId();
    fs.mkdirSync(this.dataDir, { recursive: true });
    const encrypted = encryptData(state, hwid);
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, encrypted);
    fs.renameSync(tmp, this.filePath);
  }

  clearStored() {
    try {
      if (fs.existsSync(this.filePath)) fs.rmSync(this.filePath, { force: true });
    } catch { /* ignore */ }
  }

  getStatus() {
    const hwid = getHardwareId();
    if (this.isDevBypassEnabled()) {
      return {
        valid: true,
        code: 'DEV_BYPASS',
        hwid,
        plan: 'developer',
        customerName: 'Developer Mode',
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        daysRemaining: 30,
        licenseKeyMasked: 'DEV-BYPASS',
        serverUrl: DEFAULT_LICENSE_SERVER_URL,
        entitlements: { ...UNLIMITED_ENTITLEMENTS },
      };
    }

    const stored = this.readStored();
    if (!stored) {
      return {
        valid: false,
        code: 'UNACTIVATED',
        error: 'Please enter your monthly license key to activate this PC.',
        hwid,
        serverUrl: DEFAULT_LICENSE_SERVER_URL,
      };
    }

    if (stored.isMaster && isMasterLicenseKey(stored.licenseKey)) {
      return {
        valid: true,
        code: 'ACTIVE',
        hwid,
        plan: 'lifetime-master',
        customerName: 'Owner (Lifetime)',
        expiresAt: '2099-12-31T23:59:59.000Z',
        daysRemaining: 99999,
        licenseKeyMasked: maskKey(stored.licenseKey),
        serverUrl: stored.serverUrl || DEFAULT_LICENSE_SERVER_URL,
        entitlements: { ...UNLIMITED_ENTITLEMENTS },
        update: stored.update,
      };
    }

    const result = verifyLeaseToken(
      stored.leaseToken,
      hwid,
      this.publicKeyPem,
      stored.lastSeenServerTime || 0
    );

    if (!result.valid) {
      return {
        valid: false,
        code: result.code,
        error: result.error,
        hwid,
        licenseKeyMasked: maskKey(stored.licenseKey),
        serverUrl: stored.serverUrl || DEFAULT_LICENSE_SERVER_URL,
        update: stored.update,
      };
    }

    return {
      valid: true,
      code: 'ACTIVE',
      hwid,
      plan: result.payload.plan,
      customerName: result.payload.customerName,
      expiresAt: new Date(result.payload.licenseExpiresAt).toISOString(),
      leaseExpiresAt: new Date(result.payload.exp).toISOString(),
      daysRemaining: result.daysRemaining,
      licenseKeyMasked: maskKey(stored.licenseKey),
      serverUrl: stored.serverUrl || DEFAULT_LICENSE_SERVER_URL,
      entitlements: normalizeEntitlements(result.payload.entitlements),
      update: stored.update,
    };
  }

  async activate(licenseKey, serverUrlOverride, appVersion = '', termsVersionAccepted = '') {
    const hwid = getHardwareId();
    const cleanKey = String(licenseKey || '').trim().toUpperCase();
    const serverUrl = (serverUrlOverride || DEFAULT_LICENSE_SERVER_URL).trim().replace(/\/+$/, '');

    try {
      await assertSafeOutboundUrl(serverUrl, {
        allowLoopbackHttp: false,
        label: 'License Server URL',
      });
    } catch (err) {
      return {
        valid: false,
        code: 'INVALID_SERVER_URL',
        error: err?.message || 'Invalid license server URL.',
        hwid,
        serverUrl: '',
      };
    }

    if (!cleanKey) {
      return { valid: false, code: 'BAD_REQUEST', error: 'License key is required.', hwid, serverUrl };
    }

    if (isMasterLicenseKey(cleanKey)) {
      this.writeStored({
        licenseKey: cleanKey,
        leaseToken: 'MASTER-LIFETIME',
        serverUrl,
        lastSeenServerTime: Date.now(),
        updatedAt: Date.now(),
        isMaster: true,
      });
      return this.getStatus();
    }

    const res = await postJson(`${serverUrl}/api/license/activate`, {
      licenseKey: cleanKey,
      hwid,
      deviceName: os.hostname(),
      appVersion,
      termsVersionAccepted,
    });

    if (res.statusCode >= 400 || !res.data?.success || !res.data?.leaseToken) {
      return {
        valid: false,
        code: res.data?.code || 'ACTIVATION_FAILED',
        error: res.data?.error || 'License activation rejected.',
        hwid,
        serverUrl,
      };
    }

    const check = verifyLeaseToken(res.data.leaseToken, hwid, this.publicKeyPem, res.data.serverTime || 0);
    if (!check.valid) {
      return { valid: false, code: check.code, error: check.error, hwid, serverUrl };
    }

    this.writeStored({
      licenseKey: cleanKey,
      leaseToken: res.data.leaseToken,
      serverUrl,
      lastSeenServerTime: res.data.serverTime || Date.now(),
      updatedAt: Date.now(),
      update: res.data.update || undefined,
    });

    return this.getStatus();
  }

  async verifyOnline(appVersion = '') {
    const hwid = getHardwareId();
    const stored = this.readStored();
    if (!stored || !stored.licenseKey) {
      return this.getStatus();
    }

    if (stored.isMaster && isMasterLicenseKey(stored.licenseKey)) {
      return this.getStatus();
    }

    const serverUrl = (stored.serverUrl || DEFAULT_LICENSE_SERVER_URL).trim().replace(/\/+$/, '');
    try {
      const res = await postJson(`${serverUrl}/api/license/verify`, {
        licenseKey: stored.licenseKey,
        hwid,
        appVersion,
      });

      if (res.statusCode === 403 || res.statusCode === 404) {
        // Authoritative rejection (revoked, expired, or HWID reset)
        this.writeStored({
          ...stored,
          leaseToken: '',
          lastSeenServerTime: Date.now(),
          updatedAt: Date.now(),
        });
        return {
          valid: false,
          code: res.data?.code || 'REVOKED',
          error: res.data?.error || 'License is no longer valid.',
          hwid,
          licenseKeyMasked: maskKey(stored.licenseKey),
          serverUrl,
        };
      }

      if (res.statusCode === 200 && res.data?.success && res.data?.leaseToken) {
        const check = verifyLeaseToken(res.data.leaseToken, hwid, this.publicKeyPem, res.data.serverTime || 0);
        if (check.valid) {
          this.writeStored({
            ...stored,
            leaseToken: res.data.leaseToken,
            lastSeenServerTime: Math.max(stored.lastSeenServerTime || 0, res.data.serverTime || Date.now()),
            updatedAt: Date.now(),
            update: res.data.update || stored.update,
          });
        }
      }
    } catch {
      // Offline — fall back to existing 24h signed lease verification
    }

    return this.getStatus();
  }

  async deactivate() {
    const hwid = getHardwareId();
    const stored = this.readStored();
    if (stored?.licenseKey && !stored.isMaster) {
      const serverUrl = (stored.serverUrl || DEFAULT_LICENSE_SERVER_URL).trim().replace(/\/+$/, '');
      try {
        await postJson(`${serverUrl}/api/license/deactivate`, {
          licenseKey: stored.licenseKey,
          hwid,
        });
      } catch { /* best-effort remote unbind */ }
    }
    this.clearStored();
    return this.getStatus();
  }
}

module.exports = {
  LicenseManager,
  verifyLeaseToken,
  encryptData,
  decryptData,
};
