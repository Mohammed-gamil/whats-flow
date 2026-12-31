'use client';

import React, { useState } from 'react';
import { openSafeExternalUrl } from '@/lib/safe-url';
import {
  ShieldCheck,
  RefreshCw,
  LogOut,
  X,
  Copy,
  Check,
  Cpu,
  Download,
  Bot,
  Users,
  CreditCard,
} from 'lucide-react';
import type { ClientLicenseStatus } from './LicenseGate';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface LicenseBadgeProps {
  status: ClientLicenseStatus;
  onRefresh: () => Promise<void>;
  compact?: boolean;
}

export function LicenseBadge({ status, onRefresh, compact = false }: LicenseBadgeProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmDeactivateOpen, setConfirmDeactivateOpen] = useState(false);

  const days = status.usage?.daysRemaining ?? status.daysRemaining ?? 0;
  const isExpiringSoon = days <= 5;
  const isTrial = (status.plan || '').startsWith('trial');
  const canUpgrade = (isExpiringSoon || isTrial) && !['lifetime-master', 'developer'].includes(status.plan || '');
  const usage = status.usage;
  const ent = status.entitlements || {
    maxSessions: usage?.maxSessions ?? 3,
    maxMessagesPerDay: usage?.maxMessagesPerDay ?? 500,
    allowAiAutoReply: usage?.allowAiAutoReply ?? true,
    allowGroupSuite: usage?.allowGroupSuite ?? true,
  };
  const dailySent = usage?.dailySent ?? 0;
  const pct = Math.min(100, Math.round((dailySent / Math.max(1, ent.maxMessagesPerDay)) * 100));

  const handleRefresh = async () => {
    setBusy(true);
    try {
      await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'refresh' }),
      });
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleCheckUpdates = () => {
    const api = (window as any)?.electronAPI;
    if (api?.checkForUpdates) {
      api.checkForUpdates();
    }
    setOpen(false);
  };

  const handleDeactivateConfirmed = async () => {
    setBusy(true);
    try {
      await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deactivate' }),
      });
      setConfirmDeactivateOpen(false);
      setOpen(false);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const copyHwid = async () => {
    await navigator.clipboard?.writeText(status.hwid).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleUpgradeOrRenew = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'checkout-url', renew: true }),
      });
      const data = await res.json();
      if (res.ok && data?.url) {
        openSafeExternalUrl(data.url);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {compact ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title={`License: ${status.plan || 'Pro'} (${days}d left)`}
          className={`w-10 h-10 rounded-full flex items-center justify-center border transition-colors cursor-pointer ${
            isExpiringSoon
              ? 'bg-[#FFFBEB] text-[#92400E] border-[#D97706] dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/40'
              : 'bg-[#E7FCE3] text-[#111B21] border-[#111B21] dark:bg-[#005C4B] dark:text-[#25D366] dark:border-[#00A884]/60'
          }`}
        >
          <ShieldCheck className="w-5 h-5" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`px-3 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums ${
            isExpiringSoon
              ? 'wa-alert-warn'
              : 'bg-[var(--wa-panel)] hover:bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border-[var(--wa-border-strong)]'
          }`}
          title="View license & quota details"
        >
          <ShieldCheck className="w-3.5 h-3.5 text-[#1D63FF]" />
          <span>
            {status.plan || 'Pro'} · {days}d{canUpgrade ? ' · Renew' : ''}
          </span>
        </button>
      )}

      {open && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[var(--wa-panel)] border border-[var(--wa-border)] rounded-2xl p-6 shadow-xl space-y-4 tabular-nums">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-[#25D366] text-[#111B21] flex items-center justify-center">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <h3 className="text-base font-bold text-[var(--wa-ink)]">Active Subscription</h3>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1.5 rounded-full text-[var(--wa-ink-muted)] hover:bg-[var(--wa-active)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 text-xs bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] rounded-xl p-4">
              <div className="flex justify-between">
                <span className="text-[var(--wa-ink-muted)]">Customer</span>
                <span className="font-semibold text-[var(--wa-ink)]">
                  {status.customerName || 'Licensed User'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--wa-ink-muted)]">Plan</span>
                <span className="font-mono font-semibold text-[#008069] dark:text-[#25D366]">
                  {status.plan || 'pro-monthly'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--wa-ink-muted)]">License Key</span>
                <span className="font-mono text-[var(--wa-ink)]">
                  {status.licenseKeyMasked || 'Active'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--wa-ink-muted)]">Expires</span>
                <span className="text-[var(--wa-ink)]">
                  {status.expiresAt ? new Date(status.expiresAt).toLocaleDateString() : '-'} ({days}{' '}
                  days left)
                </span>
              </div>

              {/* Dynamic Server Quotas */}
              <div className="pt-2.5 border-t border-[var(--wa-border)] space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-[var(--wa-ink-muted)]">Daily Messages Quota</span>
                  <span className="font-mono font-semibold text-[var(--wa-ink)]">
                    {dailySent} / {ent.maxMessagesPerDay}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[var(--wa-border-strong)] overflow-hidden">
                  <div
                    className={`h-full transition-all ${pct >= 90 ? 'bg-[#EA0038]' : 'bg-[#25D366]'}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[var(--wa-ink-muted)]">Max WhatsApp Sessions</span>
                  <span className="font-mono font-semibold text-[var(--wa-ink)]">
                    {ent.maxSessions}
                  </span>
                </div>
                {usage?.lastSyncedAt && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--wa-ink-muted)]">Last Server Sync</span>
                    <span className="text-[var(--wa-ink-muted)]">
                      {new Date(usage.lastSyncedAt).toLocaleTimeString()}
                      {usage.pendingUsageDelta ? ` (${usage.pendingUsageDelta} pending)` : ''}
                    </span>
                  </div>
                )}
                {usage?.hardStopReason && (
                  <div className="p-2 rounded-lg bg-[#FEF2F2] text-[#991B1B] border border-[#FCA5A5] text-[11px] font-medium">
                    Limit Alert: {usage.hardStopReason}
                  </div>
                )}
                <div className="flex items-center gap-2 pt-1">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold flex items-center gap-1 ${
                      ent.allowAiAutoReply
                        ? 'bg-[#D9FDD3] text-[#111B21]'
                        : 'bg-[var(--wa-border)] text-[var(--wa-ink-muted)]'
                    }`}
                  >
                    <Bot className="w-3 h-3" />
                    AI Auto-Reply: {ent.allowAiAutoReply ? 'On' : 'Locked'}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold flex items-center gap-1 ${
                      ent.allowGroupSuite
                        ? 'bg-[#D9FDD3] text-[#111B21]'
                        : 'bg-[var(--wa-border)] text-[var(--wa-ink-muted)]'
                    }`}
                  >
                    <Users className="w-3 h-3" />
                    Group Suite: {ent.allowGroupSuite ? 'On' : 'Locked'}
                  </span>
                </div>
              </div>

              <div className="pt-2 border-t border-[var(--wa-border)] flex items-center justify-between gap-2">
                <span className="text-[var(--wa-ink-muted)] flex items-center gap-1">
                  <Cpu className="w-3.5 h-3.5" /> HWID
                </span>
                <button
                  type="button"
                  onClick={copyHwid}
                  className="font-mono text-[11px] text-[#008069] dark:text-[#25D366] flex items-center gap-1 cursor-pointer"
                >
                  <span className="truncate max-w-[180px]">{status.hwid}</span>
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void handleRefresh()}
                disabled={busy}
                className="flex-1 py-2 px-3 rounded-full bg-[#25D366] hover:bg-[#1EBE5D] text-[#111B21] border border-[#111B21] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>Sync Limits</span>
              </button>

              {canUpgrade && (
                <button
                  type="button"
                  onClick={() => void handleUpgradeOrRenew()}
                  disabled={busy}
                  className="py-2 px-3 rounded-full bg-[var(--wa-panel-alt)] hover:bg-[var(--wa-active)] border border-[var(--wa-border-strong)] text-xs font-semibold text-[#1D63FF] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>Upgrade / Renew</span>
                </button>
              )}

              {(window as any)?.electronAPI?.checkForUpdates && (
                <button
                  type="button"
                  onClick={handleCheckUpdates}
                  className="py-2 px-3 rounded-full bg-[var(--wa-panel-alt)] hover:bg-[var(--wa-active)] border border-[var(--wa-border-strong)] text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Updates</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setConfirmDeactivateOpen(true)}
                disabled={busy}
                className="py-2 px-3 rounded-full bg-red-50 hover:bg-red-100 dark:bg-red-500/15 dark:hover:bg-red-500/25 border border-red-300 dark:border-red-500/30 text-xs font-semibold text-[#EA0038] dark:text-red-300 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Transfer PC</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmDeactivateOpen}
        title="Deactivate this PC?"
        description="This releases your license seat on this computer so you can transfer it to another machine."
        confirmLabel="Deactivate"
        cancelLabel="Cancel"
        variant="danger"
        isLoading={busy}
        onConfirm={() => void handleDeactivateConfirmed()}
        onCancel={() => setConfirmDeactivateOpen(false)}
      />
    </>
  );
}
