import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { prisma } from '@/lib/prisma';
import * as chatStore from '@/lib/chat-store';
import * as sendQueue from '@/services/send-queue';
import * as leadQualifier from '@/services/whatsapp-lead-qualifier';
import { CalendarBookingService } from '@/services/calendar-booking-service';
import { WhatsAppAiAgent } from '@/domain/whatsapp/ai-agent';
import {
  ProcessInboundWebhookUseCase,
  processInboundWebhook,
} from '../application/whatsapp/process-inbound-webhook.use-case';

describe('processInboundWebhook', () => {
  const prevWorkerDisabled = process.env.WHATSAPP_WORKER_DISABLED;

  beforeAll(() => {
    process.env.WHATSAPP_WORKER_DISABLED = 'true';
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
    const enqueueSpy = jest.spyOn(sendQueue, 'enqueueSend').mockResolvedValue(undefined);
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
