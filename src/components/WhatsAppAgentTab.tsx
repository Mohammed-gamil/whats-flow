'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  MessageSquare,
  QrCode,
  RefreshCw,
  Send,
  CheckCircle2,
  Search,
  X,
  Phone,
  Zap,
  User,
  SlidersHorizontal,
  Bot,
  Plus,
  Sparkles,
  Download,
  Tag,
  PauseCircle,
  PlayCircle,
  Flame,
  MessageCircle,
  Award,
  ArrowLeft,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { ModalDialog } from './ui/ModalDialog';

interface GatewaySession {
  id: string;
  name?: string;
  sessionId?: string;
  engine?: string;
  phone?: string | null;
  phoneNumber?: string | null;
  status: string;
  qrCodeUrl?: string;
  updatedAt?: string;
}

interface OutreachMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  body: string;
  senderJid: string;
  createdAt: string;
}

interface WhatsAppOutreach {
  id: string;
  leadId: string;
  leadType: string;
  contactPhone: string;
  recipientName?: string | null;
  status: string;
  initialHook?: string | null;
  sentiment?: string | null;
  leadScore?: number;
  isHumanHandled?: boolean;
  aiPausedUntil?: string | null;
  tags?: string;
  unreadCount?: number;
  updatedAt: string;
  messages: OutreachMessage[];
  session?: {
    id: string;
    sessionId: string;
    phoneNumber?: string | null;
    status: string;
  };
}

type InboxFilterTab = 'all' | 'unread' | 'needs_human' | 'ai_active' | 'qualified';

const PRESET_LEAD_TAGS = ['Hot', 'Follow-up', 'Booked', 'VIP'] as const;

const QUICK_REPLY_SNIPPETS = [
  {
    label: 'Schedule Call',
    text: 'Happy to walk you through a quick 15-minute live demo. What day and time works best for you this week?',
  },
  {
    label: 'Pricing Info',
    text: 'Our commercial plans include unlimited contacts, anti-ban protection, and BYOK AI auto-reply. Would you like me to send the plan breakdown?',
  },
  {
    label: 'Follow-Up',
    text: 'Just following up to see if you had any questions about our previous message or would like to see a quick walkthrough.',
  },
  {
    label: 'Send Proposal',
    text: 'Great — I can prepare a tailored proposal for your team today. Could you confirm your preferred email address?',
  },
];

function timeAgo(dateStr: string) {
  const d = new Date(dateStr);
  const now = new Date();
  const mins = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function parseTagsList(tagsStr?: string | null): string[] {
  if (!tagsStr) return [];
  return Array.from(
    new Set(
      tagsStr
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
    )
  );
}

function isAiPausedForOutreach(o: WhatsAppOutreach): boolean {
  if (o.isHumanHandled) return true;
  if (o.aiPausedUntil) {
    const until = new Date(o.aiPausedUntil);
    if (!Number.isNaN(until.getTime()) && until.getTime() > Date.now()) {
      return true;
    }
  }
  return false;
}

function isGatewaySessionConnected(s?: GatewaySession | null): boolean {
  const st = (s?.status || '').toLowerCase();
  return st === 'ready' || st === 'working' || st === 'connected' || st === 'authenticated';
}

export function WhatsAppAgentTab() {
  const [sessions, setSessions] = useState<GatewaySession[]>([]);
  const [outreaches, setOutreaches] = useState<WhatsAppOutreach[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedOutreachId, setSelectedOutreachId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [dispatchingBatch, setDispatchingBatch] = useState(false);
  const [activeTab, setActiveTab] = useState<'pipeline' | 'sessions' | 'settings'>('pipeline');
  const [searchQuery, setSearchQuery] = useState('');
  const [inboxFilter, setInboxFilter] = useState<InboxFilterTab>('all');
  const [selectedTagFilter, setSelectedTagFilter] = useState<string>('all');

  const [pairingMode, setPairingMode] = useState<'qr' | 'code'>('qr');
  const [pairingPhoneInput, setPairingPhoneInput] = useState('');
  const [pairingCodeResult, setPairingCodeResult] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customPhone, setCustomPhone] = useState('');
  const [customName, setCustomName] = useState('');
  const [customCompany, setCustomCompany] = useState('');
  const [customJobTitle, setCustomJobTitle] = useState('');
  const [customSector, setCustomSector] = useState('');
  const [customHook, setCustomHook] = useState('');
  const [autoSend, setAutoSend] = useState(true);

  const [showDossierModal, setShowDossierModal] = useState(false);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [clientDossier, setClientDossier] = useState<any>(null);

  const [isConnecting, setIsConnecting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const pollInFlightRef = useRef(false);

  const [settings, setSettings] = useState({
    gatewayUrl: 'http://localhost:2785',
    systemPrompt:
      'You are a knowledgeable B2B Sales Representative. Engage leads warmly on WhatsApp, understand their operational goals, answer product and pricing questions accurately, handle objections smoothly, and invite them to book a 15-minute discovery call.',
    delaySeconds: 5,
    autoReply: true,
  });

  // Derive selectedOutreach from latest outreaches array so polling never leaves stale messages/flags
  const selectedOutreach = useMemo(
    () => outreaches.find((o) => o.id === selectedOutreachId) || null,
    [outreaches, selectedOutreachId]
  );

  const generateB2bIntroHook = () => {
    const comp = customCompany.trim() || 'your team';
    const sec = customSector.trim() || 'your industry';
    const nameGreeting = customName.trim() ? ` ${customName.trim()}` : '';
    setCustomHook(
      `Hi${nameGreeting}! 👋\n\nReaching out regarding ${comp}'s growth in ${sec}.\n\nWe help teams automate outbound workflows and customer conversations with full control and zero per-message markup.\n\nWould you be open to a quick 15-minute walkthrough this week?`
    );
  };

  const generateShortFollowUpHook = () => {
    const comp = customCompany.trim() || 'your team';
    const nameGreeting = customName.trim() ? ` ${customName.trim()}` : '';
    setCustomHook(
      `Hello${nameGreeting}, quick question — is ${comp} currently looking to streamline customer outreach and lead follow-ups on WhatsApp? Happy to share a brief overview if helpful.`
    );
  };

  const loadData = useCallback(async (isInitial = false) => {
    if (!isInitial && pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    if (isInitial) setLoading(true);

    try {
      const [sessRes, outRes, setRes] = await Promise.all([
        fetch('/api/whatsapp/sessions-proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'list' }),
          cache: 'no-store',
        })
          .then((r) => r.json())
          .catch(() => ({ success: false })),
        fetch(isInitial ? '/api/whatsapp/outreach?sync=1' : '/api/whatsapp/outreach', { cache: 'no-store' })
          .then((r) => r.json())
          .catch(() => ({ success: false })),
        fetch('/api/whatsapp/settings', { cache: 'no-store' })
          .then((r) => r.json())
          .catch(() => ({ success: false })),
      ]);

      if (sessRes.success && Array.isArray(sessRes.sessions)) {
        setSessions(sessRes.sessions);
      }
      if (outRes.success && Array.isArray(outRes.outreaches)) {
        setOutreaches(outRes.outreaches);
      }
      if (setRes.success && setRes.settings) {
        setSettings((prev) => ({ ...prev, ...setRes.settings }));
      }
    } catch (e) {
      console.error(e);
    } finally {
      pollInFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(true);
    const interval = setInterval(() => loadData(false), 6000);
    return () => clearInterval(interval);
  }, [loadData]);

  // Prevent window page auto-scrolling on state changes
  useEffect(() => {
    if (chatEndRef.current && chatEndRef.current.parentElement) {
      chatEndRef.current.parentElement.scrollTop = chatEndRef.current.parentElement.scrollHeight;
    }
  }, [selectedOutreach?.id, selectedOutreach?.messages?.length]);

  const activeSession =
    sessions.find((s) => isGatewaySessionConnected(s)) || sessions[0] || null;
  const activeSessionId = activeSession?.id || activeSession?.sessionId || 'sales-agent-1';
  const isConnected = isGatewaySessionConnected(activeSession);

  // Fetch QR automatically when in sessions tab and status is qr_ready
  useEffect(() => {
    if (
      activeTab === 'sessions' &&
      activeSession &&
      (activeSession.status || '').toLowerCase() === 'qr_ready'
    ) {
      fetch('/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'qr', id: activeSessionId }),
      })
        .then((r) => r.json())
        .then((res) => {
          if (res.success && res.qr?.qrCode) {
            setQrDataUrl(res.qr.qrCode);
          }
        })
        .catch(() => {});
    } else {
      setQrDataUrl(null);
    }
  }, [activeTab, activeSession?.status, activeSessionId, activeSession]);

  const queuedCount = useMemo(
    () => outreaches.filter((o) => o.status === 'queued').length,
    [outreaches]
  );

  const filterCounts = useMemo(() => {
    const unread = outreaches.filter((o) => (o.unreadCount ?? 0) > 0).length;
    const needsHuman = outreaches.filter((o) => isAiPausedForOutreach(o)).length;
    const aiActive = outreaches.filter(
      (o) => !isAiPausedForOutreach(o) && o.status !== 'closed'
    ).length;
    const qualified = outreaches.filter(
      (o) => o.status === 'qualified' || (o.leadScore ?? 0) >= 60
    ).length;
    return { all: outreaches.length, unread, needsHuman, aiActive, qualified };
  }, [outreaches]);

  const patchOutreach = async (
    id: string,
    payload: Record<string, unknown>,
    successToast?: string
  ) => {
    setUpdatingId(id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/whatsapp/outreach/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Failed to update conversation (${res.status})`);
      }
      if (data.outreach) {
        setOutreaches((prev) =>
          prev.map((o) => (o.id === id ? data.outreach : o))
        );
      }
      if (successToast) {
        setStatusMsg(successToast);
        setTimeout(() => setStatusMsg(null), 2500);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update conversation');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleSelectConversation = (o: WhatsAppOutreach) => {
    setSelectedOutreachId(o.id);
    if ((o.unreadCount ?? 0) > 0) {
      // Optimistically clear unread badge and persist on server
      setOutreaches((prev) =>
        prev.map((item) => (item.id === o.id ? { ...item, unreadCount: 0 } : item))
      );
      void patchOutreach(o.id, { markRead: true });
    }
  };

  const handleStatusChange = async (id: string, newStatus: string) => {
    setOutreaches((prev) =>
      prev.map((o) => (o.id === id ? { ...o, status: newStatus } : o))
    );
    await patchOutreach(id, { status: newStatus }, `Lead status updated to "${newStatus}"`);
  };

  const handleToggleTag = async (o: WhatsAppOutreach, tag: string) => {
    const existing = parseTagsList(o.tags);
    const hasTag = existing.some((t) => t.toLowerCase() === tag.toLowerCase());
    const nextTags = hasTag
      ? existing.filter((t) => t.toLowerCase() !== tag.toLowerCase())
      : [...existing, tag];
    const tagsStr = nextTags.join(',');

    setOutreaches((prev) =>
      prev.map((item) => (item.id === o.id ? { ...item, tags: tagsStr } : item))
    );
    await patchOutreach(o.id, { tags: tagsStr });
  };

  const handleToggleHumanTakeover = async (o: WhatsAppOutreach, pauseAi: boolean) => {
    await patchOutreach(
      o.id,
      pauseAi
        ? { isHumanHandled: true }
        : { isHumanHandled: false, aiPausedUntil: null },
      pauseAi
        ? 'AI paused — Human Takeover active for this conversation.'
        : 'AI Auto-Reply resumed for this conversation.'
    );
  };

  const handleFetchDossier = async (outreachId: string) => {
    setShowDossierModal(true);
    setDossierLoading(true);
    try {
      const res = await fetch(`/api/whatsapp/outreach/${outreachId}/dossier`).then((r) =>
        r.json()
      );
      setClientDossier(res.success ? res.dossier : null);
    } catch (e) {
      console.error(e);
    } finally {
      setDossierLoading(false);
    }
  };

  const handleGenerateAiDorkPrompt = async (outreachId: string) => {
    setDossierLoading(true);
    try {
      const res = await fetch(`/api/whatsapp/outreach/${outreachId}/dossier`, {
        method: 'POST',
      }).then((r) => r.json());
      if (res.success) {
        setClientDossier(res.dossier);
      } else {
        setErrorMsg(res.error || 'Failed to generate AI context prompt');
      }
    } catch (e: any) {
      setErrorMsg(e.message || 'Failed to generate AI context prompt');
    } finally {
      setDossierLoading(false);
    }
  };

  const handleStartCustomChat = async () => {
    if (!customPhone.trim()) return;
    setIsConnecting(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/whatsapp/connect-leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadIds: [customPhone.trim()],
          leadType: 'maps_lead',
          customName: customName.trim() || undefined,
          customPhone: customPhone.trim() || undefined,
          customCompany: customCompany.trim() || undefined,
          customJobTitle: customJobTitle.trim() || undefined,
          customSector: customSector.trim() || undefined,
          customHook: customHook.trim() || undefined,
          autoSend,
        }),
      }).then((r) => r.json());

      if (res.success) {
        setShowCustomModal(false);
        setCustomPhone('');
        setCustomName('');
        setCustomCompany('');
        setCustomJobTitle('');
        setCustomSector('');
        setCustomHook('');
        setActiveTab('pipeline');
        await loadData(false);
        if (res.outreaches && res.outreaches.length > 0) {
          setSelectedOutreachId(res.outreaches[0].id);
        }
      } else {
        setErrorMsg(res.error || 'Failed to start custom chat');
      }
    } catch (e: any) {
      setErrorMsg(e.message || 'Failed to start chat');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleStartSession = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      let targetId = activeSession?.id;
      if (!targetId) {
        const created = await fetch('/api/whatsapp/sessions-proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create', name: 'sales-agent-1' }),
        }).then((r) => r.json());
        targetId = created.session?.id || 'sales-agent-1';
      }
      const res = await fetch('/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', id: targetId }),
      }).then((r) => r.json());

      if (res.success) {
        setStatusMsg('Session status refreshed.');
        await loadData(false);
      } else {
        setErrorMsg(res.error || 'Failed to start session');
      }
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to start session');
    } finally {
      setLoading(false);
    }
  };

  const handleResetSession = async () => {
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg('Restarting WhatsApp session & generating fresh QR...');
    try {
      await fetch('/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stop', id: activeSessionId }),
      }).catch(() => {});

      const res = await fetch('/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', id: activeSessionId }),
      }).then((r) => r.json());

      if (res.success) {
        setStatusMsg('Session restarted! Scan the QR code once ready.');
        await loadData(false);
      } else {
        setErrorMsg(`Reset failed: ${res.error || 'Unknown error'}`);
      }
    } catch (e: any) {
      setErrorMsg(`Reset error: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleRequestPairingCode = async () => {
    if (!pairingPhoneInput.trim()) {
      setErrorMsg('Please enter your full WhatsApp phone number with country code (e.g. +14155550199)');
      return;
    }
    setPairingLoading(true);
    setErrorMsg(null);
    setStatusMsg('Requesting 8-digit WhatsApp pairing code...');
    try {
      const res = await fetch('/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pairing-code',
          id: activeSessionId,
          phoneNumber: pairingPhoneInput,
        }),
      }).then((r) => r.json());

      if (res.success && res.pairing?.pairingCode) {
        setPairingCodeResult(res.pairing.pairingCode);
        setStatusMsg('8-Digit Pairing Code generated! Open WhatsApp -> Linked Devices -> Link with Phone Number.');
        await loadData(false);
      } else {
        setErrorMsg(res.error || 'Failed to generate pairing code');
      }
    } catch (e: any) {
      setErrorMsg(e.message || 'Failed to generate pairing code');
    } finally {
      setPairingLoading(false);
    }
  };

  const handleSendReply = async (overrideText?: string) => {
    const text = (overrideText ?? replyText).trim();
    if (!selectedOutreach || !text) return;

    setSending(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/whatsapp/outreach/${selectedOutreach.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text }),
      }).then((r) => r.json());

      if (res.success) {
        if (!overrideText) setReplyText('');
        if (res.outreach) {
          setOutreaches((prev) =>
            prev.map((o) => (o.id === selectedOutreach.id ? res.outreach : o))
          );
        } else {
          await loadData(false);
        }
      } else {
        setErrorMsg(`Failed to send WhatsApp message: ${res.error}`);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to send reply');
    } finally {
      setSending(false);
    }
  };

  const handleDispatchQueued = async (targetOutreachId?: string) => {
    setDispatchingBatch(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/whatsapp/outreach/send-queued', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(targetOutreachId ? { outreachId: targetOutreachId } : {}),
      }).then((r) => r.json());

      if (res.success) {
        const msg = targetOutreachId
          ? 'Dispatched initial outreach message!'
          : `Dispatched ${res.dispatchedCount} queued message(s)!`;
        setStatusMsg(msg);
        setTimeout(() => setStatusMsg(null), 3000);
        await loadData(false);
      } else {
        setErrorMsg(`Dispatch Error: ${res.error}`);
      }
    } catch (e: any) {
      setErrorMsg(`Dispatch Failed: ${e.message}`);
    } finally {
      setDispatchingBatch(false);
    }
  };

  const handleSaveSettings = async () => {
    try {
      const res = await fetch('/api/whatsapp/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemPrompt: settings.systemPrompt,
          delaySeconds: settings.delaySeconds,
          autoReply: settings.autoReply,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setErrorMsg(data.error || 'Failed to save WhatsApp settings.');
        return;
      }
      setStatusMsg('WhatsApp Inbox Settings saved.');
      setTimeout(() => setStatusMsg(null), 2500);
    } catch (e) {
      console.error(e);
    }
  };

  const filteredOutreaches = useMemo(() => {
    return outreaches.filter((o) => {
      const q = searchQuery.trim().toLowerCase();
      const matchSearch =
        !q ||
        (o.recipientName || '').toLowerCase().includes(q) ||
        o.contactPhone.toLowerCase().includes(q) ||
        (o.tags || '').toLowerCase().includes(q);

      if (!matchSearch) return false;

      if (inboxFilter === 'unread' && (o.unreadCount ?? 0) <= 0) return false;
      if (inboxFilter === 'needs_human' && !isAiPausedForOutreach(o)) return false;
      if (inboxFilter === 'ai_active' && (isAiPausedForOutreach(o) || o.status === 'closed')) {
        return false;
      }
      if (
        inboxFilter === 'qualified' &&
        o.status !== 'qualified' &&
        (o.leadScore ?? 0) < 60
      ) {
        return false;
      }

      if (selectedTagFilter !== 'all') {
        const tags = parseTagsList(o.tags).map((t) => t.toLowerCase());
        if (!tags.includes(selectedTagFilter.toLowerCase())) return false;
      }

      return true;
    });
  }, [outreaches, searchQuery, inboxFilter, selectedTagFilter]);

  const handleExportLeadsCsv = () => {
    const source = filteredOutreaches.length > 0 ? filteredOutreaches : outreaches;
    if (source.length === 0) return;
    void fetch('/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'leads_export' }),
    }).catch(() => {});

    const escapeCsv = (val: unknown) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const headers = [
      'ID',
      'Contact Name',
      'Phone',
      'Status',
      'Lead Score',
      'AI Mode',
      'Tags',
      'Sentiment',
      'Unread Count',
      'Last Message',
      'Updated At',
    ];

    const lines = [headers.join(',')];
    source.forEach((o) => {
      const lastMsg =
        o.messages && o.messages.length > 0
          ? o.messages[o.messages.length - 1].body
          : o.initialHook || '';
      const aiMode = isAiPausedForOutreach(o) ? 'Human Takeover (AI Paused)' : 'AI Active';
      lines.push(
        [
          escapeCsv(o.id),
          escapeCsv(o.recipientName || 'Lead'),
          escapeCsv(o.contactPhone),
          escapeCsv(o.status),
          escapeCsv(o.leadScore ?? 0),
          escapeCsv(aiMode),
          escapeCsv(o.tags || ''),
          escapeCsv(o.sentiment || ''),
          escapeCsv(o.unreadCount ?? 0),
          escapeCsv(lastMsg),
          escapeCsv(o.updatedAt),
        ].join(',')
      );
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `whatsapp_crm_leads_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4 font-sans text-[var(--wa-ink)] antialiased outline-none">
      {/* Top Sub-Navigation & Action Bar */}
      <div className="wa-card flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3.5">
        <div className="flex items-center gap-1.5 bg-[var(--wa-panel-alt)] p-1 rounded-full border border-[var(--wa-border-strong)]">
          <button
            onClick={() => setActiveTab('pipeline')}
            className={cn(
              'px-4 py-1.5 text-xs font-medium rounded-full transition-colors flex items-center gap-2 outline-none cursor-pointer',
              activeTab === 'pipeline'
                ? 'bg-[#25D366] text-[#111B21] border border-[#111B21] font-semibold'
                : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
            )}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Chats</span>
            {outreaches.length > 0 && (
              <span className="px-2 py-0.2 rounded-full bg-black/10 text-[10px] font-mono">
                {outreaches.length}
              </span>
            )}
            {filterCounts.unread > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[#111B21] text-[#25D366] text-[10px] font-mono font-bold">
                {filterCounts.unread} new
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('sessions')}
            className={cn(
              'px-4 py-1.5 text-xs font-medium rounded-full transition-colors flex items-center gap-2 outline-none cursor-pointer',
              activeTab === 'sessions'
                ? 'bg-[#25D366] text-[#111B21] border border-[#111B21] font-semibold'
                : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
            )}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Quick Pair</span>
            <div
              className={cn(
                'w-2 h-2 rounded-full',
                isConnected ? 'bg-[#008069]' : 'bg-[var(--wa-ink-muted)]'
              )}
            />
          </button>

          <button
            onClick={() => setActiveTab('settings')}
            className={cn(
              'px-4 py-1.5 text-xs font-medium rounded-full transition-colors flex items-center gap-2 outline-none cursor-pointer',
              activeTab === 'settings'
                ? 'bg-[#25D366] text-[#111B21] border border-[#111B21] font-semibold'
                : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
            )}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Settings</span>
          </button>
        </div>

        <div className="flex items-center gap-2 justify-end flex-wrap">
          {queuedCount > 0 && (
            <button
              onClick={() => handleDispatchQueued()}
              disabled={dispatchingBatch}
              className="px-4 py-2 wa-pill-primary text-xs flex items-center gap-1.5 outline-none cursor-pointer"
            >
              {dispatchingBatch ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5 fill-current" />
              )}
              <span>Send Queued ({queuedCount})</span>
            </button>
          )}

          <button
            onClick={handleExportLeadsCsv}
            disabled={outreaches.length === 0}
            className="px-4 py-2 wa-pill-secondary text-xs flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
            title="Export CRM Leads & Conversation Status as CSV"
          >
            <Download className="w-3.5 h-3.5 text-[#008069]" />
            <span>Export CSV</span>
          </button>

          <button
            onClick={() => setShowCustomModal(true)}
            className="px-4 py-2 wa-pill-primary text-xs flex items-center gap-1.5 outline-none cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New chat</span>
          </button>

          <button
            onClick={() => loadData(true)}
            className="p-2 rounded-full border border-[var(--wa-border-ink)] bg-[var(--wa-panel)] text-[var(--wa-ink)] hover:bg-[var(--wa-panel-alt)] transition-colors outline-none cursor-pointer"
            title="Refresh Inbox"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="p-3.5 rounded-2xl wa-alert-mint text-xs font-medium flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#008069]" />
            <span>{statusMsg}</span>
          </div>
          <button onClick={() => setStatusMsg(null)} className="cursor-pointer opacity-70 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-2xl wa-alert-error text-xs font-medium flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="cursor-pointer opacity-70 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {activeTab === 'pipeline' && (
        <div className="flex flex-col lg:flex-row h-[660px] min-h-[580px] wa-card overflow-hidden">
          {/* Left Column: Filters + Conversation List */}
          <div
            className={cn(
              'w-full lg:w-[390px] border-r border-[var(--wa-border)] flex-col bg-[var(--wa-panel)] flex-shrink-0',
              selectedOutreach ? 'hidden lg:flex' : 'flex flex-1 lg:flex-initial'
            )}
          >
            <div className="p-3.5 border-b border-[var(--wa-border)] space-y-2.5 bg-[var(--wa-panel-alt)]">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-[var(--wa-ink-muted)] pointer-events-none" />
                <input
                  type="text"
                  placeholder="Search lead name, phone, or tag..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full bg-[var(--wa-panel)] border border-[var(--wa-border)] rounded-xl pl-9 pr-3 py-1.5 text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] outline-none focus:border-[#008069]"
                />
              </div>

              {/* Filter Tabs: All / Unread / Needs Human / AI Active / Qualified */}
              <div className="flex items-center gap-1 flex-wrap">
                {(
                  [
                    { key: 'all', label: 'All', count: filterCounts.all },
                    { key: 'unread', label: 'Unread', count: filterCounts.unread },
                    { key: 'needs_human', label: 'Needs Human', count: filterCounts.needsHuman },
                    { key: 'ai_active', label: 'AI Active', count: filterCounts.aiActive },
                    { key: 'qualified', label: 'Qualified', count: filterCounts.qualified },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setInboxFilter(tab.key)}
                    className={cn(
                      'px-2.5 py-1 rounded-full text-[10px] font-semibold transition-all outline-none cursor-pointer flex items-center gap-1',
                      inboxFilter === tab.key
                        ? 'bg-[#D9FDD3] text-[#111B21] border border-[#25D366]/60 dark:bg-[#005C4B] dark:text-[#E9EDEF]'
                        : 'bg-[var(--wa-panel)] text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)] border border-[var(--wa-border)]'
                    )}
                  >
                    <span>{tab.label}</span>
                    <span className="font-mono opacity-80">({tab.count})</span>
                  </button>
                ))}
              </div>

              {/* Tag Filter Pills */}
              <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                <Tag className="w-3 h-3 text-[var(--wa-ink-muted)] shrink-0" />
                <button
                  type="button"
                  onClick={() => setSelectedTagFilter('all')}
                  className={cn(
                    'px-2 py-0.5 rounded-full text-[10px] font-mono cursor-pointer',
                    selectedTagFilter === 'all'
                      ? 'bg-[var(--wa-active)] text-[var(--wa-ink)] font-bold'
                      : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                  )}
                >
                  All Tags
                </button>
                {PRESET_LEAD_TAGS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() =>
                      setSelectedTagFilter(selectedTagFilter === tag ? 'all' : tag)
                    }
                    className={cn(
                      'px-2 py-0.5 rounded-full text-[10px] font-mono border cursor-pointer transition-colors',
                      selectedTagFilter === tag
                        ? 'bg-[#D9FDD3] border-[#25D366] text-[#111B21] dark:bg-[#005C4B] dark:text-[#25D366] font-bold'
                        : 'bg-[var(--wa-panel)] border-[var(--wa-border)] text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                    )}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>

            {/* Thread List */}
            <div className="flex-1 overflow-y-auto divide-y divide-[var(--wa-border)] scrollbar-thin">
              {filteredOutreaches.length === 0 ? (
                <div className="p-10 text-center text-[var(--wa-ink-muted)] text-xs space-y-2">
                  <MessageSquare className="w-8 h-8 opacity-40 mx-auto stroke-1" />
                  <div className="text-[var(--wa-ink)] font-medium">No conversations match this filter</div>
                  <p className="text-[var(--wa-ink-muted)] text-[11px]">
                    Click &quot;New Chat&quot; or switch filter tabs above.
                  </p>
                </div>
              ) : (
                filteredOutreaches.map((o) => {
                  const isActive = selectedOutreach?.id === o.id;
                  const lastMsg =
                    o.messages?.length > 0 ? o.messages[o.messages.length - 1] : null;
                  const paused = isAiPausedForOutreach(o);
                  const tags = parseTagsList(o.tags);
                  const unread = o.unreadCount ?? 0;

                  return (
                    <div
                      key={o.id}
                      onClick={() => handleSelectConversation(o)}
                      className={cn(
                        'p-3.5 cursor-pointer transition-colors space-y-1.5',
                        isActive
                          ? 'bg-[var(--wa-active)] border-l-2 border-l-[#008069]'
                          : 'hover:bg-[var(--wa-hover)]'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-8 h-8 rounded-full bg-[#D9FDD3] dark:bg-[#005C4B] border border-[#25D366]/40 flex items-center justify-center text-xs font-bold text-[#008069] dark:text-[#25D366] shrink-0 uppercase">
                            {(o.recipientName || o.contactPhone)?.[0] || '?'}
                          </div>
                          <span className="text-xs font-semibold text-[var(--wa-ink)] truncate">
                            {o.recipientName || o.contactPhone}
                          </span>
                          {unread > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full bg-[#25D366] text-[#111B21] text-[10px] font-mono font-bold shrink-0">
                              {unread}
                            </span>
                          )}
                        </div>

                        <span className="text-[10px] text-[var(--wa-ink-muted)] font-mono shrink-0 tabular-nums">
                          {timeAgo(o.updatedAt)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs text-[var(--wa-ink-muted)] truncate max-w-[215px]">
                          {lastMsg ? lastMsg.body : o.initialHook || 'No messages yet'}
                        </p>

                        <span
                          className={cn(
                            'text-[10px] font-medium px-2 py-0.5 rounded-full capitalize shrink-0 border',
                            o.status === 'qualified' &&
                              'bg-[#E7FFDB] text-[#143322] border-[#B7E4B0] dark:bg-[#133629] dark:text-[#7CE8A6] dark:border-[#1F5B44]',
                            o.status === 'replied' &&
                              'bg-[#E0F2FE] text-[#0C4A6E] border-[#BAE6FD] dark:bg-[#0C2D48] dark:text-[#7DD3FC] dark:border-[#1E4B70]',
                            o.status === 'sent' &&
                              'bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border-[var(--wa-border-strong)]',
                            o.status === 'queued' &&
                              'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
                            o.status === 'closed' &&
                              'bg-[var(--wa-panel-alt)] text-[var(--wa-ink-muted)] border-[var(--wa-border)]'
                          )}
                        >
                          {o.status}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                        <span className="text-[var(--wa-ink-muted)] truncate tabular-nums">{o.contactPhone}</span>
                        <div className="flex items-center gap-1 shrink-0">
                          {paused ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800">
                              Human
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-[#E7FFDB] text-[#143322] border border-[#B7E4B0] dark:bg-[#133629] dark:text-[#7CE8A6] dark:border-[#1F5B44]">
                              AI
                            </span>
                          )}
                          {(o.leadScore ?? 0) > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border border-[var(--wa-border-strong)] tabular-nums">
                              {o.leadScore}pt
                            </span>
                          )}
                        </div>
                      </div>

                      {tags.length > 0 && (
                        <div className="flex items-center gap-1 flex-wrap pt-0.5">
                          {tags.map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.2 rounded bg-[#00a884]/15 border border-[#00a884]/30 text-[#25D366] text-[9px] font-mono"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Column: Active Thread & CRM Controls */}
          <div
            className={cn(
              'flex-1 flex-col relative min-w-0 wa-chat-bg',
              selectedOutreach ? 'flex' : 'hidden lg:flex'
            )}
          >
            {selectedOutreach ? (
              <>
                {/* Thread Header */}
                <div className="px-4 sm:px-5 py-3 border-b border-[var(--wa-border)] bg-[var(--wa-panel-alt)] space-y-2.5">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => setSelectedOutreachId(null)}
                        className="lg:hidden p-1.5 rounded-full bg-[var(--wa-panel)] text-[var(--wa-ink)] hover:bg-[var(--wa-active)] cursor-pointer shrink-0"
                        aria-label="Back to conversations"
                      >
                        <ArrowLeft className="w-4 h-4" />
                      </button>
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-bold text-[var(--wa-ink)] truncate">
                            {selectedOutreach.recipientName || selectedOutreach.contactPhone}
                          </h3>
                        {(selectedOutreach.leadScore ?? 0) >= 60 && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10px] font-mono font-bold flex items-center gap-1">
                            <Award className="w-3 h-3" />
                            Qualified ({selectedOutreach.leadScore})
                          </span>
                        )}
                        {isAiPausedForOutreach(selectedOutreach) ? (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[10px] font-mono font-semibold flex items-center gap-1">
                            <User className="w-3 h-3" />
                            Human Takeover (AI Paused)
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-mono font-semibold flex items-center gap-1">
                            <Bot className="w-3 h-3" />
                            AI Auto-Reply Active
                          </span>
                        )}
                      </div>
                      <span className="text-xs font-mono text-[#8696a0] block">
                        {selectedOutreach.contactPhone}
                      </span>
                    </div>
                  </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {/* 1-Click Pause AI / Resume AI buttons */}
                      {isAiPausedForOutreach(selectedOutreach) ? (
                        <button
                          type="button"
                          disabled={updatingId === selectedOutreach.id}
                          onClick={() => handleToggleHumanTakeover(selectedOutreach, false)}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#10b981] hover:bg-[#10b981]/90 text-[#0b141a] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <PlayCircle className="w-3.5 h-3.5" />
                          <span>Resume AI</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={updatingId === selectedOutreach.id}
                          onClick={() => handleToggleHumanTakeover(selectedOutreach, true)}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-amber-200 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <PauseCircle className="w-3.5 h-3.5 text-amber-400" />
                          <span>Pause AI (Takeover)</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleFetchDossier(selectedOutreach.id)}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-300 flex items-center gap-1.5 transition-colors cursor-pointer"
                        title="View Lead Context & Custom AI Dossier"
                      >
                        <Bot className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Lead Dossier</span>
                      </button>

                      {selectedOutreach.status === 'queued' && (
                        <button
                          onClick={() => handleDispatchQueued(selectedOutreach.id)}
                          disabled={dispatchingBatch}
                          className="px-3 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-zinc-950 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Zap className="w-3.5 h-3.5 fill-current" />
                          <span>Send Hook Now</span>
                        </button>
                      )}

                      <select
                        value={selectedOutreach.status}
                        onChange={(e) =>
                          handleStatusChange(selectedOutreach.id, e.target.value)
                        }
                        className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#111b21] border border-white/15 text-[#e9edef] outline-none cursor-pointer"
                      >
                        <option value="queued">Queued</option>
                        <option value="sent">Sent</option>
                        <option value="replied">Replied</option>
                        <option value="qualified">Qualified</option>
                        <option value="closed">Closed</option>
                      </select>
                    </div>
                  </div>

                  {/* Lead CRM Tags Bar */}
                  <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-white/5">
                    <span className="text-[11px] text-[#8696a0] flex items-center gap-1 font-medium">
                      <Tag className="w-3 h-3 text-[#25D366]" />
                      Lead Tags:
                    </span>
                    {PRESET_LEAD_TAGS.map((tag) => {
                      const active = parseTagsList(selectedOutreach.tags).some(
                        (t) => t.toLowerCase() === tag.toLowerCase()
                      );
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => handleToggleTag(selectedOutreach, tag)}
                          className={cn(
                            'px-2.5 py-0.5 rounded-full text-[11px] font-mono border transition-all cursor-pointer flex items-center gap-1',
                            active
                              ? 'bg-[#00a884]/25 border-[#00a884] text-[#25D366] font-bold shadow-sm'
                              : 'bg-[#111b21] border-white/10 text-[#8696a0] hover:text-[#e9edef] hover:border-white/25'
                          )}
                        >
                          {tag === 'Hot' && <Flame className="w-3 h-3 text-amber-400" />}
                          <span>{active ? `✓ ${tag}` : `+ ${tag}`}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Chat Transcript */}
                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 scrollbar-thin">
                  {selectedOutreach.initialHook && (
                    <div className="p-3.5 rounded-xl bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] space-y-2 text-xs shadow-sm">
                      <div className="flex items-center justify-between">
                        <span className="text-[#008069] dark:text-[#25D366] font-semibold uppercase text-[10px] tracking-wider flex items-center gap-1">
                          <Bot className="w-3.5 h-3.5" /> Initial Outreach Message
                        </span>
                        {selectedOutreach.status === 'queued' && (
                          <button
                            type="button"
                            onClick={() =>
                              handleSendReply(selectedOutreach.initialHook || undefined)
                            }
                            disabled={sending}
                            className="px-3 py-1 rounded-full bg-[#25D366] hover:bg-[#1EBE5D] border border-[#111B21] text-[#111B21] text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Send className="w-3 h-3" />
                            Send Hook Now
                          </button>
                        )}
                      </div>
                      <p className="text-[var(--wa-ink)] leading-relaxed italic bg-[var(--wa-panel-alt)] p-2.5 rounded-lg border border-[var(--wa-border)]">
                        &quot;{selectedOutreach.initialHook}&quot;
                      </p>
                    </div>
                  )}

                  {selectedOutreach.messages &&
                    selectedOutreach.messages.map((m) => (
                      <div
                        key={m.id}
                        className={cn(
                          'flex',
                          m.direction === 'outbound' ? 'justify-end' : 'justify-start'
                        )}
                      >
                        <div
                          className={cn(
                            'max-w-[78%] px-3.5 py-2 rounded-xl text-[13px] leading-relaxed shadow-sm',
                            m.direction === 'outbound'
                              ? 'bg-[var(--wa-bubble-out)] text-[var(--wa-ink)] rounded-tr-none'
                              : 'bg-[var(--wa-bubble-in)] text-[var(--wa-ink)] rounded-tl-none'
                          )}
                        >
                          <p className="whitespace-pre-wrap">{m.body}</p>
                          <span className="block text-[10px] text-[var(--wa-ink-muted)] mt-1 text-right font-mono">
                            {m.senderJid === 'ai_agent' || m.senderJid === 'ai_sales_agent'
                              ? 'AI • '
                              : m.direction === 'outbound'
                              ? 'Human • '
                              : ''}
                            {new Date(m.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      </div>
                    ))}
                  <div ref={chatEndRef} />
                </div>

                {/* Quick Replies + Manual Reply Input */}
                <div className="p-3.5 border-t border-[var(--wa-border)] bg-[var(--wa-panel-alt)] space-y-2.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10px] text-[var(--wa-ink-muted)] font-mono flex items-center gap-1 mr-1">
                      <MessageCircle className="w-3 h-3 text-[#008069] dark:text-[#25D366]" />
                      Quick Replies:
                    </span>
                    {QUICK_REPLY_SNIPPETS.map((snippet) => (
                      <button
                        key={snippet.label}
                        type="button"
                        onClick={() => setReplyText(snippet.text)}
                        className="px-2.5 py-1 rounded-full bg-[var(--wa-panel)] hover:bg-[var(--wa-active)] border border-[var(--wa-border-strong)] text-[11px] text-[#008069] dark:text-[#25D366] transition-colors cursor-pointer"
                        title={snippet.text}
                      >
                        {snippet.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="Type a message (automatically pauses AI for Human Takeover)..."
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSendReply();
                        }
                      }}
                      className="flex-1 px-4 py-2.5 bg-[var(--wa-panel)] border border-[var(--wa-border)] rounded-full text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] outline-none focus:border-[#008069]"
                    />
                    <button
                      onClick={() => handleSendReply()}
                      disabled={sending || !replyText.trim()}
                      className="px-5 py-2.5 bg-[#008069] hover:opacity-90 disabled:opacity-40 text-white font-semibold rounded-full text-xs flex items-center gap-1.5 transition-all cursor-pointer"
                    >
                      {sending ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>Send</span>
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-[var(--wa-ink-muted)] space-y-2 p-8">
                <MessageSquare className="w-10 h-10 opacity-30 stroke-1" />
                <div className="text-[var(--wa-ink)] font-medium text-sm">Select a Conversation</div>
                <p className="text-[var(--wa-ink-muted)] text-xs text-center max-w-xs">
                  Choose a lead from the inbox on the left to inspect transcripts, tag leads, pause/resume AI, or reply manually.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'sessions' && (
        <div className="glass-panel rounded-2xl p-5 space-y-5 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-white/10 pb-3 gap-3">
            <div className="space-y-0.5">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <QrCode className="w-4 h-4 text-emerald-400" />
                OpenWA Gateway Session &amp; Device Pairing
              </h3>
              <p className="text-xs text-white/50">
                Pair your WhatsApp account via QR Code scan or 8-Digit Phone Pairing Code.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleStartSession}
                disabled={loading}
                className="px-3.5 py-2 rounded-xl bg-[#0b141a] hover:bg-white/10 text-white font-semibold text-xs flex items-center gap-1.5 transition-colors border border-white/15 cursor-pointer"
              >
                <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
                <span>Start / Refresh</span>
              </button>

              <button
                onClick={handleResetSession}
                disabled={loading}
                className="px-3.5 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 transition-colors shadow-sm cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5 text-zinc-950" />
                <span>Restart &amp; Fresh QR</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 bg-[#0b141a] p-1.5 rounded-xl border border-white/10 w-fit">
            <button
              onClick={() => setPairingMode('qr')}
              className={cn(
                'px-4 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer',
                pairingMode === 'qr'
                  ? 'bg-emerald-500 text-zinc-950 shadow-md font-bold'
                  : 'text-white/60 hover:text-white'
              )}
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>1. Scan QR Code</span>
            </button>

            <button
              onClick={() => setPairingMode('code')}
              className={cn(
                'px-4 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer',
                pairingMode === 'code'
                  ? 'bg-emerald-500 text-zinc-950 shadow-md font-bold'
                  : 'text-white/60 hover:text-white'
              )}
            >
              <Phone className="w-3.5 h-3.5" />
              <span>2. Link via 8-Digit Code</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="bg-[#0b141a] p-5 rounded-xl border border-white/10 space-y-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-white/50 font-medium">Session</span>
                <span className="font-mono text-white font-semibold">
                  {activeSession?.name || activeSessionId}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-white/50 font-medium">Connection Status</span>
                <span
                  className={cn(
                    'px-3 py-0.5 rounded-full text-xs font-semibold capitalize border',
                    isConnected
                      ? 'wa-alert-mint'
                      : 'wa-alert-warn'
                  )}
                >
                  {activeSession?.status || 'Disconnected'}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-white/50 font-medium">Linked Phone Number</span>
                <span className="font-mono text-emerald-300 font-semibold">
                  {activeSession?.phone || activeSession?.phoneNumber
                    ? `+${activeSession.phone || activeSession.phoneNumber}`
                    : 'Not Paired'}
                </span>
              </div>
            </div>

            <div className="bg-[#0b141a] p-5 rounded-xl border border-white/10 text-center space-y-4 flex flex-col items-center justify-center min-h-[240px]">
              {isConnected ? (
                <div className="space-y-2 text-center py-4">
                  <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
                  <div className="text-sm font-semibold text-white">
                    WhatsApp Agent Connected &amp; Ready
                  </div>
                  <p className="text-xs text-white/50">
                    Your phone is linked. Live inbox &amp; automated replies are active.
                  </p>
                </div>
              ) : pairingMode === 'qr' ? (
                qrDataUrl || activeSession?.qrCodeUrl ? (
                  <div className="space-y-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrDataUrl || activeSession?.qrCodeUrl}
                      alt="WhatsApp QR Code"
                      className="w-48 h-48 mx-auto rounded-xl border border-white/15 bg-white p-2 shadow-xl"
                    />
                    <p className="text-xs text-amber-300 font-medium">
                      Scan with WhatsApp on phone (Menu &gt; Linked Devices &gt; Link a Device)
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3 text-center text-white/50 text-xs py-4">
                    <Bot className="w-8 h-8 text-white/30 mx-auto" />
                    <div>Session disconnected or waiting for QR code...</div>
                    <button
                      onClick={handleResetSession}
                      disabled={loading}
                      className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 mx-auto cursor-pointer"
                    >
                      <QrCode className="w-4 h-4 text-zinc-950" />
                      <span>Generate Fresh QR Code</span>
                    </button>
                  </div>
                )
              ) : (
                <div className="w-full space-y-4 text-left">
                  <div className="space-y-1 text-center">
                    <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                      Link via 8-Digit Phone Code
                    </h4>
                    <p className="text-[11px] text-white/50">
                      Enter your full international WhatsApp phone number.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="e.g. +14155550199"
                      value={pairingPhoneInput}
                      onChange={(e) => setPairingPhoneInput(e.target.value)}
                      className="flex-1 px-3 py-2 bg-[#111b21] border border-white/10 rounded-lg text-xs text-white placeholder-white/40 outline-none focus:border-emerald-500"
                    />
                    <button
                      onClick={handleRequestPairingCode}
                      disabled={pairingLoading}
                      className="px-3.5 py-2 bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold rounded-lg text-xs shrink-0 cursor-pointer"
                    >
                      {pairingLoading ? 'Generating...' : 'Get Code'}
                    </button>
                  </div>

                  {pairingCodeResult && (
                    <div className="p-4 wa-alert-mint rounded-2xl text-center space-y-2">
                      <div className="text-[11px] opacity-75 uppercase font-mono tracking-wider">
                        Your Pairing Code
                      </div>
                      <div className="text-2xl font-bold font-mono text-[var(--wa-ink)] tracking-widest bg-[var(--wa-panel)] py-2 px-4 rounded-xl border border-[var(--wa-border-ink)] w-fit mx-auto select-all">
                        {pairingCodeResult}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'settings' && (
        <div className="glass-panel rounded-2xl p-5 space-y-4 shadow-xl">
          <div className="border-b border-white/10 pb-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-cyan-400" />
              Inbox Quick Settings
            </h3>
            <p className="text-xs text-white/50 mt-0.5">
              Configure default prompt, pacing delay, and auto-reply behavior. (For full BYOK AI &amp; Anti-Ban Caps, use the AI Auto-Reply tab.)
            </p>
          </div>

          <div className="space-y-4 text-xs">
            <div className="space-y-1">
              <label className="text-white/70 font-medium">Default AI Sales System Prompt</label>
              <textarea
                rows={4}
                value={settings.systemPrompt}
                onChange={(e) => setSettings({ ...settings, systemPrompt: e.target.value })}
                className="w-full bg-[#0b141a] border border-white/10 rounded-xl p-3 text-xs text-slate-200 font-mono leading-relaxed outline-none resize-y focus:border-[#00a884]"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="text-white/70 font-medium">Pacing Delay (Seconds per message)</label>
                <input
                  type="number"
                  min={5}
                  value={settings.delaySeconds}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      delaySeconds: Math.max(5, parseInt(e.target.value, 10) || 5),
                    })
                  }
                  className="w-full bg-[#0b141a] border border-white/10 rounded-xl px-3.5 py-2 text-xs text-white font-mono outline-none"
                />
              </div>

              <div className="flex items-center gap-3 pt-4">
                <input
                  type="checkbox"
                  id="auto-reply-chk"
                  checked={settings.autoReply}
                  onChange={(e) => setSettings({ ...settings, autoReply: e.target.checked })}
                  className="w-4 h-4 rounded border-white/20 bg-[#0b141a] text-emerald-500 cursor-pointer"
                />
                <label htmlFor="auto-reply-chk" className="text-white font-medium cursor-pointer">
                  Enable AI Auto-Reply on Inbound Leads
                </label>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                onClick={handleSaveSettings}
                className="px-5 py-2 rounded-xl bg-brand-gradient hover:opacity-90 text-white font-bold text-xs transition-all shadow-md cursor-pointer"
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Chat Modal */}
      <ModalDialog
        open={showCustomModal}
        onClose={() => setShowCustomModal(false)}
        labelledBy="new-chat-modal-title"
      >
        <div className="bg-[#111b21] border border-white/15 rounded-2xl p-5 w-[92vw] max-w-lg space-y-4 shadow-2xl max-h-[90vh] flex flex-col">
          <div className="flex items-center justify-between border-b border-white/10 pb-3 shrink-0">
            <h3 id="new-chat-modal-title" className="text-sm font-semibold text-[#e9edef] flex items-center gap-2">
              <Phone className="w-4 h-4 text-[#25D366]" />
              Start New Direct WhatsApp Conversation
            </h3>
            <button
              type="button"
              onClick={() => setShowCustomModal(false)}
              aria-label="Close dialog"
              className="text-[#8696a0] hover:text-[#e9edef] text-xs p-1 rounded-lg hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-3.5 text-xs overflow-y-auto pr-1 flex-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[#e9edef] font-medium flex items-center gap-1">
                  <span>Phone Number *</span>
                  <span className="text-[#8696a0] text-[10px]">(with country code)</span>
                </label>
                <input
                  type="text"
                  autoFocus
                  placeholder="e.g. +14155550199"
                  value={customPhone}
                  onChange={(e) => setCustomPhone(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/10 rounded-lg px-3.5 py-2 text-xs text-[#e9edef] placeholder:text-[#8696a0]/60 outline-none focus:border-[#00a884] font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[#e9edef] font-medium">Contact Name</label>
                <input
                  type="text"
                  placeholder="e.g. Sarah Johnson"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/10 rounded-lg px-3.5 py-2 text-xs text-[#e9edef] placeholder:text-[#8696a0]/60 outline-none focus:border-[#00a884]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label className="text-[#8696a0] text-[11px] font-medium">Company Name</label>
                <input
                  type="text"
                  placeholder="e.g. Acme Corp"
                  value={customCompany}
                  onChange={(e) => setCustomCompany(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-[#e9edef] placeholder:text-[#8696a0]/60 outline-none focus:border-[#00a884]"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[#8696a0] text-[11px] font-medium">Job Title / Role</label>
                <input
                  type="text"
                  placeholder="e.g. Operations Lead"
                  value={customJobTitle}
                  onChange={(e) => setCustomJobTitle(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-[#e9edef] placeholder:text-[#8696a0]/60 outline-none focus:border-[#00a884]"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[#8696a0] text-[11px] font-medium">Industry / Niche</label>
                <input
                  type="text"
                  placeholder="e.g. SaaS / Retail"
                  value={customSector}
                  onChange={(e) => setCustomSector(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-[#e9edef] placeholder:text-[#8696a0]/60 outline-none focus:border-[#00a884]"
                />
              </div>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <label className="text-[#e9edef] font-medium flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  <span>Initial Outreach Message</span>
                </label>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={generateB2bIntroHook}
                    className="px-2 py-1 rounded bg-[#00a884]/15 hover:bg-[#00a884]/25 text-[#25D366] border border-[#00a884]/35 text-[10px] font-medium transition-colors cursor-pointer"
                  >
                    ⚡ B2B Intro Template
                  </button>
                  <button
                    type="button"
                    onClick={generateShortFollowUpHook}
                    className="px-2 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/35 text-[10px] font-medium transition-colors cursor-pointer"
                  >
                    ⚡ Short Opener
                  </button>
                </div>
              </div>

              <textarea
                rows={5}
                placeholder="Enter or insert a starter template message..."
                value={customHook}
                onChange={(e) => setCustomHook(e.target.value)}
                className="w-full bg-[#0b141a] border border-white/10 rounded-xl p-3 text-xs text-[#e9edef] placeholder:text-[#8696a0]/60 outline-none focus:border-[#00a884] leading-relaxed font-sans resize-vertical"
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="autoSendHook"
                checked={autoSend}
                onChange={(e) => setAutoSend(e.target.checked)}
                className="w-4 h-4 rounded border-white/20 bg-[#0b141a] cursor-pointer"
              />
              <label htmlFor="autoSendHook" className="text-xs text-[#e9edef] font-medium cursor-pointer select-none">
                Send Initial Message Immediately via WhatsApp
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/10 shrink-0">
            <button
              type="button"
              onClick={() => setShowCustomModal(false)}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-[#8696a0] hover:text-[#e9edef] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleStartCustomChat}
              disabled={isConnecting || !customPhone.trim()}
              className="px-4 py-2 rounded-xl bg-brand-gradient hover:opacity-90 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 shadow-md cursor-pointer"
            >
              {isConnecting ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>{autoSend ? 'Send & Start Chat' : 'Save to Queue'}</span>
            </button>
          </div>
        </div>
      </ModalDialog>

      {/* Lead Context Dossier Modal */}
      <ModalDialog
        open={showDossierModal}
        onClose={() => setShowDossierModal(false)}
        labelledBy="dossier-modal-title"
      >
        <div className="bg-[#111b21] border border-[#00a884]/35 rounded-2xl w-[92vw] max-w-2xl p-5 space-y-4 shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
          <div className="flex items-center justify-between border-b border-white/10 pb-3 shrink-0">
            <div className="flex items-center gap-2">
              <Bot className="w-5 h-5 text-[#25D366]" />
              <div>
                <h3 id="dossier-modal-title" className="text-sm font-semibold text-[#e9edef]">
                  Lead Context &amp; Custom AI Instructions
                </h3>
                <p className="text-[11px] text-[#8696a0]">
                  Lead metadata and tailored AI prompt instructions for this conversation.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowDossierModal(false)}
              aria-label="Close dialog"
              className="p-1 rounded-lg text-[#8696a0] hover:text-[#e9edef] bg-[#202c33] border border-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 font-mono text-xs text-slate-200 pr-1">
              {dossierLoading ? (
                <div className="p-10 text-center text-white/50 space-y-2">
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto text-cyan-400" />
                  <div>Loading Lead Dossier...</div>
                </div>
              ) : clientDossier ? (
                <div className="space-y-3">
                  <div className="p-3 bg-[#0b141a] border border-cyan-500/30 rounded-xl space-y-1.5 text-cyan-200 text-xs font-sans">
                    <div className="font-semibold text-cyan-400 flex items-center justify-between">
                      <span>Company: {clientDossier.companyName || 'N/A'}</span>
                      <span className="text-white/50 text-[11px] font-mono">
                        {clientDossier.location || ''}
                      </span>
                    </div>
                    <div>
                      Sector: <span className="text-white/80">{clientDossier.sector || 'N/A'}</span>
                    </div>
                    <div>
                      Contact:{' '}
                      <span className="text-white font-semibold">
                        {clientDossier.recipientName || 'Lead'}
                      </span>{' '}
                      ({clientDossier.jobTitle || 'Contact'})
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-white/60 uppercase tracking-wider block font-sans">
                      Custom AI System Instruction
                    </label>
                    <textarea
                      readOnly
                      rows={12}
                      value={clientDossier.customSystemInstruction || ''}
                      className="w-full bg-[#0b141a] border border-white/10 rounded-xl p-3 text-xs text-emerald-300 font-mono leading-relaxed resize-none outline-none"
                    />
                  </div>
                </div>
              ) : (
                <div className="p-6 text-center text-white/40 text-xs">
                  No dossier data recorded for this conversation yet.
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-white/10 shrink-0">
              <button
                type="button"
                onClick={() => selectedOutreach && handleGenerateAiDorkPrompt(selectedOutreach.id)}
                disabled={dossierLoading}
                className="px-4 py-1.5 wa-pill-primary text-xs flex items-center gap-1.5 cursor-pointer"
              >
                {dossierLoading ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Zap className="w-3.5 h-3.5" />
                )}
                <span>Synthesize Context Prompt</span>
              </button>

              <button
                type="button"
                onClick={() => setShowDossierModal(false)}
                className="px-4 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-medium cursor-pointer"
              >
                Close
              </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
