import {
  CsvAutomationRunner,
  KV_ITEM_STATUS_KEY,
  KV_LEGACY_STATE_KEY,
  KV_META_KEY,
  KV_QUEUE_KEY,
} from '@/services/csv-automation-runner';
import { Kv, MemoryKv } from '@/lib/redis';
import { AutomationExecutionState, RecipientQueueItem } from '@/types/automation';

let activeKv: Kv;

jest.mock('@/lib/redis', () => {
  const actual = jest.requireActual('@/lib/redis');
  return {
    ...actual,
    getKv: jest.fn(async () => activeKv),
  };
});

function createRecipient(index: number): RecipientQueueItem {
  return {
    id: `queue_${index + 1}`,
    recipientId: `row_${index + 1}`,
    recipientContact: `+20100000${String(index).padStart(4, '0')}`,
    rowData: {
      __id: `row_${index + 1}`,
      name: `Customer ${index + 1}`,
      phone: `+20100000${String(index).padStart(4, '0')}`,
      notes: 'Sample CSV metadata payload for realistic row sizing',
    },
    assignedVariation: {
      id: `var_${(index % 3) + 1}`,
      title: `Variation ${(index % 3) + 1}`,
      content: 'Hello {{name}}, here is your campaign update!',
    },
    resolvedMessage: `Hello Customer ${index + 1}, here is your campaign update!`,
    status: 'queued',
  };
}

function createQueue(count: number): RecipientQueueItem[] {
  return Array.from({ length: count }, (_, idx) => createRecipient(idx));
}

async function flushAsync(ticks: number = 25): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

interface RecordedSetCall {
  key: string;
  value: string;
  bytes: number;
}

interface RecordedHsetCall {
  key: string;
  field: string;
  value: string;
  bytes: number;
}

function createSpyKv(base: MemoryKv = new MemoryKv()) {
  const setCalls: RecordedSetCall[] = [];
  const hsetCalls: RecordedHsetCall[] = [];
  const delCalls: string[] = [];

  const kv: Kv = {
    isRedis: false,
    get: jest.fn((key: string) => base.get(key)),
    set: jest.fn(async (key: string, value: string) => {
      setCalls.push({ key, value, bytes: Buffer.byteLength(value, 'utf8') });
      return base.set(key, value);
    }),
    setex: jest.fn((key: string, ttl: number, value: string) => base.setex(key, ttl, value)),
    setnx: jest.fn((key: string, value: string, ttl?: number) => base.setnx(key, value, ttl)),
    del: jest.fn(async (key: string) => {
      delCalls.push(key);
      return base.del(key);
    }),
    exists: jest.fn((key: string) => base.exists(key)),
    hset: jest.fn(async (key: string, field: string, value: string) => {
      hsetCalls.push({ key, field, value, bytes: Buffer.byteLength(value, 'utf8') });
      return base.hset(key, field, value);
    }),
    hget: jest.fn((key: string, field: string) => base.hget(key, field)),
    hgetall: jest.fn((key: string) => base.hgetall(key)),
    rpush: jest.fn((key: string, value: string) => base.rpush(key, value)),
    lpop: jest.fn((key: string) => base.lpop(key)),
    lrange: jest.fn((key: string, start: number, stop: number) => base.lrange(key, start, stop)),
    ltrim: jest.fn((key: string, start: number, stop: number) => base.ltrim(key, start, stop)),
    llen: jest.fn((key: string) => base.llen(key)),
    zadd: jest.fn((key: string, score: number, member: string) => base.zadd(key, score, member)),
    zrevrange: jest.fn((key: string, start: number, stop: number) =>
      base.zrevrange(key, start, stop)
    ),
    zscore: jest.fn((key: string, member: string) => base.zscore(key, member)),
  };

  return { kv, base, setCalls, hsetCalls, delCalls };
}

describe('CsvAutomationRunner split KV persistence and recovery', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    CsvAutomationRunner.resetInstanceForTesting();
    activeKv = new MemoryKv();
  });

  afterEach(() => {
    const runner = CsvAutomationRunner.getInstance();
    runner.stop().catch(() => {});
    CsvAutomationRunner.resetInstanceForTesting();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('writes wa:csv_automation:queue once on start and performs zero full-queue writes during dispatch and pacing countdowns', async () => {
    const spy = createSpyKv();
    activeKv = spy.kv;

    const runner = CsvAutomationRunner.getInstance();
    jest
      .spyOn(runner, 'dispatchSingleRecipient')
      .mockResolvedValue({ success: true });

    const queue = createQueue(3);
    await runner.start(queue, { delaySeconds: 12 }, '20', false);

    // Advance through 2 pacing delays of 12s each (which previously wrote every 5s + start + 0)
    await flushAsync();
    for (let s = 0; s < 30; s++) {
      jest.advanceTimersByTime(1000);
      await flushAsync();
    }

    const { state } = await runner.getState();
    expect(state.status).toBe('completed');
    expect(state.sentCount).toBe(3);
    expect(state.failedCount).toBe(0);
    expect(state.queue.every((q) => q.status === 'sent' && typeof q.sentAt === 'string')).toBe(
      true
    );

    // Queue snapshot written exactly once at start
    const queueSetCalls = spy.setCalls.filter((c) => c.key === KV_QUEUE_KEY);
    expect(queueSetCalls).toHaveLength(1);

    // Legacy monolithic key is never written
    expect(spy.setCalls.filter((c) => c.key === KV_LEGACY_STATE_KEY)).toHaveLength(0);

    // item_status hash cleared before starting campaign
    expect(spy.delCalls).toContain(KV_ITEM_STATUS_KEY);

    // Meta writes: 1 (start) + 2*3 (sending + sent per recipient) + 1 (completed) = 8
    // Zero writes during pacing delay start or 5s countdown ticks!
    const metaSetCalls = spy.setCalls.filter((c) => c.key === KV_META_KEY);
    expect(metaSetCalls).toHaveLength(8);

    // Per-recipient hset writes: 2 per recipient (sending + sent) = 6
    const itemHsetCalls = spy.hsetCalls.filter((c) => c.key === KV_ITEM_STATUS_KEY);
    expect(itemHsetCalls).toHaveLength(6);

    // Verify meta payload never embeds the queue array
    for (const call of metaSetCalls) {
      const parsed = JSON.parse(call.value);
      expect(parsed.queue).toBeUndefined();
    }
  });

  it('recovers exact pre-restart state after mid-campaign reset, pauses runner, resets countdown, and recomputes diverged counts', async () => {
    const baseKv = new MemoryKv();
    activeKv = baseKv;

    const runner1 = CsvAutomationRunner.getInstance();
    let callCount = 0;
    jest.spyOn(runner1, 'dispatchSingleRecipient').mockImplementation(async (item) => {
      callCount += 1;
      if (callCount === 2) {
        return { success: false, error: 'Gateway timeout' };
      }
      return { success: true };
    });

    const queue = createQueue(4);
    await runner1.start(queue, { delaySeconds: 10 }, '20', false);
    await flushAsync();

    // Item 0 sent, now in 10s pacing delay
    expect((await runner1.getState()).state.queue[0].status).toBe('sent');
    expect((await runner1.getState()).state.remainingSecondsForNext).toBe(10);

    // Advance 10s so item 1 dispatches and fails, entering next pacing delay
    for (let s = 0; s < 10; s++) {
      jest.advanceTimersByTime(1000);
      await flushAsync();
    }

    const preRestartState = (await runner1.getState()).state;
    expect(preRestartState.status).toBe('running');
    expect(preRestartState.queue[0].status).toBe('sent');
    expect(preRestartState.queue[0].sentAt).toBeDefined();
    expect(preRestartState.queue[1].status).toBe('failed');
    expect(preRestartState.queue[1].error).toBe('Gateway timeout');
    expect(preRestartState.queue[2].status).toBe('queued');
    expect(preRestartState.queue[3].status).toBe('queued');

    // Simulate abrupt server restart: stop timers without persisting stopped state by resetting instance
    // First snapshot the KV contents before stopping runner1's background timer
    const kvSnapshotMeta = await baseKv.get(KV_META_KEY);
    const kvSnapshotQueue = await baseKv.get(KV_QUEUE_KEY);
    const kvSnapshotStatuses = await baseKv.hgetall(KV_ITEM_STATUS_KEY);

    await runner1.stop();
    CsvAutomationRunner.resetInstanceForTesting();

    // Restore pre-crash KV snapshot into a fresh MemoryKv, intentionally corrupting sentCount/failedCount in meta
    const restartedKv = new MemoryKv();
    const parsedMeta = JSON.parse(kvSnapshotMeta!);
    parsedMeta.sentCount = 999;
    parsedMeta.failedCount = 888;
    parsedMeta.remainingSecondsForNext = 7;
    await restartedKv.set(KV_META_KEY, JSON.stringify(parsedMeta));
    await restartedKv.set(KV_QUEUE_KEY, kvSnapshotQueue!);
    for (const [field, val] of Object.entries(kvSnapshotStatuses)) {
      await restartedKv.hset(KV_ITEM_STATUS_KEY, field, val);
    }
    activeKv = restartedKv;

    // Fresh runner instance loads from KV
    const runner2 = CsvAutomationRunner.getInstance();
    const { state: recovered, delaySettings } = await runner2.getState();

    expect(recovered.status).toBe('paused');
    expect(recovered.remainingSecondsForNext).toBe(0);
    expect(recovered.sentCount).toBe(1);
    expect(recovered.failedCount).toBe(1);
    expect(recovered.totalRecipients).toBe(4);
    expect(delaySettings.delaySeconds).toBe(10);

    expect(recovered.queue[0].status).toBe('sent');
    expect(recovered.queue[0].sentAt).toBe(preRestartState.queue[0].sentAt);
    expect(recovered.queue[1].status).toBe('failed');
    expect(recovered.queue[1].error).toBe('Gateway timeout');
    expect(recovered.queue[2].status).toBe('queued');
    expect(recovered.queue[3].status).toBe('queued');

    // Resuming after recovery only sends the remaining queued items (items 2 and 3)
    const dispatchedIds: string[] = [];
    jest.spyOn(runner2, 'dispatchSingleRecipient').mockImplementation(async (item) => {
      dispatchedIds.push(item.id);
      return { success: true };
    });

    await runner2.resume();
    await flushAsync();
    for (let s = 0; s < 15; s++) {
      jest.advanceTimersByTime(1000);
      await flushAsync();
    }

    expect(dispatchedIds).toEqual(['queue_3', 'queue_4']);
    const finalState = (await runner2.getState()).state;
    expect(finalState.status).toBe('completed');
    expect(finalState.sentCount).toBe(3);
    expect(finalState.failedCount).toBe(1);
  });

  it('supports pause, resume, stop, retryFailed, and retrySingle without rewriting wa:csv_automation:queue', async () => {
    const spy = createSpyKv();
    activeKv = spy.kv;

    const runner = CsvAutomationRunner.getInstance();
    let failIds = new Set(['queue_2', 'queue_3']);
    jest.spyOn(runner, 'dispatchSingleRecipient').mockImplementation(async (item) => {
      if (failIds.has(item.id)) {
        return { success: false, error: `Failed for ${item.id}` };
      }
      return { success: true };
    });

    await runner.start(createQueue(3), { delaySeconds: 5 }, '20', false);
    await flushAsync();

    // Pause during delay after item 0
    const pausedState = await runner.pause();
    expect(pausedState.status).toBe('paused');
    expect(pausedState.remainingSecondsForNext).toBe(0);

    // Resume and let remaining items finish (items 1 and 2 fail)
    await runner.resume();
    await flushAsync();
    for (let s = 0; s < 10; s++) {
      jest.advanceTimersByTime(1000);
      await flushAsync();
    }

    let current = (await runner.getState()).state;
    expect(current.status).toBe('completed');
    expect(current.sentCount).toBe(1);
    expect(current.failedCount).toBe(2);

    // retrySingle on queue_2 succeeds
    failIds.delete('queue_2');
    const retrySingleRes = await runner.retrySingle('queue_2');
    expect(retrySingleRes.success).toBe(true);
    expect(retrySingleRes.state.queue[1].status).toBe('sent');
    expect(retrySingleRes.state.queue[1].error).toBeUndefined();
    expect(retrySingleRes.state.sentCount).toBe(2);
    expect(retrySingleRes.state.failedCount).toBe(1);

    // retryFailed only resets queue_3 (failed) to queued, then dispatches it
    const hsetCountBeforeRetryFailed = spy.hsetCalls.length;
    failIds.delete('queue_3');
    await runner.retryFailed({ delaySeconds: 5 });
    await flushAsync();

    // Verify retryFailed reset only queue_3 in item_status before dispatch
    const postRetryHsets = spy.hsetCalls.slice(hsetCountBeforeRetryFailed);
    expect(postRetryHsets[0].field).toBe('queue_3');
    expect(JSON.parse(postRetryHsets[0].value)).toEqual({ status: 'queued' });
    expect(postRetryHsets.every((c) => c.field === 'queue_3')).toBe(true);

    current = (await runner.getState()).state;
    expect(current.status).toBe('completed');
    expect(current.queue[2].status).toBe('sent');

    // Stop transitions status to stopped
    const stopped = await runner.stop();
    expect(stopped.status).toBe('stopped');

    // Across the entire lifecycle (start, pause, resume, retrySingle, retryFailed, stop), queue was written ONLY ONCE
    expect(spy.setCalls.filter((c) => c.key === KV_QUEUE_KEY)).toHaveLength(1);
  });

  it('hydrates legacy wa:csv_automation:state read-only when wa:csv_automation:meta does not exist', async () => {
    const spy = createSpyKv();
    const legacyQueue = createQueue(2);
    legacyQueue[0].status = 'sent';
    legacyQueue[0].sentAt = '2026-01-01T00:00:00.000Z';

    const legacyPayload: AutomationExecutionState & { delaySettings: { delaySeconds: number } } = {
      status: 'running',
      currentIndex: 1,
      totalRecipients: 2,
      sentCount: 1,
      failedCount: 0,
      remainingSecondsForNext: 18,
      queue: legacyQueue,
      logs: [
        {
          id: 'legacy_log_1',
          timestamp: '2026-01-01T00:00:00.000Z',
          type: 'success',
          message: 'Legacy sent',
        },
      ],
      startedAt: '2026-01-01T00:00:00.000Z',
      delaySettings: { delaySeconds: 25 },
    };

    await spy.base.set(KV_LEGACY_STATE_KEY, JSON.stringify(legacyPayload));
    activeKv = spy.kv;

    const runner = CsvAutomationRunner.getInstance();
    const { state, delaySettings } = await runner.getState();

    expect(state.status).toBe('paused');
    expect(state.remainingSecondsForNext).toBe(0);
    expect(state.sentCount).toBe(1);
    expect(state.queue).toHaveLength(2);
    expect(state.queue[0].status).toBe('sent');
    expect(state.queue[1].status).toBe('queued');
    expect(delaySettings.delaySeconds).toBe(25);

    // Fallback is strictly read-only during loadStateFromKv
    expect(spy.setCalls).toHaveLength(0);
    expect(spy.hsetCalls).toHaveLength(0);
    expect(spy.delCalls).toHaveLength(0);
  });

  it('MemoryKv stores hashes in native Maps with O(1) hset/hget and accurate hgetall/del/exists', async () => {
    const kv = new MemoryKv();
    const stringifySpy = jest.spyOn(JSON, 'stringify');
    const parseSpy = jest.spyOn(JSON, 'parse');

    expect(await kv.exists('test:hash')).toBe(false);
    expect(await kv.hget('test:hash', 'f1')).toBeNull();
    expect(await kv.hgetall('test:hash')).toEqual({});

    for (let i = 0; i < 500; i++) {
      await kv.hset('test:hash', `field_${i}`, `val_${i}`);
    }

    // Zero JSON.stringify / JSON.parse calls inside MemoryKv hash operations
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(parseSpy).not.toHaveBeenCalled();

    expect(await kv.exists('test:hash')).toBe(true);
    expect(await kv.hget('test:hash', 'field_0')).toBe('val_0');
    expect(await kv.hget('test:hash', 'field_499')).toBe('val_499');

    const all = await kv.hgetall('test:hash');
    expect(Object.keys(all)).toHaveLength(500);
    expect(all.field_250).toBe('val_250');

    // Mutating returned object does not corrupt internal map
    all.field_250 = 'mutated';
    expect(await kv.hget('test:hash', 'field_250')).toBe('val_250');

    await kv.del('test:hash');
    expect(await kv.exists('test:hash')).toBe(false);
    expect(await kv.hgetall('test:hash')).toEqual({});
  });

  it('keeps per-recipient KV write bytes O(1) and independent of queue length N', async () => {
    async function measurePerRecipientBytes(queueSize: number): Promise<number> {
      CsvAutomationRunner.resetInstanceForTesting();
      const spy = createSpyKv();
      activeKv = spy.kv;

      const runner = CsvAutomationRunner.getInstance();
      jest.spyOn(runner, 'dispatchSingleRecipient').mockResolvedValue({ success: true });

      const queue = createQueue(queueSize);
      await runner.start(queue, { delaySeconds: 5 }, '20', false);
      await flushAsync();

      // Dispatch 5 recipients (enough to measure steady-state per-recipient write size)
      for (let step = 0; step < 4; step++) {
        for (let s = 0; s < 5; s++) {
          jest.advanceTimersByTime(1000);
          await flushAsync();
        }
      }

      await runner.stop();

      // Sum non-queue writes (meta + item_status) after initial start snapshot
      const metaBytesAfterStart = spy.setCalls
        .filter((c) => c.key === KV_META_KEY)
        .slice(1) // exclude start snapshot
        .reduce((acc, c) => acc + c.bytes, 0);
      const hsetBytes = spy.hsetCalls.reduce((acc, c) => acc + c.bytes, 0);

      // Verify queue was still only written once
      expect(spy.setCalls.filter((c) => c.key === KV_QUEUE_KEY)).toHaveLength(1);

      return (metaBytesAfterStart + hsetBytes) / 5;
    }

    const bytesAt20 = await measurePerRecipientBytes(20);
    const bytesAt1000 = await measurePerRecipientBytes(1000);

    // Per-recipient bytes at N=1000 should be virtually identical to N=20 (within 1.5x, not 50x)
    expect(bytesAt1000).toBeLessThan(bytesAt20 * 1.5);
  });
});
