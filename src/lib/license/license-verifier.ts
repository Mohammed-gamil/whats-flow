import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import axios from 'axios';
import { getHardwareId } from './hwid';
import { LICENSE_PUBLIC_KEY_PEM, DEFAULT_LICENSE_SERVER_URL, MASTER_LICENSE_KEY_HASH } from './public-key';
import { sanitizeExternalUrl } from '../safe-url';
import { assertSafeOutboundUrl, type ValidatedOutboundUrl } from '@/lib/outbound-url';

async function validateLicenseServerUrl(rawServerUrl?: string): Promise<{
  serverUrl: string;
  safe: ValidatedOutboundUrl;
}> {
  const candidate = (rawServerUrl || DEFAULT_LICENSE_SERVER_URL).trim().replace(/\/+$/, '');
  const safe = await assertSafeOutboundUrl(candidate, {
    allowLoopbackHttp: false,
    label: 'License Server URL',
  });
  return { serverUrl: candidate, safe };
}

const LEASE_MAX_CLOCK_DRIFT_MS = 5 * 60 * 1000;
const APP_SALT = 'wa-sales-agent-ed25519-vault-v1';

export function isMasterLicenseKey(key: string): boolean {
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

export interface LicenseEntitlements {
  maxSessions: number;
  maxMessagesPerDay: number;
  maxNumberCheckLimit?: number | null;
  allowDuplicateCheck?: boolean;
  allowAiAutoReply: boolean;
  allowHotLeadAlerts?: boolean;
  allowIntentRadar?: boolean | 'teaser';
  allowGroupSuite: boolean;
  allowMultiSessionCampaign?: boolean;
  allowAutoReact?: boolean;
  allowReadReceipts?: boolean;
  maxVariations?: number | null;
  maxFollowUpSteps?: number | null;
  maxFollowUps?: number | null;
  allowMediaSteps?: boolean;
}

export interface UpdateManifest {
  latestVersion: string;
  minRequiredVersion: string;
  downloadUrl: string;
  sha256: string;
  releaseNotes: string;
  updatedAt?: string;
}

export const DEFAULT_ENTITLEMENTS: LicenseEntitlements = {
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
};

const UNLIMITED_ENTITLEMENTS: LicenseEntitlements = {
  maxSessions: 50,
  maxMessagesPerDay: 50000,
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
};

function normalizeEntitlements(raw: any): LicenseEntitlements {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_ENTITLEMENTS };
  const clampNullableInt = (val: any, fallback: number | null, min: number, max: number): number | null => {
    if (val === null) return null;
    if (val === undefined) return fallback;
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  };
  const resolvedFollowUps = clampNullableInt(
    raw.maxFollowUpSteps !== undefined ? raw.maxFollowUpSteps : raw.maxFollowUps,
    null,
    0,
    20
  );
  const resolvedIntentRadar: boolean | 'teaser' =
    raw.allowIntentRadar === 'teaser' || typeof raw.allowIntentRadar === 'boolean'
      ? raw.allowIntentRadar
      : true;
  return {
    maxSessions: Math.max(1, Math.floor(Number(raw.maxSessions) || DEFAULT_ENTITLEMENTS.maxSessions)),
    maxMessagesPerDay: Math.max(1, Math.floor(Number(raw.maxMessagesPerDay) || DEFAULT_ENTITLEMENTS.maxMessagesPerDay)),
    maxNumberCheckLimit: clampNullableInt(raw.maxNumberCheckLimit, null, 1, 10000),
    allowDuplicateCheck: raw.allowDuplicateCheck !== undefined ? Boolean(raw.allowDuplicateCheck) : true,
    allowAiAutoReply: raw.allowAiAutoReply !== undefined ? Boolean(raw.allowAiAutoReply) : true,
    allowHotLeadAlerts: raw.allowHotLeadAlerts !== undefined ? Boolean(raw.allowHotLeadAlerts) : true,
    allowIntentRadar: resolvedIntentRadar,
    allowGroupSuite: raw.allowGroupSuite !== undefined ? Boolean(raw.allowGroupSuite) : true,
    allowMultiSessionCampaign:
      raw.allowMultiSessionCampaign !== undefined ? Boolean(raw.allowMultiSessionCampaign) : true,
    allowAutoReact: raw.allowAutoReact !== undefined ? Boolean(raw.allowAutoReact) : true,
    allowReadReceipts: raw.allowReadReceipts !== undefined ? Boolean(raw.allowReadReceipts) : true,
    maxVariations: clampNullableInt(raw.maxVariations, null, 1, 50),
    maxFollowUpSteps: resolvedFollowUps,
    maxFollowUps: resolvedFollowUps,
    allowMediaSteps: raw.allowMediaSteps !== undefined ? Boolean(raw.allowMediaSteps) : true,
  };
}

function getAppVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    const pkgPath = path.join(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg?.version) return String(pkg.version);
    }
  } catch { /* ignore */ }
  return '1.1.0';
}

export interface ServerUsagePayload {
  quotaDate: string;
  dailyUsed: number;
  maxMessagesPerDay: number;
  remainingToday: number;
  totalUsed: number;
}

export interface LicenseStatus {
  valid: boolean;
  code: string;
  error?: string;
  hwid: string;
  plan?: string;
  customerName?: string;
  expiresAt?: string;
  leaseExpiresAt?: string;
  daysRemaining?: number;
  serverTimeMs?: number;
  licenseKeyMasked?: string;
  serverUrl: string;
  entitlements?: LicenseEntitlements;
  usage?: ServerUsagePayload;
  hardStopReason?: string | null;
  update?: UpdateManifest;
  isMaster?: boolean;
}

interface StoredLicenseState {
  licenseKey: string;
  leaseToken: string;
  serverUrl: string;
  lastSeenServerTime: number;
  updatedAt: number;
  isMaster?: boolean;
  update?: UpdateManifest;
}

function base64UrlDecode(str: string): Buffer {
  let padded = str.replace(/-/g, '+').replace(/_/g, '/');
  while (padded.length % 4) padded += '=';
  return Buffer.from(padded, 'base64');
}

function deriveStorageKey(hwid: string): Buffer {
  return crypto.createHash('sha256').update(`${hwid}:${APP_SALT}`).digest();
}

function encryptData(obj: StoredLicenseState, hwid: string): Buffer {
  const key = deriveStorageKey(hwid);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(json), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

function decryptData(buf: Buffer, hwid: string): StoredLicenseState | null {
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

export function maskLicenseKey(key: string): string {
  if (!key) return '';
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 7)}••••-${trimmed.slice(-4)}`;
}

export function getLicenseDataDir(): string {
  if (process.env.LICENSE_DATA_DIR) return process.env.LICENSE_DATA_DIR;
  if (process.env.APPDATA) return path.join(process.env.APPDATA, 'Whats-Flow');
  return path.join(process.cwd(), '.license');
}

export function verifyLeaseToken(
  leaseToken: string,
  expectedHwid: string,
  publicKeyPem: string = LICENSE_PUBLIC_KEY_PEM,
  lastSeenServerTime: number = 0,
  nowMs: number = Date.now()
) {
  if (!leaseToken || typeof leaseToken !== 'string') {
    return { valid: false as const, code: 'NO_LEASE', error: 'No active license lease found.' };
  }
  const parts = leaseToken.split('.');
  if (parts.length !== 2) {
    return { valid: false as const, code: 'INVALID_LEASE', error: 'Malformed license lease.' };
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
    return { valid: false as const, code: 'TAMPERED_LEASE', error: 'License signature verification failed.' };
  }

  let payload: any;
  try {
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    return { valid: false as const, code: 'INVALID_LEASE', error: 'Corrupted license payload.' };
  }

  if (payload.hwid !== expectedHwid) {
    return { valid: false as const, code: 'HWID_MISMATCH', error: 'License is bound to a different PC.' };
  }

  const minAllowedNow = Math.max(lastSeenServerTime || 0, payload.serverTime || 0) - LEASE_MAX_CLOCK_DRIFT_MS;
  if (nowMs < minAllowedNow) {
    return { valid: false as const, code: 'CLOCK_ROLLBACK', error: 'System clock rollback detected. Connect to internet to re-sync.' };
  }

  const effectiveNow = Math.max(nowMs, lastSeenServerTime || 0, payload.serverTime || 0);

  if (!payload.licenseExpiresAt || effectiveNow >= payload.licenseExpiresAt) {
    return { valid: false as const, code: 'EXPIRED', error: 'Your monthly license has expired. Please renew.' };
  }

  if (!payload.exp || nowMs >= payload.exp) {
    return { valid: false as const, code: 'LEASE_EXPIRED', error: '24-hour offline lease expired. Re-verifying with server...' };
  }

  return {
    valid: true as const,
    code: 'ACTIVE',
    payload,
    daysRemaining: Math.max(0, Math.ceil((payload.licenseExpiresAt - effectiveNow) / 86_400_000)),
  };
}

function isDevBypassEnabled(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.LICENSE_DEV_BYPASS === 'true';
}

function getFilePath(): string {
  return path.join(getLicenseDataDir(), 'license.dat');
}

function readStored(): StoredLicenseState | null {
  const hwid = getHardwareId();
  const fp = getFilePath();
  try {
    if (!fs.existsSync(fp)) return null;
    const buf = fs.readFileSync(fp);
    return decryptData(buf, hwid);
  } catch {
    return null;
  }
}

function writeStored(state: StoredLicenseState): void {
  const hwid = getHardwareId();
  const dir = getLicenseDataDir();
  const fp = getFilePath();
  fs.mkdirSync(dir, { recursive: true });
  const encrypted = encryptData(state, hwid);
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, encrypted);
  fs.renameSync(tmp, fp);
}

export function clearStoredLicense(): void {
  try {
    const fp = getFilePath();
    if (fs.existsSync(fp)) fs.rmSync(fp, { force: true });
  } catch { /* ignore */ }
}

export function getLocalLicenseStatus(): LicenseStatus {
  const hwid = getHardwareId();
  if (isDevBypassEnabled()) {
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

  const stored = readStored();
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
      licenseKeyMasked: maskLicenseKey(stored.licenseKey),
      serverUrl: stored.serverUrl || DEFAULT_LICENSE_SERVER_URL,
      entitlements: { ...UNLIMITED_ENTITLEMENTS },
      update: stored.update,
      isMaster: true,
    };
  }

  const result = verifyLeaseToken(stored.leaseToken, hwid, LICENSE_PUBLIC_KEY_PEM, stored.lastSeenServerTime || 0);
  if (!result.valid) {
    return {
      valid: false,
      code: result.code,
      error: result.error,
      hwid,
      licenseKeyMasked: maskLicenseKey(stored.licenseKey),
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
    serverTimeMs: Math.max(stored.lastSeenServerTime || 0, Number(result.payload.serverTime || 0)),
    licenseKeyMasked: maskLicenseKey(stored.licenseKey),
    serverUrl: stored.serverUrl || DEFAULT_LICENSE_SERVER_URL,
    entitlements: normalizeEntitlements(result.payload.entitlements),
    usage: result.payload.usage,
    update: stored.update,
  };
}

export function getRawActiveCredentials(): {
  licenseKey: string;
  hwid: string;
  serverUrl: string;
  isMaster: boolean;
} | null {
  const stored = readStored();
  if (!stored?.licenseKey) return null;
  return {
    licenseKey: stored.licenseKey,
    hwid: getHardwareId(),
    serverUrl: (stored.serverUrl || DEFAULT_LICENSE_SERVER_URL).trim().replace(/\/+$/, ''),
    isMaster: Boolean(stored.isMaster && isMasterLicenseKey(stored.licenseKey)),
  };
}

export async function activateLicenseOnline(
  licenseKey: string,
  serverUrlOverride?: string,
  termsVersionAccepted?: string
): Promise<LicenseStatus> {
  const hwid = getHardwareId();
  const cleanKey = licenseKey.trim().toUpperCase();

  let serverUrl: string;
  let safe: ValidatedOutboundUrl;
  try {
    const validated = await validateLicenseServerUrl(serverUrlOverride);
    serverUrl = validated.serverUrl;
    safe = validated.safe;
  } catch (err: any) {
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
    writeStored({
      licenseKey: cleanKey,
      leaseToken: 'MASTER-LIFETIME',
      serverUrl,
      lastSeenServerTime: Date.now(),
      updatedAt: Date.now(),
      isMaster: true,
    });
    return getLocalLicenseStatus();
  }

  try {
    const res = await axios.post(
      `${serverUrl}/api/license/activate`,
      {
        licenseKey: cleanKey,
        hwid,
        deviceName: os.hostname(),
        appVersion: getAppVersion(),
        termsVersionAccepted: termsVersionAccepted || '',
      },
      {
        timeout: 10000,
        validateStatus: () => true,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
      }
    );

    if (res.status >= 400 || !res.data?.success || !res.data?.leaseToken) {
      return {
        valid: false,
        code: res.data?.code || 'ACTIVATION_FAILED',
        error: res.data?.error || 'License activation rejected.',
        hwid,
        serverUrl,
      };
    }

    const check = verifyLeaseToken(res.data.leaseToken, hwid, LICENSE_PUBLIC_KEY_PEM, res.data.serverTime || 0);
    if (!check.valid) {
      return { valid: false, code: check.code, error: check.error, hwid, serverUrl };
    }

    writeStored({
      licenseKey: cleanKey,
      leaseToken: res.data.leaseToken,
      serverUrl,
      lastSeenServerTime: res.data.serverTime || Date.now(),
      updatedAt: Date.now(),
      update: res.data.update || undefined,
    });

    return getLocalLicenseStatus();
  } catch (err: any) {
    return {
      valid: false,
      code: 'SERVER_UNREACHABLE',
      error: err?.message || 'Could not reach the license server.',
      hwid,
      serverUrl,
    };
  }
}

export async function refreshLicenseOnline(): Promise<LicenseStatus> {
  const hwid = getHardwareId();
  const stored = readStored();
  if (!stored?.licenseKey) {
    return getLocalLicenseStatus();
  }

  if (stored.isMaster && isMasterLicenseKey(stored.licenseKey)) {
    return getLocalLicenseStatus();
  }

  try {
    const { serverUrl, safe } = await validateLicenseServerUrl(stored.serverUrl);
    const res = await axios.post(
      `${serverUrl}/api/license/verify`,
      { licenseKey: stored.licenseKey, hwid, appVersion: getAppVersion() },
      {
        timeout: 10000,
        validateStatus: () => true,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
      }
    );

    if (res.status === 403 || res.status === 404) {
      writeStored({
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
        licenseKeyMasked: maskLicenseKey(stored.licenseKey),
        serverUrl,
      };
    }

    if (res.status === 200 && res.data?.success && res.data?.leaseToken) {
      const check = verifyLeaseToken(res.data.leaseToken, hwid, LICENSE_PUBLIC_KEY_PEM, res.data.serverTime || 0);
      if (check.valid) {
        writeStored({
          ...stored,
          leaseToken: res.data.leaseToken,
          lastSeenServerTime: Math.max(stored.lastSeenServerTime || 0, res.data.serverTime || Date.now()),
          updatedAt: Date.now(),
          update: res.data.update || stored.update,
        });
      }
    }
  } catch {
    // Offline fallback to cached 24h signed lease
  }

  return getLocalLicenseStatus();
}

export interface ServerSyncResponse {
  synced: boolean;
  offline: boolean;
  status: LicenseStatus;
  serverTimeMs: number;
  daysRemaining: number;
  expiresAt?: string;
  usage?: ServerUsagePayload;
  hardStopReason?: string | null;
}

/**
 * Syncs subscription days, entitlements, and batched usage_delta with the license server.
 */
export async function syncLicenseOnlineWithUsage(
  usageDelta: number = 0,
  batchId: string = ''
): Promise<ServerSyncResponse> {
  const local = getLocalLicenseStatus();
  if (isDevBypassEnabled()) {
    return {
      synced: true,
      offline: false,
      status: local,
      serverTimeMs: Date.now(),
      daysRemaining: local.daysRemaining ?? 30,
      expiresAt: local.expiresAt,
      hardStopReason: null,
    };
  }

  const hwid = getHardwareId();
  const stored = readStored();
  if (!stored?.licenseKey) {
    return {
      synced: false,
      offline: false,
      status: local,
      serverTimeMs: Date.now(),
      daysRemaining: 0,
      hardStopReason: local.code || 'UNACTIVATED',
    };
  }

  if (stored.isMaster && isMasterLicenseKey(stored.licenseKey)) {
    return {
      synced: true,
      offline: false,
      status: local,
      serverTimeMs: Date.now(),
      daysRemaining: 99999,
      expiresAt: local.expiresAt,
      hardStopReason: null,
    };
  }

  try {
    const { serverUrl, safe } = await validateLicenseServerUrl(stored.serverUrl);
    let res = await axios.post(
      `${serverUrl}/api/license/sync`,
      {
        licenseKey: stored.licenseKey,
        hwid,
        usageDelta: Math.max(0, Math.floor(Number(usageDelta) || 0)),
        batchId: String(batchId || '').trim(),
        appVersion: getAppVersion(),
      },
      {
        timeout: 10000,
        validateStatus: () => true,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
      }
    );

    // Fallback to /api/license/verify if deployed server does not yet expose /api/license/sync
    if (res.status === 404 && !res.data?.code) {
      res = await axios.post(
        `${serverUrl}/api/license/verify`,
        {
          licenseKey: stored.licenseKey,
          hwid,
          appVersion: getAppVersion(),
        },
        {
          timeout: 10000,
          validateStatus: () => true,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
    }

    const explicitRejectCodes = new Set([
      'INVALID_KEY',
      'REVOKED',
      'EXPIRED',
      'HWID_LIMIT_REACHED',
      'SUSPENDED',
    ]);
    const respCode = String(res.data?.code || '').toUpperCase();
    const isExplicitReject =
      res.status === 403 || (res.status === 404 && explicitRejectCodes.has(respCode));

    if (isExplicitReject) {
      const serverTime = Number(res.data?.serverTime || Date.now());
      writeStored({
        ...stored,
        leaseToken: '',
        lastSeenServerTime: Math.max(stored.lastSeenServerTime || 0, serverTime),
        updatedAt: Date.now(),
      });
      const revokedStatus: LicenseStatus = {
        valid: false,
        code: respCode || 'REVOKED',
        error: res.data?.error || 'License is no longer valid.',
        hwid,
        licenseKeyMasked: maskLicenseKey(stored.licenseKey),
        serverUrl,
        daysRemaining: 0,
        serverTimeMs: serverTime,
        hardStopReason: res.data?.hardStopReason || respCode || 'REVOKED',
      };
      return {
        synced: true,
        offline: false,
        status: revokedStatus,
        serverTimeMs: serverTime,
        daysRemaining: 0,
        hardStopReason: revokedStatus.hardStopReason,
      };
    }

    if (res.status === 200 && res.data?.success && res.data?.leaseToken) {
      const serverTime = Number(res.data.serverTime || Date.now());
      const check = verifyLeaseToken(res.data.leaseToken, hwid, LICENSE_PUBLIC_KEY_PEM, serverTime, serverTime);
      if (check.valid) {
        writeStored({
          ...stored,
          leaseToken: res.data.leaseToken,
          lastSeenServerTime: Math.max(stored.lastSeenServerTime || 0, serverTime),
          updatedAt: Date.now(),
          update: res.data.update || stored.update,
        });
      }
      const nextStatus = getLocalLicenseStatus();
      const usage: ServerUsagePayload | undefined = res.data.usage;
      const rawDays =
        typeof res.data.daysRemaining === 'number'
          ? res.data.daysRemaining
          : typeof res.data.license?.daysRemaining === 'number'
          ? res.data.license.daysRemaining
          : nextStatus.daysRemaining ?? 0;
      const daysRemaining = Math.max(0, rawDays);
      const expiresAt = res.data.expiresAt || res.data.license?.expiresAt || nextStatus.expiresAt;
      const hardStopReason = res.data.hardStopReason ?? (daysRemaining <= 0 ? 'EXPIRED' : null);

      return {
        synced: true,
        offline: false,
        status: {
          ...nextStatus,
          daysRemaining,
          expiresAt,
          serverTimeMs: serverTime,
          usage: usage || nextStatus.usage,
          hardStopReason,
        },
        serverTimeMs: serverTime,
        daysRemaining,
        expiresAt,
        usage,
        hardStopReason,
      };
    }
  } catch {
    // Offline fallback: preserve local pending delta & cached lease
  }

  return {
    synced: false,
    offline: true,
    status: local,
    serverTimeMs: Math.max(Date.now(), stored.lastSeenServerTime || 0),
    daysRemaining: local.daysRemaining ?? 0,
    expiresAt: local.expiresAt,
    usage: local.usage,
    hardStopReason: local.valid ? null : local.code,
  };
}

export function buildCheckoutUrl(opts: { renew: boolean; plan?: string }): string {
  const creds = getRawActiveCredentials();
  const allowLocalHttp = process.env.NODE_ENV !== 'production';
  const safeServerUrl =
    sanitizeExternalUrl(creds?.serverUrl, { allowLocalHttp }) ||
    sanitizeExternalUrl(DEFAULT_LICENSE_SERVER_URL, { allowLocalHttp });
  if (!safeServerUrl) {
    return '';
  }
  const serverUrl = safeServerUrl.replace(/\/+$/, '');
  const hwid = getHardwareId();
  const params = new URLSearchParams();
  params.set('hwid', hwid);
  if (opts?.renew && creds?.licenseKey && !creds.isMaster) {
    params.set('licenseKey', creds.licenseKey);
  }
  if (opts?.plan) {
    params.set('plan', opts.plan);
  }
  return `${serverUrl}/checkout?${params.toString()}`;
}

export async function startTrialOnline(
  details: { customerName?: string; customerPhone?: string; customerEmail?: string },
  termsVersionAccepted?: string
): Promise<LicenseStatus> {
  const hwid = getHardwareId();
  let serverUrl: string;
  let safe: ValidatedOutboundUrl;
  try {
    const validated = await validateLicenseServerUrl(DEFAULT_LICENSE_SERVER_URL);
    serverUrl = validated.serverUrl;
    safe = validated.safe;
  } catch (err: any) {
    return {
      valid: false,
      code: 'INVALID_SERVER_URL',
      error: err?.message || 'Invalid license server URL.',
      hwid,
      serverUrl: '',
    };
  }

  try {
    const res = await axios.post(
      `${serverUrl}/api/license/start-trial`,
      {
        hwid,
        deviceName: os.hostname(),
        appVersion: getAppVersion(),
        termsVersionAccepted: termsVersionAccepted || '',
        customerName: details?.customerName || '',
        customerPhone: details?.customerPhone || '',
        customerEmail: details?.customerEmail || '',
      },
      {
        timeout: 10000,
        validateStatus: () => true,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
      }
    );

    if (res.status >= 400 || !res.data?.success || !res.data?.leaseToken || !res.data?.licenseKey) {
      return {
        valid: false,
        code: res.data?.code || 'TRIAL_FAILED',
        error: res.data?.error || 'Could not start free trial on this PC.',
        hwid,
        serverUrl,
      };
    }

    const check = verifyLeaseToken(res.data.leaseToken, hwid, LICENSE_PUBLIC_KEY_PEM, res.data.serverTime || 0);
    if (!check.valid) {
      return { valid: false, code: check.code, error: check.error, hwid, serverUrl };
    }

    writeStored({
      licenseKey: String(res.data.licenseKey).trim().toUpperCase(),
      leaseToken: res.data.leaseToken,
      serverUrl,
      lastSeenServerTime: res.data.serverTime || Date.now(),
      updatedAt: Date.now(),
      update: res.data.update || undefined,
    });

    return getLocalLicenseStatus();
  } catch (err: any) {
    return {
      valid: false,
      code: 'SERVER_UNREACHABLE',
      error: err?.message || 'Could not reach the license server.',
      hwid,
      serverUrl,
    };
  }
}

export async function deactivateLicenseOnline(): Promise<LicenseStatus> {
  const hwid = getHardwareId();
  const stored = readStored();
  if (stored?.licenseKey && !stored.isMaster) {
    try {
      const { serverUrl, safe } = await validateLicenseServerUrl(stored.serverUrl);
      await axios.post(
        `${serverUrl}/api/license/deactivate`,
        { licenseKey: stored.licenseKey, hwid },
        {
          timeout: 6000,
          validateStatus: () => true,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
    } catch { /* ignore remote network error on deactivate */ }
  }
  clearStoredLicense();
  return getLocalLicenseStatus();
}
