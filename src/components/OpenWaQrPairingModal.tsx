'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  QrCode as QrIcon,
  Phone,
  RefreshCw,
  X,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Smartphone,
  Info,
  Pause,
  Play,
} from 'lucide-react';
import { OpenWaSessionDto, QrCodeResponseDto } from '@/types/openwa-session';
import { OpenWaClient } from '@/lib/openwa-client';
import { createGuardedPoller, isAbortError } from '@/lib/polling-controller';
import { Tabs, TabList, Tab, TabPanel } from '@/components/ui/Tabs';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';

interface OpenWaQrPairingModalProps {
  session: OpenWaSessionDto;
  baseUrl: string;
  apiKey: string;
  onClose: () => void;
  onSessionUpdated?: () => void;
}

export function OpenWaQrPairingModal({
  session,
  baseUrl,
  apiKey,
  onClose,
  onSessionUpdated,
}: OpenWaQrPairingModalProps) {
  const [activeTab, setActiveTab] = useState<'qr' | 'pairing'>('qr');
  const [isScanPaused, setIsScanPaused] = useState<boolean>(false);

  // QR State
  const [qrCodeData, setQrCodeData] = useState<string | null>(null);
  const [loadingQr, setLoadingQr] = useState<boolean>(true);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrRefreshSeconds, setQrRefreshSeconds] = useState<number>(20);

  // Pairing Code State
  const [phoneNumberInput, setPhoneNumberInput] = useState<string>('');
  const [pairingCodeResult, setPairingCodeResult] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState<boolean>(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<boolean>(false);

  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const manualAbortRef = useRef<AbortController | null>(null);
  const client = new OpenWaClient(baseUrl, apiKey);

  // Fetch QR Code function
  const fetchQr = async (signal?: AbortSignal) => {
    let activeSignal = signal;
    if (!activeSignal) {
      if (manualAbortRef.current) {
        manualAbortRef.current.abort();
      }
      const controller = new AbortController();
      manualAbortRef.current = controller;
      activeSignal = controller.signal;
    }

    setLoadingQr(true);
    setQrError(null);
    try {
      const res = await client.fetchQrCode(session.id, activeSignal);
      if (activeSignal.aborted) return;

      if (res && res.qrCode) {
        setQrCodeData(res.qrCode);
      } else {
        setQrError('QR code string not ready yet. Retrying...');
      }
    } catch (err: any) {
      if (isAbortError(err) || activeSignal.aborted) {
        return;
      }
      setQrError(err.message || 'Failed to load QR code. Session might be authenticating.');
    } finally {
      if (!activeSignal.aborted) {
        setLoadingQr(false);
        setQrRefreshSeconds(20);
      }
    }
  };

  // Setup guarded QR polling (every 20 seconds) and visibility-aware 1s countdown
  useEffect(() => {
    const poller = createGuardedPoller({
      intervalMs: 20000,
      immediate: true,
      task: (signal) => fetchQr(signal),
    });

    const startCountdown = () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        timerRef.current = null;
        return;
      }
      timerRef.current = setInterval(() => {
        setQrRefreshSeconds((prev) => (prev > 1 ? prev - 1 : 20));
      }, 1000);
    };

    const stopCountdown = () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        stopCountdown();
      } else {
        startCountdown();
      }
    };

    poller.start();
    startCountdown();

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      poller.stop();
      stopCountdown();
      if (manualAbortRef.current) {
        manualAbortRef.current.abort();
        manualAbortRef.current = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [session.id, baseUrl, apiKey]);

  // Request Pairing Code
  const handleRequestPairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPhone = phoneNumberInput.replace(/[^0-9]/g, '');
    if (!cleanPhone || cleanPhone.length < 6 || cleanPhone.length > 15) {
      setPairingError(
        'Phone number must contain 6 to 15 digits in international format (e.g. 628123456789 or 14155550123).'
      );
      return;
    }

    setPairingLoading(true);
    setPairingError(null);
    setPairingCodeResult(null);

    try {
      const res = await client.requestPairingCode(session.id, cleanPhone);
      if (res && res.pairingCode) {
        setPairingCodeResult(res.pairingCode);
        if (onSessionUpdated) onSessionUpdated();
      } else {
        setPairingError('Gateway returned empty pairing code.');
      }
    } catch (err: any) {
      setPairingError(err.message || 'Failed to request pairing code.');
    } finally {
      setPairingLoading(false);
    }
  };

  const handleCopyPairingCode = () => {
    if (!pairingCodeResult) return;
    navigator.clipboard.writeText(pairingCodeResult);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-[#0d2530] border border-white/10 rounded-2xl max-w-lg w-full p-6 space-y-5 shadow-2xl relative overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 pb-4">
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <QrIcon className="w-5 h-5 text-[#ff8c5a]" />
              <span>Authenticate WhatsApp Session</span>
            </h3>
            <p className="text-xs text-ink-dim mt-0.5 font-mono">
              Session Name: <span className="text-[#ff8c5a] font-bold">{session.name}</span> ({session.id})
            </p>
          </div>

          <IconButton
            onClick={onClose}
            aria-label="Close authentication modal"
            className="p-1.5 rounded-lg bg-[#081419] hover:bg-white/10 border border-control-rim text-ink-dim hover:text-white transition-colors"
          >
            <X className="w-5 h-5" />
          </IconButton>
        </div>

        {/* Tab Toggle: QR Code vs Pairing Code */}
        <Tabs
          value={activeTab}
          onValueChange={(val) => setActiveTab(val as 'qr' | 'pairing')}
          className="space-y-5"
        >
          <TabList
            aria-label="WhatsApp device authentication methods"
            className="gap-2 p-1 rounded-xl bg-[#081419] border border-control-rim"
          >
            <Tab
              value="qr"
              className="flex-1 py-2 text-xs font-semibold rounded-lg transition-all flex items-center justify-center gap-2"
              activeClassName="bg-brand-gradient text-white shadow-md"
              inactiveClassName="text-white/60 hover:text-white"
            >
              <QrIcon className="w-4 h-4" aria-hidden="true" />
              <span>Scan QR Code</span>
            </Tab>

            <Tab
              value="pairing"
              className="flex-1 py-2 text-xs font-semibold rounded-lg transition-all flex items-center justify-center gap-2"
              activeClassName="bg-brand-gradient text-ink-on-brand font-bold shadow-md"
              inactiveClassName="text-ink-dim hover:text-white"
            >
              <Smartphone className="w-4 h-4" aria-hidden="true" />
              <span>8-Digit Pairing Code</span>
            </Tab>
          </TabList>

          {/* Tab 1: QR Code View */}
          <TabPanel value="qr" className="space-y-4 text-center">
            <style>{`
              @keyframes qrScanLine {
                0% { top: 6%; opacity: 0; }
                15% { opacity: 0.9; }
                85% { opacity: 0.9; }
                100% { top: 90%; opacity: 0; }
              }
              .animate-qr-scan {
                animation: qrScanLine 2.5s ease-in-out infinite;
              }
              @media (prefers-reduced-motion: reduce) {
                .animate-qr-scan {
                  animation: none;
                }
              }
            `}</style>

            <p className="text-xs text-slate-300">
              Open WhatsApp on your mobile phone &gt; Settings &gt; Linked Devices &gt; Link a Device, and scan the QR code below:
            </p>

            {/* Spacious, High-Res QR Card with Target Brackets & Laser Scan */}
            <div className="relative mx-auto w-72 h-72 sm:w-80 sm:h-80 bg-white rounded-3xl p-5 border border-white/20 shadow-[0_0_50px_rgba(240,90,40,0.25)] flex items-center justify-center overflow-hidden">
              {/* High-tech Corner Target Brackets */}
              <div className="absolute top-2 left-2 w-6 h-6 border-t-4 border-l-4 border-[#f05a28] rounded-tl-xl pointer-events-none z-10" />
              <div className="absolute top-2 right-2 w-6 h-6 border-t-4 border-r-4 border-[#f05a28] rounded-tr-xl pointer-events-none z-10" />
              <div className="absolute bottom-2 left-2 w-6 h-6 border-b-4 border-l-4 border-[#f05a28] rounded-bl-xl pointer-events-none z-10" />
              <div className="absolute bottom-2 right-2 w-6 h-6 border-b-4 border-r-4 border-[#f05a28] rounded-br-xl pointer-events-none z-10" />

              {loadingQr && !qrCodeData ? (
                <div className="flex flex-col items-center justify-center text-slate-800 space-y-3">
                  <RefreshCw className="w-10 h-10 animate-spin motion-reduce:animate-none text-[#f05a28]" aria-hidden="true" />
                  <span className="text-xs font-mono font-semibold text-slate-600">Generating HD QR Code...</span>
                </div>
              ) : qrError && !qrCodeData ? (
                <div className="p-4 text-center text-xs text-rose-600 space-y-3">
                  <AlertCircle className="w-8 h-8 mx-auto text-rose-500" aria-hidden="true" />
                  <span className="block font-medium">{qrError}</span>
                  <button
                    type="button"
                    onClick={() => fetchQr()}
                    className="px-4 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg font-bold text-xs shadow-sm transition-all"
                  >
                    Retry Fetching QR
                  </button>
                </div>
              ) : qrCodeData ? (
                <div className="relative w-full h-full flex items-center justify-center">
                  <img
                    src={qrCodeData}
                    alt="WhatsApp Gateway QR Code"
                    className="w-full h-full object-contain block mx-auto rounded-xl"
                  />
                  {/* Subtle Laser Scanner Animation Line */}
                  {!isScanPaused && (
                    <div
                      data-testid="qr-scan-laser"
                      aria-hidden="true"
                      className="absolute left-1 right-1 h-1 bg-gradient-to-r from-transparent via-[#f05a28] to-transparent shadow-[0_0_12px_#f05a28] animate-qr-scan motion-reduce:animate-none pointer-events-none z-20"
                    />
                  )}
                </div>
              ) : (
                <span className="text-xs text-slate-500">QR Code Unavailable</span>
              )}
            </div>

            {/* QR Refetch Counter & Motion Control */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-[#081419] border border-white/10 text-xs font-mono">
              <span className="text-white/60 flex items-center gap-2">
                <RefreshCw
                  className={`w-4 h-4 ${loadingQr ? 'animate-spin motion-reduce:animate-none text-[#ff8c5a]' : 'text-slate-400'}`}
                  aria-hidden="true"
                />
                Auto-refreshes in <span className="text-[#ff8c5a] font-bold">{qrRefreshSeconds}s</span>
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  aria-pressed={isScanPaused}
                  onClick={() => setIsScanPaused((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-white/80 hover:text-white text-[11px] font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-[#ff8c5a]"
                >
                  {isScanPaused ? (
                    <>
                      <Play className="w-3 h-3" aria-hidden="true" />
                      <span>Resume Scan Animation</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-3 h-3" aria-hidden="true" />
                      <span>Pause Scan Animation</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => fetchQr()}
                  disabled={loadingQr}
                  className="text-[#ff8c5a] hover:text-[#ffa77f] font-bold underline transition-colors"
                >
                  Refresh Now
                </button>
              </div>
            </div>
          </TabPanel>

          {/* Tab 2: 8-Digit Pairing Code Fallback */}
          <TabPanel value="pairing" className="space-y-4">
            <p className="text-xs text-slate-300">
              Link via Phone Number: Enter your WhatsApp phone number to request an 8-character pairing code:
            </p>

            <form onSubmit={handleRequestPairingCode} className="space-y-3">
              <FormField label="Phone Number (International digits only, no + or spaces):">
                {(fieldProps) => (
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Phone className="w-4 h-4 text-ink-dim absolute left-3 top-3" aria-hidden="true" />
                      <input
                        {...fieldProps}
                        type="text"
                        value={phoneNumberInput}
                        onChange={(e) => setPhoneNumberInput(e.target.value)}
                        placeholder="e.g. 628123456789 or 14155550123"
                        aria-invalid={Boolean(pairingError) || undefined}
                        className="w-full bg-[#081419] border border-control-rim rounded-xl pl-9 pr-3 py-2.5 text-xs text-white font-mono focus:border-[#f05a28]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={pairingLoading || !phoneNumberInput.trim()}
                      className="px-4 py-2.5 text-xs font-bold rounded-xl bg-brand-gradient hover:opacity-90 text-ink-on-brand disabled:opacity-40 transition-all flex items-center gap-1.5 shrink-0"
                    >
                      {pairingLoading ? (
                        <>
                          <RefreshCw className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                          <span className="sr-only">Generating pairing code</span>
                        </>
                      ) : (
                        <span>Get Code</span>
                      )}
                    </button>
                  </div>
                )}
              </FormField>
            </form>

            {/* Error Message */}
            {pairingError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" aria-hidden="true" />
                <span>{pairingError}</span>
              </div>
            )}

            {/* Formatted Pairing Code Result Display */}
            {pairingCodeResult && (
              <div className="p-4 rounded-xl bg-[#081419] border border-[#10b981]/40 text-center space-y-2">
                <span className="text-[11px] text-white/60 uppercase font-mono block">
                  Your 8-Character WhatsApp Pairing Code:
                </span>
                <div className="flex items-center justify-center gap-3">
                  <span className="text-2xl font-black font-mono tracking-widest text-[#10b981] bg-[#10b981]/10 px-4 py-2 rounded-xl border border-[#10b981]/30">
                    {pairingCodeResult.slice(0, 4)} - {pairingCodeResult.slice(4)}
                  </span>
                  <IconButton
                    onClick={handleCopyPairingCode}
                    aria-label={copiedCode ? 'Pairing code copied' : 'Copy pairing code'}
                    className="p-2 rounded-lg bg-white/10 hover:bg-white/20 border border-white/40 text-white transition-colors"
                    title="Copy code"
                  >
                    {copiedCode ? <Check className="w-5 h-5 text-emerald-400" /> : <Copy className="w-5 h-5" />}
                  </IconButton>
                </div>
                <p className="text-[11px] text-slate-400">
                  Open WhatsApp on phone &gt; Linked Devices &gt; Link with phone number instead &gt; Type code above.
                </p>
              </div>
            )}
          </TabPanel>
        </Tabs>

        {/* Footer info note */}
        <div className="p-3 rounded-xl bg-[#081419] border border-white/5 text-[11px] text-ink-dim flex items-start gap-2">
          <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <span>
            Once linked, WhatsApp session status will automatically transition from <code className="text-amber-300">qr_ready</code> to <code className="text-emerald-400 font-bold">ready</code>.
          </span>
        </div>
      </div>
    </div>
  );
}
