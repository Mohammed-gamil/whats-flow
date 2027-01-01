import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import {
  DEFAULT_ENTITLEMENTS,
  getLocalLicenseStatus,
  LicenseEntitlements,
  LicenseStatus,
  syncLicenseOnlineWithUsage,
} from '@/lib/license/license-verifier';
import { trackEvent } from '@/lib/telemetry';

export interface EffectiveEntitlementsResult {
  valid: boolean;
  code: string;
  plan?: string;
  isMaster: boolean;
  serverUrl: string;
  daysRemaining?: number;
  entitlements: LicenseEntitlements;
}

export interface DailyUsageSnapshot {
  dailySent: number;
  maxMessagesPerDay: number;
  remaining: number;
  maxSessions: number;
  allowAiAutoReply: boolean;
  allowGroupSuite: boolean;
  daysRemaining: number;
  serverTotalUsed: number;
  pendingUsageDelta: number;
  lastSyncedAt: string | null;
  hardStopReason: string | null;
}

const SYNC_COOLDOWN_MS = 30_000;
const DEBOUNCED_USAGE_SYNC_MS = 15_000;
let lastSyncAttemptAt = 0;
let inFlightSync: Promise<{ synced: boolean; offline: boolean; status: LicenseStatus }> | null = null;
let debouncedUsageSyncTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleDebouncedUsageSync(): void {
  if (process.env.NODE_ENV === 'test') return;
  if (debouncedUsageSyncTimer) return;
  debouncedUsageSyncTimer = setTimeout(() => {
    debouncedUsageSyncTimer = null;
    void syncLicenseAndUsageWithServer({ force: true }).catch(() => {});
  }, DEBOUNCED_USAGE_SYNC_MS);
  if (typeof debouncedUsageSyncTimer.unref === 'function') {
    debouncedUsageSyncTimer.unref();
  }
}

export const LOCKED_ENTITLEMENTS: LicenseEntitlements = {
  maxSessions: 0,
  maxMessagesPerDay: 0,
  maxNumberCheckLimit: 0,
  allowDuplicateCheck: false,
  allowAiAutoReply: false,
  allowHotLeadAlerts: false,
  allowIntentRadar: false,
  allowGroupSuite: false,
  allowMultiSessionCampaign: false,
  allowAutoReact: false,
  allowReadReceipts: false,
  maxVariations: 0,
  maxFollowUpSteps: 0,
  maxFollowUps: 0,
  allowMediaSteps: false,
};

export function getEffectiveEntitlements(): EffectiveEntitlementsResult {
  const status = getLocalLicenseStatus();
  return {
    valid: status.valid,
    code: status.code,
    plan: status.plan,
    isMaster: Boolean(status.isMaster),
    serverUrl: status.serverUrl,
    daysRemaining: status.daysRemaining,
    entitlements: status.valid
      ? status.entitlements || { ...DEFAULT_ENTITLEMENTS }
      : { ...LOCKED_ENTITLEMENTS },
  };
}

/**
 * Syncs subscription state, remaining days, and batched usage_delta with the license server.
 */
export async function syncLicenseAndUsageWithServer(options?: {
  force?: boolean;
}): Promise<{ synced: boolean; offline: boolean; status: LicenseStatus }> {
  const force = Boolean(options?.force);

  let syncRow = await Promise.resolve()
    .then(() => prisma.usageSyncState?.findUnique({ where: { id: 'default' } }))
    .catch(() => null);

  const pendingDelta = Math.max(0, syncRow?.pendingUsageDelta || 0);
  if (!force && pendingDelta === 0 && Date.now() - lastSyncAttemptAt < SYNC_COOLDOWN_MS) {
    return { synced: false, offline: false, status: getLocalLicenseStatus() };
  }

  if (inFlightSync) {
    return inFlightSync;
  }

  inFlightSync = (async () => {
    lastSyncAttemptAt = Date.now();
    try {
      syncRow = await Promise.resolve()
        .then(() => prisma.usageSyncState?.findUnique({ where: { id: 'default' } }))
        .catch(() => null);

      const deltaToSend = Math.max(0, syncRow?.pendingUsageDelta || 0);
      let batchId = syncRow?.pendingBatchId || '';
      if (deltaToSend > 0 && !batchId) {
        batchId = crypto.randomUUID();
        await prisma.usageSyncState
          .upsert({
            where: { id: 'default' },
            update: { pendingBatchId: batchId },
            create: { id: 'default', pendingUsageDelta: deltaToSend, pendingBatchId: batchId },
          })
          .catch(() => {});
      }

      const res = await syncLicenseOnlineWithUsage(deltaToSend, batchId);

      if (res.synced && !res.offline) {
        const hasServerUsage = Boolean(res.usage);
        const quotaDate =
          res.usage?.quotaDate ||
          syncRow?.quotaDate ||
          new Date(res.serverTimeMs).toISOString().slice(0, 10);
        const serverDailyUsed = hasServerUsage
          ? res.usage!.dailyUsed
          : Math.max(0, syncRow?.serverDailyUsed || 0);
        const serverDailyLimit =
          res.usage?.maxMessagesPerDay ??
          res.status.entitlements?.maxMessagesPerDay ??
          syncRow?.serverDailyLimit ??
          500;
        const serverTotalUsed = hasServerUsage
          ? res.usage!.totalUsed
          : Math.max(0, syncRow?.serverTotalUsed || 0);
        const serverExpiresAt =
          res.expiresAt && !isNaN(Date.parse(res.expiresAt)) ? new Date(res.expiresAt) : null;

        // Subtract only the exact delta acknowledged by the server so sends recorded
        // while the HTTP request was in flight are never silently overwritten to 0.
        const latestRow = hasServerUsage
          ? await Promise.resolve()
              .then(() => prisma.usageSyncState?.findUnique({ where: { id: 'default' } }))
              .catch(() => null)
          : null;
        const latestPending = Math.max(0, latestRow?.pendingUsageDelta ?? deltaToSend);
        const remainingPending = hasServerUsage ? Math.max(0, latestPending - deltaToSend) : deltaToSend;
        const nextPendingBatchId = hasServerUsage
          ? remainingPending > 0
            ? crypto.randomUUID()
            : ''
          : batchId;
        const effectiveDailyUsed = serverDailyUsed + remainingPending;

        await prisma.usageSyncState
          .upsert({
            where: { id: 'default' },
            update: {
              quotaDate,
              serverDailyUsed,
              serverDailyLimit,
              serverTotalUsed,
              pendingUsageDelta: remainingPending,
              pendingBatchId: nextPendingBatchId,
              serverExpiresAt,
              serverDaysRemaining: res.daysRemaining,
              serverTimeMs: BigInt(Math.max(0, Math.floor(res.serverTimeMs))),
              lastSyncedAt: new Date(),
              hardStopReason: res.hardStopReason || null,
            },
            create: {
              id: 'default',
              quotaDate,
              serverDailyUsed,
              serverDailyLimit,
              serverTotalUsed,
              pendingUsageDelta: remainingPending,
              pendingBatchId: nextPendingBatchId,
              serverExpiresAt,
              serverDaysRemaining: res.daysRemaining,
              serverTimeMs: BigInt(Math.max(0, Math.floor(res.serverTimeMs))),
              lastSyncedAt: new Date(),
              hardStopReason: res.hardStopReason || null,
            },
          })
          .catch(() => {});

        if (hasServerUsage) {
          await prisma.systemSetting
            .upsert({
              where: { id: 'default' },
              update: { dailySentCount: effectiveDailyUsed, dailySentDate: quotaDate },
              create: { id: 'default', dailySentCount: effectiveDailyUsed, dailySentDate: quotaDate },
            })
            .catch(() => {});
        }
      }

      return { synced: res.synced, offline: res.offline, status: res.status };
    } finally {
      inFlightSync = null;
    }
  })();

  return inFlightSync;
}

export async function getDailyUsageSnapshot(): Promise<DailyUsageSnapshot> {
  const lic = getEffectiveEntitlements();
  const { entitlements } = lic;

  const [syncRow, setting] = await Promise.all([
    Promise.resolve()
      .then(() => prisma.usageSyncState?.findUnique({ where: { id: 'default' } }))
      .catch(() => null),
    Promise.resolve()
      .then(() =>
        prisma.systemSetting?.findUnique({
          where: { id: 'default' },
          select: { dailySentCount: true, dailySentDate: true },
        })
      )
      .catch(() => null),
  ]);

  const effectiveNowMs = Math.max(Date.now(), Number(syncRow?.serverTimeMs || 0));
  const today = new Date(effectiveNowMs).toISOString().slice(0, 10);

  const pendingUsageDelta = Math.max(0, syncRow?.pendingUsageDelta || 0);
  const serverDailyUsed =
    syncRow && syncRow.quotaDate === today ? Math.max(0, syncRow.serverDailyUsed || 0) : 0;
  const fallbackLocalSent =
    !syncRow && setting && setting.dailySentDate === today
      ? Math.max(0, setting.dailySentCount || 0)
      : 0;

  const dailySent = syncRow ? serverDailyUsed + pendingUsageDelta : fallbackLocalSent;
  const maxMessagesPerDay = syncRow?.serverDailyLimit || entitlements.maxMessagesPerDay;

  let daysRemaining = lic.daysRemaining ?? (lic.valid ? 30 : 0);
  if (lic.isMaster) {
    daysRemaining = 99999;
  } else if (syncRow?.serverExpiresAt && syncRow.serverExpiresAt.getTime() > 0) {
    daysRemaining = Math.max(
      0,
      Math.ceil((syncRow.serverExpiresAt.getTime() - effectiveNowMs) / 86_400_000)
    );
  }

  let hardStopReason: string | null = null;
  if (!lic.valid) {
    hardStopReason = lic.code || 'INVALID_LICENSE';
  } else if (syncRow?.hardStopReason === 'EXPIRED') {
    hardStopReason = 'EXPIRED';
  } else if (!lic.isMaster && (daysRemaining <= 0 || (typeof lic.daysRemaining === 'number' && lic.daysRemaining <= 0))) {
    hardStopReason = 'EXPIRED';
  } else if (dailySent >= maxMessagesPerDay) {
    hardStopReason = 'DAILY_LIMIT_REACHED';
  }

  return {
    dailySent,
    maxMessagesPerDay,
    remaining: Math.max(0, maxMessagesPerDay - dailySent),
    maxSessions: entitlements.maxSessions,
    allowAiAutoReply: entitlements.allowAiAutoReply,
    allowGroupSuite: entitlements.allowGroupSuite,
    daysRemaining,
    serverTotalUsed: Math.max(0, syncRow?.serverTotalUsed || 0) + pendingUsageDelta,
    pendingUsageDelta,
    lastSyncedAt: syncRow?.lastSyncedAt ? syncRow.lastSyncedAt.toISOString() : null,
    hardStopReason,
  };
}

export async function incrementDailySentCount(by: number = 1): Promise<number> {
  const delta = Math.max(1, Math.floor(by));
  let effectiveNowMs = Date.now();
  let nextPending = delta;

  try {
    let existingSync = await prisma.usageSyncState.findUnique({ where: { id: 'default' } });
    effectiveNowMs = Math.max(Date.now(), Number(existingSync?.serverTimeMs || 0));
    const today = new Date(effectiveNowMs).toISOString().slice(0, 10);

    // Avoid mixing yesterday's unflushed sends into today's UTC quota bucket
    if (
      existingSync &&
      existingSync.quotaDate &&
      existingSync.quotaDate !== today &&
      Math.max(0, existingSync.pendingUsageDelta || 0) > 0 &&
      process.env.NODE_ENV !== 'test'
    ) {
      await syncLicenseAndUsageWithServer({ force: true }).catch(() => {});
      existingSync = await prisma.usageSyncState.findUnique({ where: { id: 'default' } });
    }

    const prevPending = Math.max(0, existingSync?.pendingUsageDelta || 0);
    nextPending = prevPending + delta;
    const nextQuotaDate = prevPending === 0 ? today : existingSync?.quotaDate || today;

    await prisma.usageSyncState.upsert({
      where: { id: 'default' },
      update: {
        pendingUsageDelta: nextPending,
        pendingBatchId: existingSync?.pendingBatchId || crypto.randomUUID(),
        quotaDate: nextQuotaDate,
      },
      create: {
        id: 'default',
        quotaDate: today,
        pendingUsageDelta: nextPending,
        pendingBatchId: crypto.randomUUID(),
      },
    });
  } catch {
    // Non-fatal SQLite error
  }

  const today = new Date(effectiveNowMs).toISOString().slice(0, 10);
  let nextLocalCount = delta;
  try {
    const existing = await prisma.systemSetting.findUnique({
      where: { id: 'default' },
      select: { dailySentCount: true, dailySentDate: true },
    });
    nextLocalCount =
      existing && existing.dailySentDate === today
        ? Math.max(0, existing.dailySentCount || 0) + delta
        : delta;

    await prisma.systemSetting.upsert({
      where: { id: 'default' },
      update: { dailySentCount: nextLocalCount, dailySentDate: today },
      create: { id: 'default', dailySentCount: nextLocalCount, dailySentDate: today },
    });
  } catch {
    // ignore
  }

  // Batched server flush immediately at 10 sends; debounce smaller AI/inbox batches so they still appear
  if (nextPending >= 10) {
    if (debouncedUsageSyncTimer) {
      clearTimeout(debouncedUsageSyncTimer);
      debouncedUsageSyncTimer = null;
    }
    void syncLicenseAndUsageWithServer({ force: true }).catch(() => {});
  } else {
    scheduleDebouncedUsageSync();
  }

  return nextLocalCount;
}

export function enforceSessionLimit(currentCount: number): {
  allowed: boolean;
  code?: string;
  limit: number;
  error?: string;
} {
  const { entitlements } = getEffectiveEntitlements();
  const limit = entitlements.maxSessions;
  if (currentCount >= limit) {
    void trackEvent('session_limit_hit');
    return {
      allowed: false,
      code: 'SESSION_LIMIT_REACHED',
      limit,
      error: `Your plan allows up to ${limit} WhatsApp session${limit === 1 ? '' : 's'}. Upgrade your license to connect more accounts.`,
    };
  }
  return { allowed: true, limit };
}

export async function enforceDailyMessageQuota(): Promise<{
  allowed: boolean;
  code?: string;
  limit: number;
  used: number;
  daysRemaining: number;
  error?: string;
}> {
  const snapshot = await getDailyUsageSnapshot();
  if (snapshot.hardStopReason === 'EXPIRED') {
    return {
      allowed: false,
      code: 'EXPIRED',
      limit: snapshot.maxMessagesPerDay,
      used: snapshot.dailySent,
      daysRemaining: snapshot.daysRemaining,
      error: 'Your subscription has expired (0 days remaining). Please renew your license to continue.',
    };
  }
  if (snapshot.hardStopReason && snapshot.hardStopReason !== 'DAILY_LIMIT_REACHED') {
    return {
      allowed: false,
      code: snapshot.hardStopReason,
      limit: snapshot.maxMessagesPerDay,
      used: snapshot.dailySent,
      daysRemaining: snapshot.daysRemaining,
      error: `License is not active (${snapshot.hardStopReason}). Please re-verify your subscription.`,
    };
  }
  if (snapshot.daysRemaining <= 0) {
    return {
      allowed: false,
      code: 'EXPIRED',
      limit: snapshot.maxMessagesPerDay,
      used: snapshot.dailySent,
      daysRemaining: snapshot.daysRemaining,
      error: 'Your subscription has expired (0 days remaining). Please renew your license to continue.',
    };
  }
  if (snapshot.dailySent >= snapshot.maxMessagesPerDay) {
    void trackEvent('daily_limit_hit');
    return {
      allowed: false,
      code: 'DAILY_LIMIT_REACHED',
      limit: snapshot.maxMessagesPerDay,
      used: snapshot.dailySent,
      daysRemaining: snapshot.daysRemaining,
      error: `Daily license message limit reached (${snapshot.dailySent}/${snapshot.maxMessagesPerDay}). Resets tomorrow (UTC) or contact support to raise your limit.`,
    };
  }
  return {
    allowed: true,
    limit: snapshot.maxMessagesPerDay,
    used: snapshot.dailySent,
    daysRemaining: snapshot.daysRemaining,
  };
}

export function enforceFeatureEntitlement(
  feature: 'ai' | 'groups' | 'duplicates' | 'hot_lead_alerts' | 'intent_radar'
): {
  allowed: boolean;
  code?: string;
  error?: string;
} {
  const { entitlements } = getEffectiveEntitlements();
  if (feature === 'ai' && !entitlements.allowAiAutoReply) {
    return {
      allowed: false,
      code: 'FEATURE_DISABLED',
      error: 'AI Auto-Reply is locked on your current plan. Upgrade to unlock.',
    };
  }
  if (feature === 'groups' && !entitlements.allowGroupSuite) {
    return {
      allowed: false,
      code: 'FEATURE_DISABLED',
      error: 'Group Suite tools are not enabled on your current license plan.',
    };
  }
  if (feature === 'duplicates' && entitlements.allowDuplicateCheck === false) {
    return {
      allowed: false,
      code: 'TRIAL_FEATURE_LOCKED',
      error: 'Duplicate-Send Protection is locked in Free Trial. Upgrade to unlock.',
    };
  }
  if (feature === 'hot_lead_alerts' && entitlements.allowHotLeadAlerts === false) {
    return {
      allowed: false,
      code: 'TRIAL_FEATURE_LOCKED',
      error: 'Hot Lead Alerts are locked in Free Trial. Upgrade to unlock.',
    };
  }
  if (feature === 'intent_radar' && entitlements.allowIntentRadar !== true) {
    return {
      allowed: false,
      code: 'TRIAL_FEATURE_LOCKED',
      error: 'Lead reply details and bulk retargeting are locked in Free Trial. Upgrade to unlock.',
    };
  }
  return { allowed: true };
}
