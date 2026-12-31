import axios from 'axios';
import { prisma } from '@/lib/prisma';
import { ConversationMemory } from '@/domain/whatsapp/conversation-memory';
import { LeadDossierGenerator } from '@/domain/whatsapp/lead-dossier-generator';
import { CalendarBookingService } from '@/services/calendar-booking-service';
import { WhatsAppAiAgent } from '../domain/whatsapp/ai-agent';

describe('WhatsAppAiAgent', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should fall back to default Egyptian Arabic reply when no LLM API keys are configured', async () => {
    const originalEnv = process.env;
    process.env = {
      ...originalEnv,
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      OPENROUTER_API_KEY: '',
    };

    const decision = await WhatsAppAiAgent.evaluateTurn(
      [
        {
          direction: 'inbound',
          body: 'أهلاً، حابب أعرف أكتر عن خدماتكم للشركات',
          createdAt: new Date().toISOString(),
        },
      ],
      {
        contactPhone: '+201092314597',
        recipientName: 'Hassan',
      }
    );

    expect(decision).toBeDefined();
    expect(decision.action).toBe('REPLY');
    expect(decision.replyText).toBeDefined();
    expect(decision.replyText?.length).toBeGreaterThan(5);

    process.env = originalEnv;
  });

  it('should detect brochure request intent in Egyptian Arabic', async () => {
    const decision = await WhatsAppAiAgent.evaluateTurn(
      [
        {
          direction: 'inbound',
          body: 'ممكن تبعتلي الملف التعريفي البروفايل PDF للشركة؟',
          createdAt: new Date().toISOString(),
        },
      ],
      {
        contactPhone: '+201092314597',
        recipientName: 'Ahmed',
      }
    );

    expect(decision.action).toBe('REPLY');
    expect(decision.sendBrochure).toBe(true);
  });

  it('skips CalendarBookingService.getAvailableSlots and reuses preloaded context for non-scheduling LLM messages', async () => {
    const preloadedOutreach = {
      id: 'outreach-10',
      leadId: 'inbound-201000000001',
      leadType: 'inbound',
      contactPhone: '201000000001@c.us',
      recipientName: 'Karim',
      initialHook: 'Hello Karim',
    };
    const preloadedSettings = {
      systemPrompt: 'Base system prompt',
      autoReply: true,
    };

    jest.spyOn(prisma.whatsAppMessage, 'findMany').mockResolvedValue([] as any);
    const outreachFindUniqueSpy = jest
      .spyOn(prisma.whatsAppOutreach, 'findUnique')
      .mockResolvedValue(preloadedOutreach as any);
    const whatsAppSettingSpy = jest
      .spyOn(prisma.whatsAppSetting, 'findUnique')
      .mockResolvedValue(preloadedSettings as any);
    const systemSettingSpy = jest
      .spyOn(prisma.systemSetting, 'findUnique')
      .mockResolvedValue({
        id: 'default',
        llmProvider: 'openai',
        llmApiKey: 'sk-test-valid-key-9999999999',
        llmModel: 'gpt-4o-mini',
        llmBaseUrl: '',
        llmCustomPrompt: '',
      } as any);
    const calendarSlotsSpy = jest.spyOn(CalendarBookingService, 'getAvailableSlots');
    const axiosPostSpy = jest.spyOn(axios, 'post').mockResolvedValue({
      data: {
        choices: [{ message: { content: 'Our platform automates B2B workflows.' } }],
      },
    } as any);

    const decision = await WhatsAppAiAgent.generateReply(
      preloadedOutreach.id,
      'What services do you provide for enterprise pricing?',
      { outreach: preloadedOutreach, settings: preloadedSettings }
    );

    expect(decision.response).toContain('automates B2B workflows');
    expect(outreachFindUniqueSpy).toHaveBeenCalledTimes(0);
    expect(whatsAppSettingSpy).toHaveBeenCalledTimes(0);
    expect(systemSettingSpy).toHaveBeenCalledTimes(1);
    expect(calendarSlotsSpy).toHaveBeenCalledTimes(0);
    expect(axiosPostSpy).toHaveBeenCalledTimes(1);

    const sentMessages = (axiosPostSpy.mock.calls[0][1] as any).messages;
    expect(sentMessages[0].content).not.toContain('REAL-TIME GOOGLE CALENDAR SLOTS');
    expect(sentMessages[0].content).not.toContain('REAL-TIME SLOTS');
  });

  it('calls CalendarBookingService.getAvailableSlots and includes formatted slots in prompt for scheduling-intent LLM messages', async () => {
    const preloadedOutreach = {
      id: 'outreach-11',
      leadId: 'inbound-201000000002',
      leadType: 'inbound',
      contactPhone: '201000000002@c.us',
      recipientName: 'Mona',
      initialHook: 'Hello Mona',
    };
    const preloadedSettings = {
      systemPrompt: 'Base system prompt',
      autoReply: true,
    };

    jest.spyOn(prisma.whatsAppMessage, 'findMany').mockResolvedValue([] as any);
    const systemSettingSpy = jest
      .spyOn(prisma.systemSetting, 'findUnique')
      .mockResolvedValue({
        id: 'default',
        llmProvider: 'openai',
        llmApiKey: 'sk-test-valid-key-9999999999',
        llmModel: 'gpt-4o-mini',
        llmBaseUrl: '',
        llmCustomPrompt: 'GOOGLE_CALENDAR_URL=https://calendar.example.test/exec',
      } as any);

    const axiosGetSpy = jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        success: true,
        slots: [
          {
            isoStart: '2026-05-01T11:00:00.000Z',
            isoEnd: '2026-05-01T11:30:00.000Z',
            formatted: 'Fri 5/1 @ 11:00 AM',
          },
          {
            isoStart: '2026-05-01T14:00:00.000Z',
            isoEnd: '2026-05-01T14:30:00.000Z',
            formatted: 'Fri 5/1 @ 2:00 PM',
          },
        ],
      },
    } as any);

    const calendarSlotsSpy = jest.spyOn(CalendarBookingService, 'getAvailableSlots');
    const axiosPostSpy = jest.spyOn(axios, 'post').mockResolvedValue({
      data: {
        choices: [{ message: { content: 'We can meet Fri 5/1 @ 11:00 AM.' } }],
      },
    } as any);

    const decision = await WhatsAppAiAgent.generateReply(
      preloadedOutreach.id,
      'Can we schedule a discovery meeting next week?',
      { outreach: preloadedOutreach, settings: preloadedSettings }
    );

    expect(decision.response).toContain('Fri 5/1 @ 11:00 AM');
    expect(calendarSlotsSpy).toHaveBeenCalledTimes(1);
    expect(axiosGetSpy).toHaveBeenCalledWith(
      'https://calendar.example.test/exec?action=get_slots',
      expect.any(Object)
    );
    // CalendarBookingService reuses sysSetting instead of re-querying SystemSetting
    expect(systemSettingSpy).toHaveBeenCalledTimes(1);

    const sentMessages = (axiosPostSpy.mock.calls[0][1] as any).messages;
    expect(sentMessages[0].content).toContain('Fri 5/1 @ 11:00 AM');
    expect(sentMessages[0].content).toContain('Fri 5/1 @ 2:00 PM');
  });

  it('fast-path explicit slot request calls getAvailableSlots and skips getHistory and generateDossier', async () => {
    const getHistorySpy = jest.spyOn(ConversationMemory, 'getHistory');
    const generateDossierSpy = jest.spyOn(LeadDossierGenerator, 'generateDossier');
    const whatsAppSettingSpy = jest.spyOn(prisma.whatsAppSetting, 'findUnique');
    const calendarSlotsSpy = jest
      .spyOn(CalendarBookingService, 'getAvailableSlots')
      .mockResolvedValue([
        {
          isoStart: '2026-05-02T11:00:00.000Z',
          isoEnd: '2026-05-02T11:30:00.000Z',
          formatted: 'Mon 5/4 @ 11:00 AM',
        },
      ]);

    const decision = await WhatsAppAiAgent.generateReply(
      'outreach-fast-slots',
      'What available times or slots do you have?'
    );

    expect(getHistorySpy).toHaveBeenCalledTimes(0);
    expect(generateDossierSpy).toHaveBeenCalledTimes(0);
    expect(whatsAppSettingSpy).toHaveBeenCalledTimes(0);
    expect(calendarSlotsSpy).toHaveBeenCalledTimes(1);
    expect(decision.intent).toBe('demo');
    expect(decision.response).toContain('Mon 5/4 @ 11:00 AM');
  });

  it('fast-path brochure request skips getHistory and generateDossier', async () => {
    const getHistorySpy = jest.spyOn(ConversationMemory, 'getHistory');
    const generateDossierSpy = jest.spyOn(LeadDossierGenerator, 'generateDossier');
    const whatsAppSettingSpy = jest.spyOn(prisma.whatsAppSetting, 'findUnique');
    const calendarSlotsSpy = jest.spyOn(CalendarBookingService, 'getAvailableSlots');
    jest.spyOn(prisma.systemSetting, 'findUnique').mockResolvedValue({
      id: 'default',
      llmCustomPrompt: 'BROCHURE_URL=https://example.com/company-deck.pdf',
    } as any);

    const decision = await WhatsAppAiAgent.generateReply(
      'outreach-fast-brochure',
      'Please send me your company PDF brochure'
    );

    expect(getHistorySpy).toHaveBeenCalledTimes(0);
    expect(generateDossierSpy).toHaveBeenCalledTimes(0);
    expect(whatsAppSettingSpy).toHaveBeenCalledTimes(0);
    expect(calendarSlotsSpy).toHaveBeenCalledTimes(0);
    expect(decision.intent).toBe('brochure');
    expect(decision.attachmentUrl).toBe('https://example.com/company-deck.pdf');
  });

  it('remains backward compatible when called without optional context and avoids duplicate outreach read', async () => {
    const originalEnv = process.env;
    process.env = {
      ...originalEnv,
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      OPENROUTER_API_KEY: '',
    };

    const outreachRecord = {
      id: 'outreach-compat',
      leadId: 'inbound-201055554444',
      leadType: 'inbound',
      contactPhone: '201055554444@c.us',
      recipientName: 'Tarek',
      initialHook: 'Hi Tarek',
    };

    jest.spyOn(prisma.whatsAppMessage, 'findMany').mockResolvedValue([] as any);
    const outreachFindUniqueSpy = jest
      .spyOn(prisma.whatsAppOutreach, 'findUnique')
      .mockResolvedValue(outreachRecord as any);
    jest.spyOn(prisma.whatsAppSetting, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.systemSetting, 'findUnique').mockResolvedValue(null);

    const decision = await WhatsAppAiAgent.generateReply(
      outreachRecord.id,
      'How much does your platform cost?'
    );

    expect(decision.response).toContain('$99/mo');
    // Even without preloaded context, buildLeadContext passes outreach to generateDossier (1 read, not 2)
    expect(outreachFindUniqueSpy).toHaveBeenCalledTimes(1);

    process.env = originalEnv;
  });
});
