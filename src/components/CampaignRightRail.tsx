'use client';

import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Shuffle,
  Clock,
  TrendingUp,
} from 'lucide-react';
import {
  AutomationExecutionState,
  CsvRow,
  DelaySettings,
  MessageVariation,
} from '@/types/automation';
import { detectTextDirection, resolvePreviewTextWithSpintax } from '@/lib/bidi';
import {
  formatVariationConditionsSummary,
  getVariationConditions,
  rowMatchesVariationConditions,
} from '@/lib/template-engine';
import { SPRING_PRIMARY } from '@/components/ui/MotionPrimitives';

export interface VariationInsightItem {
  variationId: string;
  variationTitle: string;
  sentCount: number;
  repliedCount: number;
  replyRatePct: number;
}

interface CampaignRightRailProps {
  activeVariation: MessageVariation | undefined;
  rows: CsvRow[];
  recipientColumn: string;
  previewRowIndex: number;
  onChangePreviewRowIndex: (idx: number) => void;
  spinSeed: number;
  onShuffleSpintax: () => void;
  directionOverride?: 'auto' | 'rtl' | 'ltr';
  executionState: AutomationExecutionState;
  delaySettings: DelaySettings;
  variationStats: VariationInsightItem[];
  bestTimeLabel: string | null;
  gatewayStatus: 'connected' | 'reconnecting' | 'disconnected';
}

export function CampaignRightRail({
  activeVariation,
  rows,
  recipientColumn,
  previewRowIndex,
  onChangePreviewRowIndex,
  spinSeed,
  onShuffleSpintax,
  directionOverride = 'auto',
  executionState,
  delaySettings,
  variationStats,
  bestTimeLabel,
  gatewayStatus,
}: CampaignRightRailProps) {
  const prefersReduced = useReducedMotion();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (executionState.status !== 'running' && executionState.status !== 'scheduled') return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(id);
  }, [executionState.status, executionState.nextSendAt]);

  const hasActiveRules = getVariationConditions(activeVariation).length > 0;
  const matchingRowIndices = React.useMemo(() => {
    if (!hasActiveRules) return rows.map((_, i) => i);
    const matches: number[] = [];
    rows.forEach((r, i) => {
      if (rowMatchesVariationConditions(r, activeVariation)) {
        matches.push(i);
      }
    });
    return matches;
  }, [rows, activeVariation, hasActiveRules]);

  const noMatchingRows = hasActiveRules && rows.length > 0 && matchingRowIndices.length === 0;
  const activeMatchPos = matchingRowIndices.indexOf(previewRowIndex);
  const safeMatchPos =
    matchingRowIndices.length > 0
      ? activeMatchPos >= 0
        ? activeMatchPos
        : Math.min(previewRowIndex, matchingRowIndices.length - 1)
      : 0;
  const safeRowIndex =
    matchingRowIndices.length > 0 ? matchingRowIndices[safeMatchPos] : 0;
  const previewRow = noMatchingRows ? null : rows[safeRowIndex] || null;
  const previewPhone = previewRow ? String(previewRow[recipientColumn] || '').trim() : '';
  const previewName = noMatchingRows
    ? 'No matching contact'
    : previewRow?.name ||
      previewRow?.Name ||
      previewRow?.['Agency Name'] ||
      previewRow?.company ||
      previewRow?.Company ||
      previewPhone ||
      'Sample Contact';

  const resolvedMessage =
    resolvePreviewTextWithSpintax(activeVariation?.content || '', previewRow, spinSeed) ||
    'Type a message on the left to preview how it will appear on WhatsApp...';

  const resolvedDir =
    directionOverride === 'auto' ? detectTextDirection(resolvedMessage) : directionOverride;

  // Countdown & Ring Progress
  const minDelay = Math.max(
    5,
    delaySettings.minDelaySeconds ?? delaySettings.delaySeconds ?? 15
  );
  const maxDelay = Math.max(minDelay, delaySettings.maxDelaySeconds ?? minDelay);

  const nextDeadlineMs = executionState.nextSendAt
    ? Date.parse(executionState.nextSendAt)
    : executionState.status === 'scheduled' && executionState.scheduledAt
    ? Date.parse(executionState.scheduledAt)
    : NaN;

  const isActiveWait =
    (executionState.status === 'running' || executionState.status === 'scheduled') &&
    ((!isNaN(nextDeadlineMs) && nextDeadlineMs > nowMs) || executionState.remainingSecondsForNext > 0);

  const liveRemainingSec = isActiveWait
    ? !isNaN(nextDeadlineMs)
      ? Math.max(0, Math.ceil((nextDeadlineMs - nowMs) / 1000))
      : Math.max(0, executionState.remainingSecondsForNext)
    : 0;

  const actualDelaySec = executionState.actualDelaySeconds || 0;
  const ringRadius = 22;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringFraction =
    isActiveWait && actualDelaySec > 0
      ? Math.min(1, Math.max(0, liveRemainingSec / actualDelaySec))
      : executionState.status === 'running'
      ? 0.15
      : 0.72;
  const ringOffset = ringCircumference * (1 - ringFraction);

  const totalRecipients = executionState.totalRecipients || rows.length || 0;
  const sentCount = executionState.sentCount || 0;
  const failedCount = executionState.failedCount || 0;
  const attempted = sentCount + failedCount;
  const successPct = attempted > 0 ? Math.round((sentCount / attempted) * 100) : 100;

  const timeLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <aside className="space-y-4 xl:sticky xl:top-5">
      {/* 1. Live WhatsApp Preview Card */}
      <div className="wa-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="quart-eyebrow">LIVE PREVIEW &amp; SIMULATION</span>
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
              gatewayStatus === 'connected'
                ? 'bg-[#E7FFDB] text-[#143322] border-[#B7E4B0] dark:bg-[#133629] dark:text-[#7CE8A6] dark:border-[#1F5B44]'
                : gatewayStatus === 'reconnecting'
                ? 'wa-alert-warn'
                : 'wa-alert-error'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                gatewayStatus === 'connected'
                  ? 'bg-[#25D366]'
                  : gatewayStatus === 'reconnecting'
                  ? 'bg-amber-500 animate-pulse'
                  : 'bg-[#DC2626]'
              }`}
            />
            <span className="capitalize">{gatewayStatus}</span>
          </span>
        </div>

        {/* WhatsApp Mobile Chat Frame */}
        <div className="rounded-2xl border border-[var(--wa-border-strong)] overflow-hidden wa-chat-bg">
          {/* Contact Header */}
          <div className="px-3.5 py-2.5 bg-[var(--wa-panel-alt)] border-b border-[var(--wa-border-strong)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="relative w-8 h-8 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] flex items-center justify-center text-xs font-semibold text-[var(--wa-ink)] shrink-0">
                {String(previewName).slice(0, 1).toUpperCase()}
                <span className="w-2.5 h-2.5 rounded-full bg-[#25D366] border-2 border-[var(--wa-panel)] absolute -bottom-0.5 -right-0.5" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--wa-ink)] truncate">
                  {previewName}
                </div>
                <div className="text-[10px] font-mono text-[var(--wa-ink-muted)] truncate tabular-nums">
                  {previewPhone || 'Mobile Preview'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {matchingRowIndices.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const prevPos =
                        (safeMatchPos - 1 + matchingRowIndices.length) %
                        matchingRowIndices.length;
                      onChangePreviewRowIndex(matchingRowIndices[prevPos]);
                    }}
                    className="p-1 rounded-full hover:bg-[var(--wa-hover)] text-[var(--wa-ink-muted)] cursor-pointer"
                    title={hasActiveRules ? 'Previous matching contact' : 'Previous contact'}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="text-[10px] font-mono text-[var(--wa-ink-muted)] tabular-nums">
                    {safeMatchPos + 1}/{matchingRowIndices.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const nextPos = (safeMatchPos + 1) % matchingRowIndices.length;
                      onChangePreviewRowIndex(matchingRowIndices[nextPos]);
                    }}
                    className="p-1 rounded-full hover:bg-[var(--wa-hover)] text-[var(--wa-ink-muted)] cursor-pointer"
                    title={hasActiveRules ? 'Next matching contact' : 'Next contact'}
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={onShuffleSpintax}
                className="p-1 rounded-full hover:bg-[var(--wa-hover)] text-[var(--wa-ink-muted)] cursor-pointer ml-0.5"
                title="Shuffle Spintax preview"
              >
                <Shuffle className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Rule Filter Status Bar */}
          {hasActiveRules && (
            <div
              className={`px-3.5 py-1.5 text-[10px] font-mono border-b border-[var(--wa-border)] flex items-center justify-between gap-2 ${
                noMatchingRows
                  ? 'wa-alert-warn'
                  : 'bg-[#1D63FF]/8 text-[#1D63FF]'
              }`}
            >
              <span className="truncate" title={formatVariationConditionsSummary(activeVariation)}>
                {noMatchingRows
                  ? `No contact matches: ${formatVariationConditionsSummary(activeVariation)}`
                  : `Rule: ${formatVariationConditionsSummary(activeVariation)}`}
              </span>
              {rows.length > 0 && (
                <span className="tabular-nums shrink-0 font-semibold">
                  {matchingRowIndices.length}/{rows.length}
                </span>
              )}
            </div>
          )}

          {/* Chat Message Bubble Area */}
          <div className="p-4 min-h-[205px] flex flex-col justify-end gap-2">
            <motion.div
              key={`${activeVariation?.id || 'v'}-${safeRowIndex}-${spinSeed}-${resolvedMessage.slice(0, 24)}`}
              initial={prefersReduced ? false : { scale: 0.985, opacity: 0.92 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={SPRING_PRIMARY}
              className="max-w-[94%] self-end rounded-2xl rounded-tr-sm px-3.5 py-2.5 bg-[var(--wa-bubble-out)] text-[var(--wa-ink)] border border-black/5 dark:border-white/10 shadow-sm space-y-2"
            >
              {activeVariation?.imageUrl && (
                <div className="rounded-xl overflow-hidden border border-black/10 max-h-32">
                  <img
                    src={activeVariation.imageUrl}
                    alt="Attachment preview"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = 'none';
                    }}
                  />
                </div>
              )}

              <p
                dir={resolvedDir}
                className={`text-[13px] leading-[1.6] whitespace-pre-wrap break-words bidi-plaintext ${
                  resolvedDir === 'rtl' ? 'text-right' : 'text-left'
                }`}
              >
                {resolvedMessage}
              </p>

              <div className="flex items-center justify-end gap-1 text-[10px] text-[var(--wa-ink-muted)] tabular-nums">
                <span>{timeLabel}</span>
                <CheckCheck className="w-3.5 h-3.5 text-[#1D63FF] dark:text-[#53BDEB]" />
              </div>
            </motion.div>

            {/* Ordered follow-up sequence bubbles */}
            {Array.isArray(activeVariation?.steps) &&
              activeVariation.steps
                .filter(
                  (s) =>
                    s.content.trim().length > 0 ||
                    Boolean(s.imageUrl?.trim()) ||
                    Boolean(s.audioUrl?.trim()) ||
                    Boolean(s.documentUrl?.trim())
                )
                .map((step, idx) => {
                  const stepResolved = resolvePreviewTextWithSpintax(
                    step.content || '',
                    previewRow,
                    spinSeed + idx + 1
                  );
                  const stepDir =
                    directionOverride === 'auto'
                      ? detectTextDirection(stepResolved)
                      : directionOverride;
                  const delaySec = Number.isFinite(Number(step.delayBeforeSeconds))
                    ? Math.min(Math.max(Number(step.delayBeforeSeconds), 1), 60)
                    : 3;
                  const isAudio = step.stepType === 'audio' || Boolean(step.audioUrl);
                  const isDoc = step.stepType === 'document' || Boolean(step.documentUrl);

                  return (
                    <React.Fragment key={step.id}>
                      <div className="self-end px-2.5 py-0.5 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] text-[10px] font-mono text-[var(--wa-ink-muted)] tabular-nums shadow-xs">
                        {isAudio ? 'recording…' : 'typing…'} {delaySec}s
                      </div>
                      <motion.div
                        initial={prefersReduced ? false : { scale: 0.985, opacity: 0.92 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={SPRING_PRIMARY}
                        className="max-w-[94%] self-end rounded-2xl rounded-tr-sm px-3.5 py-2.5 bg-[var(--wa-bubble-out)] text-[var(--wa-ink)] border border-black/5 dark:border-white/10 shadow-sm space-y-2"
                      >
                        {isAudio && (
                          <div className="flex items-center gap-2 py-1 px-2.5 rounded-xl bg-black/5 dark:bg-white/10 text-xs font-medium">
                            <span>🎤</span>
                            <span className="font-mono text-[11px]">Voice note (PTT)</span>
                          </div>
                        )}
                        {isDoc && (
                          <div className="flex items-center gap-2 py-1.5 px-2.5 rounded-xl bg-black/5 dark:bg-white/10 text-xs font-medium">
                            <span>📄</span>
                            <span className="font-mono text-[11px] truncate max-w-[190px]">
                              {step.documentFilename || step.documentUrl?.split('/').pop() || 'document.pdf'}
                            </span>
                          </div>
                        )}
                        {step.imageUrl && (
                          <div className="rounded-xl overflow-hidden border border-black/10 max-h-32">
                            <img
                              src={step.imageUrl}
                              alt={`Follow-up ${idx + 2} attachment`}
                              className="w-full h-full object-cover"
                              onError={(e) => {
                                (e.target as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          </div>
                        )}
                        {stepResolved && (
                          <p
                            dir={stepDir}
                            className={`text-[13px] leading-[1.6] whitespace-pre-wrap break-words bidi-plaintext ${
                              stepDir === 'rtl' ? 'text-right' : 'text-left'
                            }`}
                          >
                            {stepResolved}
                          </p>
                        )}
                        <div className="flex items-center justify-end gap-1 text-[10px] text-[var(--wa-ink-muted)] tabular-nums">
                          <span>Msg {idx + 2} · {timeLabel}</span>
                          <CheckCheck className="w-3.5 h-3.5 text-[#1D63FF] dark:text-[#53BDEB]" />
                        </div>
                      </motion.div>
                    </React.Fragment>
                  );
                })}
          </div>
        </div>
      </div>

      {/* 2. Pacing Countdown Card */}
      <div className="wa-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5 min-w-0">
            <div className="text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[var(--wa-ink-muted)]" />
              <span>Pacing Countdown</span>
            </div>
            <div className="flex items-baseline gap-1.5 pt-0.5">
              <span className="text-xs text-[var(--wa-ink-muted)]">
                {executionState.status === 'running' && isActiveWait
                  ? executionState.delayKind === 'batch_cooldown'
                    ? 'Batch cooldown:'
                    : 'Next message in'
                  : executionState.status === 'running'
                  ? 'Status:'
                  : 'Delay range:'}
              </span>
              <span className="text-2xl font-bold tracking-tight text-[var(--wa-ink)] tabular-nums">
                {isActiveWait
                  ? `${liveRemainingSec}s`
                  : executionState.status === 'running'
                  ? 'Sending…'
                  : minDelay === maxDelay
                  ? `${minDelay}s`
                  : `${minDelay}–${maxDelay}s`}
              </span>
            </div>
            {isActiveWait && actualDelaySec > 0 && (
              <p className="text-[11px] text-[var(--wa-ink-muted)] tabular-nums">
                Selected jitter: {actualDelaySec}s ({minDelay}–{maxDelay}s)
              </p>
            )}
          </div>

          {/* Circular Progress Ring */}
          <div className="relative w-14 h-14 shrink-0 flex items-center justify-center">
            <svg className="w-14 h-14 -rotate-90" viewBox="0 0 56 56" aria-hidden="true">
              <circle
                cx="28"
                cy="28"
                r={ringRadius}
                fill="none"
                stroke="var(--wa-border-strong)"
                strokeOpacity={0.65}
                strokeWidth="4.5"
              />
              <circle
                cx="28"
                cy="28"
                r={ringRadius}
                fill="none"
                stroke={isActiveWait ? 'var(--quart-accent)' : 'var(--quart-cta-bg)'}
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
                className="transition-[stroke-dashoffset] duration-300 ease-out"
              />
            </svg>
          </div>
        </div>

        <div className="pt-2 border-t border-[var(--wa-border)] flex items-center justify-between text-xs text-[var(--wa-ink-muted)] tabular-nums">
          <span>
            Queue:{' '}
            <strong className="text-[var(--wa-ink)]">
              {sentCount} / {totalRecipients}
            </strong>{' '}
            sent
          </span>
          <span>
            Success: <strong className="text-[var(--wa-ink)]">{successPct}%</strong>
          </span>
        </div>
      </div>

      {/* 3. Reply Insights (A/B Testing) Card */}
      <div className="wa-card p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] font-semibold tracking-wider uppercase text-[var(--wa-ink)] flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-[#1D63FF]" />
            REPLY INSIGHTS (A/B TESTING)
          </span>
        </div>

        {variationStats.length > 0 ? (
          <div className="text-xs text-[var(--wa-ink)] flex flex-wrap items-center gap-x-2.5 gap-y-1 tabular-nums">
            {variationStats.map((v, i) => (
              <React.Fragment key={v.variationId}>
                {i > 0 && <span className="text-[var(--wa-ink-muted)]">·</span>}
                <span>
                  {v.variationTitle}: <strong>{v.replyRatePct}%</strong> replies
                </span>
              </React.Fragment>
            ))}
          </div>
        ) : (
          <p className="text-xs text-[var(--wa-ink-muted)]">
            Send a multi-variation campaign to compare reply rates per copy.
          </p>
        )}

        <div className="text-xs text-[var(--wa-ink-muted)] tabular-nums pt-0.5">
          Best reply hours:{' '}
          <strong className="text-[var(--wa-ink)]">
            {bestTimeLabel || 'Collecting reply timestamps…'}
          </strong>
        </div>
      </div>
    </aside>
  );
}
