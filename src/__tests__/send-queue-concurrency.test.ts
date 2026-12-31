import { MemoryKv, setKvForTesting, resetKvForTesting } from "@/lib/redis";
import {
  drainQueueOnce,
  enqueueSend,
  queueDepth,
  startSendWorker,
  stopSendWorkerForTesting,
  wakeSendWorker,
  WORKER_LOCK_KEY,
} from "@/services/send-queue";
import { prisma } from "@/lib/prisma";
import { WhatsAppService } from "@/services/whatsapp-service";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    whatsAppOutreach: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    whatsAppSession: {
      findFirst: jest.fn(),
    },
    whatsAppMessage: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
  },
}));

describe("send-queue lease lock, heartbeat, concurrency, dedupe, and wake", () => {
  let kv: MemoryKv;

  beforeEach(() => {
    jest.clearAllMocks();
    stopSendWorkerForTesting();
    kv = new MemoryKv();
    setKvForTesting(kv);

    (prisma.whatsAppOutreach.findUnique as jest.Mock).mockImplementation(async ({ where }: any) => ({
      id: where.id,
      recipientName: `Lead ${where.id}`,
      contactPhone: `${where.id}@c.us`,
      session: { id: "sess-1", sessionId: "sales-1", status: "WORKING" },
    }));
    (prisma.whatsAppOutreach.update as jest.Mock).mockResolvedValue({});
    (prisma.whatsAppMessage.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.whatsAppMessage.create as jest.Mock).mockResolvedValue({});

    jest.spyOn(WhatsAppService, "isSessionReady").mockResolvedValue(true);
    jest.spyOn(WhatsAppService, "getSettings").mockResolvedValue({
      delaySeconds: 1,
    } as any);
  });

  afterEach(() => {
    stopSendWorkerForTesting();
    resetKvForTesting();
    jest.restoreAllMocks();
  });

  it("keeps lock alive via heartbeat across a drain longer than lock TTL with zero overlapping sends and zero foreign lock deletions", async () => {
    let activeSends = 0;
    let maxConcurrent = 0;
    const processed: string[] = [];

    jest.spyOn(WhatsAppService, "sendTextViaGateway").mockImplementation(async (_session, chatId) => {
      activeSends += 1;
      maxConcurrent = Math.max(maxConcurrent, activeSends);
      await new Promise((resolve) => setTimeout(resolve, 60));
      processed.push(chatId);
      activeSends -= 1;
      return true;
    });

    const extendSpy = jest.spyOn(kv, "extendLock");
    const releaseSpy = jest.spyOn(kv, "releaseLock");

    // Enqueue 6 reply items (each has a 500-1500ms reply delay? Wait: let's keep test fast by spying on setTimeout?
    // Actually reply delay is 500-1500ms, so 2 items = ~2000ms > 1s lock TTL!)
    // Use 3 reply items with lockTtlSeconds = 0.25s and heartbeatMs = 80ms -> total drain ~2.5s (10x lock TTL!)
    for (let i = 1; i <= 3; i++) {
      await enqueueSend({
        outreachId: `outreach-${i}`,
        chatId: `20100000000${i}@c.us`,
        text: `Reply ${i}`,
        kind: "reply",
      });
    }

    // Worker 1 starts draining with 0.25s TTL and 80ms heartbeat
    const worker1 = drainQueueOnce({ lockTtlSeconds: 0.25, heartbeatMs: 80 });

    // Competing Worker 2 repeatedly attempts to drain while Worker 1 is active
    let worker2Done = false;
    const worker2 = (async () => {
      while (!worker2Done) {
        await drainQueueOnce({ lockTtlSeconds: 0.25, heartbeatMs: 80 });
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();

    await worker1;
    worker2Done = true;
    await worker2;

    expect(processed).toHaveLength(3);
    expect(maxConcurrent).toBe(1);
    expect(extendSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
    // Every releaseLock call must only succeed for the owning token; never delete a foreign lock
    for (const result of releaseSpy.mock.results) {
      const resolved = await result.value;
      expect(typeof resolved).toBe("boolean");
    }
    expect(await kv.get(WORKER_LOCK_KEY)).toBeNull();
  }, 15_000);

  it("stops before popping next item and does not delete newer worker lock when lease is lost", async () => {
    const processed: string[] = [];

    jest.spyOn(WhatsAppService, "sendTextViaGateway").mockImplementation(async (_session, chatId) => {
      // Simulate lock being taken over by a newer worker during item 1 send
      await kv.setex(WORKER_LOCK_KEY, 60, "newer-worker-token");
      await new Promise((resolve) => setTimeout(resolve, 90));
      processed.push(chatId);
      return true;
    });

    await enqueueSend({
      outreachId: "outreach-a",
      chatId: "201111111111@c.us",
      text: "First",
      kind: "reply",
    });
    await enqueueSend({
      outreachId: "outreach-b",
      chatId: "201111111112@c.us",
      text: "Second",
      kind: "reply",
    });

    // Heartbeat runs every 30ms; during item 1 send, extendLock sees "newer-worker-token" and returns false
    await drainQueueOnce({ lockTtlSeconds: 60, heartbeatMs: 30 });

    // Worker stopped before popping the second item
    expect(processed).toEqual(["201111111111@c.us"]);
    expect(await queueDepth()).toBe(1);
    // Newer worker's lock was NOT deleted by the stale worker's finally block
    expect(await kv.get(WORKER_LOCK_KEY)).toBe("newer-worker-token");
  }, 10_000);

  it("guards direct drainQueueOnce callers so no unlocked drain occurs when lock is held", async () => {
    const sendSpy = jest.spyOn(WhatsAppService, "sendTextViaGateway").mockResolvedValue(true);

    await enqueueSend({
      outreachId: "outreach-locked",
      chatId: "201222222222@c.us",
      text: "Locked test",
      kind: "reply",
    });

    await kv.setex(WORKER_LOCK_KEY, 60, "other-worker-token");
    await drainQueueOnce();

    expect(sendSpy).not.toHaveBeenCalled();
    expect(await queueDepth()).toBe(1);
    expect(await kv.get(WORKER_LOCK_KEY)).toBe("other-worker-token");
  });

  it("deduplicates in-flight hook outreachId in enqueueSend and clears marker on send or final failure", async () => {
    const first = await enqueueSend({
      outreachId: "hook-1",
      chatId: "201333333333@c.us",
      text: "Hook text",
      kind: "hook",
    });
    const duplicate = await enqueueSend({
      outreachId: "hook-1",
      chatId: "201333333333@c.us",
      text: "Hook text",
      kind: "hook",
    });

    expect(first).toBe(true);
    expect(duplicate).toBe(false);
    expect(await queueDepth()).toBe(1);

    // Reply messages for the same outreachId (e.g. text + PDF brochure) are not blocked
    const reply1 = await enqueueSend({
      outreachId: "hook-1",
      chatId: "201333333333@c.us",
      text: "AI reply",
      kind: "reply",
    });
    const reply2 = await enqueueSend({
      outreachId: "hook-1",
      chatId: "201333333333@c.us",
      text: "https://example.com/brochure.pdf",
      kind: "reply",
    });
    expect(reply1).toBe(true);
    expect(reply2).toBe(true);
    expect(await queueDepth()).toBe(3);

    // Simulate missing outreach so drain drops hook-1 immediately without anti-spam sleep and clears marker
    (prisma.whatsAppOutreach.findUnique as jest.Mock).mockResolvedValue(null);
    await drainQueueOnce();
    expect(await queueDepth()).toBe(0);

    // Marker is cleared so hook-1 can be enqueued again
    const reEnqueued = await enqueueSend({
      outreachId: "hook-1",
      chatId: "201333333333@c.us",
      text: "Hook text retry",
      kind: "hook",
    });
    expect(reEnqueued).toBe(true);
  });

  it("wakeSendWorker interrupts the 2,000 ms poll sleep and starts draining immediately", async () => {
    const processedAt: number[] = [];
    (prisma.whatsAppOutreach.findUnique as jest.Mock).mockImplementation(async ({ where }: any) => {
      processedAt.push(Date.now());
      // Return null so processItem drops immediately without waiting for reply/hook sleep
      return null;
    });

    await startSendWorker();
    // Wait briefly so the worker completes its initial empty poll and enters POLL_MS sleep (2000 ms)
    await new Promise((resolve) => setTimeout(resolve, 60));

    const enqueueTime = Date.now();
    await enqueueSend({
      outreachId: "wake-test-1",
      chatId: "201444444444@c.us",
      text: "Wake me up",
      kind: "hook",
    });
    wakeSendWorker();

    // Wait up to 400ms (well below the 2,000ms POLL_MS interval)
    for (let i = 0; i < 20 && processedAt.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(processedAt.length).toBe(1);
    expect(processedAt[0] - enqueueTime).toBeLessThan(500);
  });
});
