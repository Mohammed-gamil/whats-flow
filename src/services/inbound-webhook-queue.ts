import { getKv } from "@/lib/redis";
import { ProcessInboundWebhookUseCase } from "@/application/whatsapp/process-inbound-webhook.use-case";

export const INBOUND_QUEUE_KEY = "wa:inbound:queue";
export const INBOUND_DLQ_KEY = "wa:inbound:dlq";

const DEFAULT_CONCURRENCY = 6;
const DEFAULT_MAX_ATTEMPTS = 3;
const POLL_MS = 250;

export interface QueuedInboundWebhook {
  id: string;
  payload: any;
  idempotencyKey?: string;
  createdAt: number;
  attempts: number;
  lastError?: string;
  failedAt?: number;
}

export interface DrainInboundOptions {
  concurrency?: number;
  maxAttempts?: number;
  retryDelayMs?: number;
}

function getConfiguredConcurrency(): number {
  const parsed = parseInt(process.env.WHATSAPP_INBOUND_CONCURRENCY || "", 10);
  if (Number.isFinite(parsed) && parsed >= 1) {
    return Math.min(parsed, 16);
  }
  return DEFAULT_CONCURRENCY;
}

function getConfiguredMaxAttempts(): number {
  const parsed = parseInt(process.env.WHATSAPP_INBOUND_MAX_ATTEMPTS || "", 10);
  if (Number.isFinite(parsed) && parsed >= 1) {
    return parsed;
  }
  return DEFAULT_MAX_ATTEMPTS;
}

let wakeResolver: (() => void) | null = null;

function wakeWorker(): void {
  if (wakeResolver) {
    const resolve = wakeResolver;
    wakeResolver = null;
    resolve();
  }
}

export async function enqueueInboundWebhook(item: {
  payload: any;
  idempotencyKey?: string;
}): Promise<QueuedInboundWebhook> {
  const kv = await getKv();
  const job: QueuedInboundWebhook = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    payload: item.payload,
    idempotencyKey: item.idempotencyKey,
    createdAt: Date.now(),
    attempts: 0,
  };
  await kv.rpush(INBOUND_QUEUE_KEY, JSON.stringify(job));
  wakeWorker();
  return job;
}

export async function inboundQueueDepth(): Promise<number> {
  const kv = await getKv();
  return kv.llen(INBOUND_QUEUE_KEY);
}

export async function inboundDlqDepth(): Promise<number> {
  const kv = await getKv();
  return kv.llen(INBOUND_DLQ_KEY);
}

export async function getInboundDlqItems(limit = 50): Promise<QueuedInboundWebhook[]> {
  const kv = await getKv();
  const raw = await kv.lrange(INBOUND_DLQ_KEY, 0, Math.max(0, limit - 1));
  return raw
    .map((line) => {
      try {
        return JSON.parse(line) as QueuedInboundWebhook;
      } catch {
        return null;
      }
    })
    .filter((item): item is QueuedInboundWebhook => item !== null);
}

async function handleJobFailure(
  job: QueuedInboundWebhook,
  errorMessage: string,
  maxAttempts: number,
  retryDelayMs: number
): Promise<void> {
  const kv = await getKv();
  job.attempts += 1;
  job.lastError = errorMessage;

  if (job.attempts >= maxAttempts) {
    job.failedAt = Date.now();
    console.error(
      "[inbound-queue] job exhausted retries, moving to DLQ",
      JSON.stringify({
        jobId: job.id,
        idempotencyKey: job.idempotencyKey,
        attempts: job.attempts,
        maxAttempts,
        error: errorMessage,
        dlqKey: INBOUND_DLQ_KEY,
      })
    );
    await kv.rpush(INBOUND_DLQ_KEY, JSON.stringify(job));
    return;
  }

  console.warn(
    "[inbound-queue] job failed, requeuing",
    JSON.stringify({
      jobId: job.id,
      idempotencyKey: job.idempotencyKey,
      attempts: job.attempts,
      maxAttempts,
      error: errorMessage,
    })
  );

  if (retryDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs * job.attempts));
  }
  await kv.rpush(INBOUND_QUEUE_KEY, JSON.stringify(job));
}

export async function drainInboundQueueOnce(
  options: DrainInboundOptions = {}
): Promise<number> {
  const kv = await getKv();
  const concurrency = Math.max(1, options.concurrency ?? getConfiguredConcurrency());
  const maxAttempts = Math.max(1, options.maxAttempts ?? getConfiguredMaxAttempts());
  const retryDelayMs =
    options.retryDelayMs ?? (process.env.NODE_ENV === "test" ? 0 : 500);

  let processedCount = 0;

  const workerSlot = async () => {
    for (;;) {
      if (stopRequested) return;
      const raw = await kv.lpop(INBOUND_QUEUE_KEY);
      if (!raw) return;

      let job: QueuedInboundWebhook;
      try {
        job = JSON.parse(raw) as QueuedInboundWebhook;
      } catch (err) {
        console.error(
          "[inbound-queue] malformed job JSON, moving to DLQ",
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          })
        );
        await kv.rpush(
          INBOUND_DLQ_KEY,
          JSON.stringify({
            id: `malformed-${Date.now().toString(36)}`,
            payload: raw,
            createdAt: Date.now(),
            attempts: maxAttempts,
            lastError: "Malformed JSON payload",
            failedAt: Date.now(),
          })
        );
        continue;
      }

      try {
        await ProcessInboundWebhookUseCase.execute({
          payload: job.payload,
          idempotencyKey: job.idempotencyKey,
          skipDedupe: true,
        });
        processedCount += 1;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        await handleJobFailure(job, message, maxAttempts, retryDelayMs);
      }
    }
  };

  const depth = await kv.llen(INBOUND_QUEUE_KEY);
  if (depth === 0) return 0;

  const slotCount = Math.min(concurrency, Math.max(1, depth));
  await Promise.all(Array.from({ length: slotCount }, () => workerSlot()));
  return processedCount;
}

let workerStarted = false;
let stopRequested = false;
let activePollTimer: ReturnType<typeof setTimeout> | null = null;

export async function startInboundWebhookWorker(): Promise<void> {
  if (workerStarted) return;
  if (process.env.WHATSAPP_WORKER_DISABLED === "true") return;

  workerStarted = true;
  stopRequested = false;
  console.log(
    `[inbound-queue] WhatsApp inbound webhook worker started (concurrency=${getConfiguredConcurrency()})`
  );

  const loop = async () => {
    while (!stopRequested) {
      try {
        await drainInboundQueueOnce();
      } catch (err) {
        console.error(
          "[inbound-queue] worker loop error",
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }

      if (stopRequested) break;

      await new Promise<void>((resolve) => {
        wakeResolver = resolve;
        activePollTimer = setTimeout(() => {
          activePollTimer = null;
          wakeResolver = null;
          resolve();
        }, POLL_MS);
        activePollTimer.unref?.();
      });
    }
  };

  loop().catch((err) => console.error("[inbound-queue] worker crashed:", err));
}

export function stopInboundWebhookWorker(): void {
  stopRequested = true;
  workerStarted = false;
  if (activePollTimer) {
    clearTimeout(activePollTimer);
    activePollTimer = null;
  }
  wakeWorker();
}

export function resetInboundWorkerForTesting(): void {
  stopInboundWebhookWorker();
  stopRequested = false;
}
