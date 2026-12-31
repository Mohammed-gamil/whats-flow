import axios from 'axios';
import {
  AutomationExecutionState,
  DelaySettings,
  ExecutionLog,
  RecipientQueueItem,
  SavedCampaignSummary,
} from '@/types/automation';
import { formatWhatsAppPhone } from '@/lib/phone-formatter';
import { WhatsAppService } from './whatsapp-service';
import { prisma } from '@/lib/prisma';
import { isDnc } from '@/lib/dnc-store';
import { recordCampaignSend } from '@/lib/lead-profile-store';
import { saveLeadReceipt } from '@/lib/receipt-store';
import {
  MIN_DELAY_SECONDS,
  computeJitterDelaySeconds,
  validateAndSanitizeDelay,
  validateAndSanitizeDelayRange,
} from '@/lib/automation-engine';
import { hasSpintax, resolveSpintax } from '@/lib/template-engine';
import { trackEvent } from '@/lib/telemetry';
import {
  enforceDailyMessageQuota,
  getEffectiveEntitlements,
  incrementDailySentCount,
  syncLicenseAndUsageWithServer,
} from '@/lib/license/entitlements';

const CAMPAIGN_JOB_ID = 'default';
const SAVED_CAMPAIGN_PREFIX = 'saved_';
const MAX_SAVED_CAMPAIGNS = 20;
const CONNECTED_STATUSES = new Set(['ready', 'working', 'connected', 'authenticated']);

function isSessionConnected(session: any): boolean {
  const status = String(session?.status || '').toLowerCase();
  return CONNECTED_STATUSES.has(status);
}

interface PersistedCampaignPayload extends AutomationExecutionState {
  delaySettings?: DelaySettings;
  defaultCountryCode?: string;
  simulateTyping?: boolean;
  sessionId?: string;
  scheduledAt?: string;
}

export interface StartRunnerOptions {
  sessionId?: string;
  sessionIds?: string[];
  scheduledAt?: string;
  campaignName?: string;
}

const globalForRunner = globalThis as unknown as {
  __csvAutomationRunner?: CsvAutomationRunner | null;
};

export class CsvAutomationRunner {
  private static instance: CsvAutomationRunner | null = null;

  private state: AutomationExecutionState = {
    status: 'idle',
    currentIndex: 0,
    totalRecipients: 0,
    sentCount: 0,
    failedCount: 0,
    skippedDncCount: 0,
    remainingSecondsForNext: 0,
    queue: [],
    logs: [],
  };

  private delaySettings: DelaySettings = {
    delaySeconds: 30,
    delayMinutes: 0.5,
    customSeconds: 30,
    minDelaySeconds: 25,
    maxDelaySeconds: 35,
    batchPauseEvery: 25,
    batchPauseMinutes: 5,
  };

  private defaultCountryCode: string = '20';
  private simulateTyping: boolean = true;
  private sessionId?: string;
  private sessionIds: string[] = [];
  private sessionRoundRobinCursor = 0;
  private scheduledAt?: string;
  private campaignName?: string;

  private runId: number = 0;
  private isPaused: boolean = false;
  private isStopped: boolean = false;
  private initialized: boolean = false;
  private loadPromise: Promise<void> | null = null;
  private recentSendTimestamps: number[] = [];
  private sleepCancelers: Set<() => void> = new Set();

  private constructor() {}

  public static getInstance(): CsvAutomationRunner {
    if (!CsvAutomationRunner.instance) {
      CsvAutomationRunner.instance = globalForRunner.__csvAutomationRunner || new CsvAutomationRunner();
      globalForRunner.__csvAutomationRunner = CsvAutomationRunner.instance;
    }
    return CsvAutomationRunner.instance;
  }

  public static resetInstanceForTesting(): void {
    const inst = CsvAutomationRunner.instance || globalForRunner.__csvAutomationRunner;
    if (inst) {
      inst.runId += 1;
      inst.isStopped = true;
      inst.cancelActiveSleeps();
    }
    CsvAutomationRunner.instance = null;
    globalForRunner.__csvAutomationRunner = null;
  }

  private cancelActiveSleeps(): void {
    for (const cancel of this.sleepCancelers) {
      cancel();
    }
    this.sleepCancelers.clear();
  }

  private waitOneSecondOrCancel(): Promise<void> {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.sleepCancelers.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, 1000);
      if (typeof timer.unref === 'function') timer.unref();
      this.sleepCancelers.add(finish);
    });
  }

  private async loadState(): Promise<void> {
    if (this.initialized) return;
    if (!this.loadPromise) {
      this.loadPromise = this.performLoadState().finally(() => {
        this.loadPromise = null;
      });
    }
    await this.loadPromise;
  }

  private async performLoadState(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    try {
      const job = await prisma.campaignJob.findUnique({
        where: { id: CAMPAIGN_JOB_ID },
      });

      if (job && job.stateJson) {
        const saved = JSON.parse(job.stateJson) as PersistedCampaignPayload;
        if (saved && Array.isArray(saved.queue)) {
          let recoveredFromCrash = false;

          // Crash recovery: if server restarted while running/scheduled, pause cleanly and requeue in-flight items
          if (saved.status === 'running' || saved.status === 'scheduled') {
            saved.status = 'paused';
            saved.remainingSecondsForNext = 0;
            saved.actualDelaySeconds = 0;
            saved.nextSendAt = undefined;
            saved.delayKind = undefined;
            recoveredFromCrash = true;
          }

          saved.queue = saved.queue.map((item) =>
            item.status === 'sending' ? { ...item, status: 'queued' } : item
          );

          this.state = {
            status: saved.status || 'idle',
            currentIndex: saved.currentIndex || 0,
            totalRecipients: saved.queue.length,
            sentCount: saved.queue.filter((q) => q.status === 'sent').length,
            failedCount: saved.queue.filter((q) => q.status === 'failed').length,
            skippedDncCount: saved.queue.filter((q) => q.status === 'skipped_dnc').length,
            remainingSecondsForNext: saved.remainingSecondsForNext || 0,
            actualDelaySeconds: saved.actualDelaySeconds || 0,
            nextSendAt: saved.nextSendAt,
            delayKind: saved.delayKind,
            queue: saved.queue,
            logs: Array.isArray(saved.logs) ? saved.logs : [],
            campaignId: saved.campaignId,
            campaignName: saved.campaignName,
            sessionId: saved.sessionId || job.sessionId || undefined,
            scheduledAt:
              saved.scheduledAt ||
              (job.scheduledAt ? job.scheduledAt.toISOString() : undefined),
            startedAt: saved.startedAt,
            completedAt: saved.completedAt,
          };

          if (saved.delaySettings) {
            this.delaySettings = this.sanitizeDelaySettings(saved.delaySettings);
          }
          if (saved.defaultCountryCode) {
            this.defaultCountryCode = saved.defaultCountryCode;
          }
          if (typeof saved.simulateTyping === 'boolean') {
            this.simulateTyping = saved.simulateTyping;
          }
          this.sessionId = this.state.sessionId;
          this.scheduledAt = this.state.scheduledAt;
          this.campaignName = this.state.campaignName;

          // Seed recent hourly send timestamps from persisted queue
          const oneHourAgo = Date.now() - 3600_000;
          this.recentSendTimestamps = this.state.queue
            .filter((q) => q.status === 'sent' && q.sentAt)
            .map((q) => new Date(q.sentAt!).getTime())
            .filter((ts) => Number.isFinite(ts) && ts >= oneHourAgo);

          if (recoveredFromCrash) {
            this.addLog(
              'warning',
              '🔄 Recovered campaign checkpoint from SQLite after restart. Any in-flight items were reset to queued; click Resume to continue.'
            );
            await this.persistState();
          }
        }
      }
    } catch (e) {
      console.warn('[CsvAutomationRunner] failed to load state from SQLite CampaignJob:', e);
    }
  }

  private async persistState(targetId: string = CAMPAIGN_JOB_ID): Promise<void> {
    try {
      const toSave: PersistedCampaignPayload = {
        ...this.state,
        campaignName: this.campaignName,
        sessionId: this.sessionId,
        scheduledAt: this.scheduledAt,
        delaySettings: this.delaySettings,
        defaultCountryCode: this.defaultCountryCode,
        simulateTyping: this.simulateTyping,
      };
      const serialized = JSON.stringify(toSave);
      const parsedSchedule =
        this.scheduledAt && !isNaN(Date.parse(this.scheduledAt))
          ? new Date(this.scheduledAt)
          : null;

      await prisma.campaignJob.upsert({
        where: { id: targetId },
        update: {
          status: this.state.status,
          sessionId: this.sessionId || null,
          scheduledAt: parsedSchedule,
          stateJson: serialized,
        },
        create: {
          id: targetId,
          status: this.state.status,
          sessionId: this.sessionId || null,
          scheduledAt: parsedSchedule,
          stateJson: serialized,
        },
      });
    } catch (e) {
      console.warn('[CsvAutomationRunner] failed to persist state to SQLite CampaignJob:', e);
    }
  }

  private buildSavedSummary(
    id: string,
    payload: PersistedCampaignPayload,
    updatedAt: Date
  ): SavedCampaignSummary {
    const queue = Array.isArray(payload.queue) ? payload.queue : [];
    const sentCount = queue.filter((q) => q.status === 'sent').length;
    const failedCount = queue.filter((q) => q.status === 'failed').length;
    const skippedDncCount = queue.filter(
      (q) => q.status === 'skipped_dnc' || q.status === 'skipped'
    ).length;
    const queuedCount = queue.filter(
      (q) => q.status === 'queued' || q.status === 'sending'
    ).length;

    return {
      id,
      name:
        payload.campaignName ||
        `Campaign (${queue.length} recipient${queue.length === 1 ? '' : 's'})`,
      status: payload.status || 'paused',
      totalRecipients: queue.length,
      sentCount,
      failedCount,
      skippedDncCount,
      queuedCount,
      sessionId: payload.sessionId,
      defaultCountryCode: payload.defaultCountryCode,
      updatedAt: updatedAt.toISOString(),
      startedAt: payload.startedAt,
    };
  }

  /**
   * Saves a snapshot of the current campaign's progress so the user can switch to another Excel/CSV
   * and resume this one later without losing sent/failed/queued state.
   */
  public async saveCurrentCampaign(name?: string): Promise<SavedCampaignSummary | null> {
    await this.loadState();
    if (!this.state.queue || this.state.queue.length === 0) {
      return null;
    }

    const wasActive = this.state.status === 'running' || this.state.status === 'scheduled';
    if (wasActive) {
      this.runId += 1;
      this.isPaused = true;
      this.cancelActiveSleeps();
    }

    const snapshotQueue = this.state.queue.map((item) =>
      item.status === 'sending' ? { ...item, status: 'queued' as const } : item
    );
    const snapshotStatus: AutomationExecutionState['status'] =
      wasActive ? 'paused' : this.state.status === 'idle' ? 'paused' : this.state.status;

    const resolvedName =
      (name && name.trim()) ||
      this.campaignName ||
      `Campaign ${new Date().toLocaleDateString()} (${snapshotQueue.length})`;

    const snapshotState: PersistedCampaignPayload = {
      ...this.state,
      status: snapshotStatus,
      remainingSecondsForNext: 0,
      queue: snapshotQueue,
      campaignName: resolvedName,
      sessionId: this.sessionId,
      scheduledAt: this.scheduledAt,
      delaySettings: this.delaySettings,
      defaultCountryCode: this.defaultCountryCode,
      simulateTyping: this.simulateTyping,
    };

    const savedId = `${SAVED_CAMPAIGN_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    try {
      await prisma.campaignJob.upsert({
        where: { id: savedId },
        update: {
          status: snapshotStatus,
          sessionId: this.sessionId || null,
          scheduledAt: null,
          stateJson: JSON.stringify(snapshotState),
        },
        create: {
          id: savedId,
          status: snapshotStatus,
          sessionId: this.sessionId || null,
          scheduledAt: null,
          stateJson: JSON.stringify(snapshotState),
        },
      });

      // Prune oldest saved campaigns beyond MAX_SAVED_CAMPAIGNS
      if (typeof prisma.campaignJob?.findMany === 'function') {
        const allSaved = await prisma.campaignJob.findMany({
          where: { id: { startsWith: SAVED_CAMPAIGN_PREFIX } },
          orderBy: { updatedAt: 'desc' },
          select: { id: true },
        });
        if (allSaved.length > MAX_SAVED_CAMPAIGNS && typeof prisma.campaignJob?.deleteMany === 'function') {
          const toDelete = allSaved.slice(MAX_SAVED_CAMPAIGNS).map((r) => r.id);
          await prisma.campaignJob.deleteMany({ where: { id: { in: toDelete } } });
        }
      }
    } catch (e) {
      console.warn('[CsvAutomationRunner] failed to save campaign snapshot:', e);
    }

    if (wasActive) {
      this.state.status = 'paused';
      this.state.remainingSecondsForNext = 0;
      this.state.queue = snapshotQueue;
      this.addLog('warning', `💾 Campaign "${resolvedName}" paused & saved to history.`);
      await this.persistState();
    }

    return this.buildSavedSummary(savedId, snapshotState, new Date());
  }

  public async listSavedCampaigns(): Promise<SavedCampaignSummary[]> {
    if (typeof prisma.campaignJob?.findMany !== 'function') return [];
    try {
      const rows = await prisma.campaignJob.findMany({
        where: { id: { startsWith: SAVED_CAMPAIGN_PREFIX } },
        orderBy: { updatedAt: 'desc' },
        take: MAX_SAVED_CAMPAIGNS,
      });
      const summaries: SavedCampaignSummary[] = [];
      for (const row of rows) {
        try {
          const parsed = JSON.parse(row.stateJson) as PersistedCampaignPayload;
          if (parsed && Array.isArray(parsed.queue) && parsed.queue.length > 0) {
            summaries.push(this.buildSavedSummary(row.id, parsed, row.updatedAt));
          }
        } catch {
          // ignore malformed snapshot
        }
      }
      return summaries;
    } catch (e) {
      console.warn('[CsvAutomationRunner] failed to list saved campaigns:', e);
      return [];
    }
  }

  public async restoreSavedCampaign(savedId: string): Promise<AutomationExecutionState> {
    await this.loadState();
    if (!savedId || !savedId.startsWith(SAVED_CAMPAIGN_PREFIX)) {
      throw new Error('Invalid saved campaign ID');
    }

    const row = await prisma.campaignJob.findUnique({ where: { id: savedId } });
    if (!row || !row.stateJson) {
      throw new Error('Saved campaign not found');
    }

    // Auto-save current campaign progress if it has a non-idle queue
    if (this.state.queue.length > 0 && this.state.status !== 'idle') {
      await this.saveCurrentCampaign();
    }

    // Halt any active loop
    this.runId += 1;
    this.isPaused = true;
    this.isStopped = false;
    this.cancelActiveSleeps();

    const saved = JSON.parse(row.stateJson) as PersistedCampaignPayload;
    const restoredQueue = (Array.isArray(saved.queue) ? saved.queue : []).map((item) =>
      item.status === 'sending' ? { ...item, status: 'queued' as const } : item
    );
    const hasRemaining = restoredQueue.some((q) => q.status === 'queued');
    const restoredStatus: AutomationExecutionState['status'] =
      saved.status === 'completed' || !hasRemaining ? 'completed' : 'paused';

    this.delaySettings = this.sanitizeDelaySettings(saved.delaySettings);
    this.defaultCountryCode = saved.defaultCountryCode || '20';
    this.simulateTyping = typeof saved.simulateTyping === 'boolean' ? saved.simulateTyping : true;
    this.sessionId = saved.sessionId || row.sessionId || undefined;
    this.scheduledAt = undefined;
    this.campaignName = saved.campaignName;

    this.state = {
      status: restoredStatus,
      currentIndex: saved.currentIndex || 0,
      totalRecipients: restoredQueue.length,
      sentCount: restoredQueue.filter((q) => q.status === 'sent').length,
      failedCount: restoredQueue.filter((q) => q.status === 'failed').length,
      skippedDncCount: restoredQueue.filter(
        (q) => q.status === 'skipped_dnc' || q.status === 'skipped'
      ).length,
      remainingSecondsForNext: 0,
      queue: restoredQueue,
      logs: Array.isArray(saved.logs) ? saved.logs : [],
      campaignName: saved.campaignName,
      sessionId: this.sessionId,
      startedAt: saved.startedAt,
      completedAt: saved.completedAt,
    };

    this.addLog(
      'info',
      `📂 Restored saved campaign "${saved.campaignName || savedId}" (${this.state.sentCount}/${this.state.totalRecipients} sent).${hasRemaining ? ' Click Resume to continue.' : ''}`
    );
    await this.persistState();
    return this.state;
  }

  public async deleteSavedCampaign(savedId: string): Promise<boolean> {
    if (!savedId || !savedId.startsWith(SAVED_CAMPAIGN_PREFIX)) return false;
    if (typeof prisma.campaignJob?.delete !== 'function') return false;
    try {
      await prisma.campaignJob.delete({ where: { id: savedId } });
      return true;
    } catch {
      return false;
    }
  }

  private sanitizeDelaySettings(input?: DelaySettings): DelaySettings {
    if (!input) {
      return { ...this.delaySettings };
    }
    const merged: DelaySettings = {
      ...this.delaySettings,
      ...input,
    };

    const rawBase =
      merged.delaySeconds && merged.delaySeconds > 0
        ? merged.delaySeconds
        : merged.delayMinutes && merged.delayMinutes > 0
        ? Math.round(merged.delayMinutes * 60)
        : 30;
    const baseCheck = validateAndSanitizeDelay(rawBase);

    const hasInputRange =
      typeof input.minDelaySeconds === 'number' ||
      typeof input.maxDelaySeconds === 'number';
    const hasExplicitBaseOnly =
      !hasInputRange &&
      (typeof input.delaySeconds === 'number' || typeof input.delayMinutes === 'number');

    let minRaw: number;
    let maxRaw: number;
    if (hasExplicitBaseOnly) {
      minRaw = Math.max(MIN_DELAY_SECONDS, Math.floor(baseCheck.sanitizedSeconds * 0.85));
      maxRaw = Math.max(minRaw, Math.ceil(baseCheck.sanitizedSeconds * 1.15));
    } else {
      minRaw =
        typeof merged.minDelaySeconds === 'number'
          ? merged.minDelaySeconds
          : baseCheck.sanitizedSeconds;
      maxRaw =
        typeof merged.maxDelaySeconds === 'number'
          ? merged.maxDelaySeconds
          : Math.max(minRaw, baseCheck.sanitizedSeconds);
    }
    const range = validateAndSanitizeDelayRange(minRaw, maxRaw);

    const batchEvery =
      typeof merged.batchPauseEvery === 'number' && !isNaN(merged.batchPauseEvery)
        ? Math.max(0, Math.round(merged.batchPauseEvery))
        : 25;
    const batchMinutes =
      typeof merged.batchPauseMinutes === 'number' && !isNaN(merged.batchPauseMinutes)
        ? Math.max(0, merged.batchPauseMinutes)
        : 5;

    return {
      delaySeconds: baseCheck.sanitizedSeconds,
      delayMinutes: baseCheck.sanitizedMinutes,
      customSeconds: baseCheck.totalSeconds,
      minDelaySeconds: range.minDelaySeconds,
      maxDelaySeconds: range.maxDelaySeconds,
      batchPauseEvery: batchEvery,
      batchPauseMinutes: batchMinutes,
    };
  }

  private syncCounts(): void {
    if (this.state.queue && this.state.queue.length > 0) {
      this.state.sentCount = this.state.queue.filter((q) => q.status === 'sent').length;
      this.state.failedCount = this.state.queue.filter((q) => q.status === 'failed').length;
      this.state.skippedDncCount = this.state.queue.filter((q) => q.status === 'skipped_dnc').length;
      this.state.totalRecipients = this.state.queue.length;
    } else {
      this.state.sentCount = 0;
      this.state.failedCount = 0;
      this.state.skippedDncCount = 0;
      this.state.totalRecipients = 0;
    }
  }

  private addLog(
    type: ExecutionLog['type'],
    message: string,
    recipientContact?: string,
    variationTitle?: string
  ): void {
    const newLog: ExecutionLog = {
      id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      type,
      message,
      recipientContact,
      variationTitle,
    };
    this.state.logs = [newLog, ...this.state.logs.slice(0, 99)];
  }

  public async getState(): Promise<{
    state: AutomationExecutionState;
    delaySettings: DelaySettings;
  }> {
    await this.loadState();
    this.syncCounts();
    if (
      (this.state.status === 'running' || this.state.status === 'scheduled') &&
      this.state.nextSendAt
    ) {
      const deadlineMs = Date.parse(this.state.nextSendAt);
      if (!isNaN(deadlineMs)) {
        this.state.remainingSecondsForNext = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      }
    }
    return {
      state: this.state,
      delaySettings: this.delaySettings,
    };
  }

  private async resolveGatewayUrl(): Promise<string> {
    // Prefer runtime environment variables (set by Electron/Docker) before SQLite fallback
    let targetUrl = process.env.OPENWA_GATEWAY_URL || process.env.OPENWA_URL || '';
    if (!targetUrl) {
      try {
        const settings = await WhatsAppService.getSettings();
        if (settings?.gatewayUrl) {
          targetUrl = settings.gatewayUrl;
        }
      } catch {
        // ignore DB fallback failure
      }
    }
    if (!targetUrl) {
      targetUrl = 'http://localhost:2785';
    }

    targetUrl = targetUrl.trim().replace(/\/+$/, '');
    if (!targetUrl.endsWith('/api')) {
      targetUrl = `${targetUrl}/api`;
    }
    return targetUrl;
  }

  private async notifyDisconnectAlert(reason: string): Promise<void> {
    try {
      await axios.post(
        'http://127.0.0.1:39281/notify',
        {
          title: 'WhatsApp Campaign Paused — Session Disconnected',
          body: reason,
          type: 'urgent',
        },
        { timeout: 1500 }
      );
    } catch {
      // Desktop notification bridge is optional / Electron-only
    }
  }

  private async checkSendCaps(): Promise<{
    allowed: boolean;
    reason?: string;
    dailyLimit: number;
    hourlyLimit: number;
    dailySent: number;
    hourlySent: number;
  }> {
    const today = new Date().toISOString().slice(0, 10);
    const licDailyLimit = getEffectiveEntitlements().entitlements.maxMessagesPerDay;
    let userDailyLimit = 250;
    let hourlyLimit = 45;
    let dailySent = 0;

    try {
      const setting = await prisma.systemSetting.findUnique({
        where: { id: 'default' },
        select: {
          dailySendLimit: true,
          hourlySendLimit: true,
          dailySentCount: true,
          dailySentDate: true,
        },
      });
      if (setting) {
        userDailyLimit = typeof setting.dailySendLimit === 'number' ? setting.dailySendLimit : 250;
        hourlyLimit = typeof setting.hourlySendLimit === 'number' ? setting.hourlySendLimit : 45;
        dailySent = setting.dailySentDate === today ? setting.dailySentCount || 0 : 0;
      }
    } catch {
      // Fall back to safe defaults if SystemSetting row isn't seeded yet
    }

    const quotaCheck = await enforceDailyMessageQuota();
    const skipUnactivatedInTest =
      process.env.NODE_ENV === 'test' &&
      (quotaCheck.code === 'UNACTIVATED' || quotaCheck.code === 'NO_LEASE');
    if (!quotaCheck.allowed && !skipUnactivatedInTest) {
      return {
        allowed: false,
        reason: quotaCheck.error || `License daily message limit (${quotaCheck.used}/${quotaCheck.limit}) reached`,
        dailyLimit: quotaCheck.limit,
        hourlyLimit,
        dailySent: quotaCheck.used,
        hourlySent: this.recentSendTimestamps.filter((ts) => ts >= Date.now() - 3600_000).length,
      };
    }

    const effectiveLicDailyLimit =
      skipUnactivatedInTest && licDailyLimit <= 0 ? userDailyLimit : licDailyLimit;
    const dailyLimit = Math.min(
      userDailyLimit > 0 ? userDailyLimit : effectiveLicDailyLimit,
      effectiveLicDailyLimit
    );
    const limitedByLicense =
      dailyLimit === effectiveLicDailyLimit &&
      (userDailyLimit <= 0 || effectiveLicDailyLimit <= userDailyLimit);

    const oneHourAgo = Date.now() - 3600_000;
    this.recentSendTimestamps = this.recentSendTimestamps.filter((ts) => ts >= oneHourAgo);
    const hourlySent = this.recentSendTimestamps.length;
    const effectiveDailySent = skipUnactivatedInTest ? dailySent : Math.max(dailySent, quotaCheck.used);

    if (dailyLimit > 0 && effectiveDailySent >= dailyLimit) {
      return {
        allowed: false,
        reason: limitedByLicense
          ? `License daily message limit (${effectiveDailySent}/${dailyLimit}) reached`
          : `Daily send cap (${effectiveDailySent}/${dailyLimit}) reached`,
        dailyLimit,
        hourlyLimit,
        dailySent: effectiveDailySent,
        hourlySent,
      };
    }

    if (hourlyLimit > 0 && hourlySent >= hourlyLimit) {
      return {
        allowed: false,
        reason: `Hourly send cap (${hourlySent}/${hourlyLimit}/hr) reached`,
        dailyLimit,
        hourlyLimit,
        dailySent: effectiveDailySent,
        hourlySent,
      };
    }

    return {
      allowed: true,
      dailyLimit,
      hourlyLimit,
      dailySent: effectiveDailySent,
      hourlySent,
    };
  }

  private async recordSuccessfulSend(): Promise<void> {
    this.recentSendTimestamps.push(Date.now());
    await incrementDailySentCount(1);
  }

  /**
   * Dispatches a single recipient message via OpenWA Gateway
   */
  public async dispatchSingleRecipient(
    item: RecipientQueueItem
  ): Promise<{ success: boolean; messageId?: string; renderedMessage?: string; error?: string; errorCode?: string }> {
    if (!item.recipientContact || item.recipientContact.trim() === '') {
      return {
        success: false,
        errorCode: 'EMPTY_PHONE',
        error: 'Recipient phone number is empty.',
      };
    }

    const cleanPhone = formatWhatsAppPhone(item.recipientContact, this.defaultCountryCode);
    if (!cleanPhone || cleanPhone.length < 6) {
      return {
        success: false,
        errorCode: 'INVALID_PHONE',
        error: `Invalid phone format: "${item.recipientContact}". Minimum 6 digits required.`,
      };
    }

    const targetUrl = await this.resolveGatewayUrl();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const key = WhatsAppService.getOpenWaApiKey();
    if (key) {
      headers['X-API-Key'] = key;
      headers['Authorization'] = `Bearer ${key}`;
    }

    try {
      // 1. Resolve connected/WORKING session from OpenWA Gateway (never pick a disconnected session)
      const listRes = await axios
        .get(`${targetUrl}/sessions`, { headers, timeout: 10000 })
        .catch(() => null);

      const sessions = Array.isArray(listRes?.data) ? listRes.data : [];
      let activeSessionId: string | null = null;
      let activeSessionLabel: string | undefined;

      if (this.sessionIds.length > 0) {
        const allowMulti = getEffectiveEntitlements().entitlements.allowMultiSessionCampaign !== false;
        const effectiveIds = allowMulti ? this.sessionIds : this.sessionIds.slice(0, 1);
        const wanted = new Set(effectiveIds);
        const connectedPool = sessions.filter(
          (s: any) =>
            isSessionConnected(s) && (wanted.has(s.id) || (s.name && wanted.has(s.name)))
        );
        if (connectedPool.length === 0) {
          return {
            success: false,
            errorCode: 'SESSION_DISCONNECTED',
            error: `None of the selected WhatsApp sessions (${effectiveIds.join(', ')}) are currently connected.`,
          };
        }
        const chosen = connectedPool[this.sessionRoundRobinCursor % connectedPool.length];
        this.sessionRoundRobinCursor = (this.sessionRoundRobinCursor + 1) % 1_000_000;
        activeSessionId = chosen.id;
        activeSessionLabel = chosen.name || chosen.phone || chosen.id;
      } else if (this.sessionId) {
        const chosen = sessions.find(
          (s: any) => s.id === this.sessionId || s.name === this.sessionId
        );
        if (!chosen || !isSessionConnected(chosen)) {
          return {
            success: false,
            errorCode: 'SESSION_DISCONNECTED',
            error: `Selected WhatsApp session "${this.sessionId}" is not connected (status: ${chosen?.status || 'not found'}).`,
          };
        }
        activeSessionId = chosen.id;
        activeSessionLabel = chosen.name || chosen.phone || chosen.id;
      } else {
        const readySess = sessions.find((s: any) => isSessionConnected(s));
        activeSessionId = readySess?.id || null;
        activeSessionLabel = readySess ? readySess.name || readySess.phone || readySess.id : undefined;
      }

      if (!activeSessionId) {
        return {
          success: false,
          errorCode: 'SESSION_DISCONNECTED',
          error:
            'No connected/WORKING WhatsApp session on Gateway. Please connect a session before sending.',
        };
      }

      item.sessionId = activeSessionId;
      item.sessionLabel = activeSessionLabel;

      const formattedChatId = `${cleanPhone}@c.us`;
      const messageText = hasSpintax(item.resolvedMessage)
        ? resolveSpintax(item.resolvedMessage)
        : item.resolvedMessage;

      const sendTypingPresence = (state: 'typing' | 'recording' | 'paused') => {
        if (!this.simulateTyping) return;
        axios
          .post(
            `${targetUrl}/sessions/${encodeURIComponent(activeSessionId!)}/chats/typing`,
            { chatId: formattedChatId, state },
            { headers, timeout: 4000 }
          )
          .catch((err) => {
            console.warn(
              `[CsvAutomationRunner] Presence (${state}) failed:`,
              err?.response?.data?.message || err?.message || err
            );
          });
      };

      const sleepWithPresence = async (totalMs: number, activeState: 'typing' | 'recording' = 'typing') => {
        if (totalMs <= 0) return;
        if (this.simulateTyping) {
          sendTypingPresence(activeState);
        }
        const chunkMs = 500;
        const refreshEveryMs = 3000;
        let elapsed = 0;
        let sinceRefresh = 0;

        while (elapsed < totalMs) {
          if (this.state.status !== 'running') {
            break;
          }
          const sleepMs = Math.min(chunkMs, totalMs - elapsed);
          await new Promise((resolve) => setTimeout(resolve, sleepMs));
          elapsed += sleepMs;
          sinceRefresh += sleepMs;

          if (
            this.simulateTyping &&
            elapsed < totalMs &&
            sinceRefresh >= refreshEveryMs &&
            this.state.status === 'running'
          ) {
            sendTypingPresence(activeState);
            sinceRefresh = 0;
          }
        }

        if (this.simulateTyping) {
          sendTypingPresence('paused');
        }
      };

      const campaignKeyPrefix = (this.state.campaignId || 'camp').replace(/[^a-zA-Z0-9_-]/g, '');
      const itemKeyPrefix = String(item.id || cleanPhone).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);

      const buildStepHeaders = (stepIndex: number): Record<string, string> => ({
        ...headers,
        'Idempotency-Key': `wf_${campaignKeyPrefix}_${itemKeyPrefix}_s${stepIndex}`,
      });

      const isSendSuccess = (res: any) =>
        (res.status >= 200 && res.status < 300) ||
        !!res.data?.messageId ||
        !!res.data?.id ||
        res.data?.success === true;

      const extractMsgId = (res: any) =>
        res.data?.messageId || res.data?.id || res.data?.key?.id;

      const dispatchOneStep = async (
        stepText: string,
        media: {
          imageUrl?: string;
          audioUrl?: string;
          documentUrl?: string;
          documentFilename?: string;
        },
        waitMs: number,
        isFollowUp: boolean,
        stepIndex: number
      ): Promise<{ success: boolean; messageId?: string; errorCode?: string; error?: string }> => {
        const hasAudio = !!(media.audioUrl && media.audioUrl.trim());
        const hasDocument = !!(media.documentUrl && media.documentUrl.trim());
        const hasImage = !!(media.imageUrl && media.imageUrl.trim());
        const presenceState: 'typing' | 'recording' = hasAudio ? 'recording' : 'typing';
        const stepHeaders = buildStepHeaders(stepIndex);

        let presenceSimulated = false;
        const simulateOnce = async () => {
          if (presenceSimulated) return;
          presenceSimulated = true;
          if (isFollowUp) {
            if (waitMs > 0) {
              await sleepWithPresence(waitMs, presenceState);
            }
          } else if (this.simulateTyping) {
            const typingMs = Math.min(Math.max((stepText.length || 10) * 35, 1200), 4000);
            await sleepWithPresence(typingMs, presenceState);
          }
        };

        // 1. Voice note (PTT audio)
        if (hasAudio) {
          await simulateOnce();
          const audioRes = await axios
            .post(
              `${targetUrl}/sessions/${encodeURIComponent(activeSessionId!)}/messages/send-audio`,
              {
                chatId: formattedChatId,
                url: media.audioUrl!.trim(),
                ptt: true,
              },
              { headers: stepHeaders, timeout: 60000 }
            )
            .catch((err) => ({
              data: err.response?.data || { success: false, error: err.message },
              status: err.response?.status || 500,
            }));

          if (isSendSuccess(audioRes)) {
            return { success: true, messageId: extractMsgId(audioRes) };
          }
          const rawErr = audioRes.data?.message || audioRes.data?.error;
          return {
            success: false,
            errorCode: `HTTP_${audioRes.status}`,
            error: String(Array.isArray(rawErr) ? rawErr.join(', ') : rawErr || `Audio send failed (${audioRes.status})`),
          };
        }

        // 2. Document / PDF
        if (hasDocument) {
          await simulateOnce();
          const docUrl = media.documentUrl!.trim();
          const fallbackName = docUrl.split('/').pop()?.split('?')[0] || 'document.pdf';
          const docRes = await axios
            .post(
              `${targetUrl}/sessions/${encodeURIComponent(activeSessionId!)}/messages/send-document`,
              {
                chatId: formattedChatId,
                url: docUrl,
                filename: media.documentFilename?.trim() || fallbackName,
                caption: stepText || '',
              },
              { headers: stepHeaders, timeout: 60000 }
            )
            .catch((err) => ({
              data: err.response?.data || { success: false, error: err.message },
              status: err.response?.status || 500,
            }));

          if (isSendSuccess(docRes)) {
            return { success: true, messageId: extractMsgId(docRes) };
          }
          const rawErr = docRes.data?.message || docRes.data?.error;
          return {
            success: false,
            errorCode: `HTTP_${docRes.status}`,
            error: String(Array.isArray(rawErr) ? rawErr.join(', ') : rawErr || `Document send failed (${docRes.status})`),
          };
        }

        // 3. Image (+ optional caption)
        if (hasImage) {
          await simulateOnce();

          const sendPayload = {
            chatId: formattedChatId,
            url: media.imageUrl!.trim(),
            caption: stepText || '',
          };

          const imgRes = await axios
            .post(
              `${targetUrl}/sessions/${encodeURIComponent(activeSessionId!)}/messages/send-image`,
              sendPayload,
              { headers: stepHeaders, timeout: 60000 }
            )
            .catch((err) => ({
              data: err.response?.data || { success: false, error: err.message },
              status: err.response?.status || 500,
            }));

          if (isSendSuccess(imgRes)) {
            return { success: true, messageId: extractMsgId(imgRes) };
          }

          console.warn(
            '[CsvAutomationRunner] Image send failed, falling back to text:',
            imgRes.data?.error || imgRes.data?.message || `Status ${imgRes.status}`
          );
          if (!stepText.trim()) {
            const rawErr = imgRes.data?.message || imgRes.data?.error;
            return {
              success: false,
              errorCode: `HTTP_${imgRes.status}`,
              error: String(Array.isArray(rawErr) ? rawErr.join(', ') : rawErr || `Image send failed (${imgRes.status})`),
            };
          }
        }

        // 4. Text message
        await simulateOnce();

        const textRes = await axios
          .post(
            `${targetUrl}/sessions/${encodeURIComponent(activeSessionId!)}/messages/send-text`,
            { chatId: formattedChatId, text: stepText },
            { headers: stepHeaders, timeout: 60000 }
          )
          .catch((err) => ({
            data: err.response?.data || { success: false, error: err.message },
            status: err.response?.status || 500,
          }));

        if (isSendSuccess(textRes)) {
          return { success: true, messageId: extractMsgId(textRes) };
        }

        const rawErr = textRes.data?.message || textRes.data?.error;
        const errText = Array.isArray(rawErr)
          ? rawErr.join(', ')
          : rawErr || `Gateway returned status ${textRes.status}`;

        return {
          success: false,
          errorCode: `HTTP_${textRes.status}`,
          error: String(errText),
        };
      };

      const firstResult = await dispatchOneStep(
        messageText,
        { imageUrl: item.imageUrl },
        0,
        false,
        0
      );
      if (!firstResult.success) {
        return firstResult;
      }

      const renderedParts: string[] = messageText.trim() ? [messageText] : [];
      let lastMessageId = firstResult.messageId;

      const entLimits = getEffectiveEntitlements().entitlements;
      const maxFollowUps =
        typeof entLimits.maxFollowUpSteps === 'number' ? entLimits.maxFollowUpSteps : 20;
      const allowMedia = entLimits.allowMediaSteps !== false;

      if (Array.isArray(item.resolvedSteps) && item.resolvedSteps.length > 0 && maxFollowUps > 0) {
        const allowedSteps = item.resolvedSteps.slice(0, maxFollowUps);
        for (let idx = 0; idx < allowedSteps.length; idx++) {
          if (this.state.status !== 'running') {
            break;
          }
          const step = allowedSteps[idx];
          const stepText = hasSpintax(step.content || '')
            ? resolveSpintax(step.content || '')
            : step.content || '';
          const stepImage = allowMedia ? step.imageUrl?.trim() || undefined : undefined;
          const stepAudio = allowMedia ? step.audioUrl?.trim() || undefined : undefined;
          const stepDoc = allowMedia ? step.documentUrl?.trim() || undefined : undefined;
          const stepDocName = allowMedia ? step.documentFilename?.trim() || undefined : undefined;
          if (!stepText.trim() && !stepImage && !stepAudio && !stepDoc) continue;

          const clampedDelaySec = Math.min(
            Math.max(Number.isFinite(step.delayBeforeSeconds) ? step.delayBeforeSeconds : 3, 1),
            60
          );
          const stepRes = await dispatchOneStep(
            stepText,
            {
              imageUrl: stepImage,
              audioUrl: stepAudio,
              documentUrl: stepDoc,
              documentFilename: stepDocName,
            },
            clampedDelaySec * 1000,
            true,
            idx + 1
          );
          if (!stepRes.success) {
            return {
              success: false,
              messageId: lastMessageId,
              errorCode: stepRes.errorCode,
              error: `Follow-up step failed: ${stepRes.error || 'Unknown error'}`,
              renderedMessage: renderedParts.join('\n\n'),
            };
          }
          if (stepRes.messageId) lastMessageId = stepRes.messageId;
          if (stepText.trim()) renderedParts.push(stepText);
        }
      }

      if (firstResult.success && lastMessageId) {
        void saveLeadReceipt(cleanPhone, {
          status: 'sent',
          messageId: lastMessageId,
          sessionId: activeSessionId || undefined,
          updatedAt: new Date().toISOString(),
        });
      }

      return {
        success: true,
        messageId: lastMessageId,
        renderedMessage: renderedParts.join('\n\n') || messageText,
      };
    } catch (err: any) {
      const errMsg =
        err.response?.data?.message ||
        err.response?.data?.error ||
        err.message ||
        'Gateway dispatch failed';
      return {
        success: false,
        errorCode: 'GATEWAY_ERROR',
        error: String(errMsg),
      };
    }
  }

  /**
   * Starts background automation job on the server (with optional sessionId & scheduledAt).
   */
  public async start(
    queue: RecipientQueueItem[],
    delaySettings?: DelaySettings,
    defaultCountryCode: string = '20',
    simulateTyping: boolean = true,
    options?: StartRunnerOptions
  ): Promise<AutomationExecutionState> {
    await this.loadState();

    // Sync subscription days & message quota with server before starting campaign
    if (process.env.NODE_ENV !== 'test') {
      await syncLicenseAndUsageWithServer({ force: true }).catch(() => {});
    }
    const preflightQuota = await enforceDailyMessageQuota();
    const skipUnactivatedInTest =
      process.env.NODE_ENV === 'test' &&
      (preflightQuota.code === 'UNACTIVATED' || preflightQuota.code === 'NO_LEASE');
    if (!preflightQuota.allowed && !skipUnactivatedInTest) {
      throw new Error(preflightQuota.error || 'Subscription limit reached or expired.');
    }

    // Zero-bypass enforcement for variation & follow-up caps (e.g., 3-day Free Trial)
    const startEntitlements = getEffectiveEntitlements().entitlements;
    const maxVarsAllowed =
      typeof startEntitlements.maxVariations === 'number' && startEntitlements.maxVariations > 0
        ? startEntitlements.maxVariations
        : null;
    if (maxVarsAllowed !== null) {
      const distinctVars = new Set(
        (queue || [])
          .map((q) => String(q.assignedVariation?.id || q.assignedVariation?.title || 'default').trim())
          .filter(Boolean)
      );
      if (distinctVars.size > maxVarsAllowed) {
        throw new Error(
          `Your current plan allows up to ${maxVarsAllowed} message variation${maxVarsAllowed === 1 ? '' : 's'}. Upgrade to use A/B variations.`
        );
      }
    }
    const maxFollowUpsAllowed =
      typeof startEntitlements.maxFollowUpSteps === 'number' && startEntitlements.maxFollowUpSteps >= 0
        ? startEntitlements.maxFollowUpSteps
        : null;
    if (maxFollowUpsAllowed !== null) {
      const exceedsFollowUp = (queue || []).some(
        (q) => Array.isArray(q.resolvedSteps) && q.resolvedSteps.length > maxFollowUpsAllowed
      );
      if (exceedsFollowUp) {
        throw new Error(
          `Your current plan allows up to ${maxFollowUpsAllowed} follow-up step${maxFollowUpsAllowed === 1 ? '' : 's'}. Upgrade to unlock multi-step sequences.`
        );
      }
    }

    // Auto-archive previous campaign progress before replacing it with a new Excel/CSV
    if (this.state.queue.length > 0 && this.state.status !== 'idle') {
      await this.saveCurrentCampaign();
    }

    this.runId += 1;
    const currentRunId = this.runId;
    this.isPaused = false;
    this.isStopped = false;

    this.delaySettings = this.sanitizeDelaySettings(delaySettings);
    this.defaultCountryCode = defaultCountryCode || '20';
    this.simulateTyping = simulateTyping;
    const normalizedIds = Array.isArray(options?.sessionIds)
      ? Array.from(new Set(options!.sessionIds.map((id) => String(id).trim()).filter(Boolean)))
      : [];
    this.sessionIds = normalizedIds;
    this.sessionId =
      normalizedIds.length === 1
        ? normalizedIds[0]
        : options?.sessionId
        ? String(options.sessionId).trim()
        : undefined;
    this.sessionRoundRobinCursor = 0;
    this.campaignName = options?.campaignName ? String(options.campaignName).trim() : undefined;

    const scheduledMs =
      options?.scheduledAt && !isNaN(Date.parse(options.scheduledAt))
        ? Date.parse(options.scheduledAt)
        : 0;
    const isFutureSchedule = scheduledMs > Date.now() + 1000;
    this.scheduledAt = isFutureSchedule ? new Date(scheduledMs).toISOString() : undefined;

    const initialScheduleRemaining = isFutureSchedule
      ? Math.max(1, Math.ceil((scheduledMs - Date.now()) / 1000))
      : 0;
    const campaignId = `camp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    this.state = {
      status: isFutureSchedule ? 'scheduled' : 'running',
      currentIndex: 0,
      totalRecipients: queue.length,
      sentCount: 0,
      failedCount: 0,
      skippedDncCount: 0,
      remainingSecondsForNext: initialScheduleRemaining,
      actualDelaySeconds: initialScheduleRemaining,
      nextSendAt: isFutureSchedule ? this.scheduledAt : undefined,
      delayKind: isFutureSchedule ? 'scheduled' : undefined,
      queue: queue.map((q) => ({
        ...q,
        status: 'queued',
        error: undefined,
        errorCode: undefined,
      })),
      logs: [],
      campaignId,
      campaignName: this.campaignName,
      sessionId: this.sessionId,
      sessionIds: this.sessionIds.length > 0 ? this.sessionIds : undefined,
      scheduledAt: this.scheduledAt,
      startedAt: isFutureSchedule ? undefined : new Date().toISOString(),
    };

    const minS = Math.max(MIN_DELAY_SECONDS, this.delaySettings.minDelaySeconds || 5);
    const maxS = Math.max(minS, this.delaySettings.maxDelaySeconds || minS);

    if (isFutureSchedule) {
      this.addLog(
        'info',
        `📅 Campaign scheduled for ${this.scheduledAt} (${queue.length} recipient(s), jitter ${minS}-${maxS}s).`
      );
    } else {
      this.addLog(
        'info',
        `🚀 Background server automation started for ${queue.length} recipient(s). Jitter delay: ${minS}-${maxS}s.`
      );
    }

    await this.persistState();

    const variationCount = Math.max(
      1,
      new Set(queue.map((q) => q.assignedVariation?.id || q.assignedVariation?.title || '1')).size
    );
    const hasAnySpintax = queue.some(
      (q) => hasSpintax(q.resolvedMessage || '') || hasSpintax(q.assignedVariation?.content || '')
    );
    const hasAnyImage = queue.some((q) => Boolean(q.assignedVariation?.imageUrl));
    void trackEvent('campaign_started', {
      variationsCount: variationCount,
      hasSpintax: hasAnySpintax,
      hasImage: hasAnyImage,
      isScheduled: isFutureSchedule,
    });

    const targetIndices = this.state.queue.map((_, i) => i);
    this.runExecutionLoop(targetIndices, currentRunId, scheduledMs).catch((err) => {
      console.error('[CsvAutomationRunner] run loop error:', err);
    });

    return this.state;
  }

  /**
   * Pauses the server-side runner.
   */
  public async pause(): Promise<AutomationExecutionState> {
    await this.loadState();
    this.isPaused = true;
    this.cancelActiveSleeps();
    this.state.status = 'paused';
    this.state.remainingSecondsForNext = 0;
    this.state.actualDelaySeconds = 0;
    this.state.nextSendAt = undefined;
    this.state.delayKind = undefined;
    this.addLog('warning', '⏸️ Server automation paused. Background worker halted.');
    await this.persistState();
    if (process.env.NODE_ENV !== 'test') {
      void syncLicenseAndUsageWithServer({ force: true }).catch(() => {});
    }
    void trackEvent('campaign_finished', {
      status: 'paused',
      recordStopPoint: true,
      sentIndex: this.state.sentCount,
      totalCount: this.state.totalRecipients,
      reason: 'user_pause',
    });
    return this.state;
  }

  /**
   * Resumes the server-side runner.
   */
  public async resume(): Promise<AutomationExecutionState> {
    await this.loadState();
    if (this.state.status !== 'paused') return this.state;

    this.runId += 1;
    const currentRunId = this.runId;
    this.isPaused = false;
    this.isStopped = false;
    this.state.status = 'running';
    if (!this.state.startedAt) {
      this.state.startedAt = new Date().toISOString();
    }

    const uncompletedIndices: number[] = [];
    this.state.queue.forEach((item, idx) => {
      if (item.status === 'sending') {
        this.state.queue[idx] = { ...item, status: 'queued' };
      }
      if (this.state.queue[idx].status === 'queued') {
        uncompletedIndices.push(idx);
      }
    });

    if (uncompletedIndices.length === 0) {
      this.state.status = 'completed';
      this.syncCounts();
      await this.persistState();
      return this.state;
    }

    this.addLog(
      'info',
      `▶️ Server automation resumed in background (${uncompletedIndices.length} remaining).`
    );
    await this.persistState();

    this.runExecutionLoop(uncompletedIndices, currentRunId, 0).catch((err) => {
      console.error('[CsvAutomationRunner] resume loop error:', err);
    });

    return this.state;
  }

  /**
   * Stops the server runner and resets any in-flight 'sending' items back to 'queued'.
   */
  public async stop(): Promise<AutomationExecutionState> {
    await this.loadState();
    this.runId += 1;
    this.isPaused = false;
    this.isStopped = true;
    this.cancelActiveSleeps();

    this.state.queue = this.state.queue.map((item) =>
      item.status === 'sending' ? { ...item, status: 'queued' } : item
    );
    this.state.status = 'stopped';
    this.state.remainingSecondsForNext = 0;
    this.state.actualDelaySeconds = 0;
    this.state.nextSendAt = undefined;
    this.state.delayKind = undefined;
    this.syncCounts();
    this.addLog('warning', '⏹️ Automation stopped by user.');
    await this.persistState();
    if (process.env.NODE_ENV !== 'test') {
      void syncLicenseAndUsageWithServer({ force: true }).catch(() => {});
    }
    void trackEvent('campaign_finished', {
      status: 'stopped',
      recordStopPoint: true,
      sentIndex: this.state.sentCount,
      totalCount: this.state.totalRecipients,
      reason: 'user_stop',
    });
    return this.state;
  }

  /**
   * Resends/Retries ALL failed numbers in background (guarded against concurrent running state).
   */
  public async retryFailed(delaySettings?: DelaySettings): Promise<AutomationExecutionState> {
    await this.loadState();
    if (this.state.status === 'running' || this.state.status === 'scheduled') {
      this.addLog('warning', '⚠️ Cannot retry failed items while campaign is actively running.');
      return this.state;
    }

    if (delaySettings) {
      this.delaySettings = this.sanitizeDelaySettings(delaySettings);
    }

    const failedIndices: number[] = [];
    this.state.queue.forEach((item, idx) => {
      if (item.status === 'failed') {
        failedIndices.push(idx);
        this.state.queue[idx] = {
          ...item,
          status: 'queued',
          error: undefined,
          errorCode: undefined,
        };
      }
    });

    if (failedIndices.length === 0) {
      return this.state;
    }

    this.syncCounts();
    this.runId += 1;
    const currentRunId = this.runId;
    this.isPaused = false;
    this.isStopped = false;
    this.state.status = 'running';

    this.addLog(
      'info',
      `🔄 Background retry started for ${failedIndices.length} failed number(s).`
    );
    await this.persistState();

    this.runExecutionLoop(failedIndices, currentRunId, 0).catch((err) => {
      console.error('[CsvAutomationRunner] retry loop error:', err);
    });

    return this.state;
  }

  /**
   * Retries a single failed recipient immediately (guarded against concurrent running state).
   */
  public async retrySingle(
    recipientId: string
  ): Promise<{ success: boolean; state: AutomationExecutionState; error?: string }> {
    await this.loadState();
    if (this.state.status === 'running' || this.state.status === 'scheduled') {
      return {
        success: false,
        state: this.state,
        error: 'Cannot retry a single recipient while campaign is running. Pause first.',
      };
    }

    const index = this.state.queue.findIndex((q) => q.id === recipientId);
    if (index === -1) {
      return { success: false, state: this.state, error: 'Recipient not found in queue' };
    }

    const item = this.state.queue[index];

    if (await isDnc(item.recipientContact, this.defaultCountryCode)) {
      this.state.queue[index] = {
        ...item,
        status: 'skipped_dnc',
        errorCode: 'DNC_BLOCKED',
        error: 'Blocked by Do-Not-Contact (DNC) blacklist',
      };
      this.syncCounts();
      this.addLog('warning', `[SKIPPED DNC] ${item.recipientContact} is on DNC blacklist.`, item.recipientContact);
      await this.persistState();
      return { success: false, state: this.state, error: 'Recipient is on DNC blacklist' };
    }

    this.state.queue[index] = {
      ...item,
      status: 'sending',
      error: undefined,
      errorCode: undefined,
    };
    this.addLog('step', `[RETRY SINGLE] Resending to ${item.recipientContact}...`, item.recipientContact);
    await this.persistState();

    const res = await this.dispatchSingleRecipient(item);
    const nowIso = new Date().toISOString();

    if (res.success) {
      await this.recordSuccessfulSend();
      void trackEvent('message_sent', { phone: item.recipientContact });
      this.state.queue[index] = {
        ...this.state.queue[index],
        status: 'sent',
        sentAt: nowIso,
        messageId: res.messageId,
        error: undefined,
        errorCode: undefined,
      };
      this.addLog(
        'success',
        `[SENT] Retry delivered to ${item.recipientContact} successfully!${res.messageId ? ` (ID: ${res.messageId})` : ''}`,
        item.recipientContact
      );
    } else {
      void trackEvent('message_failed');
      this.state.queue[index] = {
        ...this.state.queue[index],
        status: 'failed',
        error: res.error || 'Retry failed',
        errorCode: res.errorCode,
      };
      this.addLog(
        'error',
        `[FAILED] Retry to ${item.recipientContact} failed: ${res.error || 'Unknown error'}`,
        item.recipientContact
      );
    }

    this.syncCounts();
    await this.persistState();
    return { success: res.success, state: this.state, error: res.error };
  }

  private async sleepInterruptible(
    seconds: number,
    currentRunId: number,
    delayKind: 'jitter' | 'batch_cooldown' = 'jitter'
  ): Promise<boolean> {
    const actualDelay = Math.max(1, Math.round(seconds));
    const deadlineMs = Date.now() + actualDelay * 1000;
    this.state.actualDelaySeconds = actualDelay;
    this.state.nextSendAt = new Date(deadlineMs).toISOString();
    this.state.delayKind = delayKind;
    this.state.remainingSecondsForNext = actualDelay;
    await this.persistState();

    let lastPersistedRem = actualDelay;
    while (Date.now() < deadlineMs) {
      if (this.runId !== currentRunId || this.isPaused || this.isStopped) {
        return false;
      }
      await this.waitOneSecondOrCancel();
      if (this.runId !== currentRunId || this.isPaused || this.isStopped) {
        return false;
      }
      const remaining = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      this.state.remainingSecondsForNext = remaining;
      if (remaining === 0 || lastPersistedRem - remaining >= 5) {
        lastPersistedRem = remaining;
        await this.persistState();
      }
    }

    this.state.remainingSecondsForNext = 0;
    this.state.actualDelaySeconds = 0;
    this.state.nextSendAt = undefined;
    this.state.delayKind = undefined;
    return true;
  }

  /**
   * Background execution loop that runs on the server independently of the client.
   */
  private async runExecutionLoop(
    targetIndices: number[],
    currentRunId: number,
    scheduledMs: number = 0
  ): Promise<void> {
    try {
    // 0. Wait for scheduledAt if set in the future
    if (scheduledMs > Date.now()) {
      const initialSchedRem = Math.max(1, Math.ceil((scheduledMs - Date.now()) / 1000));
      this.state.actualDelaySeconds = initialSchedRem;
      this.state.nextSendAt = new Date(scheduledMs).toISOString();
      this.state.delayKind = 'scheduled';
      this.state.remainingSecondsForNext = initialSchedRem;
      while (Date.now() < scheduledMs) {
        if (this.runId !== currentRunId || this.isPaused || this.isStopped) {
          return;
        }
        const rem = Math.max(0, Math.ceil((scheduledMs - Date.now()) / 1000));
        this.state.remainingSecondsForNext = rem;
        if (rem % 5 === 0 || rem <= 1) {
          await this.persistState();
        }
        await this.waitOneSecondOrCancel();
      }
      if (this.runId !== currentRunId || this.isPaused || this.isStopped) {
        return;
      }
      this.state.status = 'running';
      this.state.startedAt = new Date().toISOString();
      this.state.remainingSecondsForNext = 0;
      this.state.actualDelaySeconds = 0;
      this.state.nextSendAt = undefined;
      this.state.delayKind = undefined;
      this.scheduledAt = undefined;
      this.state.scheduledAt = undefined;
      this.addLog('info', '🚀 Scheduled start time reached! Launching campaign...');
      await this.persistState();
    }

    let sentInBatch = 0;

    for (let step = 0; step < targetIndices.length; step++) {
      const index = targetIndices[step];

      if (this.runId !== currentRunId || this.isPaused || this.isStopped) {
        break;
      }

      const item = this.state.queue[index];
      if (!item) continue;

      // 1. DNC Blacklist Gate
      if (await isDnc(item.recipientContact, this.defaultCountryCode)) {
        this.state.currentIndex = index;
        this.state.queue[index] = {
          ...item,
          status: 'skipped_dnc',
          errorCode: 'DNC_BLOCKED',
          error: 'Blocked by Do-Not-Contact (DNC) blacklist',
        };
        this.syncCounts();
        this.addLog(
          'warning',
          `[SKIPPED DNC] Skipped ${item.recipientContact} (Do-Not-Contact blacklist).`,
          item.recipientContact,
          item.assignedVariation.title
        );
        await this.persistState();
        void trackEvent('message_skipped_dnc');
        continue;
      }

      // 2. Daily & Hourly Send Cap Gate
      const capCheck = await this.checkSendCaps();
      if (!capCheck.allowed) {
        this.isPaused = true;
        this.state.status = 'paused';
        this.state.remainingSecondsForNext = 0;
        this.addLog(
          'warning',
          `🛡️ ${capCheck.reason}. Campaign auto-paused to protect your WhatsApp account.`
        );
        await this.persistState();
        const isLicenseQuota = /license|plan/i.test(capCheck.reason || '');
        if (isLicenseQuota) void trackEvent('daily_limit_hit');
        void trackEvent('campaign_finished', {
          status: 'paused',
          recordStopPoint: true,
          sentIndex: this.state.sentCount,
          totalCount: this.state.totalRecipients,
          reason: isLicenseQuota ? 'license_daily_limit' : 'daily_cap',
        });
        break;
      }

      // 3. Mark sending
      this.state.currentIndex = index;
      this.state.remainingSecondsForNext = 0;
      this.state.queue[index] = {
        ...item,
        status: 'sending',
        error: undefined,
        errorCode: undefined,
      };
      this.addLog(
        'step',
        `[DISPATCH] (${step + 1}/${targetIndices.length}) Sending to ${item.recipientContact} using "${item.assignedVariation.title}"`,
        item.recipientContact,
        item.assignedVariation.title
      );
      await this.persistState();

      // 4. Dispatch
      const res = await this.dispatchSingleRecipient(item);

      if (this.runId !== currentRunId || this.isStopped) {
        if (this.isStopped && this.state.queue[index]?.status === 'sending') {
          this.state.queue[index] = { ...this.state.queue[index], status: 'queued' };
          this.syncCounts();
          await this.persistState();
        }
        break;
      }

      // If session disconnected mid-campaign, auto-pause & keep item queued so nothing is lost
      if (!res.success && res.errorCode === 'SESSION_DISCONNECTED') {
        this.state.queue[index] = {
          ...this.state.queue[index],
          status: 'queued',
          error: res.error,
          errorCode: res.errorCode,
        };
        this.isPaused = true;
        this.state.status = 'paused';
        this.state.remainingSecondsForNext = 0;
        this.syncCounts();
        this.addLog(
          'error',
          `⚠️ Session disconnected — campaign auto-paused without losing "${item.recipientContact}". Reconnect and click Resume.`,
          item.recipientContact
        );
        await this.persistState();
        void trackEvent('session_disconnect');
        void trackEvent('campaign_finished', {
          status: 'paused',
          recordStopPoint: true,
          sentIndex: this.state.sentCount,
          totalCount: this.state.totalRecipients,
          reason: 'session_disconnect',
        });
        void this.notifyDisconnectAlert(res.error || 'WhatsApp session disconnected');
        break;
      }

      // 5. Record outcome
      const nowIso = new Date().toISOString();
      if (res.success) {
        sentInBatch += 1;
        await this.recordSuccessfulSend();
        void trackEvent('message_sent', { phone: item.recipientContact });
        const finalMessageBody = res.renderedMessage || item.resolvedMessage;
        void recordCampaignSend({
          campaignId: this.state.campaignId || 'default',
          campaignName: this.state.campaignName || this.campaignName || 'Bulk Campaign',
          phone: item.recipientContact,
          variables: item.rowData,
          variationId: item.assignedVariation.id,
          variationTitle: item.assignedVariation.title,
          resolvedMessage: finalMessageBody,
          waMessageId: res.messageId,
          status: 'sent',
          defaultCountryCode: this.defaultCountryCode,
        });
        this.state.queue[index] = {
          ...this.state.queue[index],
          resolvedMessage: finalMessageBody,
          status: 'sent',
          sentAt: nowIso,
          messageId: res.messageId,
          error: undefined,
          errorCode: undefined,
        };
        this.addLog(
          'success',
          `[SENT] Delivered to ${item.recipientContact} successfully!${res.messageId ? ` (ID: ${res.messageId})` : ''}`,
          item.recipientContact
        );
      } else {
        void trackEvent('message_failed');
        this.state.queue[index] = {
          ...this.state.queue[index],
          status: 'failed',
          error: res.error || 'Send failed',
          errorCode: res.errorCode,
        };
        this.addLog(
          'error',
          `[FAILED] Delivery to ${item.recipientContact} failed: ${res.error || 'Unknown error'}`,
          item.recipientContact
        );
      }

      this.syncCounts();
      await this.persistState();

      // 6. Batch cool-down or randomized jitter delay before next message
      if (step < targetIndices.length - 1) {
        const batchEvery = this.delaySettings.batchPauseEvery ?? 25;
        const batchMinutes = this.delaySettings.batchPauseMinutes ?? 5;

        if (res.success && batchEvery > 0 && batchMinutes > 0 && sentInBatch % batchEvery === 0) {
          const pauseSeconds = Math.max(MIN_DELAY_SECONDS, Math.round(batchMinutes * 60));
          this.addLog(
            'info',
            `🧊 Batch Cool-Down: Sent ${sentInBatch} messages. Pausing ${batchMinutes} min (${pauseSeconds}s) for anti-ban safety...`
          );
          const completedWait = await this.sleepInterruptible(pauseSeconds, currentRunId, 'batch_cooldown');
          if (!completedWait) break;
        } else {
          const jitterDelay = computeJitterDelaySeconds(this.delaySettings);
          const minCfg = this.delaySettings.minDelaySeconds ?? this.delaySettings.delaySeconds;
          const maxCfg = this.delaySettings.maxDelaySeconds ?? minCfg;
          this.addLog(
            'info',
            `⏳ Anti-Ban Jitter Delay: Waiting ${jitterDelay}s (range ${minCfg}–${maxCfg}s) before next message...`
          );
          const completedWait = await this.sleepInterruptible(jitterDelay, currentRunId, 'jitter');
          if (!completedWait) break;
        }
      }
    }

    // 7. Completion handling
    if (this.runId === currentRunId && !this.isPaused && !this.isStopped) {
      this.syncCounts();
      const remainingFailed = this.state.failedCount;
      const finalSent = this.state.sentCount;
      const skippedDnc = this.state.skippedDncCount || 0;

      this.state.status = 'completed';
      this.state.remainingSecondsForNext = 0;
      this.state.completedAt = new Date().toISOString();
      this.addLog(
        remainingFailed > 0 ? 'warning' : 'success',
        remainingFailed > 0
          ? `⚠️ Background batch finished: ${finalSent} sent, ${remainingFailed} failed, ${skippedDnc} skipped (DNC). You can click "Resend to Failed" to retry.`
          : `🎉 Bulk automation completed successfully! ${finalSent} message(s) delivered${skippedDnc > 0 ? `, ${skippedDnc} skipped (DNC)` : ''}.`
      );
      await this.persistState();
      if (process.env.NODE_ENV !== 'test') {
        void syncLicenseAndUsageWithServer({ force: true }).catch(() => {});
      }
      void trackEvent('campaign_finished', { status: 'completed' });
    }
    } catch (err: any) {
      console.error('[CsvAutomationRunner] Fatal loop error:', err);
      if (this.runId === currentRunId) {
        this.isPaused = true;
        this.state.status = 'paused';
        this.state.remainingSecondsForNext = 0;
        this.state.queue = this.state.queue.map((item) =>
          item.status === 'sending' ? { ...item, status: 'queued' } : item
        );
        this.syncCounts();
        this.addLog(
          'error',
          `❌ Background automation paused due to server error: ${err?.message || String(err)}`
        );
        await this.persistState();
        void trackEvent('campaign_finished', {
          status: 'paused',
          recordStopPoint: true,
          sentIndex: this.state.sentCount,
          totalCount: this.state.totalRecipients,
          reason: 'server_error',
        });
      }
    }
  }
}
