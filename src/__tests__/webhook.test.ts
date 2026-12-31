import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import axios from "axios";
import { NextRequest } from "next/server";
import {
  ProcessInboundWebhookUseCase,
  processInboundWebhook,
} from "../application/whatsapp/process-inbound-webhook.use-case";
import { POST as webhookPost } from "../server/api/whatsapp/webhook/route";
import {
  getOrCreateWebhookSecret,
  resetWebhookSecretCacheForTesting,
} from "../lib/webhook-secret";
import { WhatsAppService } from "../services/whatsapp-service";
import { VoiceTranscriptionService } from "../services/voice-transcription-service";
import { MAX_VOICE_MEDIA_BYTES, validateSafeMediaUrl } from "../lib/safe-media-url";
import { prisma } from "../lib/prisma";

function signBody(body: string, secret: string): string {
  return `sha256=${crypto
    .createHmac("sha256", secret)
    .update(body, "utf8")
    .digest("hex")}`;
}

describe("processInboundWebhook", () => {
  it("should ignore non-message events gracefully", async () => {
    const payload = {
      event: "session.status",
      session: "sales-agent-1",
      payload: { status: "WORKING" },
    };

    const result = await processInboundWebhook(payload);
    expect(result.success).toBe(true);
    expect(result.ignored).toBe(true);
  });
});

describe("POST /api/whatsapp/webhook authentication", () => {
  const originalEnv = { ...process.env };
  let tempDataDir: string;

  beforeEach(() => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-webhook-test-"));
    process.env = { ...originalEnv, LICENSE_DATA_DIR: tempDataDir };
    delete process.env.WHATSAPP_WEBHOOK_SECRET;
    resetWebhookSecretCacheForTesting();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetWebhookSecretCacheForTesting();
    jest.restoreAllMocks();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it("fails closed with HTTP 401 when no auth header is provided (even if WHATSAPP_WEBHOOK_SECRET env var is unset)", async () => {
    const executeSpy = jest.spyOn(ProcessInboundWebhookUseCase, "execute");
    const dbSpy = jest.spyOn(prisma.whatsAppOutreach, "findFirst");

    const req = new NextRequest("http://127.0.0.1:3000/api/whatsapp/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "message", data: { body: "forged" } }),
    });

    const res = await webhookPost(req);
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(dbSpy).not.toHaveBeenCalled();
  });

  it("returns HTTP 401 for an invalid HMAC signature or wrong shared secret", async () => {
    process.env.WHATSAPP_WEBHOOK_SECRET = "test-webhook-secret-value-1234567890";
    const executeSpy = jest.spyOn(ProcessInboundWebhookUseCase, "execute");
    const body = JSON.stringify({ event: "message", data: { body: "hello" } });

    const badHmacRes = await webhookPost(
      new NextRequest("http://127.0.0.1:3000/api/whatsapp/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openwa-signature": signBody(body, "wrong-secret"),
        },
        body,
      })
    );
    expect(badHmacRes.status).toBe(401);

    const badSecretRes = await webhookPost(
      new NextRequest("http://127.0.0.1:3000/api/whatsapp/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-secret": "wrong-secret",
        },
        body,
      })
    );
    expect(badSecretRes.status).toBe(401);

    // Invalid signature must fail closed even if x-webhook-secret is also sent
    const mixedBadSigRes = await webhookPost(
      new NextRequest("http://127.0.0.1:3000/api/whatsapp/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openwa-signature": "sha256=deadbeef",
          "x-webhook-secret": process.env.WHATSAPP_WEBHOOK_SECRET,
        },
        body,
      })
    );
    expect(mixedBadSigRes.status).toBe(401);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it("accepts requests with a valid HMAC-SHA256 signature using the per-installation secret", async () => {
    const installationSecret = getOrCreateWebhookSecret();
    expect(installationSecret.length).toBeGreaterThanOrEqual(32);

    const body = JSON.stringify({
      event: "session.status",
      data: { status: "WORKING" },
    });

    const res = await webhookPost(
      new NextRequest("http://127.0.0.1:3000/api/whatsapp/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openwa-signature": signBody(body, installationSecret),
        },
        body,
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.status).toBe("ignored_event");
  });

  it("accepts requests with a valid x-webhook-secret header", async () => {
    process.env.WHATSAPP_WEBHOOK_SECRET = "shared-secret-header-test-1234567890";
    const body = JSON.stringify({
      event: "session.status",
      data: { status: "WORKING" },
    });

    const res = await webhookPost(
      new NextRequest("http://127.0.0.1:3000/api/whatsapp/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-secret": process.env.WHATSAPP_WEBHOOK_SECRET,
        },
        body,
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
  });
});

describe("WhatsAppService webhook registration secret", () => {
  const originalEnv = { ...process.env };
  let tempDataDir: string;

  beforeEach(() => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-reg-test-"));
    process.env = { ...originalEnv, LICENSE_DATA_DIR: tempDataDir };
    delete process.env.WHATSAPP_WEBHOOK_SECRET;
    resetWebhookSecretCacheForTesting();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetWebhookSecretCacheForTesting();
    jest.restoreAllMocks();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it("registers new webhooks with the per-installation secret in ensureWebhook", async () => {
    const expectedSecret = getOrCreateWebhookSecret();
    jest
      .spyOn(WhatsAppService, "resolveSessionUuid")
      .mockResolvedValue("sess-uuid-1");
    jest.spyOn(axios, "get").mockResolvedValue({ data: [] } as any);
    const postSpy = jest.spyOn(axios, "post").mockResolvedValue({ status: 201, data: {} } as any);

    await WhatsAppService.ensureWebhook("sales-agent-1", "http://127.0.0.1:2785", {
      "X-API-Key": "test-key",
    });

    expect(postSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:2785/api/sessions/sess-uuid-1/webhooks",
      expect.objectContaining({
        secret: expectedSecret,
        events: ["*"],
      }),
      expect.objectContaining({ maxRedirects: 0 })
    );
  });

  it("registers and updates webhooks with the per-installation secret in ensureSessionWebhook", async () => {
    const expectedSecret = getOrCreateWebhookSecret();
    jest.spyOn(WhatsAppService, "getSettings").mockResolvedValue({
      id: "default",
      gatewayUrl: "http://127.0.0.1:2785",
      apiKey: "test-key-1234567890123456",
      systemPrompt: "",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
      updatedAt: new Date(),
    });
    jest
      .spyOn(WhatsAppService, "resolveSessionUuid")
      .mockResolvedValue("sess-uuid-2");

    // Case 1: no existing webhook -> POST with secret
    const getSpy = jest
      .spyOn(axios, "get")
      .mockResolvedValueOnce({ status: 200, data: [] } as any);
    const postSpy = jest
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ status: 201, data: { id: "wh-1" } } as any);

    const createResult = await WhatsAppService.ensureSessionWebhook("sess-uuid-2");
    expect(createResult.registered).toBe(true);
    expect(postSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:2785/api/sessions/sess-uuid-2/webhooks",
      expect.objectContaining({
        url: createResult.webhookUrl,
        secret: expectedSecret,
      }),
      expect.objectContaining({ maxRedirects: 0 })
    );

    // Case 2: existing webhook -> PATCH with secret
    getSpy.mockResolvedValueOnce({
      status: 200,
      data: [{ id: "wh-existing", url: createResult.webhookUrl }],
    } as any);
    const patchSpy = jest
      .spyOn(axios, "patch")
      .mockResolvedValueOnce({ status: 200, data: {} } as any);

    const updateResult = await WhatsAppService.ensureSessionWebhook("sess-uuid-2");
    expect(updateResult.registered).toBe(true);
    expect(patchSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:2785/api/sessions/sess-uuid-2/webhooks/wh-existing",
      expect.objectContaining({
        active: true,
        secret: expectedSecret,
      }),
      expect.objectContaining({ maxRedirects: 0 })
    );
  });
});

describe("Voice media URL SSRF protection", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  const blockedUrls = [
    { label: "loopback IPv4", url: "http://127.0.0.1:8080/admin", ip: "127.0.0.1", family: 4 },
    { label: "loopback IPv6", url: "http://[::1]:8080/admin", ip: "::1", family: 6 },
    { label: "RFC1918 10/8", url: "https://mmg.whatsapp.net/voice.ogg", ip: "10.0.0.5", family: 4 },
    { label: "RFC1918 172.16/12", url: "https://mmg.whatsapp.net/voice.ogg", ip: "172.16.5.10", family: 4 },
    { label: "RFC1918 192.168/16", url: "https://mmg.whatsapp.net/voice.ogg", ip: "192.168.1.50", family: 4 },
    { label: "cloud metadata 169.254/16", url: "http://169.254.169.254/latest/meta-data/", ip: "169.254.169.254", family: 4 },
    { label: "IPv6 ULA fc00::/7", url: "https://mmg.whatsapp.net/voice.ogg", ip: "fc00::1", family: 6 },
    { label: "IPv6 link-local fe80::/10", url: "https://mmg.whatsapp.net/voice.ogg", ip: "fe80::1", family: 6 },
    { label: "non-allowlisted public host", url: "https://evil.example.com/audio.ogg", ip: "93.184.216.34", family: 4 },
    { label: "file scheme", url: "file:///etc/passwd", ip: "127.0.0.1", family: 4 },
  ];

  it.each(blockedUrls)(
    "blocks $label in VoiceTranscriptionService.transcribeUrl without calling axios.get",
    async ({ url, ip, family }) => {
      process.env.OPENWA_GATEWAY_URL = "http://127.0.0.1:2785";
      const axiosGetSpy = jest.spyOn(axios, "get");

      const transcript = await VoiceTranscriptionService.transcribeUrl(
        url,
        "audio/ogg",
        {
          lookup: async () => [{ address: ip, family }],
        }
      );

      expect(transcript).toBe("");
      expect(axiosGetSpy).not.toHaveBeenCalled();
    }
  );

  it("allows configured OpenWA gateway media URL (from WhatsAppSetting.gatewayUrl) and disables redirects + enforces size limits", async () => {
    delete process.env.OPENWA_GATEWAY_URL;
    delete process.env.OPENWA_URL;
    process.env.OPENAI_API_KEY = "sk-test-whisper";

    jest.spyOn(prisma.whatsAppSetting, "findUnique").mockResolvedValue({
      gatewayUrl: "http://127.0.0.1:2785",
    } as any);

    const axiosGetSpy = jest.spyOn(axios, "get").mockResolvedValue({
      data: Buffer.from("fake-ogg-bytes"),
    } as any);
    jest.spyOn(axios, "post").mockResolvedValue({
      data: { text: "مرحبا" },
    } as any);

    const transcript = await VoiceTranscriptionService.transcribeUrl(
      "http://127.0.0.1:2785/api/media/voice-note.ogg",
      "audio/ogg; codecs=opus"
    );

    expect(transcript).toBe("مرحبا");
    expect(axiosGetSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:2785/api/media/voice-note.ogg",
      expect.objectContaining({
        maxRedirects: 0,
        maxContentLength: MAX_VOICE_MEDIA_BYTES,
        maxBodyLength: MAX_VOICE_MEDIA_BYTES,
      })
    );
  });

  it("rejects non-media paths even on the configured OpenWA gateway origin", async () => {
    const res = await validateSafeMediaUrl("http://127.0.0.1:2785/api/sessions", {
      openWaUrl: "http://127.0.0.1:2785",
    });
    expect(res.ok).toBe(false);
  });

  it("rejects unsafe voice mediaUrl in ProcessInboundWebhookUseCase before calling VoiceTranscriptionService", async () => {
    process.env.OPENWA_GATEWAY_URL = "http://127.0.0.1:2785";
    jest.spyOn(prisma.systemSetting, "findUnique").mockResolvedValue(null);
    const transcribeSpy = jest.spyOn(VoiceTranscriptionService, "transcribeUrl");

    const result = await ProcessInboundWebhookUseCase.execute({
      payload: {
        event: "message.received",
        data: {
          from: "201234567890@c.us",
          type: "ptt",
          mediaUrl: "http://169.254.169.254/latest/meta-data/",
        },
      },
    });

    expect(result).toEqual({
      success: true,
      status: "voice_invalid_media_url",
    });
    expect(transcribeSpy).not.toHaveBeenCalled();
  });
});
