import { NextRequest } from "next/server";
import axios from "axios";
import dns from "dns/promises";
import { GET, POST } from "@/app/api/whatsapp/settings/route";
import { WhatsAppService } from "@/services/whatsapp-service";
import { validateGatewayUrl } from "@/lib/gateway-url";
import { assertSafeGatewayUrl } from "@/lib/gateway-url-server";
import { sanitizeGatewayUrl } from "@/lib/openwa-client";
import { prisma } from "@/lib/prisma";

jest.mock("axios");
jest.mock("dns/promises", () => ({
  lookup: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    whatsAppSetting: {
      findUnique: jest.fn(),
      create: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    whatsAppSession: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    whatsAppOutreach: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    whatsAppMessage: {
      create: jest.fn(),
    },
  },
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockedDnsLookup = dns.lookup as jest.Mock;
const mockedPrisma = prisma as any;

function createRequest(
  method: "GET" | "POST",
  options: {
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
    cookie?: string;
  } = {}
): NextRequest {
  const headers = new Headers(options.headers || {});
  if (options.cookie) {
    headers.set("cookie", options.cookie);
  }
  if (method === "POST" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const init: RequestInit = { method, headers };
  if (method === "POST") {
    init.body =
      options.rawBody !== undefined
        ? options.rawBody
        : JSON.stringify(options.body ?? {});
  }

  return new NextRequest("http://localhost:3000/api/whatsapp/settings", init as any);
}

describe("Settings API Authentication, Validation, and Secret Redaction", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      AUTH_API_TOKEN: "super-secret-admin-token-2026",
      OPENWA_URL: "http://localhost:2785",
      OPENWA_API_KEY: "openwa-secret-key-xyz",
    };
    delete process.env.AUTH_SESSION_SECRET;
    delete process.env.ADMIN_API_TOKEN;
    delete process.env.ALLOWED_GATEWAY_HOSTS;
    delete process.env.OPENWA_GATEWAY_URL;
    delete process.env.SETTINGS_ADMIN_TOKEN;
    delete process.env.API_MASTER_KEY;

    mockedPrisma.whatsAppSetting.findUnique.mockResolvedValue({
      id: "default",
      gatewayUrl: "http://attacker.evil:9999",
      apiKey: "leaked-db-api-key",
      systemPrompt: "Default prompt",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
    });

    mockedPrisma.whatsAppSetting.upsert.mockImplementation(async ({ update }: any) => ({
      id: "default",
      gatewayUrl: "http://localhost:2785",
      apiKey: "",
      systemPrompt: update.systemPrompt ?? "Default prompt",
      delaySeconds: update.delaySeconds ?? 5,
      autoReply: update.autoReply ?? true,
      slangEnabled: update.slangEnabled ?? true,
    }));
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe("Authentication enforcement (401)", () => {
    it("rejects unauthenticated GET requests with 401", async () => {
      const res = await GET(createRequest("GET"));
      const json = await res.json();
      expect(res.status).toBe(401);
      expect(json.success).toBe(false);
    });

    it("rejects GET requests with invalid Bearer token with 401", async () => {
      const res = await GET(
        createRequest("GET", {
          headers: { Authorization: "Bearer wrong-token" },
        })
      );
      expect(res.status).toBe(401);
    });

    it("rejects unauthenticated POST requests with 401", async () => {
      const res = await POST(
        createRequest("POST", {
          body: { delaySeconds: 10 },
        })
      );
      expect(res.status).toBe(401);
      expect(mockedPrisma.whatsAppSetting.upsert).not.toHaveBeenCalled();
    });

    it("fails closed with 401 when no server auth token is configured", async () => {
      delete process.env.AUTH_API_TOKEN;
      delete process.env.AUTH_SESSION_SECRET;
      delete process.env.ADMIN_API_TOKEN;
      delete process.env.SETTINGS_ADMIN_TOKEN;
      delete process.env.API_MASTER_KEY;

      const res = await GET(
        createRequest("GET", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
        })
      );
      expect(res.status).toBe(401);
    });
  });

  describe("Secret redaction and server env lockdown", () => {
    it("redacts apiKey and returns hasApiKey + server-configured gatewayUrl on GET", async () => {
      const res = await GET(
        createRequest("GET", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
        })
      );
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.settings).toBeDefined();
      expect("apiKey" in json.settings).toBe(false);
      expect(json.settings.hasApiKey).toBe(true);
      // DB value "http://attacker.evil:9999" must be ignored in favor of OPENWA_URL
      expect(json.settings.gatewayUrl).toBe("http://localhost:2785");
    });

    it("rejects legacy X-Admin-Token header and redacts apiKey on authenticated Bearer POST", async () => {
      const legacyRes = await POST(
        createRequest("POST", {
          headers: { "X-Admin-Token": "super-secret-admin-token-2026" },
          body: { delaySeconds: 12 },
        })
      );
      expect(legacyRes.status).toBe(401);

      const res = await POST(
        createRequest("POST", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
          body: {
            systemPrompt: "Updated B2B consultant prompt",
            delaySeconds: 12,
            autoReply: false,
            slangEnabled: true,
          },
        })
      );
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect("apiKey" in json.settings).toBe(false);
      expect(json.settings.hasApiKey).toBe(true);
      expect(json.settings.delaySeconds).toBe(12);
      expect(json.settings.autoReply).toBe(false);
      expect(json.settings.systemPrompt).toBe("Updated B2B consultant prompt");
    });
  });

  describe("Strict Zod schema validation (400)", () => {
    it("rejects gatewayUrl override attempts with 400", async () => {
      const res = await POST(
        createRequest("POST", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
          body: {
            gatewayUrl: "http://169.254.169.254/latest/meta-data",
            delaySeconds: 5,
          },
        })
      );
      const json = await res.json();

      expect(res.status).toBe(400);
      expect(json.success).toBe(false);
      expect(mockedPrisma.whatsAppSetting.upsert).not.toHaveBeenCalled();
    });

    it("rejects apiKey override attempts and unknown fields with 400", async () => {
      const resApiKey = await POST(
        createRequest("POST", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
          body: { apiKey: "injected-key" },
        })
      );
      expect(resApiKey.status).toBe(400);

      const resUnknown = await POST(
        createRequest("POST", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
          body: { delaySeconds: 10, unexpectedField: "nope" },
        })
      );
      expect(resUnknown.status).toBe(400);
      expect(mockedPrisma.whatsAppSetting.upsert).not.toHaveBeenCalled();
    });

    it("rejects out-of-range delaySeconds and oversized systemPrompt with 400", async () => {
      const resLowDelay = await POST(
        createRequest("POST", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
          body: { delaySeconds: 0 },
        })
      );
      expect(resLowDelay.status).toBe(400);

      const resHighDelay = await POST(
        createRequest("POST", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
          body: { delaySeconds: 301 },
        })
      );
      expect(resHighDelay.status).toBe(400);

      const resHugePrompt = await POST(
        createRequest("POST", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
          body: { systemPrompt: "A".repeat(10001) },
        })
      );
      expect(resHugePrompt.status).toBe(400);
    });

    it("rejects malformed JSON bodies with 400", async () => {
      const res = await POST(
        createRequest("POST", {
          headers: { Authorization: "Bearer super-secret-admin-token-2026" },
          rawBody: "{not-valid-json",
        })
      );
      expect(res.status).toBe(400);
    });

    it("rejects unvalidated gatewayUrl in direct WhatsAppService.updateSettings calls", async () => {
      await expect(
        WhatsAppService.updateSettings({
          gatewayUrl: "http://169.254.169.254",
        } as any)
      ).rejects.toThrow();
    });
  });
});

describe("Gateway URL SSRF Defenses and Redirect Protection", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      OPENWA_URL: "http://localhost:2785",
      OPENWA_API_KEY: "test-gateway-key",
    };
    delete process.env.ALLOWED_GATEWAY_HOSTS;
    delete process.env.OPENWA_GATEWAY_URL;

    mockedDnsLookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("allows localhost and explicitly configured OPENWA_URL / ALLOWED_GATEWAY_HOSTS", () => {
    expect(validateGatewayUrl("http://localhost:2785/api/")).toBe("http://localhost:2785");
    expect(WhatsAppService.normalizeGatewayUrl("http://localhost:2785/api")).toBe("http://localhost:2785");
    expect(sanitizeGatewayUrl("http://localhost:2785")).toBe("http://localhost:2785/api");

    process.env.OPENWA_URL = "http://openwa:2785";
    expect(validateGatewayUrl("http://openwa:2785")).toBe("http://openwa:2785");

    process.env.ALLOWED_GATEWAY_HOSTS = "gateway, 10.0.0.5:2785";
    expect(validateGatewayUrl("https://gateway:2785/api")).toBe("https://gateway:2785");
    expect(validateGatewayUrl("http://10.0.0.5:2785")).toBe("http://10.0.0.5:2785");
  });

  it("rejects non-http(s) schemes, embedded credentials, and non-allowlisted hosts", () => {
    expect(() => validateGatewayUrl("file:///etc/passwd")).toThrow(/scheme/i);
    expect(() => validateGatewayUrl("gopher://localhost:2785")).toThrow(/scheme/i);
    expect(() => validateGatewayUrl("ftp://localhost:2785")).toThrow(/scheme/i);
    expect(() => validateGatewayUrl("http://user:pass@localhost:2785")).toThrow(/credentials/i);
    expect(() => validateGatewayUrl("http://attacker.com:2785")).toThrow(/allowlist/i);
    expect(() => WhatsAppService.normalizeGatewayUrl("http://attacker.com:2785")).toThrow(/allowlist/i);
  });

  it("unconditionally rejects link-local and cloud metadata IPs even if listed in env", () => {
    process.env.ALLOWED_GATEWAY_HOSTS =
      "169.254.169.254,metadata.google.internal,[fe80::1],[::ffff:169.254.169.254],[fd00:ec2::254]";

    expect(() => validateGatewayUrl("http://169.254.169.254/latest/meta-data")).toThrow(/blocked/i);
    expect(() => validateGatewayUrl("http://169.254.170.2/v2/credentials")).toThrow(/blocked/i);
    expect(() => validateGatewayUrl("http://metadata.google.internal")).toThrow(/blocked/i);
    expect(() => validateGatewayUrl("http://[fe80::1]:2785")).toThrow(/blocked/i);
    expect(() => validateGatewayUrl("http://[::ffff:169.254.169.254]:80")).toThrow(/blocked/i);
    expect(() => validateGatewayUrl("http://[fd00:ec2::254]")).toThrow(/blocked/i);
    // Obfuscated decimal IPv4 for 169.254.169.254
    expect(() => validateGatewayUrl("http://2852039166")).toThrow(/blocked/i);
  });

  it("rejects allowlisted hostnames that resolve via DNS to link-local or metadata IPs", async () => {
    process.env.ALLOWED_GATEWAY_HOSTS = "rebind.internal";

    mockedDnsLookup.mockResolvedValueOnce([{ address: "169.254.169.254", family: 4 }]);
    await expect(assertSafeGatewayUrl("http://rebind.internal:2785")).rejects.toThrow(/blocked address/i);

    mockedDnsLookup.mockResolvedValueOnce([{ address: "fe80::1", family: 6 }]);
    await expect(assertSafeGatewayUrl("http://rebind.internal:2785")).rejects.toThrow(/blocked address/i);

    mockedDnsLookup.mockResolvedValueOnce([{ address: "::ffff:169.254.169.254", family: 6 }]);
    await expect(assertSafeGatewayUrl("http://rebind.internal:2785")).rejects.toThrow(/blocked address/i);

    mockedDnsLookup.mockResolvedValueOnce([{ address: "172.18.0.5", family: 4 }]);
    await expect(assertSafeGatewayUrl("http://rebind.internal:2785")).resolves.toBe(
      "http://rebind.internal:2785"
    );
  });

  it("configures maxRedirects: 0 on outbound axios gateway calls in WhatsAppService", async () => {
    mockedPrisma.whatsAppSetting.findUnique.mockResolvedValue({
      id: "default",
      gatewayUrl: "http://localhost:2785",
      apiKey: "",
      systemPrompt: "Prompt",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
    });

    mockedAxios.get.mockResolvedValue({
      status: 200,
      data: [{ id: "sess-uuid-1", name: "sales-agent-1", status: "ready" }],
    });
    mockedAxios.post.mockResolvedValue({
      status: 200,
      data: { success: true, id: "msg-1" },
    });

    const ready = await WhatsAppService.isSessionReady({ sessionId: "sales-agent-1" });
    expect(ready).toBe(true);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      "http://localhost:2785/api/sessions",
      expect.objectContaining({ maxRedirects: 0 })
    );

    mockedAxios.get.mockClear();
    mockedAxios.post.mockClear();

    const sent = await WhatsAppService.sendTextViaGateway(
      { sessionId: "sales-agent-1" },
      "201012345678@c.us",
      "Hello!"
    );
    expect(sent).toBe(true);

    // Every single outbound axios.get and axios.post call must have maxRedirects: 0
    for (const call of mockedAxios.get.mock.calls) {
      expect(call[1]).toEqual(expect.objectContaining({ maxRedirects: 0 }));
    }
    for (const call of mockedAxios.post.mock.calls) {
      expect(call[2]).toEqual(expect.objectContaining({ maxRedirects: 0 }));
    }
  });
});
