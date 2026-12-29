'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { GitCompare, Ban, CheckCircle2, Clock, RefreshCw, Check, ShieldAlert, Unlock } from 'lucide-react';
import { CsvParseResult } from '@/types/automation';
import { SmoothAccordion } from '@/components/ui/MotionPrimitives';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { TrialFeatureLock } from '@/components/TrialFeatureLock';

export type OverlapFilterMode = 'exclude_all' | 'exclude_days' | 'allow_followup';

export interface OverlapMatchItem {
  rawPhone: string;
  normalizedPhone: string;
  leadId: string;
  displayName: string | null;
  responseStatus: 'responded' | 'no_response';
  replySpeedClass: string | null;
  lastSentAt: string | null;
  daysSinceLastSent: number | null;
  lastCampaignId: string | null;
  lastCampaignName: string | null;
  isDnc: boolean;
}

interface CampaignOverlapPanelProps {
  parseResult: CsvParseResult | null;
  defaultCountryCode: string;
  enabled: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  mode: OverlapFilterMode;
  onChangeMode: (mode: OverlapFilterMode) => void;
  cooldownDays: number;
  onChangeCooldownDays: (days: number) => void;
  skippedPhones: Set<string>;
  onChangeSkippedPhones: (next: Set<string>) => void;
  allowDuplicateCheck?: boolean;
}

export function CampaignOverlapPanel({
  parseResult,
  defaultCountryCode,
  enabled,
  onToggleEnabled,
  mode,
  onChangeMode,
  cooldownDays,
  onChangeCooldownDays,
  skippedPhones,
  onChangeSkippedPhones,
  allowDuplicateCheck = true,
}: CampaignOverlapPanelProps) {
  const prefersReduced = useReducedMotion();
  const [loading, setLoading] = useState(false);
  const [apiLocked, setApiLocked] = useState(false);
  const [matches, setMatches] = useState<OverlapMatchItem[]>([]);
  const [unlockedDncPhones, setUnlockedDncPhones] = useState<Set<string>>(new Set());
  const [pendingDncUnlock, setPendingDncUnlock] = useState<OverlapMatchItem | null>(null);

  const computeAutoSkipped = useCallback(
    (
      list: OverlapMatchItem[],
      targetMode: OverlapFilterMode,
      days: number,
      unlockedDnc: Set<string>
    ): Set<string> => {
      const next = new Set<string>();
      for (const m of list) {
        const isDncUnlocked =
          unlockedDnc.has(m.normalizedPhone) || unlockedDnc.has(m.rawPhone);
        if (m.isDnc && !isDncUnlocked) {
          next.add(m.normalizedPhone);
          next.add(m.rawPhone);
          continue;
        }
        if (targetMode === 'exclude_all') {
          next.add(m.normalizedPhone);
          next.add(m.rawPhone);
        } else if (targetMode === 'exclude_days') {
          if (m.daysSinceLastSent !== null && m.daysSinceLastSent <= days) {
            next.add(m.normalizedPhone);
            next.add(m.rawPhone);
          }
        }
        // In 'allow_followup', non-DNC contacts are allowed through automatically
      }
      return next;
    },
    []
  );

  const checkOverlap = useCallback(async () => {
    if (!enabled || !parseResult || parseResult.rows.length === 0) {
      setMatches([]);
      return;
    }
    const col = parseResult.recipientColumn || 'phone';
    const phones = parseResult.rows.map((r) => String(r[col] || '').trim()).filter(Boolean);
    if (phones.length === 0) {
      setMatches([]);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/whatsapp/leads/overlap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phones, defaultCountryCode }),
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (data.locked) {
        setApiLocked(true);
        setMatches([]);
        return;
      }
      if (res.ok && data.success && Array.isArray(data.matches)) {
        setApiLocked(false);
        setMatches(data.matches);
        onChangeSkippedPhones(
          computeAutoSkipped(data.matches, mode, cooldownDays, unlockedDncPhones)
        );
      }
    } finally {
      setLoading(false);
    }
  }, [enabled, parseResult, defaultCountryCode, mode, cooldownDays, unlockedDncPhones, computeAutoSkipped, onChangeSkippedPhones]);

  useEffect(() => {
    void checkOverlap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, parseResult, defaultCountryCode]);

  // Re-apply smart exclusion rules immediately whenever mode or cooldownDays changes
  useEffect(() => {
    if (!enabled) return;
    onChangeSkippedPhones(
      computeAutoSkipped(matches, mode, cooldownDays, unlockedDncPhones)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, cooldownDays, enabled, matches, unlockedDncPhones]);

  const toggleOne = (m: OverlapMatchItem) => {
    const isDncUnlocked =
      unlockedDncPhones.has(m.normalizedPhone) || unlockedDncPhones.has(m.rawPhone);
    if (m.isDnc && !isDncUnlocked) {
      setPendingDncUnlock(m);
      return;
    }
    const next = new Set(skippedPhones);
    const currentlySkipped = next.has(m.normalizedPhone) || next.has(m.rawPhone);
    if (currentlySkipped) {
      next.delete(m.normalizedPhone);
      next.delete(m.rawPhone);
    } else {
      next.add(m.normalizedPhone);
      next.add(m.rawPhone);
    }
    onChangeSkippedPhones(next);
  };

  const confirmUnlockDnc = () => {
    if (!pendingDncUnlock) return;
    const target = pendingDncUnlock;
    const nextUnlocked = new Set(unlockedDncPhones);
    nextUnlocked.add(target.normalizedPhone);
    nextUnlocked.add(target.rawPhone);
    setUnlockedDncPhones(nextUnlocked);
    const nextSkipped = new Set(skippedPhones);
    nextSkipped.delete(target.normalizedPhone);
    nextSkipped.delete(target.rawPhone);
    onChangeSkippedPhones(nextSkipped);
    setPendingDncUnlock(null);
  };

  const dncBlockedCount = matches.filter(
    (m) => m.isDnc && !unlockedDncPhones.has(m.normalizedPhone) && !unlockedDncPhones.has(m.rawPhone)
  ).length;

  const prevContactedSkippedCount = matches.filter((m) => {
    const isDncBlocked =
      m.isDnc && !unlockedDncPhones.has(m.normalizedPhone) && !unlockedDncPhones.has(m.rawPhone);
    if (isDncBlocked) return false;
    return skippedPhones.has(m.normalizedPhone) || skippedPhones.has(m.rawPhone);
  }).length;

  const totalSkippedCount = prevContactedSkippedCount + dncBlockedCount;

  const isLocked = allowDuplicateCheck === false || apiLocked;

  if (isLocked) {
    return (
      <div className="wa-card p-5 space-y-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="quart-step-badge">03</span>
          <span className="quart-eyebrow">
            <GitCompare className="w-3.5 h-3.5 text-[#1D63FF]" />
            DUPLICATE-SEND &amp; DNC PROTECTION
          </span>
        </div>
        <TrialFeatureLock
          compact
          title="Duplicate-Send Protection is locked in Free Trial."
          description="Upgrade to detect previously contacted numbers and auto-skip them."
        />
      </div>
    );
  }

  return (
    <div className="wa-card p-5 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="quart-step-badge">03</span>
            <span className="quart-eyebrow">
              <GitCompare className="w-3.5 h-3.5 text-[#1D63FF]" />
              DUPLICATE-SEND &amp; DNC PROTECTION
            </span>
            {enabled && !loading && (matches.length > 0 || dncBlockedCount > 0) && (
              <span className="px-2.5 py-0.5 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-[11px] font-mono text-[var(--wa-ink)] tabular-nums">
                Auto-skipped: <strong>{prevContactedSkippedCount}</strong> previously contacted ·{' '}
                <strong className={dncBlockedCount > 0 ? 'text-[#DC2626]' : ''}>
                  {dncBlockedCount}
                </strong>{' '}
                DNC blocked
              </span>
            )}
          </div>
          <p className="text-xs font-semibold text-[var(--wa-ink)]">
            Prevent sending to previously contacted numbers
            <span className="ml-2 font-normal text-[var(--wa-ink-muted)]">
              {mode === 'allow_followup'
                ? '— Follow-up Mode active (DNC strictly blocked)'
                : mode === 'exclude_days'
                ? `— Auto-excluding anyone contacted in the last ${cooldownDays} day(s)`
                : '— Enabled by default (no manual clicking needed)'}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          {enabled && (
            <button
              type="button"
              onClick={() => void checkOverlap()}
              disabled={loading}
              className="p-2 rounded-full wa-pill-secondary cursor-pointer disabled:opacity-40"
              title="Re-scan previously contacted numbers"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            onClick={() => {
              const next = !enabled;
              onToggleEnabled(next);
              if (!next) {
                // Hard DNC Lock stays active even if duplicate check is disabled
                const dncOnly = new Set<string>();
                for (const m of matches) {
                  if (m.isDnc && !unlockedDncPhones.has(m.normalizedPhone)) {
                    dncOnly.add(m.normalizedPhone);
                    dncOnly.add(m.rawPhone);
                  }
                }
                onChangeSkippedPhones(dncOnly);
              }
            }}
            className={`w-11 h-6 rounded-full p-0.5 border-2 transition-colors cursor-pointer flex items-center ${
              enabled
                ? 'bg-[var(--quart-cta-bg)] border-[var(--quart-cta-bg)] justify-end'
                : 'bg-[var(--wa-panel-alt)] border-[var(--wa-border-strong)] justify-start'
            }`}
            title={enabled ? 'Disable duplicate-send prevention' : 'Enable duplicate-send prevention'}
          >
            <span
              className={`w-4 h-4 rounded-full shadow-sm transition-transform ${
                enabled ? 'bg-[var(--quart-cta-ink)]' : 'bg-[var(--wa-ink)]'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Quick Bulk Mode Selector */}
      <SmoothAccordion open={enabled}>
        <div className="space-y-3 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 wa-card-soft">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onChangeMode('exclude_all')}
                className={`px-3 py-1.5 rounded-full text-xs cursor-pointer transition-colors ${
                  mode === 'exclude_all' ? 'wa-pill-primary' : 'wa-pill-secondary'
                }`}
              >
                Exclude all previously contacted (Default)
              </button>

              <div
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border transition-colors ${
                  mode === 'exclude_days'
                    ? 'bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] border-[var(--quart-cta-bg)] font-semibold'
                    : 'bg-[var(--wa-panel)] text-[var(--wa-ink)] border-[var(--wa-border-strong)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onChangeMode('exclude_days')}
                  className="text-xs cursor-pointer"
                >
                  Exclude contacted in last
                </button>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={cooldownDays}
                  onFocus={() => onChangeMode('exclude_days')}
                  onChange={(e) => {
                    onChangeCooldownDays(Math.max(1, Number(e.target.value) || 7));
                    onChangeMode('exclude_days');
                  }}
                  className="w-11 px-1 py-0.5 text-center rounded bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs font-mono text-[var(--wa-ink)] tabular-nums"
                />
                <span className="text-xs">days</span>
              </div>

              <button
                type="button"
                onClick={() => onChangeMode('allow_followup')}
                className={`px-3 py-1.5 rounded-full text-xs cursor-pointer transition-colors ${
                  mode === 'allow_followup'
                    ? 'bg-[#1D63FF] text-white border border-[#1D63FF] font-semibold'
                    : 'wa-pill-secondary'
                }`}
              >
                Allow re-sending (Follow-up Mode)
              </button>
            </div>

            {matches.length > 0 && (
              <span className="text-[11px] font-mono text-[var(--wa-ink-muted)] tabular-nums">
                {totalSkippedCount} excluded · {matches.length - totalSkippedCount} will send
              </span>
            )}
          </div>

          {loading ? (
            <div className="text-xs text-[var(--wa-ink-muted)] py-2">
              Scanning previously contacted numbers…
            </div>
          ) : matches.length === 0 ? (
            <div className="p-3 rounded-xl wa-alert-mint text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#008069]" />
              <span>All recipients in this list are brand new — zero duplicates or DNC blocks found.</span>
            </div>
          ) : (
            <div className="max-h-60 overflow-y-auto border border-[var(--wa-border)] rounded-xl divide-y divide-[var(--wa-border)]">
              {matches.map((m, idx) => {
                const isDncUnlocked =
                  unlockedDncPhones.has(m.normalizedPhone) || unlockedDncPhones.has(m.rawPhone);
                const isDncBlocked = m.isDnc && !isDncUnlocked;
                const isSkipped =
                  isDncBlocked ||
                  skippedPhones.has(m.normalizedPhone) ||
                  skippedPhones.has(m.rawPhone);
                return (
                  <motion.div
                    key={m.normalizedPhone}
                    initial={prefersReduced ? false : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: 0.18,
                      delay: prefersReduced ? 0 : Math.min(idx * 0.02, 0.2),
                    }}
                    className="group px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs bg-[var(--wa-panel)] hover:bg-[var(--wa-hover)] transition-colors"
                  >
                    <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
                      <span className="font-semibold text-[var(--wa-ink)] truncate max-w-[160px]">
                        {m.displayName || `+${m.normalizedPhone}`}
                      </span>
                      {m.displayName && (
                        <span className="font-mono text-[11px] text-[var(--wa-ink-muted)] tabular-nums">
                          +{m.normalizedPhone}
                        </span>
                      )}
                      <span className="text-[11px] text-[var(--wa-ink-muted)] inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        Previously Sent ({m.responseStatus === 'responded' ? 'Responded' : 'No Response'})
                        {m.daysSinceLastSent !== null ? ` · ${m.daysSinceLastSent}d ago` : ''}
                      </span>
                      {m.isDnc && (
                        <span className="px-2 py-0.5 rounded-full wa-alert-error text-[10px] font-semibold inline-flex items-center gap-1">
                          <Ban className="w-3 h-3" /> {isDncUnlocked ? 'DNC Unlocked' : 'DNC Locked'}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleOne(m)}
                      className={`px-3 py-1 rounded-full text-[11px] font-semibold border shrink-0 cursor-pointer inline-flex items-center gap-1 transition-all ${
                        isDncBlocked
                          ? 'bg-[#FEF2F2] text-[#991B1B] border-[#DC2626] hover:bg-[#FEE2E2]'
                          : isSkipped
                          ? 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)] hover:border-[var(--wa-border-ink)]'
                          : 'bg-[var(--wa-panel)] text-[var(--wa-ink)] border-[var(--wa-border-ink)] shadow-sm hover:bg-[var(--wa-hover)]'
                      }`}
                    >
                      {isDncBlocked ? (
                        <>
                          <Unlock className="w-3 h-3" />
                          <span>DNC Blocked</span>
                        </>
                      ) : (
                        <>
                          <Check className="w-3 h-3" />
                          <span>{isSkipped ? 'Auto-Skipped' : 'Send Again'}</span>
                        </>
                      )}
                    </button>
                  </motion.div>
                );
              })}
            </div>
          )}
        </div>
      </SmoothAccordion>

      {/* Hard DNC Unlock Confirmation Dialog */}
      <ModalDialog
        open={Boolean(pendingDncUnlock)}
        onClose={() => setPendingDncUnlock(null)}
        label="Unlock Do-Not-Contact (DNC) Number"
      >
        <div className="w-full max-w-md rounded-2xl bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] p-5 shadow-2xl space-y-4 text-xs text-[var(--wa-ink)]">
          <div className="text-sm font-bold text-[var(--wa-ink)]">
            Unlock Do-Not-Contact (DNC) Number?
          </div>
          <div className="p-3.5 rounded-xl wa-alert-error flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">Warning: High WhatsApp Ban Risk</p>
              <p>
                <strong>
                  {pendingDncUnlock?.displayName || `+${pendingDncUnlock?.normalizedPhone}`}
                </strong>{' '}
                is flagged on your Global DNC list. Messaging contacts who opted out can trigger spam reports and permanently restrict your WhatsApp number.
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingDncUnlock(null)}
              className="px-4 py-2 rounded-full wa-pill-secondary text-xs cursor-pointer"
            >
              Keep Blocked
            </button>
            <button
              type="button"
              onClick={confirmUnlockDnc}
              className="px-4 py-2 rounded-full bg-[#DC2626] text-white font-semibold text-xs cursor-pointer hover:bg-[#B91C1C]"
            >
              Unlock for This Campaign
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
