import crypto from "crypto";
import http from "http";
import type { AddressInfo } from "net";
import axios from "axios";
import { NextRequest } from "next/server";
import {
  isBlockedIp,
  MAX_VOICE_MEDIA_BYTES,
  validateSafeMediaUrl,
} from "@/lib/safe-media-url";
import { VoiceTranscriptionService } from "@/services/voice-transcription-service";
import { ProcessInboundWebhookUseCase } from "@/application/whatsapp/process-inbound-webhook.use-case";
import { resetInboundWorkerForTesting } from "@/services/inbound-webhook-queue";
import { resetKvForTesting } from "@/lib/redis";
import { POST } from "@/app/api/whatsapp/webhook/route";

function startServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("isBlockedIp", () => {
  it("blocks loopback, private, link-local/metadata, CGNAT, ULA, unspecified, and IPv4-mapped IPv6 ranges", () => {
    const blocked = [
      "127.0.0.1",
      "127.255.255.254",
      "::1",
      "[::1]",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "::ffff:169.254.169.254",
      "100.64.0.1",
      "100.127.255.254",
      "0.0.0.0",
      "::",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fe80::1%eth0",
      "64:ff9b::127.0.0.1",
      "not-an-ip",
      "",
    ];

    for (const ip of blocked) {
      expect(isBlockedIp(ip)).toBe(true);
    }
  });

  it("allows public IPv4 and IPv6 addresses", () => {
    const allowed = [
      "157.240.22.54",
      "8.8.8.8",
      "1.1.1.1",
      "2606:4700:4700::1111",
      "::ffff:157.240.22.54",
    ];

    for (const ip of allowed) {
      expect(isBlockedIp(ip)).toBe(false);
    }
  });
});

describe("validateSafeMediaUrl", () => {
  const publicLookup = async () => [{ address: "157.240.22.54", family: 4 }];

  it("rejects loopback, localhost, private IPs, metadata IPs, non-HTTP schemes, credentials, and untrusted hosts", async () => {
    const unsafeUrls = [
      "http://127.0.0.1:8080/voice.ogg",
      "https://127.0.0.1/voice.ogg",
      "https://[::1]/voice.ogg",
      "https://[::ffff:127.0.0.1]/voice.ogg",
      "http://localhost:2785/media/voice.ogg",
      "https://localhost/voice.ogg",
      "http://10.0.0.1/voice.ogg",
      "http://172.16.0.1/voice.ogg",
      "http://192.168.1.10/voice.ogg",
      "http://169.254.169.254/latest/meta-data/",
      "file:///etc/passwd",
      "ftp://mmg.whatsapp.net/voice.ogg",
      "javascript:alert(1)",
      "http://mmg.whatsapp.net/voice.ogg",
      "https://user:pass@mmg.whatsapp.net/voice.ogg",
      "https://evil.example.com/voice.ogg",
    ];

    for (const url of unsafeUrls) {
      const res = await validateSafeMediaUrl(url, {
        openWaUrl: "",
        lookup: publicLookup,
      });
      expect(res.ok).toBe(false);
    }
  });

  it("rejects allowlisted hostnames when DNS resolves to a blocked IP (DNS rebinding / spoofed DNS)", async () => {
    const blockedResolutions = [
      [{ address: "127.0.0.1", family: 4 }],
      [{ address: "169.254.169.254", family: 4 }],
      [{ address: "10.0.0.5", family: 4 }],
      [{ address: "::1", family: 6 }],
      [{ address: "::ffff:127.0.0.1", family: 6 }],
      [
        { address: "157.240.22.54", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ],
    ];

    for (const records of blockedResolutions) {
      const res = await validateSafeMediaUrl(
        "https://mmg.whatsapp.net/v/t62.7117-24/sample.ogg",
        {
          openWaUrl: "",
          lookup: async () => records,
        }
      );
      expect(res.ok).toBe(false);
    }
  });

  it("allows valid WhatsApp CDN HTTPS URLs resolving to public IPs and pins the resolved IP", async () => {
    const res = await validateSafeMediaUrl(
      "https://mmg.whatsapp.net/v/t62.7117-24/sample.ogg",
      {
        openWaUrl: "",
        lookup: publicLookup,
      }
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.pinnedAddress).toBe("157.240.22.54");
      expect(res.pinnedFamily).toBe(4);
      expect(res.isConfiguredGateway).toBe(false);
    }
  });

  it("allows configured OPENWA_URL origin only for OpenWA media paths", async () => {
    const gatewayUrl = "http://openwa.internal:2785";
    const gatewayLookup = async () => [{ address: "172.20.0.5", family: 4 }];

    const okRes = await validateSafeMediaUrl(
      "http://openwa.internal:2785/api/sessions/default/media/voice.ogg",
      { openWaUrl: gatewayUrl, lookup: gatewayLookup }
    );
    expect(okRes.ok).toBe(true);

    const statusMediaRes = await validateSafeMediaUrl(
      "http://openwa.internal:2785/api/sessions/default/status/abc/media",
      { openWaUrl: gatewayUrl, lookup: gatewayLookup }
    );
    expect(statusMediaRes.ok).toBe(true);

    const badPathRes = await validateSafeMediaUrl(
      "http://openwa.internal:2785/api/sessions",
      { openWaUrl: gatewayUrl, lookup: gatewayLookup }
    );
    expect(badPathRes.ok).toBe(false);

    const traversalRes = await validateSafeMediaUrl(
      "http://openwa.internal:2785/media/%2e%2e/admin",
      { openWaUrl: gatewayUrl, lookup: gatewayLookup }
    );
    expect(traversalRes.ok).toBe(false);

    const wrongPortRes = await validateSafeMediaUrl(
      "http://openwa.internal:9999/media/voice.ogg",
      { openWaUrl: gatewayUrl, lookup: gatewayLookup }
    );
    expect(wrongPortRes.ok).toBe(false);
  });
});

describe("VoiceTranscriptionService.transcribeUrl SSRF protection", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it("blocks requests to 127.0.0.1 without issuing an outbound HTTP request", async () => {
    let hitCount = 0;
    const { server, port } = await startServer((_req, res) => {
      hitCount += 1;
      res.writeHead(200, { "content-type": "audio/ogg" });
      res.end(Buffer.from("fake-audio"));
    });

    try {
      process.env.OPENAI_API_KEY = "test-openai-key";
      delete process.env.DEEPGRAM_API_KEY;
      delete process.env.OPENWA_URL;
      delete process.env.OPENWA_GATEWAY_URL;

      const transcript = await VoiceTranscriptionService.transcribeUrl(
        `http://127.0.0.1:${port}/voice-media-check`
      );

      expect(transcript).toBe("");
      expect(hitCount).toBe(0);
    } finally {
      await closeServer(server);
    }
  });

  it("blocks HTTP redirects to private/loopback targets (maxRedirects: 0)", async () => {
    let secretHits = 0;
    const secretServer = await startServer((_req, res) => {
      secretHits += 1;
      res.writeHead(200, { "content-type": "audio/ogg" });
      res.end(Buffer.from("secret-internal-data"));
    });

    let gatewayHits = 0;
    const gatewayServer = await startServer((_req, res) => {
      gatewayHits += 1;
      res.writeHead(302, {
        Location: `http://127.0.0.1:${secretServer.port}/internal-secret`,
      });
      res.end();
    });

    try {
      process.env.OPENAI_API_KEY = "test-openai-key";
      delete process.env.DEEPGRAM_API_KEY;
      process.env.OPENWA_URL = `http://127.0.0.1:${gatewayServer.port}`;
      delete process.env.OPENWA_GATEWAY_URL;

      const transcript = await VoiceTranscriptionService.transcribeUrl(
        `http://127.0.0.1:${gatewayServer.port}/media/redirect-test.ogg`
      );

      expect(transcript).toBe("");
      expect(gatewayHits).toBe(1);
      expect(secretHits).toBe(0);
    } finally {
      await closeServer(gatewayServer.server);
      await closeServer(secretServer.server);
    }
  });

  it("transcribes valid allowlisted media URLs and enforces size/redirect/agent options", async () => {
    const gatewayServer = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "audio/ogg" });
      res.end(Buffer.from("valid-audio-bytes"));
    });

    try {
      process.env.OPENAI_API_KEY = "test-openai-key";
      delete process.env.DEEPGRAM_API_KEY;
      process.env.OPENWA_URL = `http://127.0.0.1:${gatewayServer.port}`;
      delete process.env.OPENWA_GATEWAY_URL;

      const getSpy = jest.spyOn(axios, "get");
      const postSpy = jest
        .spyOn(axios, "post")
        .mockResolvedValue({ data: { text: "مرحبا بك" } } as any);

      const transcript = await VoiceTranscriptionService.transcribeUrl(
        `http://127.0.0.1:${gatewayServer.port}/media/voice-note.ogg`
      );

      expect(transcript).toBe("مرحبا بك");
      expect(getSpy).toHaveBeenCalledWith(
        `http://127.0.0.1:${gatewayServer.port}/media/voice-note.ogg`,
        expect.objectContaining({
          maxRedirects: 0,
          maxContentLength: MAX_VOICE_MEDIA_BYTES,
          maxBodyLength: MAX_VOICE_MEDIA_BYTES,
          httpAgent: expect.any(http.Agent),
        })
      );
      expect(postSpy).toHaveBeenCalledWith(
        "https://api.openai.com/v1/audio/transcriptions",
        expect.anything(),
        expect.anything()
      );
    } finally {
      await closeServer(gatewayServer.server);
    }
  });
});

describe("POST /api/whatsapp/webhook voice mediaUrl SSRF regression", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("rejects loopback mediaUrl and sends 0 requests to the 127.0.0.1 listener", async () => {
    let receivedRequests = 0;
    const { server, port } = await startServer((_req, res) => {
      receivedRequests += 1;
      res.writeHead(200, { "content-type": "audio/ogg" });
      res.end(Buffer.from("should-never-be-fetched"));
    });

    try {
      process.env.OPENAI_API_KEY = "test-openai-key";
      process.env.WHATSAPP_WEBHOOK_SECRET = "test-voice-ssrf-secret-2026";
      process.env.WHATSAPP_WORKER_DISABLED = "true";
      delete process.env.DEEPGRAM_API_KEY;
      delete process.env.OPENWA_URL;
      delete process.env.OPENWA_GATEWAY_URL;
      resetInboundWorkerForTesting();
      resetKvForTesting();

      const targetUrl = `http://127.0.0.1:${port}/voice-media-check`;
      const payload = {
        event: "message.received",
        data: {
          from: "201000000000@s.whatsapp.net",
          fromMe: false,
          type: "audio",
          body: "",
          mediaUrl: targetUrl,
        },
      };
      const rawBody = JSON.stringify(payload);
      const signature = `sha256=${crypto
        .createHmac("sha256", process.env.WHATSAPP_WEBHOOK_SECRET)
        .update(rawBody, "utf8")
        .digest("hex")}`;

      const req = new NextRequest("http://localhost:3000/api/whatsapp/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openwa-signature": signature,
        },
        body: rawBody,
      });

      const response = await POST(req);
      const json = await response.json();

      expect(response.status).toBe(202);
      expect(json).toEqual({
        success: true,
        status: "queued",
      });

      const execResult = await ProcessInboundWebhookUseCase.execute({
        payload,
        skipDedupe: true,
      });
      expect(execResult).toEqual({
        success: true,
        status: "voice_invalid_media_url",
      });
      expect(receivedRequests).toBe(0);
    } finally {
      await closeServer(server);
    }
  });
});
