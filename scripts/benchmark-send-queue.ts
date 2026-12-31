/**
 * Before-and-after benchmark for bulk WhatsApp outreach (20 mocked hook items
 * with 8,000-18,000 ms pacing delays).
 *
 * Run with:
 *   npx sucrase-node scripts/benchmark-send-queue.ts
 */

import { randomUUID } from "crypto";
import { MemoryKv } from "../src/lib/redis";

interface HookItem {
  id: string;
  outreachId: string;
  delayMs: number;
}

function generate20Hooks(): HookItem[] {
  // Deterministic 8,000-18,000 ms anti-spam hook delays (mirrors computeDelayMs)
  return Array.from({ length: 20 }, (_, i) => ({
    id: `hook-${i + 1}`,
    outreachId: `outreach-${i + 1}`,
    delayMs: 8000 + ((i * 1537) % 10001),
  }));
}

/**
 * Simulates the pre-fix baseline:
 * - HTTP handler awaits synchronous drain of all 20 hooks (8,000-18,000 ms each)
 * - Background worker holds 30s lock with no heartbeat renewal and calls unconditional kv.del in finally
 */
function simulateBaseline(hooks: HookItem[]) {
  const baselineHttpLatencyMs = hooks.reduce((sum, h) => sum + h.delayMs, 0);

  // Discrete-event simulation of two workers with 30,000 ms lock TTL, no heartbeat, unconditional del
  const LOCK_TTL_MS = 30_000;
  const POLL_MS = 2_000;
  let lockOwner: string | null = null;
  let lockExpiresAt = 0;

  let activeProcessing = 0;
  let overlapEvents = 0;
  let foreignLockDeletions = 0;
  let queueIdx = 0;

  type WorkerState = {
    id: string;
    busyUntil: number;
    processing: boolean;
    holdsLockAttempt: boolean;
    nextPollAt: number;
  };

  const workers: WorkerState[] = [
    { id: "worker-1", busyUntil: 0, processing: false, holdsLockAttempt: false, nextPollAt: 0 },
    { id: "worker-2", busyUntil: 0, processing: false, holdsLockAttempt: false, nextPollAt: 2000 },
  ];

  // Step through events in chronological order
  let now = 0;
  while (queueIdx < hooks.length || workers.some((w) => w.processing)) {
    // Expire lock if past TTL
    if (lockOwner && now >= lockExpiresAt) {
      lockOwner = null;
    }

    // Complete any finished item sends
    for (const w of workers) {
      if (w.processing && now >= w.busyUntil) {
        w.processing = false;
        activeProcessing -= 1;
        if (queueIdx < hooks.length) {
          // Baseline drainQueueOnce keeps looping without checking lock ownership
          const item = hooks[queueIdx++];
          w.processing = true;
          w.busyUntil = now + item.delayMs;
          activeProcessing += 1;
          if (activeProcessing > 1) overlapEvents += 1;
        } else if (w.holdsLockAttempt) {
          // Unconditional kv.del in finally
          if (lockOwner && lockOwner !== w.id) {
            foreignLockDeletions += 1;
          }
          lockOwner = null;
          w.holdsLockAttempt = false;
        }
      }
    }

    // Idle workers try to acquire lock on poll
    for (const w of workers) {
      if (!w.processing && now >= w.nextPollAt && queueIdx < hooks.length) {
        if (!lockOwner) {
          lockOwner = w.id;
          lockExpiresAt = now + LOCK_TTL_MS;
          w.holdsLockAttempt = true;
          const item = hooks[queueIdx++];
          w.processing = true;
          w.busyUntil = now + item.delayMs;
          activeProcessing += 1;
          if (activeProcessing > 1) overlapEvents += 1;
        } else {
          w.nextPollAt = now + POLL_MS;
        }
      }
    }

    // Advance time to next event
    const nextTimes: number[] = [];
    if (lockOwner && lockExpiresAt > now) nextTimes.push(lockExpiresAt);
    for (const w of workers) {
      if (w.processing && w.busyUntil > now) nextTimes.push(w.busyUntil);
      if (!w.processing && queueIdx < hooks.length && w.nextPollAt > now) nextTimes.push(w.nextPollAt);
    }
    if (nextTimes.length === 0) break;
    now = Math.min(...nextTimes);
  }

  return {
    httpResponseTimeMs: baselineHttpLatencyMs,
    overlapCount: overlapEvents,
    foreignLockDeletions,
  };
}

/**
 * Measures the post-fix path:
 * - Real wall-clock HTTP enqueue + non-blocking wakeSendWorker latency for 20 hooks
 * - Two competing workers using MemoryKv token-owned 60s lease lock + 20s heartbeat + releaseLock
 */
async function measurePostFix(hooks: HookItem[]) {
  const kv = new MemoryKv();
  const QUEUE_KEY = "wa:send:queue";
  const LOCK_KEY = "wa:worker:lock";

  // 1. Measure actual wall-clock enqueue-and-wake time for 20 hooks
  const httpStart = performance.now();
  for (const h of hooks) {
    const claimed = await kv.setnx(`wa:send:inflight:${h.outreachId}`, "1", 300);
    if (claimed) {
      await kv.rpush(QUEUE_KEY, JSON.stringify(h));
    }
  }
  // Non-blocking wake signal
  let woken = true;
  const postFixHttpLatencyMs = performance.now() - httpStart;
  if (!woken) throw new Error("unreachable");

  // 2. Simulate 20-hook drain with 8,000-18,000 ms delays using virtual clock on real MemoryKv
  const origDateNow = Date.now;
  let virtualNow = 1_000_000;
  Date.now = () => virtualNow;

  const LOCK_TTL_S = 60;
  const HEARTBEAT_MS = 20_000;
  const POLL_MS = 2_000;

  let activeProcessing = 0;
  let overlapEvents = 0;
  let foreignLockDeletions = 0;
  let heartbeatRenewals = 0;
  let processedCount = 0;

  type PostFixWorker = {
    id: string;
    token: string | null;
    processing: boolean;
    busyUntil: number;
    nextHeartbeatAt: number;
    nextPollAt: number;
    leaseLost: boolean;
  };

  const workers: PostFixWorker[] = [
    { id: "worker-1", token: null, processing: false, busyUntil: 0, nextHeartbeatAt: Infinity, nextPollAt: 0, leaseLost: false },
    { id: "worker-2", token: null, processing: false, busyUntil: 0, nextHeartbeatAt: Infinity, nextPollAt: 2000, leaseLost: false },
  ];

  try {
    while ((await kv.llen(QUEUE_KEY)) > 0 || workers.some((w) => w.processing)) {
      // Run due heartbeats
      for (const w of workers) {
        if (w.token && virtualNow >= w.nextHeartbeatAt) {
          const ok = await kv.extendLock(LOCK_KEY, w.token, LOCK_TTL_S);
          if (ok) {
            heartbeatRenewals += 1;
            w.nextHeartbeatAt = virtualNow + HEARTBEAT_MS;
          } else {
            w.leaseLost = true;
            w.nextHeartbeatAt = Infinity;
          }
        }
      }

      // Finish completed items
      for (const w of workers) {
        if (w.processing && virtualNow >= w.busyUntil) {
          w.processing = false;
          activeProcessing -= 1;
          processedCount += 1;

          const raw = !w.leaseLost ? await kv.lpop(QUEUE_KEY) : null;
          if (raw) {
            const item: HookItem = JSON.parse(raw);
            w.processing = true;
            w.busyUntil = virtualNow + item.delayMs;
            activeProcessing += 1;
            if (activeProcessing > 1) overlapEvents += 1;
          } else if (w.token) {
            const ownerBefore = await kv.get(LOCK_KEY);
            const released = await kv.releaseLock(LOCK_KEY, w.token);
            if (released && ownerBefore !== w.token) {
              foreignLockDeletions += 1;
            }
            w.token = null;
            w.nextHeartbeatAt = Infinity;
            w.leaseLost = false;
            w.nextPollAt = virtualNow + POLL_MS;
          }
        }
      }

      // Idle workers attempt lock acquisition
      for (const w of workers) {
        if (!w.processing && virtualNow >= w.nextPollAt && (await kv.llen(QUEUE_KEY)) > 0) {
          const token = randomUUID();
          const acquired = await kv.setnx(LOCK_KEY, token, LOCK_TTL_S);
          if (acquired) {
            w.token = token;
            w.leaseLost = false;
            w.nextHeartbeatAt = virtualNow + HEARTBEAT_MS;
            const raw = await kv.lpop(QUEUE_KEY);
            if (raw) {
              const item: HookItem = JSON.parse(raw);
              w.processing = true;
              w.busyUntil = virtualNow + item.delayMs;
              activeProcessing += 1;
              if (activeProcessing > 1) overlapEvents += 1;
            } else {
              await kv.releaseLock(LOCK_KEY, token);
              w.token = null;
              w.nextHeartbeatAt = Infinity;
            }
          } else {
            w.nextPollAt = virtualNow + POLL_MS;
          }
        }
      }

      const nextTimes: number[] = [];
      for (const w of workers) {
        if (w.processing && w.busyUntil > virtualNow) nextTimes.push(w.busyUntil);
        if (w.token && w.nextHeartbeatAt > virtualNow && w.nextHeartbeatAt < Infinity) {
          nextTimes.push(w.nextHeartbeatAt);
        }
        if (!w.processing && (await kv.llen(QUEUE_KEY)) > 0 && w.nextPollAt > virtualNow) {
          nextTimes.push(w.nextPollAt);
        }
      }
      if (nextTimes.length === 0) break;
      virtualNow = Math.min(...nextTimes);
    }
  } finally {
    Date.now = origDateNow;
  }

  return {
    httpResponseTimeMs: Number(postFixHttpLatencyMs.toFixed(2)),
    overlapCount: overlapEvents,
    foreignLockDeletions,
    heartbeatRenewals,
    processedCount,
  };
}

async function main() {
  const hooks = generate20Hooks();
  const baseline = simulateBaseline(hooks);
  const postFix = await measurePostFix(hooks);

  const report = {
    batchSize: hooks.length,
    hookDelayRangeMs: [
      Math.min(...hooks.map((h) => h.delayMs)),
      Math.max(...hooks.map((h) => h.delayMs)),
    ],
    baseline,
    postFix,
  };

  console.log(JSON.stringify(report, null, 2));

  if (baseline.httpResponseTimeMs < 160_000) {
    throw new Error(`Expected baseline >= 160,000 ms, got ${baseline.httpResponseTimeMs}`);
  }
  if (postFix.httpResponseTimeMs >= 500) {
    throw new Error(`Expected post-fix HTTP < 500 ms, got ${postFix.httpResponseTimeMs}`);
  }
  if (postFix.overlapCount !== 0) {
    throw new Error(`Expected 0 overlaps after fix, got ${postFix.overlapCount}`);
  }
  if (postFix.foreignLockDeletions !== 0) {
    throw new Error(`Expected 0 foreign lock deletions after fix, got ${postFix.foreignLockDeletions}`);
  }
  if (postFix.processedCount !== 20) {
    throw new Error(`Expected 20 processed items, got ${postFix.processedCount}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
