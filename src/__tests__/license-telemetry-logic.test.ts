import fs from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";

const TEST_ADMIN_SECRET = "test-admin-secret-logic-123";
const origAdmin = process.env.ADMIN_API_SECRET;
process.env.ADMIN_API_SECRET = TEST_ADMIN_SECRET;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { LicenseStore } = require("../../license-server/store");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleRequest, store: serverStore } = require("../../license-server/server");

function makeMockReq(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : Buffer.alloc(0);
  const req: any = Readable.from(raw.length ? [raw] : []);
  req.method = method;
  req.url = url;
  req.headers = { host: "localhost:4100", "content-type": "application/json", ...headers };
  req.socket = { remoteAddress: "127.0.0.1" };
  return req;
}

function makeMockRes() {
  let statusCode = 0;
  let chunks: Buffer[] = [];
  let resHeaders: Record<string, any> = {};
  const res: any = {
    writeHead(code: number, h?: Record<string, any>) {
      statusCode = code;
      if (h) resHeaders = { ...resHeaders, ...h };
    },
    end(data?: any) {
      if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
    },
    get statusCode() {
      return statusCode;
    },
    get headers() {
      return resHeaders;
    },
    json() {
      return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    },
  };
  return res;
}

describe("License server & telemetry logical bug fixes", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-logic-test-"));
  const origBlob = process.env.BLOB_READ_WRITE_TOKEN;

  afterAll(() => {
    if (origAdmin === undefined) delete process.env.ADMIN_API_SECRET;
    else process.env.ADMIN_API_SECRET = origAdmin;
    if (origBlob === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = origBlob;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("store._readJson throws on transient Blob 500 errors and only falls back on 404", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "fake-token";
    const s = new LicenseStore(tmpDir);
    jest.mock("@vercel/blob", () => ({ get: jest.fn() }), { virtual: true });
    // Override module lookup via jest.doMock
    const blobMod = require("@vercel/blob");
    blobMod.get.mockRejectedValueOnce(Object.assign(new Error("Blob 500"), { statusCode: 500 }));
    await expect(s._readJson("licenses.json", { licenses: {} })).rejects.toThrow("Blob 500");

    blobMod.get.mockRejectedValueOnce(Object.assign(new Error("Not found"), { statusCode: 404 }));
    await expect(s._readJson("licenses.json", { licenses: {} })).resolves.toEqual({ licenses: {} });
    delete process.env.BLOB_READ_WRITE_TOKEN;
  });

  it("validateAndBindSeat atomically records usage in a single _writeAll call", async () => {
    const s = new LicenseStore(tmpDir);
    await s.create({
      key: "WA-TEST-ATOMIC-0001",
      customerName: "Atomic User",
      plan: "pro-monthly",
      status: "active",
      maxSeats: 1,
      hwids: [{ hwid: "hwid-1", deviceName: "PC", boundAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() }],
      entitlements: { maxSessions: 3, maxMessagesPerDay: 500 },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });

    const writeSpy = jest.spyOn(s, "_writeAll");
    const res = await s.validateAndBindSeat("WA-TEST-ATOMIC-0001", "hwid-1", {
      bindIfAvailable: false,
      usageDelta: 7,
      batchId: "batch-atomic-1",
    });
    expect(res.ok).toBe(true);
    expect(res.usage.dailyUsed).toBe(7);
    expect(res.usage.totalUsed).toBe(7);
    expect(writeSpy).toHaveBeenCalledTimes(1);

    // Duplicate batchId does not double-count
    const dup = await s.validateAndBindSeat("WA-TEST-ATOMIC-0001", "hwid-1", {
      bindIfAvailable: false,
      usageDelta: 7,
      batchId: "batch-atomic-1",
    });
    expect(dup.usage.dailyUsed).toBe(7);
    expect(dup.usage.totalUsed).toBe(7);
    writeSpy.mockRestore();
  });

  it("admin /limits preserves all entitlements, /edit clamps extreme expiresAt, and GET rolls over stale dailyUsed", async () => {
    const key = "WA-LIMITS-KEEP-0001";
    const origGet = serverStore.get.bind(serverStore);
    const mem: Record<string, any> = {
      [key]: {
        key,
        customerName: "Basma",
        plan: "annual",
        status: "active",
        maxSeats: 1,
        hwids: [],
        entitlements: {
          maxSessions: 5,
          maxMessagesPerDay: 1500,
          allowAiAutoReply: true,
          allowGroupSuite: true,
          allowMultiSessionCampaign: true,
          allowAutoReact: true,
          allowReadReceipts: true,
          allowMediaSteps: true,
          maxVariations: 12,
          maxFollowUpSteps: 6,
        },
        usage: {
          quotaDate: "2020-01-01",
          dailyUsed: 78,
          totalUsed: 141,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      },
    };

    const listSpy = jest.spyOn(serverStore, "list").mockImplementation(async () => Object.values(mem));
    const updateSpy = jest.spyOn(serverStore, "update").mockImplementation(async (k: unknown, updater: any) => {
      const keyStr = String(k);
      const next = typeof updater === "function" ? updater(mem[keyStr]) : { ...mem[keyStr], ...updater };
      mem[keyStr] = next;
      return next;
    });

    try {
      // 1. /limits preserves advanced entitlements
      const limRes = makeMockRes();
      await handleRequest(
        makeMockReq("POST", `/api/admin/licenses/${key}/limits`, { maxMessagesPerDay: 2000 }, {
          authorization: `Bearer ${process.env.ADMIN_API_SECRET}`,
        }),
        limRes
      );
      expect(limRes.statusCode).toBe(200);
      expect(mem[key].entitlements.maxMessagesPerDay).toBe(2000);
      expect(mem[key].entitlements.allowMultiSessionCampaign).toBe(true);
      expect(mem[key].entitlements.allowAutoReact).toBe(true);
      expect(mem[key].entitlements.allowReadReceipts).toBe(true);
      expect(mem[key].entitlements.allowMediaSteps).toBe(true);
      expect(mem[key].entitlements.maxVariations).toBe(12);
      expect(mem[key].entitlements.maxFollowUpSteps).toBe(6);

      // 2. /edit clamps extreme future expiresAt (year 29406)
      const editRes = makeMockRes();
      await handleRequest(
        makeMockReq("POST", `/api/admin/licenses/${key}/edit`, { expiresAt: "+029406-01-01T00:00:00.000Z" }, {
          authorization: `Bearer ${process.env.ADMIN_API_SECRET}`,
        }),
        editRes
      );
      expect(editRes.statusCode).toBe(200);
      const yearsAhead = (new Date(mem[key].expiresAt).getTime() - Date.now()) / (365 * 86_400_000);
      expect(yearsAhead).toBeLessThanOrEqual(10.05);

      // 3. GET /api/admin/licenses rolls over stale dailyUsed to 0 while keeping rawUsage & totalUsed
      const getRes = makeMockRes();
      await handleRequest(
        makeMockReq("GET", "/api/admin/licenses", undefined, {
          authorization: `Bearer ${process.env.ADMIN_API_SECRET}`,
        }),
        getRes
      );
      expect(getRes.statusCode).toBe(200);
      const row = getRes.json().licenses.find((l: any) => l.key === key);
      expect(row.usage.dailyUsed).toBe(0);
      expect(row.usage.totalUsed).toBe(141);
      expect(row.rawUsage.dailyUsed).toBe(78);
      expect(row.rawUsage.quotaDate).toBe("2020-01-01");
    } finally {
      listSpy.mockRestore();
      updateSpy.mockRestore();
      void origGet;
    }
  });
});
