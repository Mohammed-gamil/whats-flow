'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  Pause,
  Clock,
  Terminal,
  Download,
  Square,
  Activity,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Filter,
  RefreshCw,
  Server,
  Cloud,
  Check,
  CalendarClock,
  Ban,
  Bookmark,
  FolderOpen,
  Trash2,
} from 'lucide-react';
import {
  AutomationExecutionState,
  DelaySettings,
  ExecutionLog,
  MessageVariation,
  RecipientQueueItem,
  CsvParseResult,
  SavedCampaignSummary,
} from '@/types/automation';
import { buildRecipientQueue } from '@/lib/template-engine';
import { addExecutionLog, createInitialExecutionState } from '@/lib/automation-engine';
import { QuartPixelAccent } from '@/components/ui/MotionPrimitives';
import { useToast } from '@/components/ui/ToastProvider';
import type { VariationInsightItem } from './CampaignRightRail';

interface AutomationMonitorSectionProps {
  parseResult: CsvParseResult | null;
  variations: MessageVariation[];
  delaySettings: DelaySettings;
  selectedSessionId?: string;
  selectedSessionIds?: string[];
  defaultCountryCode?: string;
  scheduledAt?: string;
  campaignName?: string;
  onStateChange?: (state: AutomationExecutionState) => void;
  onInsightsChange?: (variationStats: VariationInsightItem[], bestTimeLabel: string | null) => void;
}

type QueueFilter = 'all' | 'sent' | 'failed' | 'skipped_dnc' | 'queued';

export function AutomationMonitorSection({
  parseResult,
  variations,
  delaySettings,
  selectedSessionId = '',
  selectedSessionIds = [],
  defaultCountryCode = '20',
  scheduledAt = '',
  campaignName,
  onStateChange,
  onInsightsChange,
}: AutomationMonitorSectionProps) {
  const { showError, showStatus } = useToast();
  const [executionState, setExecutionState] = useState<AutomationExecutionState>({
    status: 'idle',
    currentIndex: 0,
    totalRecipients: 0,
    sentCount: 0,
    failedCount: 0,
    remainingSecondsForNext: 0,
    queue: [],
    logs: [],
  });

  const [activeFilter, setActiveFilter] = useState<QueueFilter>('all');
  const [retryingSingleId, setRetryingSingleId] = useState<string | null>(null);
  const [isActionLoading, setIsActionLoading] = useState<boolean>(false);
  const [serverSynced, setServerSynced] = useState<boolean>(false);
  const [savedCampaigns, setSavedCampaigns] = useState<SavedCampaignSummary[]>([]);
  const [showSavedCampaigns, setShowSavedCampaigns] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [variationStats, setVariationStats] = useState<Array<{
    variationId: string;
    variationTitle: string;
    sentCount: number;
    repliedCount: number;
    replyRatePct: number;
  }>>([]);
  const [bestTimeLabel, setBestTimeLabel] = useState<string | null>(null);

  const terminalContainerRef = useRef<HTMLDivElement>(null);
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const recipientColumn = parseResult?.recipientColumn || 'phone';
  const rows = parseResult?.rows || [];

  // Get active min/max delay in seconds
  const getMinDelaySeconds = (): number => {
    if (delaySettings.minDelaySeconds && delaySettings.minDelaySeconds >= 5) {
      return delaySettings.minDelaySeconds;
    }
    if (delaySettings.delaySeconds && delaySettings.delaySeconds >= 5) {
      return delaySettings.delaySeconds;
    }
    if (delaySettings.delayMinutes && delaySettings.delayMinutes > 0) {
      return Math.max(5, Math.round(delaySettings.delayMinutes * 60));
    }
    return 30;
  };

  const getMaxDelaySeconds = (): number => {
    const min = getMinDelaySeconds();
    if (delaySettings.maxDelaySeconds && delaySettings.maxDelaySeconds >= min) {
      return delaySettings.maxDelaySeconds;
    }
    return min;
  };

  const getDelaySeconds = (): number => getMinDelaySeconds();

  const formatSeconds = (sec: number): string => {
    const rounded = Math.round(sec);
    if (rounded < 60) return `${rounded}s`;
    const m = Math.floor(rounded / 60);
    const s = rounded % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  };

  // Sync state from server on mount
  useEffect(() => {
    const fetchServerState = async () => {
      try {
        const res = await fetch('/api/whatsapp/automation-runner', { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (Array.isArray(data.savedCampaigns)) {
          setSavedCampaigns(data.savedCampaigns);
        }
        if (data.success && data.state && data.state.queue && data.state.queue.length > 0) {
          setExecutionState(data.state);
          setServerSynced(true);
        } else if (rows.length > 0) {
          const queue = buildRecipientQueue(rows, recipientColumn, variations, defaultCountryCode);
          const initial = createInitialExecutionState(queue);
          setExecutionState(initial);
        }
      } catch (e) {
        if (rows.length > 0) {
          const queue = buildRecipientQueue(rows, recipientColumn, variations, defaultCountryCode);
          setExecutionState(createInitialExecutionState(queue));
        }
      }
    };

    fetchServerState();
  }, [rows.length, recipientColumn, defaultCountryCode]);

  // Polling loop: continuously sync state from server whenever running or scheduled
  useEffect(() => {
    if (executionState.status === 'running' || executionState.status === 'scheduled') {
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);

      pollIntervalRef.current = setInterval(async () => {
        try {
          const res = await fetch('/api/whatsapp/automation-runner', { cache: 'no-store' });
          const data = await res.json().catch(() => ({}));
          if (data.success && data.state) {
            setExecutionState(data.state);
          }
          if (Array.isArray(data.savedCampaigns)) {
            setSavedCampaigns(data.savedCampaigns);
          }
        } catch (e) {
          console.warn('[AutomationMonitor] polling error:', e);
        }
      }, 1200);
    } else {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    }

    return () => {
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    };
  }, [executionState.status]);

  // Fetch variation A/B reply stats & Best Time to Send insights
  useEffect(() => {
    let active = true;
    const fetchInsights = async () => {
      try {
        const q = executionState.campaignId
          ? `?campaignId=${encodeURIComponent(executionState.campaignId)}`
          : '';
        const res = await fetch(`/api/whatsapp/insights${q}`, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!active || !res.ok || !data.success) return;
        const nextVars: VariationInsightItem[] = Array.isArray(data.variationStats?.variations)
          ? data.variationStats.variations
          : [];
        const nextBest: string | null =
          data.bestTimeToSend?.hasEnoughData && data.bestTimeToSend?.peakWindowLabel
            ? data.bestTimeToSend.peakWindowLabel
            : null;
        setVariationStats(nextVars);
        if (nextBest) setBestTimeLabel(nextBest);
        onInsightsChange?.(nextVars, nextBest);
      } catch {
        // non-fatal insights load failure
      }
    };
    void fetchInsights();
    return () => {
      active = false;
    };
  }, [executionState.campaignId, executionState.sentCount, executionState.status, onInsightsChange]);

  useEffect(() => {
    onStateChange?.(executionState);
  }, [executionState, onStateChange]);

  // Smooth 500ms client countdown ticker synced to server nextSendAt deadline
  useEffect(() => {
    if (executionState.status !== 'running' && executionState.status !== 'scheduled') {
      return;
    }
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => clearInterval(id);
  }, [executionState.status, executionState.nextSendAt]);

  // Keep newest log visible at top (CsvAutomationRunner prepends newest logs at index 0)
  const latestLogId = executionState.logs[0]?.id;
  useEffect(() => {
    if (
      (executionState.status === 'running' || executionState.status === 'scheduled') &&
      terminalContainerRef.current
    ) {
      terminalContainerRef.current.scrollTop = 0;
    }
  }, [latestLogId, executionState.logs.length, executionState.status]);

  /**
   * Start bulk automation in server background (or schedule for scheduledAt).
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

    const queue = buildRecipientQueue(rows, recipientColumn, variations, defaultCountryCode);
    const minDelaySec = getMinDelaySeconds();
    const maxDelaySec = getMaxDelaySeconds();
    const batchPauseEvery = delaySettings.batchPauseEvery ?? 0;
    const batchPauseMinutes = delaySettings.batchPauseMinutes ?? 0;
    const scheduledIso = scheduledAt ? new Date(scheduledAt).toISOString() : undefined;

    setIsActionLoading(true);

    try {
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'start',
          queue,
          campaignName: campaignName || parseResult?.filename || undefined,
          sessionId: selectedSessionId || undefined,
          sessionIds: selectedSessionIds.length > 0 ? selectedSessionIds : undefined,
          scheduledAt: scheduledIso,
          minDelaySeconds: minDelaySec,
          maxDelaySeconds: maxDelaySec,
          batchPauseEvery,
          batchPauseMinutes,
          delaySettings: {
            delaySeconds: minDelaySec,
            delayMinutes: Math.round((minDelaySec / 60) * 100) / 100,
            customSeconds: minDelaySec,
            minDelaySeconds: minDelaySec,
            maxDelaySeconds: maxDelaySec,
            batchPauseEvery,
            batchPauseMinutes,
          },
          defaultCountryCode: defaultCountryCode || '20',
          simulateTyping: delaySettings.simulateTyping !== false,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (Array.isArray(data.savedCampaigns)) {
        setSavedCampaigns(data.savedCampaigns);
      }
      if (data.success && data.state) {
        setExecutionState(data.state);
      } else {
        showError(data.error || 'Failed to start background automation');
      }
    } catch (e: any) {
      showError('Network error starting background automation: ' + (e.message || String(e)));
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleSaveCurrentCampaign = async () => {
    if (executionState.queue.length === 0) return;
    setIsActionLoading(true);
    try {
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save-campaign',
          name: executionState.campaignName || campaignName || parseResult?.filename,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.state) setExecutionState(data.state);
      if (Array.isArray(data.savedCampaigns)) setSavedCampaigns(data.savedCampaigns);
      setShowSavedCampaigns(true);
    } catch (e) {
      console.error('Save campaign error:', e);
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleRestoreSavedCampaign = async (savedId: string) => {
    setIsActionLoading(true);
    try {
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore-campaign', savedId }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        setExecutionState(data.state);
      } else {
        showError(data.error || 'Failed to restore saved campaign');
      }
      if (Array.isArray(data.savedCampaigns)) setSavedCampaigns(data.savedCampaigns);
    } catch (e: any) {
      showError('Network error restoring campaign: ' + (e.message || String(e)));
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleDeleteSavedCampaign = async (savedId: string) => {
    setIsActionLoading(true);
    try {
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete-campaign', savedId }),
      });
      const data = await res.json().catch(() => ({}));
      if (Array.isArray(data.savedCampaigns)) setSavedCampaigns(data.savedCampaigns);
    } catch (e) {
      console.error('Delete saved campaign error:', e);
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
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause' }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        setExecutionState(data.state);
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
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resume' }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        setExecutionState(data.state);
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
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stop' }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        setExecutionState(data.state);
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
    const minDelaySec = getMinDelaySeconds();
    const maxDelaySec = getMaxDelaySeconds();
    const batchPauseEvery = delaySettings.batchPauseEvery ?? 0;
    const batchPauseMinutes = delaySettings.batchPauseMinutes ?? 0;
    setIsActionLoading(true);
    try {
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'retry-failed',
          minDelaySeconds: minDelaySec,
          maxDelaySeconds: maxDelaySec,
          batchPauseEvery,
          batchPauseMinutes,
          delaySettings: {
            delaySeconds: minDelaySec,
            delayMinutes: Math.round((minDelaySec / 60) * 100) / 100,
            customSeconds: minDelaySec,
            minDelaySeconds: minDelaySec,
            maxDelaySeconds: maxDelaySec,
            batchPauseEvery,
            batchPauseMinutes,
          },
          simulateTyping: delaySettings.simulateTyping !== false,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        setExecutionState(data.state);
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
      const res = await fetch('/api/whatsapp/automation-runner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retry-single', recipientId }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && data.state) {
        setExecutionState(data.state);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setRetryingSingleId(null);
    }
  };

  /**
   * Export full Delivery Report CSV (uses server ?format=csv when available, or builds from current queue).
   */
  const handleExportDeliveryReportCsv = async () => {
    void fetch('/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'csv_report_export' }),
    }).catch(() => {});
    try {
      const serverRes = await fetch('/api/whatsapp/automation-runner?format=csv', {
        cache: 'no-store',
      });
      const contentType = serverRes.headers.get('content-type') || '';
      if (serverRes.ok && contentType.includes('text/csv')) {
        const csvText = await serverRes.text();
        if (csvText.trim()) {
          const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.setAttribute('download', `delivery_report_${Date.now()}.csv`);
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          URL.revokeObjectURL(url);
          return;
        }
      }
    } catch {
      // Fallback to client queue export below
    }

    if (executionState.queue.length === 0) return;
    const csvLines = [
      'Recipient ID,Recipient Contact,Variation Assigned,Status,Sent At,Error Code,Error Reason,Message Content',
    ];

    executionState.queue.forEach((q) => {
      const cleanMsg = `"${q.resolvedMessage.replace(/"/g, '""')}"`;
      const cleanErr = `"${(q.error || '').replace(/"/g, '""')}"`;
      const cleanCode = `"${(q.errorCode || '').replace(/"/g, '""')}"`;
      csvLines.push(
        `"${q.recipientId}","${q.recipientContact}","${q.assignedVariation.title}","${q.status}","${q.sentAt || ''}",${cleanCode},${cleanErr},${cleanMsg}`
      );
    });

    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `delivery_report_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  /**
   * Export only failed numbers CSV.
   */
  const handleExportFailedCsv = () => {
    const failedItems = executionState.queue.filter((q) => q.status === 'failed');
    if (failedItems.length === 0) {
      showStatus('No failed recipients to export.');
      return;
    }

    const csvLines = ['Recipient Contact,Error Reason,Assigned Variation,Message Content'];
    failedItems.forEach((q) => {
      const cleanMsg = `"${q.resolvedMessage.replace(/"/g, '""')}"`;
      const cleanErr = `"${(q.error || '').replace(/"/g, '""')}"`;
      csvLines.push(`"${q.recipientContact}",${cleanErr},"${q.assignedVariation.title}",${cleanMsg}`);
    });

    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `failed_recipients_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Filtered queue items
  const filteredQueue = executionState.queue.filter((item) => {
    if (activeFilter === 'sent') return item.status === 'sent';
    if (activeFilter === 'failed') return item.status === 'failed';
    if (activeFilter === 'skipped_dnc') return item.status === 'skipped_dnc' || item.status === 'skipped';
    if (activeFilter === 'queued') return item.status === 'queued' || item.status === 'sending';
    return true;
  });

  const totalCount = executionState.totalRecipients || executionState.queue.length;
  const sentCount = executionState.queue.filter((q) => q.status === 'sent').length;
  const failedCount = executionState.queue.filter((q) => q.status === 'failed').length;
  const skippedDncCount = executionState.queue.filter(
    (q) => q.status === 'skipped_dnc' || q.status === 'skipped'
  ).length;
  const queuedCount = executionState.queue.filter((q) => q.status === 'queued' || q.status === 'sending').length;

  const progressPercent =
    totalCount > 0 ? Math.round(((sentCount + failedCount + skippedDncCount) / totalCount) * 100) : 0;

  const minDelaySec = getMinDelaySeconds();
  const maxDelaySec = getMaxDelaySeconds();
  const nextDeadlineMs = executionState.nextSendAt
    ? Date.parse(executionState.nextSendAt)
    : executionState.status === 'scheduled' && executionState.scheduledAt
    ? Date.parse(executionState.scheduledAt)
    : NaN;
  const isActiveCountdown =
    (executionState.status === 'running' || executionState.status === 'scheduled') &&
    ((!isNaN(nextDeadlineMs) && nextDeadlineMs > nowMs) || executionState.remainingSecondsForNext > 0);
  const liveRemainingSec = isActiveCountdown
    ? !isNaN(nextDeadlineMs)
      ? Math.max(0, Math.ceil((nextDeadlineMs - nowMs) / 1000))
      : Math.max(0, executionState.remainingSecondsForNext)
    : 0;
  const actualDelaySec = executionState.actualDelaySeconds || 0;
  const delayProgressPct =
    isActiveCountdown && actualDelaySec > 0
      ? Math.min(100, Math.max(0, Math.round(((actualDelaySec - liveRemainingSec) / actualDelaySec) * 100)))
      : 0;

  return (
    <div className="wa-card p-5 md:p-6 space-y-5">
      {/* Primary Action Footer Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--wa-border)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="quart-step-badge">05</span>
            <span className="quart-eyebrow">LAUNCH &amp; EXECUTION</span>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] border font-mono font-semibold tabular-nums ${
                executionState.status === 'running' || executionState.status === 'completed'
                  ? 'wa-alert-mint'
                  : executionState.status === 'paused'
                  ? 'wa-alert-warn'
                  : 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border-[var(--wa-border-strong)]'
              }`}
            >
              {executionState.status.toUpperCase()}
            </span>
          </div>
          <p className="text-xs text-[var(--wa-ink-muted)]">
            Runs persistently in background even if you switch tabs.
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {failedCount > 0 && executionState.status !== 'running' && (
            <button
              onClick={handleRetryFailedMessages}
              disabled={isActionLoading}
              className="px-4 py-2 text-xs font-semibold rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50"
              title="Resend messages to all failed numbers in background"
            >
              {isActionLoading ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <RotateCcw className="w-4 h-4" />
              )}
              <span className="tabular-nums">Retry failed ({failedCount})</span>
            </button>
          )}

          {executionState.status === 'idle' || executionState.status === 'completed' || executionState.status === 'stopped' ? (
            <button
              onClick={handleStartAutomation}
              disabled={isActionLoading || rows.length === 0}
              className="px-6 py-2.5 text-xs wa-pill-primary flex items-center gap-2.5 disabled:opacity-40 cursor-pointer"
            >
              {isActionLoading ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : scheduledAt ? (
                <CalendarClock className="w-4 h-4" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>{scheduledAt ? 'Schedule Campaign' : 'Start Campaign'}</span>
              <QuartPixelAccent />
            </button>
          ) : executionState.status === 'running' || executionState.status === 'scheduled' ? (
            <button
              onClick={handlePauseAutomation}
              disabled={isActionLoading}
              className="px-4 py-2 text-xs rounded-full wa-alert-warn font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Pause className="w-4 h-4 fill-current" />
              <span>{executionState.status === 'scheduled' ? 'Pause schedule' : 'Pause'}</span>
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                onClick={handleResumeAutomation}
                disabled={isActionLoading}
                className="px-5 py-2 text-xs wa-pill-primary flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>Resume</span>
                <QuartPixelAccent />
              </button>
              {rows.length > 0 &&
                parseResult?.filename &&
                parseResult.filename !== executionState.campaignName && (
                  <button
                    onClick={handleStartAutomation}
                    disabled={isActionLoading}
                    className="px-4 py-2 text-xs wa-pill-secondary flex items-center gap-2 cursor-pointer disabled:opacity-50"
                    title="Auto-save current paused progress and start the newly loaded file"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Start new file</span>
                  </button>
                )}
            </div>
          )}

          {executionState.status !== 'idle' && (
            <button
              onClick={handleStopAutomation}
              disabled={isActionLoading}
              className="p-2.5 text-xs wa-pill-secondary hover:border-[#DC2626] hover:text-[#991B1B] cursor-pointer disabled:opacity-50"
              title="Stop & Reset Queue"
            >
              <Square className="w-4 h-4" />
            </button>
          )}

          {executionState.queue.length > 0 && executionState.status !== 'idle' && (
            <button
              onClick={handleSaveCurrentCampaign}
              disabled={isActionLoading}
              className="px-3.5 py-2 text-xs wa-pill-secondary flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              title="Save current campaign progress so you can switch to another Excel/CSV and resume later"
            >
              <Bookmark className="w-3.5 h-3.5 text-[#008069]" />
              <span>Save Draft</span>
            </button>
          )}

          {savedCampaigns.length > 0 && (
            <button
              onClick={() => setShowSavedCampaigns((prev) => !prev)}
              className="px-3.5 py-2 text-xs wa-pill-secondary flex items-center gap-1.5 cursor-pointer"
              title="View and resume previously saved campaigns"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[#008069]" />
              <span className="tabular-nums">Drafts ({savedCampaigns.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* Saved Campaigns Drawer */}
      {showSavedCampaigns && savedCampaigns.length > 0 && (
        <div className="p-4 wa-card-soft space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h3 className="text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-[#008069]" />
              <span>Saved campaign progress ({savedCampaigns.length})</span>
            </h3>
            <span className="text-[11px] text-[var(--wa-ink-muted)]">
              Auto-saved whenever you start a new file
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-60 overflow-y-auto pr-1">
            {savedCampaigns.map((camp) => (
              <div
                key={camp.id}
                className="p-3 rounded-xl bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[var(--wa-ink)] truncate">{camp.name}</div>
                  <div className="text-[11px] text-[var(--wa-ink-muted)] mt-0.5 flex items-center gap-2 flex-wrap">
                    <span className="text-[#008069] font-medium">{camp.sentCount}/{camp.totalRecipients} sent</span>
                    {camp.queuedCount > 0 && <span>{camp.queuedCount} left</span>}
                    {camp.failedCount > 0 && <span className="text-[#991B1B] font-medium">{camp.failedCount} failed</span>}
                    <span>• {new Date(camp.updatedAt).toLocaleString()}</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleRestoreSavedCampaign(camp.id)}
                    disabled={isActionLoading}
                    className="px-3 py-1 text-[11px] wa-pill-primary cursor-pointer disabled:opacity-40"
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSavedCampaign(camp.id)}
                    disabled={isActionLoading}
                    className="p-1.5 rounded-full hover:bg-[#FEF2F2] text-[var(--wa-ink-muted)] hover:text-[#991B1B] transition-colors cursor-pointer disabled:opacity-40"
                    title="Delete saved snapshot"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Scheduled Campaign Banner */}
      {(executionState.status === 'scheduled' || executionState.scheduledAt) && (
        <div className="p-3.5 rounded-2xl wa-alert-mint text-xs flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <CalendarClock className="w-4 h-4 shrink-0 text-[#008069]" />
            <span>
              <strong>Scheduled Campaign:</strong>{' '}
              {executionState.scheduledAt
                ? `Set to launch at ${new Date(executionState.scheduledAt).toLocaleString()}`
                : 'Waiting for scheduled launch time'}
              {executionState.sessionId ? ` • Session: ${executionState.sessionId}` : ''}
            </span>
          </div>
          <span className="px-2.5 py-0.5 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] text-[10px] font-semibold uppercase">
            {executionState.status}
          </span>
        </div>
      )}

      {/* Progress Metrics Banner & Countdown Timer */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="p-4 wa-card-soft space-y-2.5 col-span-1 md:col-span-2">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--wa-ink)]">
            <span>Batch progress</span>
            <span className="font-mono text-[#008069] dark:text-[#25D366]">{progressPercent}%</span>
          </div>
          <div className="w-full h-2.5 bg-[var(--wa-border)]/60 border border-[var(--wa-border-strong)] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#25D366] rounded-full transition-all duration-500"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-xs pt-1 flex-wrap gap-2">
            <span className="text-[#008069] dark:text-[#25D366] font-semibold">Sent: {sentCount}</span>
            <span className={failedCount > 0 ? 'text-[#991B1B] font-semibold' : 'text-[var(--wa-ink-muted)]'}>
              Failed: {failedCount}
            </span>
            <span className={skippedDncCount > 0 ? 'text-[#92400E] font-semibold' : 'text-[var(--wa-ink-muted)]'}>
              Skipped DNC: {skippedDncCount}
            </span>
            <span className="text-[var(--wa-ink-muted)]">Total: {totalCount}</span>
          </div>
        </div>

        {/* Pacing Delay Countdown Display */}
        <div className="p-4 wa-card-soft flex flex-col justify-between gap-2 col-span-1 md:col-span-2">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-[#008069]" />
                <span>Inter-message countdown</span>
              </span>
              <p className="text-xs text-[var(--wa-ink-muted)] mt-0.5">
                {executionState.status === 'scheduled' && executionState.scheduledAt
                  ? `Scheduled for ${new Date(executionState.scheduledAt).toLocaleTimeString()}...`
                  : executionState.status === 'running' && liveRemainingSec > 0
                  ? executionState.delayKind === 'batch_cooldown'
                    ? `Batch cool-down active (${formatSeconds(actualDelaySec || liveRemainingSec)} pause)...`
                    : `Randomized jitter wait (${formatSeconds(actualDelaySec || liveRemainingSec)} selected)...`
                  : executionState.status === 'running'
                  ? 'Dispatching message...'
                  : executionState.status === 'paused'
                  ? 'Paused'
                  : 'Ready to start'}
              </p>
            </div>

            <div className="text-right">
              <span className="text-2xl font-normal font-mono text-[var(--wa-ink)]">
                {liveRemainingSec > 0
                  ? formatSeconds(liveRemainingSec)
                  : executionState.status === 'running'
                  ? 'Sending...'
                  : minDelaySec === maxDelaySec
                  ? formatSeconds(minDelaySec)
                  : `${minDelaySec}–${maxDelaySec}s`}
              </span>
              <span className="block text-[11px] text-[var(--wa-ink-muted)]">
                {actualDelaySec > 0 && liveRemainingSec > 0
                  ? `Actual wait: ${formatSeconds(actualDelaySec)} • Range: ${minDelaySec}–${maxDelaySec}s`
                  : `Jitter: ${minDelaySec === maxDelaySec ? formatSeconds(minDelaySec) : `${minDelaySec}s–${maxDelaySec}s`}`}
              </span>
            </div>
          </div>
          {isActiveCountdown && actualDelaySec > 0 && (
            <div className="w-full h-1.5 bg-[var(--wa-border)]/60 border border-[var(--wa-border-strong)] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#00a884] rounded-full transition-all duration-300"
                style={{ width: `${delayProgressPct}%` }}
              />
            </div>
          )}
        </div>
      </div>

      {/* A/B Variation Reply Tracker & Best Time to Send Insights */}
      {(variationStats.length > 0 || bestTimeLabel) && (
        <div className="p-4 wa-card-soft space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-[#008069]" />
              <span>Variation A/B Reply Tracker</span>
            </span>
            {bestTimeLabel && (
              <span className="px-2.5 py-0.5 rounded-full wa-alert-mint text-[11px] font-medium inline-flex items-center gap-1">
                <Clock className="w-3 h-3 text-[#008069]" />
                <span>Best time to send: <strong>{bestTimeLabel}</strong></span>
              </span>
            )}
          </div>
          {variationStats.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {(() => {
                const topRate = Math.max(...variationStats.map((v) => v.replyRatePct));
                return variationStats.map((v) => {
                  const isTop = v.repliedCount > 0 && v.replyRatePct === topRate;
                  return (
                    <div
                      key={v.variationId}
                      className={`px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                        isTop
                          ? 'wa-alert-mint'
                          : 'bg-[var(--wa-panel)] border-[var(--wa-border-strong)] text-[var(--wa-ink)]'
                      }`}
                    >
                      <span className="truncate font-medium">{v.variationTitle}</span>
                      <span className="font-mono font-semibold shrink-0">
                        {v.replyRatePct}% ({v.repliedCount}/{v.sentCount})
                      </span>
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </div>
      )}

      {/* Recipient Queue Table & Terminal Log Stack */}
      <div className="space-y-5">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-1 p-1 bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-xl text-xs flex-wrap">
              <button
                type="button"
                onClick={() => setActiveFilter('all')}
                className={`px-3 py-1 rounded-lg whitespace-nowrap transition-colors cursor-pointer ${
                  activeFilter === 'all'
                    ? 'bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] font-semibold'
                    : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                }`}
              >
                All ({totalCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveFilter('sent')}
                className={`px-3 py-1 rounded-lg whitespace-nowrap transition-colors cursor-pointer ${
                  activeFilter === 'sent'
                    ? 'bg-[#008069] text-white font-semibold'
                    : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                }`}
              >
                Sent ({sentCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveFilter('failed')}
                className={`px-3 py-1 rounded-lg whitespace-nowrap transition-colors cursor-pointer ${
                  activeFilter === 'failed'
                    ? 'bg-[#DC2626] text-white font-semibold'
                    : failedCount > 0
                    ? 'text-[#991B1B] dark:text-[#FECDD3] font-semibold hover:bg-[var(--wa-hover)]'
                    : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                }`}
              >
                Failed ({failedCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveFilter('skipped_dnc')}
                className={`px-3 py-1 rounded-lg whitespace-nowrap transition-colors cursor-pointer ${
                  activeFilter === 'skipped_dnc'
                    ? 'bg-[#D97706] text-white font-semibold'
                    : skippedDncCount > 0
                    ? 'text-[#92400E] dark:text-[#FDE68A] font-semibold hover:bg-[var(--wa-hover)]'
                    : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                }`}
              >
                DNC ({skippedDncCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveFilter('queued')}
                className={`px-3 py-1 rounded-lg whitespace-nowrap transition-colors cursor-pointer ${
                  activeFilter === 'queued'
                    ? 'bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] font-semibold'
                    : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                }`}
              >
                Queued ({queuedCount})
              </button>
            </div>

            {/* Export Actions */}
            <div className="flex items-center gap-2 shrink-0">
              {failedCount > 0 && (
                <button
                  onClick={handleExportFailedCsv}
                  className="text-xs wa-alert-error flex items-center gap-1.5 font-semibold px-3 py-1.5 rounded-full whitespace-nowrap shrink-0 cursor-pointer"
                  title="Export only failed recipients as CSV"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Export Failed</span>
                </button>
              )}

              {executionState.queue.length > 0 && (
                <button
                  onClick={handleExportDeliveryReportCsv}
                  className="text-xs wa-pill-secondary flex items-center gap-1.5 px-3.5 py-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  title="Export full delivery status report CSV"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Export Delivery Report CSV</span>
                </button>
              )}
            </div>
          </div>

          {/* Queue List Table */}
          <div className="rounded-xl border border-[var(--wa-border-strong)] bg-[var(--wa-panel)] max-h-[340px] overflow-auto scrollbar-thin">
            {filteredQueue.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--wa-ink-muted)] font-mono">
                {activeFilter === 'all'
                  ? 'No items in execution queue. Upload a CSV file above to populate.'
                  : `No ${activeFilter} recipients in current queue.`}
              </div>
            ) : (
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-[var(--wa-rail)] text-[var(--wa-ink)] sticky top-0 border-b border-[var(--wa-border-strong)]">
                  <tr>
                    <th className="p-2.5 font-semibold">Target</th>
                    <th className="p-2.5 font-semibold">Variation</th>
                    <th className="p-2.5 text-right font-semibold">Status / Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--wa-border)] text-[var(--wa-ink)]">
                  {filteredQueue.map((item) => {
                    const isCurrent =
                      executionState.queue[executionState.currentIndex]?.id === item.id &&
                      executionState.status === 'running';
                    const isRetrying = retryingSingleId === item.id;

                    return (
                      <tr
                        key={item.id}
                        className={`transition-colors ${
                          isCurrent ? 'bg-[#25D366]/15 font-semibold' : 'hover:bg-[var(--wa-hover)]'
                        }`}
                      >
                        <td className="p-2.5">
                          <span className="text-[var(--wa-ink)] block font-semibold">
                            {item.recipientContact}
                          </span>
                          <span className="text-[10px] text-[var(--wa-ink-muted)] block max-w-[140px] truncate">
                            {item.imageUrl ? '📷 ' : ''}
                            {item.resolvedMessage}
                          </span>
                          {item.messageId && (
                            <span className="text-[9px] text-[#008069] dark:text-[#25D366] block font-mono truncate mt-0.5" title={`Message ID: ${item.messageId}`}>
                              ID: {item.messageId}
                            </span>
                          )}
                          {item.error && (
                            <span className="text-[10px] text-[#991B1B] dark:text-[#FECDD3] block max-w-[180px] truncate mt-0.5">
                              ⚠️ {item.error}
                            </span>
                          )}
                        </td>

                        <td className="p-2.5">
                          <span className="px-2 py-0.5 rounded bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] text-[10px] border border-[var(--wa-border-strong)]">
                            {item.assignedVariation.title}
                          </span>
                        </td>

                        <td className="p-2.5 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] uppercase font-bold border ${
                                item.status === 'sent'
                                  ? 'wa-alert-mint'
                                  : item.status === 'sending'
                                  ? 'wa-alert-mint animate-pulse'
                                  : item.status === 'failed'
                                  ? 'wa-alert-error'
                                  : item.status === 'skipped_dnc' || item.status === 'skipped'
                                  ? 'wa-alert-warn'
                                  : 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)]'
                              }`}
                            >
                              {item.status === 'skipped_dnc' ? 'SKIPPED (DNC)' : item.status}
                            </span>

                            {/* Individual Retry button on failed rows */}
                            {item.status === 'failed' && executionState.status !== 'running' && (
                              <button
                                onClick={() => handleRetrySingle(item.id)}
                                disabled={isRetrying}
                                className="p-1 rounded wa-alert-error text-[10px] font-semibold transition-all cursor-pointer flex items-center gap-0.5"
                                title="Resend message to this number now"
                              >
                                {isRetrying ? (
                                  <RefreshCw className="w-3 h-3 animate-spin" />
                                ) : (
                                  <RotateCcw className="w-3 h-3" />
                                )}
                                <span>Retry</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Real-time Execution Terminal Logs Column */}
        <div className="space-y-3 bg-[var(--wa-panel-alt)] p-4 rounded-xl border border-[var(--wa-border-strong)] font-mono flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-[var(--wa-border)] pb-2">
            <span className="text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-1.5">
              <Terminal className="w-4 h-4 text-[#1D63FF]" />
              <span>Server-Side Execution Log Terminal</span>
            </span>
            <span className="text-[10px] text-[var(--wa-ink-muted)] tabular-nums">
              {executionState.logs.length} Event(s) Recorded
            </span>
          </div>

          <div
            ref={terminalContainerRef}
            className="bg-[var(--wa-input-bg)] p-3 rounded-lg border border-[var(--wa-border)] h-[210px] overflow-y-auto space-y-1.5 text-[11px] leading-relaxed scrollbar-thin"
          >
            {executionState.logs.length === 0 ? (
              <div className="text-[var(--wa-ink-muted)] italic">Waiting for automation execution events...</div>
            ) : (
              executionState.logs.map((log) => {
                const timeStr = new Date(log.timestamp).toLocaleTimeString();
                return (
                  <div key={log.id} className="flex items-start gap-2">
                    <span className="text-[var(--wa-ink-muted)] text-[10px] shrink-0 font-mono tabular-nums">
                      [{timeStr}]
                    </span>
                    <span
                      className={`break-all ${
                        log.type === 'success'
                          ? 'text-[#008069] dark:text-[#25D366] font-medium'
                          : log.type === 'error'
                          ? 'text-[#991B1B] dark:text-[#FECDD3] font-bold'
                          : log.type === 'warning'
                          ? 'text-[#92400E] dark:text-[#FDE68A] font-medium'
                          : log.type === 'step'
                          ? 'text-[#1D63FF] dark:text-[#60A5FA] font-medium'
                          : 'text-[var(--wa-ink)]'
                      }`}
                    >
                      {log.message}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
