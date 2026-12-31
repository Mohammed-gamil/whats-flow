'use client';

import React, { useState } from 'react';
import {
  Play,
  QrCode,
  LogOut,
  Trash2,
  AlertOctagon,
  Phone,
  User,
  Clock,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Zap,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';
import { OpenWaSessionDto, SessionStatus } from '@/types/openwa-session';
import { OpenWaClient } from '@/lib/openwa-client';
import { OpenWaQrPairingModal } from './OpenWaQrPairingModal';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface OpenWaSessionCardProps {
  session: OpenWaSessionDto;
  baseUrl: string;
  apiKey: string;
  onRefresh: () => void;
  onActionError?: (msg: string) => void;
}

export function OpenWaSessionCard({
  session,
  baseUrl,
  apiKey,
  onRefresh,
  onActionError,
}: OpenWaSessionCardProps) {
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [showQrModal, setShowQrModal] = useState<boolean>(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<boolean>(false);
  const [showForceKillConfirm, setShowForceKillConfirm] = useState<boolean>(false);

  const client = new OpenWaClient(baseUrl, apiKey);
  const statusLower = (session.status || '').toLowerCase();

  // Status Badge Colors & Labels
  const getStatusBadge = () => {
    switch (statusLower) {
      case 'ready':
      case 'working':
      case 'connected':
        return {
          label: 'Connected',
          className: 'bg-[#E7FCE3] text-[#111B21] border-[#111B21] dark:bg-[#005C4B] dark:text-[#E9EDEF] dark:border-[#00A884] font-semibold',
          icon: <CheckCircle2 className="w-3.5 h-3.5 text-[#008069] dark:text-[#25D366]" />,
        };
      case 'qr_ready':
        return {
          label: 'Scan QR Code',
          className: 'wa-alert-warn font-semibold',
          icon: <QrCode className="w-3.5 h-3.5" />,
        };
      case 'authenticating':
        return {
          label: 'Authenticating...',
          className: 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border-[var(--wa-border-ink)] font-medium',
          icon: <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#008069]" />,
        };
      case 'initializing':
        return {
          label: 'Starting engine...',
          className: 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border-[var(--wa-border-ink)] font-medium',
          icon: <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#008069]" />,
        };
      case 'created':
        return {
          label: 'Created',
          className: 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)] font-medium',
          icon: <Clock className="w-3.5 h-3.5" />,
        };
      case 'disconnected':
        return {
          label: 'Disconnected',
          className: 'wa-alert-error font-medium',
          icon: <AlertCircle className="w-3.5 h-3.5" />,
        };
      case 'action_required':
        return {
          label: 'Action Required',
          className: 'wa-alert-warn font-semibold',
          icon: <AlertTriangle className="w-3.5 h-3.5" />,
        };
      case 'failed':
      default:
        return {
          label: statusLower ? statusLower.toUpperCase() : 'Failed',
          className: 'wa-alert-error font-semibold',
          icon: <AlertOctagon className="w-3.5 h-3.5" />,
        };
    }
  };

  const badge = getStatusBadge();

  // Action Handlers
  const handleStart = async () => {
    setLoadingAction('start');
    try {
      await client.startSession(session.id);
      onRefresh();
    } catch (err: any) {
      if (onActionError) onActionError(err.message || 'Failed to start session.');
    } finally {
      setLoadingAction(null);
    }
  };

  const handleStop = async () => {
    setLoadingAction('stop');
    try {
      await client.stopSession(session.id);
      onRefresh();
    } catch (err: any) {
      if (onActionError) onActionError(err.message || 'Failed to disconnect session.');
    } finally {
      setLoadingAction(null);
    }
  };

  const handleLogout = async () => {
    setLoadingAction('logout');
    try {
      await client.logoutSession(session.id);
      onRefresh();
    } catch (err: any) {
      if (onActionError) onActionError(err.message || 'Failed to log out session.');
    } finally {
      setLoadingAction(null);
    }
  };

  const handleForceKill = () => {
    setShowForceKillConfirm(true);
  };

  const handleForceKillConfirmed = async () => {
    setLoadingAction('force-kill');
    try {
      await client.forceKillSession(session.id);
      setShowForceKillConfirm(false);
      onRefresh();
    } catch (err: any) {
      if (onActionError) onActionError(err.message || 'Failed to force-kill session.');
    } finally {
      setLoadingAction(null);
    }
  };

  const handleDelete = async () => {
    setLoadingAction('delete');
    try {
      await client.deleteSession(session.id);
      setShowDeleteConfirm(false);
      onRefresh();
    } catch (err: any) {
      if (onActionError) onActionError(err.message || 'Failed to delete session.');
    } finally {
      setLoadingAction(null);
    }
  };

  // Inline QR state when status is qr_ready
  const [inlineQrCode, setInlineQrCode] = useState<string | null>(null);
  const [inlineQrLoading, setInlineQrLoading] = useState<boolean>(false);

  React.useEffect(() => {
    if (statusLower === 'qr_ready') {
      const fetchInlineQr = async () => {
        setInlineQrLoading(true);
        try {
          const res = await client.fetchQrCode(session.id);
          if (res && res.qrCode) {
            setInlineQrCode(res.qrCode);
          }
        } catch (e) {
          // ignore background poll errors
        } finally {
          setInlineQrLoading(false);
        }
      };

      fetchInlineQr();
      const interval = setInterval(fetchInlineQr, 8000);
      return () => clearInterval(interval);
    } else {
      setInlineQrCode(null);
    }
  }, [session.id, statusLower]);

  return (
    <div className="wa-card p-6 space-y-4 relative overflow-hidden flex flex-col justify-between">
      {/* Session Title & Status Badge */}
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2 flex-wrap border-b border-[var(--wa-border)] pb-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-[var(--wa-ink)] flex items-center gap-2 flex-wrap">
              <span className="truncate max-w-full">{session.name}</span>
              {session.engineLoaded && (
                <span className="px-2 py-0.5 rounded-full bg-[#E7FCE3] text-[#111B21] text-[10px] border border-[#111B21]/30 font-medium whitespace-nowrap shrink-0">
                  Active
                </span>
              )}
            </h3>
            <span className="text-[11px] font-mono text-[var(--wa-ink-muted)] block truncate">
              ID: {session.id}
            </span>
          </div>

          <span
            className={`px-2.5 py-1 rounded-full text-[11px] border inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${badge.className}`}
          >
            {badge.icon}
            <span>{badge.label}</span>
          </span>
        </div>

        {/* Details Grid */}
        <div className="grid grid-cols-2 gap-2.5 text-xs pt-1">
          <div className="p-3 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] space-y-0.5">
            <span className="text-[11px] text-[var(--wa-ink-muted)] block">Phone Number</span>
            <span className="text-[var(--wa-ink)] font-semibold flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5 text-[#008069] dark:text-[#25D366]" />
              {session.phone || <span className="text-[var(--wa-ink-muted)] font-normal">Not linked</span>}
            </span>
          </div>

          <div className="p-3 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] space-y-0.5">
            <span className="text-[11px] text-[var(--wa-ink-muted)] block">Profile Name</span>
            <span className="text-[var(--wa-ink)] font-semibold flex items-center gap-1.5">
              <User className="w-3.5 h-3.5 text-[#008069] dark:text-[#25D366]" />
              {session.pushName || <span className="text-[var(--wa-ink-muted)] font-normal">N/A</span>}
            </span>
          </div>
        </div>

        {/* PROMINENT INLINE QR DISPLAY PANEL (When status is qr_ready) */}
        {statusLower === 'qr_ready' && (
          <div className="p-4 rounded-2xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border-ink)] space-y-3 text-center">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[var(--wa-ink)] font-semibold flex items-center gap-1.5">
                <QrCode className="w-4 h-4 text-[#008069]" />
                Scan to link device:
              </span>
              <button
                onClick={() => setShowQrModal(true)}
                className="text-xs wa-link font-medium cursor-pointer"
              >
                Use pairing code
              </button>
            </div>

            {/* Spacious, Unclipped Pure-White QR Box Container */}
            <div className="relative mx-auto w-60 h-60 bg-white rounded-2xl p-4 border border-[var(--wa-border-strong)] flex items-center justify-center overflow-hidden">
              {inlineQrLoading && !inlineQrCode ? (
                <div className="flex flex-col items-center justify-center space-y-2 text-[#54656F]">
                  <RefreshCw className="w-8 h-8 animate-spin text-[#008069]" />
                  <span className="text-xs font-medium">Loading QR Code...</span>
                </div>
              ) : inlineQrCode ? (
                <img
                  src={inlineQrCode}
                  alt="WhatsApp QR Code"
                  className="w-full h-full object-contain block mx-auto rounded-lg"
                />
              ) : (
                <span className="text-xs text-[#54656F]">QR Code Generating...</span>
              )}
            </div>

            <p className="text-[11px] text-[var(--wa-ink-muted)]">
              Open WhatsApp on phone &gt; Linked Devices &gt; Scan QR code above
            </p>
          </div>
        )}

        {/* Error message callout if present */}
        {session.lastError && (
          <div className="p-3 rounded-xl wa-alert-error text-[11px] flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-all">{session.lastError}</span>
          </div>
        )}
      </div>

      {/* Action Buttons Row */}
      <div className="pt-3 border-t border-[var(--wa-border)] flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          {statusLower === 'created' || statusLower === 'disconnected' || !session.engineLoaded ? (
            <button
              onClick={handleStart}
              disabled={loadingAction !== null}
              className="px-4 py-1.5 text-xs wa-pill-primary disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
            >
              {loadingAction === 'start' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>Start Session</span>
            </button>
          ) : null}

          {statusLower === 'qr_ready' || statusLower === 'initializing' ? (
            <button
              onClick={() => setShowQrModal(true)}
              className="px-4 py-1.5 text-xs wa-pill-primary flex items-center gap-1.5 cursor-pointer"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>Scan QR / Pair</span>
            </button>
          ) : null}

          {session.engineLoaded || statusLower === 'ready' || statusLower === 'authenticating' ? (
            <button
              onClick={handleStop}
              disabled={loadingAction !== null}
              className="px-3.5 py-1.5 text-xs wa-pill-secondary disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
              title="Stop engine process (keeps session record)"
            >
              {loadingAction === 'stop' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <LogOut className="w-3.5 h-3.5" />
              )}
              <span>Disconnect</span>
            </button>
          ) : null}
        </div>

        <button
          onClick={() => setShowDeleteConfirm(true)}
          disabled={loadingAction !== null}
          className="px-3.5 py-1.5 text-xs rounded-full wa-alert-error font-medium hover:opacity-90 disabled:opacity-40 transition-opacity flex items-center gap-1.5 cursor-pointer"
          title="Delete session permanently"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Delete</span>
        </button>
      </div>

      {/* QR & Pairing Code Modal */}
      {showQrModal && (
        <OpenWaQrPairingModal
          session={session}
          baseUrl={baseUrl}
          apiKey={apiKey}
          onClose={() => setShowQrModal(false)}
          onSessionUpdated={onRefresh}
        />
      )}

      <ConfirmDialog
        isOpen={showForceKillConfirm}
        title="Force-kill engine process?"
        description="Send SIGKILL to this session engine process. Use only if the session is stuck or unresponsive."
        confirmLabel="Force Kill"
        cancelLabel="Cancel"
        variant="warning"
        isLoading={loadingAction === 'force-kill'}
        onConfirm={() => void handleForceKillConfirmed()}
        onCancel={() => setShowForceKillConfirm(false)}
      />

      {/* Delete Confirmation Modal Dialog */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="wa-card max-w-sm w-full p-6 space-y-4">
            <div className="flex items-center gap-3 text-[#991B1B] dark:text-[#FECDD3]">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h4 className="text-base font-semibold text-[var(--wa-ink)]">Delete session?</h4>
            </div>

            <p className="text-xs text-[var(--wa-ink-muted)] leading-relaxed">
              Permanently delete session{' '}
              <strong className="text-[var(--wa-ink)] font-mono">{session.name}</strong> ({session.id})?
              This unregisters it from the WhatsApp Gateway.
            </p>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--wa-border)]">
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="px-4 py-2 text-xs wa-pill-secondary cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={loadingAction === 'delete'}
                className="px-4 py-2 text-xs font-semibold rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white disabled:opacity-50 transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                {loadingAction === 'delete' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
