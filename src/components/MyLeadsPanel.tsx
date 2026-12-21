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
  ShieldAlert,
} from 'lucide-react';
import { CsvParseResult, CsvRow } from '@/types/automation';
import { detectTextDirection } from '@/lib/bidi';
import {
  QuartPixelAccent,
  SmoothAccordion,
  SPRING_PRIMARY,
} from '@/components/ui/MotionPrimitives';

interface LeadRow {
  id: string;
  phone: string;
  displayName: string | null;
  variables: Record<string, string>;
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
}

interface MyLeadsPanelProps {
  onCreateFollowUpCampaign: (draft: CsvParseResult) => void;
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

function SpeedBadge({ speed }: { speed: string | null }) {
  if (!speed) return <span className="text-[11px] text-[var(--wa-ink-muted)]">—</span>;
  if (speed === 'fast') {
    return (
      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#D9FDD3] text-[#111B21] dark:bg-[#005C4B] dark:text-[#25D366] inline-flex items-center gap-1">
        <Zap className="w-3 h-3" /> Fast Replier
      </span>
    );
  }
  if (speed === 'normal') {
    return (
      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--wa-panel-alt)] text-[var(--wa-ink)] border border-[var(--wa-border-strong)]">
        Normal
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FFFBEB] text-[#92400E] border border-[#F59E0B]/40 dark:bg-amber-500/15 dark:text-amber-300">
      Slow Replier
    </span>
  );
}

export function MyLeadsPanel({ onCreateFollowUpCampaign }: MyLeadsPanelProps) {
  const prefersReduced = useReducedMotion();
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [bestTime, setBestTime] = useState<BestTimeSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);

  // Filters
  const [search, setSearch] = useState('');
  const [campaignId, setCampaignId] = useState('all');
  const [responseStatus, setResponseStatus] = useState<'all' | 'responded' | 'no_response'>('all');
  const [replySpeedClass, setReplySpeedClass] = useState<'all' | 'fast' | 'normal' | 'slow'>('all');
  const [lastDatePreset, setLastDatePreset] = useState<'any' | 'gt3' | 'gt7' | 'gt14' | 'within1' | 'within7'>('any');
  const [receiptFilter, setReceiptFilter] = useState<'all' | 'read_no_reply' | 'read' | 'delivered' | 'sent'>('all');
  const [dncFilter, setDncFilter] = useState<'all' | 'exclude' | 'only'>('all');

  // Auto-DNC keywords config
  const [showKeywords, setShowKeywords] = useState(false);
  const [keywordsText, setKeywordsText] = useState('');
  const [savingKeywords, setSavingKeywords] = useState(false);
  const [keywordsSavedMsg, setKeywordsSavedMsg] = useState<string | null>(null);

  // Profile Drawer
  const [selectedLead, setSelectedLead] = useState<LeadDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [togglingDncPhone, setTogglingDncPhone] = useState<string | null>(null);

  const loadLeads = useCallback(async (syncReceipts = false) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (syncReceipts) params.set('syncReceipts', '1');
      if (campaignId !== 'all') params.set('campaignId', campaignId);
      if (responseStatus !== 'all') params.set('responseStatus', responseStatus);
      if (receiptFilter !== 'all') params.set('receiptStatus', receiptFilter);
      if (replySpeedClass !== 'all') params.set('replySpeedClass', replySpeedClass);
      if (dncFilter !== 'all') params.set('dncFilter', dncFilter);
      if (search.trim()) params.set('search', search.trim());
      if (lastDatePreset === 'gt3') params.set('lastSentOlderThanDays', '3');
      if (lastDatePreset === 'gt7') params.set('lastSentOlderThanDays', '7');
      if (lastDatePreset === 'gt14') params.set('lastSentOlderThanDays', '14');
      if (lastDatePreset === 'within1') params.set('lastSentWithinDays', '1');
      if (lastDatePreset === 'within7') params.set('lastSentWithinDays', '7');

      const res = await fetch(`/api/whatsapp/leads?${params.toString()}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setLeads(Array.isArray(data.leads) ? data.leads : []);
        setTotal(Number(data.total || 0));
        setCampaigns(Array.isArray(data.campaigns) ? data.campaigns : []);
        setBestTime(data.bestTimeToSend || null);
        if (typeof data.dncOptOutKeywords === 'string') {
          setKeywordsText(data.dncOptOutKeywords);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [campaignId, responseStatus, receiptFilter, replySpeedClass, lastDatePreset, dncFilter, search]);

  useEffect(() => {
    const t = setTimeout(() => void loadLeads(), 180);
    return () => clearTimeout(t);
  }, [loadLeads]);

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
        setLeads((prev) =>
          prev.map((l) =>
            l.phone === lead.phone
              ? { ...l, isDnc: nextIsDnc, dncSource: nextIsDnc ? 'manual' : null }
              : l
          )
        );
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

  const eligibleForFollowUp = useMemo(() => leads.filter((l) => !l.isDnc), [leads]);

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

    const draft: CsvParseResult = {
      headers,
      recipientColumn: 'phone',
      rows,
      totalRows: rows.length,
      validRowsCount: rows.length,
      errors: [],
      filename: `followup_${campaignId !== 'all' ? 'segment' : 'leads'}_${rows.length}.csv`,
      fileType: 'csv',
    };

    onCreateFollowUpCampaign(draft);
  };

  return (
    <div className="space-y-5">
      {/* Header & Top Action Bar */}
      <div className="wa-card p-5 md:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="quart-eyebrow">LEAD INTELLIGENCE // OUTREACH PROFILES</span>
              <span className="px-2.5 py-0.5 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-xs font-mono text-[var(--wa-ink)] tabular-nums">
                {total.toLocaleString()} contacted
              </span>
              {bestTime?.hasEnoughData && bestTime.peakWindowLabel && (
                <span className="px-3 py-0.5 rounded-full wa-alert-mint text-xs font-medium inline-flex items-center gap-1.5 tabular-nums">
                  <Clock className="w-3.5 h-3.5 text-[#008069]" />
                  <span>
                    Highest reply rate: <strong>{bestTime.peakWindowLabel}</strong>
                  </span>
                </span>
              )}
            </div>
            <h1 className="quart-heading text-3xl text-[var(--wa-ink)]">My Leads</h1>
            <p className="text-xs text-[var(--wa-ink-muted)]">
              Every contacted number with saved variables, reply speed, A/B history, and DNC protection.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => setShowKeywords((p) => !p)}
              className="px-3.5 py-2 rounded-full wa-pill-secondary text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#1D63FF]" />
              <span>Auto-DNC Keywords</span>
            </button>

            <button
              type="button"
              onClick={() => void loadLeads(true)}
              disabled={loading}
              className="p-2 rounded-full wa-pill-secondary cursor-pointer disabled:opacity-50"
              title="Refresh leads"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={handleCreateFollowUp}
              disabled={eligibleForFollowUp.length === 0}
              className="px-4 py-2 rounded-full wa-pill-primary text-xs flex items-center gap-2 cursor-pointer disabled:opacity-40 tabular-nums"
              title="Load filtered non-DNC leads with their saved variables into Bulk Sender"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Create Follow-up Campaign ({eligibleForFollowUp.length})</span>
              <QuartPixelAccent />
            </button>
          </div>
        </div>

        {/* Configurable Auto-DNC Keywords Bar */}
        <SmoothAccordion open={showKeywords}>
          <div className="p-4 wa-card-soft space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[var(--wa-ink)] flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-[#DC2626]" />
                <span>Auto-DNC Opt-Out Keywords (comma-separated, Arabic &amp; English)</span>
              </div>
              {keywordsSavedMsg && (
                <span className="text-xs text-[#008069] font-medium">{keywordsSavedMsg}</span>
              )}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                dir="auto"
                value={keywordsText}
                onChange={(e) => setKeywordsText(e.target.value)}
                placeholder="stop, unsubscribe, وقف, لا ترسل, غير مهتم, بلوك"
                className="flex-1 px-3 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)] focus:border-[var(--quart-accent)] bidi-plaintext"
              />
              <button
                type="button"
                onClick={() => void handleSaveKeywords()}
                disabled={savingKeywords}
                className="px-4 py-2 rounded-xl wa-pill-primary text-xs cursor-pointer disabled:opacity-50"
              >
                {savingKeywords ? 'Saving…' : 'Save Keywords'}
              </button>
            </div>
          </div>
        </SmoothAccordion>

        {/* Segment Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 pt-1">
          <div className="relative lg:col-span-1">
            <Search className="w-3.5 h-3.5 text-[var(--wa-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search phone or name..."
              className="w-full pl-8 pr-3 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)]"
            />
          </div>

          <select
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
            className="px-3 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)]"
          >
            <option value="all">All Campaigns</option>
            {campaigns.map((c) => (
              <option key={c.campaignId} value={c.campaignId}>
                {c.campaignName}
              </option>
            ))}
          </select>

          <select
            value={responseStatus}
            onChange={(e) => setResponseStatus(e.target.value as any)}
            className="px-3 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)]"
          >
            <option value="all">Status: All</option>
            <option value="responded">Responded</option>
            <option value="no_response">No Response</option>
          </select>

          <select
            value={replySpeedClass}
            onChange={(e) => setReplySpeedClass(e.target.value as any)}
            className="px-3 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)]"
          >
            <option value="all">Reply Speed: All</option>
            <option value="fast">Fast Replier (&le;15m)</option>
            <option value="normal">Normal (&le;4h)</option>
            <option value="slow">Slow Replier (&gt;4h)</option>
          </select>

          <select
            value={lastDatePreset}
            onChange={(e) => setLastDatePreset(e.target.value as any)}
            className="px-3 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)]"
          >
            <option value="any">Last Sent: Any Time</option>
            <option value="gt3">Last Sent &gt; 3 days ago</option>
            <option value="gt7">Last Sent &gt; 7 days ago</option>
            <option value="gt14">Last Sent &gt; 14 days ago</option>
            <option value="within1">Contacted Last 24h</option>
            <option value="within7">Contacted Last 7 days</option>
          </select>

          <select
            value={dncFilter}
            onChange={(e) => setDncFilter(e.target.value as any)}
            className="px-3 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)]"
          >
            <option value="all">DNC: Show All</option>
            <option value="exclude">Exclude DNC</option>
            <option value="only">DNC Blacklist Only</option>
          </select>

          <select
            value={receiptFilter}
            onChange={(e) => setReceiptFilter(e.target.value as any)}
            className="px-3 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)]"
          >
            <option value="all">Receipt: All</option>
            <option value="read_no_reply">✓✓ Read, No Reply</option>
            <option value="read">✓✓ Read</option>
            <option value="delivered">✓✓ Delivered</option>
            <option value="sent">✓ Sent</option>
          </select>
        </div>
      </div>

      {/* Leads Table */}
      <div className="wa-card overflow-hidden">
        {loading && leads.length === 0 ? (
          <div className="p-10 text-center text-xs text-[var(--wa-ink-muted)]">
            Loading lead profiles...
          </div>
        ) : leads.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-[var(--wa-ink)]">No matching leads found</p>
            <p className="text-xs text-[var(--wa-ink-muted)]">
              Every number messaged in a bulk campaign is automatically profiled here with its variables and reply speed.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[var(--wa-rail)] border-b border-[var(--wa-border-strong)] text-[11px] font-semibold text-[var(--wa-ink)] uppercase tracking-wide">
                  <th className="py-3 px-4">Number / Name</th>
                  <th className="py-3 px-4">Last Campaign</th>
                  <th className="py-3 px-4">Variables</th>
                  <th className="py-3 px-4">Response</th>
                  <th className="py-3 px-4">Reply Speed &amp; Time</th>
                  <th className="py-3 px-4 text-right">DNC Blacklist</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--wa-border)]">
                {leads.map((lead, idx) => {
                  const varEntries = Object.entries(lead.variables || {}).slice(0, 3);
                  return (
                    <motion.tr
                      key={lead.id}
                      initial={prefersReduced ? false : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.18,
                        delay: prefersReduced ? 0 : Math.min(idx * 0.025, 0.25),
                      }}
                      onClick={() => void openLeadDetail(lead.id)}
                      className="group hover:bg-[var(--wa-hover)] cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4">
                        <div className="font-mono font-semibold text-[var(--wa-ink)] tabular-nums">
                          +{lead.phone}
                        </div>
                        {lead.displayName && (
                          <div dir="auto" className="text-[11px] text-[var(--wa-ink-muted)] truncate max-w-[180px] bidi-plaintext">
                            {lead.displayName}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-[var(--wa-ink)] font-medium truncate max-w-[180px]">
                          {lead.lastCampaignName || '—'}
                        </div>
                        <div className="text-[11px] text-[var(--wa-ink-muted)] tabular-nums">
                          {lead.lastSentAt ? new Date(lead.lastSentAt).toLocaleDateString() : '—'} •{' '}
                          {lead.totalSentCount} sent
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1 max-w-[220px]">
                          {varEntries.length > 0 ? (
                            varEntries.map(([k, v]) => (
                              <span
                                key={k}
                                className="px-1.5 py-0.5 rounded bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] text-[10px] text-[var(--wa-ink-muted)] truncate max-w-[140px] bidi-isolate"
                              >
                                {k}: <strong className="text-[var(--wa-ink)]">{v}</strong>
                              </span>
                            ))
                          ) : (
                            <span className="text-[var(--wa-ink-muted)]">—</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {lead.responseStatus === 'responded' ? (
                          <span className="px-2.5 py-0.5 rounded-full wa-alert-mint text-[11px] font-medium inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3 text-[#008069]" /> Responded
                          </span>
                        ) : (
                          <div className="flex flex-col gap-0.5 items-start">
                            <span className="px-2.5 py-0.5 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-[11px] text-[var(--wa-ink-muted)]">
                              No Response
                            </span>
                            {lead.receiptStatus === 'read' && (
                              <span className="text-[10px] font-medium text-[#1D63FF] dark:text-[#53BDEB] pl-1">
                                ✓✓ Read
                              </span>
                            )}
                            {lead.receiptStatus === 'delivered' && (
                              <span className="text-[10px] text-[var(--wa-ink-muted)] pl-1">
                                ✓✓ Delivered
                              </span>
                            )}
                            {lead.receiptStatus === 'sent' && (
                              <span className="text-[10px] text-[var(--wa-ink-muted)] pl-1">
                                ✓ Sent
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-0.5 items-start">
                          <SpeedBadge speed={lead.replySpeedClass} />
                          {lead.lastRepliedAt && (
                            <span className="text-[10px] text-[var(--wa-ink-muted)] tabular-nums">
                              {formatHour(lead.lastReplyHour)}
                              {lead.lastReplyDelaySec !== null
                                ? ` (${formatReplyDelay(lead.lastReplyDelaySec)})`
                                : ''}
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className="py-3 px-4 text-right"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        <button
                          type="button"
                          disabled={togglingDncPhone === lead.phone}
                          onClick={() => void handleToggleDnc(lead, !lead.isDnc)}
                          className={`px-3 py-1 rounded-full text-[11px] font-semibold border cursor-pointer transition-all inline-flex items-center gap-1 disabled:opacity-50 ${
                            lead.isDnc
                              ? 'bg-[#FEF2F2] text-[#991B1B] border-[#DC2626] dark:bg-[#450A0A] dark:text-[#FCA5A5] dark:border-[#F15C6D]'
                              : 'bg-[var(--wa-panel)] text-[var(--wa-ink)] border-[var(--wa-border-strong)] hover:border-[var(--wa-border-ink)] hover:bg-[var(--wa-hover)]'
                          }`}
                        >
                          <Ban className="w-3 h-3" />
                          <span>{lead.isDnc ? 'DNC Active' : 'Allow'}</span>
                        </button>
                      </td>
                    </motion.tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Lightweight Lead Outreach Profile Modal */}
      <AnimatePresence>
      {(selectedLead || loadingDetail) && (
        <motion.div
          initial={prefersReduced ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={prefersReduced ? undefined : { opacity: 0 }}
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setSelectedLead(null)}
        >
          <motion.div
            initial={prefersReduced ? false : { opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={prefersReduced ? undefined : { opacity: 0, scale: 0.97, y: 8 }}
            transition={SPRING_PRIMARY}
            className="w-full max-w-2xl max-h-[85vh] overflow-y-auto bg-[var(--wa-panel)] border border-[var(--wa-border)] rounded-2xl p-6 shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            {loadingDetail && !selectedLead ? (
              <div className="p-8 text-center text-xs text-[var(--wa-ink-muted)]">
                Loading profile…
              </div>
            ) : selectedLead ? (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-[var(--wa-border)] pb-4">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-lg font-bold font-mono text-[var(--wa-ink)] tabular-nums">
                        +{selectedLead.phone}
                      </h3>
                      {selectedLead.displayName && (
                        <span dir="auto" className="text-sm text-[var(--wa-ink-muted)] bidi-plaintext">
                          ({selectedLead.displayName})
                        </span>
                      )}
                      <SpeedBadge speed={selectedLead.replySpeedClass} />
                    </div>
                    <p className="text-xs text-[var(--wa-ink-muted)] mt-1 tabular-nums">
                      Sent {selectedLead.totalSentCount} time(s) • Replies: {selectedLead.totalReplyCount}
                      {selectedLead.lastRepliedAt
                        ? ` • Last reply at ${formatHour(selectedLead.lastReplyHour)}`
                        : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleDnc(selectedLead, !selectedLead.isDnc)}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer flex items-center gap-1.5 ${
                        selectedLead.isDnc
                          ? 'wa-alert-error'
                          : 'wa-pill-secondary'
                      }`}
                    >
                      <Ban className="w-3.5 h-3.5" />
                      <span>{selectedLead.isDnc ? 'Remove DNC' : 'Mark DNC'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedLead(null)}
                      className="p-1.5 rounded-full hover:bg-[var(--wa-active)] text-[var(--wa-ink-muted)] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Saved Variables */}
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--wa-ink-muted)]">
                    Saved Variables
                  </h4>
                  {Object.keys(selectedLead.variables || {}).length > 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {Object.entries(selectedLead.variables).map(([k, v]) => (
                        <div
                          key={k}
                          className="p-2.5 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] text-xs"
                        >
                          <div className="text-[10px] text-[var(--wa-ink-muted)]">{k}</div>
                          <div dir="auto" className="font-semibold text-[var(--wa-ink)] truncate bidi-plaintext">{v}</div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--wa-ink-muted)]">No variables captured yet.</p>
                  )}
                </div>

                {/* Campaign History */}
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--wa-ink-muted)] tabular-nums">
                    Contacted Campaigns History ({selectedLead.logs.length})
                  </h4>
                  <div className="space-y-2.5">
                    {selectedLead.logs.map((log) => {
                      const msgDir = detectTextDirection(log.resolvedMessage);
                      const replyDir = log.replySnippet ? detectTextDirection(log.replySnippet) : 'ltr';
                      return (
                        <div
                          key={log.id}
                          className="p-3.5 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border)] space-y-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-semibold text-[var(--wa-ink)]">
                              {log.campaignName} •{' '}
                              <span className="text-[#008069] dark:text-[#25D366]">
                                {log.variationTitle}
                              </span>
                            </span>
                            <span className="text-[11px] text-[var(--wa-ink-muted)] tabular-nums">
                              {new Date(log.sentAt).toLocaleString()}
                            </span>
                          </div>
                          <p
                            dir={msgDir}
                            className={`text-[var(--wa-ink)] whitespace-pre-wrap bg-[var(--wa-panel)] p-3 rounded-lg border border-[var(--wa-border)] bidi-plaintext ${
                              msgDir === 'rtl' ? 'text-right' : 'text-left'
                            }`}
                          >
                            {log.resolvedMessage}
                          </p>
                          {log.repliedAt && (
                            <div className="flex items-start gap-2 text-[11px] text-[#008069] dark:text-[#25D366]">
                              <MessageSquare className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                              <span dir={replyDir} className="bidi-plaintext tabular-nums">
                                Replied at {formatHour(log.replyHour)} (
                                {formatReplyDelay(log.replyDelaySec)} after send)
                                {log.replySnippet ? `: "${log.replySnippet}"` : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : null}
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}
