import { createGuardedPoller, isAbortError } from '@/lib/polling-controller';

interface MockDocument {
  visibilityState: 'visible' | 'hidden';
  addEventListener: jest.Mock;
  removeEventListener: jest.Mock;
  emitVisibilityChange: (nextState: 'visible' | 'hidden') => void;
}

function createMockDocument(initialState: 'visible' | 'hidden' = 'visible'): MockDocument {
  const listeners = new Set<() => void>();
  const mockDoc: MockDocument = {
    visibilityState: initialState,
    addEventListener: jest.fn((event: string, listener: () => void) => {
      if (event === 'visibilitychange') {
        listeners.add(listener);
      }
    }),
    removeEventListener: jest.fn((event: string, listener: () => void) => {
      if (event === 'visibilitychange') {
        listeners.delete(listener);
      }
    }),
    emitVisibilityChange(nextState: 'visible' | 'hidden') {
      mockDoc.visibilityState = nextState;
      listeners.forEach((listener) => listener());
    },
  };
  return mockDoc;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('createGuardedPoller', () => {
  const originalDocument = (globalThis as { document?: unknown }).document;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('enforces at most one in-flight request under 15000 ms simulated latency', async () => {
    let activeRequests = 0;
    let maxConcurrent = 0;
    let totalStarted = 0;
    const resolvers: Array<() => void> = [];

    const poller = createGuardedPoller({
      intervalMs: 3000,
      immediate: true,
      task: () =>
        new Promise<void>((resolve) => {
          totalStarted += 1;
          activeRequests += 1;
          maxConcurrent = Math.max(maxConcurrent, activeRequests);
          resolvers.push(() => {
            activeRequests -= 1;
            resolve();
          });
        }),
    });

    poller.start();
    expect(totalStarted).toBe(1);
    expect(activeRequests).toBe(1);
    expect(maxConcurrent).toBe(1);

    // Simulate 15000 ms latency across five 3000 ms intervals while first request is still pending
    jest.advanceTimersByTime(15000);
    await flushMicrotasks();

    expect(totalStarted).toBe(1);
    expect(activeRequests).toBe(1);
    expect(maxConcurrent).toBe(1);

    // Settle the first request; next request should only start after the 3000 ms interval elapses
    resolvers.shift()?.();
    await flushMicrotasks();

    expect(totalStarted).toBe(1);
    expect(activeRequests).toBe(0);

    jest.advanceTimersByTime(2999);
    await flushMicrotasks();
    expect(totalStarted).toBe(1);

    jest.advanceTimersByTime(1);
    await flushMicrotasks();
    expect(totalStarted).toBe(2);
    expect(activeRequests).toBe(1);
    expect(maxConcurrent).toBe(1);

    poller.stop();
  });

  it('runs zero polls while document is hidden and resumes immediately when visible', async () => {
    const mockDoc = createMockDocument('hidden');
    (globalThis as { document?: unknown }).document = mockDoc;

    const task = jest.fn(async () => {});
    const poller = createGuardedPoller({
      intervalMs: 3000,
      immediate: true,
      task,
    });

    poller.start();
    jest.advanceTimersByTime(30000);
    await flushMicrotasks();

    expect(task).toHaveBeenCalledTimes(0);

    // Becoming visible triggers an immediate refresh
    mockDoc.emitVisibilityChange('visible');
    await flushMicrotasks();
    expect(task).toHaveBeenCalledTimes(1);

    // Hiding again pauses scheduled polls
    mockDoc.emitVisibilityChange('hidden');
    jest.advanceTimersByTime(30000);
    await flushMicrotasks();
    expect(task).toHaveBeenCalledTimes(1);

    // Returning to visible triggers an immediate refresh again
    mockDoc.emitVisibilityChange('visible');
    await flushMicrotasks();
    expect(task).toHaveBeenCalledTimes(2);

    poller.stop();
    expect(mockDoc.removeEventListener).toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function)
    );
  });

  it('aborts the in-flight AbortSignal on stop() and on tab hide without calling onError', async () => {
    const mockDoc = createMockDocument('visible');
    (globalThis as { document?: unknown }).document = mockDoc;

    const signals: AbortSignal[] = [];
    const onError = jest.fn();

    const poller = createGuardedPoller({
      intervalMs: 3000,
      immediate: true,
      onError,
      task: (signal) =>
        new Promise<void>((_, reject) => {
          signals.push(signal);
          signal.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    });

    poller.start();
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    // Hiding tab aborts the active cycle
    mockDoc.emitVisibilityChange('hidden');
    await flushMicrotasks();
    expect(signals[0].aborted).toBe(true);
    expect(onError).not.toHaveBeenCalled();

    // Returning to visible starts a new cycle with a fresh signal
    mockDoc.emitVisibilityChange('visible');
    await flushMicrotasks();
    expect(signals).toHaveLength(2);
    expect(signals[1].aborted).toBe(false);

    // Stopping aborts the active cycle and prevents future runs
    poller.stop();
    await flushMicrotasks();
    expect(signals[1].aborted).toBe(true);
    expect(onError).not.toHaveBeenCalled();

    jest.advanceTimersByTime(30000);
    await flushMicrotasks();
    expect(signals).toHaveLength(2);
  });

  it('detects AbortError correctly via isAbortError helper', () => {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    expect(isAbortError(abortErr)).toBe(true);
    expect(isAbortError({ code: 'ABORT_ERR' })).toBe(true);
    expect(isAbortError(new Error('Network failure'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});
