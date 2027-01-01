const fs = require('fs');
const path = require('path');
const {
  PLAN_DEFAULTS,
  getPlanPricing,
  generateLicenseKey,
  generateOrderId,
} = require('./crypto');

const LICENSES_KEY = 'licenses.json';
const RELEASES_KEY = 'releases.json';
const TELEMETRY_KEY = 'telemetry.json';
const ORDERS_KEY = 'orders.json';
const TRIALS_KEY = 'trials.json';

const VALID_ORDER_PROVIDERS = new Set([
  'manual_instapay',
  'manual_vf_cash',
  'lemonsqueezy',
  'local_webhook',
]);

const DEFAULT_RELEASES = {
  latestVersion: '1.1.0',
  minRequiredVersion: '1.0.0',
  downloadUrl: '',
  sha256: '',
  releaseNotes: 'Initial commercial release.',
  updatedAt: new Date(0).toISOString(),
};

const NUMERIC_COUNTERS = [
  'campaignsStarted',
  'campaignsCompleted',
  'campaignsPaused',
  'campaignsStopped',
  'variationsSum',
  'spintaxCampaigns',
  'imageCampaigns',
  'scheduledCampaigns',
  'stopAtIndexSum',
  'stopEventsCount',
  'messagesSent',
  'messagesFailed',
  'messagesSkippedDnc',
  'uniqueContactsCount',
  'aiRepliesSent',
  'aiFaqHits',
  'aiTokensTotal',
  'aiNegativeSentiments',
  'aiOptOuts',
  'aiHandoverRequests',
  'aiManualTakeovers',
  'aiErrorFallbacks',
  'groupExtractionsCount',
  'groupMembersExtractedTotal',
  'groupJoinsCount',
  'groupCreationsCount',
  'groupMemberAddsCount',
  'numberChecksCount',
  'numbersCheckedTotal',
  'numbersInvalidTotal',
  'sessionsCreatedCount',
  'sessionDisconnectsCount',
  'sessionLimitHits',
  'dailyLimitHits',
  'csvImportsCount',
  'csvReportExportsCount',
  'leadsExportsCount',
  'inboxManualRepliesCount',
  'dncManualAddsCount',
  'appLaunchesCount',
];

const MAP_FIELDS = [
  'countries',
  'stopPctBuckets',
  'stopHourHistogram',
  'stopReasons',
  'aiProviders',
  'tabVisits',
];

function emptyTelemetryBucket() {
  const b = { updatedAt: new Date().toISOString() };
  for (const k of NUMERIC_COUNTERS) b[k] = 0;
  for (const m of MAP_FIELDS) b[m] = {};
  return b;
}

function safeAddPositiveInt(cur, delta, maxDelta = 1_000_000) {
  const n = Math.floor(Number(delta) || 0);
  if (n <= 0 || n > maxDelta) return cur;
  return cur + n;
}

function mergeSafeMap(target, incoming, keyPattern) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return;
  for (const [rawKey, rawVal] of Object.entries(incoming)) {
    const cleanKey = String(rawKey).trim().slice(0, 32);
    if (!keyPattern.test(cleanKey)) continue;
    const n = Math.floor(Number(rawVal) || 0);
    if (n > 0 && n <= 1_000_000) {
      target[cleanKey] = (target[cleanKey] || 0) + n;
    }
  }
}

function applyDelta(bucket, payload) {
  if (!payload || typeof payload !== 'object') return bucket;
  for (const k of NUMERIC_COUNTERS) {
    bucket[k] = safeAddPositiveInt(bucket[k] || 0, payload[k]);
  }
  mergeSafeMap(bucket.countries, payload.countries, /^[A-Z0-9/_-]{2,12}$/);
  mergeSafeMap(bucket.stopPctBuckets, payload.stopPctBuckets, /^(0-25|26-50|51-75|76-99|100)$/);
  mergeSafeMap(bucket.stopHourHistogram, payload.stopHourHistogram, /^([01]?\d|2[0-3])$/);
  mergeSafeMap(bucket.stopReasons, payload.stopReasons, /^[a-z0-9_]{2,32}$/);
  mergeSafeMap(bucket.aiProviders, payload.aiProviders, /^[a-z0-9_-]{2,24}$/);
  mergeSafeMap(bucket.tabVisits, payload.tabVisits, /^[a-z0-9_-]{2,24}$/);
  bucket.updatedAt = new Date().toISOString();
  return bucket;
}

class LicenseStore {
  constructor(dataDir) {
    this.dataDir = dataDir || path.join(__dirname, 'data');
    this.filePath = path.join(this.dataDir, LICENSES_KEY);
    this._lock = Promise.resolve();
    if (!this._useBlob()) {
      fs.mkdirSync(this.dataDir, { recursive: true });
      if (!fs.existsSync(this.filePath)) {
        this._writeLocalFile(LICENSES_KEY, { licenses: {} });
      }
    }
  }

  _withLock(fn) {
    const run = this._lock.then(() => fn());
    this._lock = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  _useBlob() {
    return Boolean(process.env.BLOB_READ_WRITE_TOKEN && process.env.BLOB_READ_WRITE_TOKEN.trim());
  }

  _readLocalFile(filename, fallback) {
    try {
      const fp = path.join(this.dataDir, filename);
      if (!fs.existsSync(fp)) return fallback;
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  _writeLocalFile(filename, data) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const fp = path.join(this.dataDir, filename);
    const tmpPath = `${fp}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, fp);
  }

  async _readJson(blobKey, fallback) {
    if (!this._useBlob()) {
      const fp = path.join(this.dataDir, blobKey);
      if (!fs.existsSync(fp)) return fallback;
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    }
    const { get } = require('@vercel/blob');
    let result;
    try {
      result = await get(blobKey, { access: 'private', useCache: false });
    } catch (err) {
      const code = String(err?.code || err?.name || '');
      const status = Number(err?.status || err?.statusCode || 0);
      if (status === 404 || code === 'BlobNotFoundError' || code === 'not_found' || code === 'ENOENT') {
        return fallback;
      }
      throw err;
    }
    if (!result || result.statusCode === 404) {
      return fallback;
    }
    if (result.statusCode !== 200 || !result.stream) {
      throw new Error(`Unexpected Blob read status ${result.statusCode} for ${blobKey}`);
    }
    const raw = await new Response(result.stream).text();
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  }

  async _writeJson(blobKey, data) {
    if (!this._useBlob()) {
      this._writeLocalFile(blobKey, data);
      return;
    }
    const { put } = require('@vercel/blob');
    await put(blobKey, JSON.stringify(data, null, 2), {
      access: 'private',
      allowOverwrite: true,
      addRandomSuffix: false,
      contentType: 'application/json',
    });
  }

  async _readAll() {
    const parsed = await this._readJson(LICENSES_KEY, { licenses: {} });
    return parsed && parsed.licenses ? parsed : { licenses: {} };
  }

  async _writeAll(data) {
    await this._writeJson(LICENSES_KEY, data);
  }

  async list() {
    const db = await this._readAll();
    return Object.values(db.licenses).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async get(key) {
    if (!key) return null;
    const normalized = String(key).trim().toUpperCase();
    const db = await this._readAll();
    return db.licenses[normalized] || null;
  }

  async _createUnlocked(record) {
    const db = await this._readAll();
    const normalized = String(record.key).trim().toUpperCase();
    db.licenses[normalized] = { ...record, key: normalized };
    await this._writeAll(db);
    return db.licenses[normalized];
  }

  async create(record) {
    return this._withLock(() => this._createUnlocked(record));
  }

  async _updateUnlocked(key, updater) {
    const db = await this._readAll();
    const normalized = String(key).trim().toUpperCase();
    const existing = db.licenses[normalized];
    if (!existing) return null;
    const next = typeof updater === 'function' ? updater(existing) : { ...existing, ...updater };
    next.updatedAt = new Date().toISOString();
    db.licenses[normalized] = next;
    await this._writeAll(db);
    return next;
  }

  async update(key, updater) {
    return this._withLock(() => this._updateUnlocked(key, updater));
  }

  async delete(key) {
    return this._withLock(async () => {
      const db = await this._readAll();
      const normalized = String(key).trim().toUpperCase();
      if (!db.licenses[normalized]) return false;
      delete db.licenses[normalized];
      await this._writeAll(db);
      return true;
    });
  }

  /**
   * Atomically reads, validates status/expiry/seat limits, deduplicates HWIDs,
   * and binds or refreshes the seat inside a single _withLock() critical section.
   */
  async validateAndBindSeat(
    key,
    hwid,
    {
      bindIfAvailable = false,
      deviceName = '',
      appVersion = '',
      termsVersionAccepted = '',
      nowMs,
      usageDelta = 0,
      batchId = '',
      resolveEntitlementsFn = null,
    } = {}
  ) {
    return this._withLock(async () => {
      const normalized = String(key || '').trim().toUpperCase();
      if (!normalized) {
        return { ok: false, status: 403, code: 'INVALID_KEY', error: 'License key not found.' };
      }

      const db = await this._readAll();
      const record = db.licenses[normalized] || null;
      if (!record) {
        return { ok: false, status: 403, code: 'INVALID_KEY', error: 'License key not found.' };
      }
      if (record.status !== 'active') {
        return { ok: false, status: 403, code: 'REVOKED', error: 'This license has been revoked or suspended.' };
      }

      const effectiveNowMs = nowMs !== undefined ? nowMs : Date.now();
      const expiresMs = new Date(record.expiresAt).getTime();
      if (!Number.isFinite(expiresMs) || effectiveNowMs >= expiresMs) {
        return { ok: false, status: 403, code: 'EXPIRED', error: 'Monthly license has expired. Please renew.' };
      }

      const hwids = Array.isArray(record.hwids) ? record.hwids : [];
      const existingSeat = hwids.find((entry) => entry && entry.hwid === hwid);
      const nowIso = new Date(effectiveNowMs).toISOString();

      let nextHwids;
      if (!existingSeat) {
        if (!bindIfAvailable) {
          return {
            ok: false,
            status: 403,
            code: 'HWID_MISMATCH',
            error: 'This license is not activated on this PC.',
          };
        }
        const maxSeats = record.maxSeats || 1;
        if (hwids.length >= maxSeats) {
          return {
            ok: false,
            status: 403,
            code: 'DEVICE_LIMIT_REACHED',
            error: `License already bound to ${hwids.length}/${maxSeats} PC(s). Deactivate the old PC or contact support for a HWID reset.`,
          };
        }
        nextHwids = [
          ...hwids,
          {
            hwid,
            deviceName: deviceName || 'Windows PC',
            appVersion: appVersion || '',
            boundAt: nowIso,
            lastSeenAt: nowIso,
          },
        ];
      } else {
        let seen = false;
        nextHwids = [];
        for (const entry of hwids) {
          if (entry && entry.hwid === hwid) {
            if (!seen) {
              seen = true;
              nextHwids.push({
                ...entry,
                lastSeenAt: nowIso,
                ...(appVersion ? { appVersion } : {}),
              });
            }
          } else if (entry) {
            nextHwids.push(entry);
          }
        }
      }

      let next = {
        ...record,
        hwids: nextHwids,
        ...(termsVersionAccepted
          ? { termsVersionAccepted, termsAcceptedAt: record.termsAcceptedAt || nowIso }
          : {}),
        lastVerifiedAt: nowIso,
        updatedAt: nowIso,
      };

      const cleanDelta = Math.max(0, Math.min(100_000, Math.floor(Number(usageDelta) || 0)));
      const cleanBatchId = String(batchId || '').trim().slice(0, 128);
      if (cleanDelta > 0) {
        const today = new Date(effectiveNowMs).toISOString().slice(0, 10);
        const curUsage = next.usage && typeof next.usage === 'object' ? next.usage : {};
        const seenBatches = Array.isArray(curUsage.processedBatchIds) ? [...curUsage.processedBatchIds] : [];
        const baseDaily =
          curUsage.quotaDate === today ? Math.max(0, Math.floor(Number(curUsage.dailyUsed) || 0)) : 0;
        const baseTotal = Math.max(0, Math.floor(Number(curUsage.totalUsed) || 0));
        if (!cleanBatchId || !seenBatches.includes(cleanBatchId)) {
          if (cleanBatchId) seenBatches.push(cleanBatchId);
          next = {
            ...next,
            usage: {
              quotaDate: today,
              dailyUsed: baseDaily + cleanDelta,
              totalUsed: baseTotal + cleanDelta,
              processedBatchIds: seenBatches.slice(-50),
            },
          };
        } else {
          next = {
            ...next,
            usage: {
              quotaDate: today,
              dailyUsed: baseDaily,
              totalUsed: baseTotal,
              processedBatchIds: seenBatches.slice(-50),
            },
          };
        }
      }

      db.licenses[normalized] = next;
      await this._writeAll(db);
      const entitlements = typeof resolveEntitlementsFn === 'function' ? resolveEntitlementsFn(next) : next.entitlements;
      const usage = this.computeUsageSnapshot(next, entitlements, effectiveNowMs);
      return { ok: true, record: next, usage };
    });
  }

  /**
   * Computes normalized UTC daily & total usage snapshot for a license record.
   */
  computeUsageSnapshot(record, entitlements, nowMs = Date.now()) {
    const today = new Date(nowMs).toISOString().slice(0, 10);
    const rawUsage = record?.usage && typeof record.usage === 'object' ? record.usage : {};
    const sameDay = rawUsage.quotaDate === today;
    const dailyUsed = sameDay ? Math.max(0, Math.floor(Number(rawUsage.dailyUsed) || 0)) : 0;
    const totalUsed = Math.max(0, Math.floor(Number(rawUsage.totalUsed) || 0));
    const maxMessagesPerDay = Math.max(1, Math.floor(Number(entitlements?.maxMessagesPerDay) || 500));
    return {
      quotaDate: today,
      dailyUsed,
      maxMessagesPerDay,
      remainingToday: Math.max(0, maxMessagesPerDay - dailyUsed),
      totalUsed,
    };
  }

  /**
   * Atomically increments license usage with UTC rollover and idempotent batchId dedup.
   */
  async recordUsage(key, delta, batchId, entitlements, nowMs = Date.now()) {
    return this._withLock(async () => {
      const normalized = String(key || '').trim().toUpperCase();
      const cleanDelta = Math.max(0, Math.min(100_000, Math.floor(Number(delta) || 0)));
      const cleanBatchId = String(batchId || '').trim().slice(0, 128);
      const today = new Date(nowMs).toISOString().slice(0, 10);

      let applied = false;
      const updated = await this._updateUnlocked(normalized, (existing) => {
        const curUsage = existing.usage && typeof existing.usage === 'object' ? existing.usage : {};
        const seenBatches = Array.isArray(curUsage.processedBatchIds) ? [...curUsage.processedBatchIds] : [];
        const baseDaily = curUsage.quotaDate === today ? Math.max(0, Math.floor(Number(curUsage.dailyUsed) || 0)) : 0;
        const baseTotal = Math.max(0, Math.floor(Number(curUsage.totalUsed) || 0));

        if (cleanDelta <= 0 || (cleanBatchId && seenBatches.includes(cleanBatchId))) {
          return {
            ...existing,
            usage: {
              quotaDate: today,
              dailyUsed: baseDaily,
              totalUsed: baseTotal,
              processedBatchIds: seenBatches.slice(-50),
            },
          };
        }

        applied = true;
        if (cleanBatchId) seenBatches.push(cleanBatchId);
        return {
          ...existing,
          usage: {
            quotaDate: today,
            dailyUsed: baseDaily + cleanDelta,
            totalUsed: baseTotal + cleanDelta,
            processedBatchIds: seenBatches.slice(-50),
          },
        };
      });

      if (!updated) return null;
      return {
        record: updated,
        applied,
        usage: this.computeUsageSnapshot(updated, entitlements, nowMs),
      };
    });
  }

  // ---- Releases Manifest ----
  async getReleases() {
    const rel = await this._readJson(RELEASES_KEY, DEFAULT_RELEASES);
    return { ...DEFAULT_RELEASES, ...rel };
  }

  async saveReleases(cfg = {}) {
    return this._withLock(async () => {
      const current = await this.getReleases();
      const downloadUrl = String(cfg?.downloadUrl ?? current.downloadUrl).trim();
      const sha256 = String(cfg?.sha256 ?? current.sha256).trim().toLowerCase();

      let parsedUrl;
      try {
        parsedUrl = new URL(downloadUrl);
      } catch {
        const err = new Error('Release downloadUrl must be a valid HTTPS URL.');
        err.code = 'INVALID_DOWNLOAD_URL';
        throw err;
      }
      if (parsedUrl.protocol !== 'https:') {
        const err = new Error('Release downloadUrl must use HTTPS.');
        err.code = 'INVALID_DOWNLOAD_URL';
        throw err;
      }
      if (!/^[0-9a-f]{64}$/.test(sha256)) {
        const err = new Error('Release sha256 must be a valid 64-character hexadecimal SHA-256 digest.');
        err.code = 'INVALID_SHA256';
        throw err;
      }

      const next = {
        ...current,
        latestVersion: String(cfg?.latestVersion || current.latestVersion).trim(),
        minRequiredVersion: String(cfg?.minRequiredVersion || current.minRequiredVersion).trim(),
        downloadUrl: parsedUrl.toString(),
        sha256,
        releaseNotes: String(cfg?.releaseNotes ?? current.releaseNotes).trim(),
        updatedAt: new Date().toISOString(),
      };
      await this._writeJson(RELEASES_KEY, next);
      return next;
    });
  }

  // ---- Zero-PII Behavioral Telemetry ----
  async getTelemetry() {
    const raw = await this._readJson(TELEMETRY_KEY, { global: emptyTelemetryBucket(), byLicense: {} });
    return {
      global: { ...emptyTelemetryBucket(), ...(raw.global || {}) },
      byLicense: raw.byLicense && typeof raw.byLicense === 'object' ? raw.byLicense : {},
    };
  }

  async mergeTelemetry(licenseKey, hwid, payload) {
    return this._withLock(async () => {
      const normalized = String(licenseKey || 'UNKNOWN').trim().toUpperCase();
      const db = await this.getTelemetry();
      applyDelta(db.global, payload);

      const existingCustomer = db.byLicense[normalized]
        ? { ...emptyTelemetryBucket(), ...db.byLicense[normalized] }
        : emptyTelemetryBucket();
      applyDelta(existingCustomer, payload);
      existingCustomer.lastHwidTail = String(hwid || '').slice(-8);
      db.byLicense[normalized] = existingCustomer;

      await this._writeJson(TELEMETRY_KEY, db);
      return db;
    });
  }

  // ---- Idempotent Orders Ledger ----
  async _readOrders() {
    const parsed = await this._readJson(ORDERS_KEY, { orders: {} });
    return parsed && parsed.orders && typeof parsed.orders === 'object' ? parsed : { orders: {} };
  }

  async _writeOrders(data) {
    await this._writeJson(ORDERS_KEY, data);
  }

  async listOrders() {
    const db = await this._readOrders();
    return Object.values(db.orders).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async getOrder(orderId) {
    if (!orderId) return null;
    const normalized = String(orderId).trim().toUpperCase();
    const db = await this._readOrders();
    return db.orders[normalized] || null;
  }

  async createOrder(fields = {}) {
    return this._withLock(async () => {
      const provider = String(fields.provider || '').trim();
      if (!VALID_ORDER_PROVIDERS.has(provider)) {
        const err = new Error(`Invalid order provider: ${provider}`);
        err.code = 'INVALID_PROVIDER';
        throw err;
      }
      const plan = String(fields.plan || '').trim();
      const pricing = getPlanPricing(plan);
      if (!pricing) {
        const err = new Error(`Invalid or non-purchasable plan: ${plan}`);
        err.code = 'INVALID_PLAN';
        throw err;
      }

      const nowIso = new Date().toISOString();
      const orderId = String(fields.orderId || generateOrderId()).trim().toUpperCase();
      const amountRaw = Number(fields.amountEgp);
      const amountEgp = Number.isFinite(amountRaw) && amountRaw >= 0 ? Math.floor(amountRaw) : pricing.priceEgp;

      const record = {
        orderId,
        provider,
        providerEventId: String(fields.providerEventId || '').trim().slice(0, 160),
        providerOrderRef: String(fields.providerOrderRef || '').trim().slice(0, 160),
        status: 'pending',
        plan,
        amountEgp,
        customerName: String(fields.customerName || 'Customer').trim().slice(0, 120),
        customerPhone: String(fields.customerPhone || '').trim().slice(0, 32),
        customerEmail: String(fields.customerEmail || '').trim().slice(0, 160),
        transferRef: String(fields.transferRef || '').trim().slice(0, 64),
        existingLicenseKey: fields.existingLicenseKey
          ? String(fields.existingLicenseKey).trim().toUpperCase().slice(0, 64)
          : '',
        issuedLicenseKey: '',
        hwid: String(fields.hwid || '').trim().slice(0, 128),
        subscriptionId: String(fields.subscriptionId || '').trim().slice(0, 128),
        isRenewal: false,
        createdAt: fields.createdAt || nowIso,
        paidAt: null,
        updatedAt: nowIso,
      };

      const db = await this._readOrders();
      db.orders[orderId] = record;
      await this._writeOrders(db);
      return record;
    });
  }

  async _updateOrderUnlocked(orderId, updater) {
    const normalized = String(orderId || '').trim().toUpperCase();
    if (!normalized) return null;
    const db = await this._readOrders();
    const existing = db.orders[normalized];
    if (!existing) return null;
    const next = typeof updater === 'function' ? updater(existing) : { ...existing, ...updater };
    next.updatedAt = new Date().toISOString();
    db.orders[normalized] = next;
    await this._writeOrders(db);
    return next;
  }

  async updateOrder(orderId, updater) {
    return this._withLock(() => this._updateOrderUnlocked(orderId, updater));
  }

  async findOrderByProviderEventId(providerEventId) {
    const clean = String(providerEventId || '').trim();
    if (!clean) return null;
    const db = await this._readOrders();
    return Object.values(db.orders).find((o) => o.providerEventId && o.providerEventId === clean) || null;
  }

  async findOrderByProviderRef(provider, providerOrderRef) {
    const cleanRef = String(providerOrderRef || '').trim();
    if (!cleanRef) return null;
    const cleanProvider = String(provider || '').trim();
    const db = await this._readOrders();
    return (
      Object.values(db.orders).find(
        (o) =>
          o.providerOrderRef &&
          o.providerOrderRef === cleanRef &&
          (!cleanProvider || o.provider === cleanProvider)
      ) || null
    );
  }

  /**
   * Single-source-of-truth idempotent fulfillment for paid orders (new purchases & renewals).
   */
  async fulfillPaidOrder(orderOrId, nowMs = Date.now()) {
    return this._withLock(async () => {
      const orderId =
        typeof orderOrId === 'string'
          ? String(orderOrId).trim().toUpperCase()
          : String(orderOrId?.orderId || '').trim().toUpperCase();
      if (!orderId) {
        return { ok: false, code: 'ORDER_NOT_FOUND', error: 'Order ID is required.' };
      }

      const order = await this.getOrder(orderId);
      if (!order) {
        return { ok: false, code: 'ORDER_NOT_FOUND', error: 'Order not found.' };
      }

      if (order.status === 'paid') {
        const existingLicense = order.issuedLicenseKey ? await this.get(order.issuedLicenseKey) : null;
        return {
          ok: true,
          alreadyProcessed: true,
          isRenewal: Boolean(order.isRenewal),
          order,
          license: existingLicense,
        };
      }

      if (order.status === 'rejected' || order.status === 'refunded') {
        return {
          ok: false,
          code: 'ORDER_NOT_PAYABLE',
          error: `Order cannot be fulfilled from status "${order.status}".`,
        };
      }

      if (order.providerEventId) {
        const allOrders = await this.listOrders();
        const dup = allOrders.find(
          (o) => o.orderId !== order.orderId && o.status === 'paid' && o.providerEventId === order.providerEventId
        );
        if (dup) {
          const dupLicense = dup.issuedLicenseKey ? await this.get(dup.issuedLicenseKey) : null;
          return {
            ok: true,
            alreadyProcessed: true,
            isRenewal: Boolean(dup.isRenewal),
            order: dup,
            license: dupLicense,
          };
        }
      }

      const pricing = getPlanPricing(order.plan);
      if (!pricing) {
        return { ok: false, code: 'INVALID_PLAN', error: `Invalid plan: ${order.plan}` };
      }
      const durationDays = pricing.durationDays;
      const nowIso = new Date(nowMs).toISOString();

      let license = null;
      let isRenewal = false;
      const existingTarget = order.existingLicenseKey ? await this.get(order.existingLicenseKey) : null;

      if (existingTarget) {
        isRenewal = true;
        // Crash safety: if the license was already extended by this orderId before a crash, do not extend twice
        if (existingTarget.lastOrderId === order.orderId) {
          license = existingTarget;
        } else {
          const currentExpMs = Date.parse(existingTarget.expiresAt) || 0;
          const baseMs = Math.max(nowMs, currentExpMs);
          const nextExpiresAt = new Date(baseMs + durationDays * 86_400_000).toISOString();
          const planChanged = existingTarget.plan !== order.plan;
          const planDefaults = PLAN_DEFAULTS[order.plan] || PLAN_DEFAULTS['pro-monthly'];

          license = await this._updateUnlocked(existingTarget.key, (cur) => ({
            ...cur,
            status: 'active',
            expiresAt: nextExpiresAt,
            ...(planChanged ? { plan: order.plan, entitlements: { ...planDefaults } } : {}),
            provider: order.provider,
            lastOrderId: order.orderId,
            ...(order.customerEmail ? { billingEmail: order.customerEmail } : {}),
            ...(order.customerPhone ? { billingPhone: order.customerPhone } : {}),
            subscriptionId: order.subscriptionId || cur.subscriptionId || '',
            cancelAtPeriodEnd: false,
          }));
        }
      } else {
        const planDefaults = PLAN_DEFAULTS[order.plan] || PLAN_DEFAULTS['pro-monthly'];
        let newKey = generateLicenseKey();
        let guard = 0;
        while ((await this.get(newKey)) && guard < 20) {
          newKey = generateLicenseKey();
          guard += 1;
        }
        const expiresAt = new Date(nowMs + durationDays * 86_400_000).toISOString();
        const noteParts = [`Order ${order.orderId} via ${order.provider}`];
        if (order.transferRef) noteParts.push(`ref ${order.transferRef}`);

        license = await this._createUnlocked({
          key: newKey,
          customerName: order.customerName || 'Customer',
          customerEmail: order.customerEmail || '',
          plan: order.plan,
          status: 'active',
          maxSeats: 1,
          entitlements: { ...planDefaults },
          hwids: [],
          notes: noteParts.join(' '),
          provider: order.provider,
          lastOrderId: order.orderId,
          billingEmail: order.customerEmail || '',
          billingPhone: order.customerPhone || '',
          subscriptionId: order.subscriptionId || '',
          cancelAtPeriodEnd: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          expiresAt,
        });
      }

      const updatedOrder = await this._updateOrderUnlocked(order.orderId, {
        status: 'paid',
        paidAt: nowIso,
        issuedLicenseKey: license.key,
        isRenewal,
      });

      return {
        ok: true,
        alreadyProcessed: false,
        isRenewal,
        order: updatedOrder,
        license,
      };
    });
  }

  async rejectOrder(orderId, reason = '') {
    return this._withLock(async () => {
      const order = await this.getOrder(orderId);
      if (!order) {
        return { ok: false, code: 'ORDER_NOT_FOUND', error: 'Order not found.' };
      }
      if (order.status !== 'pending') {
        return {
          ok: false,
          code: 'ORDER_NOT_PENDING',
          error: `Only pending orders can be rejected (current status: "${order.status}").`,
        };
      }
      const updated = await this._updateOrderUnlocked(order.orderId, {
        status: 'rejected',
        rejectReason: String(reason || '').trim().slice(0, 300),
      });
      return { ok: true, order: updated };
    });
  }

  /**
   * Marks a paid order as refunded and revokes the linked license so the next /sync locks the app.
   * Note: revoking a renewal order revokes the entire linked license key.
   */
  async revokeOrder(orderId, nowMs = Date.now()) {
    return this._withLock(async () => {
      const order = await this.getOrder(orderId);
      if (!order) {
        return { ok: false, code: 'ORDER_NOT_FOUND', error: 'Order not found.' };
      }
      if (order.status === 'refunded') {
        const existingLicense = order.issuedLicenseKey ? await this.get(order.issuedLicenseKey) : null;
        return { ok: true, alreadyProcessed: true, order, license: existingLicense };
      }
      if (order.status !== 'paid') {
        return {
          ok: false,
          code: 'ORDER_NOT_PAID',
          error: `Only paid orders can be refunded/revoked (current status: "${order.status}").`,
        };
      }

      let revokedLicense = null;
      if (order.issuedLicenseKey) {
        revokedLicense = await this._updateUnlocked(order.issuedLicenseKey, {
          status: 'revoked',
        });
      }
      const updatedOrder = await this._updateOrderUnlocked(order.orderId, {
        status: 'refunded',
        refundedAt: new Date(nowMs).toISOString(),
      });

      return { ok: true, alreadyProcessed: false, order: updatedOrder, license: revokedLicense };
    });
  }

  // ---- 1-PC-1-Trial Enforcement ----
  async getTrials() {
    const raw = await this._readJson(TRIALS_KEY, { hwids: {} });
    return {
      hwids: raw && raw.hwids && typeof raw.hwids === 'object' ? raw.hwids : {},
    };
  }

  async _writeTrials(data) {
    await this._writeJson(TRIALS_KEY, data);
  }

  async startTrial(
    {
      hwid,
      customerName = '',
      customerPhone = '',
      customerEmail = '',
      trialDays = 3,
      deviceName = '',
      appVersion = '',
      termsVersionAccepted = '',
    },
    nowMs = Date.now()
  ) {
    return this._withLock(async () => {
      const cleanHwid = String(hwid || '').trim();
      if (!cleanHwid) {
        return { ok: false, code: 'BAD_REQUEST', error: 'Valid HWID is required.' };
      }

      const trials = await this.getTrials();
      if (trials.hwids[cleanHwid]) {
        return {
          ok: false,
          code: 'TRIAL_ALREADY_USED',
          error: 'A free trial was already used on this PC. Please purchase a license.',
        };
      }

      const allLicenses = await this.list();
      const priorTrial = allLicenses.find(
        (l) =>
          String(l.plan || '').toLowerCase().startsWith('trial') &&
          Array.isArray(l.hwids) &&
          l.hwids.some((entry) => entry && entry.hwid === cleanHwid)
      );
      if (priorTrial) {
        return {
          ok: false,
          code: 'TRIAL_ALREADY_USED',
          error: 'A free trial was already used on this PC. Please purchase a license.',
        };
      }

      const days = Math.min(30, Math.max(1, Math.floor(Number(trialDays) || 3)));
      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + days * 86_400_000).toISOString();
      const planDefaults = PLAN_DEFAULTS['trial-3d'] || PLAN_DEFAULTS['trial-7d'];

      let newKey = generateLicenseKey();
      let guard = 0;
      while ((await this.get(newKey)) && guard < 20) {
        newKey = generateLicenseKey();
        guard += 1;
      }

      const license = await this._createUnlocked({
        key: newKey,
        customerName: String(customerName || 'Trial User').trim().slice(0, 120) || 'Trial User',
        customerEmail: String(customerEmail || '').trim().slice(0, 160),
        plan: 'trial-3d',
        status: 'active',
        maxSeats: 1,
        entitlements: { ...planDefaults },
        hwids: [
          {
            hwid: cleanHwid,
            deviceName: String(deviceName || 'Windows PC').slice(0, 100),
            appVersion: String(appVersion || '').slice(0, 32),
            boundAt: nowIso,
            lastSeenAt: nowIso,
          },
        ],
        notes: 'Self-serve trial',
        provider: 'trial',
        lastOrderId: '',
        billingEmail: String(customerEmail || '').trim().slice(0, 160),
        billingPhone: String(customerPhone || '').trim().slice(0, 32),
        subscriptionId: '',
        cancelAtPeriodEnd: false,
        ...(termsVersionAccepted
          ? { termsVersionAccepted: String(termsVersionAccepted).slice(0, 32), termsAcceptedAt: nowIso }
          : {}),
        lastVerifiedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        expiresAt,
      });

      trials.hwids[cleanHwid] = {
        licenseKey: newKey,
        customerPhone: String(customerPhone || '').trim().slice(0, 32),
        createdAt: nowIso,
      };
      await this._writeTrials(trials);

      return { ok: true, license };
    });
  }
}

module.exports = {
  LicenseStore,
  emptyTelemetryBucket,
  NUMERIC_COUNTERS,
  MAP_FIELDS,
  VALID_ORDER_PROVIDERS,
};
