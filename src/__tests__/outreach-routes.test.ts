import { NextRequest } from "next/server";
import { MemoryKv, setKvForTesting, resetKvForTesting } from "@/lib/redis";
import { prisma } from "@/lib/prisma";
import { WhatsAppService } from "@/services/whatsapp-service";
import {
  drainQueueOnce,
  queueDepth,
  stopSendWorkerForTesting,
} from "@/services/send-queue";
import { POST as connectLeadsPost } from "@/app/api/whatsapp/connect-leads/route";
import { POST as sendQueuedPost } from "@/app/api/whatsapp/outreach/send-queued/route";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    whatsAppOutreach: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    whatsAppSession: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
    },
    whatsAppSetting: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    whatsAppMessage: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    lead: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    mapsLead: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    icpProspect: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  },
}));

describe("Bulk outreach HTTP routes (async enqueue-and-wake)", () => {
  let kv: MemoryKv;
  const outreachDb = new Map<string, any>();

  const TEST_AUTH_TOKEN = "test_outreach_auth_token_2026";
  const authHeaders = { Authorization: `Bearer ${TEST_AUTH_TOKEN}` };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.WHATSAPP_WORKER_DISABLED = "true";
    process.env.AUTH_API_TOKEN = TEST_AUTH_TOKEN;
    stopSendWorkerForTesting();
    kv = new MemoryKv();
    setKvForTesting(kv);
    outreachDb.clear();

    const activeSession = { id: "sess-1", sessionId: "sales-1", status: "WORKING" };

    (prisma.whatsAppSession.findFirst as jest.Mock).mockResolvedValue(activeSession);
    (prisma.whatsAppSession.findUnique as jest.Mock).mockResolvedValue(activeSession);
    (prisma.whatsAppSetting.findUnique as jest.Mock).mockResolvedValue({
      id: "default",
      delaySeconds: 1,
      slangEnabled: false,
    });
    (prisma.mapsLead.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.whatsAppMessage.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.whatsAppMessage.create as jest.Mock).mockResolvedValue({});

    let seq = 0;
    (prisma.whatsAppOutreach.create as jest.Mock).mockImplementation(async ({ data }: any) => {
      seq += 1;
      const row = { id: `outreach-${seq}`, ...data, session: activeSession };
      outreachDb.set(row.id, row);
      return { ...row };
    });

    (prisma.whatsAppOutreach.findMany as jest.Mock).mockImplementation(async () =>
      [...outreachDb.values()].filter((o) => o.status === "queued")
    );

    (prisma.whatsAppOutreach.findUnique as jest.Mock).mockImplementation(async ({ where }: any) =>
      outreachDb.get(where.id) ?? null
    );

    (prisma.whatsAppOutreach.update as jest.Mock).mockImplementation(async ({ where, data }: any) => {
      const existing = outreachDb.get(where.id);
      if (existing) {
        const updated = { ...existing, ...data };
        outreachDb.set(where.id, updated);
        return updated;
      }
      return null;
    });

    jest.spyOn(WhatsAppService, "isSessionReady").mockResolvedValue(true);
    jest.spyOn(WhatsAppService, "resolveSessionUuid").mockResolvedValue("uuid-1");
    jest.spyOn(WhatsAppService, "getSettings").mockResolvedValue({
      id: "default",
      delaySeconds: 1,
      slangEnabled: false,
      gatewayUrl: "http://localhost:2785",
      apiKey: "test-key",
    } as any);
    jest.spyOn(WhatsAppService, "sendTextViaGateway").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return true;
    });
  });

  afterEach(() => {
    delete process.env.WHATSAPP_WORKER_DISABLED;
    delete process.env.AUTH_API_TOKEN;
    stopSendWorkerForTesting();
    resetKvForTesting();
    jest.restoreAllMocks();
  });

  it("POST /api/whatsapp/connect-leads returns HTTP 200 immediately for 20 leads while status stays queued until worker sends", async () => {
    const leadIds = Array.from({ length: 20 }, (_, i) => `2015000000${String(i).padStart(2, "0")}`);
    const req = new NextRequest("http://localhost:3000/api/whatsapp/connect-leads", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        leadIds,
        leadType: "maps_lead",
        autoSend: true,
      }),
    });

    const start = performance.now();
    const res = await connectLeadsPost(req);
    const elapsedMs = performance.now() - start;

    expect(res.status).toBe(200);
    expect(elapsedMs).toBeLessThan(500);

    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.connectedCount).toBe(20);
    expect(json.queuedCount).toBe(20);
    expect(json.outreaches).toHaveLength(20);
    for (const o of json.outreaches) {
      expect(o.status).toBe("queued");
    }

    expect(await queueDepth()).toBe(20);
    expect(WhatsAppService.sendTextViaGateway).not.toHaveBeenCalled();
  });

  it("POST /api/whatsapp/outreach/send-queued returns HTTP 200 immediately, deduplicates repeat calls, and items stay queued until worker marks sent", async () => {
    const activeSession = { id: "sess-1", sessionId: "sales-1", status: "WORKING" };
    for (let i = 1; i <= 20; i++) {
      outreachDb.set(`queued-${i}`, {
        id: `queued-${i}`,
        contactPhone: `2016000000${String(i).padStart(2, "0")}@c.us`,
        recipientName: `Lead ${i}`,
        initialHook: `Hello lead ${i}`,
        status: "queued",
        session: activeSession,
      });
    }

    const req1 = new NextRequest("http://localhost:3000/api/whatsapp/outreach/send-queued", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({}),
    });

    const start = performance.now();
    const res1 = await sendQueuedPost(req1);
    const elapsedMs = performance.now() - start;

    expect(res1.status).toBe(200);
    expect(elapsedMs).toBeLessThan(500);

    const json1 = await res1.json();
    expect(json1).toEqual({
      success: true,
      message: "Dispatched 20 queued outreach message(s)",
      dispatchedCount: 20,
    });
    expect(await queueDepth()).toBe(20);

    // Every item stays "queued" until the worker drains it
    for (const o of outreachDb.values()) {
      expect(o.status).toBe("queued");
    }

    // Immediate duplicate request does not double-enqueue in-flight items
    const req2 = new NextRequest("http://localhost:3000/api/whatsapp/outreach/send-queued", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({}),
    });
    const res2 = await sendQueuedPost(req2);
    const json2 = await res2.json();
    expect(res2.status).toBe(200);
    expect(json2.dispatchedCount).toBe(0);
    expect(await queueDepth()).toBe(20);

    // Verify a single item transitions from "queued" -> "sent" when worker drains
    // Keep only 1 item in queue for fast verification of worker transition
    await kv.ltrim("wa:send:queue", 0, 0);
    // Replace hook item with reply kind in queue so drain completes in ~1s
    const popped = JSON.parse((await kv.lpop("wa:send:queue"))!);
    await kv.rpush("wa:send:queue", JSON.stringify({ ...popped, kind: "reply" }));

    await drainQueueOnce();
    expect(outreachDb.get(popped.outreachId).status).toBe("sent");
  }, 10_000);
});
