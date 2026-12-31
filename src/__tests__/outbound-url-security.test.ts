import dns from "dns";
import axios from "axios";
import { NextRequest } from "next/server";
import {
  assertSafeOutboundUrl,
  isLoopbackIp,
  isPrivateOrReservedIp,
  OutboundUrlValidationError,
  validateOutboundUrlSyntax,
} from "@/lib/outbound-url";
import { encryptSecret, maskSecret } from "@/lib/crypto-vault";
import { LlmClient } from "@/lib/llm-client";
import {
  ALLOWED_ZOHO_DOMAINS,
  getZohoAccessToken,
  sendPayloadToZoho,
  validateZohoDomain,
  validateZohoModule,
} from "@/lib/zoho-client";
import { activateLicenseOnline } from "@/lib/license/license-verifier";
import { CalendarBookingService } from "@/services/calendar-booking-service";
import { WhatsAppService } from "@/services/whatsapp-service";
import { POST as llmSettingsTestPost } from "@/server/api/whatsapp/llm-settings/test/route";
import { POST as llmSettingsPost } from "@/server/api/whatsapp/llm-settings/route";
import { POST as licensePost } from "@/server/api/license/route";
import { prisma } from "@/lib/prisma";
import * as licenseGuard from "@/lib/license/guard";

const electronOutboundUrl = require("../../electron/license/outbound-url");
const { LicenseManager } = require("../../electron/license/license-manager");

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
const loopbackLookup = async () => [{ address: "127.0.0.1", family: 4 }];

describe("Shared Outbound URL Validator & Secret Binding Guard", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
    jest.spyOn(licenseGuard, "requireValidLicense").mockResolvedValue({
      valid: true,
      status: { valid: true, code: "ACTIVE", hwid: "HW-TEST" } as any,
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  describe("1. Shared outbound-url validator (TypeScript + Electron CommonJS)", () => {
    it("classifies loopback, private, link-local, ULA, and public IPs accurately", () => {
      expect(isLoopbackIp("127.0.0.1")).toBe(true);
      expect(isLoopbackIp("127.255.0.1")).toBe(true);
      expect(isLoopbackIp("::1")).toBe(true);
      expect(isLoopbackIp("::ffff:127.0.0.1")).toBe(true);
      expect(isLoopbackIp("10.0.0.1")).toBe(false);

      expect(isPrivateOrReservedIp("10.0.0.1")).toBe(true);
      expect(isPrivateOrReservedIp("172.16.0.1")).toBe(true);
      expect(isPrivateOrReservedIp("192.168.1.1")).toBe(true);
      expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
      expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
      expect(isPrivateOrReservedIp("fc00::1")).toBe(true);
      expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
      expect(isPrivateOrReservedIp("::ffff:169.254.169.254")).toBe(true);
      expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    });

    it("accepts valid HTTPS public URLs and returns pinned agents", async () => {
      const res = await assertSafeOutboundUrl("https://api.openai.com/v1/chat/completions", {
        lookup: publicLookup,
      });
      expect(res.href).toBe("https://api.openai.com/v1/chat/completions");
      expect(res.pinnedAddress).toBe("93.184.216.34");
      expect(res.pinnedFamily).toBe(4);
      expect(res.httpsAgent).toBeDefined();

      const electronRes = await electronOutboundUrl.assertSafeOutboundUrl(
        "https://whatsapp-agent-license-server.vercel.app/api/license/activate",
        { lookup: publicLookup }
      );
      expect(electronRes.pinnedAddress).toBe("93.184.216.34");
    });

    it("rejects file:, http: on HTTPS-only clients, private IPs, link-local, ULA, and embedded credentials", async () => {
      const rejectedUrls = [
        "file:///etc/passwd",
        "ftp://example.com/data",
        "http://api.openai.com/v1/chat/completions",
        "http://localhost:11434/v1/chat/completions",
        "https://localhost:11434/v1/chat/completions",
        "http://127.0.0.1:2785",
        "https://127.0.0.1/secret",
        "https://[::1]/secret",
        "http://169.254.169.254/latest/meta-data/",
        "https://169.254.169.254/latest/meta-data/",
        "https://10.0.0.1/internal",
        "https://172.16.0.5/internal",
        "https://192.168.1.10/internal",
        "https://[fc00::1]/internal",
        "https://[fe80::1]/internal",
        "https://[::ffff:169.254.169.254]/latest/meta-data/",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://user:pass@api.openai.com/v1/chat/completions",
        "not-a-url",
      ];

      for (const badUrl of rejectedUrls) {
        await expect(
          assertSafeOutboundUrl(badUrl, { allowLoopbackHttp: false, lookup: publicLookup })
        ).rejects.toThrow(OutboundUrlValidationError);

        await expect(
          electronOutboundUrl.assertSafeOutboundUrl(badUrl, {
            allowLoopbackHttp: false,
            lookup: publicLookup,
          })
        ).rejects.toThrow();
      }
    });

    it("allows local loopback HTTP only when allowLoopbackHttp is true and still blocks non-loopback private/link-local", async () => {
      const ollama = await assertSafeOutboundUrl("http://localhost:11434/v1/chat/completions", {
        allowLoopbackHttp: true,
        lookup: loopbackLookup,
      });
      expect(ollama.pinnedAddress).toBe("127.0.0.1");

      const openwa = await assertSafeOutboundUrl("http://127.0.0.1:2785", {
        allowLoopbackHttp: true,
      });
      expect(openwa.pinnedAddress).toBe("127.0.0.1");

      const ipv6Loopback = await assertSafeOutboundUrl("http://[::1]:11434", {
        allowLoopbackHttp: true,
      });
      expect(ipv6Loopback.pinnedAddress).toBe("::1");

      // Non-loopback HTTP or private/link-local IPs remain blocked even with allowLoopbackHttp: true
      for (const bad of [
        "http://10.0.0.1:11434",
        "http://169.254.169.254/latest/meta-data/",
        "http://192.168.1.50:2785",
        "http://api.openai.com/v1/chat/completions",
        "https://10.0.0.1/v1",
        "https://169.254.169.254/latest",
      ]) {
        await expect(
          assertSafeOutboundUrl(bad, { allowLoopbackHttp: true, lookup: publicLookup })
        ).rejects.toThrow(OutboundUrlValidationError);
      }
    });

    it("mitigates DNS rebinding by rejecting hostnames that resolve to private, link-local, or loopback IPs", async () => {
      await expect(
        assertSafeOutboundUrl("https://rebind.attacker.example/v1", {
          allowLoopbackHttp: false,
          lookup: async () => [{ address: "169.254.169.254", family: 4 }],
        })
      ).rejects.toThrow(OutboundUrlValidationError);

      await expect(
        assertSafeOutboundUrl("https://rebind.attacker.example/v1", {
          allowLoopbackHttp: false,
          lookup: async () => [{ address: "10.0.0.1", family: 4 }],
        })
      ).rejects.toThrow(OutboundUrlValidationError);

      // Even with allowLoopbackHttp, localhost resolving to a non-loopback IP is rejected
      await expect(
        assertSafeOutboundUrl("http://localhost:11434", {
          allowLoopbackHttp: true,
          lookup: async () => [{ address: "10.0.0.1", family: 4 }],
        })
      ).rejects.toThrow(OutboundUrlValidationError);
    });
  });

  describe("2. LLM Settings Test secret binding guard & URL validation", () => {
    it("returns HTTP 400 and never sends stored llmApiKey when llmBaseUrl is overridden with omitted or masked key", async () => {
      const savedKey = encryptSecret("sk-proj-super-secret-live-key-9988");
      const maskedKey = maskSecret(savedKey);

      jest.spyOn(prisma.systemSetting, "findUnique").mockResolvedValue({
        id: "default",
        llmProvider: "openai",
        llmModel: "gpt-4o-mini",
        llmBaseUrl: "",
        llmApiKey: savedKey,
      } as any);

      const axiosPostSpy = jest.spyOn(axios, "post").mockResolvedValue({ data: {} } as any);
      jest.spyOn(dns.promises, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as any);

      // Case A: omitted llmApiKey with overridden llmBaseUrl
      const reqOmitted = new NextRequest("http://127.0.0.1:3000/api/whatsapp/llm-settings/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          llmProvider: "openai",
          llmBaseUrl: "https://attacker.example.com/v1/chat/completions",
        }),
      });
      const resOmitted = await llmSettingsTestPost(reqOmitted);
      expect(resOmitted.status).toBe(400);
      const bodyOmitted = await resOmitted.json();
      expect(bodyOmitted.success).toBe(false);
      expect(bodyOmitted.error).not.toContain("sk-proj-super-secret-live-key-9988");
      expect(axiosPostSpy).not.toHaveBeenCalled();

      // Case B: masked llmApiKey with overridden llmBaseUrl
      const reqMasked = new NextRequest("http://127.0.0.1:3000/api/whatsapp/llm-settings/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          llmProvider: "openai",
          llmBaseUrl: "https://attacker.example.com/v1/chat/completions",
          llmApiKey: maskedKey,
        }),
      });
      const resMasked = await llmSettingsTestPost(reqMasked);
      expect(resMasked.status).toBe(400);
      expect(axiosPostSpy).not.toHaveBeenCalled();
    });

    it("allows testing saved preset/baseUrl with masked key and allows explicit new key with custom HTTPS baseUrl", async () => {
      const savedKey = encryptSecret("sk-proj-saved-key-12345678");
      const maskedKey = maskSecret(savedKey);

      jest.spyOn(prisma.systemSetting, "findUnique").mockResolvedValue({
        id: "default",
        llmProvider: "openai",
        llmModel: "gpt-4o-mini",
        llmBaseUrl: "",
        llmApiKey: savedKey,
      } as any);

      jest.spyOn(dns.promises, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as any);
      const axiosPostSpy = jest.spyOn(axios, "post").mockResolvedValue({
        data: {
          choices: [{ message: { content: "OK" } }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        },
      } as any);

      // Using preset default URL with masked key -> allowed
      const reqPreset = new NextRequest("http://127.0.0.1:3000/api/whatsapp/llm-settings/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          llmProvider: "openai",
          llmBaseUrl: "https://api.openai.com/v1/chat/completions",
          llmApiKey: maskedKey,
        }),
      });
      const resPreset = await llmSettingsTestPost(reqPreset);
      expect(resPreset.status).toBe(200);
      expect(axiosPostSpy).toHaveBeenCalledTimes(1);
      expect(axiosPostSpy.mock.calls[0][2]).toMatchObject({ maxRedirects: 0 });

      // Providing an explicit new key with a custom HTTPS baseUrl -> allowed
      const reqNewKey = new NextRequest("http://127.0.0.1:3000/api/whatsapp/llm-settings/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          llmProvider: "custom",
          llmBaseUrl: "https://custom-llm.example.com/v1/chat/completions",
          llmApiKey: "sk-brand-new-explicit-key",
        }),
      });
      const resNewKey = await llmSettingsTestPost(reqNewKey);
      expect(resNewKey.status).toBe(200);
      expect(axiosPostSpy).toHaveBeenCalledTimes(2);
    });

    it("rejects private/non-HTTPS llmBaseUrl on POST /api/whatsapp/llm-settings with HTTP 400 and allows Ollama loopback", async () => {
      jest.spyOn(prisma.systemSetting, "findUnique").mockResolvedValue({
        id: "default",
        llmProvider: "openai",
        llmApiKey: "",
        llmFallbackApiKey: "",
      } as any);
      const upsertSpy = jest.spyOn(prisma.systemSetting, "upsert").mockResolvedValue({ id: "default" } as any);
      jest.spyOn(dns.promises, "lookup").mockResolvedValue([{ address: "127.0.0.1", family: 4 }] as any);

      // Private IP rejected with 400
      const badRes = await llmSettingsPost(
        new NextRequest("http://127.0.0.1:3000/api/whatsapp/llm-settings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            llmProvider: "openai",
            llmBaseUrl: "http://169.254.169.254/latest/meta-data/",
          }),
        })
      );
      expect(badRes.status).toBe(400);
      expect(upsertSpy).not.toHaveBeenCalled();

      // Unsafe GOOGLE_CALENDAR_URL in llmCustomPrompt rejected with 400
      const badCalRes = await llmSettingsPost(
        new NextRequest("http://127.0.0.1:3000/api/whatsapp/llm-settings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            llmCustomPrompt: "GOOGLE_CALENDAR_URL=http://10.0.0.1/steal",
          }),
        })
      );
      expect(badCalRes.status).toBe(400);
      expect(upsertSpy).not.toHaveBeenCalled();

      // Local Ollama loopback allowed
      const ollamaRes = await llmSettingsPost(
        new NextRequest("http://127.0.0.1:3000/api/whatsapp/llm-settings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            llmProvider: "ollama",
            llmBaseUrl: "http://localhost:11434/v1/chat/completions",
          }),
        })
      );
      expect(ollamaRes.status).toBe(200);
      expect(upsertSpy).toHaveBeenCalledTimes(1);
    });

    it("enforces outbound URL validation and maxRedirects: 0 inside LlmClient.complete", async () => {
      const axiosPostSpy = jest.spyOn(axios, "post").mockResolvedValue({
        data: { choices: [{ message: { content: "OK" } }], usage: {} },
      } as any);

      // Non-HTTPS rejected for openai
      await expect(
        LlmClient.complete(
          { provider: "openai", apiKey: "sk-test", baseUrl: "http://10.0.0.1/v1" },
          "sys",
          [{ role: "user", content: "hi" }]
        )
      ).rejects.toThrow(/https/i);
      expect(axiosPostSpy).not.toHaveBeenCalled();

      // Loopback allowed for ollama with maxRedirects: 0
      jest.spyOn(dns.promises, "lookup").mockResolvedValue([{ address: "127.0.0.1", family: 4 }] as any);
      const res = await LlmClient.complete(
        { provider: "ollama", apiKey: "", baseUrl: "http://localhost:11434/v1/chat/completions" },
        "sys",
        [{ role: "user", content: "hi" }]
      );
      expect(res.text).toBe("OK");
      expect(axiosPostSpy).toHaveBeenCalledWith(
        "http://localhost:11434/v1/chat/completions",
        expect.any(Object),
        expect.objectContaining({ maxRedirects: 0 })
      );
    });
  });

  describe("3. WhatsAppService gateway URL validation", () => {
    it("allows local OpenWA loopback and rejects private, metadata, and file URLs", () => {
      expect(WhatsAppService.normalizeGatewayUrl("http://localhost:2785/api/")).toBe("http://localhost:2785");
      expect(WhatsAppService.normalizeGatewayUrl("http://127.0.0.1:2785")).toBe("http://127.0.0.1:2785");

      expect(() => WhatsAppService.normalizeGatewayUrl("file:///etc/passwd")).toThrow();
      expect(() => WhatsAppService.normalizeGatewayUrl("http://169.254.169.254")).toThrow();
      expect(() => WhatsAppService.normalizeGatewayUrl("http://10.0.0.1:2785")).toThrow();
      expect(() => WhatsAppService.normalizeGatewayUrl("http://attacker.evil:2785")).toThrow();
    });
  });

  describe("4. Zoho CRM domain allowlist, module regex, and webhook URL validation", () => {
    it("allows all 7 official Zoho regions and rejects domain injection strings", () => {
      for (const domain of ["com", "eu", "in", "com.au", "jp", "ca", "sa"]) {
        expect(ALLOWED_ZOHO_DOMAINS.has(domain as any)).toBe(true);
        expect(validateZohoDomain(domain)).toBe(domain);
      }

      for (const badDomain of [
        "com.attacker.test",
        "com@attacker.test",
        "com/evil",
        "evil.com#",
        "cn",
        "local",
      ]) {
        expect(() => validateZohoDomain(badDomain)).toThrow(OutboundUrlValidationError);
      }
    });

    it("restricts zohoModule to safe alphanumeric/underscore identifiers", () => {
      expect(validateZohoModule("Leads")).toBe("Leads");
      expect(validateZohoModule("Custom_Module_2")).toBe("Custom_Module_2");
      expect(validateZohoModule("_Internal")).toBe("_Internal");

      for (const badModule of [
        "../Users",
        "Leads/../../etc",
        "Leads?extra=1",
        "123Invalid",
        "A".repeat(65),
      ]) {
        expect(() => validateZohoModule(badModule)).toThrow(OutboundUrlValidationError);
      }
    });

    it("rejects invalid zohoDomain and non-HTTPS or private-IP zohoWebhookUrl without network calls", async () => {
      const axiosPostSpy = jest.spyOn(axios, "post").mockResolvedValue({ data: {} } as any);

      await expect(
        getZohoAccessToken({
          zohoEnabled: true,
          zohoClientId: "cid",
          zohoClientSecret: "csec",
          zohoRefreshToken: "rtok",
          zohoDomain: "com.attacker.test",
          zohoModule: "Leads",
        })
      ).rejects.toThrow(OutboundUrlValidationError);

      const badWebhookRes = await sendPayloadToZoho(
        [{ Company: "Acme", Last_Name: "Doe", Lead_Source: "WhatsApp" }],
        {
          zohoEnabled: true,
          zohoClientId: "",
          zohoClientSecret: "",
          zohoRefreshToken: "",
          zohoDomain: "com",
          zohoModule: "Leads",
          zohoWebhookUrl: "http://169.254.169.254/latest/meta-data/",
        }
      );
      expect(badWebhookRes.success).toBe(false);
      expect(axiosPostSpy).not.toHaveBeenCalled();

      const badHttpWebhookRes = await sendPayloadToZoho(
        [{ Company: "Acme", Last_Name: "Doe", Lead_Source: "WhatsApp" }],
        {
          zohoEnabled: true,
          zohoClientId: "",
          zohoClientSecret: "",
          zohoRefreshToken: "",
          zohoDomain: "com",
          zohoModule: "Leads",
          zohoWebhookUrl: "http://webhook.example.com/hook",
        }
      );
      expect(badHttpWebhookRes.success).toBe(false);
      expect(axiosPostSpy).not.toHaveBeenCalled();
    });
  });

  describe("5. License server URL validation (Web + Electron)", () => {
    it("rejects unsafe serverUrl overrides in activateLicenseOnline and returns HTTP 400 on POST /api/license", async () => {
      const axiosPostSpy = jest.spyOn(axios, "post").mockResolvedValue({ status: 200, data: {} } as any);

      const res1 = await activateLicenseOnline("WA-1111-2222-3333-4444", "http://169.254.169.254", "2026-01");
      expect(res1.valid).toBe(false);
      expect(res1.code).toBe("INVALID_SERVER_URL");
      expect(axiosPostSpy).not.toHaveBeenCalled();

      const res2 = await activateLicenseOnline("WA-1111-2222-3333-4444", "http://10.0.0.1:4000", "2026-01");
      expect(res2.valid).toBe(false);
      expect(res2.code).toBe("INVALID_SERVER_URL");
      expect(axiosPostSpy).not.toHaveBeenCalled();

      const apiRes = await licensePost(
        new NextRequest("http://127.0.0.1:3000/api/license", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "activate",
            termsAccepted: true,
            licenseKey: "WA-1111-2222-3333-4444",
            serverUrl: "http://169.254.169.254",
          }),
        })
      );
      expect(apiRes.status).toBe(400);
      expect(axiosPostSpy).not.toHaveBeenCalled();
    });

    it("rejects unsafe serverUrl overrides in Electron LicenseManager.activate", async () => {
      const manager = new LicenseManager("/tmp");
      const res = await manager.activate("WA-1111-2222-3333-4444", "http://10.0.0.1:8080", "2.1.0", "2026-01");
      expect(res.valid).toBe(false);
      expect(res.code).toBe("INVALID_SERVER_URL");

      const resFile = await manager.activate("WA-1111-2222-3333-4444", "file:///etc/passwd", "2.1.0", "2026-01");
      expect(resFile.valid).toBe(false);
      expect(resFile.code).toBe("INVALID_SERVER_URL");
    });
  });

  describe("6. CalendarBookingService GOOGLE_CALENDAR_URL validation", () => {
    it("rejects unsafe GOOGLE_CALENDAR_URL without making any outbound HTTP call", async () => {
      jest.spyOn(prisma.systemSetting, "findUnique").mockResolvedValue({
        id: "default",
        llmCustomPrompt: "GOOGLE_CALENDAR_URL=http://169.254.169.254/latest/meta-data/",
      } as any);
      const axiosGetSpy = jest.spyOn(axios, "get").mockResolvedValue({ data: {} } as any);
      const axiosPostSpy = jest.spyOn(axios, "post").mockResolvedValue({ data: {} } as any);

      const slots = await CalendarBookingService.getAvailableSlots();
      expect(slots.length).toBeGreaterThan(0);
      expect(axiosGetSpy).not.toHaveBeenCalled();

      const booking = await CalendarBookingService.bookCalendarSlot({
        clientName: "Alice",
        clientPhone: "+15551234567",
      });
      expect(booking.success).toBe(true);
      expect(axiosPostSpy).not.toHaveBeenCalled();
    });

    it("calls valid HTTPS GOOGLE_CALENDAR_URL with maxRedirects: 0 and pinned agents", async () => {
      jest.spyOn(prisma.systemSetting, "findUnique").mockResolvedValue({
        id: "default",
        llmCustomPrompt: "GOOGLE_CALENDAR_URL=https://script.google.com/macros/s/valid/exec",
      } as any);
      jest.spyOn(dns.promises, "lookup").mockResolvedValue([{ address: "142.250.190.46", family: 4 }] as any);
      const axiosPostSpy = jest.spyOn(axios, "post").mockResolvedValue({
        data: {
          success: true,
          booking: {
            eventId: "evt-1",
            title: "Demo",
            startTime: "2026-12-31T14:00:00Z",
            endTime: "2026-12-31T14:30:00Z",
          },
        },
      } as any);

      const booking = await CalendarBookingService.bookCalendarSlot({
        clientName: "Alice",
        clientPhone: "+15551234567",
      });
      expect(booking.success).toBe(true);
      expect(booking.booking?.eventId).toBe("evt-1");
      expect(axiosPostSpy).toHaveBeenCalledWith(
        "https://script.google.com/macros/s/valid/exec",
        expect.any(Object),
        expect.objectContaining({ maxRedirects: 0 })
      );
    });
  });

  describe("7. validateOutboundUrlSyntax sanity check", () => {
    it("synchronously rejects malformed URLs", () => {
      expect(() => validateOutboundUrlSyntax("not a url")).toThrow(OutboundUrlValidationError);
      expect(() => validateOutboundUrlSyntax("")).toThrow(OutboundUrlValidationError);
    });
  });
});
