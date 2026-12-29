'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import {
  Search,
  Send,
  Ban,
  CheckCircle2,
  Clock,
  Zap,
  RefreshCw,
  X,
  MessageSquare,
  SlidersHorizontal,
  ShieldBan,
  ExternalLink,
  Layers,
  Check,
  BarChart3,
} from 'lucide-react';
import { CsvParseResult, CsvRow } from '@/types/automation';
import { detectTextDirection } from '@/lib/bidi';
import {
  QuartPixelAccent,
  SmoothAccordion,
  SPRING_PRIMARY,
} from '@/components/ui/MotionPrimitives';
import { TrialFeatureLock } from '@/components/TrialFeatureLock';
import type { ClientLicenseEntitlements } from '@/components/LicenseGate';

interface CampaignTouchpoint {
  logId: string;
  campaignId: string;
  campaignName: string;
  variationId: string;
  variationTitle: string;
  status: string;
  sentAt: string;
  repliedAt: string | null;
  replySnippet: string | null;
}

interface LeadRow {
  id: string;
  phone: string;
  displayName: string | null;
  variables: Record<string, string>;
  leadOrigin?: string;
  responseStatus: 'responded' | 'no_response' | string;
  receiptStatus?: 'sent' | 'delivered' | 'read' | null;
  replySpeedClass: 'fast' | 'normal' | 'slow' | null;
  lastReplyDelaySec: number | null;
  lastRepliedAt: string | null;
  lastReplyHour: number | null;
  lastSentAt: string | null;
  lastCampaignId: string | null;
  lastCampaignName: string | null;
  lastVariationTitle: string | null;
  lastMessageBody: string | null;
  totalSentCount: number;
  totalReplyCount: number;
  campaignsCount: number;
  campaignTouchpoints?: CampaignTouchpoint[];
  effectiveLogId?: string | null;
  effectiveCampaignId?: string | null;
  effectiveCampaignName?: string | null;
  effectiveVariationId?: string | null;
  effectiveVariationTitle?: string | null;
  effectiveReplySnippet?: string | null;
  effectiveSentAt?: string | null;
  effectiveRepliedAt?: string | null;
  effectiveResponseStatus?: string;
  isDnc: boolean;
  dncReason: string | null;
  dncSource: string | null;
}

interface LeadLogItem {
  id: string;
  campaignId: string;
  campaignName: string;
  variationTitle: string;
  resolvedMessage: string;
  variables: Record<string, string>;
  sentAt: string;
  repliedAt: string | null;
  replyDelaySec: number | null;
  replyHour: number | null;
  replySnippet: string | null;
}

interface LeadDetail extends LeadRow {
  logs: LeadLogItem[];
}

interface BestTimeSummary {
  hasEnoughData: boolean;
  totalRepliesAnalyzed: number;
  fastRepliersCount: number;
  peakWindowLabel: string | null;
}

interface CampaignOption {
  campaignId: string;
  campaignName: string;
  sentCount?: number;
  lastSentAt?: string;
}

interface VariationOption {
  variationId: string;
  variationTitle: string;
}

interface VariationStatItem {
  variationId: string;
  variationTitle: string;
  sentCount: number;
  repliedCount: number;
  replyRatePct: number;
}

interface StatusCounts {
  all: number;
  replied: number;
  noReply: number;
  dnc: number;
}

type OperationalTab = 'all' | 'replied' | 'no_reply' | 'dnc';

interface MyLeadsPanelProps {
  onCreateFollowUpCampaign: (
    draft: CsvParseResult,
    meta?: { isFollowUp?: boolean; segmentLabel?: string }
  ) => void;
  onOpenChatTab?: () => void;
  gatewayStatus?: 'connected' | 'reconnecting' | 'disconnected';
  entitlements?: ClientLicenseEntitlements;
}

function formatReplyDelay(sec?: number | null): string {
  if (sec === null || sec === undefined) return '';
  if (sec < 60) return `${sec}s`;
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round((mins / 60) * 10) / 10;
  return `${hrs}h`;
}

function formatHour(hour?: number | null): string {
  if (hour === null || hour === undefined) return '';
  const h = ((hour % 24) + 24) % 24;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${suffix}`;
}

function SpeedTag({ speed }: { speed: string | null }) {
  if (speed === 'fast') {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
        <Zap className="w-3 h-3" strokeWidth={1.75} /> Fast
      </span>
    );
  }
  if (speed === 'slow') {
    return (
      <span className="text-[10px] font-medium text-amber-700 dark:text-amber-300">
        Slow
      </span>
    );
  }
  return null;
}

export function MyLeadsPanel({
  onCreateFollowUpCampaign,
  onOpenChatTab,
  gatewayStatus = 'connected',
  entitlements,
}: MyLeadsPanelProps) {
  const prefersReduced = useReducedMotion();
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [variations, setVariations] = useState<VariationOption[]>([]);
  const [variationStats, setVariationStats] = useState<VariationStatItem[]>([]);
  const [organicCount, setOrganicCount] = useState(0);
  const [statusCounts, setStatusCounts] = useState<StatusCounts>({
    all: 0,
    replied: 0,
    noReply: 0,
    dnc: 0,
  });
  const [bestTime, setBestTime] = useState<BestTimeSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [apiLocked, setApiLocked] = useState(false);

  // Filters
  const [activeTab, setActiveTab] = useState<OperationalTab>('all');
  const [search, setSearch] = useState('');
  const [campaignId, setCampaignId] = useState('all');
  const [variationId, setVariationId] = useState('all');
  const [replySpeedClass, setReplySpeedClass] = useState<'all' | 'fast' | 'normal' | 'slow'>('all');
  const [lastDatePreset, setLastDatePreset] = useState<'any' | 'gt3' | 'gt7' | 'gt14' | 'within1' | 'within7'>('any');
  const [receiptFilter, setReceiptFilter] = useState<'all' | 'read_no_reply' | 'read' | 'delivered' | 'sent'>('all');

  // Auto-DNC keywords config
  const [showKeywords, setShowKeywords] = useState(false);
  const [keywordsText, setKeywordsText] = useState('');
  const [savingKeywords, setSavingKeywords] = useState(false);
  const [keywordsSavedMsg, setKeywordsSavedMsg] = useState<string | null>(null);

  // Profile Drawer & inline touchpoint timeline
  const [selectedLead, setSelectedLead] = useState<LeadDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [togglingDncPhone, setTogglingDncPhone] = useState<string | null>(null);
  const [expandedTouchpointLeadId, setExpandedTouchpointLeadId] = useState<string | null>(null);

  const isTrialLocked =
    entitlements?.allowIntentRadar === 'teaser' ||
    entitlements?.allowIntentRadar === false ||
    apiLocked;

  const loadLeads = useCallback(async (syncReceipts = false) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (syncReceipts) params.set('syncReceipts', '1');
      if (campaignId !== 'all') params.set('campaignId', campaignId);
      if (variationId !== 'all') params.set('variationId', variationId);
      if (activeTab === 'replied') params.set('responseStatus', 'responded');
      if (activeTab === 'no_reply') params.set('responseStatus', 'no_response');
      if (activeTab === 'dnc') params.set('dncFilter', 'only');
      if (receiptFilter !== 'all') params.set('receiptStatus', receiptFilter);
      if (replySpeedClass !== 'all') params.set('replySpeedClass', replySpeedClass);
      if (search.trim()) params.set('search', search.trim());
      if (lastDatePreset === 'gt3') params.set('lastSentOlderThanDays', '3');
      if (lastDatePreset === 'gt7') params.set('lastSentOlderThanDays', '7');
      if (lastDatePreset === 'gt14') params.set('lastSentOlderThanDays', '14');
      if (lastDatePreset === 'within1') params.set('lastSentWithinDays', '1');
      if (lastDatePreset === 'within7') params.set('lastSentWithinDays', '7');

      const res = await fetch(`/api/whatsapp/leads?${params.toString()}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setApiLocked(Boolean(data.locked));
        setLeads(Array.isArray(data.leads) ? data.leads : []);
        setTotal(Number(data.total || 0));
        setOrganicCount(Number(data.organicCount || 0));
        setCampaigns(Array.isArray(data.campaigns) ? data.campaigns : []);
        setVariations(Array.isArray(data.variations) ? data.variations : []);
        if (data.statusCounts) setStatusCounts(data.statusCounts);
        setBestTime(data.bestTimeToSend || null);
        if (typeof data.dncOptOutKeywords === 'string') {
          setKeywordsText(data.dncOptOutKeywords);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [
    campaignId,
    variationId,
    activeTab,
    receiptFilter,
    replySpeedClass,
    lastDatePreset,
    search,
  ]);

  useEffect(() => {
    const t = setTimeout(() => void loadLeads(), 180);
    return () => clearTimeout(t);
  }, [loadLeads]);

  // Factual Variation Performance Summary when a specific campaign is selected
  useEffect(() => {
    if (isTrialLocked || campaignId === 'all' || campaignId === 'organic') {
      setVariationStats([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/whatsapp/insights?campaignId=${encodeURIComponent(campaignId)}`, { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.success && Array.isArray(data.variationStats?.variations)) {
          setVariationStats(data.variationStats.variations);
        }
      })
      .catch(() => {
        if (!cancelled) setVariationStats([]);
      });
    return () => {
      cancelled = true;
    };
  }, [campaignId, isTrialLocked]);

  const openLeadDetail = async (id: string) => {
    setLoadingDetail(true);
    try {
      const res = await fetch(`/api/whatsapp/leads/${encodeURIComponent(id)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.lead) {
        setSelectedLead(data.lead);
      }
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleToggleDnc = async (lead: LeadRow, nextIsDnc: boolean) => {
    setTogglingDncPhone(lead.phone);
    try {
      const res = await fetch('/api/whatsapp/leads', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'toggle-dnc',
          phone: lead.phone,
          isDnc: nextIsDnc,
          reason: nextIsDnc ? 'manual_from_leads' : '',
        }),
      });
      if (res.ok) {
        await loadLeads();
        if (selectedLead && selectedLead.phone === lead.phone) {
          setSelectedLead({
            ...selectedLead,
            isDnc: nextIsDnc,
            dncSource: nextIsDnc ? 'manual' : null,
          });
        }
      }
    } finally {
      setTogglingDncPhone(null);
    }
  };

  const handleSaveKeywords = async () => {
    setSavingKeywords(true);
    setKeywordsSavedMsg(null);
    try {
      const res = await fetch('/api/whatsapp/leads', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update-keywords',
          dncOptOutKeywords: keywordsText,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setKeywordsText(data.dncOptOutKeywords || keywordsText);
        setKeywordsSavedMsg('Auto-DNC keywords saved.');
        setTimeout(() => setKeywordsSavedMsg(null), 2500);
      }
    } finally {
      setSavingKeywords(false);
    }
  };

  // Safe retargeting: always excludes DNC contacts
  const eligibleForFollowUp = useMemo(
    () => leads.filter((l) => !l.isDnc),
    [leads]
  );

  const handleCreateFollowUp = () => {
    if (eligibleForFollowUp.length === 0) return;

    const varKeysSet = new Set<string>();
    for (const l of eligibleForFollowUp) {
      Object.keys(l.variables || {}).forEach((k) => {
        if (k && k !== '__id' && k.toLowerCase() !== 'phone') {
          varKeysSet.add(k);
        }
      });
    }
    const extraHeaders = Array.from(varKeysSet);
    const headers = ['phone', ...extraHeaders];

    const rows: CsvRow[] = eligibleForFollowUp.map((l, idx) => {
      const row: CsvRow = {
        __id: `followup_${idx + 1}`,
        phone: `+${l.phone.replace(/^\+/, '')}`,
      };
      for (const k of extraHeaders) {
        row[k] = l.variables?.[k] || '';
      }
      return row;
    });

    const segmentLabel =
      activeTab === 'replied'
        ? 'Replied'
        : activeTab === 'no_reply'
        ? 'No Reply'
        : campaignId === 'organic'
        ? 'Organic Inbound'
        : campaignId !== 'all'
        ? 'Campaign Segment'
        : 'My Leads';

    const draft: CsvParseResult = {
      headers,
      recipientColumn: 'phone',
      rows,
      totalRows: rows.length,
      validRowsCount: rows.length,
      errors: [],
      filename: `followup_${segmentLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${rows.length}.csv`,
      fileType: 'csv',
    };

    onCreateFollowUpCampaign(draft, { isFollowUp: true, segmentLabel });
  };

  const tabs: Array<{ id: OperationalTab; label: string; count: number }> = [
    { id: 'all', label: 'All Leads', count: statusCounts.all },
    { id: 'replied', label: 'Replied', count: statusCounts.replied },
    { id: 'no_reply', label: 'No Reply', count: statusCounts.noReply },
    { id: 'dnc', label: 'DNC', count: statusCounts.dnc },
  ];

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="wa-card p-5 md:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="quart-eyebrow">LEAD TRACKING &amp; DNC</span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] text-[11px] font-medium text-[var(--wa-ink)]">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    gatewayStatus === 'connected'
                      ? 'bg-[#25D366] animate-pulse'
                      : gatewayStatus === 'reconnecting'
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-rose-500'
                  }`}
                />
                <span>
                  {gatewayStatus === 'connected'
                    ? 'Listener Active (Always-On)'
                    : gatewayStatus === 'reconnecting'
                    ? 'Listener Reconnecting'
                    : 'Listener Offline'}
                </span>
              </span>
              {!isTrialLocked && bestTime?.hasEnoughData && bestTime.peakWindowLabel && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--wa-ink-muted)] tabular-nums">
                  <Clock className="w-3 h-3" strokeWidth={1.75} />
                  <span>Peak: {bestTime.peakWindowLabel}</span>
                </span>
              )}
            </div>
            <h1 className="quart-heading text-3xl text-[var(--wa-ink)]">My Leads</h1>
            <p className="text-xs text-[var(--wa-ink-muted)]">
              Track campaign replies, organic inbound contacts, named variation attribution, and DNC exclusions.
            </p>
          </div>

          {!isTrialLocked && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void loadLeads(true)}
                disabled={loading}
                className="px-3.5 py-2 rounded-full wa-pill-secondary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>

              <button
                type="button"
                onClick={() => setShowKeywords((v) => !v)}
                className="px-3.5 py-2 rounded-full wa-pill-secondary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Auto-DNC Keywords</span>
              </button>

              <button
                type="button"
                onClick={handleCreateFollowUp}
                disabled={eligibleForFollowUp.length === 0}
                className="px-4 py-2 rounded-full wa-pill-primary text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Launch Follow-up ({eligibleForFollowUp.length})</span>
              </button>
            </div>
          )}
        </div>

        {/* Auto-DNC Keywords Drawer */}
        <SmoothAccordion open={showKeywords && !isTrialLocked}>
          <div className="pt-3 border-t border-[var(--wa-border)] space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-semibold text-[var(--wa-ink)]">
                Auto-DNC Opt-Out Keywords (comma-separated, Arabic &amp; English)
              </span>
              {keywordsSavedMsg && (
                <span className="text-xs font-medium text-[#008069]">{keywordsSavedMsg}</span>
              )}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={keywordsText}
                onChange={(e) => setKeywordsText(e.target.value)}
                dir="auto"
                className="flex-1 bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-xl px-3.5 py-2 text-xs text-[var(--wa-ink)] focus:outline-none focus:border-[var(--quart-accent)]"
              />
              <button
                type="button"
                onClick={() => void handleSaveKeywords()}
                disabled={savingKeywords}
                className="px-4 py-2 rounded-full wa-pill-primary text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {savingKeywords ? 'Saving...' : 'Save Keywords'}
              </button>
            </div>
          </div>
        </SmoothAccordion>

        {/* Glass-Wall Trial Teaser */}
        {isTrialLocked ? (
          <TrialFeatureLock
            metaLabel={
              statusCounts.replied > 0
                ? `${statusCounts.replied} inbound repl${statusCounts.replied === 1 ? 'y' : 'ies'} detected`
                : `${total} lead${total === 1 ? '' : 's'} tracked locally`
            }
            title="Lead Details & Follow-Up Retargeting are locked in Free Trial"
            description={
              statusCounts.replied > 0
                ? `Your local listener captured ${statusCounts.replied} inbound repl${statusCounts.replied === 1 ? 'y' : 'ies'} (${statusCounts.dnc} DNC flagged). Upgrade to unlock full lead records, reply snippets, variation attribution, and 1-click follow-up campaigns.`
                : 'Upgrade to unlock full lead records, reply snippets, campaign touchpoint history, variation performance, and 1-click follow-up campaigns.'
            }
          />
        ) : (
          <>
            {/* Campaign Filter Bar + Named Variation Filter + Search */}
            <div className="pt-3 border-t border-[var(--wa-border)] grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
              <div className="md:col-span-4">
                <select
                  value={campaignId}
                  onChange={(e) => {
                    setCampaignId(e.target.value);
                    setVariationId('all');
                  }}
                  className="w-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-xl px-3 py-2 text-xs font-medium text-[var(--wa-ink)] focus:outline-none focus:border-[var(--quart-accent)]"
                >
                  <option value="all">All Campaigns</option>
                  <option value="organic">Organic Inbound ({organicCount})</option>
                  {campaigns.map((c) => (
                    <option key={c.campaignId} value={c.campaignId}>
                      {c.campaignName} ({c.sentCount || 0})
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3">
                <select
                  value={variationId}
                  onChange={(e) => setVariationId(e.target.value)}
                  className="w-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-xl px-3 py-2 text-xs font-medium text-[var(--wa-ink)] focus:outline-none focus:border-[var(--quart-accent)]"
                >
                  <option value="all">All Variations</option>
                  {variations.map((v) => (
                    <option key={v.variationId || v.variationTitle} value={v.variationId || v.variationTitle}>
                      {v.variationTitle}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-5 relative">
                <Search className="w-3.5 h-3.5 text-[var(--wa-ink-muted)] absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, phone, campaign, or reply..."
                  className="w-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-xl pl-9 pr-3 py-2 text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:outline-none focus:border-[var(--quart-accent)]"
                />
              </div>
            </div>

            {/* Operational Tabs + Secondary Filters */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
              <div className="inline-flex items-center gap-1 p-1 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] flex-wrap">
                {tabs.map((tab) => {
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`relative px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 tabular-nums ${
                        active
                          ? 'text-[var(--quart-cta-ink)]'
                          : 'text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)]'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="myLeadsOpTab"
                          transition={SPRING_PRIMARY}
                          className="absolute inset-0 rounded-full bg-[var(--quart-cta-bg)]"
                        />
                      )}
                      <span className="relative z-10">{tab.label}</span>
                      <span
                        className={`relative z-10 text-[10px] font-mono ${
                          active ? 'opacity-80' : 'text-[var(--wa-ink-muted)]'
                        }`}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={replySpeedClass}
                  onChange={(e) => setReplySpeedClass(e.target.value as any)}
                  className="bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-full px-3 py-1 text-[11px] font-medium text-[var(--wa-ink)]"
                >
                  <option value="all">Any Speed</option>
                  <option value="fast">Fast Repliers</option>
                  <option value="normal">Normal</option>
                  <option value="slow">Slow</option>
                </select>

                <select
                  value={receiptFilter}
                  onChange={(e) => setReceiptFilter(e.target.value as any)}
                  className="bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-full px-3 py-1 text-[11px] font-medium text-[var(--wa-ink)]"
                >
                  <option value="all">Any Receipt</option>
                  <option value="read_no_reply">Read, No Reply</option>
                  <option value="read">Read</option>
                  <option value="delivered">Delivered</option>
                  <option value="sent">Sent</option>
                </select>

                <select
                  value={lastDatePreset}
                  onChange={(e) => setLastDatePreset(e.target.value as any)}
                  className="bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] rounded-full px-3 py-1 text-[11px] font-medium text-[var(--wa-ink)]"
                >
                  <option value="any">Any Date</option>
                  <option value="within1">Last 24h</option>
                  <option value="within7">Last 7d</option>
                  <option value="gt3">Older than 3d</option>
                  <option value="gt7">Older than 7d</option>
                  <option value="gt14">Older than 14d</option>
                </select>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Factual Variation Performance Summary Strip (when a specific campaign is selected) */}
      {!isTrialLocked && variationStats.length > 0 && (
        <div className="wa-card p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wa-ink)]">
            <BarChart3 className="w-3.5 h-3.5 text-[#1D63FF]" />
            <span>Variation Performance Summary</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {variationStats.map((v) => (
              <div
                key={v.variationId || v.variationTitle}
                className="px-3 py-1.5 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-xs font-mono tabular-nums flex items-center gap-2"
              >
                <span className="font-sans font-semibold text-[var(--wa-ink)]">
                  {v.variationTitle}
                </span>
                <span className="text-[var(--wa-ink-muted)]">Sent: {v.sentCount}</span>
                <span className="text-[var(--wa-ink-muted)]">Replied: {v.repliedCount}</span>
                <span className="font-bold text-[#008069] dark:text-[#25D366]">
                  {v.replyRatePct}%
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Leads List */}
      {!isTrialLocked && (
        <div className="wa-card overflow-hidden">
          {loading ? (
            <div className="p-10 text-center text-xs font-mono text-[var(--wa-ink-muted)]">
              Loading leads...
            </div>
          ) : leads.length === 0 ? (
            <div className="p-10 text-center space-y-1.5">
              <p className="text-sm font-semibold text-[var(--wa-ink)]">No leads match your current filters</p>
              <p className="text-xs text-[var(--wa-ink-muted)]">
                Send a campaign or receive an inbound WhatsApp message to populate your lead ledger.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--wa-border)]">
              {leads.map((lead, idx) => {
                const snippet = lead.effectiveReplySnippet || '';
                const snippetDir = detectTextDirection(snippet);
                const isExpanded = expandedTouchpointLeadId === lead.id;
                const touchpoints = Array.isArray(lead.campaignTouchpoints) ? lead.campaignTouchpoints : [];
                const responded = lead.effectiveResponseStatus === 'responded';

                return (
                  <motion.div
                    key={lead.id}
                    initial={prefersReduced ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.16, delay: prefersReduced ? 0 : Math.min(idx * 0.015, 0.15) }}
                    className="p-4 hover:bg-[var(--wa-hover)] transition-colors space-y-2.5"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                      {/* Left: Contact & Attribution */}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => void openLeadDetail(lead.id)}
                            className="text-sm font-semibold text-[var(--wa-ink)] hover:text-[#1D63FF] cursor-pointer text-left"
                          >
                            {lead.displayName || `+${lead.phone}`}
                          </button>
                          <span className="font-mono text-[11px] text-[var(--wa-ink-muted)] tabular-nums">
                            +{lead.phone}
                          </span>

                          {lead.isDnc ? (
                            <span className="px-2 py-0.5 rounded-full wa-alert-error text-[10px] font-semibold inline-flex items-center gap-1">
                              <Ban className="w-3 h-3" /> DNC
                            </span>
                          ) : responded ? (
                            <span className="px-2 py-0.5 rounded-full wa-alert-mint text-[10px] font-semibold inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" /> Replied
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-[10px] font-medium text-[var(--wa-ink-muted)]">
                              No Reply
                            </span>
                          )}

                          {lead.receiptStatus && !responded && (
                            <span className="text-[10px] font-mono text-[var(--wa-ink-muted)] uppercase">
                              {lead.receiptStatus}
                            </span>
                          )}

                          <SpeedTag speed={lead.replySpeedClass} />

                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTouchpointLeadId(isExpanded ? null : lead.id)
                            }
                            className="px-2 py-0.5 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] hover:border-[var(--wa-border-ink)] text-[10px] font-mono font-semibold text-[var(--wa-ink)] inline-flex items-center gap-1 cursor-pointer tabular-nums"
                          >
                            <Layers className="w-3 h-3" />
                            {lead.campaignsCount} {lead.campaignsCount === 1 ? 'Campaign' : 'Campaigns'}
                          </button>
                        </div>

                        <div className="flex items-center gap-2 flex-wrap text-[11px] text-[var(--wa-ink-muted)]">
                          {lead.effectiveCampaignName ? (
                            <span>
                              Campaign: <strong className="text-[var(--wa-ink)]">{lead.effectiveCampaignName}</strong>
                            </span>
                          ) : (
                            <span>Origin: <strong className="text-[var(--wa-ink)]">Organic Inbound</strong></span>
                          )}
                          {lead.effectiveVariationTitle && (
                            <>
                              <span>·</span>
                              <span>
                                Variation: <strong className="text-[var(--wa-ink)]">{lead.effectiveVariationTitle}</strong>
                              </span>
                            </>
                          )}
                          {lead.lastReplyDelaySec !== null && responded && (
                            <>
                              <span>·</span>
                              <span className="tabular-nums">
                                Replied in {formatReplyDelay(lead.lastReplyDelaySec)}
                                {lead.lastReplyHour !== null ? ` (${formatHour(lead.lastReplyHour)})` : ''}
                              </span>
                            </>
                          )}
                        </div>

                        {snippet && (
                          <div
                            dir={snippetDir}
                            className="text-xs text-[var(--wa-ink)] bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] rounded-xl px-3 py-2 max-w-2xl break-words"
                          >
                            {snippet}
                          </div>
                        )}
                      </div>

                      {/* Right: Actions */}
                      <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                        {onOpenChatTab && (
                          <button
                            type="button"
                            onClick={onOpenChatTab}
                            className="px-3 py-1.5 rounded-full wa-pill-secondary text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <MessageSquare className="w-3 h-3" />
                            <span>Open Chat</span>
                          </button>
                        )}
                        <a
                          href={`https://wa.me/${lead.phone.replace(/[^\d]/g, '')}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-1.5 rounded-full wa-pill-secondary inline-flex items-center justify-center"
                          title="Open in WhatsApp"
                        >
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          disabled={togglingDncPhone === lead.phone}
                          onClick={() => void handleToggleDnc(lead, !lead.isDnc)}
                          className={`px-3 py-1.5 rounded-full text-[11px] font-semibold border inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                            lead.isDnc
                              ? 'bg-[var(--wa-panel)] text-[var(--wa-ink)] border-[var(--wa-border-strong)]'
                              : 'bg-[#FEF2F2] text-[#991B1B] border-[#FCA5A5] hover:bg-[#FEE2E2]'
                          }`}
                        >
                          {lead.isDnc ? <Check className="w-3 h-3" /> : <ShieldBan className="w-3 h-3" />}
                          <span>{lead.isDnc ? 'Unblock DNC' : 'Mark DNC'}</span>
                        </button>
                      </div>
                    </div>

                    {/* Inline Campaign & Named Variation Touchpoint History */}
                    <SmoothAccordion open={isExpanded}>
                      <div className="pt-2 border-t border-[var(--wa-border)] space-y-1.5">
                        {touchpoints.length === 0 ? (
                          <div className="text-[11px] text-[var(--wa-ink-muted)]">
                            No outbound campaign touchpoints recorded (Organic Inbound).
                          </div>
                        ) : (
                          touchpoints.map((tp) => (
                            <div
                              key={tp.logId}
                              className="flex flex-wrap items-center justify-between gap-2 text-[11px] px-3 py-1.5 rounded-lg bg-[var(--wa-panel-alt)] border border-[var(--wa-border)]"
                            >
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-[var(--wa-ink)]">{tp.campaignName}</span>
                                <span className="text-[var(--wa-ink-muted)]">·</span>
                                <span className="font-mono text-[var(--wa-ink-muted)]">{tp.variationTitle}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${
                                    tp.repliedAt
                                      ? 'bg-[#E7FFDB] text-[#143322]'
                                      : 'bg-[var(--wa-panel)] text-[var(--wa-ink-muted)]'
                                  }`}
                                >
                                  {tp.repliedAt ? 'Replied' : tp.status}
                                </span>
                              </div>
                              <span className="font-mono text-[10px] text-[var(--wa-ink-muted)] tabular-nums">
                                {new Date(tp.sentAt).toLocaleString()}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    </SmoothAccordion>
                  </motion.div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Lead Profile Drawer */}
      <AnimatePresence>
        {(selectedLead || loadingDetail) && (
          <div className="fixed inset-0 z-50 bg-black/45 flex justify-end">
            <motion.div
              initial={{ x: 320, opacity: 0.8 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 320, opacity: 0 }}
              transition={SPRING_PRIMARY}
              className="w-full max-w-lg bg-[var(--wa-panel)] border-l border-[var(--wa-border-ink)] h-full flex flex-col"
            >
              <div className="p-5 border-b border-[var(--wa-border)] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <QuartPixelAccent />
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--wa-ink)]">
                      {selectedLead?.displayName || (selectedLead ? `+${selectedLead.phone}` : 'Loading...')}
                    </h3>
                    {selectedLead && (
                      <p className="text-[11px] font-mono text-[var(--wa-ink-muted)]">+{selectedLead.phone}</p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedLead(null)}
                  className="p-1.5 rounded-full hover:bg-[var(--wa-active)] text-[var(--wa-ink-muted)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                {loadingDetail && !selectedLead ? (
                  <div className="text-[var(--wa-ink-muted)] font-mono">Loading profile...</div>
                ) : selectedLead ? (
                  <>
                    <div className="space-y-2">
                      <h4 className="font-semibold text-[var(--wa-ink)]">Campaign Touchpoint History</h4>
                      {selectedLead.logs.length === 0 ? (
                        <p className="text-[var(--wa-ink-muted)]">Organic inbound lead (no outbound campaign sends).</p>
                      ) : (
                        selectedLead.logs.map((log) => (
                          <div
                            key={log.id}
                            className="p-3 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="font-semibold text-[var(--wa-ink)]">{log.campaignName}</span>
                              <span className="font-mono text-[10px] text-[var(--wa-ink-muted)]">
                                {new Date(log.sentAt).toLocaleString()}
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--wa-ink-muted)]">
                              Variation: <strong className="text-[var(--wa-ink)]">{log.variationTitle}</strong>
                            </div>
                            <div
                              dir={detectTextDirection(log.resolvedMessage || '')}
                              className="text-[11px] text-[var(--wa-ink)] bg-[var(--wa-panel)] border border-[var(--wa-border)] rounded-lg p-2 whitespace-pre-wrap"
                            >
                              {log.resolvedMessage}
                            </div>
                            {log.replySnippet && (
                              <div
                                dir={detectTextDirection(log.replySnippet)}
                                className="text-[11px] text-[#143322] bg-[#E7FFDB] border border-[#B7E4B0] rounded-lg p-2"
                              >
                                Reply: {log.replySnippet}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </>
                ) : null}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
