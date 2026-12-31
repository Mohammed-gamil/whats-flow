'use client';

import { apiFetch } from '@/lib/api-client';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Play,
  Pause,
  Clock,
  Terminal,
  Download,
  Square,
  Activity,
  RotateCcw,
  RefreshCw,
  Server,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  AutomationExecutionState,
  AutomationPagination,
  DelaySettings,
  ExecutionLog,
  MessageVariation,
  QueueFilter,
  RecipientQueueItem,
  CsvParseResult,
} from '@/types/automation';
import { buildRecipientQueue } from '@/lib/template-engine';
import { addExecutionLog, createInitialExecutionState } from '@/lib/automation-engine';
import { createGuardedPoller } from '@/lib/polling-controller';
import { DataTable } from '@/components/ui/DataTable';
import { StatusBadge, StatusBadgeVariant } from '@/components/ui/StatusBadge';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { LogFeed } from '@/components/ui/LogFeed';
import { useToast } from '@/components/ui/ToastProvider';
import { IconButton } from '@/components/ui/IconButton';

const LOG_SEVERITY_META: Record<
  ExecutionLog['type'],
  { tag: string; variant: StatusBadgeVariant }
> = {
  success: { tag: '[OK]', variant: 'success' },
  error: { tag: '[ERR]', variant: 'error' },
  warning: { tag: '[WARN]', variant: 'warning' },
  step: { tag: '[STEP]', variant: 'step' },
  info: { tag: '[INFO]', variant: 'neutral' },
};

interface AutomationMonitorSectionProps {
  parseResult: CsvParseResult | null;
  variations: MessageVariation[];
  delaySettings: DelaySettings;
}

const PAGE_SIZE = 50;

export function AutomationMonitorSection({
  parseResult,
  variations,
  delaySettings,
}: AutomationMonitorSectionProps) {
  const [executionState, setExecutionState] = useState<AutomationExecutionState>({
    status: 'idle',
    currentIndex: 0,
    totalRecipients: 0,
    sentCount: 0,
    failedCount: 0,
    queuedCount: 0,
    remainingSecondsForNext: 0,
    queue: [],
    logs: [],
  });

  const [activeFilter, setActiveFilter] = useState<QueueFilter>('all');
  const [page, setPage] = useState<number>(1);
  const [pagination, setPagination] = useState<AutomationPagination>({
    page: 1,
    pageSize: PAGE_SIZE,
    totalFiltered: 0,
    totalPages: 1,
  });
  const [retryingSingleId, setRetryingSingleId] = useState<string | null>(null);
  const [isActionLoading, setIsActionLoading] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [serverSynced, setServerSynced] = useState<boolean>(false);
  const { showError, showStatus } = useToast();

  const terminalContainerRef = useRef<HTMLDivElement>(null);
  const localQueueRef = useRef<RecipientQueueItem[]>([]);
  const requestSeqRef = useRef<number>(0);

  const recipientColumn = parseResult?.recipientColumn || 'phone';
  const rows = parseResult?.rows || [];

  // Get active delay in seconds
  const getDelaySeconds = (): number => {
    if (delaySettings.delaySeconds && delaySettings.delaySeconds > 0) {
      return delaySettings.delaySeconds;
    }
    if (delaySettings.delayMinutes && delaySettings.delayMinutes > 0) {
      return Math.round(delaySettings.delayMinutes * 60);
    }
    return 30;
  };

  const formatSeconds = (sec: number): string => {
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  };

  const applyServerSnapshot = useCallback(
    (state: AutomationExecutionState, nextPagination?: AutomationPagination) => {
      const resolvedPagination: AutomationPagination = nextPagination ||
        state.pagination || {
          page: 1,
          pageSize: PAGE_SIZE,
          totalFiltered: state.totalRecipients || state.queue.length,
          totalPages: Math.max(
            1,
            Math.ceil((state.totalRecipients || state.queue.length) / PAGE_SIZE)
          ),
        };
      setExecutionState(state);
      setPagination(resolvedPagination);
      setPage(resolvedPagination.page);
    },
    []
  );

  const applyLocalPreviewPage = useCallback(
    (fullQueue: RecipientQueueItem[], filter: QueueFilter, targetPage: number) => {
      const matched =
        filter === 'all' || filter === 'queued'
          ? fullQueue
          : [];
      const totalFiltered = matched.length;
      const totalPages = Math.max(1, Math.ceil(totalFiltered / PAGE_SIZE));
      const safePage = Math.min(Math.max(1, targetPage), totalPages);
      const startIndex = (safePage - 1) * PAGE_SIZE;
      const pageSlice = matched.slice(startIndex, startIndex + PAGE_SIZE);
      const initial = createInitialExecutionState(fullQueue);
      const nextPagination: AutomationPagination = {
        page: safePage,
        pageSize: PAGE_SIZE,
        totalFiltered,
        totalPages,
      };
      setExecutionState({
        ...initial,
        queue: pageSlice,
        pagination: nextPagination,
      });
      setPagination(nextPagination);
      setPage(safePage);
    },
    []
  );

  const fetchServerPage = useCallback(
    async (filter: QueueFilter, targetPage: number) => {
      const seq = ++requestSeqRef.current;
      const params = new URLSearchParams({
        filter,
        page: String(targetPage),
        pageSize: String(PAGE_SIZE),
      });
      const res = await fetch(`/api/whatsapp/automation-runner?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (seq !== requestSeqRef.current) return null;
      return data;
    },
    []
  );

  // Sync state from server on mount
  useEffect(() => {
    const fetchServerState = async () => {
      try {
        const data = await fetchServerPage('all', 1);
        if (!data) return;
        if (
          data.success &&
          data.state &&
          (data.state.totalRecipients > 0 || data.state.status !== 'idle')
        ) {
          applyServerSnapshot(data.state, data.pagination);
          setServerSynced(true);
        } else if (rows.length > 0) {
          const queue = buildRecipientQueue(rows, recipientColumn, variations);
          localQueueRef.current = queue;
          setServerSynced(false);
          applyLocalPreviewPage(queue, 'all', 1);
        }
      } catch (e) {
        if (rows.length > 0) {
          const queue = buildRecipientQueue(rows, recipientColumn, variations);
          localQueueRef.current = queue;
          setServerSynced(false);
          applyLocalPreviewPage(queue, 'all', 1);
        }
      }
    };

    fetchServerState();
  }, [rows.length, recipientColumn, fetchServerPage, applyServerSnapshot, applyLocalPreviewPage]);

  // Polling loop: continuously sync state from server whenever running
  useEffect(() => {
    if (executionState.status !== 'running') {
      return;
    }

    const poller = createGuardedPoller({
      intervalMs: 1200,
      immediate: false,
      task: async (signal) => {
        const params = new URLSearchParams({
          filter: activeFilter,
          page: String(page),
          pageSize: String(PAGE_SIZE),
        });
        const res = await apiFetch(`/api/whatsapp/automation-runner?${params.toString()}`, { signal });
        const data = await res.json().catch(() => ({}));
        if (!signal.aborted && data.success && data.state) {
          applyServerSnapshot(data.state, data.pagination);
        }
      },
      onError: (e) => {
        console.warn('[AutomationMonitor] polling error:', e);
      },
    });

    poller.start();

    return () => {
      poller.stop();
    };
  }, [executionState.status, activeFilter, page, fetchServerPage, applyServerSnapshot]);

  const handleFilterChange = async (nextFilter: QueueFilter) => {
    setActiveFilter(nextFilter);
    setPage(1);
    if (serverSynced) {
      try {
        const data = await fetchServerPage(nextFilter, 1);
        if (data && data.success && data.state) {
          applyServerSnapshot(data.state, data.pagination);
        }
      } catch (e) {
        console.warn('[AutomationMonitor] filter fetch error:', e);
      }
    } else if (localQueueRef.current.length > 0) {
      applyLocalPreviewPage(localQueueRef.current, nextFilter, 1);
    }
  };

  const handlePageChange = async (nextPage: number) => {
    const clampedPage = Math.min(Math.max(1, nextPage), pagination.totalPages);
    if (clampedPage === page) return;
    setPage(clampedPage);
    if (serverSynced) {
      try {
        const data = await fetchServerPage(activeFilter, clampedPage);
        if (data && data.success && data.state) {
          applyServerSnapshot(data.state, data.pagination);
        }
      } catch (e) {
        console.warn('[AutomationMonitor] page fetch error:', e);
      }
    } else if (localQueueRef.current.length > 0) {
      applyLocalPreviewPage(localQueueRef.current, activeFilter, clampedPage);
    }
  };

  // Scroll internal log terminal box when new logs arrive while running
  useEffect(() => {
    if (executionState.status === 'running' && terminalContainerRef.current) {
      terminalContainerRef.current.scrollTop = terminalContainerRef.current.scrollHeight;
    }
  }, [executionState.logs.length, executionState.status]);

  /**
   * Start bulk automation in server background.
   */
  const handleStartAutomation = async () => {
    if (rows.length === 0) {
      showError('Please upload a CSV file with valid recipient rows first.');
      return;
    }
    if (variations.every((v) => !v.content.trim())) {
      showError('Please compose at least one message variation before starting.');
      return;
    }

    const queue = buildRecipientQueue(rows, recipientColumn, variations);
    const delaySec = getDelaySeconds();
    setIsActionLoading(true);

    try {
      const res = await apiFetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'start',
          queue,
          delaySettings: {
            delaySeconds: delaySec,
            delayMinutes: Math.round((delaySec / 60) * 100) / 100,
            customSeconds: delaySec,
          },
          defaultCountryCode: '20',
          simulateTyping: true,
          filter: 'all',
          page: 1,
          pageSize: PAGE_SIZE,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        setActiveFilter('all');
        setServerSynced(true);
        applyServerSnapshot(data.state, data.pagination);
      } else {
        showError(data.error || 'Failed to start background automation');
      }
    } catch (e: any) {
      showError('Network error starting background automation: ' + (e.message || String(e)));
    } finally {
      setIsActionLoading(false);
    }
  };

  /**
   * Pause background automation.
   */
  const handlePauseAutomation = async () => {
    setIsActionLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause', filter: activeFilter, page, pageSize: PAGE_SIZE }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        applyServerSnapshot(data.state, data.pagination);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsActionLoading(false);
    }
  };

  /**
   * Resume paused background automation.
   */
  const handleResumeAutomation = async () => {
    setIsActionLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resume', filter: activeFilter, page, pageSize: PAGE_SIZE }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        applyServerSnapshot(data.state, data.pagination);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsActionLoading(false);
    }
  };

  /**
   * Stop background automation.
   */
  const handleStopAutomation = async () => {
    setIsActionLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stop', filter: activeFilter, page, pageSize: PAGE_SIZE }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        applyServerSnapshot(data.state, data.pagination);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsActionLoading(false);
    }
  };

  /**
   * Resend / Retry ALL failed recipient numbers on server.
   */
  const handleRetryFailedMessages = async () => {
    const delaySec = getDelaySeconds();
    setIsActionLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'retry-failed',
          delaySettings: {
            delaySeconds: delaySec,
            delayMinutes: Math.round((delaySec / 60) * 100) / 100,
            customSeconds: delaySec,
          },
          filter: activeFilter,
          page,
          pageSize: PAGE_SIZE,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        applyServerSnapshot(data.state, data.pagination);
      } else {
        showError(data.error || 'Failed to retry messages');
      }
    } catch (e: any) {
      showError('Error retrying failed messages: ' + (e.message || String(e)));
    } finally {
      setIsActionLoading(false);
    }
  };

  /**
   * Retry single failed recipient on server.
   */
  const handleRetrySingle = async (recipientId: string) => {
    setRetryingSingleId(recipientId);
    try {
      const res = await apiFetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'retry-single',
          recipientId,
          filter: activeFilter,
          page,
          pageSize: PAGE_SIZE,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.state) {
        applyServerSnapshot(data.state, data.pagination);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setRetryingSingleId(null);
    }
  };

  /**
   * Export full CSV report on demand across all pages.
   */
  const handleExportLog = async () => {
    if (totalCount === 0 || isExporting) return;
    setIsExporting(true);
    try {
      let items: RecipientQueueItem[] = localQueueRef.current;
      if (serverSynced) {
        const res = await fetch('/api/whatsapp/automation-runner?export=all');
        const data = await res.json().catch(() => ({}));
        if (!data.success || !data.state || !Array.isArray(data.state.queue)) {
          showError(data.error || 'Failed to export campaign report.');
          return;
        }
        items = data.state.queue;
      }

      if (items.length === 0) return;

      const csvLines = [
        'Recipient ID,Recipient Contact,Variation Assigned,Status,Sent At,Error Reason,Message Content',
      ];

      items.forEach((q) => {
        const cleanMsg = `"${q.resolvedMessage.replace(/"/g, '""')}"`;
        const cleanErr = `"${(q.error || '').replace(/"/g, '""')}"`;
        csvLines.push(
          `"${q.recipientId}","${q.recipientContact}","${q.variationTitle || ''}","${q.status}","${q.sentAt || ''}",${cleanErr},${cleanMsg}`
        );
      });

      const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `automation_report_${Date.now()}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (e) {
      console.error('[AutomationMonitor] export error:', e);
    } finally {
      setIsExporting(false);
    }
  };

  /**
   * Export only failed numbers CSV on demand across all pages.
   */
  const handleExportFailedCsv = async () => {
    if (failedCount === 0 || isExporting) {
      if (failedCount === 0) showStatus('No failed recipients to export.');
      return;
    }

    setIsExporting(true);
    try {
      let failedItems: RecipientQueueItem[] = [];
      if (serverSynced) {
        const res = await fetch('/api/whatsapp/automation-runner?export=failed');
        const data = await res.json().catch(() => ({}));
        if (!data.success || !data.state || !Array.isArray(data.state.queue)) {
          showError(data.error || 'Failed to export failed recipients.');
          return;
        }
        failedItems = data.state.queue;
      }

      if (failedItems.length === 0) {
        showStatus('No failed recipients to export.');
        return;
      }

      const csvLines = ['Recipient Contact,Error Reason,Assigned Variation,Message Content'];
      failedItems.forEach((q) => {
        const cleanMsg = `"${q.resolvedMessage.replace(/"/g, '""')}"`;
        const cleanErr = `"${(q.error || '').replace(/"/g, '""')}"`;
        csvLines.push(`"${q.recipientContact}",${cleanErr},"${q.variationTitle || ''}",${cleanMsg}`);
      });

      const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `failed_recipients_${Date.now()}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (e) {
      console.error('[AutomationMonitor] export failed CSV error:', e);
    } finally {
      setIsExporting(false);
    }
  };

  // Server-provided paginated queue slice and summary counters (no client-side full-queue scans)
  const visibleQueue = executionState.queue;
  const totalCount = executionState.totalRecipients;
  const sentCount = executionState.sentCount;
  const failedCount = executionState.failedCount;
  const queuedCount = executionState.queuedCount;

  const totalFiltered = pagination.totalFiltered;
  const totalPages = Math.max(1, pagination.totalPages);
  const pageStart = totalFiltered === 0 ? 0 : (pagination.page - 1) * pagination.pageSize + 1;
  const pageEnd = Math.min(pagination.page * pagination.pageSize, totalFiltered);

  const progressPercent =
    totalCount > 0 ? Math.round(((sentCount + failedCount) / totalCount) * 100) : 0;

  const currentDelaySec = getDelaySeconds();

  return (
    <div className="glass-panel rounded-2xl p-6 shadow-2xl space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#10b981]/15 border border-[#10b981]/30 flex items-center justify-center text-[#10b981] font-bold shadow-inner">
            <Activity className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <span>Step 5: Automation Monitor & Live Queue</span>
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-xs font-mono border font-semibold ${
                  executionState.status === 'running'
                    ? 'bg-[#10b981]/20 text-[#10b981] border-[#10b981]/40'
                    : executionState.status === 'paused'
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    : executionState.status === 'completed'
                    ? 'bg-[#f05a28]/20 text-[#ff8c5a] border-[#f05a28]/40'
                    : 'bg-[#081419] text-ink-dim border-white/10'
                }`}
              >
                Status: {executionState.status.toUpperCase()}
              </span>

              {/* Background Server Execution Badge */}
              <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[10px] font-mono flex items-center gap-1">
                <Server className="w-3 h-3 text-cyan-400" />
                <span>24/7 Server Background Job</span>
              </span>
            </div>
            <p className="text-xs text-ink-dim mt-0.5">
              Runs persistently on the server. You can safely close your browser or navigate away anytime.
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Resend to Failed Numbers button (prominent if there are failed items) */}
          {failedCount > 0 && executionState.status !== 'running' && (
            <button
              onClick={handleRetryFailedMessages}
              disabled={isActionLoading}
              className="px-4 py-2.5 text-xs font-bold rounded-xl bg-rose-500 hover:bg-rose-400 text-ink-on-brand shadow-lg shadow-rose-500/25 transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
              title="Resend messages to all failed numbers in background"
            >
              {isActionLoading ? (
                <RefreshCw className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
              )}
              <span>Resend to Failed ({failedCount})</span>
            </button>
          )}

          {executionState.status === 'idle' || executionState.status === 'completed' || executionState.status === 'stopped' ? (
            <button
              onClick={handleStartAutomation}
              disabled={isActionLoading || rows.length === 0}
              className="px-5 py-2.5 text-xs font-bold rounded-xl bg-brand-gradient hover:opacity-90 text-ink-on-brand shadow-brand-glow transition-all flex items-center gap-2 disabled:opacity-40 cursor-pointer"
            >
              {isActionLoading ? (
                <RefreshCw className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Play className="w-4 h-4 fill-current" aria-hidden="true" />
              )}
              <span>Start Background Automation</span>
            </button>
          ) : executionState.status === 'running' ? (
            <button
              onClick={handlePauseAutomation}
              disabled={isActionLoading}
              className="px-4 py-2.5 text-xs font-bold rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Pause className="w-4 h-4 fill-amber-300" />
              <span>Pause</span>
            </button>
          ) : (
            <button
              onClick={handleResumeAutomation}
              disabled={isActionLoading}
              className="px-4 py-2.5 text-xs font-bold rounded-xl bg-[#10b981] hover:bg-[#10b981]/90 text-ink-on-brand font-bold transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Resume Execution</span>
            </button>
          )}

          {executionState.status !== 'idle' && (
            <IconButton
              onClick={handleStopAutomation}
              disabled={isActionLoading}
              aria-label="Stop and reset queue"
              className="px-3.5 py-2.5 text-xs font-semibold rounded-xl bg-[#081419] hover:bg-rose-500/20 hover:text-rose-300 border border-control-rim text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
              title="Stop & Reset Queue"
            >
              <Square className="w-4 h-4" />
            </IconButton>
          )}
        </div>
      </div>

      {/* Progress Metrics Banner & Countdown Timer */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {/* Progress Bar Metric */}
        <div className="p-4 rounded-xl bg-[#081419] border border-white/10 space-y-2 col-span-1 md:col-span-2">
          <div className="flex items-center justify-between text-xs font-semibold">
            <span id="batch-progress-label" className="text-slate-200">
              Total Batch Progress:
            </span>
            <span className="font-mono text-[#10b981] font-bold">{progressPercent}%</span>
          </div>
          <ProgressBar
            value={progressPercent}
            aria-labelledby="batch-progress-label"
            aria-valuetext={`${progressPercent}% (${sentCount} sent, ${failedCount} failed of ${totalCount})`}
          />
          <div className="flex items-center justify-between text-[11px] font-mono pt-1">
            <span className="text-emerald-400 font-semibold">✓ Sent: {sentCount}</span>
            <span className={failedCount > 0 ? 'text-rose-400 font-bold' : 'text-ink-dim'}>
              ✗ Failed: {failedCount}
            </span>
            <span className="text-ink-dim">Total: {totalCount}</span>
          </div>
        </div>

        {/* Pacing Delay Countdown Display */}
        <div className="p-4 rounded-xl bg-[#081419] border border-[#f05a28]/30 flex items-center justify-between col-span-1 md:col-span-2">
          <div>
            <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-[#ff8c5a]" />
              <span>Inter-Message Countdown Timer:</span>
            </span>
            <p className="text-xs text-ink-dim mt-0.5">
              {executionState.status === 'running' && executionState.remainingSecondsForNext > 0
                ? 'Server pacing active between messages...'
                : executionState.status === 'running'
                ? 'Server dispatching message...'
                : executionState.status === 'paused'
                ? 'Server execution paused'
                : 'Waiting for next dispatch step'}
            </p>
          </div>

          <div className="text-right">
            <span className="text-2xl font-bold font-mono text-[#ff8c5a]">
              {executionState.remainingSecondsForNext > 0
                ? formatSeconds(executionState.remainingSecondsForNext)
                : `${currentDelaySec}s`}
            </span>
            <span className="block text-[10px] text-[#ff8c5a]/80 font-mono">
              Delay: {formatSeconds(currentDelaySec)}
            </span>
          </div>
        </div>
      </div>

      {/* Recipient Queue Table & Terminal Log 2-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recipient Queue Table Column */}
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            {/* Filter Tabs */}
            <div className="flex items-center gap-1 p-1 bg-[#081419] border border-control-rim rounded-xl text-xs font-mono">
              <button
                type="button"
                onClick={() => handleFilterChange('all')}
                className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                  activeFilter === 'all'
                    ? 'bg-brand-gradient text-ink-on-brand font-bold shadow-sm'
                    : 'text-ink-dim hover:text-white'
                }`}
              >
                All ({totalCount})
              </button>
              <button
                type="button"
                onClick={() => handleFilterChange('sent')}
                className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                  activeFilter === 'sent'
                    ? 'bg-emerald-500 text-ink-on-brand font-bold shadow-sm'
                    : 'text-ink-dim hover:text-emerald-400'
                }`}
              >
                Sent ({sentCount})
              </button>
              <button
                type="button"
                onClick={() => handleFilterChange('failed')}
                className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                  activeFilter === 'failed'
                    ? 'bg-rose-500 text-ink-on-brand font-bold shadow-sm'
                    : failedCount > 0
                    ? 'text-rose-400 font-bold hover:text-rose-300'
                    : 'text-ink-dim hover:text-rose-400'
                }`}
              >
                Failed ({failedCount})
              </button>
              <button
                type="button"
                onClick={() => handleFilterChange('queued')}
                className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                  activeFilter === 'queued'
                    ? 'bg-cyan-500 text-ink-on-brand font-bold shadow-sm'
                    : 'text-ink-dim hover:text-cyan-400'
                }`}
              >
                Queued ({queuedCount})
              </button>
            </div>

            {/* Export Actions */}
            <div className="flex items-center gap-2">
              {failedCount > 0 && (
                <button
                  onClick={handleExportFailedCsv}
                  disabled={isExporting}
                  className="text-xs text-rose-400 hover:text-rose-300 flex items-center gap-1 font-medium bg-rose-500/10 px-2 py-1 rounded-lg border border-rose-500/40 cursor-pointer disabled:opacity-50"
                  title="Export only failed recipients as CSV"
                >
                  <Download className="w-3 h-3" />
                  <span>Export Failed</span>
                </button>
              )}

              {totalCount > 0 && (
                <button
                  onClick={handleExportLog}
                  disabled={isExporting}
                  className="text-xs text-[#ff8c5a] hover:text-white flex items-center gap-1 font-medium bg-white/5 px-2 py-1 rounded-lg border border-control-rim cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3 h-3" />
                  <span>Export CSV</span>
                </button>
              )}
            </div>
          </div>

          {/* Queue List Table */}
          <div className="overflow-hidden rounded-xl border border-white/10 bg-[#081419] flex flex-col">
            <div className="max-h-[350px] overflow-y-auto scrollbar-thin">
              {visibleQueue.length === 0 ? (
                <div className="p-8 text-center text-xs text-ink-dim font-mono">
                  {activeFilter === 'all'
                    ? 'No items in execution queue. Upload a CSV file above to populate.'
                    : `No ${activeFilter} recipients in current queue.`}
                </div>
              ) : (
                <DataTable<RecipientQueueItem>
                  caption={`Automation recipient execution queue (${visibleQueue.length} shown)`}
                  data={visibleQueue}
                  getRowKey={(item) => item.id}
                  getRowClassName={(item) => {
                    const isCurrent =
                      executionState.status === 'running' &&
                      (executionState.currentItemId
                        ? executionState.currentItemId === item.id
                        : item.status === 'sending');
                    return `transition-colors ${
                      isCurrent ? 'bg-[#f05a28]/15 font-bold' : 'hover:bg-white/5'
                    }`;
                  }}
                  theadClassName="bg-[#0d2530] text-white/60 sticky top-0 border-b border-white/10"
                  tbodyClassName="divide-y divide-white/5 text-slate-300"
                  columns={[
                    {
                      key: 'target',
                      header: 'Target',
                      headerClassName: 'p-2.5',
                      cellClassName: 'p-2.5',
                      isRowHeader: true,
                      render: (item) => (
                        <>
                          <span className="text-white block font-medium">
                            {item.recipientContact}
                          </span>
                          <span className="text-[10px] text-ink-dim block max-w-[140px] truncate">
                            {item.imageUrl ? '📷 ' : ''}
                            {item.resolvedMessage}
                          </span>
                          {item.error && (
                            <span className="text-[10px] text-rose-400 block max-w-[180px] truncate mt-0.5">
                              ⚠️ {item.error}
                            </span>
                          )}
                        </>
                      ),
                    },
                    {
                      key: 'variation',
                      header: 'Variation',
                      headerClassName: 'p-2.5',
                      cellClassName: 'p-2.5',
                      render: (item) => (
                        <span className="px-2 py-0.5 rounded bg-[#0d2530] text-slate-200 text-[10px] border border-white/10">
                          {item.variationTitle}
                        </span>
                      ),
                    },
                    {
                      key: 'status',
                      header: 'Status / Action',
                      headerClassName: 'p-2.5 text-right',
                      cellClassName: 'p-2.5 text-right',
                      render: (item) => {
                        const isRetrying = retryingSingleId === item.id;
                        return (
                          <div className="flex items-center justify-end gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] uppercase font-bold border ${
                                item.status === 'sent'
                                  ? 'bg-[#10b981]/20 text-[#10b981] border-[#10b981]/40'
                                  : item.status === 'sending'
                                  ? 'bg-[#f05a28]/20 text-[#ff8c5a] border-[#f05a28]/40 animate-pulse motion-reduce:animate-none'
                                  : item.status === 'failed'
                                  ? 'bg-rose-500/20 text-rose-400 border-rose-500/40'
                                  : 'bg-[#0d2530] text-ink-dim border-white/10'
                              }`}
                            >
                              {item.status}
                            </span>

                            {/* Individual Retry button on failed rows */}
                            {item.status === 'failed' && executionState.status !== 'running' && (
                              <button
                                type="button"
                                onClick={() => handleRetrySingle(item.id)}
                                disabled={isRetrying}
                                className="p-1 rounded bg-rose-500/20 hover:bg-rose-500/40 text-rose-300 border border-rose-500/30 text-[10px] transition-all cursor-pointer flex items-center gap-0.5"
                                title="Resend message to this number now"
                              >
                                {isRetrying ? (
                                  <RefreshCw className="w-3 h-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                                ) : (
                                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                )}
                                <span>Retry</span>
                              </button>
                            )}
                          </div>
                        );
                      },
                    },
                  ]}
                />
              )}
            </div>

            {/* Pagination Footer */}
            {totalFiltered > 0 && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-[#0d2530] border-t border-white/10 text-[11px] font-mono text-white/60">
                <span>
                  Showing {pageStart}–{pageEnd} of {totalFiltered}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handlePageChange(page - 1)}
                    disabled={page <= 1}
                    className="px-2 py-1 rounded-lg bg-[#081419] border border-white/10 text-white/80 hover:text-white hover:border-white/25 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1 transition-colors"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Previous</span>
                  </button>
                  <span className="text-white/70">
                    Page {pagination.page} / {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => handlePageChange(page + 1)}
                    disabled={page >= totalPages}
                    className="px-2 py-1 rounded-lg bg-[#081419] border border-white/10 text-white/80 hover:text-white hover:border-white/25 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1 transition-colors"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Real-time Execution Terminal Logs Column */}
        <div className="space-y-3 bg-[#081419] p-4 rounded-xl border border-white/10 font-mono flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-white/10 pb-2">
            <span
              id="execution-log-heading"
              className="text-xs font-semibold text-slate-200 flex items-center gap-1.5"
            >
              <Terminal className="w-4 h-4 text-[#06b6d4]" aria-hidden="true" />
              <span>Server-Side Execution Log Terminal</span>
            </span>
            <span className="text-[10px] text-ink-dim">
              {executionState.logs.length} Event(s) Recorded
            </span>
          </div>

          <LogFeed
            ref={terminalContainerRef}
            aria-labelledby="execution-log-heading"
            className="h-[300px]"
          >
            {executionState.logs.length === 0 ? (
              <div className="text-ink-dim italic">Waiting for automation execution events...</div>
            ) : (
              executionState.logs.map((log) => {
                const timeStr = new Date(log.timestamp).toLocaleTimeString();
                const severity = LOG_SEVERITY_META[log.type] ?? LOG_SEVERITY_META.info;
                return (
                  <div key={log.id} className="flex items-start gap-2">
                    <span className="text-ink-dim text-[10px] shrink-0 font-mono">
                      [{timeStr}]
                    </span>
                    <StatusBadge
                      variant={severity.variant}
                      label={severity.tag}
                      size="xs"
                      className="shrink-0"
                    />
                    <span
                      className={`break-all ${
                        log.type === 'success'
                          ? 'text-[#10b981]'
                          : log.type === 'error'
                          ? 'text-rose-400 font-bold'
                          : log.type === 'warning'
                          ? 'text-amber-300'
                          : log.type === 'step'
                          ? 'text-[#06b6d4]'
                          : 'text-slate-300'
                      }`}
                    >
                      {log.message}
                    </span>
                  </div>
                );
              })
            )}
          </LogFeed>
        </div>
      </div>
    </div>
  );
}
