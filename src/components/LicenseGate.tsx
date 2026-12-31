'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { openSafeExternalUrl, sanitizeExternalUrl } from '@/lib/safe-url';
import {
  ShieldCheck,
  KeyRound,
  Copy,
  Check,
  Loader2,
  AlertTriangle,
  RefreshCw,
  Lock,
  MessageCircle,
  ExternalLink,
  Sun,
  Moon,
  Sparkles,
  ShoppingCart,
  RotateCw,
} from 'lucide-react';
import { TermsModal } from './TermsModal';

export interface ClientLicenseUsage {
  dailySent: number;
  maxMessagesPerDay: number;
  remaining: number;
  maxSessions: number;
  allowAiAutoReply: boolean;
  allowGroupSuite: boolean;
  daysRemaining?: number;
  serverTotalUsed?: number;
  pendingUsageDelta?: number;
  lastSyncedAt?: string | null;
  hardStopReason?: string | null;
}

export interface ClientLicenseEntitlements {
  maxSessions: number;
  maxMessagesPerDay: number;
  maxNumberCheckLimit?: number | null;
  allowDuplicateCheck?: boolean;
  allowAiAutoReply: boolean;
  allowHotLeadAlerts?: boolean;
  allowIntentRadar?: boolean | 'teaser';
  allowGroupSuite: boolean;
  maxVariations?: number | null;
  maxFollowUpSteps?: number | null;
  maxFollowUps?: number | null;
}

export interface ClientLicenseStatus {
  valid: boolean;
  code: string;
  error?: string;
  hwid: string;
  plan?: string;
  customerName?: string;
  expiresAt?: string;
  daysRemaining?: number;
  licenseKeyMasked?: string;
  serverUrl?: string;
  entitlements?: ClientLicenseEntitlements;
  usage?: ClientLicenseUsage;
  termsAcceptedVersion?: string;
  requiredTermsVersion?: string;
  needsTermsAcceptance?: boolean;
  uiTheme?: 'light' | 'dark';
}

interface LicenseGateProps {
  children: (status: ClientLicenseStatus, refresh: () => Promise<void>) => React.ReactNode;
}

export function LicenseGate({ children }: LicenseGateProps) {
  const [status, setStatus] = useState<ClientLicenseStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [activating, setActivating] = useState(false);
  const [trialBusy, setTrialBusy] = useState(false);
  const [trialPhone, setTrialPhone] = useState('');
  const [checkingRenewal, setCheckingRenewal] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const [termsTab, setTermsTab] = useState<'terms' | 'privacy'>('terms');
  const [copiedHwid, setCopiedHwid] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [uiTheme, setUiTheme] = useState<'light' | 'dark'>('light');

  const applyThemeFromStatus = useCallback((theme?: 'light' | 'dark') => {
    try {
      const savedLocal = localStorage.getItem('wa_ui_theme');
      const resolved = savedLocal === 'dark' || savedLocal === 'light' ? savedLocal : theme || 'light';
      setUiTheme(resolved);
      if (resolved === 'dark') {
        document.documentElement.setAttribute('data-theme', 'dark');
      } else {
        document.documentElement.removeAttribute('data-theme');
      }
    } catch { /* ignore */ }
  }, []);

  const toggleUiTheme = async () => {
    const next = uiTheme === 'dark' ? 'light' : 'dark';
    setUiTheme(next);
    try {
      localStorage.setItem('wa_ui_theme', next);
      if (next === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
    } catch { /* ignore */ }
    await fetch('/api/license', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set-theme', theme: next }),
    }).catch(() => {});
  };

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/license', { cache: 'no-store' });
      const data = await res.json();
      setStatus(data);
      applyThemeFromStatus(data.uiTheme);
    } catch {
      setStatus({
        valid: false,
        code: 'CONNECTION_ERROR',
        error: 'Unable to reach local license service.',
        hwid: 'UNKNOWN',
      });
    } finally {
      setLoading(false);
    }
  }, [applyThemeFromStatus]);

  useEffect(() => {
    void fetchStatus();
    const api = (window as any)?.electronAPI?.license;
    if (api?.onStatusChanged) {
      return api.onStatusChanged(() => {
        void fetchStatus();
      });
    }
  }, [fetchStatus]);

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseKey.trim()) return;
    if (!termsAccepted) {
      setErrorMsg('Please accept the Terms of Service and Privacy Policy first.');
      return;
    }
    setActivating(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'activate',
          licenseKey: licenseKey.trim(),
          termsAccepted: true,
        }),
      });
      const data = await res.json();
      setStatus(data);
      if (!data.valid) {
        setErrorMsg(data.error || 'Activation failed.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to activate license.');
    } finally {
      setActivating(false);
    }
  };

  const handleAcceptTermsOnly = async () => {
    setActivating(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'accept-terms', termsAccepted: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMsg(data.error || 'Failed to save Terms acceptance.');
      } else {
        await fetchStatus();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to save Terms acceptance.');
    } finally {
      setActivating(false);
    }
  };

  const handleCopyHwid = async () => {
    if (!status?.hwid) return;
    await navigator.clipboard?.writeText(status.hwid).catch(() => {});
    setCopiedHwid(true);
    setTimeout(() => setCopiedHwid(false), 1800);
  };

  const openCheckout = async (renew: boolean) => {
    setErrorMsg('');
    try {
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'checkout-url', renew }),
      });
      const data = await res.json();
      const safeUrl = sanitizeExternalUrl(data?.url, { allowLocalHttp: true });
      if (!res.ok || !safeUrl) {
        setErrorMsg(data?.error || 'Could not open checkout page.');
        return;
      }
      openSafeExternalUrl(safeUrl);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not open checkout page.');
    }
  };

  const handleStartTrial = async () => {
    if (!termsAccepted) {
      setErrorMsg('Please accept the Terms of Service and Privacy Policy first.');
      return;
    }
    setTrialBusy(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'start-trial',
          termsAccepted: true,
          customerPhone: trialPhone.trim(),
        }),
      });
      const data = await res.json();
      setStatus(data);
      if (!data.valid) {
        setErrorMsg(data.error || 'Could not start free trial.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not start free trial.');
    } finally {
      setTrialBusy(false);
    }
  };

  const handleCheckRenewal = async () => {
    setCheckingRenewal(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/license?sync=1', { cache: 'no-store' });
      const data = await res.json();
      setStatus(data);
      applyThemeFromStatus(data.uiTheme);
      if (!data.valid) {
        setErrorMsg('Payment not confirmed yet. Please try again in a minute.');
      }
    } catch {
      setErrorMsg('Unable to reach local license service.');
    } finally {
      setCheckingRenewal(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--wa-cream)] flex flex-col items-center justify-center gap-3">
        <div className="w-12 h-12 rounded-full bg-[#25D366] text-[#111B21] flex items-center justify-center">
          <MessageCircle className="w-6 h-6" />
        </div>
        <div className="flex items-center gap-2 text-xs text-[var(--wa-ink-muted)] font-medium">
          <Loader2 className="w-4 h-4 animate-spin text-[#008069]" />
          <span>Verifying workspace license...</span>
        </div>
      </div>
    );
  }

  if (status?.valid && !status.needsTermsAcceptance) {
    return <>{children(status, fetchStatus)}</>;
  }

  return (
    <div className="min-h-screen bg-[var(--wa-cream)] text-[var(--wa-ink)] flex flex-col justify-between p-5 md:p-8">
      {/* Top-Left Brand Header matching WhatsApp Web */}
      <div className="max-w-5xl w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-full bg-[#25D366] text-[#111B21] flex items-center justify-center">
            <MessageCircle className="w-4.5 h-4.5 fill-[#111B21]" />
          </div>
          <span className="text-[19px] font-bold tracking-tight text-[#25D366]">
            WhatsApp Agent
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void toggleUiTheme()}
            className="px-3.5 py-1.5 rounded-full wa-pill-secondary text-xs flex items-center gap-1.5 cursor-pointer"
          >
            {uiTheme === 'dark' ? (
              <>
                <Sun className="w-3.5 h-3.5 text-[#00A884]" />
                <span>Light</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5" />
                <span>Dark</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void fetchStatus()}
            className="px-3 py-1.5 rounded-full text-xs font-medium text-[var(--wa-ink-muted)] hover:bg-[var(--wa-panel)] border border-transparent hover:border-[var(--wa-border-strong)] flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Check Status
          </button>
        </div>
      </div>

      {/* Main Centered Cards matching WhatsApp Web Login Screenshot */}
      <div className="max-w-[780px] w-full mx-auto my-8 space-y-4">
        {/* Top Slim Callout Card */}
        <div className="bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] rounded-[24px] px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-[#D9FDD3] border border-[#111B21]/15 text-[#111B21] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5 text-[#008069]" />
            </div>
            <div>
              <p className="text-sm font-semibold text-[var(--wa-ink)]">
                {status?.valid ? 'Updated Terms & Privacy Policy' : 'Activate WhatsApp Sales Agent'}
              </p>
              <p className="text-xs text-[var(--wa-ink-muted)]">
                Device ID:{' '}
                <span className="font-mono font-medium text-[var(--wa-ink)]">
                  {status?.hwid || 'Detecting...'}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCopyHwid}
            className="px-4 py-2 rounded-full bg-[#25D366] hover:bg-[#1EBE5D] text-[#111B21] border border-[#111B21] text-xs font-semibold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
          >
            {copiedHwid ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedHwid ? 'Copied ID' : 'Copy Device ID'}
          </button>
        </div>

        {/* Main Activation or Terms Card */}
        {status?.valid && status.needsTermsAcceptance ? (
          <div className="bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] rounded-[24px] p-8 md:p-10 space-y-6">
            <div className="space-y-2">
              <h1 className="text-[26px] font-normal tracking-tight text-[var(--wa-ink)]">
                Review Terms &amp; Privacy Policy
              </h1>
              <p className="text-sm text-[var(--wa-ink-muted)]">
                Your license ({status.plan || 'Pro'}) is active. Please review and accept our updated
                Terms of Service &amp; Zero-PII Privacy Policy (v{status.requiredTermsVersion || '1.0'}) to continue.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] text-xs text-[var(--wa-ink-muted)] space-y-1.5">
              <p className="font-semibold text-[var(--wa-ink)]">Summary of Commitments:</p>
              <p>• Your contacts, phone numbers, chats, and API keys stay 100% locally on your PC.</p>
              <p>• Only anonymous, aggregate usage statistics are shared with the license server.</p>
              <p>• You agree to use automation responsibly and respect recipient opt-outs.</p>
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-[#EA0038] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setTermsTab('terms');
                  setTermsModalOpen(true);
                }}
                className="text-sm font-medium text-[#008069] underline underline-offset-4 hover:opacity-80 flex items-center gap-1 cursor-pointer"
              >
                Read full Terms &amp; Privacy Policy <ExternalLink className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                disabled={activating}
                onClick={() => void handleAcceptTermsOnly()}
                className="px-6 py-2.5 rounded-full bg-[#25D366] hover:bg-[#1EBE5D] text-[#111B21] border border-[#111B21] text-sm font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {activating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                I Agree &amp; Continue
              </button>
            </div>
          </div>
        ) : (
          <div className="bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] rounded-[24px] p-8 md:p-11 grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
            {/* Left Column: 1-2-3 Steps matching screenshot */}
            <div className="md:col-span-6 space-y-6">
              <div>
                <h1 className="text-[28px] leading-tight font-normal tracking-tight text-[var(--wa-ink)]">
                  Activate workspace
                </h1>
                <p className="text-sm text-[var(--wa-ink-muted)] mt-2">
                  Unlock bulk outreach, live WhatsApp inbox, and AI auto-reply on this PC.
                </p>
              </div>

              <ol className="relative space-y-5 text-sm text-[var(--wa-ink)] pl-1">
                <div className="absolute left-[13px] top-4 bottom-4 w-[1px] bg-[var(--wa-border-strong)]" />
                <li className="relative flex items-start gap-3.5">
                  <span className="w-6 h-6 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] text-xs font-semibold flex items-center justify-center shrink-0 z-10">
                    1
                  </span>
                  <span className="pt-0.5">
                    Enter your <strong>License Key</strong>, start a free trial, or buy a license
                  </span>
                </li>
                <li className="relative flex items-start gap-3.5">
                  <span className="w-6 h-6 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] text-xs font-semibold flex items-center justify-center shrink-0 z-10">
                    2
                  </span>
                  <span className="pt-0.5">
                    Review and accept the <strong>Terms &amp; Privacy Policy</strong>
                  </span>
                </li>
                <li className="relative flex items-start gap-3.5">
                  <span className="w-6 h-6 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] text-xs font-semibold flex items-center justify-center shrink-0 z-10">
                    3
                  </span>
                  <span className="pt-0.5">
                    Scan the WhatsApp QR code inside to link your account
                  </span>
                </li>
              </ol>

              <button
                type="button"
                onClick={() => {
                  setTermsTab('privacy');
                  setTermsModalOpen(true);
                }}
                className="text-xs font-medium text-[#008069] underline underline-offset-4 hover:opacity-80 flex items-center gap-1 cursor-pointer"
              >
                How your data stays local <ExternalLink className="w-3 h-3" />
              </button>
            </div>

            {/* Right Column: License Form */}
            <div className="md:col-span-6 space-y-4">
              {status?.code === 'EXPIRED' && (
                <div className="p-4 rounded-xl wa-alert-warn space-y-3">
                  <div className="space-y-1">
                    <p className="text-xs font-semibold">Your license has expired</p>
                    <p className="text-[11px] opacity-90">
                      Renew online via InstaPay or Vodafone Cash to extend your existing key immediately after confirmation.
                    </p>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <button
                      type="button"
                      onClick={() => void openCheckout(true)}
                      className="flex-1 py-2 px-4 rounded-full bg-[#25D366] hover:bg-[#1EBE5D] text-[#111B21] border border-[#111B21] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <ShoppingCart className="w-3.5 h-3.5" />
                      <span>Renew License Now</span>
                    </button>
                    <button
                      type="button"
                      disabled={checkingRenewal}
                      onClick={() => void handleCheckRenewal()}
                      className="flex-1 py-2 px-4 rounded-full bg-[var(--wa-panel)] hover:bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border border-[var(--wa-border-strong)] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RotateCw className={`w-3.5 h-3.5 ${checkingRenewal ? 'animate-spin' : ''}`} />
                      <span>Refresh / Check Renewal</span>
                    </button>
                  </div>
                </div>
              )}

              <form onSubmit={handleActivate} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[var(--wa-ink)] mb-1.5">
                    License Key
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-[var(--wa-ink-muted)] absolute left-3.5 top-3.5" />
                    <input
                      type="text"
                      value={licenseKey}
                      onChange={(e) => setLicenseKey(e.target.value)}
                      placeholder="WA-XXXX-XXXX-XXXX"
                      className="w-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-xl pl-10 pr-3.5 py-2.5 text-sm font-mono uppercase text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:outline-none focus:border-[var(--quart-accent)]"
                      required
                    />
                  </div>
                </div>

                <label className="flex items-start gap-2.5 cursor-pointer select-none pt-1">
                  <input
                    type="checkbox"
                    checked={termsAccepted}
                    onChange={(e) => setTermsAccepted(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-[#008069] rounded cursor-pointer"
                  />
                  <span className="text-xs text-[var(--wa-ink-muted)] leading-relaxed">
                    I agree to the{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setTermsTab('terms');
                        setTermsModalOpen(true);
                      }}
                      className="text-[#008069] font-semibold underline cursor-pointer"
                    >
                      Terms of Service
                    </button>{' '}
                    &amp;{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setTermsTab('privacy');
                        setTermsModalOpen(true);
                      }}
                      className="text-[#008069] font-semibold underline cursor-pointer"
                    >
                      Privacy Policy
                    </button>
                    .
                  </span>
                </label>

                {(() => {
                  const displayError =
                    errorMsg || (status?.error && status.code !== 'UNACTIVATED' ? status.error : '');
                  if (!displayError) return null;
                  return (
                    <div className="p-3 rounded-xl wa-alert-error text-xs flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{displayError}</span>
                    </div>
                  );
                })()}

                <button
                  type="submit"
                  disabled={activating || !licenseKey.trim()}
                  className="w-full py-2.5 px-5 rounded-full bg-[#25D366] hover:bg-[#1EBE5D] text-[#111B21] border border-[#111B21] text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {activating ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Activating...
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      Activate License
                    </>
                  )}
                </button>
              </form>

              {status?.code !== 'EXPIRED' && (
                <div className="space-y-3 pt-1">
                  <div className="flex items-center gap-3">
                    <div className="h-[1px] flex-1 bg-[var(--wa-border-strong)]" />
                    <span className="text-[11px] uppercase tracking-wider text-[var(--wa-ink-muted)] font-medium">
                      or
                    </span>
                    <div className="h-[1px] flex-1 bg-[var(--wa-border-strong)]" />
                  </div>

                  <input
                    type="tel"
                    value={trialPhone}
                    onChange={(e) => setTrialPhone(e.target.value)}
                    placeholder="WhatsApp number (optional)"
                    className="w-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-xl px-3.5 py-2 text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:outline-none focus:border-[var(--quart-accent)]"
                  />

                  <div className="flex flex-col sm:flex-row gap-2">
                    <button
                      type="button"
                      disabled={trialBusy}
                      onClick={() => void handleStartTrial()}
                      className="flex-1 py-2.5 px-4 rounded-full bg-[#111B21] hover:bg-[#222e35] text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {trialBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>Start Free Trial</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void openCheckout(false)}
                      className="flex-1 py-2.5 px-4 rounded-full bg-[var(--wa-panel-alt)] hover:bg-[var(--wa-active)] text-[var(--wa-ink)] border border-[var(--wa-border-strong)] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <ShoppingCart className="w-3.5 h-3.5" />
                      <span>Buy License</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer matching WhatsApp Web */}
      <div className="max-w-5xl w-full mx-auto text-center space-y-2 pb-2">
        <div className="flex items-center justify-center gap-1.5 text-xs text-[var(--wa-ink-muted)]">
          <Lock className="w-3.5 h-3.5" />
          <span>Your contacts, phone numbers, and messages stay locally on your PC</span>
        </div>
        <div>
          <button
            type="button"
            onClick={() => {
              setTermsTab('terms');
              setTermsModalOpen(true);
            }}
            className="text-[11px] text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)] underline cursor-pointer"
          >
            Terms &amp; Privacy Policy
          </button>
        </div>
      </div>

      <TermsModal
        open={termsModalOpen}
        onClose={() => setTermsModalOpen(false)}
        initialTab={termsTab}
        onAccept={
          status?.valid && status.needsTermsAcceptance
            ? async () => {
                setTermsModalOpen(false);
                await handleAcceptTermsOnly();
              }
            : () => {
                setTermsAccepted(true);
                setTermsModalOpen(false);
              }
        }
        acceptLabel="Accept Terms"
      />
    </div>
  );
}
