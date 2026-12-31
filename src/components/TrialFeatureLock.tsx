'use client';

import React, { useState } from 'react';
import { openSafeExternalUrl } from '@/lib/safe-url';
import { Lock, ArrowUpRight, Loader2 } from 'lucide-react';

interface TrialFeatureLockProps {
  title: string;
  description: string;
  ctaLabel?: string;
  compact?: boolean;
  className?: string;
  metaLabel?: string;
}

export async function openLicenseUpgradeCheckout(renew: boolean = true): Promise<void> {
  const res = await fetch('/api/license', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'checkout-url', renew }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data?.url) {
    openSafeExternalUrl(data.url);
  }
}

export function TrialFeatureLock({
  title,
  description,
  ctaLabel = 'Upgrade to Unlock',
  compact = false,
  className = '',
  metaLabel,
}: TrialFeatureLockProps) {
  const [opening, setOpening] = useState(false);

  const handleUpgrade = async () => {
    setOpening(true);
    try {
      await openLicenseUpgradeCheckout(true);
    } finally {
      setOpening(false);
    }
  };

  if (compact) {
    return (
      <div
        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-xs ${className}`}
      >
        <div className="flex items-start gap-2 min-w-0">
          <Lock className="w-3.5 h-3.5 text-[var(--wa-ink-muted)] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <span className="font-semibold text-[var(--wa-ink)]">{title}</span>
            <span className="text-[var(--wa-ink-muted)] ml-1.5">{description}</span>
          </div>
        </div>
        <button
          type="button"
          disabled={opening}
          onClick={() => void handleUpgrade()}
          className="px-3 py-1 rounded-full bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] text-[11px] font-semibold inline-flex items-center justify-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
        >
          {opening ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <ArrowUpRight className="w-3 h-3" />
          )}
          <span>{ctaLabel}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`wa-card p-6 flex flex-col items-center text-center gap-3 bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] ${className}`}
    >
      <div className="w-10 h-10 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] flex items-center justify-center text-[var(--wa-ink)]">
        <Lock className="w-4 h-4" />
      </div>
      <div className="space-y-1 max-w-md">
        {metaLabel && (
          <div className="text-[11px] font-mono font-semibold text-[#1D63FF] tabular-nums">
            {metaLabel}
          </div>
        )}
        <h3 className="text-sm font-semibold text-[var(--wa-ink)]">{title}</h3>
        <p className="text-xs text-[var(--wa-ink-muted)] leading-relaxed">{description}</p>
      </div>
      <button
        type="button"
        disabled={opening}
        onClick={() => void handleUpgrade()}
        className="mt-1 px-4 py-2 rounded-full bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 hover:opacity-90 transition-opacity"
      >
        {opening ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <ArrowUpRight className="w-3.5 h-3.5" />
        )}
        <span>{ctaLabel}</span>
      </button>
    </div>
  );
}
