'use client';

import { apiFetch } from '@/lib/api-client';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  MessageSquare,
  QrCode,
  RefreshCw,
  Send,
  CheckCircle2,
  Clock,
  Sliders,
  Play,
  Search,
  X,
  Pencil,
  Phone,
  Circle,
  ArrowUpRight,
  ChevronRight,
  Zap,
  User,
  SlidersHorizontal,
  Bot,
  ShieldCheck,
  Plus,
  Check,
  Sparkles,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Tabs, TabList, Tab, TabPanel } from '@/components/ui/Tabs';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { AlertBanner } from '@/components/ui/AlertBanner';
import { useToast } from '@/components/ui/ToastProvider';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { ModalDialog } from './ModalDialog';
import { SelectableCard } from '@/components/ui/SelectableCard';

interface WhatsAppSession {
  id: string;
  sessionId: string;
  engine: string;
  phoneNumber?: string;
  status: string;
  qrCodeUrl?: string;
  updatedAt: string;
}

interface WhatsAppOutreach {
  id: string;
  leadId: string;
  leadType: string;
  contactPhone: string;
  recipientName?: string;
  status: string;
  initialHook?: string;
  sentiment?: string;
  updatedAt: string;
  messages: {
    id: string;
    direction: 'inbound' | 'outbound';
    body: string;
    senderJid: string;
    createdAt: string;
  }[];
}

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

export function WhatsAppAgentTab() {
  const [sessions, setSessions] = useState<WhatsAppSession[]>([]);
  const [outreaches, setOutreaches] = useState<WhatsAppOutreach[]>([]);
  const [totalQueuedCount, setTotalQueuedCount] = useState<number | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selectedOutreach, setSelectedOutreach] = useState<WhatsAppOutreach | null>(null);
  const selectedOutreachIdRef = useRef<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [dispatchingBatch, setDispatchingBatch] = useState(false);
  const [activeTab, setActiveTab] = useState<'pipeline' | 'sessions' | 'settings'>('pipeline');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');

  const [pairingMode, setPairingMode] = useState<'qr' | 'code'>('qr');
  const [pairingPhoneInput, setPairingPhoneInput] = useState('');
  const [pairingCodeResult, setPairingCodeResult] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const { showError, showStatus } = useToast();

  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customPhone, setCustomPhone] = useState('');
  const [customName, setCustomName] = useState('');
  const [customCompany, setCustomCompany] = useState('');
  const [customJobTitle, setCustomJobTitle] = useState('');
  const [customSector, setCustomSector] = useState('');
  const [customHook, setCustomHook] = useState('');
  const [autoSend, setAutoSend] = useState(true);

  const generateEgyptianHookPreview = () => {
    const comp = customCompany.trim() || customName.trim() || 'شركتكم الموقرة';
    const sec = customSector.trim() || 'مجال أعمالكم';
    const nameGreeting = customName.trim() ? ` ${customName.trim()}` : '';
    setCustomHook(
      `أهلاً بك يا فندم${nameGreeting} 👋\n\nأنا (AI Agent) وكيل ذكاء اصطناعي ومستشار حلول في Reference Agency (استشارات الـ HR والذكاء الاصطناعي للأعمال).\n\nقرأت عن نجاح وتوسعات ${comp} في ${sec}.\n\nبنساعد الشركات على إعادة هيكلة وإصلاح دورات العمل والـ HR الأول، ثم بناء AI Solution مخصص يضمن 100% خصوصية للبيانات.\n\nبنقدم جلسة مجانية مدتها 30 دقيقة لتقييم وهيكلة العمليات وجاهزية الذكاء الاصطناعي (Free AI Readiness & Workflow Assessment).\n\nهل يناسبك نحدد موعد سرييع للجلسة؟`
    );
  };

  const generateEnglishHookPreview = () => {
    const comp = customCompany.trim() || 'your team';
    const sec = customSector.trim() || 'your sector';
    const nameGreeting = customName.trim() ? ` ${customName.trim()}` : '';
    setCustomHook(
      `Hi${nameGreeting}! 👋\n\nI'm an AI Agent & Solution Specialist with Reference Agency (HR & B2B AI Consulting).\n\nNoticed ${comp}'s expansion in ${sec}.\n\nWe re-engineer and fix manual business & HR workflows first, then deploy tailored AI solutions to eliminate bottlenecks with 100% data privacy.\n\nWe're offering a Free 30-Min AI Readiness & Workflow Assessment Meeting to evaluate your operations.\n\nOpen to a quick free session this week?`
    );
  };

  const [showDossierModal, setShowDossierModal] = useState(false);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [clientDossier, setClientDossier] = useState<any>(null);

  const handleFetchDossier = async (outreachId: string) => {
    setShowDossierModal(true);
    setDossierLoading(true);
    try {
      const res = await apiFetch(`/api/whatsapp/outreach/${outreachId}/dossier`).then((r) => r.json());
      if (res.success) {
        setClientDossier(res.dossier);
      } else {
        setClientDossier(null);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setDossierLoading(false);
    }
  };

  const handleGenerateAiDorkPrompt = async (outreachId: string) => {
    setDossierLoading(true);
    try {
      const res = await apiFetch(`/api/whatsapp/outreach/${outreachId}/dossier`, {
        method: 'POST',
      }).then((r) => r.json());
      if (res.success) {
        setClientDossier(res.dossier);
      } else {
        showError(res.error || 'Failed to generate AI Dork prompt');
      }
    } catch (e: any) {
      console.error(e);
      showError(e.message || 'Failed to generate AI Dork prompt');
    } finally {
      setDossierLoading(false);
    }
  };

  const [isConnecting, setIsConnecting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const [adminToken, setAdminToken] = useState('');
  const [settings, setSettings] = useState({
    gatewayUrl: 'http://localhost:2785',
    systemPrompt:
      'You are an expert B2B AI Solution Engineer & Sales Representative for Reference Agency — an HR & AI Consulting Agency. Your goal is to engage potential B2B clients warmly on WhatsApp, understand their operational/HR/technical challenges, present our custom agentic solutions (D4G Framework) with technical precision and anti-buzzword clarity, answer architecture & integration questions, handle objections (IP, escrow, local hosting), and invite them to book a Free 30-Minute AI Readiness & Architecture Assessment Meeting before discussing custom pricing. (Respond in natural Egyptian Arabic first if contact is Egyptian/Arab).',
    delaySeconds: 5,
    autoReply: true,
    slangEnabled: true,
  });

  const buildSettingsAuthHeaders = useCallback(() => {
    const headers: Record<string, string> = {};
    if (adminToken.trim()) {
      headers['Authorization'] = `Bearer ${adminToken.trim()}`;
    }
    return headers;
  }, [adminToken]);

  const loadOutreachThread = useCallback(async (outreachId: string) => {
    try {
      const res = await apiFetch(`/api/whatsapp/outreach/${outreachId}`).then((r) => r.json());
      if (res.success && res.outreach && selectedOutreachIdRef.current === outreachId) {
        setSelectedOutreach(res.outreach);
      }
    } catch (e) {
      console.error(e);
    }
  }, []);

  const loadOutreaches = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) setLoading(true);
    try {
      const outRes = await fetch('/api/whatsapp/outreach').then((r) => r.json());
      if (outRes.success) {
        const incoming: WhatsAppOutreach[] = outRes.outreaches || [];
        setOutreaches((prev) => {
          if (prev.length <= incoming.length) {
            return incoming;
          }
          const incomingIds = new Set(incoming.map((item) => item.id));
          const olderLoaded = prev.filter((item) => !incomingIds.has(item.id));
          return [...incoming, ...olderLoaded];
        });
        if (typeof outRes.queuedCount === 'number') {
          setTotalQueuedCount(outRes.queuedCount);
        }
        setNextCursor((prevCursor) => (prevCursor === null ? outRes.nextCursor ?? null : prevCursor));
        setHasMore((prevHasMore) => (prevHasMore ? prevHasMore : Boolean(outRes.hasMore)));
      }
    } catch (e) {
      console.error(e);
    } finally {
      if (!options?.silent) setLoading(false);
    }
  }, []);

  const loadMoreOutreaches = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const outRes = await fetch(
        `/api/whatsapp/outreach?cursor=${encodeURIComponent(nextCursor)}`
      ).then((r) => r.json());
      if (outRes.success) {
        const incoming: WhatsAppOutreach[] = outRes.outreaches || [];
        setOutreaches((prev) => {
          const existingIds = new Set(prev.map((item) => item.id));
          const uniqueIncoming = incoming.filter((item) => !existingIds.has(item.id));
          return [...prev, ...uniqueIncoming];
        });
        if (typeof outRes.queuedCount === 'number') {
          setTotalQueuedCount(outRes.queuedCount);
        }
        setNextCursor(outRes.nextCursor ?? null);
        setHasMore(Boolean(outRes.hasMore));
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore]);

  const loadPipeline = useCallback(
    async (options?: { silent?: boolean }) => {
      const activeId = selectedOutreachIdRef.current;
      await Promise.all([
        loadOutreaches(options),
        activeId ? loadOutreachThread(activeId) : Promise.resolve(),
      ]);
    },
    [loadOutreaches, loadOutreachThread]
  );

  const loadSessions = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) setLoading(true);
    try {
      const sessRes = await apiFetch('/api/whatsapp/sessions').then((r) => r.json());
      if (sessRes.success) setSessions(sessRes.sessions);
    } catch (e) {
      console.error(e);
    } finally {
      if (!options?.silent) setLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) setLoading(true);
    try {
      const setRes = await apiFetch('/api/whatsapp/settings', {
        headers: buildSettingsAuthHeaders(),
        credentials: 'same-origin',
      })
        .then((r) => r.json())
        .catch(() => ({ success: false }));
      if (setRes.success && setRes.settings) {
        setSettings((prev) => ({
          ...prev,
          gatewayUrl: setRes.settings.gatewayUrl ?? prev.gatewayUrl,
          systemPrompt: setRes.settings.systemPrompt ?? prev.systemPrompt,
          delaySeconds: setRes.settings.delaySeconds ?? prev.delaySeconds,
          autoReply: setRes.settings.autoReply ?? prev.autoReply,
          slangEnabled: setRes.settings.slangEnabled ?? prev.slangEnabled,
        }));
      }
    } catch (e) {
      console.error(e);
    } finally {
      if (!options?.silent) setLoading(false);
    }
  }, [buildSettingsAuthHeaders]);

  const handleSelectOutreach = useCallback(
    (outreach: WhatsAppOutreach) => {
      selectedOutreachIdRef.current = outreach.id;
      setSelectedOutreach(outreach);
      void loadOutreachThread(outreach.id);
    },
    [loadOutreachThread]
  );

  const handleRefresh = useCallback(() => {
    if (activeTab === 'pipeline') {
      void loadPipeline();
    } else if (activeTab === 'sessions') {
      void loadSessions();
    } else {
      void loadSettings();
    }
  }, [activeTab, loadPipeline, loadSessions, loadSettings]);

  // Load settings and initial session status once on mount
  useEffect(() => {
    void loadSettings({ silent: true });
    void loadSessions({ silent: true });
  }, [loadSettings, loadSessions]);

  // Split 8-second polling by activeTab and pause when tab is hidden
  useEffect(() => {
    if (activeTab === 'settings') {
      return;
    }

    const fetchForTab = (silent: boolean) => {
      if (activeTab === 'pipeline') {
        void loadPipeline({ silent });
      } else if (activeTab === 'sessions') {
        void loadSessions({ silent });
      }
    };

    let intervalId: ReturnType<typeof setInterval> | null = null;

    const startPolling = () => {
      if (intervalId !== null) return;
      intervalId = setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        fetchForTab(true);
      }, 8000);
    };

    const stopPolling = () => {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    if (document.visibilityState !== 'hidden') {
      fetchForTab(false);
      startPolling();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopPolling();
      } else {
        fetchForTab(true);
        startPolling();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [activeTab, loadPipeline, loadSessions]);

  // Prevent window page auto-scrolling on state changes
  useEffect(() => {
    if (chatEndRef.current && chatEndRef.current.parentElement) {
      chatEndRef.current.parentElement.scrollTop = chatEndRef.current.parentElement.scrollHeight;
    }
  }, [selectedOutreach?.messages?.length]);

  const activeSession = sessions[0] || null;
  const isConnected = activeSession?.status === 'WORKING';

  const queuedCount = useMemo(() => {
    if (typeof totalQueuedCount === 'number') return totalQueuedCount;
    return outreaches.filter((o) => o.status === 'queued').length;
  }, [totalQueuedCount, outreaches]);

  const handleStatusChange = async (id: string, newStatus: string) => {
    const existing = outreaches.find((o) => o.id === id);
    if (existing && typeof totalQueuedCount === 'number') {
      if (existing.status === 'queued' && newStatus !== 'queued') {
        setTotalQueuedCount((c) => (typeof c === 'number' ? Math.max(0, c - 1) : c));
      } else if (existing.status !== 'queued' && newStatus === 'queued') {
        setTotalQueuedCount((c) => (typeof c === 'number' ? c + 1 : c));
      }
    }
    setOutreaches((prev) =>
      prev.map((o) => (o.id === id ? { ...o, status: newStatus } : o))
    );
    if (selectedOutreach?.id === id) {
      setSelectedOutreach((prev) => (prev ? { ...prev, status: newStatus } : null));
    }
  };

  const handleStartCustomChat = async () => {
    if (!customPhone.trim()) return;
    setIsConnecting(true);
    try {
      const res = await apiFetch('/api/whatsapp/connect-leads', {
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
          autoSend: autoSend,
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
        await loadOutreaches();
        if (res.outreaches && res.outreaches.length > 0) {
          handleSelectOutreach(res.outreaches[0]);
        }
      } else {
        showError(res.error || 'Failed to start custom chat');
      }
    } catch (e: any) {
      console.error(e);
      showError(e.message || 'Failed to start chat');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleStartSession = async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sales-agent-1' }),
      }).then((r) => r.json());

      if (res.success) {
        await loadSessions();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const handleResetSession = async () => {
    setLoading(true);
    setStatusMsg('Resetting WhatsApp session & generating new QR code...');
    try {
      const activeSess = sessions[0] || { sessionId: 'sales-agent-1' };
      const res = await apiFetch('/api/whatsapp/sessions/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSess.sessionId }),
      }).then((r) => r.json());

      if (res.success) {
        setStatusMsg('Session reset successfully! Scan the new QR code below.');
        await loadSessions();
      } else {
        setStatusMsg(`Reset failed: ${res.error || 'Unknown error'}`);
      }
    } catch (e: any) {
      console.error(e);
      setStatusMsg(`Reset error: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleRequestPairingCode = async () => {
    if (!pairingPhoneInput.trim()) {
      const msg =
        'Please enter your full WhatsApp phone number with country code (e.g. 201012345678)';
      setPairingError(msg);
      showError(msg);
      return;
    }
    setPairingError(null);
    setPairingLoading(true);
    setStatusMsg('Requesting 8-digit WhatsApp pairing code from OpenWA...');
    try {
      const activeSess = sessions[0] || { sessionId: 'sales-agent-1' };
      const res = await apiFetch('/api/whatsapp/sessions/pairing-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSess.sessionId, phoneNumber: pairingPhoneInput }),
      }).then((r) => r.json());

      if (res.success && res.pairingCode) {
        setPairingCodeResult(res.pairingCode);
        setStatusMsg('8-Digit Pairing Code generated! Open WhatsApp on phone -> Linked Devices -> Link with Phone Number.');
        await loadSessions();
      } else {
        const errMsg = res.error || 'Failed to generate pairing code';
        setPairingError(errMsg);
        showError(errMsg);
        setStatusMsg(`Pairing error: ${errMsg}`);
      }
    } catch (e: any) {
      console.error(e);
      const errMsg = e.message || 'Failed to generate pairing code';
      setPairingError(errMsg);
      showError(errMsg);
      setStatusMsg(`Pairing error: ${e.message}`);
    } finally {
      setPairingLoading(false);
    }
  };

  const handleSendReply = async (overrideText?: string) => {
    const text = overrideText || replyText;
    if (!selectedOutreach || !text.trim()) return;

    setSending(true);
    try {
      const res = await apiFetch(`/api/whatsapp/chats/${selectedOutreach.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text.trim() }),
      }).then((r) => r.json());

      if (res.success) {
        if (!overrideText) setReplyText('');
        setSelectedOutreach((prev) =>
          prev
            ? {
                ...prev,
                status: 'sent',
                messages: [
                  ...prev.messages,
                  {
                    id: Math.random().toString(),
                    direction: 'outbound',
                    body: text.trim(),
                    senderJid: 'sdr_agent',
                    createdAt: new Date().toISOString(),
                  },
                ],
              }
            : null
        );
        await loadPipeline({ silent: true });
      } else {
        showError(`Failed to send WhatsApp message: ${res.error}`);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setSending(false);
    }
  };

  const handleDispatchQueued = async (targetOutreachId?: string) => {
    setDispatchingBatch(true);
    setStatusMsg(null);
    try {
      const res = await apiFetch('/api/whatsapp/outreach/send-queued', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(targetOutreachId ? { outreachId: targetOutreachId } : {}),
      }).then((r) => r.json());

      if (res.success) {
        const msg = targetOutreachId
          ? 'Dispatched initial hook message!'
          : `Dispatched ${res.dispatchedCount} queued message(s)!`;
        setStatusMsg(msg);
        setTimeout(() => setStatusMsg(null), 3000);
        await loadPipeline({ silent: true });

        if (selectedOutreach && targetOutreachId === selectedOutreach.id) {
          setSelectedOutreach((prev) => (prev ? { ...prev, status: 'sent' } : null));
        }
      } else {
        showError(`Dispatch Error: ${res.error}`);
      }
    } catch (e: any) {
      showError(`Dispatch Failed: ${e.message}`);
    } finally {
      setDispatchingBatch(false);
    }
  };

  const handleSaveSettings = async () => {
    try {
      const res = await apiFetch('/api/whatsapp/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...buildSettingsAuthHeaders(),
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          systemPrompt: settings.systemPrompt,
          delaySeconds: settings.delaySeconds,
          autoReply: settings.autoReply,
          slangEnabled: settings.slangEnabled,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        showError(data.error || `Failed to save settings (HTTP ${res.status})`);
        return;
      }
      if (data.settings) {
        setSettings((prev) => ({
          ...prev,
          gatewayUrl: data.settings.gatewayUrl ?? prev.gatewayUrl,
          systemPrompt: data.settings.systemPrompt ?? prev.systemPrompt,
          delaySeconds: data.settings.delaySeconds ?? prev.delaySeconds,
          autoReply: data.settings.autoReply ?? prev.autoReply,
          slangEnabled: data.settings.slangEnabled ?? prev.slangEnabled,
        }));
      }
      showStatus('WhatsApp AI Settings saved.');
    } catch (e: any) {
      console.error(e);
      showError(e?.message || 'Failed to save settings.');
    }
  };

  const filteredOutreaches = useMemo(() => {
    const normalizedQuery = searchQuery.toLowerCase();
    return outreaches.filter((o) => {
      const matchSearch =
        (o.recipientName || '').toLowerCase().includes(normalizedQuery) ||
        o.contactPhone.includes(searchQuery);
      const matchStatus = filterStatus === 'all' || o.status === filterStatus;
      return matchSearch && matchStatus;
    });
  }, [outreaches, searchQuery, filterStatus]);

  return (
    <Tabs
      value={activeTab}
      onValueChange={(val) => setActiveTab(val as 'pipeline' | 'sessions' | 'settings')}
      className="space-y-4 font-sans text-zinc-100 antialiased"
    >
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-[#11131c]/80 backdrop-blur-md border border-zinc-800/40 rounded-xl p-3.5 shadow-sm">
        <TabList
          aria-label="WhatsApp AI Agent sections"
          className="gap-1.5 bg-[#0a0b0e] p-1 rounded-lg border border-control-rim"
        >
          <Tab
            value="pipeline"
            className="px-3 py-1.5 text-xs font-medium rounded-md transition-all flex items-center gap-2"
            activeClassName="bg-zinc-800 text-white font-semibold"
            inactiveClassName="text-zinc-400 hover:text-zinc-200"
          >
            <MessageSquare className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
            <span>Conversations</span>
            {outreaches.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-zinc-700/60 text-white text-[10px] font-mono">
                {outreaches.length}
              </span>
            )}
          </Tab>

          <Tab
            value="sessions"
            className="px-3 py-1.5 text-xs font-medium rounded-md transition-all flex items-center gap-2"
            activeClassName="bg-zinc-800 text-white font-semibold"
            inactiveClassName="text-zinc-400 hover:text-zinc-200"
          >
            <QrCode className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
            <span>Connection & QR</span>
            <StatusBadge
              variant={isConnected ? 'success' : 'neutral'}
              label={isConnected ? 'Connected' : 'Offline'}
              icon={
                isConnected ? (
                  <Wifi className="w-3 h-3" aria-hidden="true" />
                ) : (
                  <WifiOff className="w-3 h-3" aria-hidden="true" />
                )
              }
              size="xs"
            />
          </Tab>

          <Tab
            value="settings"
            className="px-3 py-1.5 text-xs font-medium rounded-md transition-all flex items-center gap-2"
            activeClassName="bg-zinc-800 text-white font-semibold"
            inactiveClassName="text-zinc-400 hover:text-zinc-200"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
            <span>AI Settings</span>
          </Tab>
        </TabList>

        <div className="flex items-center gap-2 justify-end flex-wrap">
          {queuedCount > 0 && (
            <button
              type="button"
              onClick={() => handleDispatchQueued()}
              disabled={dispatchingBatch}
              className="px-3.5 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-zinc-950 text-xs font-semibold flex items-center gap-1.5 transition-all shadow-md"
            >
              {dispatchingBatch ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-zinc-950" aria-hidden="true" />
              ) : (
                <Zap className="w-3.5 h-3.5 fill-current text-zinc-950" aria-hidden="true" />
              )}
              <span>Send Queued Messages ({queuedCount})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowCustomModal(true)}
            className="px-3 py-1.5 rounded-lg bg-[#0a0b0e] hover:bg-zinc-800/60 border border-control-rim text-zinc-200 text-xs font-medium flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
            <span>New Chat</span>
          </button>

          <IconButton
            onClick={handleRefresh}
            aria-label="Refresh conversations"
            className="p-1.5 rounded-lg border border-control-rim bg-[#0a0b0e] text-zinc-400 hover:text-white transition-colors"
            title="Refresh Conversations"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin motion-reduce:animate-none')} />
          </IconButton>
        </div>
      </div>

      {statusMsg && (
        <AlertBanner variant="status" className="p-2.5 rounded-lg font-medium animate-in fade-in">
          {statusMsg}
        </AlertBanner>
      )}

      <TabPanel value="pipeline">
        <div className="flex flex-col lg:flex-row h-[600px] min-h-[550px] bg-[#11131c]/80 backdrop-blur-md rounded-xl border border-zinc-800/40 overflow-hidden shadow-sm">
          <div className="w-full lg:w-[360px] border-r border-zinc-800/40 flex flex-col bg-[#0a0b0e]/60 flex-shrink-0">
            <div className="p-3 border-b border-zinc-800/40 space-y-2">
              <FormField
                label="Search contact or phone"
                visuallyHiddenLabel
                className="relative"
              >
                {(fieldProps) => (
                  <>
                    <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-zinc-400 pointer-events-none" aria-hidden="true" />
                    <input
                      {...fieldProps}
                      type="text"
                      placeholder="Search contact or phone..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full bg-[#11131c] border border-control-rim rounded-lg pl-9 pr-3 py-1.5 text-xs text-white placeholder:text-zinc-400"
                    />
                  </>
                )}
              </FormField>

              <div className="flex items-center gap-1.5">
                {['all', 'queued', 'sent', 'replied', 'closed'].map((st) => (
                  <button
                    key={st}
                    onClick={() => setFilterStatus(st)}
                    className={cn(
                      'px-2 py-0.5 rounded text-[11px] font-medium capitalize transition-colors',
                      filterStatus === st
                        ? 'bg-zinc-800 text-white font-semibold'
                        : 'text-zinc-400 hover:text-zinc-200'
                    )}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/30">
              {filteredOutreaches.length === 0 ? (
                <div className="p-10 text-center text-zinc-400 text-xs space-y-2">
                  <MessageSquare className="w-8 h-8 text-zinc-400 mx-auto stroke-1" />
                  <div className="text-zinc-300 font-medium">No conversations found</div>
                  <p className="text-zinc-400 text-[11px]">Click &quot;New Chat&quot; to start messaging.</p>
                </div>
              ) : (
                filteredOutreaches.map((o) => {
                  const isActive = selectedOutreach?.id === o.id;
                  const lastMsg = o.messages?.length > 0 ? o.messages[o.messages.length - 1] : null;

                  return (
                    <SelectableCard
                      key={o.id}
                      label={
                        o.recipientName
                          ? `${o.recipientName} (${o.contactPhone})`
                          : o.contactPhone
                      }
                      onSelect={() => handleSelectOutreach(o)}
                      selected={isActive}
                      selectionMode="current"
                      className={cn(
                        'p-3 transition-colors space-y-1.5',
                        isActive
                          ? 'bg-[#181a26] border-l-2 border-l-emerald-400'
                          : 'hover:bg-[#12141e]'
                      )}
                      triggerClassName="focus-visible:ring-emerald-400"
                      actionsClassName="flex items-center justify-between text-[11px] text-zinc-500 font-mono"
                      actions={
                        <>
                          <span>{o.contactPhone}</span>
                          {o.status === 'queued' && (
                            <button
                              type="button"
                              onClick={() => handleDispatchQueued(o.id)}
                              className="text-[10px] text-emerald-400 hover:underline font-sans font-medium rounded px-1 py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                            >
                              Send Hook Now
                            </button>
                          )}
                        </>
                      }
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-7 h-7 rounded-full bg-zinc-800 flex items-center justify-center text-xs font-semibold text-emerald-400 shrink-0 uppercase">
                              {(o.recipientName || o.contactPhone)?.[0] || '?'}
                            </div>
                            <span className="text-xs font-semibold text-white truncate">
                              {o.recipientName || 'Lead'}
                            </span>
                          </div>

                          <span className="text-[10px] text-zinc-500 font-mono shrink-0">
                            {timeAgo(o.updatedAt)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs text-zinc-400 truncate max-w-[200px]">
                            {lastMsg ? lastMsg.body : o.initialHook || 'No messages yet'}
                          </p>

                          <span
                            className={cn(
                              'text-[10px] font-medium px-2 py-0.5 rounded-full capitalize shrink-0',
                              o.status === 'replied' && 'bg-emerald-950 text-emerald-300 border border-emerald-800/40',
                              o.status === 'sent' && 'bg-indigo-950 text-indigo-300 border border-indigo-800/40',
                              o.status === 'queued' && 'bg-amber-950 text-amber-300 border border-amber-800/40',
                              o.status === 'closed' && 'bg-zinc-900 text-zinc-400'
                            )}
                          >
                            {o.status}
                          </span>
                        </div>
                      </div>
                    </SelectableCard>
                  );
                })
              )}
              {hasMore && (
                <div className="p-2.5 text-center">
                  <button
                    type="button"
                    onClick={loadMoreOutreaches}
                    disabled={loadingMore}
                    className="w-full py-1.5 px-3 rounded-lg bg-[#11131c] hover:bg-zinc-800/70 border border-zinc-800/60 text-zinc-300 text-xs font-medium transition-colors disabled:opacity-50"
                  >
                    {loadingMore ? 'Loading more...' : 'Load more conversations'}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="flex-1 flex flex-col bg-[#090a0f] relative">
            {selectedOutreach ? (
              <>
                <div className="flex items-center justify-between px-5 py-3 border-b border-zinc-800/40 bg-[#11131c]/60">
                  <div className="space-y-0.5">
                    <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                      {selectedOutreach.recipientName || 'Lead'}
                    </h3>
                    <span className="text-xs font-mono text-zinc-400">
                      {selectedOutreach.contactPhone}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => selectedOutreach && handleFetchDossier(selectedOutreach.id)}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium bg-cyan-950/80 hover:bg-cyan-900 border border-cyan-800/60 text-cyan-300 flex items-center gap-1.5 transition-colors cursor-pointer"
                      title="View Client Custom AI System Prompt & Knowledge Base Dossier"
                    >
                      <Bot className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Custom System Prompt</span>
                    </button>

                    {selectedOutreach.status === 'queued' && (
                      <button
                        onClick={() => handleDispatchQueued(selectedOutreach.id)}
                        disabled={dispatchingBatch}
                        className="px-3 py-1 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-zinc-950 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                      >
                        <Zap className="w-3.5 h-3.5 fill-current" />
                        <span>Send Initial Hook Now</span>
                      </button>
                    )}

                    <FormField label="Conversation status" visuallyHiddenLabel>
                      <select
                        value={selectedOutreach.status}
                        onChange={(e) => handleStatusChange(selectedOutreach.id, e.target.value)}
                        className="px-2.5 py-1 rounded-lg text-xs font-medium bg-[#0a0b0e] border border-control-rim text-zinc-200 cursor-pointer"
                      >
                        <option value="queued">Queued</option>
                        <option value="sent">Sent</option>
                        <option value="replied">Replied</option>
                        <option value="closed">Closed</option>
                      </select>
                    </FormField>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
                  {selectedOutreach.initialHook && (
                    <div className="p-3.5 rounded-xl bg-emerald-950/20 border border-emerald-900/40 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-emerald-400 font-semibold uppercase text-[10px] tracking-wider flex items-center gap-1">
                          <Bot className="w-3.5 h-3.5" /> Generated Initial Outreach Hook
                        </span>
                        {selectedOutreach.status === 'queued' && (
                          <button
                            type="button"
                            onClick={() => handleSendReply(selectedOutreach.initialHook)}
                            disabled={sending}
                            className="px-2.5 py-1 rounded bg-emerald-950 hover:bg-emerald-900 border border-emerald-800 text-emerald-300 text-[11px] font-semibold flex items-center gap-1 transition-colors"
                          >
                            <Send className="w-3 h-3 text-emerald-400" />
                            Send Hook Now
                          </button>
                        )}
                      </div>
                      <p className="text-zinc-200 leading-relaxed italic bg-[#0a0b0e] p-2.5 rounded-lg border border-zinc-800/40">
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
                            'max-w-[75%] px-3.5 py-2.5 rounded-2xl text-xs leading-relaxed shadow-sm',
                            m.direction === 'outbound'
                              ? 'bg-[#0f2219] border border-emerald-900/40 text-emerald-100 rounded-br-none'
                              : 'bg-[#181a24] border border-zinc-800/40 text-zinc-200 rounded-bl-none'
                          )}
                        >
                          <p className="whitespace-pre-wrap">{m.body}</p>
                          <span className="block text-[10px] text-zinc-400 mt-1 text-right font-mono">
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

                <div className="p-4 border-t border-zinc-800/40 bg-[#11131c]/60">
                  <div className="flex items-center gap-2">
                    <FormField
                      label="WhatsApp reply message"
                      visuallyHiddenLabel
                      className="flex-1"
                    >
                      <input
                        type="text"
                        placeholder="Type WhatsApp reply message..."
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handleSendReply()}
                        className="w-full px-3.5 py-2 bg-[#0a0b0e] border border-control-rim rounded-xl text-xs text-white placeholder:text-zinc-400"
                      />
                    </FormField>
                    <button
                      onClick={() => handleSendReply()}
                      disabled={sending || !replyText.trim()}
                      className="px-4 py-2 bg-emerald-400 hover:bg-emerald-300 disabled:bg-zinc-800 disabled:text-zinc-400 text-ink-on-brand font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-colors"
                    >
                      {sending ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      ) : (
                        <Send className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                      )}
                      <span>Send</span>
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-zinc-400 space-y-2">
                <MessageSquare className="w-10 h-10 text-zinc-400 stroke-1" aria-hidden="true" />
                <div className="text-zinc-300 font-medium text-sm">Select a Conversation</div>
                <p className="text-zinc-400 text-xs">Choose a contact on the left to start chatting.</p>
              </div>
            )}
          </div>
        </div>
      </TabPanel>

      <TabPanel value="sessions">
        <div className="bg-[#11131c]/80 backdrop-blur-md border border-zinc-800/40 rounded-xl p-5 space-y-5 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-zinc-800/40 pb-3 gap-3">
            <div className="space-y-0.5">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <QrCode className="w-4 h-4 text-emerald-400" />
                OpenWA Gateway Session & Device Pairing
              </h3>
              <p className="text-xs text-zinc-400">
                Pair your WhatsApp account via QR Code scan or 8-Digit Phone Pairing Code.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleStartSession}
                disabled={loading}
                className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-semibold text-xs flex items-center gap-1.5 transition-colors border border-control-rim cursor-pointer"
              >
                <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
                <span>Check Status</span>
              </button>

              <button
                onClick={handleResetSession}
                disabled={loading}
                className="px-3.5 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-ink-on-brand font-bold text-xs flex items-center gap-1.5 transition-colors shadow-sm cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5 text-current" />
                <span>⚡ Force Re-Generate Fresh QR</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 bg-[#0a0b0e] p-1.5 rounded-xl border border-control-rim w-fit">
            <button
              onClick={() => setPairingMode('qr')}
              className={cn(
                'px-4 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5',
                pairingMode === 'qr'
                  ? 'bg-emerald-500 text-ink-on-brand shadow-md font-bold'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>1. Scan QR Code</span>
            </button>

            <button
              onClick={() => setPairingMode('code')}
              className={cn(
                'px-4 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5',
                pairingMode === 'code'
                  ? 'bg-emerald-500 text-ink-on-brand shadow-md font-bold'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <Phone className="w-3.5 h-3.5" />
              <span>2. Link via 8-Digit Code</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="bg-[#0a0b0e] p-5 rounded-xl border border-zinc-800/40 space-y-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400 font-medium">Session ID</span>
                <span className="font-mono text-zinc-200 font-semibold">sales-agent-1</span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-zinc-400 font-medium">Gateway Endpoint</span>
                <span className="font-mono text-indigo-400 font-semibold">{settings.gatewayUrl}</span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-zinc-400 font-medium">Engine Type</span>
                <span className="font-mono text-zinc-300">whatsapp-web.js (Headless)</span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-zinc-400 font-medium">Connection Status</span>
                <span
                  className={cn(
                    'px-2.5 py-0.5 rounded-full text-xs font-semibold capitalize',
                    isConnected
                      ? 'bg-emerald-950 text-emerald-300 border border-emerald-800/40'
                      : activeSession?.status === 'FAILED'
                      ? 'bg-rose-950 text-rose-300 border border-rose-800/40'
                      : 'bg-amber-950 text-amber-300 border border-amber-800/40'
                  )}
                >
                  {activeSession?.status || 'Disconnected'}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-zinc-400 font-medium">Linked Phone Number</span>
                <span className="font-mono text-emerald-300 font-semibold">
                  {activeSession?.phoneNumber ? `+${activeSession.phoneNumber}` : 'Not Paired'}
                </span>
              </div>

              <div className="pt-3 border-t border-zinc-800/40 space-y-2">
                <button
                  onClick={handleResetSession}
                  disabled={loading}
                  className="w-full py-2.5 px-3 rounded-lg bg-rose-500 hover:bg-rose-400 text-ink-on-brand font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer"
                >
                  <RefreshCw className={cn('w-4 h-4', loading && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
                  <span>⚡ Force Reset & Re-Generate Fresh QR Code</span>
                </button>
              </div>
            </div>

            <div className="bg-[#0a0b0e] p-5 rounded-xl border border-zinc-800/40 text-center space-y-4 flex flex-col items-center justify-center min-h-[260px]">
              {isConnected ? (
                <div className="space-y-2 text-center py-4">
                  <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
                  <div className="text-sm font-semibold text-white">WhatsApp Agent Connected & Ready</div>
                  <p className="text-xs text-zinc-400">Your phone is linked. Ready to perform automated outreach.</p>
                </div>
              ) : pairingMode === 'qr' ? (
                activeSession?.qrCodeUrl ? (
                  <div className="space-y-3">
                    <img
                      src={activeSession.qrCodeUrl}
                      alt="WhatsApp QR Code"
                      className="w-48 h-48 mx-auto rounded-xl border border-zinc-700 bg-white p-2 shadow-xl"
                    />
                    <p className="text-xs text-amber-300 font-medium">
                      Scan with WhatsApp on phone (Menu &gt; Linked Devices &gt; Link a Device)
                    </p>
                    <button
                      onClick={handleResetSession}
                      disabled={loading}
                      className="text-xs text-rose-400 hover:text-rose-300 underline font-semibold cursor-pointer block mx-auto"
                    >
                      QR Code expired or not reading? Regenerate Fresh QR Code
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3 text-center text-zinc-400 text-xs py-4">
                    <Bot className="w-8 h-8 text-zinc-400 mx-auto" />
                    <div>Session disconnected or generating QR code...</div>
                    <button
                      onClick={handleResetSession}
                      disabled={loading}
                      className="px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-ink-on-brand font-bold text-xs flex items-center gap-1.5 mx-auto transition-colors cursor-pointer shadow-md"
                    >
                      <QrCode className="w-4 h-4 text-current" />
                      <span>Generate Fresh QR Code</span>
                    </button>
                  </div>
                )
              ) : (
                <div className="w-full space-y-4 text-left">
                  <div className="space-y-1 text-center">
                    <h4 className="text-xs font-bold text-white uppercase tracking-wider">Link via 8-Digit Phone Code</h4>
                    <p className="text-[11px] text-zinc-400">Enter your full international WhatsApp phone number.</p>
                  </div>

                  <div className="flex items-center gap-2">
                    <FormField
                      label="WhatsApp phone number for pairing code"
                      visuallyHiddenLabel
                      className="flex-1"
                    >
                      {(fieldProps) => (
                        <input
                          {...fieldProps}
                          type="text"
                          aria-invalid={pairingError ? 'true' : undefined}
                          aria-describedby={pairingError ? 'pairing-phone-error' : undefined}
                          placeholder="e.g. 201012345678 (Country code + number)"
                          value={pairingPhoneInput}
                          onChange={(e) => {
                            setPairingPhoneInput(e.target.value);
                            if (pairingError) setPairingError(null);
                          }}
                          className="w-full px-3 py-2 bg-zinc-900 border border-control-rim rounded-lg text-xs text-white placeholder:text-zinc-400 focus:border-emerald-500"
                        />
                      )}
                    </FormField>
                    <button
                      onClick={handleRequestPairingCode}
                      disabled={pairingLoading}
                      className="px-3.5 py-2 bg-emerald-500 hover:bg-emerald-400 text-ink-on-brand font-bold rounded-lg text-xs transition-colors shrink-0"
                    >
                      {pairingLoading ? 'Generating...' : 'Get Code'}
                    </button>
                  </div>

                  {pairingError && (
                    <AlertBanner id="pairing-phone-error" variant="error">
                      {pairingError}
                    </AlertBanner>
                  )}

                  {pairingCodeResult && (
                    <div className="p-4 bg-emerald-950/40 border border-emerald-500/40 rounded-xl text-center space-y-2">
                      <div className="text-[11px] text-zinc-400 uppercase font-mono tracking-wider">Your Pairing Code</div>
                      <div className="text-2xl font-bold font-mono text-emerald-400 tracking-widest bg-zinc-900 py-2 px-4 rounded-lg border border-emerald-500/30 w-fit mx-auto select-all">
                        {pairingCodeResult}
                      </div>
                      <p className="text-[11px] text-zinc-300">
                        Open WhatsApp on phone &gt; Linked Devices &gt; Link a Device &gt; <b>Link with phone number instead</b> &gt; Enter code above.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </TabPanel>

      <TabPanel value="settings">
        <div className="bg-[#11131c]/80 backdrop-blur-md border border-zinc-800/40 rounded-xl p-5 space-y-4 shadow-sm">
          <div className="border-b border-zinc-800/40 pb-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-cyan-400" />
              WhatsApp AI Sales Agent Settings
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Configure system prompts, dispatch delays, and auto-reply parameters.
            </p>
          </div>

          <div className="space-y-4 text-xs">
            <FormField
              label="Admin API Token"
              className="space-y-1"
              labelClassName="text-zinc-300 font-medium mb-0"
            >
              <input
                type="password"
                placeholder="Enter ADMIN_API_TOKEN to load or save settings"
                value={adminToken}
                onChange={(e) => setAdminToken(e.target.value)}
                className="w-full bg-[#0a0b0e] border border-control-rim rounded-lg px-3.5 py-2 text-xs text-white font-mono"
              />
            </FormField>

            <FormField
              label="Gateway URL (read-only, configured via OPENWA_URL)"
              className="space-y-1"
              labelClassName="text-zinc-300 font-medium mb-0"
            >
              <input
                type="text"
                readOnly
                value={settings.gatewayUrl}
                className="w-full bg-[#0a0b0e]/60 border border-control-rim rounded-lg px-3.5 py-2 text-xs text-zinc-400 font-mono cursor-not-allowed"
              />
            </FormField>

            <FormField
              label="AI SDR System Prompt"
              className="space-y-1"
              labelClassName="text-zinc-300 font-medium mb-0"
            >
              <textarea
                rows={5}
                value={settings.systemPrompt}
                onChange={(e) => setSettings({ ...settings, systemPrompt: e.target.value })}
                className="w-full bg-[#0a0b0e] border border-control-rim rounded-lg p-3 text-xs text-zinc-200 font-mono leading-relaxed resize-y"
              />
            </FormField>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <FormField
                label="Pacing Delay (Seconds per message)"
                className="space-y-1"
                labelClassName="text-zinc-300 font-medium mb-0"
              >
                <input
                  type="number"
                  value={settings.delaySeconds}
                  onChange={(e) => setSettings({ ...settings, delaySeconds: parseInt(e.target.value, 10) || 5 })}
                  className="w-full bg-[#0a0b0e] border border-control-rim rounded-lg px-3.5 py-2 text-xs text-white font-mono"
                />
              </FormField>

              <div className="flex items-center gap-3 pt-4">
                <input
                  type="checkbox"
                  id="auto-reply-chk"
                  checked={settings.autoReply}
                  onChange={(e) => setSettings({ ...settings, autoReply: e.target.checked })}
                  className="w-4 h-4 rounded border-zinc-800 bg-zinc-900 text-emerald-500 cursor-pointer"
                />
                <label htmlFor="auto-reply-chk" className="text-zinc-200 font-medium cursor-pointer">
                  Enable AI Auto-Reply on Inbound Leads
                </label>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                onClick={handleSaveSettings}
                className="px-5 py-2 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-zinc-950 font-semibold text-xs transition-colors shadow-sm"
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      </TabPanel>

      {showCustomModal && (
        <ModalDialog
          open={true}
          onClose={() => setShowCustomModal(false)}
          title={
            <span className="flex items-center gap-2">
              <Phone className="w-4 h-4 text-emerald-400" aria-hidden="true" />
              <span>Start New Direct WhatsApp Outreach</span>
            </span>
          }
          showCloseButton={true}
          closeLabel="Close dialog"
          maxWidthClassName="max-w-lg"
          backdropClassName="backdrop:bg-black/75 backdrop:backdrop-blur-md"
          panelClassName="bg-[#11131c] border border-zinc-800/80 rounded-2xl p-5 w-full space-y-4 shadow-2xl animate-in fade-in max-h-[90vh] flex flex-col"
          headerClassName="flex items-center justify-between border-b border-zinc-800/40 pb-3 shrink-0"
          titleClassName="text-sm font-semibold text-white"
          closeButtonClassName="p-1 rounded-lg text-zinc-400 hover:text-white border border-control-rim hover:bg-zinc-800 transition-colors shrink-0"
        >

            <div className="space-y-3.5 text-xs overflow-y-auto pr-1 flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FormField
                  label={
                    <>
                      <span>Phone Number *</span>
                      <span className="text-zinc-400 text-[10px]">(with country code)</span>
                    </>
                  }
                  className="space-y-1"
                  labelClassName="text-zinc-300 font-medium flex items-center gap-1 mb-0"
                >
                  <input
                    type="text"
                    placeholder="e.g. +201092314597"
                    value={customPhone}
                    onChange={(e) => setCustomPhone(e.target.value)}
                    className="w-full bg-[#0a0b0e] border border-control-rim rounded-lg px-3.5 py-2 text-xs text-white placeholder:text-zinc-400 focus:border-emerald-500/50 font-mono"
                  />
                </FormField>

                <FormField
                  label="Contact Name"
                  className="space-y-1"
                  labelClassName="text-zinc-300 font-medium mb-0"
                >
                  <input
                    type="text"
                    placeholder="e.g. Hassan / م. أحمد"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    className="w-full bg-[#0a0b0e] border border-control-rim rounded-lg px-3.5 py-2 text-xs text-white placeholder:text-zinc-400 focus:border-emerald-500/50"
                  />
                </FormField>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <FormField
                  label="Company Name"
                  className="space-y-1"
                  labelClassName="text-zinc-400 text-[11px] font-medium mb-0"
                >
                  <input
                    type="text"
                    placeholder="e.g. Acme Corp"
                    value={customCompany}
                    onChange={(e) => setCustomCompany(e.target.value)}
                    className="w-full bg-[#0a0b0e] border border-control-rim rounded-lg px-3 py-1.5 text-xs text-white placeholder:text-zinc-400 focus:border-emerald-500/50"
                  />
                </FormField>

                <FormField
                  label="Job Title / Role"
                  className="space-y-1"
                  labelClassName="text-zinc-400 text-[11px] font-medium mb-0"
                >
                  <input
                    type="text"
                    placeholder="e.g. HR Director"
                    value={customJobTitle}
                    onChange={(e) => setCustomJobTitle(e.target.value)}
                    className="w-full bg-[#0a0b0e] border border-control-rim rounded-lg px-3 py-1.5 text-xs text-white placeholder:text-zinc-400 focus:border-emerald-500/50"
                  />
                </FormField>

                <FormField
                  label="Industry / Niche"
                  className="space-y-1"
                  labelClassName="text-zinc-400 text-[11px] font-medium mb-0"
                >
                  <input
                    type="text"
                    placeholder="e.g. Logistics / IT"
                    value={customSector}
                    onChange={(e) => setCustomSector(e.target.value)}
                    className="w-full bg-[#0a0b0e] border border-control-rim rounded-lg px-3 py-1.5 text-xs text-white placeholder:text-zinc-400 focus:border-emerald-500/50"
                  />
                </FormField>
              </div>

              <FormField
                label={
                  <>
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                    <span>Initial WhatsApp Outreach Hook</span>
                  </>
                }
                className="space-y-1.5 pt-1"
                labelClassName="text-zinc-200 font-medium flex items-center gap-1.5 mb-0"
                labelAction={
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={generateEgyptianHookPreview}
                      className="px-2 py-1 rounded bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[10px] font-medium transition-colors"
                    >
                      ⚡ Auto Egyptian (مصر)
                    </button>
                    <button
                      type="button"
                      onClick={generateEnglishHookPreview}
                      className="px-2 py-1 rounded bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-[10px] font-medium transition-colors"
                    >
                      ⚡ Auto English
                    </button>
                  </div>
                }
              >
                <textarea
                  rows={6}
                  placeholder="Enter or auto-generate the custom first message to be sent..."
                  value={customHook}
                  onChange={(e) => setCustomHook(e.target.value)}
                  className="w-full bg-[#0a0b0e] border border-control-rim rounded-xl p-3 text-xs text-emerald-300 placeholder:text-zinc-400 focus:border-emerald-500/50 leading-relaxed font-sans resize-none"
                />
              </FormField>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="autoSendHook"
                  checked={autoSend}
                  onChange={(e) => setAutoSend(e.target.checked)}
                  className="w-4 h-4 ml-1 rounded border-zinc-700 bg-zinc-900 text-emerald-500 cursor-pointer"
                />
                <label htmlFor="autoSendHook" className="text-xs text-zinc-300 font-medium cursor-pointer select-none">
                  Send Initial Hook Message Immediately via WhatsApp
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-zinc-800/40 shrink-0">
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-white transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleStartCustomChat}
                disabled={isConnecting || !customPhone.trim()}
                className="px-4 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 disabled:bg-zinc-800 disabled:text-zinc-400 text-ink-on-brand text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shadow-md"
              >
                {isConnecting ? <RefreshCw className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send className="w-3.5 h-3.5 fill-current" aria-hidden="true" />}
                <span>{autoSend ? 'Send & Start Chat' : 'Save to Queue'}</span>
              </button>
            </div>
        </ModalDialog>
      )}

      {showDossierModal && (
        <ModalDialog
          open={true}
          onClose={() => setShowDossierModal(false)}
          title="Client Custom System Prompt & Intelligence Dossier"
          subtitle="Auto-generated AI Sales Representative instructions and knowledge base for this exact client."
          icon={<Bot className="w-5 h-5 text-cyan-400 shrink-0" aria-hidden="true" />}
          showCloseButton={true}
          closeLabel="Close dialog"
          maxWidthClassName="max-w-2xl"
          backdropClassName="backdrop:bg-black/75 backdrop:backdrop-blur-md"
          panelClassName="bg-[#11131c] border border-cyan-900/50 rounded-2xl w-full p-5 space-y-4 shadow-2xl overflow-hidden max-h-[85vh] flex flex-col"
          headerClassName="flex items-center justify-between border-b border-zinc-800/40 pb-3 shrink-0"
          titleClassName="text-sm font-semibold text-white"
          subtitleClassName="text-[11px] text-zinc-400"
          closeButtonClassName="p-1 rounded-lg text-zinc-400 hover:text-white bg-zinc-900/60 border border-control-rim transition-colors shrink-0"
        >

            <div className="flex-1 overflow-y-auto space-y-3 font-mono text-xs text-zinc-300 pr-1">
              {dossierLoading ? (
                <div className="p-10 text-center text-zinc-400 space-y-2">
                  <RefreshCw className="w-5 h-5 animate-spin motion-reduce:animate-none mx-auto text-cyan-400" aria-hidden="true" />
                  <div>Generating Client Custom System Prompt...</div>
                </div>
              ) : clientDossier ? (
                <div className="space-y-3">
                  <div className="p-3 bg-[#0a0b0e] border border-cyan-900/40 rounded-xl space-y-2 text-cyan-200 text-xs font-sans">
                    <div className="font-semibold text-cyan-400 flex items-center justify-between">
                      <span>Business: {clientDossier.companyName}</span>
                      <span className="text-zinc-400 text-[11px] font-mono">{clientDossier.location}</span>
                    </div>
                    <div>Sector: <span className="text-zinc-300">{clientDossier.sector}</span></div>
                    <div>Primary Contact: <span className="text-zinc-200 font-semibold">{clientDossier.recipientName}</span> ({clientDossier.jobTitle || 'Executive'})</div>
                  </div>

                  <FormField
                    label="Complete Auto-Generated System Instruction Prompt"
                    className="space-y-1"
                    labelClassName="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider font-sans mb-0"
                  >
                    <textarea
                      readOnly
                      rows={14}
                      value={clientDossier.customSystemInstruction}
                      className="w-full bg-[#07080c] border border-zinc-800/60 rounded-xl p-3 text-xs text-emerald-300 font-mono leading-relaxed resize-none focus-ring-inset"
                    />
                  </FormField>
                </div>
              ) : (
                <div className="p-6 text-center text-zinc-400 text-xs">
                  Could not load dossier instructions for this conversation.
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-zinc-800/40 shrink-0">
              <button
                type="button"
                onClick={() => selectedOutreach && handleGenerateAiDorkPrompt(selectedOutreach.id)}
                disabled={dossierLoading}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-950 hover:bg-emerald-900 border border-emerald-800/60 text-emerald-300 text-xs font-medium flex items-center gap-1.5 transition-all"
              >
                {dossierLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-emerald-400" aria-hidden="true" /> : <Zap className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />}
                <span>⚡ Run Live AI Dorks & Synthesize System Prompt</span>
              </button>

              <button
                type="button"
                onClick={() => setShowDossierModal(false)}
                className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-medium transition-colors"
              >
                Close
              </button>
            </div>
        </ModalDialog>
      )}
    </Tabs>
  );
}
