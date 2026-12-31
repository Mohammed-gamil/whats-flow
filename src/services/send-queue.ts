import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { getKv, type Kv } from "@/lib/redis";
import {
  getChatMeta,
  getLastSentAt,
  normalizeChatKey,
  recordChatMessage,
  setLastSentAt,
} from "@/lib/chat-store";
import { WhatsAppService } from "./whatsapp-service";

export interface QueuedSend {
  id: string;
  outreachId: string;
  chatId: string;
  text: string;
  imageUrl?: string; // Optional image URL to send via OpenWA send-image
  kind: "hook" | "reply";
  createdAt: number;
  attempts: number;
}

const QUEUE_KEY = "wa:send:queue";
export const WORKER_LOCK_KEY = "wa:worker:lock";
export const WORKER_LOCK_TTL_SECONDS = 60;
export const WORKER_HEARTBEAT_MS = 20_000;
const INFLIGHT_PREFIX = "wa:send:inflight:";
const INFLIGHT_TTL_SECONDS = 300;
const MAX_ATTEMPTS = 5;
const POLL_MS = 2000;

export interface DrainOptions {
  token?: string;
  lockTtlSeconds?: number;
  heartbeatMs?: number;
}

function generateLockToken(): string {
  return randomUUID();
}

function inflightKeyFor(item: Pick<QueuedSend, "outreachId" | "kind">): string | null {
  if (item.kind !== "hook" || !item.outreachId) return null;
  return `${INFLIGHT_PREFIX}${item.outreachId}`;
}

async function clearInflightMarker(kv: Kv, item: Pick<QueuedSend, "outreachId" | "kind">): Promise<void> {
  const key = inflightKeyFor(item);
  if (!key) return;
  try {
    await kv.del(key);
  } catch {}
}

async function refreshInflightMarker(kv: Kv, item: Pick<QueuedSend, "outreachId" | "kind">): Promise<void> {
  const key = inflightKeyFor(item);
  if (!key) return;
  try {
    await kv.setex(key, INFLIGHT_TTL_SECONDS, "1");
  } catch {}
}

function randomBetween(minMs: number, maxMs: number): number {
  return Math.round(minMs + Math.random() * (maxMs - minMs));
}

export async function enqueueSend(item: Omit<QueuedSend, "id" | "createdAt" | "attempts">): Promise<boolean> {
  const kv = await getKv();
  const inflightKey = inflightKeyFor(item);
  if (inflightKey) {
    const claimed = await kv.setnx(inflightKey, "1", INFLIGHT_TTL_SECONDS);
    if (!claimed) {
      return false;
    }
  }
  const full: QueuedSend = {
    ...item,
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    createdAt: Date.now(),
    attempts: 0,
  };
  try {
    await kv.rpush(QUEUE_KEY, JSON.stringify(full));
  } catch (err) {
    if (inflightKey) {
      await kv.del(inflightKey).catch(() => {});
    }
    throw err;
  }
  return true;
}

export async function queueDepth(): Promise<number> {
  const kv = await getKv();
  return kv.llen(QUEUE_KEY);
}

async function computeDelayMs(chatId: string, delaySeconds: number, kind?: string): Promise<number> {
  if (kind === "reply") {
    return randomBetween(500, 1500);
  }

  if (kind === "hook") {
    const antiSpamDelay = randomBetween(8000, 18000);
    const lastSentAt = await getLastSentAt(chatId);
    if (lastSentAt > 0) {
      const elapsed = Date.now() - lastSentAt;
      return Math.max(300, antiSpamDelay - elapsed);
    }
    return antiSpamDelay;
  }

  const kv = await getKv();
  const lastSentRaw = await kv.get("wa:last-sent:global");
  const lastChatId = lastSentRaw || "";
  const lastSentAt = await getLastSentAt(chatId);

  const base = Math.max(2, delaySeconds || 5) * 1000;
  let delayMs: number;
  if (lastChatId && lastChatId === normalizeChatKey(chatId)) {
    delayMs = randomBetween(base * 0.4, base * 1.2);
  } else {
    delayMs = randomBetween(base * 0.8, base * 2.0);
  }

  if (lastSentAt > 0) {
    const elapsed = Date.now() - lastSentAt;
    delayMs = Math.max(delayMs, 1000 - elapsed);
  }
  return Math.max(300, delayMs);
}

async function markSent(chatId: string): Promise<void> {
  const kv = await getKv();
  await kv.set("wa:last-sent:global", normalizeChatKey(chatId));
  await setLastSentAt(chatId);
}

async function processItem(item: QueuedSend): Promise<boolean> {
  const outreach = await prisma.whatsAppOutreach.findUnique({
    where: { id: item.outreachId },
    include: { session: true },
  });
  if (!outreach) {
    console.warn(`[send-queue] outreach ${item.outreachId} not found, dropping`);
    return false;
  }

  let session = outreach.session;
  if (!session || !(await WhatsAppService.isSessionReady(session))) {
    const activeSession =
      (await prisma.whatsAppSession.findFirst({
        where: { status: { in: ["ready", "WORKING", "CONNECTED"] } },
        orderBy: { updatedAt: "desc" },
      })) ||
      (await prisma.whatsAppSession.findFirst({ orderBy: { createdAt: "desc" } }));
      
    if (!activeSession || !(await WhatsAppService.isSessionReady(activeSession))) {
      throw new Error(
        `WhatsApp session is not active/connected (status: ${session?.status || "none"}). Please scan QR code in WhatsApp Agent tab.`
      );
    }
    session = activeSession;
  }

  const settings = await WhatsAppService.getSettings();
  const delayMs = await computeDelayMs(item.chatId, settings.delaySeconds, item.kind);
  await new Promise((resolve) => setTimeout(resolve, delayMs));

  let sent: boolean;
  if (item.imageUrl && item.imageUrl.trim()) {
    sent = await WhatsAppService.sendImageViaGateway(session, item.chatId, item.imageUrl.trim(), item.text);
  } else {
    sent = await WhatsAppService.sendTextViaGateway(session, item.chatId, item.text);
  }
  if (!sent) {
    throw new Error("Gateway returned non-success status");
  }

  if (item.kind !== "reply") {
    const existing = await prisma.whatsAppMessage.findFirst({
      where: {
        outreachId: item.outreachId,
        direction: "outbound",
        body: item.text,
      },
    });
    if (!existing) {
      await prisma.whatsAppMessage.create({
        data: {
          outreachId: item.outreachId,
          direction: "outbound",
          senderJid: "agent",
          body: item.imageUrl ? `[Image: ${item.imageUrl}] ${item.text}` : item.text,
          msgType: item.imageUrl ? "media" : "text",
        },
      });
    }
  }

  await prisma.whatsAppOutreach.update({
    where: { id: item.outreachId },
    data: { status: "sent", updatedAt: new Date() },
  });
  await markSent(item.chatId);

  const meta = await getChatMeta(item.chatId);
  const senderJid = item.kind === "reply" ? "ai_sales_agent" : "agent";
  await recordChatMessage(
    item.chatId,
    { direction: "outbound", senderJid, body: item.imageUrl ? `[Image: ${item.imageUrl}] ${item.text}` : item.text, msgType: item.imageUrl ? "media" : "text" },
    {
      recipientName: outreach.recipientName || meta?.recipientName || undefined,
      outreachId: outreach.id,
    }
  );

  return true;
}

async function requeueWithBackoff(item: QueuedSend, error: string): Promise<void> {
  const kv = await getKv();
  item.attempts += 1;
  if (item.attempts >= MAX_ATTEMPTS) {
    console.error(`[send-queue] giving up on ${item.id} after ${MAX_ATTEMPTS} attempts: ${error}`);
    try {
      await prisma.whatsAppOutreach.update({
        where: { id: item.outreachId },
        data: { status: "failed", updatedAt: new Date() },
      });
    } catch {}
    await clearInflightMarker(kv, item);
    return;
  }
  await refreshInflightMarker(kv, item);
  await kv.rpush(QUEUE_KEY, JSON.stringify(item));
}

export async function drainQueueOnce(options?: DrainOptions): Promise<void> {
  const kv = await getKv();
  const lockTtlSeconds = options?.lockTtlSeconds ?? WORKER_LOCK_TTL_SECONDS;
  const heartbeatMs = options?.heartbeatMs ?? WORKER_HEARTBEAT_MS;
  const ownsLock = !options?.token;
  const token = options?.token ?? generateLockToken();

  if (ownsLock) {
    const acquired = await kv.setnx(WORKER_LOCK_KEY, token, lockTtlSeconds);
    if (!acquired) return;
  }

  let leaseLost = false;
  let renewing = false;
  const heartbeatTimer = setInterval(() => {
    if (leaseLost || renewing) return;
    renewing = true;
    void kv
      .extendLock(WORKER_LOCK_KEY, token, lockTtlSeconds)
      .then((extended) => {
        if (!extended) {
          leaseLost = true;
          clearInterval(heartbeatTimer);
          console.warn("[send-queue] worker lease lost during drain; stopping before next item");
        }
      })
      .catch((err) => {
        leaseLost = true;
        clearInterval(heartbeatTimer);
        console.warn(`[send-queue] failed to extend worker lease: ${err}`);
      })
      .finally(() => {
        renewing = false;
      });
  }, heartbeatMs);
  heartbeatTimer.unref?.();

  try {
    for (;;) {
      if (leaseLost) break;
      const raw = await kv.lpop(QUEUE_KEY);
      if (!raw) return;
      let item: QueuedSend;
      try {
        item = JSON.parse(raw);
      } catch {
        continue;
      }
      try {
        const sent = await processItem(item);
        await clearInflightMarker(kv, item);
        if (sent) {
          console.log(`[send-queue] ✓ sent (${item.kind}) to ${item.chatId}`);
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[send-queue] send to ${item.chatId} failed: ${message}`);
        await requeueWithBackoff(item, message);
      }
    }
  } finally {
    clearInterval(heartbeatTimer);
    if (ownsLock) {
      await kv.releaseLock(WORKER_LOCK_KEY, token);
    }
  }
}

let workerStarted = false;
let workerStopping = false;
let workerWakeResolver: (() => void) | null = null;
let workerWakePending = false;
let workerSleepTimer: ReturnType<typeof setTimeout> | null = null;

function waitForPollOrWake(ms: number): Promise<void> {
  if (workerWakePending) {
    workerWakePending = false;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const finish = () => {
      if (workerSleepTimer) {
        clearTimeout(workerSleepTimer);
        workerSleepTimer = null;
      }
      workerWakeResolver = null;
      resolve();
    };
    workerWakeResolver = finish;
    workerSleepTimer = setTimeout(finish, ms);
    workerSleepTimer.unref?.();
  });
}

export function wakeSendWorker(): void {
  if (process.env.WHATSAPP_WORKER_DISABLED === "true") return;
  if (!workerStarted) {
    void startSendWorker().catch((err) =>
      console.error("[send-queue] failed to start worker on wake:", err)
    );
  }
  if (workerWakeResolver) {
    workerWakeResolver();
  } else {
    workerWakePending = true;
  }
}

export async function startSendWorker(): Promise<void> {
  if (workerStarted) return;
  if (process.env.WHATSAPP_WORKER_DISABLED === "true") return;
  workerStarted = true;
  workerStopping = false;
  console.log("[send-queue] WhatsApp send worker started");

  const loop = async () => {
    while (!workerStopping) {
      try {
        const kv = await getKv();
        const token = generateLockToken();
        const lockAcquired = await kv.setnx(WORKER_LOCK_KEY, token, WORKER_LOCK_TTL_SECONDS);
        if (lockAcquired) {
          try {
            await drainQueueOnce({ token });
          } finally {
            await kv.releaseLock(WORKER_LOCK_KEY, token);
          }
        }
      } catch (err) {
        console.error(`[send-queue] worker error: ${err}`);
      }
      if (workerStopping) break;
      await waitForPollOrWake(POLL_MS);
    }
  };
  loop().catch((err) => console.error("[send-queue] worker crashed:", err));
}

export function stopSendWorkerForTesting(): void {
  workerStopping = true;
  workerStarted = false;
  workerWakePending = false;
  if (workerWakeResolver) {
    workerWakeResolver();
  }
  if (workerSleepTimer) {
    clearTimeout(workerSleepTimer);
    workerSleepTimer = null;
  }
}
