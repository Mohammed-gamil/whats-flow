import crypto from "crypto";
import fs from "fs";
import path from "path";
import axios from "axios";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/whatsapp/webhook/route";
import {
  processInboundWebhook,
  ProcessInboundWebhookUseCase,
} from "@/application/whatsapp/process-inbound-webhook.use-case";
import { WhatsAppService } from "@/services/whatsapp-service";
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
import { CalendarBookingService } from "@/services/calendar-booking-service";
import { WhatsAppAiAgent } from "@/domain/whatsapp/ai-agent";
import { prisma } from "@/lib/prisma";
import { getKv, resetKvForTesting } from "@/lib/redis";
import * as chatStore from "@/lib/chat-store";
import * as sendQueue from "@/services/send-queue";
import * as safeMediaUrl from "@/lib/safe-media-url";
import * as leadQualifier from "@/services/whatsapp-lead-qualifier";
import { queueDepth as sendQueueDepth } from "@/services/send-queue";

function signPayload(rawBody: string, secret: string): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

function makeWebhookRequest(
  payload: Record<string, any>,
  headers: Record<string, string> = {}
): NextRequest {
  const rawBody = JSON.stringify(payload);
  const secret = process.env.WHATSAPP_WEBHOOK_SECRET?.trim();
  return new NextRequest("http://localhost/api/whatsapp/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret && !headers["x-openwa-signature"] && !headers["X-OpenWA-Signature"]
        ? { "x-openwa-signature": signPayload(rawBody, secret) }
        : {}),
      ...headers,
    },
    body: rawBody,
  });
}

describe("processInboundWebhook", () => {
  const prevWorkerDisabled = process.env.WHATSAPP_WORKER_DISABLED;

  beforeAll(() => {
    process.env.WHATSAPP_WORKER_DISABLED = "true";
  });

  afterAll(() => {
    if (prevWorkerDisabled === undefined) {
      delete process.env.WHATSAPP_WORKER_DISABLED;
    } else {
      process.env.WHATSAPP_WORKER_DISABLED = prevWorkerDisabled;
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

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

  it('uses exact contactPhone IN lookup and executes at most 1 outreach, 1 whatsAppSetting, 1 systemSetting read, and 0 calendar calls for non-scheduling messages', async () => {
    const outreachRecord = {
      id: 'outreach-1',
      leadId: 'inbound-201012345678',
      leadType: 'inbound',
      contactPhone: '201012345678@c.us',
      recipientName: 'Omar Hassan',
      status: 'sent',
      initialHook: 'Hi Omar',
      sentiment: null,
      leadScore: 0,
      isHumanHandled: false,
      sessionId: 'sess-1',
      session: { id: 'sess-1', sessionId: 'sales-agent-1', status: 'WORKING' },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    jest.spyOn(sendQueue, 'startSendWorker').mockResolvedValue(undefined);
    const enqueueSpy = jest.spyOn(sendQueue, 'enqueueSend').mockResolvedValue(true);
    jest
      .spyOn(leadQualifier, 'applyLeadScore')
      .mockResolvedValue({ newScore: 30, qualified: false, zohoSynced: false });
    jest.spyOn(chatStore, 'markMessageProcessed').mockResolvedValue(true);
    const getChatMetaSpy = jest.spyOn(chatStore, 'getChatMeta').mockResolvedValue(null);
    const recordChatSpy = jest.spyOn(chatStore, 'recordChatMessage').mockResolvedValue(undefined);

    const outreachFindFirstSpy = jest
      .spyOn(prisma.whatsAppOutreach, 'findFirst')
      .mockResolvedValue(outreachRecord as any);
    const outreachFindUniqueSpy = jest
      .spyOn(prisma.whatsAppOutreach, 'findUnique')
      .mockResolvedValue(outreachRecord as any);
    jest
      .spyOn(prisma.whatsAppOutreach, 'update')
      .mockResolvedValue(outreachRecord as any);

    jest.spyOn(prisma.whatsAppMessage, 'create').mockResolvedValue({ id: 'msg-1' } as any);
    jest.spyOn(prisma.whatsAppMessage, 'findMany').mockResolvedValue([] as any);

    const whatsAppSettingSpy = jest
      .spyOn(prisma.whatsAppSetting, 'findUnique')
      .mockResolvedValue({
        id: 'default',
        autoReply: true,
        systemPrompt: 'You are a helpful sales assistant.',
      } as any);

    const systemSettingSpy = jest
      .spyOn(prisma.systemSetting, 'findUnique')
      .mockResolvedValue({
        id: 'default',
        llmProvider: 'openai',
        llmApiKey: 'sk-test-valid-key-1234567890',
        llmModel: 'gpt-4o-mini',
        llmBaseUrl: '',
        llmCustomPrompt: '',
      } as any);

    const calendarSlotsSpy = jest
      .spyOn(CalendarBookingService, 'getAvailableSlots')
      .mockResolvedValue([]);

    const axiosPostSpy = jest.spyOn(axios, 'post').mockResolvedValue({
      data: {
        choices: [{ message: { content: 'Our plans start at $99/month.' } }],
      },
    } as any);

    const result = await ProcessInboundWebhookUseCase.execute({
      payload: {
        event: 'message',
        data: {
          id: 'wa-msg-100',
          from: '201012345678@c.us',
          body: 'What is your pricing for logistics companies?',
        },
      },
    });

    expect(result).toEqual({
      success: true,
      status: 'processed',
      outreachId: 'outreach-1',
    });

    // Exact indexed IN filter — never contains
    expect(outreachFindFirstSpy).toHaveBeenCalledTimes(1);
    const findFirstArgs = outreachFindFirstSpy.mock.calls[0][0] as any;
    expect(findFirstArgs.where.contactPhone.in).toEqual(
      expect.arrayContaining([
        '201012345678@c.us',
        '201012345678@s.whatsapp.net',
        '201012345678',
      ])
    );
    expect(JSON.stringify(findFirstArgs.where)).not.toContain('contains');

    // At most 1 outreach read, 1 whatsAppSetting read, 1 systemSetting read, 0 calendar calls
    expect(outreachFindUniqueSpy).toHaveBeenCalledTimes(0);
    expect(whatsAppSettingSpy).toHaveBeenCalledTimes(1);
    expect(systemSettingSpy).toHaveBeenCalledTimes(1);
    expect(calendarSlotsSpy).toHaveBeenCalledTimes(0);

    // recipientName was already present, so getChatMeta was skipped
    expect(getChatMetaSpy).toHaveBeenCalledTimes(0);
    expect(recordChatSpy).toHaveBeenCalledTimes(1);
    expect(axiosPostSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
  });

  it('skips whatsAppSetting query and AI reply when outreach.isHumanHandled is true', async () => {
    const outreachRecord = {
      id: 'outreach-human',
      leadId: 'inbound-201099998888',
      leadType: 'inbound',
      contactPhone: '201099998888@c.us',
      recipientName: 'Sara',
      status: 'replied',
      isHumanHandled: true,
      sessionId: 'sess-1',
      session: { id: 'sess-1' },
    };

    jest.spyOn(sendQueue, 'startSendWorker').mockResolvedValue(undefined);
    jest.spyOn(chatStore, 'markMessageProcessed').mockResolvedValue(true);
    jest.spyOn(chatStore, 'getChatMeta').mockResolvedValue(null);
    jest.spyOn(chatStore, 'recordChatMessage').mockResolvedValue(undefined);
    jest
      .spyOn(prisma.whatsAppOutreach, 'findFirst')
      .mockResolvedValue(outreachRecord as any);
    jest
      .spyOn(prisma.whatsAppOutreach, 'update')
      .mockResolvedValue(outreachRecord as any);
    jest.spyOn(prisma.whatsAppMessage, 'create').mockResolvedValue({ id: 'msg-2' } as any);

    const whatsAppSettingSpy = jest
      .spyOn(prisma.whatsAppSetting, 'findUnique')
      .mockResolvedValue(null);
    const generateReplySpy = jest.spyOn(WhatsAppAiAgent, 'generateReply');

    const result = await ProcessInboundWebhookUseCase.execute({
      payload: {
        event: 'message',
        data: {
          id: 'wa-msg-101',
          from: '201099998888@c.us',
          body: 'Hello, any update?',
        },
      },
    });

    expect(result).toEqual({
      success: true,
      status: 'human_handled',
      outreachId: 'outreach-human',
    });
    expect(whatsAppSettingSpy).toHaveBeenCalledTimes(0);
    expect(generateReplySpy).toHaveBeenCalledTimes(0);
  });

  it('calls getChatMeta only when outreach.recipientName is missing', async () => {
    const outreachRecord = {
      id: 'outreach-noname',
      leadId: 'inbound-201077776666',
      leadType: 'inbound',
      contactPhone: '201077776666@c.us',
      recipientName: null,
      status: 'replied',
      isHumanHandled: true,
      sessionId: 'sess-1',
      session: { id: 'sess-1' },
    };

    jest.spyOn(sendQueue, 'startSendWorker').mockResolvedValue(undefined);
    jest.spyOn(chatStore, 'markMessageProcessed').mockResolvedValue(true);
    const getChatMetaSpy = jest
      .spyOn(chatStore, 'getChatMeta')
      .mockResolvedValue({ recipientName: 'Cached Name', lastActivityAt: '1' });
    const recordChatSpy = jest.spyOn(chatStore, 'recordChatMessage').mockResolvedValue(undefined);
    jest
      .spyOn(prisma.whatsAppOutreach, 'findFirst')
      .mockResolvedValue(outreachRecord as any);
    jest
      .spyOn(prisma.whatsAppOutreach, 'update')
      .mockResolvedValue(outreachRecord as any);
    jest.spyOn(prisma.whatsAppMessage, 'create').mockResolvedValue({ id: 'msg-3' } as any);

    await ProcessInboundWebhookUseCase.execute({
      payload: {
        event: 'message',
        data: {
          id: 'wa-msg-102',
          from: '201077776666@c.us',
          body: 'Checking in',
        },
      },
    });

    expect(getChatMetaSpy).toHaveBeenCalledTimes(1);
    expect(recordChatSpy).toHaveBeenCalledWith(
      '201077776666@c.us',
      expect.any(Object),
      expect.objectContaining({ recipientName: 'Cached Name' })
    );
  });

  it('regression guard: prevents reintroducing contains lookup or unconditional getAvailableSlots in LLM branch', () => {
    const webhookSource = fs.readFileSync(
      path.resolve(__dirname, '../application/whatsapp/process-inbound-webhook.use-case.ts'),
      'utf8'
    );
    expect(webhookSource).not.toMatch(/contactPhone\s*:\s*\{\s*contains\s*:/);

    const aiAgentSource = fs.readFileSync(
      path.resolve(__dirname, '../domain/whatsapp/ai-agent.ts'),
      'utf8'
    );
    expect(aiAgentSource).toMatch(/if\s*\(\s*hasSchedulingIntent\s*\(\s*incomingBody\s*\)\s*\)/);
  });
});

describe('POST /api/whatsapp/webhook signature verification', () => {
  const TEST_SECRET = 'test-openwa-webhook-secret-2026';
  const originalSecret = process.env.WHATSAPP_WEBHOOK_SECRET;

  const samplePayload = {
    event: 'message.received',
    data: {
      id: 'probe-msg-001',
      from: '201000000000@s.whatsapp.net',
      fromMe: false,
      body: 'WEBHOOK_FORGERY_PROBE',
      type: 'chat',
    },
  };

  let executeSpy: jest.SpyInstance;
  let outreachCreateSpy: jest.SpyInstance;
  let messageCreateSpy: jest.SpyInstance;

  beforeEach(async () => {
    process.env.WHATSAPP_WEBHOOK_SECRET = TEST_SECRET;
    process.env.WHATSAPP_WORKER_DISABLED = "true";
    resetInboundWorkerForTesting();
    resetKvForTesting();
    await getKv();
    executeSpy = jest
      .spyOn(ProcessInboundWebhookUseCase, 'execute')
      .mockResolvedValue({ success: true, status: 'processed', outreachId: 'outreach-1' });
    outreachCreateSpy = jest.spyOn(prisma.whatsAppOutreach, 'create');
    messageCreateSpy = jest.spyOn(prisma.whatsAppMessage, 'create');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalSecret === undefined) {
      delete process.env.WHATSAPP_WEBHOOK_SECRET;
    } else {
      process.env.WHATSAPP_WEBHOOK_SECRET = originalSecret;
    }
  });

  it('fails closed with 503 when WHATSAPP_WEBHOOK_SECRET is unset or empty', async () => {
    delete process.env.WHATSAPP_WEBHOOK_SECRET;
    const rawBody = JSON.stringify(samplePayload);
    const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-openwa-signature': signPayload(rawBody, TEST_SECRET),
      },
      body: rawBody,
    });

    const res = await POST(req);
    expect(res.status).toBe(503);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(outreachCreateSpy).not.toHaveBeenCalled();
    expect(messageCreateSpy).not.toHaveBeenCalled();

    process.env.WHATSAPP_WEBHOOK_SECRET = '   ';
    const reqEmpty = new NextRequest('http://127.0.0.1:3000/api/whatsapp/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawBody,
    });
    const resEmpty = await POST(reqEmpty);
    expect(resEmpty.status).toBe(503);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('returns 401 and writes zero records when x-openwa-signature is missing', async () => {
    const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(samplePayload),
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(outreachCreateSpy).not.toHaveBeenCalled();
    expect(messageCreateSpy).not.toHaveBeenCalled();
  });

  it('returns 401 and writes zero records when x-openwa-signature is malformed', async () => {
    for (const badSig of ['not-a-valid-sig', 'sha256=deadbeef', 'sha256=' + 'z'.repeat(64)]) {
      const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-openwa-signature': badSig,
        },
        body: JSON.stringify(samplePayload),
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
    }

    expect(executeSpy).not.toHaveBeenCalled();
    expect(outreachCreateSpy).not.toHaveBeenCalled();
    expect(messageCreateSpy).not.toHaveBeenCalled();
  });

  it('returns 401 and writes zero records when signed with the wrong secret', async () => {
    const rawBody = JSON.stringify(samplePayload);
    const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-openwa-signature': signPayload(rawBody, 'wrong-secret'),
      },
      body: rawBody,
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(outreachCreateSpy).not.toHaveBeenCalled();
    expect(messageCreateSpy).not.toHaveBeenCalled();
  });

  it('returns 401 when the raw body is modified after signing', async () => {
    const originalBody = JSON.stringify(samplePayload);
    const tamperedBody = JSON.stringify({ ...samplePayload, tampered: true });
    const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-openwa-signature': signPayload(originalBody, TEST_SECRET),
      },
      body: tamperedBody,
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('returns 202 and enqueues payload with x-openwa-idempotency-key when validly signed', async () => {
    const rawBody = JSON.stringify(samplePayload);
    const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-openwa-signature': signPayload(rawBody, TEST_SECRET),
        'x-openwa-idempotency-key': 'idem-key-123',
      },
      body: rawBody,
    });

    const res = await POST(req);
    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json).toEqual({ success: true, status: 'queued' });
    expect(executeSpy).not.toHaveBeenCalled();
    expect(await inboundQueueDepth()).toBe(1);
    const kv = await getKv();
    const queuedRaw = await kv.lpop(INBOUND_QUEUE_KEY);
    expect(queuedRaw).toBeTruthy();
    expect(JSON.parse(queuedRaw!)).toMatchObject({
      payload: samplePayload,
      idempotencyKey: 'idem-key-123',
    });
  });

  it('returns 400 when a validly signed body is not valid JSON', async () => {
    const rawBody = '{invalid json';
    const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-openwa-signature': signPayload(rawBody, TEST_SECRET),
      },
      body: rawBody,
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(executeSpy).not.toHaveBeenCalled();
  });
});

describe('WhatsAppService.ensureWebhook secret registration', () => {
  const TEST_SECRET = 'registered-openwa-secret-2026';
  const TEST_WEBHOOK_URL = 'http://localhost:3000/api/whatsapp/webhook';
  const originalSecret = process.env.WHATSAPP_WEBHOOK_SECRET;
  const originalUrl = process.env.WHATSAPP_WEBHOOK_URL;

  beforeEach(() => {
    process.env.WHATSAPP_WEBHOOK_SECRET = TEST_SECRET;
    process.env.WHATSAPP_WEBHOOK_URL = TEST_WEBHOOK_URL;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalSecret === undefined) {
      delete process.env.WHATSAPP_WEBHOOK_SECRET;
    } else {
      process.env.WHATSAPP_WEBHOOK_SECRET = originalSecret;
    }
    if (originalUrl === undefined) {
      delete process.env.WHATSAPP_WEBHOOK_URL;
    } else {
      process.env.WHATSAPP_WEBHOOK_URL = originalUrl;
    }
  });

  it('includes secret in POST body when creating a new webhook', async () => {
    jest.spyOn(WhatsAppService, 'resolveSessionUuid').mockResolvedValue('session-uuid-1');
    jest.spyOn(axios, 'get').mockResolvedValue({ data: [] } as any);
    const postSpy = jest.spyOn(axios, 'post').mockResolvedValue({ data: { id: 'wh-1' } } as any);

    await WhatsAppService.ensureWebhook('sales-agent-1', 'http://localhost:2785', {
      'X-API-Key': 'key',
    });

    expect(postSpy).toHaveBeenCalledWith(
      'http://localhost:2785/api/sessions/session-uuid-1/webhooks',
      {
        url: TEST_WEBHOOK_URL,
        events: ['*'],
        secret: TEST_SECRET,
      },
      expect.objectContaining({ headers: { 'X-API-Key': 'key' } })
    );
  });

  it('includes secret in PATCH body when updating an existing webhook', async () => {
    jest.spyOn(WhatsAppService, 'resolveSessionUuid').mockResolvedValue('session-uuid-1');
    jest.spyOn(axios, 'get').mockResolvedValue({
      data: [{ id: 'wh-existing', url: TEST_WEBHOOK_URL }],
    } as any);
    const patchSpy = jest.spyOn(axios, 'patch').mockResolvedValue({ data: { id: 'wh-existing' } } as any);
    const postSpy = jest.spyOn(axios, 'post').mockResolvedValue({ data: {} } as any);

    await WhatsAppService.ensureWebhook('sales-agent-1', 'http://localhost:2785', {
      'X-API-Key': 'key',
    });

    expect(patchSpy).toHaveBeenCalledWith(
      'http://localhost:2785/api/sessions/session-uuid-1/webhooks/wh-existing',
      {
        active: true,
        events: ['*'],
        secret: TEST_SECRET,
      },
      expect.objectContaining({ headers: { 'X-API-Key': 'key' } })
    );
    expect(postSpy).not.toHaveBeenCalled();
  });
});

describe("POST /api/whatsapp/webhook (Redis inbound queue)", () => {
  const originalSecret = process.env.WHATSAPP_WEBHOOK_SECRET;

  beforeEach(async () => {
    process.env.WHATSAPP_WEBHOOK_SECRET = "test-queue-webhook-secret-2026";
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
    if (originalSecret === undefined) {
      delete process.env.WHATSAPP_WEBHOOK_SECRET;
    } else {
      process.env.WHATSAPP_WEBHOOK_SECRET = originalSecret;
    }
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
  const originalSecret = process.env.WHATSAPP_WEBHOOK_SECRET;

  beforeEach(async () => {
    process.env.WHATSAPP_WEBHOOK_SECRET = "test-worker-webhook-secret-2026";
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
    if (originalSecret === undefined) {
      delete process.env.WHATSAPP_WEBHOOK_SECRET;
    } else {
      process.env.WHATSAPP_WEBHOOK_SECRET = originalSecret;
    }
  });

  it("drains queued voice webhook end-to-end: transcribes, persists messages, generates AI reply, and enqueues outbound send", async () => {
    jest.spyOn(safeMediaUrl, "validateSafeMediaUrl").mockResolvedValue({
      ok: true,
      url: new URL("https://example.com/pricing-question.ogg"),
      pinnedAddress: "157.240.22.54",
      pinnedFamily: 4,
      isConfiguredGateway: false,
    } as any);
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
      "[Voice message transcribed]: What is your pricing?",
      expect.objectContaining({
        outreach: expect.objectContaining({ id: "outreach-int-1" }),
        settings: expect.objectContaining({ autoReply: true }),
      })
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
