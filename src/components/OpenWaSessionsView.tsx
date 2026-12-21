'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Plus,
  RefreshCw,
  Search,
  CheckCircle2,
  AlertCircle,
  ShieldAlert,
  Layers,
  QrCode,
  Smartphone,
  Ban,
  Trash2,
  X,
  WifiOff,
} from 'lucide-react';
import { OpenWaSessionDto } from '@/types/openwa-session';
import { OpenWaSessionCard } from './OpenWaSessionCard';
import { CreateSessionModal } from './CreateSessionModal';

interface DisconnectAlert {
  id: string;
  name: string;
  phone?: string | null;
  status: string;
  detectedAt: string;
}

interface DncEntry {
  id: string;
  phone: string;
  reason?: string;
  source?: string;
  createdAt?: string;
}

function isWorkingStatus(status?: string | null): boolean {
  const st = (status || '').toLowerCase();
  return st === 'ready' || st === 'working' || st === 'connected' || st === 'authenticated';
}

function isDroppedStatus(status?: string | null): boolean {
  const st = (status || '').toLowerCase();
  return st === 'disconnected' || st === 'action_required' || st === 'failed' || st === 'stopped';
}

export function OpenWaSessionsView() {
  const [sessions, setSessions] = useState<OpenWaSessionDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [gatewayReachable, setGatewayReachable] = useState<boolean | null>(null);
  const [bootGraceExpired, setBootGraceExpired] = useState<boolean>(false);
  const hasConnectedOnceRef = useRef<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [isLivePolling, setIsLivePolling] = useState<boolean>(true);
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);

  // Disconnect alert tracking
  const [disconnectAlerts, setDisconnectAlerts] = useState<DisconnectAlert[]>([]);
  const prevStatusMapRef = useRef<Record<string, string>>({});

  // DNC / Opt-Out Blacklist Drawer state
  const [showDncDrawer, setShowDncDrawer] = useState<boolean>(false);
  const [dncEntries, setDncEntries] = useState<DncEntry[]>([]);
  const [dncLoading, setDncLoading] = useState<boolean>(false);
  const [dncError, setDncError] = useState<string | null>(null);
  const [dncSearch, setDncSearch] = useState<string>('');
  const [newDncPhone, setNewDncPhone] = useState<string>('');
  const [newDncReason, setNewDncReason] = useState<string>('manual');
  const [dncActionLoading, setDncActionLoading] = useState<boolean>(false);

  const pollingTimerRef = useRef<NodeJS.Timeout | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const notifyDisconnectDesktop = useCallback((session: OpenWaSessionDto) => {
    fetch('/api/electron/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'WhatsApp Session Disconnected',
        message: `Session "${session.name}" (${session.phone || session.id}) changed to ${session.status}. Please reconnect.`,
        type: 'warning',
      }),
    }).catch(() => {});
  }, []);

  const checkSessionDrops = useCallback(
    (nextSessions: OpenWaSessionDto[]) => {
      const prevMap = prevStatusMapRef.current;
      const nextMap: Record<string, string> = {};
      const newDrops: DisconnectAlert[] = [];
      const recoveredIds = new Set<string>();

      nextSessions.forEach((s) => {
        const prevStatus = prevMap[s.id];
        if (prevStatus && isWorkingStatus(prevStatus) && isDroppedStatus(s.status)) {
          newDrops.push({
            id: s.id,
            name: s.name,
            phone: s.phone,
            status: s.status,
            detectedAt: new Date().toLocaleTimeString(),
          });
          notifyDisconnectDesktop(s);
          void fetch('/api/telemetry', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event: 'session_disconnect' }),
          }).catch(() => {});
        } else if (isWorkingStatus(s.status)) {
          recoveredIds.add(s.id);
        }
        nextMap[s.id] = s.status;
      });

      prevStatusMapRef.current = nextMap;

      if (newDrops.length > 0 || recoveredIds.size > 0) {
        setDisconnectAlerts((prev) => {
          const remaining = prev.filter(
            (a) => !recoveredIds.has(a.id) && !newDrops.some((d) => d.id === a.id)
          );
          return [...newDrops, ...remaining];
        });
      }
    },
    [notifyDisconnectDesktop]
  );

  // Fetch all sessions seamlessly via authenticated server proxy endpoint with overlap & abort guard
  const fetchSessionsList = useCallback(
    async (isManual = false) => {
      if (!isManual && inFlightRef.current) {
        return;
      }

      if (isManual && abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightRef.current = true;

      if (isManual) {
        setLoading(true);
        setGlobalError(null);
      }

      try {
        const proxyRes = await fetch('/api/whatsapp/sessions-proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'list' }),
          cache: 'no-store',
          signal: controller.signal,
        });

        const data = await proxyRes.json().catch(() => ({}));
        if (!proxyRes.ok || !data.success) {
          throw new Error(data.error || `Gateway proxy error (Status ${proxyRes.status})`);
        }

        const list: OpenWaSessionDto[] = Array.isArray(data.sessions) ? data.sessions : [];
        setSessions(list);
        setGlobalError(null);
        setGatewayReachable(true);
        hasConnectedOnceRef.current = true;
        setBootGraceExpired(false);
        checkSessionDrops(list);
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setGatewayReachable(false);
        setGlobalError(
          err?.message ||
            'Unable to connect to WhatsApp Gateway server. Please ensure the gateway process is running.'
        );
      } finally {
        if (abortControllerRef.current === controller) {
          inFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [checkSessionDrops]
  );

  // Graceful 35s startup window so cold-booting OpenWA shows a calm loading widget instead of a scary red error
  useEffect(() => {
    const t = setTimeout(() => setBootGraceExpired(true), 35_000);
    return () => clearTimeout(t);
  }, []);

  // Setup live polling (3s while gateway is starting/unreachable, 10s steady-state) with hidden-tab pause
  useEffect(() => {
    fetchSessionsList(true);

    if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);

    if (isLivePolling) {
      const intervalMs = gatewayReachable === false ? 3000 : 10000;
      pollingTimerRef.current = setInterval(() => {
        if (typeof document === 'undefined' || !document.hidden) {
          fetchSessionsList(false);
        }
      }, intervalMs);
    }

    return () => {
      if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, [isLivePolling, gatewayReachable, fetchSessionsList]);

  // DNC Drawer helpers
  const loadDncList = useCallback(async () => {
    setDncLoading(true);
    setDncError(null);
    try {
      const res = await fetch('/api/whatsapp/dnc', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        throw new Error(data.error || `Failed to load DNC list (Status ${res.status})`);
      }
      const list = data.contacts || data.dnc || data.items || data.list || [];
      setDncEntries(Array.isArray(list) ? list : []);
    } catch (err: any) {
      setDncError(err?.message || 'Failed to load DNC blacklist');
    } finally {
      setDncLoading(false);
    }
  }, []);

  useEffect(() => {
    if (showDncDrawer) {
      loadDncList();
    }
  }, [showDncDrawer, loadDncList]);

  const handleAddDnc = async (e: React.FormEvent) => {
    e.preventDefault();
    const phone = newDncPhone.trim();
    if (!phone) return;
    setDncActionLoading(true);
    setDncError(null);
    try {
      const res = await fetch('/api/whatsapp/dnc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone,
          reason: newDncReason.trim() || 'manual',
          source: 'manual',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        throw new Error(data.error || 'Failed to add number to DNC blacklist');
      }
      setNewDncPhone('');
      void fetch('/api/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'dnc_manual_add' }),
      }).catch(() => {});
      await loadDncList();
    } catch (err: any) {
      setDncError(err?.message || 'Failed to add DNC entry');
    } finally {
      setDncActionLoading(false);
    }
  };

  const handleRemoveDnc = async (entry: DncEntry) => {
    setDncActionLoading(true);
    setDncError(null);
    try {
      const res = await fetch(
        `/api/whatsapp/dnc?id=${encodeURIComponent(entry.id)}&phone=${encodeURIComponent(entry.phone)}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: entry.id, phone: entry.phone }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        throw new Error(data.error || 'Failed to remove DNC entry');
      }
      setDncEntries((prev) => prev.filter((item) => item.id !== entry.id && item.phone !== entry.phone));
    } catch (err: any) {
      setDncError(err?.message || 'Failed to remove DNC entry');
    } finally {
      setDncActionLoading(false);
    }
  };

  // Metric Computations
  const totalSessions = sessions.length;
  const readyCount = sessions.filter((s) => isWorkingStatus(s.status)).length;
  const qrReadyCount = sessions.filter(
    (s) => (s.status || '').toLowerCase() === 'qr_ready'
  ).length;
  const issueCount = sessions.filter((s) => isDroppedStatus(s.status)).length;

  // Filtered Sessions List
  const filteredSessions = sessions.filter((s) => {
    const query = searchQuery.toLowerCase().trim();
    const matchQuery =
      !query ||
      s.name.toLowerCase().includes(query) ||
      s.id.toLowerCase().includes(query) ||
      (s.phone && s.phone.includes(query));

    const st = (s.status || '').toLowerCase();
    let matchFilter = true;
    if (filterStatus === 'ready') matchFilter = isWorkingStatus(st);
    if (filterStatus === 'qr_ready') matchFilter = st === 'qr_ready';
    if (filterStatus === 'issues') matchFilter = isDroppedStatus(st);

    return matchQuery && matchFilter;
  });

  const filteredDnc = dncEntries.filter((entry) => {
    const q = dncSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.phone.toLowerCase().includes(q) ||
      (entry.reason || '').toLowerCase().includes(q) ||
      (entry.source || '').toLowerCase().includes(q)
    );
  });

  const isConnectionBootError = Boolean(
    globalError && /offline|starting|connect|econnrefused|port|timeout|fetch failed|unreachable/i.test(globalError)
  );
  const isStartingGateway =
    !hasConnectedOnceRef.current &&
    !bootGraceExpired &&
    (gatewayReachable === null || (gatewayReachable === false && isConnectionBootError));

  // Accurate gateway status badge
  const gatewayBadge = isStartingGateway
    ? {
        label: 'Starting gateway…',
        className: 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border-[var(--wa-border-strong)]',
      }
    : globalError
    ? {
        label: 'Gateway Offline',
        className: 'wa-alert-error',
      }
    : !isLivePolling
    ? {
        label: 'Polling Paused',
        className: 'wa-alert-warn',
      }
    : gatewayReachable === null
    ? {
        label: 'Connecting...',
        className: 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border-[var(--wa-border-strong)]',
      }
    : {
        label: 'Gateway Connected (Live)',
        className: 'wa-alert-mint',
      };

  return (
    <div className="space-y-5 max-w-6xl mx-auto pb-12">
      {/* Top Header Card */}
      <div className="wa-card p-6 md:p-7 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-11 h-11 rounded-full bg-[#25D366] border border-[#111B21] flex items-center justify-center text-[#111B21] shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-[22px] font-normal tracking-tight text-[var(--wa-ink)]">
                Linked devices &amp; sessions
              </h2>
              <span
                className={`px-3 py-0.5 rounded-full text-xs border font-medium ${gatewayBadge.className}`}
              >
                {gatewayBadge.label}
              </span>
            </div>
            <p className="text-xs text-[var(--wa-ink-muted)] mt-0.5">
              Connect WhatsApp numbers via QR code or pairing code and manage Do-Not-Contact numbers.
            </p>
          </div>
        </div>

        {/* Primary Actions & Controls */}
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => setShowCreateModal(true)}
            className="px-5 py-2.5 text-xs wa-pill-primary flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New session</span>
          </button>

          <button
            onClick={() => setShowDncDrawer(true)}
            className="px-4 py-2.5 text-xs wa-pill-secondary flex items-center gap-1.5 cursor-pointer"
            title="View & Manage Do-Not-Contact / Opt-Out Blacklist"
          >
            <Ban className="w-3.5 h-3.5 text-[#991B1B] dark:text-[#FECDD3]" />
            <span>DNC Blacklist</span>
          </button>

          <button
            onClick={() => setIsLivePolling(!isLivePolling)}
            className={`px-4 py-2.5 text-xs rounded-full border transition-all flex items-center gap-1.5 cursor-pointer font-medium ${
              isLivePolling
                ? 'bg-[#E7FCE3] text-[#111B21] border-[#111B21] dark:bg-[#005C4B] dark:text-[#E9EDEF] dark:border-[#00A884]'
                : 'bg-[var(--wa-panel)] text-[var(--wa-ink-muted)] border-[var(--wa-border-ink)]'
            }`}
            title="Toggle automatic status polling every 3 seconds"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLivePolling ? 'animate-spin text-[#008069] dark:text-[#25D366]' : ''}`} />
            <span>{isLivePolling ? 'Live sync ON' : 'Sync paused'}</span>
          </button>

          <button
            onClick={() => fetchSessionsList(true)}
            disabled={loading}
            className="px-4 py-2.5 text-xs wa-pill-secondary flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Disconnect Alert Banner */}
      {disconnectAlerts.length > 0 && (
        <div className="p-4 rounded-[20px] wa-alert-warn space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-xs">
              <WifiOff className="w-4 h-4 shrink-0" />
              <span>Session Disconnect Alert ({disconnectAlerts.length})</span>
            </div>
            <button
              onClick={() => setDisconnectAlerts([])}
              className="text-xs font-medium underline flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Dismiss</span>
            </button>
          </div>
          <div className="space-y-1 pl-6">
            {disconnectAlerts.map((alert) => (
              <p key={alert.id} className="text-xs font-mono">
                • Session <strong>{alert.name}</strong> ({alert.phone || alert.id}) dropped to{' '}
                <strong className="uppercase">{alert.status}</strong> at {alert.detectedAt}. Campaigns using this session pause until reconnected.
              </p>
            ))}
          </div>
        </div>
      )}

      {/* Calm Startup Loading Widget vs. Real Error Banner */}
      {isStartingGateway ? (
        <div className="wa-card p-5 space-y-3 border border-[var(--wa-border-strong)]">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] flex items-center justify-center shrink-0">
                <RefreshCw className="w-4 h-4 text-[#008069] dark:text-[#25D366] animate-spin" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[var(--wa-ink)] flex items-center gap-2">
                  <span>Starting WhatsApp Gateway…</span>
                </div>
                <p className="text-xs text-[var(--wa-ink-muted)] mt-0.5">
                  Initializing your local WhatsApp engine. This usually takes a few seconds — you&apos;ll connect automatically.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void fetchSessionsList(true)}
              className="px-3.5 py-1.5 rounded-full wa-pill-secondary text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
            >
              Retry now
            </button>
          </div>
          <div className="h-1.5 w-full rounded-full bg-[var(--wa-panel-alt)] overflow-hidden">
            <div className="h-full w-2/5 rounded-full bg-[#1D63FF] animate-pulse" />
          </div>
        </div>
      ) : globalError ? (
        <div className="p-4 rounded-[20px] wa-alert-error space-y-1">
          <div className="flex items-center gap-2 font-semibold text-xs">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>WhatsApp Gateway Notice</span>
          </div>
          <p className="text-xs pl-6 leading-relaxed">
            {globalError}
          </p>
        </div>
      ) : null}

      {/* Safety Notice Box */}
      <div className="p-4 rounded-[20px] wa-alert-warn text-xs space-y-1">
        <div className="flex items-center gap-2 font-semibold">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>WhatsApp Safety Notice</span>
        </div>
        <p className="text-xs leading-relaxed pl-6">
          Use a <strong className="underline">dedicated business number</strong> rather than your personal account when running automated campaigns.
        </p>
      </div>

      {/* Unified 4-Column Summary Card (No floating shadow boxes) */}
      <div className="wa-card overflow-hidden grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--wa-border)]">
        <div className="p-5 flex items-center justify-between">
          <div>
            <span className="text-xs text-[var(--wa-ink-muted)] block">Total sessions</span>
            <span className="text-2xl font-normal text-[var(--wa-ink)] block mt-1">{totalSessions}</span>
          </div>
          <div className="w-9 h-9 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] flex items-center justify-center text-[var(--wa-ink-muted)]">
            <Layers className="w-4 h-4" />
          </div>
        </div>

        <div className="p-5 flex items-center justify-between">
          <div>
            <span className="text-xs text-[var(--wa-ink-muted)] block">Connected</span>
            <span className="text-2xl font-normal text-[#008069] dark:text-[#25D366] block mt-1">{readyCount}</span>
          </div>
          <div className="w-9 h-9 rounded-full bg-[#E7FCE3] dark:bg-[#005C4B] border border-[var(--wa-border-ink)] flex items-center justify-center text-[#008069] dark:text-[#25D366]">
            <CheckCircle2 className="w-4 h-4" />
          </div>
        </div>

        <div className="p-5 flex items-center justify-between">
          <div>
            <span className="text-xs text-[var(--wa-ink-muted)] block">QR ready</span>
            <span className="text-2xl font-normal text-[var(--wa-ink)] block mt-1">{qrReadyCount}</span>
          </div>
          <div className="w-9 h-9 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] flex items-center justify-center text-[var(--wa-ink)]">
            <QrCode className="w-4 h-4" />
          </div>
        </div>

        <div className="p-5 flex items-center justify-between">
          <div>
            <span className="text-xs text-[var(--wa-ink-muted)] block">Action needed</span>
            <span className="text-2xl font-normal text-[#991B1B] dark:text-[#FECDD3] block mt-1">{issueCount}</span>
          </div>
          <div className="w-9 h-9 rounded-full bg-[#FEF2F2] dark:bg-[#3B1219] border border-[#DC2626] flex items-center justify-center text-[#991B1B] dark:text-[#FECDD3]">
            <AlertCircle className="w-4 h-4" />
          </div>
        </div>
      </div>

      {/* Search & Filter Bar */}
      {sessions.length > 0 && (
        <div className="wa-card p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[var(--wa-ink-muted)] absolute left-3.5 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search sessions by name or phone number..."
              className="w-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-full pl-10 pr-4 py-1.5 text-xs text-[var(--wa-ink)] focus:outline-none focus:border-[#008069]"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-[var(--wa-ink-muted)]">Status:</span>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-[var(--wa-ink)] text-xs rounded-full px-3.5 py-1.5 focus:outline-none focus:border-[#008069]"
            >
              <option value="all">All ({totalSessions})</option>
              <option value="ready">Connected ({readyCount})</option>
              <option value="qr_ready">QR Ready ({qrReadyCount})</option>
              <option value="issues">Disconnected ({issueCount})</option>
            </select>
          </div>
        </div>
      )}

      {/* Sessions Grid */}
      {loading && sessions.length === 0 ? (
        <div className="p-12 text-center wa-card space-y-3">
          <RefreshCw className="w-8 h-8 animate-spin text-[#008069] mx-auto" />
          <p className="text-xs text-[var(--wa-ink-muted)]">Loading WhatsApp sessions...</p>
        </div>
      ) : filteredSessions.length === 0 ? (
        <div className="p-12 text-center wa-card space-y-4">
          <div className="w-14 h-14 rounded-full bg-[#E7FCE3] dark:bg-[#005C4B] border border-[var(--wa-border-ink)] flex items-center justify-center text-[#008069] dark:text-[#25D366] mx-auto">
            <Layers className="w-6 h-6" />
          </div>
          <div className="max-w-md mx-auto space-y-1">
            <h3 className="text-[20px] font-normal text-[var(--wa-ink)]">No WhatsApp sessions yet</h3>
            <p className="text-xs text-[var(--wa-ink-muted)] leading-relaxed">
              {searchQuery || filterStatus !== 'all'
                ? 'No sessions match your search filters.'
                : 'Create your first WhatsApp session and scan the QR code to get started.'}
            </p>
          </div>

          <button
            onClick={() => setShowCreateModal(true)}
            className="px-6 py-2.5 text-sm wa-pill-primary inline-flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Create your first session</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredSessions.map((session) => (
            <OpenWaSessionCard
              key={session.id}
              session={session}
              baseUrl=""
              apiKey=""
              onRefresh={() => fetchSessionsList(true)}
              onActionError={(err) => setGlobalError(err)}
            />
          ))}
        </div>
      )}

      {/* Create Session Modal */}
      {showCreateModal && (
        <CreateSessionModal
          baseUrl=""
          apiKey=""
          onClose={() => setShowCreateModal(false)}
          onSessionCreated={() => fetchSessionsList(true)}
        />
      )}

      {/* DNC / Opt-Out Blacklist Drawer */}
      {showDncDrawer && (
        <div className="fixed inset-0 z-50 bg-black/50 flex justify-end">
          <div className="w-full max-w-md bg-[var(--wa-panel)] border-l border-[var(--wa-border-ink)] h-full flex flex-col">
            <div className="p-5 border-b border-[var(--wa-border)] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-full wa-alert-error flex items-center justify-center">
                  <Ban className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[var(--wa-ink)]">DNC / Opt-Out Blacklist</h3>
                  <p className="text-[11px] text-[var(--wa-ink-muted)]">
                    Contacts blocked from campaigns &amp; AI auto-replies
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowDncDrawer(false)}
                className="p-2 rounded-full bg-[var(--wa-panel-alt)] hover:bg-[var(--wa-active)] text-[var(--wa-ink-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 border-b border-[var(--wa-border)] space-y-3 bg-[var(--wa-panel-alt)]">
              <form onSubmit={handleAddDnc} className="space-y-2">
                <label className="text-xs font-semibold text-[var(--wa-ink)] block">
                  Add number to Do-Not-Contact list:
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newDncPhone}
                    onChange={(e) => setNewDncPhone(e.target.value)}
                    placeholder="e.g. +14155550199"
                    className="flex-1 bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] rounded-xl px-3 py-2 text-xs text-[var(--wa-ink)] font-mono focus:outline-none focus:border-[#008069]"
                  />
                  <select
                    value={newDncReason}
                    onChange={(e) => setNewDncReason(e.target.value)}
                    className="bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] rounded-xl px-2.5 py-2 text-xs text-[var(--wa-ink)] focus:outline-none"
                  >
                    <option value="manual">Manual</option>
                    <option value="opt_out">Opt-Out</option>
                    <option value="complaint">Complaint</option>
                  </select>
                  <button
                    type="submit"
                    disabled={dncActionLoading || !newDncPhone.trim()}
                    className="px-4 py-2 rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    Block
                  </button>
                </div>
              </form>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[var(--wa-ink-muted)] absolute left-3.5 top-2.5" />
                <input
                  type="text"
                  value={dncSearch}
                  onChange={(e) => setDncSearch(e.target.value)}
                  placeholder="Filter blacklisted numbers..."
                  className="w-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] rounded-full pl-9 pr-3 py-1.5 text-xs text-[var(--wa-ink)] focus:outline-none focus:border-[#008069]"
                />
              </div>

              {dncError && (
                <div className="p-2.5 rounded-xl wa-alert-error text-xs">
                  {dncError}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2 scrollbar-thin">
              {dncLoading ? (
                <div className="p-8 text-center text-xs text-white/50 font-mono space-y-2">
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto text-[#25D366]" />
                  <div>Loading DNC blacklist...</div>
                </div>
              ) : filteredDnc.length === 0 ? (
                <div className="p-8 text-center text-xs text-white/40 font-mono">
                  {dncEntries.length === 0
                    ? 'No contacts are currently on the Do-Not-Contact blacklist.'
                    : 'No entries match your filter.'}
                </div>
              ) : (
                filteredDnc.map((entry) => (
                  <div
                    key={entry.id || entry.phone}
                    className="p-3 rounded-xl bg-[#0b141a] border border-white/10 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-bold text-white truncate">
                        {entry.phone}
                      </div>
                      <div className="text-[10px] text-white/50 font-mono flex items-center gap-2 mt-0.5">
                        <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/25 uppercase">
                          {entry.reason || 'opt_out'}
                        </span>
                        {entry.source && <span>via {entry.source}</span>}
                      </div>
                    </div>
                    <button
                      onClick={() => handleRemoveDnc(entry)}
                      disabled={dncActionLoading}
                      className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-white/50 hover:text-rose-300 transition-colors cursor-pointer"
                      title="Remove from DNC blacklist"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 border-t border-white/10 flex items-center justify-between text-xs text-white/50 font-mono">
              <span>{dncEntries.length} Total Blocked</span>
              <button
                onClick={loadDncList}
                disabled={dncLoading}
                className="text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${dncLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
