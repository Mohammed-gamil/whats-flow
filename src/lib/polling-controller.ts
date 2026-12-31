export interface GuardedPollerOptions {
  /** Delay in milliseconds after a cycle settles before starting the next cycle. */
  intervalMs: number;
  /** Async or sync polling task receiving an AbortSignal for the current cycle. */
  task: (signal: AbortSignal) => Promise<void> | void;
  /** Whether to run the first cycle immediately on start() when visible. Defaults to true. */
  immediate?: boolean;
  /** Optional error callback invoked for non-abort errors thrown by task. */
  onError?: (error: unknown) => void;
}

export interface GuardedPoller {
  start: () => void;
  stop: () => void;
  triggerNow: () => void;
  isRunning: () => boolean;
}

/**
 * Returns true if the given error represents an AbortError (e.g., from AbortController.abort()).
 */
export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { name?: unknown; code?: unknown };
  return err.name === 'AbortError' || err.code === 'ABORT_ERR';
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * Creates a guarded polling controller that:
 * - Guarantees at most one in-flight execution at a time via sequential setTimeout scheduling
 * - Creates a fresh AbortController per cycle and aborts it on stop() or tab hide
 * - Pauses polling when document.visibilityState === 'hidden' and refreshes immediately on return
 * - Safely guards document access for SSR and Node test environments
 */
export function createGuardedPoller(options: GuardedPollerOptions): GuardedPoller {
  const { intervalMs, task, immediate = true, onError } = options;

  let active = false;
  let inFlight = false;
  let pendingImmediateAfterSettle = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let visibilityListenerAttached = false;

  const clearScheduledTimer = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const abortInFlight = () => {
    if (controller !== null) {
      const current = controller;
      controller = null;
      current.abort();
    }
  };

  const scheduleNext = () => {
    if (!active || inFlight || isDocumentHidden()) {
      return;
    }
    clearScheduledTimer();
    timerId = setTimeout(() => {
      timerId = null;
      void runCycle();
    }, intervalMs);
  };

  const runCycle = async () => {
    if (!active || inFlight || isDocumentHidden()) {
      return;
    }

    clearScheduledTimer();
    inFlight = true;
    const cycleController = new AbortController();
    controller = cycleController;

    try {
      await task(cycleController.signal);
    } catch (error) {
      if (!isAbortError(error) && !cycleController.signal.aborted) {
        onError?.(error);
      }
    } finally {
      if (controller === cycleController) {
        controller = null;
      }
      inFlight = false;

      if (active && !isDocumentHidden()) {
        if (pendingImmediateAfterSettle) {
          pendingImmediateAfterSettle = false;
          void runCycle();
        } else {
          scheduleNext();
        }
      } else {
        pendingImmediateAfterSettle = false;
      }
    }
  };

  const handleVisibilityChange = () => {
    if (!active) {
      return;
    }

    if (isDocumentHidden()) {
      pendingImmediateAfterSettle = false;
      clearScheduledTimer();
      abortInFlight();
    } else {
      clearScheduledTimer();
      if (inFlight) {
        pendingImmediateAfterSettle = true;
      } else {
        void runCycle();
      }
    }
  };

  const attachVisibilityListener = () => {
    if (typeof document !== 'undefined' && !visibilityListenerAttached) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      visibilityListenerAttached = true;
    }
  };

  const detachVisibilityListener = () => {
    if (typeof document !== 'undefined' && visibilityListenerAttached) {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      visibilityListenerAttached = false;
    }
  };

  return {
    start() {
      if (active) {
        return;
      }
      active = true;
      attachVisibilityListener();

      if (!isDocumentHidden()) {
        if (immediate) {
          void runCycle();
        } else {
          scheduleNext();
        }
      }
    },

    stop() {
      if (!active) {
        return;
      }
      active = false;
      pendingImmediateAfterSettle = false;
      clearScheduledTimer();
      abortInFlight();
      detachVisibilityListener();
    },

    triggerNow() {
      if (!active || isDocumentHidden()) {
        return;
      }
      if (inFlight) {
        pendingImmediateAfterSettle = true;
        return;
      }
      clearScheduledTimer();
      void runCycle();
    },

    isRunning() {
      return active;
    },
  };
}
