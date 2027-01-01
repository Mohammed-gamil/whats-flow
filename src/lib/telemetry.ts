import crypto from 'crypto';
import axios from 'axios';
import { prisma } from './prisma';
import { WORLD_COUNTRY_CODES } from './country-codes';
import { getRawActiveCredentials } from './license/license-verifier';
import { assertSafeOutboundUrl } from './outbound-url';

const FLUSH_INTERVAL_MS = 10 * 60 * 1000;

export const NUMERIC_TELEMETRY_KEYS = [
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
] as const;

export type NumericTelemetryKey = (typeof NUMERIC_TELEMETRY_KEYS)[number];

export interface TelemetryDelta {
  [key: string]: number | Record<string, number> | undefined;
  countries?: Record<string, number>;
  stopPctBuckets?: Record<string, number>;
  stopHourHistogram?: Record<string, number>;
  stopReasons?: Record<string, number>;
  aiProviders?: Record<string, number>;
  tabVisits?: Record<string, number>;
}

export type TelemetryEventType =
  | 'campaign_started'
  | 'campaign_finished'
  | 'message_sent'
  | 'message_failed'
  | 'message_skipped_dnc'
  | 'ai_reply'
  | 'ai_friction'
  | 'group_extraction'
  | 'group_join'
  | 'group_create'
  | 'group_member_add'
  | 'number_check'
  | 'session_created'
  | 'session_disconnect'
  | 'session_limit_hit'
  | 'daily_limit_hit'
  | 'csv_import'
  | 'csv_report_export'
  | 'leads_export'
  | 'inbox_manual_reply'
  | 'dnc_manual_add'
  | 'app_launch'
  | 'tab_visit';

const SORTED_COUNTRY_PREFIXES = WORLD_COUNTRY_CODES
  .map((entry) => ({
    prefix: String(entry.code || '').replace(/\D/g, ''),
    iso: String(entry.iso || 'UNK')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9/_-]/g, '')
      .slice(0, 12) || 'UNK',
  }))
  .filter((e) => e.prefix.length > 0)
  .sort((a, b) => b.prefix.length - a.prefix.length);

/**
 * Resolves a phone number's dialing prefix to an ISO-2 country label without storing the number.
 */
export function resolveCountryIso(phone: string): string {
  const cleaned = String(phone || '')
    .split('@')[0]
    .replace(/\D/g, '')
    .replace(/^00+/, '');

  if (cleaned.length < 6) return 'UNK';
  for (const item of SORTED_COUNTRY_PREFIXES) {
    if (cleaned.startsWith(item.prefix)) {
      return item.iso;
    }
  }
  return 'UNK';
}

export function hashContactLocally(phoneDigits: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${phoneDigits}`).digest('hex');
}

function createEmptyDelta(): TelemetryDelta {
  return {};
}

function parsePending(raw: string): TelemetryDelta {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function mergeDelta(target: TelemetryDelta, inc: TelemetryDelta): TelemetryDelta {
  for (const [k, v] of Object.entries(inc)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      const prev = typeof target[k] === 'number' ? (target[k] as number) : 0;
      target[k] = prev + Math.floor(v);
    } else if (typeof v === 'object' && !Array.isArray(v)) {
      const map =
        target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])
          ? { ...(target[k] as Record<string, number>) }
          : {};
      for (const [mk, mv] of Object.entries(v)) {
        if (typeof mv === 'number' && Number.isFinite(mv) && mv > 0) {
          map[mk] = (map[mk] || 0) + Math.floor(mv);
        }
      }
      target[k] = map;
    }
  }
  return target;
}

function hasPendingData(delta: TelemetryDelta): boolean {
  return Object.keys(delta).some((k) => {
    const v = delta[k];
    if (typeof v === 'number') return v > 0;
    if (v && typeof v === 'object') return Object.keys(v).length > 0;
    return false;
  });
}

function sanitizeKey(raw: string, regex: RegExp, fallback: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .slice(0, 32);
  return regex.test(cleaned) ? cleaned : fallback;
}

function getStopPctBucket(sentIndex: number, totalCount: number): string {
  if (!totalCount || totalCount <= 0) return '0-25';
  const pct = Math.max(0, Math.min(100, Math.round((sentIndex / totalCount) * 100)));
  if (pct <= 25) return '0-25';
  if (pct <= 50) return '26-50';
  if (pct <= 75) return '51-75';
  if (pct < 100) return '76-99';
  return '100';
}

let writeQueue: Promise<unknown> = Promise.resolve();
let flushTimerStarted = false;

function enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.catch(() => undefined);
  return run;
}

async function getOrCreateState() {
  let state = await prisma.telemetryState.findUnique({ where: { id: 'default' } });
  if (!state) {
    state = await prisma.telemetryState.create({
      data: {
        id: 'default',
        pendingJson: '{}',
        localSalt: crypto.randomBytes(32).toString('hex'),
      },
    });
  } else if (!state.localSalt) {
    state = await prisma.telemetryState.update({
      where: { id: 'default' },
      data: { localSalt: crypto.randomBytes(32).toString('hex') },
    });
  }
  return state;
}

async function applyTelemetryDelta(delta: TelemetryDelta): Promise<void> {
  if (!hasPendingData(delta)) return;
  await enqueueWrite(async () => {
    const state = await getOrCreateState();
    const pending = mergeDelta(parsePending(state.pendingJson), delta);
    await prisma.telemetryState.update({
      where: { id: 'default' },
      data: { pendingJson: JSON.stringify(pending) },
    });
  });
}

/**
 * Deduplicates contacted numbers locally using salted SHA-256 and records country prefix only.
 * Never transmits or persists phone numbers in telemetry tables.
 */
export async function trackContactReach(phone: string): Promise<void> {
  const digits = String(phone || '')
    .split('@')[0]
    .replace(/\D/g, '')
    .replace(/^00+/, '');
  if (digits.length < 6) return;

  try {
    await enqueueWrite(async () => {
      const state = await getOrCreateState();
      const hash = hashContactLocally(digits, state.localSalt);
      const existing = await prisma.telemetryContactHash.findUnique({ where: { hash } });
      if (existing) return;

      const iso = resolveCountryIso(digits);
      await prisma.telemetryContactHash.create({
        data: { hash, countryIso: iso },
      });

      const pending = mergeDelta(parsePending(state.pendingJson), {
        uniqueContactsCount: 1,
        countries: { [iso]: 1 },
      });
      await prisma.telemetryState.update({
        where: { id: 'default' },
        data: { pendingJson: JSON.stringify(pending) },
      });
    });
  } catch {
    // Telemetry must never break primary messaging workflows
  }
}

export async function trackEvent(eventType: TelemetryEventType, data: Record<string, any> = {}): Promise<void> {
  try {
    ensureBackgroundTelemetryFlush();
    const delta = createEmptyDelta();

    switch (eventType) {
      case 'campaign_started': {
        delta.campaignsStarted = 1;
        delta.variationsSum = Math.max(1, Math.min(100, Math.floor(Number(data.variationsCount) || 1)));
        if (data.hasSpintax) delta.spintaxCampaigns = 1;
        if (data.hasImage) delta.imageCampaigns = 1;
        if (data.isScheduled) delta.scheduledCampaigns = 1;
        break;
      }
      case 'campaign_finished': {
        const status = String(data.status || '').toLowerCase();
        if (status === 'completed') delta.campaignsCompleted = 1;
        else if (status === 'paused') delta.campaignsPaused = 1;
        else delta.campaignsStopped = 1;

        if (status === 'stopped' || status === 'paused' || data.recordStopPoint) {
          const sentIndex = Math.max(0, Math.floor(Number(data.sentIndex) || 0));
          const totalCount = Math.max(0, Math.floor(Number(data.totalCount) || 0));
          const reason = sanitizeKey(data.reason || (status === 'paused' ? 'user_pause' : 'user_stop'), /^[a-z0-9_]{2,32}$/, 'user_stop');
          const hour = String(new Date().getHours());
          const pctBucket = getStopPctBucket(sentIndex, totalCount);

          delta.stopAtIndexSum = sentIndex;
          delta.stopEventsCount = 1;
          delta.stopPctBuckets = { [pctBucket]: 1 };
          delta.stopHourHistogram = { [hour]: 1 };
          delta.stopReasons = { [reason]: 1 };
        }
        break;
      }
      case 'message_sent': {
        delta.messagesSent = Math.max(1, Math.floor(Number(data.count) || 1));
        if (data.phone) await trackContactReach(String(data.phone));
        break;
      }
      case 'message_failed':
        delta.messagesFailed = Math.max(1, Math.floor(Number(data.count) || 1));
        break;
      case 'message_skipped_dnc':
        delta.messagesSkippedDnc = Math.max(1, Math.floor(Number(data.count) || 1));
        break;
      case 'ai_reply': {
        delta.aiRepliesSent = 1;
        if (data.isFaq) delta.aiFaqHits = 1;
        if (data.tokens && Number(data.tokens) > 0) {
          delta.aiTokensTotal = Math.floor(Number(data.tokens));
        }
        if (data.provider) {
          const prov = sanitizeKey(String(data.provider), /^[a-z0-9_-]{2,24}$/, 'custom');
          delta.aiProviders = { [prov]: 1 };
        }
        if (data.phone) await trackContactReach(String(data.phone));
        break;
      }
      case 'ai_friction': {
        if (data.negativeSentiment) delta.aiNegativeSentiments = 1;
        if (data.optOut) delta.aiOptOuts = 1;
        if (data.handover) delta.aiHandoverRequests = 1;
        if (data.manualTakeover) delta.aiManualTakeovers = 1;
        if (data.errorFallback) delta.aiErrorFallbacks = 1;
        break;
      }
      case 'group_extraction':
        delta.groupExtractionsCount = 1;
        delta.groupMembersExtractedTotal = Math.max(0, Math.floor(Number(data.memberCount) || 0));
        break;
      case 'group_join':
        delta.groupJoinsCount = 1;
        break;
      case 'group_create':
        delta.groupCreationsCount = 1;
        break;
      case 'group_member_add':
        delta.groupMemberAddsCount = Math.max(1, Math.floor(Number(data.count) || 1));
        break;
      case 'number_check':
        delta.numberChecksCount = 1;
        delta.numbersCheckedTotal = Math.max(0, Math.floor(Number(data.total) || 0));
        delta.numbersInvalidTotal = Math.max(0, Math.floor(Number(data.invalid) || 0));
        break;
      case 'session_created':
        delta.sessionsCreatedCount = 1;
        break;
      case 'session_disconnect':
        delta.sessionDisconnectsCount = 1;
        break;
      case 'session_limit_hit':
        delta.sessionLimitHits = 1;
        break;
      case 'daily_limit_hit':
        delta.dailyLimitHits = 1;
        break;
      case 'csv_import':
        delta.csvImportsCount = 1;
        break;
      case 'csv_report_export':
        delta.csvReportExportsCount = 1;
        break;
      case 'leads_export':
        delta.leadsExportsCount = 1;
        break;
      case 'inbox_manual_reply':
        delta.inboxManualRepliesCount = 1;
        break;
      case 'dnc_manual_add':
        delta.dncManualAddsCount = 1;
        break;
      case 'app_launch':
        delta.appLaunchesCount = 1;
        break;
      case 'tab_visit': {
        const tab = sanitizeKey(String(data.tab || ''), /^[a-z0-9_-]{2,24}$/, 'other');
        delta.tabVisits = { [tab]: 1 };
        break;
      }
    }

    await applyTelemetryDelta(delta);
  } catch {
    // Non-blocking
  }
}

export async function flushTelemetry(force = false): Promise<{ flushed: boolean; reason?: string }> {
  let snapshot: TelemetryDelta | null = null;
  try {
    const creds = getRawActiveCredentials();
    if (!creds || !creds.licenseKey || creds.isMaster) {
      return { flushed: false, reason: creds?.isMaster ? 'master_key' : 'no_active_license' };
    }

    await enqueueWrite(async () => {
      const state = await getOrCreateState();
      const pending = parsePending(state.pendingJson);
      if (!hasPendingData(pending)) return;

      const lastMs = state.lastFlushedAt ? new Date(state.lastFlushedAt).getTime() : 0;
      if (!force && Date.now() - lastMs < FLUSH_INTERVAL_MS) return;

      snapshot = pending;
      await prisma.telemetryState.update({
        where: { id: 'default' },
        data: { pendingJson: '{}' },
      });
    });

    if (!snapshot) return { flushed: false, reason: 'nothing_pending_or_throttled' };

    const safe = await assertSafeOutboundUrl(creds.serverUrl, {
      allowLoopbackHttp: false,
      label: 'Telemetry Server URL',
    });

    const res = await axios.post(
      `${creds.serverUrl}/api/telemetry/ingest`,
      {
        licenseKey: creds.licenseKey,
        hwid: creds.hwid,
        counters: snapshot,
      },
      {
        timeout: 6000,
        validateStatus: () => true,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
      }
    );

    if (res.status >= 500 || res.status === 429 || res.status === 408) {
      await applyTelemetryDelta(snapshot);
      return { flushed: false, reason: `server_${res.status}` };
    }

    if (res.status === 200) {
      await enqueueWrite(async () => {
        await prisma.telemetryState.update({
          where: { id: 'default' },
          data: { lastFlushedAt: new Date() },
        });
      });
      return { flushed: true };
    }

    console.warn(`[telemetry] ingest rejected with HTTP ${res.status}`);
    return { flushed: false, reason: `server_${res.status}` };
  } catch {
    if (snapshot) {
      await applyTelemetryDelta(snapshot).catch(() => undefined);
    }
    return { flushed: false, reason: 'network_error' };
  }
}

export function ensureBackgroundTelemetryFlush(): void {
  if (flushTimerStarted || process.env.NODE_ENV === 'test') return;
  flushTimerStarted = true;
  const timer = setInterval(() => {
    flushTelemetry(false).catch(() => undefined);
  }, FLUSH_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
}
