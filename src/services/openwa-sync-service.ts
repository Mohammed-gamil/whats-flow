import axios from 'axios';
import { prisma } from '@/lib/prisma';
import { WhatsAppService } from '@/services/whatsapp-service';
import { jidToDigits } from '@/lib/chat-store';
import { checkAndApplyAutoDnc, recordInboundLeadReply } from '@/lib/lead-profile-store';

export interface SyncResult {
  synced: boolean;
  chatsUpserted: number;
  messagesAdded: number;
  repliesRecorded: number;
  reason?: string;
}

const MIN_SYNC_INTERVAL_MS = 12_000;
const PASSIVE_RADAR_INTERVAL_MS = 20_000;
let lastSyncAt = 0;
let syncInFlight: Promise<SyncResult> | null = null;
let passiveRadarTimer: ReturnType<typeof setInterval> | null = null;
let radarStartedAtMs = Date.now();
const ensuredWebhookSessions = new Set<string>();

function extractArray(data: any, keys: string[]): any[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    for (const key of keys) {
      if (Array.isArray(data[key])) return data[key];
    }
  }
  return [];
}

function parseTimestamp(raw: any): Date {
  if (!raw) return new Date();
  if (raw instanceof Date && !isNaN(raw.getTime())) return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // WhatsApp often uses epoch seconds; JS Date uses milliseconds
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    if (!isNaN(d.getTime())) return d;
  }
  if (typeof raw === 'string') {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
      const ms = asNum < 1e12 ? asNum * 1000 : asNum;
      const d = new Date(ms);
      if (!isNaN(d.getTime())) return d;
    }
    const parsed = new Date(raw);
    if (!isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function extractMessageBody(msg: any): string {
  const candidates = [
    msg?.body,
    msg?.text,
    msg?.caption,
    msg?.content,
    msg?.message?.conversation,
    msg?.message?.extendedTextMessage?.text,
    msg?.message?.imageMessage?.caption,
    msg?.message?.videoMessage?.caption,
    msg?.message?.documentMessage?.caption,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) return c.trim();
  }
  return '';
}

function isIgnorableChatId(chatId: string): boolean {
  if (!chatId) return true;
  const lower = chatId.toLowerCase();
  return (
    lower.includes('@broadcast') ||
    lower.includes('@newsletter') ||
    lower === 'status@broadcast' ||
    lower.endsWith('@g.us')
  );
}

function resolveMessageDirection(msg: any): 'inbound' | 'outbound' {
  if (msg?.fromMe === true || msg?.key?.fromMe === true) return 'outbound';
  const dir = String(msg?.direction || '').toLowerCase();
  if (dir === 'outgoing' || dir === 'outbound' || dir === 'out') return 'outbound';
  return 'inbound';
}

async function resolveActiveGatewaySession(): Promise<{
  base: string;
  headers: Record<string, string>;
  openwaUuid: string;
  dbSessionId: string;
} | null> {
  const settings = await WhatsAppService.getSettings();
  const base = WhatsAppService.getEffectiveGatewayUrl(settings.gatewayUrl);
  const apiKey = WhatsAppService.getOpenWaApiKey(settings.apiKey);
  const headers = WhatsAppService.getHeaders(apiKey);

  const listRes = await axios
    .get(`${base}/api/sessions`, { headers, timeout: 4000, validateStatus: () => true })
    .catch(() => null);

  if (!listRes || listRes.status >= 400) return null;
  const sessions = extractArray(listRes.data, ['sessions', 'data']);
  if (sessions.length === 0) return null;

  const isWorking = (s: any) => {
    const st = String(s?.status || s?.state || '').toUpperCase();
    return st === 'WORKING' || st === 'CONNECTED' || st === 'READY';
  };
  const active = sessions.find(isWorking) || null;
  if (!active || !active.id) return null;

  const openwaUuid = String(active.id);
  const externalSessionId = String(active.name || active.sessionId || openwaUuid);

  // Ensure a matching WhatsAppSession row exists in local Prisma SQLite
  let dbSession = await prisma.whatsAppSession.findFirst({
    where: { OR: [{ sessionId: externalSessionId }, { sessionId: openwaUuid }] },
  });
  if (!dbSession) {
    dbSession = await prisma.whatsAppSession.create({
      data: {
        sessionId: externalSessionId,
        engine: String(active.engine || 'baileys'),
        phoneNumber: active.phone || active.phoneNumber || null,
        status: 'WORKING',
      },
    });
  } else if (dbSession.status !== 'WORKING') {
    dbSession = await prisma.whatsAppSession.update({
      where: { id: dbSession.id },
      data: {
        status: 'WORKING',
        phoneNumber: active.phone || active.phoneNumber || dbSession.phoneNumber,
      },
    });
  }

  // Ensure live webhook is registered once per connected session
  if (!ensuredWebhookSessions.has(openwaUuid)) {
    ensuredWebhookSessions.add(openwaUuid);
    void WhatsAppService.ensureSessionWebhook(openwaUuid).catch(() => {});
  }

  return { base, headers, openwaUuid, dbSessionId: dbSession.id };
}

async function upsertOutreachByDigits(
  digits: string,
  dbSessionId: string,
  hint: {
    rawChatId: string;
    name?: string | null;
    lastMessage?: string | null;
    lastAt?: Date;
    unreadCount?: number;
    hasInbound?: boolean;
  },
  cache: Map<string, any>
) {
  if (cache.has(digits)) {
    const existing = cache.get(digits);
    const updates: Record<string, any> = {};
    if (!existing.recipientName && hint.name && hint.name.trim()) {
      updates.recipientName = hint.name.trim();
    }
    if (hint.lastAt && hint.lastAt.getTime() > new Date(existing.updatedAt).getTime()) {
      updates.updatedAt = hint.lastAt;
    }
    if (typeof hint.unreadCount === 'number' && hint.unreadCount > (existing.unreadCount ?? 0)) {
      updates.unreadCount = hint.unreadCount;
    }
    if (hint.hasInbound && existing.status === 'sent') {
      updates.status = 'replied';
    }
    if (Object.keys(updates).length > 0) {
      const updated = await prisma.whatsAppOutreach
        .update({ where: { id: existing.id }, data: updates })
        .catch(() => existing);
      cache.set(digits, updated);
      return updated;
    }
    return existing;
  }

  const canonicalPhone = `${digits}@c.us`;
  const created = await prisma.whatsAppOutreach.create({
    data: {
      leadId: `wa_${digits}`,
      leadType: 'inbound',
      contactPhone: canonicalPhone,
      recipientName: hint.name?.trim() || null,
      status: hint.hasInbound ? 'replied' : 'sent',
      initialHook: hint.lastMessage?.trim() || null,
      unreadCount: typeof hint.unreadCount === 'number' ? hint.unreadCount : 0,
      sessionId: dbSessionId,
      createdAt: hint.lastAt || new Date(),
      updatedAt: hint.lastAt || new Date(),
    },
  });
  cache.set(digits, created);
  return created;
}

async function runFullGatewaySync(isLivePoll: boolean = false): Promise<SyncResult> {
  const ctx = await resolveActiveGatewaySession();
  if (!ctx) {
    return {
      synced: false,
      chatsUpserted: 0,
      messagesAdded: 0,
      repliesRecorded: 0,
      reason: 'no_active_session',
    };
  }

  const { base, headers, openwaUuid, dbSessionId } = ctx;
  let chatsUpserted = 0;
  let messagesAdded = 0;
  let repliesRecorded = 0;

  // Build digits -> existing outreach cache so we never create duplicates
  const existingOutreaches = await prisma.whatsAppOutreach.findMany({
    orderBy: { updatedAt: 'desc' },
    take: 500,
  });
  const byDigits = new Map<string, any>();
  for (const o of existingOutreaches) {
    const d = jidToDigits(o.contactPhone);
    if (d && !byDigits.has(d)) {
      byDigits.set(d, o);
    }
  }

  // 1. Fetch ALL chats from OpenWA (includes chats started by customers, not just sent campaigns)
  const chatsRes = await axios
    .get(`${base}/api/sessions/${encodeURIComponent(openwaUuid)}/chats`, {
      headers,
      params: { limit: 100 },
      timeout: 6000,
      validateStatus: () => true,
    })
    .catch(() => null);

  if (chatsRes && chatsRes.status < 400) {
    const remoteChats = extractArray(chatsRes.data, ['data', 'chats', 'items']);
    for (const chat of remoteChats) {
      const rawChatId = String(chat?.id || chat?.chatId || '');
      if (isIgnorableChatId(rawChatId)) continue;
      const digits = jidToDigits(rawChatId);
      if (!digits || digits.length < 6) continue;

      const lastAt = parseTimestamp(chat?.timestamp);
      const before = byDigits.has(digits);
      await upsertOutreachByDigits(
        digits,
        dbSessionId,
        {
          rawChatId,
          name: typeof chat?.name === 'string' ? chat.name : null,
          lastMessage:
            typeof chat?.lastMessage === 'string'
              ? chat.lastMessage
              : typeof chat?.lastMessage?.body === 'string'
              ? chat.lastMessage.body
              : null,
          lastAt,
          unreadCount: typeof chat?.unreadCount === 'number' ? chat.unreadCount : undefined,
        },
        byDigits
      );
      if (!before) chatsUpserted += 1;
    }
  }

  // 2. Fetch recent messages across ALL chats (inlineMedia=false keeps RAM ultra-low)
  const msgsRes = await axios
    .get(`${base}/api/sessions/${encodeURIComponent(openwaUuid)}/messages`, {
      headers,
      params: { limit: 100, inlineMedia: 'false' },
      timeout: 8000,
      validateStatus: () => true,
    })
    .catch(() => null);

  if (msgsRes && msgsRes.status < 400) {
    const remoteMsgs = extractArray(msgsRes.data, ['data', 'messages', 'items']);
    // Preload known waMessageIds to avoid per-message SELECT queries
    const waIds = remoteMsgs
      .map((m) => String(m?.id || m?.messageId || m?.key?.id || '').trim())
      .filter(Boolean);

    const existingWaIds = new Set<string>();
    if (waIds.length > 0) {
      const found = await prisma.whatsAppMessage.findMany({
        where: { waMessageId: { in: waIds } },
        select: { waMessageId: true },
      });
      for (const f of found) {
        if (f.waMessageId) existingWaIds.add(f.waMessageId);
      }
    }

    // Process oldest -> newest so updatedAt and reply timing stay chronological
    const chronological = [...remoteMsgs].reverse();

    for (const msg of chronological) {
      const rawChatId = String(msg?.chatId || msg?.key?.remoteJid || msg?.from || msg?.to || '');
      if (isIgnorableChatId(rawChatId)) continue;
      const digits = jidToDigits(rawChatId);
      if (!digits || digits.length < 6) continue;

      const body = extractMessageBody(msg);
      if (!body) continue;

      const waMessageId = String(msg?.id || msg?.messageId || msg?.key?.id || '').trim();
      if (waMessageId && existingWaIds.has(waMessageId)) continue;

      const direction = resolveMessageDirection(msg);
      const createdAt = parseTimestamp(msg?.timestamp || msg?.createdAt);
      const senderName = typeof msg?.senderName === 'string' ? msg.senderName : null;
      const outreach = await upsertOutreachByDigits(
        digits,
        dbSessionId,
        {
          rawChatId,
          name: senderName,
          lastMessage: body,
          lastAt: createdAt,
          hasInbound: direction === 'inbound',
        },
        byDigits
      );

      // Avoid duplicates when waMessageId is missing
      if (!waMessageId) {
        const dup = await prisma.whatsAppMessage.findFirst({
          where: {
            outreachId: outreach.id,
            direction,
            body,
          },
          select: { id: true },
        });
        if (dup) continue;
      }

      await prisma.whatsAppMessage
        .create({
          data: {
            outreachId: outreach.id,
            direction,
            senderJid: direction === 'inbound' ? `${digits}@c.us` : 'me',
            body,
            msgType: String(msg?.type || 'text').toLowerCase() === 'text' ? 'text' : 'media',
            waMessageId: waMessageId || null,
            createdAt,
          },
        })
        .catch(() => null);

      if (waMessageId) existingWaIds.add(waMessageId);
      messagesAdded += 1;

      if (direction === 'inbound') {
        const isFreshLive =
          isLivePoll && createdAt.getTime() >= radarStartedAtMs - 15_000;
        const replyRes = await recordInboundLeadReply({
          phone: digits,
          replyBody: body,
          repliedAt: createdAt,
          senderName,
          waMessageId: waMessageId || null,
          messageTimestampMs: createdAt.getTime(),
          isLive: isFreshLive,
        }).catch(() => ({ matched: false }));

        if (replyRes?.matched) {
          repliesRecorded += 1;
        }

        await checkAndApplyAutoDnc({
          phone: digits,
          replyBody: body,
        }).catch(() => {});
      }
    }
  }

  lastSyncAt = Date.now();
  return {
    synced: true,
    chatsUpserted,
    messagesAdded,
    repliesRecorded,
  };
}

/**
 * Syncs all active WhatsApp chats & recent messages from OpenWA into local SQLite,
 * automatically updating My Leads response status and Auto-DNC even if webhooks were missed.
 */
export async function syncChatsFromGateway(options?: {
  force?: boolean;
  isLivePoll?: boolean;
}): Promise<SyncResult> {
  const now = Date.now();
  if (!options?.force && now - lastSyncAt < MIN_SYNC_INTERVAL_MS) {
    return {
      synced: false,
      chatsUpserted: 0,
      messagesAdded: 0,
      repliesRecorded: 0,
      reason: 'throttled',
    };
  }
  if (syncInFlight) return syncInFlight;

  syncInFlight = runFullGatewaySync(Boolean(options?.isLivePoll))
    .catch((err) => {
      console.warn('[OpenWaSyncService] Sync failed:', err?.message || err);
      return {
        synced: false,
        chatsUpserted: 0,
        messagesAdded: 0,
        repliesRecorded: 0,
        reason: err?.message || 'sync_error',
      };
    })
    .finally(() => {
      syncInFlight = null;
    });

  return syncInFlight;
}

/**
 * Starts the always-on passive inbound radar loop completely decoupled from campaign sending.
 * Monitors both campaign replies and organic inbound messages whenever a session is connected.
 */
export function startPassiveRadarLoop(): void {
  if (passiveRadarTimer) return;
  radarStartedAtMs = Date.now();
  passiveRadarTimer = setInterval(() => {
    void syncChatsFromGateway({ isLivePoll: true }).catch(() => {});
  }, PASSIVE_RADAR_INTERVAL_MS);
  if (typeof passiveRadarTimer.unref === 'function') {
    passiveRadarTimer.unref();
  }
  console.log('[OpenWaSyncService] Always-on passive radar loop started');
}

/**
 * Fetches latest message history for one specific chat from OpenWA when opened in the Inbox.
 */
export async function syncMessagesForOutreach(outreachId: string): Promise<number> {
  const outreach = await prisma.whatsAppOutreach.findUnique({ where: { id: outreachId } });
  if (!outreach) return 0;

  const ctx = await resolveActiveGatewaySession();
  if (!ctx) return 0;

  const digits = jidToDigits(outreach.contactPhone);
  if (!digits) return 0;

  const msgsRes = await axios
    .get(`${ctx.base}/api/sessions/${encodeURIComponent(ctx.openwaUuid)}/messages`, {
      headers: ctx.headers,
      params: { chatId: `${digits}@c.us`, limit: 50, inlineMedia: 'false' },
      timeout: 6000,
      validateStatus: () => true,
    })
    .catch(() => null);

  if (!msgsRes || msgsRes.status >= 400) return 0;

  const remoteMsgs = extractArray(msgsRes.data, ['data', 'messages', 'items']);
  const waIds = remoteMsgs
    .map((m) => String(m?.id || m?.messageId || m?.key?.id || '').trim())
    .filter(Boolean);

  const existingWaIds = new Set<string>();
  if (waIds.length > 0) {
    const found = await prisma.whatsAppMessage.findMany({
      where: { outreachId, waMessageId: { in: waIds } },
      select: { waMessageId: true },
    });
    for (const f of found) {
      if (f.waMessageId) existingWaIds.add(f.waMessageId);
    }
  }

  let added = 0;
  for (const msg of [...remoteMsgs].reverse()) {
    const body = extractMessageBody(msg);
    if (!body) continue;
    const waMessageId = String(msg?.id || msg?.messageId || msg?.key?.id || '').trim();
    if (waMessageId && existingWaIds.has(waMessageId)) continue;

    const direction = resolveMessageDirection(msg);
    const createdAt = parseTimestamp(msg?.timestamp || msg?.createdAt);

    await prisma.whatsAppMessage
      .create({
        data: {
          outreachId,
          direction,
          senderJid: direction === 'inbound' ? `${digits}@c.us` : 'me',
          body,
          msgType: String(msg?.type || 'text').toLowerCase() === 'text' ? 'text' : 'media',
          waMessageId: waMessageId || null,
          createdAt,
        },
      })
      .catch(() => null);

    if (waMessageId) existingWaIds.add(waMessageId);
    added += 1;

    if (direction === 'inbound') {
      await recordInboundLeadReply({
        phone: digits,
        replyBody: body,
        repliedAt: createdAt,
        waMessageId: waMessageId || null,
        messageTimestampMs: createdAt.getTime(),
        isLive: false,
      }).catch(() => {});
      await checkAndApplyAutoDnc({ phone: digits, replyBody: body }).catch(() => {});
    }
  }

  return added;
}
