import { NextRequest } from "next/server";
import { POST } from "@/app/api/whatsapp/webhook/route";
import {
  processInboundWebhook,
  ProcessInboundWebhookUseCase,
} from "@/application/whatsapp/process-inbound-webhook.use-case";
import {
  drainInboundQueueOnce,
  enqueueInboundWebhook,
  getInboundDlqItems,
  INBOUND_DLQ_KEY,
  INBOUND_QUEUE_KEY,
  inboundDlqDepth,
  inboundQueueDepth,
  resetInboundWorkerForTesting,
} from "@/services/inbound-webhook-queue";
import { VoiceTranscriptionService } from "@/services/voice-transcription-service";
import { WhatsAppAiAgent } from "@/domain/whatsapp/ai-agent";
import { prisma } from "@/lib/prisma";
import { getKv, resetKvForTesting } from "@/lib/redis";
import { queueDepth as sendQueueDepth } from "@/services/send-queue";

function makeWebhookRequest(
  payload: Record<string, any>,
  headers: Record<string, string> = {}
): NextRequest {
  return new NextRequest("http://localhost/api/whatsapp/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(payload),
  });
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

describe("POST /api/whatsapp/webhook (Redis inbound queue)", () => {
  beforeEach(async () => {
    process.env.WHATSAPP_WORKER_DISABLED = "true";
    process.env.REDIS_HOST = "127.0.0.1";
    process.env.REDIS_PORT = "1";
    resetInboundWorkerForTesting();
    resetKvForTesting();
    // Warm KV fallback before timing assertions
    await getKv();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    resetInboundWorkerForTesting();
    jest.restoreAllMocks();
  });

  it("returns HTTP 202 in under 100ms without awaiting 2000ms transcription or LLM calls", async () => {
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const transcribeSpy = jest
      .spyOn(VoiceTranscriptionService, "transcribeUrl")
      .mockImplementation(async () => {
        await delay(2000);
        return "Hello from voice note";
      });
    const aiSpy = jest
      .spyOn(WhatsAppAiAgent, "generateReply")
      .mockImplementation(async () => {
        await delay(2000);
        return { response: "AI reply", sentiment: "positive", leadScore: 5 };
      });

    const voicePayload = {
      event: "message",
      data: {
        id: "wa-voice-fast-1",
        from: "201001234567@c.us",
        type: "ptt",
        mediaUrl: "https://example.com/voice-1.ogg",
        mimetype: "audio/ogg; codecs=opus",
      },
    };

    const t0 = performance.now();
    const res = await POST(
      makeWebhookRequest(voicePayload, {
        "X-OpenWA-Idempotency-Key": "idem-fast-voice-1",
      })
    );
    const elapsedMs = performance.now() - t0;
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body).toEqual({ success: true, status: "queued" });
    expect(elapsedMs).toBeLessThan(100);
    expect(transcribeSpy).not.toHaveBeenCalled();
    expect(aiSpy).not.toHaveBeenCalled();
    expect(await inboundQueueDepth()).toBe(1);
  });

  it("deduplicates by X-OpenWA-Idempotency-Key before transcription or queuing", async () => {
    const transcribeSpy = jest
      .spyOn(VoiceTranscriptionService, "transcribeUrl")
      .mockResolvedValue("Should not run");

    const voicePayload = {
      event: "message",
      data: {
        id: "wa-voice-idem-1",
        from: "201001234567@c.us",
        type: "ptt",
        mediaUrl: "https://example.com/voice-dup.ogg",
      },
    };

    const first = await POST(
      makeWebhookRequest(voicePayload, {
        "X-OpenWA-Idempotency-Key": "idem-dup-key-1",
      })
    );
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ success: true, status: "queued" });

    const second = await POST(
      makeWebhookRequest(
        {
          ...voicePayload,
          data: { ...voicePayload.data, id: "wa-voice-idem-2" },
        },
        { "X-OpenWA-Idempotency-Key": "idem-dup-key-1" }
      )
    );
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({
      success: true,
      status: "duplicate_delivery",
    });
    expect(transcribeSpy).not.toHaveBeenCalled();
    expect(await inboundQueueDepth()).toBe(1);
  });

  it("deduplicates by waMessageId before transcription or queuing", async () => {
    const transcribeSpy = jest
      .spyOn(VoiceTranscriptionService, "transcribeUrl")
      .mockResolvedValue("Should not run");

    const voicePayload = {
      event: "message",
      data: {
        id: "wa-msg-dup-99",
        from: "201001234567@c.us",
        type: "ptt",
        mediaUrl: "https://example.com/voice-dup2.ogg",
      },
    };

    const first = await POST(
      makeWebhookRequest(voicePayload, {
        "X-OpenWA-Idempotency-Key": "idem-key-a",
      })
    );
    expect(first.status).toBe(202);

    const second = await POST(
      makeWebhookRequest(voicePayload, {
        "X-OpenWA-Idempotency-Key": "idem-key-b",
      })
    );
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({
      success: true,
      status: "duplicate_message",
    });
    expect(transcribeSpy).not.toHaveBeenCalled();
    expect(await inboundQueueDepth()).toBe(1);
  });

  it("fast-filters non-message, outbound, and group events without queuing", async () => {
    const nonMessage = await POST(
      makeWebhookRequest({ event: "session.status", data: { status: "WORKING" } })
    );
    expect(nonMessage.status).toBe(200);
    expect(await nonMessage.json()).toEqual({ success: true, ignored: true });

    const outbound = await POST(
      makeWebhookRequest({
        event: "message",
        data: { id: "m-out", from: "201001234567@c.us", fromMe: true, body: "Hi" },
      })
    );
    expect(outbound.status).toBe(200);
    expect(await outbound.json()).toEqual({
      success: true,
      status: "ignored_outbound",
    });

    const group = await POST(
      makeWebhookRequest({
        event: "message",
        data: {
          id: "m-grp",
          from: "120363000000@g.us",
          isGroup: true,
          body: "Group hi",
        },
      })
    );
    expect(group.status).toBe(200);
    expect(await group.json()).toEqual({
      success: true,
      status: "ignored_group",
    });

    expect(await inboundQueueDepth()).toBe(0);
  });
});

describe("inbound webhook worker integration", () => {
  beforeEach(async () => {
    process.env.WHATSAPP_WORKER_DISABLED = "true";
    process.env.REDIS_HOST = "127.0.0.1";
    process.env.REDIS_PORT = "1";
    resetInboundWorkerForTesting();
    resetKvForTesting();
    await getKv();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    resetInboundWorkerForTesting();
    jest.restoreAllMocks();
  });

  it("drains queued voice webhook end-to-end: transcribes, persists messages, generates AI reply, and enqueues outbound send", async () => {
    const transcribeSpy = jest
      .spyOn(VoiceTranscriptionService, "transcribeUrl")
      .mockResolvedValue("What is your pricing?");
    const aiSpy = jest
      .spyOn(WhatsAppAiAgent, "generateReply")
      .mockResolvedValue({
        response: "Our plans start at $49/month.",
        sentiment: "positive",
        leadScore: 0,
      });

    const messageCreateMock = jest.fn().mockResolvedValue({ id: "db-msg-1" });
    const outreachUpdateMock = jest.fn().mockResolvedValue({});

    (prisma.whatsAppOutreach as any).findFirst = jest.fn().mockResolvedValue({
      id: "outreach-int-1",
      contactPhone: "201009998877@c.us",
      recipientName: "Ahmed",
      isHumanHandled: false,
      session: { id: "sess-1", status: "WORKING" },
    });
    (prisma.whatsAppOutreach as any).update = outreachUpdateMock;
    (prisma.whatsAppMessage as any).create = messageCreateMock;
    (prisma.whatsAppSetting as any).findUnique = jest
      .fn()
      .mockResolvedValue({ id: "default", autoReply: true });

    const res = await POST(
      makeWebhookRequest(
        {
          event: "message",
          data: {
            id: "wa-int-voice-1",
            from: "201009998877@c.us",
            type: "ptt",
            mediaUrl: "https://example.com/pricing-question.ogg",
            mimetype: "audio/ogg; codecs=opus",
          },
        },
        { "X-OpenWA-Idempotency-Key": "idem-int-1" }
      )
    );
    expect(res.status).toBe(202);
    expect(await inboundQueueDepth()).toBe(1);

    const processed = await drainInboundQueueOnce({ concurrency: 4 });
    expect(processed).toBe(1);
    expect(await inboundQueueDepth()).toBe(0);

    expect(transcribeSpy).toHaveBeenCalledWith(
      "https://example.com/pricing-question.ogg",
      "audio/ogg; codecs=opus"
    );
    expect(aiSpy).toHaveBeenCalledWith(
      "outreach-int-1",
      "[Voice message transcribed]: What is your pricing?"
    );

    // Inbound + outbound messages persisted
    expect(messageCreateMock).toHaveBeenCalledTimes(2);
    expect(messageCreateMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          outreachId: "outreach-int-1",
          direction: "inbound",
          body: "[Voice message transcribed]: What is your pricing?",
          waMessageId: "wa-int-voice-1",
        }),
      })
    );
    expect(messageCreateMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          outreachId: "outreach-int-1",
          direction: "outbound",
          body: "Our plans start at $49/month.",
        }),
      })
    );

    // Outbound reply enqueued to wa:send:queue
    expect(await sendQueueDepth()).toBe(1);
    const kv = await getKv();
    const queuedSendRaw = await kv.lpop("wa:send:queue");
    expect(queuedSendRaw).toBeTruthy();
    const queuedSend = JSON.parse(queuedSendRaw!);
    expect(queuedSend).toMatchObject({
      outreachId: "outreach-int-1",
      chatId: "201009998877@c.us",
      text: "Our plans start at $49/month.",
      kind: "reply",
    });
  });

  it("bounds worker concurrency when draining a burst of jobs", async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    jest
      .spyOn(ProcessInboundWebhookUseCase, "execute")
      .mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        return { success: true, status: "processed" };
      });

    for (let i = 0; i < 9; i++) {
      await enqueueInboundWebhook({
        payload: {
          event: "message",
          data: { id: `burst-${i}`, from: `20100000000${i}@c.us`, body: `msg ${i}` },
        },
        idempotencyKey: `burst-idem-${i}`,
      });
    }

    const processed = await drainInboundQueueOnce({ concurrency: 3 });
    expect(processed).toBe(9);
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    expect(await inboundQueueDepth()).toBe(0);
  });

  it("retries failed jobs up to maxAttempts and moves exhausted jobs to wa:inbound:dlq", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

    const execSpy = jest
      .spyOn(ProcessInboundWebhookUseCase, "execute")
      .mockRejectedValue(new Error("Simulated upstream failure"));

    await enqueueInboundWebhook({
      payload: {
        event: "message",
        data: { id: "fail-1", from: "201001112233@c.us", body: "Trigger error" },
      },
      idempotencyKey: "idem-fail-1",
    });

    const processed = await drainInboundQueueOnce({
      concurrency: 2,
      maxAttempts: 3,
      retryDelayMs: 0,
    });

    expect(processed).toBe(0);
    expect(execSpy).toHaveBeenCalledTimes(3);
    expect(await inboundQueueDepth()).toBe(0);
    expect(await inboundDlqDepth()).toBe(1);

    const dlqItems = await getInboundDlqItems();
    expect(dlqItems).toHaveLength(1);
    expect(dlqItems[0]).toMatchObject({
      idempotencyKey: "idem-fail-1",
      attempts: 3,
      lastError: "Simulated upstream failure",
    });

    const kv = await getKv();
    expect(await kv.llen(INBOUND_QUEUE_KEY)).toBe(0);
    expect(await kv.llen(INBOUND_DLQ_KEY)).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
