'use client';

import React, { useState, useCallback } from 'react';
import {
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Ban,
  RefreshCw,
  Trash2,
  Check,
  Upload,
  Bookmark,
} from 'lucide-react';
import {
  AutomationExecutionState,
  CsvParseResult,
  DelaySettings,
  MessageVariation,
  SavedTemplate,
} from '@/types/automation';
import { OpenWaSessionDto } from '@/types/openwa-session';
import { CsvUploader } from './CsvUploader';
import { SavedTemplatesSection } from './SavedTemplatesSection';
import { MessageBuilderSection } from './MessageBuilderSection';
import { DelaySettingsSection } from './DelaySettingsSection';
import { AutomationMonitorSection } from './AutomationMonitorSection';
import { CampaignOverlapPanel, OverlapFilterMode } from './CampaignOverlapPanel';
import { TrialFeatureLock } from './TrialFeatureLock';
import type { ClientLicenseEntitlements } from './LicenseGate';
import { CampaignRightRail, VariationInsightItem } from './CampaignRightRail';
import { SmoothAccordion } from './ui/MotionPrimitives';
import { parseCsv, SAMPLE_CSV_DATASETS } from '@/lib/csv-core';
import { formatWhatsAppPhone } from '@/lib/phone-formatter';
import {
  AUTO_COUNTRY_CODE,
  detectListCountryCodes,
  ListCountryDetectionResult,
} from '@/lib/country-codes';

const DEFAULT_B2B_CSV =
  SAMPLE_CSV_DATASETS.find((s) => s.id === 'b2b_outreach')?.csv ||
  `name,phone,company,industry,offer
John Doe,+13125550199,TechCorp,SaaS,20% Enterprise Automation Discount
Layla Mahmoud,+201122334455,Al-Amal Logistics,Supply Chain,Free 1-on-1 Operations Audit
David Miller,+447700900077,Apex Dynamics,Fintech,Custom WhatsApp Gateway Trial
Nour El-Din,+201555443322,Smart Retail,E-Commerce,Automated Customer Support Integration`;

const DEFAULT_VARIATIONS: MessageVariation[] = [
  {
    id: 'var_default_1',
    title: 'Variation 1 (Warm Intro)',
    content:
      '{Hello|Hi|Hey} {{name}}, noticed {{company}} is scaling in {{industry}}. We are offering a {{offer}} this week — {let me know|reply if interested} if you would like details!',
  },
  {
    id: 'var_default_2',
    title: 'Variation 2 (Direct Value)',
    content:
      '{Hi|Hello} {{name}}, reaching out to {{company}} regarding our {{offer}} tailored for {{industry}} teams. Would a quick 10-min walkthrough work for you?',
  },
];

interface NumberVerifyResultItem {
  rawPhone: string;
  normalizedPhone: string;
  exists: boolean | null;
  whatsappId: string | null;
  isDnc: boolean;
  error?: string;
}

interface NumberVerifySummary {
  total: number;
  validCount: number;
  invalidCount: number;
  unknownCount: number;
  dncCount: number;
}

interface CsvAutomationAgentProps {
  initialFollowUpDraft?: CsvParseResult | null;
  initialFollowUpMeta?: { isFollowUp?: boolean; segmentLabel?: string } | null;
  onClearFollowUpDraft?: () => void;
  gatewayStatus?: 'connected' | 'reconnecting' | 'disconnected';
  entitlements?: ClientLicenseEntitlements;
}

export function CsvAutomationAgent({
  initialFollowUpDraft,
  initialFollowUpMeta,
  onClearFollowUpDraft,
  gatewayStatus = 'connected',
  entitlements,
}: CsvAutomationAgentProps = {}) {
  const initialParse = parseCsv(DEFAULT_B2B_CSV, 'b2b_outreach_sample.csv');

  const [parseResult, setParseResult] = useState<CsvParseResult | null>(initialParse);
  const [campaignTitle, setCampaignTitle] = useState<string>('');
  const [followUpBanner, setFollowUpBanner] = useState<string | null>(null);
  const [overlapEnabled, setOverlapEnabled] = useState<boolean>(true);
  const [overlapMode, setOverlapMode] = useState<OverlapFilterMode>('exclude_all');
  const [overlapCooldownDays, setOverlapCooldownDays] = useState<number>(7);
  const [overlapSkippedPhones, setOverlapSkippedPhones] = useState<Set<string>>(new Set());
  const [showDataSourcePanel, setShowDataSourcePanel] = useState<boolean>(false);
  const [showTemplatesPanel, setShowTemplatesPanel] = useState<boolean>(false);
  const [showVerifierPanel, setShowVerifierPanel] = useState<boolean>(false);
  const [activeVariationIndex, setActiveVariationIndex] = useState<number>(0);
  const [previewRowIndex, setPreviewRowIndex] = useState<number>(0);
  const [spinSeed, setSpinSeed] = useState<number>(0);
  const [dirOverride, setDirOverride] = useState<'auto' | 'rtl' | 'ltr'>('auto');
  const [liveExecutionState, setLiveExecutionState] = useState<AutomationExecutionState>({
    status: 'idle',
    currentIndex: 0,
    totalRecipients: 0,
    sentCount: 0,
    failedCount: 0,
    remainingSecondsForNext: 0,
    queue: [],
    logs: [],
  });
  const [liveVariationStats, setLiveVariationStats] = useState<VariationInsightItem[]>([]);
  const [templateVariationStats, setTemplateVariationStats] = useState<VariationInsightItem[] | null>(null);
  const [liveBestTimeLabel, setLiveBestTimeLabel] = useState<string | null>(null);

  const [variations, setVariations] = useState<MessageVariation[]>(DEFAULT_VARIATIONS);
  const [delaySettings, setDelaySettings] = useState<DelaySettings>({
    delaySeconds: 15,
    delayMinutes: 0.42,
    customSeconds: 25,
    minDelaySeconds: 15,
    maxDelaySeconds: 35,
    batchPauseEvery: 25,
    batchPauseMinutes: 5,
    simulateTyping: true,
  });

  const [sessions, setSessions] = useState<OpenWaSessionDto[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState<boolean>(false);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [defaultCountryCode, setDefaultCountryCode] = useState<string>('20');
  const [countryDetection, setCountryDetection] = useState<ListCountryDetectionResult | null>(null);
  const [scheduledAt, setScheduledAt] = useState<string>('');
  const [isMounted, setIsMounted] = useState(false);

  const activeVariationIdsKey = React.useMemo(
    () => variations.map((v) => v.id).filter(Boolean).join(','),
    [variations]
  );

  // Fetch remembered A/B reply stats strictly for the currently loaded template's variations
  React.useEffect(() => {
    if (!isMounted || !activeVariationIdsKey) {
      setTemplateVariationStats([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/whatsapp/insights?variationIds=${encodeURIComponent(activeVariationIdsKey)}`, {
      cache: 'no-store',
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data?.success) {
          setTemplateVariationStats(
            Array.isArray(data.variationStats?.variations) ? data.variationStats.variations : []
          );
          if (data.bestTimeToSend?.peakWindowLabel) {
            setLiveBestTimeLabel(data.bestTimeToSend.peakWindowLabel);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setTemplateVariationStats([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isMounted, activeVariationIdsKey]);

  // Number verification state
  const [verifyingNumbers, setVerifyingNumbers] = useState<boolean>(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifyLimitReached, setVerifyLimitReached] = useState<number | null>(null);
  const [verifySummary, setVerifySummary] = useState<NumberVerifySummary | null>(null);
  const [verifyResults, setVerifyResults] = useState<NumberVerifyResultItem[]>([]);

  const fetchSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await fetch('/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list' }),
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && Array.isArray(data.sessions)) {
        setSessions(data.sessions);
      }
    } catch {
      // silent background refresh failure
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  // Restore saved localStorage state on client mount after initial hydration
  React.useEffect(() => {
    setIsMounted(true);
    fetchSessions();

    let savedCountryCode: string | null = null;
    try {
      const savedParse = localStorage.getItem('whatsapp_agent_csv_parse_result');
      if (savedParse) {
        const parsed = JSON.parse(savedParse);
        if (parsed && Array.isArray(parsed.rows) && parsed.rows.length > 0) {
          setParseResult(parsed);
        }
      }
      const savedVars = localStorage.getItem('whatsapp_agent_variations');
      if (savedVars) {
        const parsedVars = JSON.parse(savedVars);
        if (Array.isArray(parsedVars) && parsedVars.length > 0) {
          setVariations(parsedVars);
        }
      }
      const savedDelays = localStorage.getItem('whatsapp_agent_delay_settings');
      if (savedDelays) {
        const parsedDelays = JSON.parse(savedDelays);
        const minSec = Math.max(
          5,
          parsedDelays.minDelaySeconds ||
            parsedDelays.delaySeconds ||
            (parsedDelays.delayMinutes ? Math.round(parsedDelays.delayMinutes * 60) : 15)
        );
        const maxSec = Math.max(minSec, parsedDelays.maxDelaySeconds || Math.max(minSec, 35));
        const avgSec = Math.round((minSec + maxSec) / 2);
        setDelaySettings({
          delaySeconds: minSec,
          delayMinutes: Math.round((avgSec / 60) * 100) / 100,
          customSeconds: avgSec,
          minDelaySeconds: minSec,
          maxDelaySeconds: maxSec,
          batchPauseEvery: parsedDelays.batchPauseEvery ?? 25,
          batchPauseMinutes: parsedDelays.batchPauseMinutes ?? 5,
        });
      }
      const savedCampaignOpts = localStorage.getItem('whatsapp_agent_campaign_options');
      if (savedCampaignOpts) {
        const opts = JSON.parse(savedCampaignOpts);
        if (typeof opts.selectedSessionId === 'string') setSelectedSessionId(opts.selectedSessionId);
        if (Array.isArray(opts.selectedSessionIds)) {
          setSelectedSessionIds(opts.selectedSessionIds.map((id: any) => String(id)).filter(Boolean));
        }
        if (typeof opts.defaultCountryCode === 'string' && opts.defaultCountryCode) {
          savedCountryCode = opts.defaultCountryCode;
          setDefaultCountryCode(opts.defaultCountryCode);
        }
      }
    } catch {}

    if (!savedCountryCode) {
      fetch('/api/whatsapp/llm-settings', { cache: 'no-store' })
        .then((r) => r.json())
        .then((data) => {
          const cc = data?.settings?.defaultCountryCode;
          if (typeof cc === 'string' && cc.trim()) {
            setDefaultCountryCode(cc.trim());
          }
        })
        .catch(() => {});
    }
  }, [fetchSessions]);

  // Save to localStorage on changes after mount (strip rawBuffer to prevent quota bloat)
  React.useEffect(() => {
    if (isMounted && parseResult) {
      try {
        const { rawBuffer: _omitBuffer, ...serializable } = parseResult;
        localStorage.setItem('whatsapp_agent_csv_parse_result', JSON.stringify(serializable));
      } catch {}
    }
  }, [isMounted, parseResult]);

  React.useEffect(() => {
    if (isMounted && variations.length > 0) {
      try {
        localStorage.setItem('whatsapp_agent_variations', JSON.stringify(variations));
      } catch {}
    }
  }, [isMounted, variations]);

  React.useEffect(() => {
    if (isMounted) {
      try {
        localStorage.setItem('whatsapp_agent_delay_settings', JSON.stringify(delaySettings));
      } catch {}
    }
  }, [isMounted, delaySettings]);

  React.useEffect(() => {
    if (isMounted) {
      try {
        localStorage.setItem(
          'whatsapp_agent_campaign_options',
          JSON.stringify({ selectedSessionId, selectedSessionIds, defaultCountryCode })
        );
      } catch {}
    }
  }, [isMounted, selectedSessionId, selectedSessionIds, defaultCountryCode]);

  const [insertedVarSignal, setInsertedVarSignal] = useState<{
    varName: string;
    timestamp: number;
  } | null>(null);

  const handleVariableClick = (varName: string) => {
    setInsertedVarSignal({
      varName,
      timestamp: Date.now(),
    });
  };

  const applyCountryAutoDetection = useCallback((parsed: CsvParseResult | null) => {
    if (!parsed || !parsed.rows || parsed.rows.length === 0) {
      setCountryDetection(null);
      return;
    }
    const col = parsed.recipientColumn || 'phone';
    const phones = parsed.rows.map((r) => String(r[col] || '').trim());
    const detection = detectListCountryCodes(phones);
    setCountryDetection(detection);
    if (detection.isMixed) {
      setDefaultCountryCode(AUTO_COUNTRY_CODE);
    } else if (detection.suggestedCode) {
      setDefaultCountryCode(detection.suggestedCode);
    }
  }, []);

  // Apply follow-up draft passed from "My Leads" or "Campaign X-Ray" one-click retarget flow
  React.useEffect(() => {
    if (!initialFollowUpDraft || !initialFollowUpDraft.rows?.length) return;
    setParseResult(initialFollowUpDraft);
    setVerifySummary(null);
    setVerifyResults([]);
    setVerifyError(null);
    setOverlapSkippedPhones(new Set());
    setOverlapEnabled(true);
    setOverlapMode('allow_followup');
    const segLabel = initialFollowUpMeta?.segmentLabel
      ? ` (${initialFollowUpMeta.segmentLabel})`
      : '';
    setFollowUpBanner(
      `Loaded ${initialFollowUpDraft.rows.length} retarget lead(s)${segLabel}. Follow-up Mode is enabled automatically while DNC remains strictly blocked.`
    );
    applyCountryAutoDetection(initialFollowUpDraft);
    onClearFollowUpDraft?.();
  }, [initialFollowUpDraft, initialFollowUpMeta, onClearFollowUpDraft, applyCountryAutoDetection]);

  const handleCsvParsed = (next: CsvParseResult) => {
    setParseResult(next);
    setVerifySummary(null);
    setVerifyResults([]);
    setVerifyError(null);
    setOverlapEnabled(true);
    setOverlapMode('exclude_all');
    setPreviewRowIndex(0);
    applyCountryAutoDetection(next);
  };

  const handleSelectRecipientColumn = (column: string) => {
    if (parseResult) {
      const updated = {
        ...parseResult,
        recipientColumn: column,
      };
      setParseResult(updated);
      setVerifySummary(null);
      setVerifyResults([]);
      applyCountryAutoDetection(updated);
    }
  };

  const handleApplyTemplate = (template: SavedTemplate) => {
    setVariations(template.variations);
    setActiveVariationIndex(0);
  };

  const handleStartNewTemplate = () => {
    setVariations([
      {
        id: `var_${Date.now()}`,
        title: 'Variation 1',
        content: '',
      },
    ]);
    setActiveVariationIndex(0);
    setShowTemplatesPanel(false);
    document.getElementById('step-message-builder')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleVerifyNumbers = async () => {
    if (!parseResult || parseResult.rows.length === 0) return;
    const recipientCol = parseResult.recipientColumn || 'phone';
    const phones = parseResult.rows.map((r) => String(r[recipientCol] || '').trim());

    setVerifyingNumbers(true);
    setVerifyError(null);
    setVerifyLimitReached(null);

    try {
      const trialCap =
        typeof entitlements?.maxNumberCheckLimit === 'number' && entitlements.maxNumberCheckLimit > 0
          ? entitlements.maxNumberCheckLimit
          : null;
      if (trialCap !== null && phones.length > trialCap) {
        setVerifyLimitReached(trialCap);
        setVerifyError(`Trial limit reached (${trialCap} numbers). Upgrade to verify full lists.`);
        return;
      }

      const allResults: NumberVerifyResultItem[] = [];
      const CHUNK_SIZE = 500;
      for (let i = 0; i < phones.length; i += CHUNK_SIZE) {
        const chunk = phones.slice(i, i + CHUNK_SIZE);
        const res = await fetch('/api/whatsapp/check-numbers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phones: chunk,
            sessionId: selectedSessionId || undefined,
            defaultCountryCode: defaultCountryCode || '20',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          if (data.limitReached && data.upgradeRequired) {
            setVerifyLimitReached(Number(data.maxAllowed || 10));
          }
          throw new Error(data.error || `Number verification failed (Status ${res.status})`);
        }
        if (Array.isArray(data.results)) {
          allResults.push(...data.results);
        }
      }

      const summary: NumberVerifySummary = {
        total: allResults.length,
        validCount: allResults.filter((r) => r.exists === true && !r.isDnc).length,
        invalidCount: allResults.filter((r) => r.exists === false).length,
        unknownCount: allResults.filter((r) => r.exists === null).length,
        dncCount: allResults.filter((r) => r.isDnc).length,
      };

      setVerifyResults(allResults);
      setVerifySummary(summary);
    } catch (err: any) {
      setVerifyError(err?.message || 'Failed to verify WhatsApp numbers.');
    } finally {
      setVerifyingNumbers(false);
    }
  };

  const handleFilterOutInvalidAndDnc = () => {
    if (!parseResult || verifyResults.length === 0) return;
    const recipientCol = parseResult.recipientColumn || 'phone';

    const badRawPhones = new Set(
      verifyResults
        .filter((r) => r.exists === false || r.isDnc)
        .map((r) => r.rawPhone)
    );

    if (badRawPhones.size === 0) return;

    const filteredRows = parseResult.rows.filter(
      (row) => !badRawPhones.has(String(row[recipientCol] || '').trim())
    );

    setParseResult({
      ...parseResult,
      rows: filteredRows,
      validRowsCount: filteredRows.length,
    });
    setVerifyResults((prev) => prev.filter((r) => r.exists !== false && !r.isDnc));
    setVerifySummary((prev) =>
      prev
        ? {
            ...prev,
            total: filteredRows.length,
            invalidCount: 0,
            dncCount: 0,
          }
        : null
    );
  };

  const recipientColName = parseResult?.recipientColumn || 'phone';
  const effectiveParseResult = React.useMemo(() => {
    if (!parseResult) return null;
    if (overlapSkippedPhones.size === 0) return parseResult;
    const filteredRows = parseResult.rows.filter((row) => {
      const raw = String(row[recipientColName] || '').trim();
      const norm = formatWhatsAppPhone(raw, defaultCountryCode) || raw.replace(/[^\d]/g, '');
      return !overlapSkippedPhones.has(raw) && !overlapSkippedPhones.has(norm);
    });
    return {
      ...parseResult,
      rows: filteredRows,
      validRowsCount: filteredRows.length,
    };
  }, [parseResult, overlapSkippedPhones, recipientColName, defaultCountryCode]);

  const activeRecipientsCount = effectiveParseResult?.validRowsCount || 0;
  const detectedHeadersCount = parseResult?.headers.length || 0;
  const badRowsCount = verifyResults.filter((r) => r.exists === false || r.isDnc).length;

  const connectedSessionsCount = sessions.filter((s) => {
    const st = (s.status || '').toLowerCase();
    return st === 'ready' || st === 'working' || st === 'connected' || st === 'authenticated';
  }).length;

  const handleInsightsChange = useCallback(
    (stats: VariationInsightItem[], bestTime: string | null) => {
      setLiveVariationStats(stats);
      setLiveBestTimeLabel(bestTime);
    },
    []
  );

  const resolvedCampaignName =
    campaignTitle.trim() || parseResult?.filename || 'New Outreach Campaign';
  const activeVariation = variations[activeVariationIndex] || variations[0];

  return (
    <div className="pb-12">
      {followUpBanner && (
        <div className="mb-4 p-3.5 rounded-2xl wa-alert-mint text-xs flex items-center justify-between gap-3">
          <span>
            <strong>Follow-up Draft Ready:</strong> {followUpBanner}
          </span>
          <button
            type="button"
            onClick={() => setFollowUpBanner(null)}
            className="underline font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Editorial Workspace Header */}
      <div className="mb-5 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-2">
          <span className="quart-eyebrow">CAMPAIGN WORKSPACE // NEW BATCH</span>
          <h1 className="quart-heading text-3xl sm:text-[34px] text-[var(--wa-ink)]">
            Launch New Campaign
          </h1>
        </div>

        <div className="flex items-center gap-2 flex-wrap text-xs text-[var(--wa-ink-muted)] tabular-nums">
          <span className="px-3 py-1 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)]">
            <strong className="text-[var(--wa-ink)]">{activeRecipientsCount}</strong> recipients
          </span>
          <span className="px-3 py-1 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)]">
            <strong className="text-[var(--wa-ink)]">{variations.length}</strong> variation(s)
          </span>
          <span className="px-3 py-1 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)]">
            {connectedSessionsCount > 0 ? (
              <span className="text-[#008069] dark:text-[#25D366] font-semibold">
                ● {connectedSessionsCount} session ready
              </span>
            ) : (
              <span className="text-[#92400E] dark:text-[#FDE68A] font-semibold">No active session</span>
            )}
          </span>
        </div>
      </div>

      {/* Compact Campaign Flow Progress Strip */}
      <nav
        aria-label="Campaign setup steps"
        className="mb-5 p-2 rounded-2xl bg-[var(--wa-panel)] border border-[var(--wa-border)] shadow-[var(--wa-card-shadow)] flex items-center gap-2 overflow-x-auto"
      >
        {[
          {
            num: '1',
            label: 'Contacts',
            targetId: 'step-data-source',
            done: activeRecipientsCount > 0,
            meta: activeRecipientsCount > 0 ? `${activeRecipientsCount} loaded` : 'Upload sheet',
          },
          {
            num: '2',
            label: 'Message',
            targetId: 'step-message-builder',
            done: variations.some((v) => v.content.trim().length > 0),
            meta: `${variations.length} var`,
          },
          {
            num: '3',
            label: 'Overlap & Pacing',
            targetId: 'step-overlap-filter',
            done: (delaySettings.minDelaySeconds ?? delaySettings.delaySeconds ?? 15) >= 5,
            meta: overlapEnabled ? (overlapMode === 'allow_followup' ? 'Follow-up' : 'Dedup ON') : `${delaySettings.minDelaySeconds ?? 15}–${delaySettings.maxDelaySeconds ?? 35}s`,
          },
          {
            num: '4',
            label: 'Launch',
            targetId: 'step-automation-monitor',
            done: liveExecutionState.status === 'running' || liveExecutionState.status === 'completed',
            meta: liveExecutionState.status.toUpperCase(),
          },
        ].map((step, idx, arr) => (
          <React.Fragment key={step.targetId}>
            <button
              type="button"
              onClick={() => {
                document
                  .getElementById(step.targetId)
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                step.done
                  ? 'bg-[var(--wa-panel-alt)] border-[var(--wa-border-ink)] text-[var(--wa-ink)] hover:bg-[var(--wa-hover)]'
                  : 'bg-[var(--wa-panel)] border-[var(--wa-border-strong)] text-[var(--wa-ink)] hover:bg-[var(--wa-hover)]'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full text-[10px] font-mono font-bold inline-flex items-center justify-center shrink-0 ${
                  step.done
                    ? 'bg-[#008069] text-white'
                    : 'bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)]'
                }`}
              >
                {step.done ? <Check className="w-3 h-3" /> : step.num}
              </span>
              <span className="font-semibold">{step.label}</span>
              <span className="text-[10px] font-mono text-[var(--wa-ink-muted)] tabular-nums">
                · {step.meta}
              </span>
            </button>
            {idx < arr.length - 1 && (
              <span className="h-px w-4 bg-[var(--wa-border-strong)] shrink-0 hidden sm:block" aria-hidden="true" />
            )}
          </React.Fragment>
        ))}
      </nav>

      {/* Main Two-Column Split Workspace (62% Center / 38% Right Live Column) */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_370px] gap-6 items-start">
        {/* Center Workspace Column */}
        <div className="space-y-5 min-w-0">
          {/* 1. Compact Campaign Details & Data Source Card */}
          <section id="step-data-source" className="wa-card p-5 space-y-3.5 scroll-mt-4">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--wa-border)]">
              <div className="flex items-center gap-2">
                <span className="quart-step-badge">01</span>
                <span className="quart-eyebrow">CAMPAIGN &amp; CONTACTS</span>
              </div>
              <span className="text-[11px] font-mono text-[var(--wa-ink-muted)] tabular-nums">
                {activeRecipientsCount > 0 ? `${activeRecipientsCount} ready` : 'Select Excel or CSV'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-mono uppercase tracking-wider font-semibold text-[var(--wa-ink-muted)]">
                  Campaign Name
                </label>
                <input
                  type="text"
                  value={campaignTitle}
                  onChange={(e) => setCampaignTitle(e.target.value)}
                  placeholder={parseResult?.filename || 'e.g. Saudi Agencies Q1 Outreach'}
                  className="w-full px-3.5 py-2 rounded-xl bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)] focus:border-[var(--quart-accent)] transition-colors"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-mono uppercase tracking-wider font-semibold text-[var(--wa-ink-muted)]">
                  Data Source
                </label>
                <div className="px-3.5 py-2 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-[var(--wa-ink)] font-medium tabular-nums">
                    {parseResult?.filename || 'No file loaded'} ({activeRecipientsCount} contacts)
                  </span>
                  <Check className="w-4 h-4 text-[#008069] dark:text-[#25D366] shrink-0" />
                </div>
              </div>
            </div>

            {/* Quick Tool Toggles (Contacts Uploader, Saved Templates, Number Verifier) */}
            <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setShowDataSourcePanel((p) => !p)}
                  className={`px-3 py-1.5 rounded-full text-xs flex items-center gap-1.5 cursor-pointer ${
                    showDataSourcePanel ? 'wa-pill-primary' : 'wa-pill-secondary'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{showDataSourcePanel ? 'Hide Contacts CSV/Excel' : 'Upload / Edit Contacts'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowTemplatesPanel((p) => !p)}
                  className={`px-3 py-1.5 rounded-full text-xs flex items-center gap-1.5 cursor-pointer ${
                    showTemplatesPanel ? 'wa-pill-primary' : 'wa-pill-secondary'
                  }`}
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  <span>Templates</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowVerifierPanel((p) => !p)}
                  className={`px-3 py-1.5 rounded-full text-xs flex items-center gap-1.5 cursor-pointer ${
                    showVerifierPanel ? 'wa-pill-primary' : 'wa-pill-secondary'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Verify WhatsApp Numbers</span>
                </button>
              </div>

              <span className="text-[11px] font-mono text-[var(--wa-ink-muted)] tabular-nums">
                {detectedHeadersCount} column(s) detected
              </span>
            </div>

            <SmoothAccordion open={showDataSourcePanel}>
              <div className="pt-3 border-t border-[var(--wa-border)] space-y-3">
                <CsvUploader
                  parseResult={parseResult}
                  onCsvParsed={handleCsvParsed}
                  onVariableClick={handleVariableClick}
                  onSelectRecipientColumn={handleSelectRecipientColumn}
                />
                {countryDetection && (countryDetection.isMixed || countryDetection.scientificNotationCount > 0) && (
                  <div className="space-y-2">
                    {countryDetection.isMixed && (
                      <div className="p-3 rounded-xl wa-alert-mint text-xs flex items-center gap-2 flex-wrap">
                        <span className="font-semibold">Multi-country list detected:</span>
                        <span className="font-mono font-semibold">
                          {countryDetection.detectedCodes.map((c) => `+${c}`).join(', ')}
                        </span>
                        <span>
                          — Switched to <strong>Auto-Detect (All World Keys)</strong>.
                        </span>
                      </div>
                    )}
                    {countryDetection.scientificNotationCount > 0 && (
                      <div className="p-3 rounded-xl wa-alert-warn text-xs flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                          Found <strong>{countryDetection.scientificNotationCount}</strong> phone number(s) in Excel scientific notation (e.g.{' '}
                          <code className="font-mono">9.66598E+11</code>). Upload the original{' '}
                          <code className="font-mono">.xlsx</code> file or format the column as Text before exporting.
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </SmoothAccordion>

            <SmoothAccordion open={showTemplatesPanel}>
              <div className="pt-3 border-t border-[var(--wa-border)]">
                <SavedTemplatesSection
                  csvHeaders={parseResult?.headers || []}
                  onApplyTemplate={handleApplyTemplate}
                  onStartNewTemplate={handleStartNewTemplate}
                  currentVariations={variations}
                />
              </div>
            </SmoothAccordion>

            <SmoothAccordion open={showVerifierPanel}>
              <div className="pt-3 border-t border-[var(--wa-border)] space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-xs text-[var(--wa-ink-muted)]">
                    Verify which numbers are registered on WhatsApp and remove opted-out DNC contacts.
                  </p>
                  <div className="flex items-center gap-2 flex-wrap">
                    {badRowsCount > 0 && (
                      <button
                        type="button"
                        onClick={handleFilterOutInvalidAndDnc}
                        className="px-3 py-1.5 text-xs font-semibold rounded-full wa-alert-error flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove {badRowsCount} Invalid / DNC</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleVerifyNumbers}
                      disabled={verifyingNumbers || activeRecipientsCount === 0}
                      className="px-4 py-1.5 text-xs wa-pill-primary flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                      {verifyingNumbers ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      <span>{verifyingNumbers ? 'Verifying…' : 'Run Verification'}</span>
                    </button>
                  </div>
                </div>
                {verifyLimitReached !== null ? (
                  <TrialFeatureLock
                    compact
                    title={`Trial limit reached (${verifyLimitReached} numbers).`}
                    description="Upgrade to verify full lists."
                  />
                ) : verifyError ? (
                  <div className="p-3 rounded-xl wa-alert-error text-xs flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{verifyError}</span>
                  </div>
                ) : null}
                {verifySummary && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-2.5 rounded-xl wa-card-soft flex items-center justify-between text-xs font-mono tabular-nums">
                      <span className="text-[var(--wa-ink-muted)]">Valid</span>
                      <span className="text-[#008069] font-bold">{verifySummary.validCount}</span>
                    </div>
                    <div className="p-2.5 rounded-xl wa-card-soft flex items-center justify-between text-xs font-mono tabular-nums">
                      <span className="text-[var(--wa-ink-muted)]">Invalid</span>
                      <span className="text-[#991B1B] font-bold">{verifySummary.invalidCount}</span>
                    </div>
                    <div className="p-2.5 rounded-xl wa-card-soft flex items-center justify-between text-xs font-mono tabular-nums">
                      <span className="text-[var(--wa-ink-muted)] flex items-center gap-1">
                        <Ban className="w-3 h-3" /> DNC
                      </span>
                      <span className="text-[#92400E] font-bold">{verifySummary.dncCount}</span>
                    </div>
                    <div className="p-2.5 rounded-xl wa-card-soft flex items-center justify-between text-xs font-mono tabular-nums">
                      <span className="text-[var(--wa-ink-muted)]">Unknown</span>
                      <span className="font-bold">{verifySummary.unknownCount}</span>
                    </div>
                  </div>
                )}
              </div>
            </SmoothAccordion>
          </section>

          {/* 2. Message & Spintax Composer (RTL & BiDi Ready) */}
          <section id="step-message-builder" className="scroll-mt-4">
            <MessageBuilderSection
              parseResult={parseResult}
              variations={variations}
              onUpdateVariations={setVariations}
              insertedVariableSignal={insertedVarSignal}
              hideInlinePreview
              onActiveVariationChange={setActiveVariationIndex}
              onDirectionModeChange={setDirOverride}
              maxVariations={entitlements?.maxVariations ?? null}
              maxFollowUpSteps={entitlements?.maxFollowUpSteps ?? entitlements?.maxFollowUps ?? null}
            />
          </section>

          {/* 3. Duplicate-Send & DNC Protection */}
          <section id="step-overlap-filter" className="scroll-mt-4">
            <CampaignOverlapPanel
              parseResult={parseResult}
              defaultCountryCode={defaultCountryCode}
              enabled={overlapEnabled}
              onToggleEnabled={setOverlapEnabled}
              mode={overlapMode}
              onChangeMode={setOverlapMode}
              cooldownDays={overlapCooldownDays}
              onChangeCooldownDays={setOverlapCooldownDays}
              skippedPhones={overlapSkippedPhones}
              onChangeSkippedPhones={setOverlapSkippedPhones}
              allowDuplicateCheck={entitlements?.allowDuplicateCheck !== false}
            />
          </section>

          {/* 4. Anti-Ban Pacing & Session */}
          <section id="step-delay-control" className="scroll-mt-4">
            <DelaySettingsSection
              delaySettings={delaySettings}
              onUpdateDelay={setDelaySettings}
              variations={variations}
              totalRecipients={activeRecipientsCount}
              sessions={sessions}
              sessionsLoading={sessionsLoading}
              onRefreshSessions={fetchSessions}
              selectedSessionId={selectedSessionId}
              onChangeSessionId={setSelectedSessionId}
              selectedSessionIds={selectedSessionIds}
              onChangeSessionIds={setSelectedSessionIds}
              defaultCountryCode={defaultCountryCode}
              onChangeCountryCode={setDefaultCountryCode}
              scheduledAt={scheduledAt}
              onChangeScheduledAt={setScheduledAt}
            />
          </section>

          {/* 5. Launch & Live Queue Monitor */}
          <section id="step-automation-monitor" className="scroll-mt-4">
            <AutomationMonitorSection
              parseResult={effectiveParseResult}
              variations={variations}
              delaySettings={delaySettings}
              selectedSessionId={selectedSessionId}
              selectedSessionIds={selectedSessionIds}
              defaultCountryCode={defaultCountryCode}
              scheduledAt={scheduledAt}
              campaignName={resolvedCampaignName}
              onStateChange={setLiveExecutionState}
              onInsightsChange={handleInsightsChange}
            />
          </section>
        </div>

        {/* Right Live Simulation & Telemetry Column */}
        <CampaignRightRail
          activeVariation={activeVariation}
          rows={effectiveParseResult?.rows || []}
          recipientColumn={effectiveParseResult?.recipientColumn || 'phone'}
          previewRowIndex={previewRowIndex}
          onChangePreviewRowIndex={setPreviewRowIndex}
          spinSeed={spinSeed}
          onShuffleSpintax={() => setSpinSeed((s) => s + 1)}
          directionOverride={dirOverride}
          executionState={liveExecutionState}
          delaySettings={delaySettings}
          variationStats={templateVariationStats !== null ? templateVariationStats : liveVariationStats}
          bestTimeLabel={liveBestTimeLabel}
          gatewayStatus={gatewayStatus}
        />
      </div>
    </div>
  );
}
