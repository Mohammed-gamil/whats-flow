import { NextRequest } from 'next/server';
import { parseCsv, SAMPLE_CSV_DATASETS } from '@/lib/csv-parser';
import {
  extractVariables,
  extractVariablesFromVariations,
  validateVariablesAgainstHeaders,
  renderMessageTemplate,
  buildRecipientQueue,
} from '@/lib/template-engine';
import { findCompatibleTemplates, DEFAULT_SAVED_TEMPLATES } from '@/lib/template-store';
import { validateAndSanitizeDelay } from '@/lib/automation-engine';
import {
  CsvAutomationRunner,
  KV_META_KEY,
  KV_QUEUE_KEY,
  LEGACY_KV_STATE_KEY,
} from '@/services/csv-automation-runner';
import { GET as getAutomationRunner, POST as postAutomationRunner } from '@/app/api/whatsapp/automation-runner/route';
import * as redisModule from '@/lib/redis';

describe('CSV Parsing & Auto-Detection Engine', () => {
  it('should auto-detect column headers and recipient column', () => {
    const csv = `name,phone,result\nAlice,+123456789,Pass\nBob,+987654321,Fail`;
    const parsed = parseCsv(csv);

    expect(parsed.headers).toEqual(['name', 'phone', 'result']);
    expect(parsed.recipientColumn).toBe('phone');
    expect(parsed.rows.length).toBe(2);
    expect(parsed.rows[0].name).toBe('Alice');
    expect(parsed.rows[0].result).toBe('Pass');
  });

  it('should validate CSV headers and rows presence', () => {
    const emptyCsv = ``;
    const parsed = parseCsv(emptyCsv);
    expect(parsed.errors.length).toBeGreaterThan(0);
    expect(parsed.headers.length).toBe(0);
  });

  it('should correctly parse sample datasets', () => {
    const sample = SAMPLE_CSV_DATASETS[0];
    const parsed = parseCsv(sample.csv);
    expect(parsed.headers).toContain('name');
    expect(parsed.headers).toContain('result');
    expect(parsed.rows.length).toBe(5);
  });
});

describe('Message Builder & Dynamic Variables Engine', () => {
  it('should extract variables enclosed in double curly brackets', () => {
    const template = 'Hello {{name}}, your result is {{result}}. Call {{phone}}.';
    const vars = extractVariables(template);
    expect(vars).toEqual(['name', 'result', 'phone']);
  });

  it('should validate that all message variables exist in CSV headers', () => {
    const csvHeaders = ['name', 'phone', 'result'];
    const variations = [
      { id: '1', title: 'V1', content: 'Hello {{name}}, result: {{result}}' },
      { id: '2', title: 'V2', content: 'Hi {{name}}, missing var: {{discount}}' },
    ];

    const validation = validateVariablesAgainstHeaders(variations, csvHeaders);
    expect(validation.isValid).toBe(false);
    expect(validation.validVariables).toEqual(['name', 'result']);
    expect(validation.missingVariables).toEqual(['discount']);
  });

  it('should interpolate template variables with row data', () => {
    const row = { __id: 'row_1', name: 'Sarah', result: 'Passed' };
    const template = 'Hello {{name}}, you {{result}}!';
    const rendered = renderMessageTemplate(template, row);
    expect(rendered).toBe('Hello Sarah, you Passed!');
  });
});

describe('Multiple Variations & Distribution Rules', () => {
  it('should assign exactly one variation to each recipient with no duplicates', () => {
    const rows = [
      { __id: 'r1', phone: '+1001', name: 'User 1' },
      { __id: 'r2', phone: '+1002', name: 'User 2' },
      { __id: 'r3', phone: '+1003', name: 'User 3' },
    ];
    const variations = [
      { id: 'v1', title: 'Var 1', content: 'Hello {{name}} - Option A' },
      { id: 'v2', title: 'Var 2', content: 'Hi {{name}} - Option B' },
    ];

    const queue = buildRecipientQueue(rows, 'phone', variations);
    expect(queue.length).toBe(3);

    // Each recipient should have exactly 1 assigned variation title without unused raw CSV or full variation objects
    queue.forEach((item) => {
      expect(['Var 1', 'Var 2']).toContain(item.variationTitle);
      expect((item as any).rowData).toBeUndefined();
      expect((item as any).assignedVariation).toBeUndefined();
      expect(item.resolvedMessage).toContain('User');
      expect(item.status).toBe('queued');
    });
  });
});

describe('Delay Control Rule Enforcement', () => {
  it('should enforce a safety minimum delay of 5 seconds', () => {
    const invalidDelay = validateAndSanitizeDelay(2);
    expect(invalidDelay.isValid).toBe(false);
    expect(invalidDelay.sanitizedSeconds).toBe(5);
    expect(invalidDelay.totalSeconds).toBe(5);

    const validFastDelay = validateAndSanitizeDelay(10);
    expect(validFastDelay.isValid).toBe(true);
    expect(validFastDelay.sanitizedSeconds).toBe(10);
    expect(validFastDelay.totalSeconds).toBe(10);

    const valid30sDelay = validateAndSanitizeDelay(30);
    expect(valid30sDelay.isValid).toBe(true);
    expect(valid30sDelay.sanitizedSeconds).toBe(30);
    expect(valid30sDelay.totalSeconds).toBe(30);

    const validMinuteDelay = validateAndSanitizeDelay(3, true); // 3 minutes
    expect(validMinuteDelay.isValid).toBe(true);
    expect(validMinuteDelay.sanitizedMinutes).toBe(3);
    expect(validMinuteDelay.totalSeconds).toBe(180);
  });
});

describe('Saved Templates Compatibility Matching', () => {
  it('should detect compatible templates based on matching CSV column names', () => {
    const csvHeaders = ['name', 'phone', 'course', 'result', 'grade'];
    const matches = findCompatibleTemplates(csvHeaders, DEFAULT_SAVED_TEMPLATES);

    const examTpl = matches.find((m) => m.template.id === 'tpl_exam_results');
    expect(examTpl?.isCompatible).toBe(true);
    expect(examTpl?.compatibilityPercentage).toBe(100);

    const billingTpl = matches.find((m) => m.template.id === 'tpl_billing_notice');
    expect(billingTpl?.isCompatible).toBe(false); // Missing invoice_id, amount
    expect(billingTpl?.missingVariables).toContain('invoice_id');
  });
});

function createMockKv(initialData: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initialData));
  const setCalls: Array<{ key: string; value: string }> = [];

  const kv: redisModule.Kv = {
    isRedis: false,
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
      setCalls.push({ key, value });
    }),
    setex: jest.fn(async () => {}),
    setnx: jest.fn(async () => true),
    del: jest.fn(async (key: string) => {
      store.delete(key);
    }),
    exists: jest.fn(async (key: string) => store.has(key)),
    hset: jest.fn(async () => {}),
    hget: jest.fn(async () => null),
    hgetall: jest.fn(async () => ({})),
    rpush: jest.fn(async () => {}),
    lpop: jest.fn(async () => null),
    lrange: jest.fn(async () => []),
    ltrim: jest.fn(async () => {}),
    llen: jest.fn(async () => 0),
    zadd: jest.fn(async () => {}),
    zrevrange: jest.fn(async () => []),
    zscore: jest.fn(async () => null),
  };

  return { kv, store, setCalls };
}

describe('Automation Runner Pagination, Legacy KV Normalization & Split KV Persistence', () => {
  beforeEach(() => {
    CsvAutomationRunner.resetInstanceForTesting();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    CsvAutomationRunner.resetInstanceForTesting();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('should normalize legacy KV records with assignedVariation.title and strip rowData', async () => {
    const legacyState = {
      status: 'running',
      currentIndex: 1,
      totalRecipients: 2,
      sentCount: 1,
      failedCount: 0,
      remainingSecondsForNext: 15,
      queue: [
        {
          id: 'q1',
          recipientId: 'row_1',
          recipientContact: '201001112221',
          rowData: { __id: 'row_1', name: 'Legacy User 1', extra: 'huge unused csv field' },
          assignedVariation: {
            id: 'v1',
            title: 'Legacy Var A',
            content: 'Hello {{name}}',
          },
          resolvedMessage: 'Hello Legacy User 1',
          status: 'sent',
          sentAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'q2',
          recipientId: 'row_2',
          recipientContact: '201001112222',
          rowData: { __id: 'row_2', name: 'Legacy User 2', extra: 'huge unused csv field' },
          assignedVariation: {
            id: 'v2',
            title: 'Legacy Var B',
            content: 'Hi {{name}}',
          },
          resolvedMessage: 'Hi Legacy User 2',
          status: 'failed',
          error: 'Gateway timeout',
        },
      ],
      logs: [],
      delaySettings: { delaySeconds: 20, delayMinutes: 0.33, customSeconds: 20 },
    };

    const { kv } = createMockKv({
      [LEGACY_KV_STATE_KEY]: JSON.stringify(legacyState),
    });
    jest.spyOn(redisModule, 'getKv').mockResolvedValue(kv);

    const runner = CsvAutomationRunner.getInstance();
    const result = await runner.getState({ filter: 'all', page: 1, pageSize: 50 });

    // Running state from before restart should be marked paused
    expect(result.state.status).toBe('paused');
    expect(result.state.remainingSecondsForNext).toBe(0);
    expect(result.state.totalRecipients).toBe(2);
    expect(result.state.sentCount).toBe(1);
    expect(result.state.failedCount).toBe(1);
    expect(result.state.queuedCount).toBe(0);
    expect(result.delaySettings.delaySeconds).toBe(20);

    expect(result.state.queue[0].variationTitle).toBe('Legacy Var A');
    expect(result.state.queue[1].variationTitle).toBe('Legacy Var B');
    result.state.queue.forEach((item) => {
      expect((item as any).rowData).toBeUndefined();
      expect((item as any).assignedVariation).toBeUndefined();
    });
  });

  it('should paginate GET /api/whatsapp/automation-runner under 50 KB for 5,000 rows and support filter & export modes', async () => {
    const queue = Array.from({ length: 5000 }, (_, i) => {
      const status = i < 1200 ? 'sent' : i < 1350 ? 'failed' : 'queued';
      return {
        id: `q_${i + 1}`,
        recipientId: `row_${i + 1}`,
        recipientContact: `2010${String(10000000 + i).slice(-8)}`,
        variationTitle: i % 2 === 0 ? 'Variation A' : 'Variation B',
        resolvedMessage: `Hello Customer #${i + 1}, your order #ORD-${i + 1} is ready for delivery.`,
        status,
        ...(status === 'sent' ? { sentAt: '2026-01-01T12:00:00.000Z' } : {}),
        ...(status === 'failed' ? { error: 'Number not on WhatsApp' } : {}),
      };
    });

    const meta = {
      status: 'paused',
      currentIndex: 1350,
      totalRecipients: 5000,
      sentCount: 1200,
      failedCount: 150,
      queuedCount: 3650,
      remainingSecondsForNext: 0,
      logs: [],
      delaySettings: { delaySeconds: 30, delayMinutes: 0.5, customSeconds: 30 },
    };

    const { kv } = createMockKv({
      [KV_META_KEY]: JSON.stringify(meta),
      [KV_QUEUE_KEY]: JSON.stringify(queue),
    });
    jest.spyOn(redisModule, 'getKv').mockResolvedValue(kv);

    // Default poll: should return at most 50 items and stay under 50 KB
    const defaultReq = new NextRequest(
      'http://localhost/api/whatsapp/automation-runner?filter=all&page=1&pageSize=50'
    );
    const defaultRes = await getAutomationRunner(defaultReq);
    const defaultBody = await defaultRes.json();
    const payloadBytes = Buffer.byteLength(JSON.stringify(defaultBody), 'utf8');

    expect(defaultBody.success).toBe(true);
    expect(defaultBody.state.queue.length).toBe(50);
    expect(defaultBody.state.totalRecipients).toBe(5000);
    expect(defaultBody.state.sentCount).toBe(1200);
    expect(defaultBody.state.failedCount).toBe(150);
    expect(defaultBody.state.queuedCount).toBe(3650);
    expect(defaultBody.pagination).toEqual({
      page: 1,
      pageSize: 50,
      totalFiltered: 5000,
      totalPages: 100,
    });
    expect(payloadBytes).toBeLessThan(50 * 1024);

    // Filtered page: failed page 2
    const failedReq = new NextRequest(
      'http://localhost/api/whatsapp/automation-runner?filter=failed&page=2&pageSize=50'
    );
    const failedRes = await getAutomationRunner(failedReq);
    const failedBody = await failedRes.json();
    expect(failedBody.state.queue.length).toBe(50);
    expect(failedBody.state.queue.every((q: any) => q.status === 'failed')).toBe(true);
    expect(failedBody.pagination).toEqual({
      page: 2,
      pageSize: 50,
      totalFiltered: 150,
      totalPages: 3,
    });

    // Export all
    const exportAllReq = new NextRequest(
      'http://localhost/api/whatsapp/automation-runner?export=all'
    );
    const exportAllRes = await getAutomationRunner(exportAllReq);
    const exportAllBody = await exportAllRes.json();
    expect(exportAllBody.state.queue.length).toBe(5000);

    // Export failed
    const exportFailedReq = new NextRequest(
      'http://localhost/api/whatsapp/automation-runner?export=failed'
    );
    const exportFailedRes = await getAutomationRunner(exportFailedReq);
    const exportFailedBody = await exportFailedRes.json();
    expect(exportFailedBody.state.queue.length).toBe(150);
    expect(exportFailedBody.state.queue.every((q: any) => q.status === 'failed')).toBe(true);

    // POST pause returns paginated first page, not all 5,000 items
    const pauseReq = new NextRequest('http://localhost/api/whatsapp/automation-runner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pause' }),
    });
    const pauseRes = await postAutomationRunner(pauseReq);
    const pauseBody = await pauseRes.json();
    expect(pauseBody.success).toBe(true);
    expect(pauseBody.state.queue.length).toBe(50);
    expect(pauseBody.state.totalRecipients).toBe(5000);
  });

  it('should write only wa:csv_automation:meta during pacing countdown ticks without rewriting wa:csv_automation:queue', async () => {
    jest.useFakeTimers();
    const { kv, setCalls } = createMockKv();
    jest.spyOn(redisModule, 'getKv').mockResolvedValue(kv);

    const runner = CsvAutomationRunner.getInstance();
    jest
      .spyOn(runner, 'dispatchSingleRecipient')
      .mockResolvedValue({ success: true });

    const queue = buildRecipientQueue(
      [
        { __id: 'r1', phone: '+201001112221', name: 'Alice' },
        { __id: 'r2', phone: '+201001112222', name: 'Bob' },
      ],
      'phone',
      [{ id: 'v1', title: 'Var 1', content: 'Hello {{name}}' }]
    );

    const startState = await runner.start(
      queue,
      { delaySeconds: 10, delayMinutes: 0.17, customSeconds: 10 },
      '20',
      false
    );
    expect(startState.status).toBe('running');

    // Flush microtasks until item 1 is sent and pacing countdown has started
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      const snap = await runner.getState();
      if (snap.state.sentCount === 1 && snap.state.remainingSecondsForNext === 10) {
        break;
      }
    }

    const callsBeforeCountdownTicks = setCalls.length;
    const queueWritesBeforeCountdown = setCalls.filter((c) => c.key === KV_QUEUE_KEY).length;

    // Advance 6 seconds into the 10-second pacing countdown (triggers the remaining=5s persist)
    await jest.advanceTimersByTimeAsync(6000);

    const countdownCalls = setCalls.slice(callsBeforeCountdownTicks);
    const countdownMetaWrites = countdownCalls.filter((c) => c.key === KV_META_KEY);
    const countdownQueueWrites = countdownCalls.filter((c) => c.key === KV_QUEUE_KEY);

    expect(countdownMetaWrites.length).toBeGreaterThanOrEqual(1);
    expect(countdownQueueWrites.length).toBe(0);
    expect(setCalls.filter((c) => c.key === KV_QUEUE_KEY).length).toBe(queueWritesBeforeCountdown);

    // Verify metadata KV payload excludes the queue array
    const parsedMeta = JSON.parse(countdownMetaWrites[0].value);
    expect(parsedMeta.queue).toBeUndefined();
    expect(parsedMeta.remainingSecondsForNext).toBe(5);

    await runner.stop();
  });
});
