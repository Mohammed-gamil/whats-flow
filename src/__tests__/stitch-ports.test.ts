import crypto from "crypto";
import { NextRequest } from "next/server";
import { isBlockedIp, validateSafeMediaUrl } from "@/lib/safe-media-url";
import { validateGatewayUrl } from "@/lib/gateway-url";
import { UpdateWhatsAppSettingsSchema } from "@/domain/whatsapp/validation";
import { WhatsAppService } from "@/services/whatsapp-service";
import { POST as webhookPost } from "@/server/api/whatsapp/webhook/route";
import { getKv, resetKvForTesting } from "@/lib/redis";
import { createGuardedPoller } from "@/lib/polling-controller";

describe("Ported stitch/* fixes for desktop v2.1.0", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetKvForTesting();
    jest.restoreAllMocks();
  });

  it("blocks unsafe/private/metadata IPs and allows public WhatsApp CDN voice URLs", async () => {
    expect(isBlockedIp("127.0.0.1")).toBe(true);
    expect(isBlockedIp("169.254.169.254")).toBe(true);
    expect(isBlockedIp("10.0.0.5")).toBe(true);
    expect(isBlockedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedIp("157.240.22.54")).toBe(false);

    const blocked = await validateSafeMediaUrl("http://169.254.169.254/latest/meta-data/", {
      openWaUrl: "",
      lookup: async () => [{ address: "169.254.169.254", family: 4 }],
    });
    expect(blocked.ok).toBe(false);

    const allowed = await validateSafeMediaUrl(
      "https://mmg.whatsapp.net/v/t62.7117-24/sample.ogg",
      {
        openWaUrl: "",
        lookup: async () => [{ address: "157.240.22.54", family: 4 }],
      }
    );
    expect(allowed.ok).toBe(true);
  });

  it("validates gateway URLs and rejects SSRF targets", () => {
    expect(validateGatewayUrl("http://localhost:2785/api/")).toBe("http://localhost:2785");
    expect(() => validateGatewayUrl("file:///etc/passwd")).toThrow();
    expect(() => validateGatewayUrl("http://169.254.169.254")).toThrow();
    expect(() => validateGatewayUrl("http://attacker.evil:2785")).toThrow();
  });

  it("redacts apiKey via WhatsAppService.toPublicSettings and enforces strict settings schema", () => {
    const pub = WhatsAppService.toPublicSettings({
      id: "default",
      gatewayUrl: "http://localhost:2785",
      apiKey: "super-secret-key",
      systemPrompt: "Hello",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
      updatedAt: new Date(),
    });
    expect("apiKey" in pub).toBe(false);
    expect(pub.hasApiKey).toBe(true);

    expect(UpdateWhatsAppSettingsSchema.safeParse({ delaySeconds: 10 }).success).toBe(true);
    expect(UpdateWhatsAppSettingsSchema.safeParse({ apiKey: "inject" }).success).toBe(false);
    expect(UpdateWhatsAppSettingsSchema.safeParse({ gatewayUrl: "http://evil" }).success).toBe(false);
    expect(UpdateWhatsAppSettingsSchema.safeParse({ delaySeconds: 0 }).success).toBe(false);
  });

  it("enforces HMAC-SHA256 webhook signature when WHATSAPP_WEBHOOK_SECRET is configured", async () => {
    process.env.WHATSAPP_WEBHOOK_SECRET = "desktop-webhook-secret-test";
    const body = JSON.stringify({ event: "session.status", data: { status: "WORKING" } });

    const unsignedRes = await webhookPost(
      new NextRequest("http://127.0.0.1:3000/api/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      })
    );
    expect(unsignedRes.status).toBe(401);

    const sig = `sha256=${crypto
      .createHmac("sha256", process.env.WHATSAPP_WEBHOOK_SECRET)
      .update(body, "utf8")
      .digest("hex")}`;
    const signedRes = await webhookPost(
      new NextRequest("http://127.0.0.1:3000/api/whatsapp/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openwa-signature": sig,
        },
        body,
      })
    );
    expect(signedRes.status).toBe(200);
  });

  it("supports token-owned extendLock and releaseLock on KV fallback", async () => {
    process.env.REDIS_HOST = "127.0.0.1";
    process.env.REDIS_PORT = "1";
    const kv = await getKv();

    expect(await kv.setnx("test:lock", "owner-a", 30)).toBe(true);
    expect(await kv.extendLock("test:lock", "owner-b", 30)).toBe(false);
    expect(await kv.releaseLock("test:lock", "owner-b")).toBe(false);
    expect(await kv.extendLock("test:lock", "owner-a", 30)).toBe(true);
    expect(await kv.releaseLock("test:lock", "owner-a")).toBe(true);
    expect(await kv.get("test:lock")).toBeNull();
  });

  it("supports guarded polling controller cleanup", async () => {
    jest.useFakeTimers();
    let ticks = 0;
    const poller = createGuardedPoller({
      intervalMs: 1000,
      task: async () => {
        ticks += 1;
      },
    });
    poller.start();
    await Promise.resolve();
    expect(ticks).toBe(1);
    poller.stop();
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    expect(ticks).toBe(1);
    jest.useRealTimers();
  });
});
