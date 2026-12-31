import crypto from 'crypto';
import axios from 'axios';
import { NextRequest } from 'next/server';
import {
  processInboundWebhook,
  ProcessInboundWebhookUseCase,
} from '../application/whatsapp/process-inbound-webhook.use-case';
import { POST } from '../app/api/whatsapp/webhook/route';
import { WhatsAppService } from '../services/whatsapp-service';
import { prisma } from '../lib/prisma';

function signPayload(rawBody: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

describe('processInboundWebhook', () => {
  it('should ignore non-message events gracefully', async () => {
    const payload = {
      event: 'session.status',
      session: 'sales-agent-1',
      payload: { status: 'WORKING' },
    };

    const result = await processInboundWebhook(payload);
    expect(result.success).toBe(true);
    expect(result.ignored).toBe(true);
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

  beforeEach(() => {
    process.env.WHATSAPP_WEBHOOK_SECRET = TEST_SECRET;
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

  it('returns 200 and forwards payload and x-openwa-idempotency-key when validly signed', async () => {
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
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ success: true, status: 'processed', outreachId: 'outreach-1' });
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledWith({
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
