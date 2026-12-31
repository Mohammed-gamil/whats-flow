import { NextRequest } from "next/server";

const mockFindMany = jest.fn();
const mockCount = jest.fn();
const mockFindUnique = jest.fn();

jest.mock("@/lib/prisma", () => ({
  prisma: {
    whatsAppOutreach: {
      findMany: (...args: any[]) => mockFindMany(...args),
      count: (...args: any[]) => mockCount(...args),
      findUnique: (...args: any[]) => mockFindUnique(...args),
    },
  },
}));

import { WhatsAppService } from "@/services/whatsapp-service";
import { GET as getOutreachList } from "@/app/api/whatsapp/outreach/route";
import { GET as getOutreachDetail } from "@/app/api/whatsapp/outreach/[id]/route";

function makeOutreachRow(idx: number, status = "sent", messageCount = 1) {
  return {
    id: `outreach_${idx}`,
    leadId: `lead_${idx}`,
    leadType: "lead",
    contactPhone: `201000000${String(idx).padStart(3, "0")}@c.us`,
    recipientName: `Contact ${idx}`,
    status,
    initialHook: `Hook ${idx}`,
    sentiment: null,
    leadScore: 0,
    isHumanHandled: false,
    sessionId: "sess_1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    messages: Array.from({ length: messageCount }, (_, mIdx) => ({
      id: `msg_${idx}_${mIdx}`,
      outreachId: `outreach_${idx}`,
      direction: mIdx % 2 === 0 ? "outbound" : "inbound",
      senderJid: "sdr_agent",
      body: `Message ${mIdx} for outreach ${idx}`,
      msgType: "text",
      waMessageId: null,
      createdAt: new Date(`2026-01-02T00:${String(mIdx).padStart(2, "0")}:00.000Z`),
    })),
  };
}

describe("WhatsAppService outreach pagination & on-demand thread loading", () => {
  const TEST_AUTH_TOKEN = "test_outreach_page_auth_token_2026";
  const authHeaders = { Authorization: `Bearer ${TEST_AUTH_TOKEN}` };
  const prevAuthToken = process.env.AUTH_API_TOKEN;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AUTH_API_TOKEN = TEST_AUTH_TOKEN;
  });

  afterAll(() => {
    if (prevAuthToken === undefined) {
      delete process.env.AUTH_API_TOKEN;
    } else {
      process.env.AUTH_API_TOKEN = prevAuthToken;
    }
  });

  describe("WhatsAppService.getOutreaches", () => {
    it("uses default limit 50, fetches only latest message, excludes session, and returns queuedCount", async () => {
      const rows = [makeOutreachRow(1, "queued", 1), makeOutreachRow(2, "replied", 1)];
      mockFindMany.mockResolvedValue(rows);
      mockCount.mockResolvedValue(12);

      const result = await WhatsAppService.getOutreaches();

      expect(mockFindMany).toHaveBeenCalledWith({
        take: 51,
        include: {
          messages: {
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      });
      // Ensure session is never included in the Prisma query
      const prismaArg = mockFindMany.mock.calls[0][0];
      expect(prismaArg.include).not.toHaveProperty("session");

      expect(mockCount).toHaveBeenCalledWith({ where: { status: "queued" } });
      expect(result.outreaches).toHaveLength(2);
      expect(result.hasMore).toBe(false);
      expect(result.nextCursor).toBeNull();
      expect(result.queuedCount).toBe(12);

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('"session"');
      expect(serialized).not.toContain('"qrCodeUrl"');
      expect(serialized).not.toContain('"apiKey"');
    });

    it("caps limit at 100 and computes nextCursor/hasMore when extra row is returned", async () => {
      const rows = Array.from({ length: 101 }, (_, i) => makeOutreachRow(i + 1));
      mockFindMany.mockResolvedValue(rows);
      mockCount.mockResolvedValue(5);

      const result = await WhatsAppService.getOutreaches({ limit: 500 });

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 101,
        })
      );
      expect(result.outreaches).toHaveLength(100);
      expect(result.hasMore).toBe(true);
      expect(result.nextCursor).toBe("outreach_100");
      expect(result.queuedCount).toBe(5);
    });

    it("applies cursor and skip: 1 when cursor is provided", async () => {
      const rows = [makeOutreachRow(11), makeOutreachRow(12), makeOutreachRow(13)];
      mockFindMany.mockResolvedValue(rows);
      mockCount.mockResolvedValue(0);

      const result = await WhatsAppService.getOutreaches({ limit: 2, cursor: "outreach_10" });

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 3,
          cursor: { id: "outreach_10" },
          skip: 1,
        })
      );
      expect(result.outreaches.map((o) => o.id)).toEqual(["outreach_11", "outreach_12"]);
      expect(result.hasMore).toBe(true);
      expect(result.nextCursor).toBe("outreach_12");
    });
  });

  describe("WhatsAppService.getOutreachById", () => {
    it("loads ordered messages without including session", async () => {
      const row = makeOutreachRow(7, "replied", 3);
      mockFindUnique.mockResolvedValue(row);

      const result = await WhatsAppService.getOutreachById("outreach_7");

      expect(mockFindUnique).toHaveBeenCalledWith({
        where: { id: "outreach_7" },
        include: {
          messages: { orderBy: { createdAt: "asc" } },
        },
      });
      const prismaArg = mockFindUnique.mock.calls[0][0];
      expect(prismaArg.include).not.toHaveProperty("session");

      expect(result?.id).toBe("outreach_7");
      expect(result?.messages).toHaveLength(3);
    });

    it("returns null when outreach does not exist", async () => {
      mockFindUnique.mockResolvedValue(null);

      const result = await WhatsAppService.getOutreachById("nonexistent");
      expect(result).toBeNull();
    });
  });

  describe("GET /api/whatsapp/outreach", () => {
    it("is backward-compatible without query params and returns bounded summaries", async () => {
      mockFindMany.mockResolvedValue([makeOutreachRow(1, "queued", 1)]);
      mockCount.mockResolvedValue(1);

      const req = new NextRequest("http://localhost:3000/api/whatsapp/outreach", {
        headers: authHeaders,
      });
      const res = await getOutreachList(req);
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.outreaches).toHaveLength(1);
      expect(body.outreaches[0].messages).toHaveLength(1);
      expect(body.hasMore).toBe(false);
      expect(body.nextCursor).toBeNull();
      expect(body.queuedCount).toBe(1);
      expect(body.outreaches[0]).not.toHaveProperty("session");
      expect(body.outreaches[0]).not.toHaveProperty("qrCodeUrl");
      expect(body.outreaches[0]).not.toHaveProperty("apiKey");
    });

    it("forwards validated limit and cursor query params", async () => {
      mockFindMany.mockResolvedValue([
        makeOutreachRow(3),
        makeOutreachRow(4),
        makeOutreachRow(5),
      ]);
      mockCount.mockResolvedValue(4);

      const req = new NextRequest(
        "http://localhost:3000/api/whatsapp/outreach?limit=2&cursor=outreach_2",
        { headers: authHeaders }
      );
      const res = await getOutreachList(req);
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.outreaches).toHaveLength(2);
      expect(body.hasMore).toBe(true);
      expect(body.nextCursor).toBe("outreach_4");
      expect(body.queuedCount).toBe(4);
    });

    it("rejects invalid limit query parameters with 400", async () => {
      for (const bad of ["abc", "0", "-5", "12.5"]) {
        const req = new NextRequest(
          `http://localhost:3000/api/whatsapp/outreach?limit=${encodeURIComponent(bad)}`,
          { headers: authHeaders }
        );
        const res = await getOutreachList(req);
        const body = await res.json();
        expect(res.status).toBe(400);
        expect(body.success).toBe(false);
      }
    });
  });

  describe("GET /api/whatsapp/outreach/[id]", () => {
    it("returns 200 with ordered messages and no session for valid ID", async () => {
      mockFindUnique.mockResolvedValue(makeOutreachRow(9, "replied", 4));

      const req = new NextRequest("http://localhost:3000/api/whatsapp/outreach/outreach_9", {
        headers: authHeaders,
      });
      const res = await getOutreachDetail(req, {
        params: Promise.resolve({ id: "outreach_9" }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.outreach.id).toBe("outreach_9");
      expect(body.outreach.messages).toHaveLength(4);
      expect(body.outreach).not.toHaveProperty("session");
      expect(body.outreach).not.toHaveProperty("qrCodeUrl");
      expect(body.outreach).not.toHaveProperty("apiKey");
    });

    it("returns 404 for unknown outreach ID", async () => {
      mockFindUnique.mockResolvedValue(null);

      const req = new NextRequest("http://localhost:3000/api/whatsapp/outreach/missing_id", {
        headers: authHeaders,
      });
      const res = await getOutreachDetail(req, {
        params: Promise.resolve({ id: "missing_id" }),
      });
      const body = await res.json();

      expect(res.status).toBe(404);
      expect(body.success).toBe(false);
    });
  });
});
