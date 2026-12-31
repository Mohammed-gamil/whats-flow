import axios from 'axios';

// In-memory mock store for Prisma models used by DNC & CsvAutomationRunner
const mockDncRows: Array<{
  id: string;
  phone: string;
  reason: string;
  source: string;
  createdAt: Date;
}> = [];
let mockCampaignJob: {
  id: string;
  status: string;
  sessionId: string | null;
  scheduledAt: Date | null;
  stateJson: string;
  updatedAt: Date;
} | null = null;
let mockSystemSetting: any = {
  id: 'default',
  dailySendLimit: 250,
  hourlySendLimit: 45,
  batchPauseEvery: 25,
  batchPauseMinutes: 5,
  dailySentCount: 0,
  dailySentDate: new Date().toISOString().slice(0, 10),
  defaultCountryCode: '20',
};

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

jest.mock('@/lib/prisma', () => ({
  prisma: {
    dncContact: {
      findFirst: jest.fn(async ({ where }: any) => {
        const list: string[] = where?.phone?.in || [];
        return mockDncRows.find((r) => list.includes(r.phone)) || null;
      }),
      findMany: jest.fn(async ({ where }: any) => {
        if (where?.phone?.in) {
          const set = new Set<string>(where.phone.in);
          return mockDncRows.filter((r) => set.has(r.phone));
        }
        return [...mockDncRows];
      }),
      upsert: jest.fn(async ({ where, update, create }: any) => {
        const idx = mockDncRows.findIndex((r) => r.phone === where.phone);
        if (idx >= 0) {
          mockDncRows[idx] = { ...mockDncRows[idx], ...update };
          return mockDncRows[idx];
        }
        const rec = {
          id: `dnc_${mockDncRows.length + 1}`,
          phone: create.phone,
          reason: create.reason || 'opt_out',
          source: create.source || 'manual',
          createdAt: new Date(),
        };
        mockDncRows.unshift(rec);
        return rec;
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const orList: Array<{ id?: string; phone?: string }> = where?.OR || [];
        const before = mockDncRows.length;
        for (let i = mockDncRows.length - 1; i >= 0; i--) {
          const row = mockDncRows[i];
          const match = orList.some(
            (cond) => (cond.id && row.id === cond.id) || (cond.phone && row.phone === cond.phone)
          );
          if (match) mockDncRows.splice(i, 1);
        }
        return { count: before - mockDncRows.length };
      }),
    },
    campaignJob: {
      findUnique: jest.fn(async () => mockCampaignJob),
      upsert: jest.fn(async ({ update, create }: any) => {
        if (mockCampaignJob) {
          mockCampaignJob = {
            ...mockCampaignJob,
            ...update,
            updatedAt: new Date(),
          };
        } else {
          mockCampaignJob = {
            id: create.id || 'default',
            status: create.status || 'idle',
            sessionId: create.sessionId ?? null,
            scheduledAt: create.scheduledAt ?? null,
            stateJson: create.stateJson || '{}',
            updatedAt: new Date(),
          };
        }
        return mockCampaignJob;
      }),
    },
    systemSetting: {
      findUnique: jest.fn(async () => mockSystemSetting),
      upsert: jest.fn(async ({ update, create }: any) => {
        mockSystemSetting = mockSystemSetting
          ? { ...mockSystemSetting, ...update }
          : { ...create };
        return mockSystemSetting;
      }),
    },
    whatsAppSetting: {
      findUnique: jest.fn(async () => ({ gatewayUrl: 'http://localhost:2785' })),
    },
  },
}));

import {
  extractVariables,
  hasSpintax,
  renderMessageTemplate,
  resolveSpintax,
  validateVariablesAgainstHeaders,
} from '@/lib/template-engine';
import {
  MIN_DELAY_SECONDS,
  computeJitterDelaySeconds,
  previewSpintaxVariants,
  validateAndSanitizeDelayRange,
} from '@/lib/automation-engine';
import {
  addToDnc,
  filterOutDnc,
  isDnc,
  listDnc,
  normalizeDncPhone,
  removeFromDnc,
} from '@/lib/dnc-store';
import { CsvAutomationRunner } from '@/services/csv-automation-runner';
import { RecipientQueueItem } from '@/types/automation';

function makeQueueItem(id: string, phone: string, overrides: Partial<RecipientQueueItem> = {}): RecipientQueueItem {
  return {
    id,
    recipientId: id,
    recipientContact: phone,
    rowData: { __id: id, phone, name: 'Test' },
    assignedVariation: { id: 'v1', title: 'Var 1', content: 'Hello {{name}}' },
    resolvedMessage: 'Hello Test',
    status: 'queued',
    ...overrides,
  };
}

describe('Spintax & Template Engine', () => {
  it('resolves simple and nested spintax deterministically with custom RNG', () => {
    expect(hasSpintax('{Hello|Hi} {{name}}')).toBe(true);
    expect(hasSpintax('Hello {{name}}')).toBe(false);

    expect(resolveSpintax('{Hello|Hi|Hey} world', () => 0)).toBe('Hello world');
    expect(resolveSpintax('{Hello|Hi|Hey} world', () => 0.99)).toBe('Hey world');
    expect(resolveSpintax('{Hi {friend|pal}|Hello}', () => 0.1)).toBe('Hi friend');
  });

  it('does not treat {opt1|opt2} spintax as missing CSV variables', () => {
    const template = '{Hello|Hi|Hey} {{name}}, welcome to {{company}}!';
    const vars = extractVariables(template);
    expect(vars).toEqual(['name', 'company']);

    const validation = validateVariablesAgainstHeaders(
      [{ id: '1', title: 'V1', content: template }],
      ['name', 'company', 'phone']
    );
    expect(validation.isValid).toBe(true);
    expect(validation.missingVariables).toEqual([]);
  });

  it('interpolates variables inside spintax branches cleanly', () => {
    const template = '{Hi {{name}}|Hello {{name}}}!';
    expect(extractVariables(template)).toEqual(['name']);
    const rendered = renderMessageTemplate(template, { __id: '1', name: 'Omar' }, () => 0.9);
    expect(rendered).toBe('Hello Omar!');
  });
});

describe('DNC Blacklist Store', () => {
  beforeEach(() => {
    mockDncRows.length = 0;
  });

  it('normalizes phone formats consistently', () => {
    expect(normalizeDncPhone('01012345678', '20')).toBe('201012345678');
    expect(normalizeDncPhone('+201012345678', '20')).toBe('201012345678');
    expect(normalizeDncPhone('201012345678@c.us', '20')).toBe('201012345678');
  });

  it('adds, checks, filters, lists, and removes DNC contacts', async () => {
    await addToDnc('01012345678', 'opt_out_reply', 'ai_auto', '20');
    expect(await isDnc('201012345678@c.us', '20')).toBe(true);
    expect(await isDnc('01099999999', '20')).toBe(false);

    const list = await listDnc();
    expect(list).toHaveLength(1);
    expect(list[0].phone).toBe('201012345678');

    const partitioned = await filterOutDnc(['01012345678', '01122223333'], '20');
    expect(partitioned.blocked).toEqual(['01012345678']);
    expect(partitioned.allowed).toEqual(['01122223333']);

    const removed = await removeFromDnc('01012345678', '20');
    expect(removed).toBe(true);
    expect(await isDnc('201012345678', '20')).toBe(false);
  });
});

describe('Min-Delay Jitter & Spintax Preview Guardrails', () => {
  it('enforces MIN_DELAY_SECONDS=5 across delay range and jitter calculation', () => {
    expect(MIN_DELAY_SECONDS).toBe(5);

    const clamped = validateAndSanitizeDelayRange(1, 2);
    expect(clamped.isValid).toBe(false);
    expect(clamped.minDelaySeconds).toBe(5);
    expect(clamped.maxDelaySeconds).toBe(5);

    expect(computeJitterDelaySeconds({ delaySeconds: 1 }, () => 0)).toBeGreaterThanOrEqual(5);
    expect(
      computeJitterDelaySeconds(
        { delaySeconds: 15, minDelaySeconds: 10, maxDelaySeconds: 20 },
        () => 0
      )
    ).toBe(10);
    expect(
      computeJitterDelaySeconds(
        { delaySeconds: 15, minDelaySeconds: 10, maxDelaySeconds: 20 },
        () => 0.99
      )
    ).toBe(20);
  });

  it('generates spintax previews', () => {
    const previews = previewSpintaxVariants('{Hi|Hello} {{name}}', { __id: '1', name: 'Ali' }, 3);
    expect(previews).toHaveLength(3);
    previews.forEach((p) => expect(p).toMatch(/^(Hi|Hello) Ali$/));
  });
});

describe('CsvAutomationRunner Crash Recovery & Guardrails', () => {
  beforeEach(() => {
    CsvAutomationRunner.resetInstanceForTesting();
    mockDncRows.length = 0;
    mockCampaignJob = null;
    mockSystemSetting = {
      id: 'default',
      dailySendLimit: 250,
      hourlySendLimit: 45,
      batchPauseEvery: 25,
      batchPauseMinutes: 5,
      dailySentCount: 0,
      dailySentDate: new Date().toISOString().slice(0, 10),
      defaultCountryCode: '20',
    };
    jest.clearAllMocks();
    delete process.env.OPENWA_GATEWAY_URL;
    delete process.env.OPENWA_URL;
    delete process.env.OPENWA_API_KEY;
  });

  it('recovers running state from SQLite CampaignJob as paused and resets sending -> queued', async () => {
    mockCampaignJob = {
      id: 'default',
      status: 'running',
      sessionId: 'sess-sales',
      scheduledAt: null,
      updatedAt: new Date(),
      stateJson: JSON.stringify({
        status: 'running',
        currentIndex: 1,
        totalRecipients: 2,
        sentCount: 1,
        failedCount: 0,
        remainingSecondsForNext: 18,
        sessionId: 'sess-sales',
        defaultCountryCode: '966',
        simulateTyping: false,
        delaySettings: { delaySeconds: 12, minDelaySeconds: 10, maxDelaySeconds: 15 },
        queue: [
          makeQueueItem('q1', '966501111111', { status: 'sent', sentAt: new Date().toISOString() }),
          makeQueueItem('q2', '966502222222', { status: 'sending' }),
        ],
        logs: [],
      }),
    };

    const runner = CsvAutomationRunner.getInstance();
    const { state } = await runner.getState();

    expect(state.status).toBe('paused');
    expect(state.remainingSecondsForNext).toBe(0);
    expect(state.sessionId).toBe('sess-sales');
    expect(state.queue[1].status).toBe('queued');
  });

  it('blocks retryFailed and retrySingle while status is running', async () => {
    mockCampaignJob = {
      id: 'default',
      status: 'paused',
      sessionId: null,
      scheduledAt: null,
      updatedAt: new Date(),
      stateJson: JSON.stringify({
        status: 'paused',
        currentIndex: 0,
        totalRecipients: 1,
        sentCount: 0,
        failedCount: 1,
        remainingSecondsForNext: 0,
        queue: [makeQueueItem('q1', '201012345678', { status: 'failed', error: 'Previous failure' })],
        logs: [],
      }),
    };

    const runner = CsvAutomationRunner.getInstance();
    await runner.getState();
    // Simulate active running state directly via start with future schedule so loop stays idle-waiting
    const futureIso = new Date(Date.now() + 60_000).toISOString();
    await runner.start([makeQueueItem('q1', '201012345678')], { delaySeconds: 10 }, '20', false, {
      scheduledAt: futureIso,
    });

    const singleRes = await runner.retrySingle('q1');
    expect(singleRes.success).toBe(false);
    expect(singleRes.error).toMatch(/running/i);

    const retryAllState = await runner.retryFailed();
    expect(retryAllState.status).toBe('scheduled');

    await runner.stop();
  });

  it('requires a connected/WORKING session instead of picking a disconnected session', async () => {
    process.env.OPENWA_GATEWAY_URL = 'http://127.0.0.1:2799';
    process.env.OPENWA_API_KEY = 'test-openwa-key-1234567890abcdef';
    mockedAxios.get.mockResolvedValueOnce({
      data: [{ id: 'dead-sess', status: 'STOPPED' }],
    } as any);

    const runner = CsvAutomationRunner.getInstance();
    const res = await runner.dispatchSingleRecipient(makeQueueItem('q1', '201012345678'));

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'http://127.0.0.1:2799/api/sessions',
      expect.any(Object)
    );
    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('SESSION_DISCONNECTED');
  });

  it('skips DNC recipients with skipped_dnc status during execution', async () => {
    await addToDnc('201012345678', 'opt_out', 'manual', '20');

    const runner = CsvAutomationRunner.getInstance();
    await runner.start(
      [makeQueueItem('q1', '201012345678')],
      { delaySeconds: 5, minDelaySeconds: 5, maxDelaySeconds: 5 },
      '20',
      false
    );

    // Wait briefly for async loop to process single DNC item
    await new Promise((r) => setTimeout(r, 80));
    const { state } = await runner.getState();

    expect(state.queue[0].status).toBe('skipped_dnc');
    expect(state.skippedDncCount).toBe(1);
    expect(state.status).toBe('completed');
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it('auto-pauses campaign when daily send limit is reached', async () => {
    mockSystemSetting.dailySendLimit = 5;
    mockSystemSetting.dailySentCount = 5;

    const runner = CsvAutomationRunner.getInstance();
    await runner.start(
      [makeQueueItem('q1', '201011111111')],
      { delaySeconds: 5, minDelaySeconds: 5, maxDelaySeconds: 5 },
      '20',
      false
    );

    await new Promise((r) => setTimeout(r, 80));
    const { state } = await runner.getState();

    expect(state.status).toBe('paused');
    expect(state.queue[0].status).toBe('queued');
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });
});
