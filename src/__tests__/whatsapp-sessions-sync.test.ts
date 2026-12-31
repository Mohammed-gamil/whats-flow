import axios from "axios";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { WhatsAppService } from "@/services/whatsapp-service";
import { GET as getSessionsRoute } from "@/app/api/whatsapp/sessions/route";

jest.mock("axios");
jest.mock("@/lib/prisma", () => ({
  prisma: {
    whatsAppSession: {
      findMany: jest.fn(),
      update: jest.fn(),
    },
    whatsAppSetting: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  },
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockedPrisma = prisma as unknown as {
  whatsAppSession: {
    findMany: jest.Mock;
    update: jest.Mock;
  };
  whatsAppSetting: {
    findUnique: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
};

interface MockStoredSession {
  id: string;
  sessionId: string;
  engine: string;
  phoneNumber: string | null;
  status: string;
  qrCodeUrl: string | null;
  apiKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeStoredSessions(): MockStoredSession[] {
  const now = new Date();
  const sessions: MockStoredSession[] = [];

  for (let i = 1; i <= 8; i++) {
    sessions.push({
      id: `db-working-${i}`,
      sessionId: `agent-working-${i}`,
      engine: "whatsapp-web.js",
      phoneNumber: `+20100000000${i}`,
      status: "WORKING",
      qrCodeUrl: null,
      apiKey: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  for (let i = 1; i <= 2; i++) {
    sessions.push({
      id: `db-qr-${i}`,
      sessionId: `agent-qr-${i}`,
      engine: "whatsapp-web.js",
      phoneNumber: null,
      status: "SCAN_QR_CODE",
      qrCodeUrl: `data:image/png;base64,QR_CODE_${i}`,
      apiKey: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  return sessions;
}

function makeGatewaySessions() {
  const list: Array<{ id: string; name: string; status: string; phone?: string }> = [];

  for (let i = 1; i <= 8; i++) {
    list.push({
      id: `gw-uuid-working-${i}`,
      name: `agent-working-${i}`,
      status: "working",
      phone: `+20100000000${i}`,
    });
  }

  for (let i = 1; i <= 2; i++) {
    list.push({
      id: `gw-uuid-qr-${i}`,
      name: `agent-qr-${i}`,
      status: "qr_ready",
    });
  }

  return list;
}

describe("WhatsAppService.getSessions() batched sync, diff writes, webhook cache & coalescing", () => {
  const GATEWAY_URL = "http://localhost:2785";
  const WEBHOOK_URL = "http://localhost:3000/api/whatsapp/webhook";

  beforeEach(() => {
    jest.clearAllMocks();
    WhatsAppService.resetSyncStateForTesting();
    WhatsAppService.WEBHOOK_VERIFY_TTL_MS = 10 * 60 * 1000;
    process.env.WHATSAPP_WEBHOOK_URL = WEBHOOK_URL;

    mockedPrisma.whatsAppSetting.findUnique.mockResolvedValue({
      id: "default",
      gatewayUrl: GATEWAY_URL,
      apiKey: "test-api-key",
      systemPrompt: "prompt",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
    });

    mockedPrisma.whatsAppSession.update.mockImplementation(async ({ where, data }: any) => ({
      id: where.id,
      ...data,
    }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("steady-state second poll with 10 sessions (8 WORKING, 2 SCAN_QR_CODE) executes 1 GET /api/sessions, 2 GET /qr, 0 ensureWebhook HTTP calls, and 0 SQLite updates", async () => {
    const storedSessions = makeStoredSessions();
    const gatewaySessions = makeGatewaySessions();

    mockedPrisma.whatsAppSession.findMany.mockImplementation(async () =>
      storedSessions.map((s) => ({ ...s }))
    );

    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url === `${GATEWAY_URL}/api/sessions`) {
        return { data: gatewaySessions } as any;
      }
      const qrMatch = url.match(/\/api\/sessions\/gw-uuid-qr-(\d+)\/qr$/);
      if (qrMatch) {
        return { data: { qrCode: `data:image/png;base64,QR_CODE_${qrMatch[1]}` } } as any;
      }
      if (url.endsWith("/webhooks")) {
        return {
          data: [{ id: "wh-1", url: WEBHOOK_URL, active: true, events: ["*"] }],
        } as any;
      }
      throw new Error(`Unexpected GET ${url}`);
    });
    mockedAxios.patch.mockResolvedValue({ data: {} } as any);
    mockedAxios.post.mockResolvedValue({ data: {} } as any);

    // Poll 1: warms webhook verification cache for the 8 WORKING sessions
    const firstPoll = await WhatsAppService.getSessions();
    expect(firstPoll).toHaveLength(10);
    expect(mockedAxios.patch).not.toHaveBeenCalled();
    expect(mockedAxios.post).not.toHaveBeenCalled();

    // Reset counters before steady-state poll 2
    mockedAxios.get.mockClear();
    mockedAxios.patch.mockClear();
    mockedAxios.post.mockClear();
    mockedPrisma.whatsAppSession.update.mockClear();

    // Poll 2: steady state
    const secondPoll = await WhatsAppService.getSessions();
    expect(secondPoll).toHaveLength(10);

    const getUrls = mockedAxios.get.mock.calls.map(([url]) => url);
    const sessionsCalls = getUrls.filter((u) => u === `${GATEWAY_URL}/api/sessions`);
    const qrCalls = getUrls.filter((u) => /\/api\/sessions\/[^/]+\/qr$/.test(u));
    const webhookGetCalls = getUrls.filter((u) => /\/webhooks$/.test(u));

    expect(sessionsCalls).toHaveLength(1);
    expect(qrCalls).toHaveLength(2);
    expect(webhookGetCalls).toHaveLength(0);
    expect(mockedAxios.patch).toHaveBeenCalledTimes(0);
    expect(mockedAxios.post).toHaveBeenCalledTimes(0);
    expect(mockedPrisma.whatsAppSession.update).toHaveBeenCalledTimes(0);
  });

  it("transition from SCAN_QR_CODE to WORKING writes once, clears qrCodeUrl, and calls ensureWebhook without resolveSessionUuid", async () => {
    const stored: MockStoredSession = {
      id: "db-scan-1",
      sessionId: "sales-agent-1",
      engine: "whatsapp-web.js",
      phoneNumber: null,
      status: "SCAN_QR_CODE",
      qrCodeUrl: "data:image/png;base64,OLD_QR",
      apiKey: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    mockedPrisma.whatsAppSession.findMany.mockResolvedValue([{ ...stored }]);

    const resolveSpy = jest.spyOn(WhatsAppService, "resolveSessionUuid");
    const ensureSpy = jest.spyOn(WhatsAppService, "ensureWebhook");

    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url === `${GATEWAY_URL}/api/sessions`) {
        return {
          data: [
            {
              id: "gw-uuid-sales-1",
              name: "sales-agent-1",
              status: "working",
              phone: "+201234567890",
            },
          ],
        } as any;
      }
      if (url === `${GATEWAY_URL}/api/sessions/gw-uuid-sales-1/webhooks`) {
        return {
          data: [{ id: "wh-1", url: WEBHOOK_URL, active: true, events: ["*"] }],
        } as any;
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const result = await WhatsAppService.getSessions();

    expect(result).toHaveLength(1);
    expect(result[0].status).toBe("WORKING");
    expect(result[0].qrCodeUrl).toBeNull();
    expect(result[0].phoneNumber).toBe("+201234567890");

    expect(mockedPrisma.whatsAppSession.update).toHaveBeenCalledTimes(1);
    expect(mockedPrisma.whatsAppSession.update).toHaveBeenCalledWith({
      where: { id: "db-scan-1" },
      data: {
        status: "WORKING",
        qrCodeUrl: null,
        phoneNumber: "+201234567890",
      },
    });

    expect(ensureSpy).toHaveBeenCalledTimes(1);
    expect(ensureSpy).toHaveBeenCalledWith(
      "gw-uuid-sales-1",
      GATEWAY_URL,
      expect.any(Object),
      "gw-uuid-sales-1"
    );
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(mockedAxios.patch).not.toHaveBeenCalled();
  });

  it("ensureWebhook sends PATCH when matching webhook is inactive or missing wildcard events, and skips PATCH when already active with '*'", async () => {
    const headers = { "X-API-Key": "test-api-key" };

    // Case 1: inactive webhook -> must PATCH
    mockedAxios.get.mockResolvedValueOnce({
      data: [{ id: "wh-inactive", url: WEBHOOK_URL, active: false, events: ["message"] }],
    } as any);
    mockedAxios.patch.mockResolvedValueOnce({ data: {} } as any);

    await WhatsAppService.ensureWebhook("gw-uuid-1", GATEWAY_URL, headers, "gw-uuid-1");
    expect(mockedAxios.patch).toHaveBeenCalledTimes(1);
    expect(mockedAxios.patch).toHaveBeenCalledWith(
      `${GATEWAY_URL}/api/sessions/gw-uuid-1/webhooks/wh-inactive`,
      { active: true, events: ["*"] },
      expect.objectContaining({ headers })
    );

    // Case 2: active webhook with wildcard -> must skip PATCH (even on direct explicit lifecycle call)
    mockedAxios.patch.mockClear();
    mockedAxios.get.mockResolvedValueOnce({
      data: [{ id: "wh-active", url: WEBHOOK_URL, active: true, events: ["*"] }],
    } as any);

    await WhatsAppService.ensureWebhook("gw-uuid-1", GATEWAY_URL, headers, "gw-uuid-1");
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    expect(mockedAxios.patch).not.toHaveBeenCalled();
  });

  it("coalesces 5 simultaneous getSessions() calls into a single GET /api/sessions gateway request", async () => {
    const storedSessions = makeStoredSessions();
    const gatewaySessions = makeGatewaySessions();

    mockedPrisma.whatsAppSession.findMany.mockImplementation(async () =>
      storedSessions.map((s) => ({ ...s }))
    );

    mockedAxios.get.mockImplementation(async (url: string) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (url === `${GATEWAY_URL}/api/sessions`) {
        return { data: gatewaySessions } as any;
      }
      if (url.endsWith("/qr")) {
        return { data: { qrCode: "data:image/png;base64,QR_CODE_1" } } as any;
      }
      if (url.endsWith("/webhooks")) {
        return {
          data: [{ id: "wh-1", url: WEBHOOK_URL, active: true, events: ["*"] }],
        } as any;
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const results = await Promise.all([
      WhatsAppService.getSessions(),
      WhatsAppService.getSessions(),
      WhatsAppService.getSessions(),
      WhatsAppService.getSessions(),
      WhatsAppService.getSessions(),
    ]);

    expect(results).toHaveLength(5);
    for (const r of results) {
      expect(r).toHaveLength(10);
    }

    const sessionsCalls = mockedAxios.get.mock.calls.filter(
      ([url]) => url === `${GATEWAY_URL}/api/sessions`
    );
    expect(sessionsCalls).toHaveLength(1);
  });

  it("GET /api/whatsapp/sessions route coalesces concurrent requests and preserves response shape", async () => {
    const storedSessions = makeStoredSessions();
    const gatewaySessions = makeGatewaySessions();

    mockedPrisma.whatsAppSession.findMany.mockImplementation(async () =>
      storedSessions.map((s) => ({ ...s }))
    );

    mockedAxios.get.mockImplementation(async (url: string) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (url === `${GATEWAY_URL}/api/sessions`) {
        return { data: gatewaySessions } as any;
      }
      if (url.endsWith("/qr")) {
        return { data: { qrCode: "data:image/png;base64,QR_CODE_1" } } as any;
      }
      if (url.endsWith("/webhooks")) {
        return {
          data: [{ id: "wh-1", url: WEBHOOK_URL, active: true, events: ["*"] }],
        } as any;
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const prevAuthToken = process.env.AUTH_API_TOKEN;
    process.env.AUTH_API_TOKEN = "test-sessions-sync-token";
    const makeReq = () =>
      new NextRequest("http://localhost:3000/api/whatsapp/sessions", {
        method: "GET",
        headers: { Authorization: "Bearer test-sessions-sync-token" },
      });

    let responses: Response[];
    try {
      responses = await Promise.all([
        getSessionsRoute(makeReq()),
        getSessionsRoute(makeReq()),
        getSessionsRoute(makeReq()),
      ]);
    } finally {
      if (prevAuthToken === undefined) {
        delete process.env.AUTH_API_TOKEN;
      } else {
        process.env.AUTH_API_TOKEN = prevAuthToken;
      }
    }

    for (const res of responses) {
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(Array.isArray(json.sessions)).toBe(true);
      expect(json.sessions).toHaveLength(10);
    }

    const sessionsCalls = mockedAxios.get.mock.calls.filter(
      ([url]) => url === `${GATEWAY_URL}/api/sessions`
    );
    expect(sessionsCalls).toHaveLength(1);
  });

  it("returns stored SQLite rows without failing when OpenWA gateway is unreachable or times out", async () => {
    const storedSessions = makeStoredSessions();
    mockedPrisma.whatsAppSession.findMany.mockResolvedValue(storedSessions);
    mockedAxios.get.mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:2785"));

    const result = await WhatsAppService.getSessions();

    expect(result).toHaveLength(10);
    expect(result[0].sessionId).toBe("agent-working-1");
    expect(mockedPrisma.whatsAppSession.update).not.toHaveBeenCalled();
  });

  it("re-verifies webhook after verification TTL expires", async () => {
    const stored: MockStoredSession = {
      id: "db-working-1",
      sessionId: "agent-working-1",
      engine: "whatsapp-web.js",
      phoneNumber: "+201000000001",
      status: "WORKING",
      qrCodeUrl: null,
      apiKey: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockedPrisma.whatsAppSession.findMany.mockImplementation(async () => [{ ...stored }]);
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url === `${GATEWAY_URL}/api/sessions`) {
        return {
          data: [{ id: "gw-uuid-working-1", name: "agent-working-1", status: "working", phone: "+201000000001" }],
        } as any;
      }
      if (url.endsWith("/webhooks")) {
        return {
          data: [{ id: "wh-1", url: WEBHOOK_URL, active: true, events: ["*"] }],
        } as any;
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    WhatsAppService.WEBHOOK_VERIFY_TTL_MS = 50;

    // Poll 1: verifies webhook
    await WhatsAppService.getSessions();
    expect(
      mockedAxios.get.mock.calls.filter(([u]) => u.endsWith("/webhooks"))
    ).toHaveLength(1);

    // Poll 2 immediately: skips webhook check
    mockedAxios.get.mockClear();
    await WhatsAppService.getSessions();
    expect(
      mockedAxios.get.mock.calls.filter(([u]) => u.endsWith("/webhooks"))
    ).toHaveLength(0);

    // Wait for TTL expiry
    await new Promise((resolve) => setTimeout(resolve, 65));

    // Poll 3 after TTL expiry: re-verifies webhook
    mockedAxios.get.mockClear();
    await WhatsAppService.getSessions();
    expect(
      mockedAxios.get.mock.calls.filter(([u]) => u.endsWith("/webhooks"))
    ).toHaveLength(1);
  });
});
