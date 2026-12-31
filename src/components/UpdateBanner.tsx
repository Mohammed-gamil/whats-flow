'use client';

import React, { useEffect, useState } from 'react';
import { openSafeExternalUrl, sanitizeExternalUrl } from '@/lib/safe-url';
import {
  Download,
  RefreshCw,
  AlertTriangle,
  X,
  ExternalLink,
  CheckCircle2,
  FolderOpen,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
} from 'lucide-react';

interface UpdateInfo {
  currentVersion?: string;
  latestVersion?: string;
  minRequiredVersion?: string;
  updateAvailable?: boolean;
  forceUpdate?: boolean;
  downloadUrl?: string;
  releaseNotes?: string;
  expectedSize?: number;
  source?: string;
}

interface DownloadProgress {
  percent: number;
  received: number;
  total: number;
  speedBps: number;
  etaSeconds: number | null;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.round(bytes / 1024)} KB`;
  return `${mb.toFixed(1)} MB`;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${seconds}s left`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s}s left`;
}

export function UpdateBanner() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [status, setStatus] = useState<string>('idle');
  const [progress, setProgress] = useState<DownloadProgress>({
    percent: 0,
    received: 0,
    total: 0,
    speedBps: 0,
    etaSeconds: null,
  });
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [dismissed, setDismissed] = useState<boolean>(false);
  const [showNotes, setShowNotes] = useState<boolean>(false);

  const electronAPI = typeof window !== 'undefined' ? (window as any)?.electronAPI : null;
  const hasDesktopUpdater = Boolean(electronAPI?.downloadUpdate);

  useEffect(() => {
    fetch('/api/updates', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        if (d?.success) {
          setInfo(d);
          if (d.updateAvailable || d.forceUpdate) {
            setStatus((prev) => (prev === 'idle' ? 'available' : prev));
          }
        }
      })
      .catch(() => {});

    const onUpdateStatus = electronAPI?.onUpdateStatus;
    if (typeof onUpdateStatus === 'function') {
      return onUpdateStatus((evt: any) => {
        if (!evt?.status) return;
        setStatus(evt.status);
        if (evt.status !== 'error') setErrorMsg('');
        if (evt.error) setErrorMsg(String(evt.error));

        if (evt.status === 'downloading' || evt.status === 'verifying' || evt.status === 'downloaded') {
          setProgress((prev) => ({
            percent: typeof evt.percent === 'number' ? evt.percent : prev.percent,
            received: typeof evt.received === 'number' ? evt.received : prev.received,
            total: typeof evt.total === 'number' && evt.total > 0 ? evt.total : prev.total,
            speedBps: typeof evt.speedBps === 'number' ? evt.speedBps : prev.speedBps,
            etaSeconds: evt.etaSeconds !== undefined ? evt.etaSeconds : prev.etaSeconds,
          }));
        }

        if (evt.version) {
          setInfo((prev) => ({
            ...prev,
            currentVersion: evt.currentVersion || prev?.currentVersion,
            latestVersion: evt.version || prev?.latestVersion,
            minRequiredVersion: evt.minRequiredVersion || prev?.minRequiredVersion,
            updateAvailable:
              evt.status === 'available' ||
              evt.status === 'downloading' ||
              evt.status === 'verifying' ||
              evt.status === 'downloaded'
                ? true
                : prev?.updateAvailable,
            forceUpdate: evt.forceUpdate ?? prev?.forceUpdate,
            downloadUrl: evt.downloadUrl || prev?.downloadUrl,
            expectedSize: evt.expectedSize || prev?.expectedSize,
            releaseNotes: evt.releaseNotes || prev?.releaseNotes,
            source: evt.source || prev?.source,
          }));
        }
      });
    }
  }, [electronAPI]);

  const safeDownloadUrl = sanitizeExternalUrl(info?.downloadUrl, { allowLocalHttp: true });

  const handleDownload = () => {
    setErrorMsg('');
    setDismissed(false);
    if (hasDesktopUpdater) {
      electronAPI.downloadUpdate();
    } else if (safeDownloadUrl) {
      openSafeExternalUrl(safeDownloadUrl);
    }
  };

  const handleCancel = () => {
    if (electronAPI?.cancelUpdate) {
      electronAPI.cancelUpdate();
    }
  };

  const handleInstall = () => {
    if (electronAPI?.installUpdate) {
      electronAPI.installUpdate();
    }
  };

  const handleOpenFolder = () => {
    if (electronAPI?.openUpdateFolder) {
      electronAPI.openUpdateFolder();
    }
  };

  const isForce = Boolean(info?.forceUpdate);
  const isBusy = status === 'downloading' || status === 'verifying';
  const showBanner =
    isForce ||
    ((info?.updateAvailable || isBusy || status === 'downloaded' || Boolean(errorMsg)) &&
      !dismissed);

  if (!showBanner || !info) return null;

  const progressText = [
    progress.total > 0
      ? `${formatBytes(progress.received)} / ${formatBytes(progress.total)}`
      : progress.received > 0
      ? formatBytes(progress.received)
      : '',
    progress.speedBps > 0 ? `${formatBytes(progress.speedBps)}/s` : '',
    formatEta(progress.etaSeconds),
  ]
    .filter(Boolean)
    .join(' · ');

  // Forced Update Modal (Quart Warm Alabaster / Matte Charcoal)
  if (isForce) {
    return (
      <div className="fixed inset-0 z-[60] bg-[var(--wa-cream)]/95 backdrop-blur-sm flex items-center justify-center p-4">
        <div className="w-full max-w-lg wa-card p-7 space-y-5 shadow-xl border border-[var(--wa-border-strong)]">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="space-y-1 min-w-0">
              <span className="quart-eyebrow">REQUIRED UPDATE</span>
              <h2 className="quart-heading text-2xl text-[var(--wa-ink)] leading-tight">
                Update to v{info.latestVersion}
              </h2>
              <p className="text-xs text-[var(--wa-ink-muted)] tabular-nums">
                Installed v{info.currentVersion} · Minimum required v{info.minRequiredVersion}
              </p>
            </div>
          </div>

          {info.releaseNotes && (
            <div className="p-3.5 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] text-xs text-[var(--wa-ink)] whitespace-pre-wrap max-h-40 overflow-y-auto leading-relaxed">
              {info.releaseNotes}
            </div>
          )}

          {isBusy && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-[var(--wa-ink-muted)] tabular-nums">
                <span>
                  {status === 'verifying' ? 'Verifying installer integrity…' : 'Downloading update…'}
                </span>
                <span className="font-mono font-semibold text-[var(--wa-ink)]">{progress.percent}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-[var(--wa-panel-alt)] overflow-hidden">
                <div
                  className="h-full bg-[#1D63FF] transition-all duration-200"
                  style={{ width: `${Math.max(status === 'verifying' ? 100 : progress.percent, 4)}%` }}
                />
              </div>
              {status === 'downloading' && progressText && (
                <p className="text-[11px] font-mono text-[var(--wa-ink-muted)] tabular-nums">
                  {progressText}
                </p>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl wa-alert-error text-xs space-y-2">
              <p>{errorMsg}</p>
              {hasDesktopUpdater && (
                <button
                  type="button"
                  onClick={handleOpenFolder}
                  className="underline font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Open updates folder</span>
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-2.5 flex-wrap">
            {status === 'downloaded' ? (
              <button
                type="button"
                onClick={handleInstall}
                className="flex-1 py-2.5 px-5 rounded-full bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Install &amp; Restart</span>
              </button>
            ) : status === 'downloading' ? (
              <button
                type="button"
                onClick={handleCancel}
                className="flex-1 py-2.5 px-5 rounded-full wa-pill-secondary font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <X className="w-4 h-4" />
                <span>Cancel Download</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={status === 'verifying' || (!hasDesktopUpdater && !safeDownloadUrl)}
                onClick={handleDownload}
                className="flex-1 py-2.5 px-5 rounded-full bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {status === 'verifying' ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>{errorMsg ? 'Retry Download' : `Download v${info.latestVersion}`}</span>
              </button>
            )}

            {safeDownloadUrl && (
              <a
                href={safeDownloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2.5 rounded-full wa-pill-secondary text-xs font-semibold flex items-center gap-1.5"
              >
                <span>Browser</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Non-blocking Top Update Bar (Quart Design System)
  return (
    <div className="w-full px-4 py-2.5 bg-[var(--wa-panel)] border-b border-[var(--wa-border-strong)] text-[var(--wa-ink)] text-xs space-y-2">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <span className="w-2 h-2 rounded-full bg-[#1D63FF] shrink-0" />
          <span className="font-semibold whitespace-nowrap">
            {status === 'downloaded'
              ? `Update v${info.latestVersion} ready to install`
              : status === 'verifying'
              ? `Verifying v${info.latestVersion}…`
              : `Update v${info.latestVersion} available`}
          </span>
          {info.currentVersion && (
            <span className="px-2 py-0.5 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] text-[10px] font-mono text-[var(--wa-ink-muted)] tabular-nums whitespace-nowrap hidden sm:inline">
              v{info.currentVersion} → v{info.latestVersion}
            </span>
          )}
          {status === 'downloaded' && (
            <span className="inline-flex items-center gap-1 text-[10px] text-[#008069] dark:text-[#25D366] font-medium whitespace-nowrap">
              <ShieldCheck className="w-3 h-3" /> Verified
            </span>
          )}
          {info.releaseNotes && (
            <button
              type="button"
              onClick={() => setShowNotes((v) => !v)}
              className="text-[11px] text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
            >
              <span>Release notes</span>
              {showNotes ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {status === 'downloading' ? (
            <>
              <span className="text-[11px] font-mono text-[var(--wa-ink-muted)] tabular-nums hidden md:inline">
                {progressText || `${progress.percent}%`}
              </span>
              <button
                type="button"
                onClick={handleCancel}
                className="px-3 py-1 rounded-full wa-pill-secondary text-[11px] font-medium cursor-pointer"
              >
                Cancel
              </button>
            </>
          ) : status === 'verifying' ? (
            <span className="px-3 py-1 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] font-medium inline-flex items-center gap-1.5">
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span>Verifying…</span>
            </span>
          ) : status === 'downloaded' ? (
            <button
              type="button"
              onClick={handleInstall}
              className="px-3.5 py-1 rounded-full bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] font-semibold cursor-pointer inline-flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Install &amp; Restart</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleDownload}
              className="px-3.5 py-1 rounded-full bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] font-semibold cursor-pointer inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{errorMsg ? 'Retry' : 'Download'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="p-1 rounded-full hover:bg-[var(--wa-hover)] text-[var(--wa-ink-muted)] cursor-pointer"
            title="Dismiss update notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {status === 'downloading' && (
        <div className="h-1 w-full rounded-full bg-[var(--wa-panel-alt)] overflow-hidden">
          <div
            className="h-full bg-[#1D63FF] transition-all duration-200"
            style={{ width: `${Math.max(progress.percent, 3)}%` }}
          />
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-[#991B1B] dark:text-[#FCA5A5] bg-[#FEF2F2] dark:bg-[#450A0A]/60 px-3 py-1.5 rounded-lg border border-[#DC2626]/30">
          <span className="truncate">{errorMsg}</span>
          {hasDesktopUpdater && (
            <button
              type="button"
              onClick={handleOpenFolder}
              className="underline font-semibold whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1"
            >
              <FolderOpen className="w-3 h-3" />
              <span>Open folder</span>
            </button>
          )}
        </div>
      )}

      {showNotes && info.releaseNotes && (
        <div className="p-3 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] text-[11px] text-[var(--wa-ink)] whitespace-pre-wrap max-h-36 overflow-y-auto leading-relaxed">
          {info.releaseNotes}
        </div>
      )}
    </div>
  );
}
