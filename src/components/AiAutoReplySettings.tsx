'use client';

import React, { useState, useEffect } from 'react';
import {
  Bot,
  KeyRound,
  Eye,
  EyeOff,
  Save,
  Zap,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Plus,
  Trash2,
  Send,
  Webhook,
  Sliders,
  Sparkles,
  Clock,
  ShieldAlert,
  MessageSquare,
  Cpu,
} from 'lucide-react';
import { CountryCodeSelector } from './CountryCodeSelector';
import { AUTO_COUNTRY_CODE } from '@/lib/country-codes';
import { TrialFeatureLock } from './TrialFeatureLock';

interface FaqRule {
  id: string;
  keywords: string[];
  keywordsText?: string;
  reply: string;
  enabled: boolean;
  attachmentUrl?: string;
}

interface AutoReactRuleItem {
  id: string;
  keyword: string;
  emoji: string;
  enabled: boolean;
}

const QUICK_REACTION_EMOJIS = ['👍', '🔥', '❤️', '🙏', '✅', '💬', '🎉', '⭐'];

interface ProviderPreset {
  id: string;
  label: string;
  defaultModel: string;
  models: string[];
  baseUrl: string;
  requiresApiKey: boolean;
  apiKeyPlaceholder: string;
}

interface PlaygroundTurn {
  role: 'user' | 'assistant';
  content: string;
  meta?: string;
}

export function AiAutoReplySettings({ allowAiAutoReply = true }: { allowAiAutoReply?: boolean }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncingWebhooks, setSyncingWebhooks] = useState(false);

  const [presets, setPresets] = useState<Record<string, ProviderPreset>>({});
  const [showKey, setShowKey] = useState(false);
  const [showFallbackKey, setShowFallbackKey] = useState(false);

  // Settings state
  const [autoReply, setAutoReply] = useState(true);
  const [llmProvider, setLlmProvider] = useState('openai');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [hasApiKey, setHasApiKey] = useState(false);
  const [llmModel, setLlmModel] = useState('gpt-4o-mini');
  const [llmBaseUrl, setLlmBaseUrl] = useState('');
  const [llmTemperature, setLlmTemperature] = useState(0.4);
  const [llmMaxTokens, setLlmMaxTokens] = useState(250);

  const [llmFallbackProvider, setLlmFallbackProvider] = useState('');
  const [llmFallbackModel, setLlmFallbackModel] = useState('');
  const [llmFallbackApiKey, setLlmFallbackApiKey] = useState('');

  const [businessName, setBusinessName] = useState('');
  const [businessDescription, setBusinessDescription] = useState('');
  const [businessKnowledgeBase, setBusinessKnowledgeBase] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [llmCustomPrompt, setLlmCustomPrompt] = useState('');
  const [aiTone, setAiTone] = useState('friendly_professional');
  const [aiLanguage, setAiLanguage] = useState<'auto' | 'ar' | 'en'>('auto');

  const [debounceMs, setDebounceMs] = useState(3500);
  const [maxHistoryTurns, setMaxHistoryTurns] = useState(12);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [humanTakeoverMinutes, setHumanTakeoverMinutes] = useState(60);
  const [ignoreGroups, setIgnoreGroups] = useState(true);
  const [activeHoursEnabled, setActiveHoursEnabled] = useState(false);
  const [activeHoursStart, setActiveHoursStart] = useState('09:00');
  const [activeHoursEnd, setActiveHoursEnd] = useState('22:00');
  const [outsideHoursMessage, setOutsideHoursMessage] = useState('');
  const [handoverKeywords, setHandoverKeywords] = useState('agent,human,support,موظف,خدمة العملاء,بشري');
  const [faqRules, setFaqRules] = useState<FaqRule[]>([]);
  const [autoReactEnabled, setAutoReactEnabled] = useState(false);
  const [autoReactRules, setAutoReactRules] = useState<AutoReactRuleItem[]>([]);
  const [dailySendLimit, setDailySendLimit] = useState(250);
  const [hourlySendLimit, setHourlySendLimit] = useState(45);
  const [batchPauseEvery, setBatchPauseEvery] = useState(25);
  const [batchPauseMinutes, setBatchPauseMinutes] = useState(5);
  const [defaultCountryCode, setDefaultCountryCode] = useState('20');
  const [dailySentCount, setDailySentCount] = useState(0);

  const [totalTokensUsed, setTotalTokensUsed] = useState(0);
  const [totalRepliesSent, setTotalRepliesSent] = useState(0);

  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Playground simulator state
  const [simInput, setSimInput] = useState('');
  const [simHistory, setSimHistory] = useState<PlaygroundTurn[]>([]);
  const [simLoading, setSimLoading] = useState(false);

  useEffect(() => {
    void loadSettings();
  }, []);

  const loadSettings = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/whatsapp/llm-settings', { cache: 'no-store' });
      const data = await res.json();
      if (data.success && data.settings) {
        const s = data.settings;
        setPresets(data.presets || {});
        setAutoReply(s.autoReply ?? true);
        setLlmProvider(s.llmProvider || 'openai');
        setHasApiKey(Boolean(s.hasApiKey));
        setLlmApiKey(s.apiKeyMasked || '');
        setLlmModel(s.llmModel || 'gpt-4o-mini');
        setLlmBaseUrl(s.llmBaseUrl || '');
        setLlmTemperature(s.llmTemperature ?? 0.4);
        setLlmMaxTokens(s.llmMaxTokens ?? 250);
        setLlmFallbackProvider(s.llmFallbackProvider || '');
        setLlmFallbackModel(s.llmFallbackModel || '');
        setLlmFallbackApiKey(s.fallbackApiKeyMasked || '');
        setBusinessName(s.businessName || '');
        setBusinessDescription(s.businessDescription || '');
        setBusinessKnowledgeBase(s.businessKnowledgeBase || '');
        setSystemPrompt(s.systemPrompt || '');
        setLlmCustomPrompt(s.llmCustomPrompt || '');
        setAiTone(s.aiTone || 'friendly_professional');
        setAiLanguage(s.aiLanguage || 'auto');
        setDebounceMs(s.debounceMs ?? 3500);
        setMaxHistoryTurns(s.maxHistoryTurns ?? 12);
        setCooldownSeconds(s.cooldownSeconds ?? 0);
        setHumanTakeoverMinutes(s.humanTakeoverMinutes ?? 60);
        setIgnoreGroups(s.ignoreGroups ?? true);
        setActiveHoursEnabled(s.activeHoursEnabled ?? false);
        setActiveHoursStart(s.activeHoursStart || '09:00');
        setActiveHoursEnd(s.activeHoursEnd || '22:00');
        setOutsideHoursMessage(s.outsideHoursMessage || '');
        setHandoverKeywords(s.handoverKeywords ?? 'agent,human,support,موظف,خدمة العملاء,بشري');
        setFaqRules(
          Array.isArray(s.faqRules)
            ? s.faqRules.map((r: any, idx: number) => {
                const keywords = Array.isArray(r.keywords) ? r.keywords : [];
                return {
                  id: r.id || `faq-${idx}`,
                  keywords,
                  keywordsText: keywords.join(', '),
                  reply: r.reply || '',
                  enabled: r.enabled !== false,
                  attachmentUrl: r.attachmentUrl || '',
                };
              })
            : []
        );
        setDailySendLimit(s.dailySendLimit ?? 250);
        setHourlySendLimit(s.hourlySendLimit ?? 45);
        setBatchPauseEvery(s.batchPauseEvery ?? 25);
        setBatchPauseMinutes(s.batchPauseMinutes ?? 5);
        setDefaultCountryCode(s.defaultCountryCode || '20');
        setDailySentCount(s.dailySentCount ?? 0);
        setTotalTokensUsed(s.totalTokensUsed || 0);
        setTotalRepliesSent(s.totalRepliesSent || 0);
        setAutoReactEnabled(Boolean(s.autoReactEnabled));
        setAutoReactRules(
          Array.isArray(s.autoReactRules)
            ? s.autoReactRules.map((r: any, idx: number) => ({
                id: String(r.id || `react-${idx}`),
                keyword: String(r.keyword || ''),
                emoji: String(r.emoji || '👍'),
                enabled: r.enabled !== false,
              }))
            : []
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const handleProviderChange = (nextProvider: string) => {
    setLlmProvider(nextProvider);
    const preset = presets[nextProvider];
    if (preset) {
      setLlmModel(preset.defaultModel);
      if (nextProvider === 'ollama') setLlmBaseUrl(preset.baseUrl);
      else if (nextProvider !== 'custom') setLlmBaseUrl('');
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch('/api/whatsapp/llm-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autoReply,
          llmProvider,
          llmApiKey,
          llmModel,
          llmBaseUrl,
          llmTemperature: Number(llmTemperature),
          llmMaxTokens: Number(llmMaxTokens),
          llmFallbackProvider,
          llmFallbackModel,
          llmFallbackApiKey,
          businessName,
          businessDescription,
          businessKnowledgeBase,
          systemPrompt,
          llmCustomPrompt,
          aiTone,
          aiLanguage,
          debounceMs: Number(debounceMs),
          maxHistoryTurns: Number(maxHistoryTurns),
          cooldownSeconds: Number(cooldownSeconds),
          humanTakeoverMinutes: Number(humanTakeoverMinutes),
          ignoreGroups,
          activeHoursEnabled,
          activeHoursStart,
          activeHoursEnd,
          outsideHoursMessage,
          handoverKeywords,
          autoReactEnabled,
          autoReactRules: autoReactRules
            .map((r) => ({
              id: r.id,
              keyword: r.keyword.trim(),
              emoji: r.emoji.trim(),
              enabled: r.enabled,
            }))
            .filter((r) => r.keyword && r.emoji),
          dailySendLimit: Number(dailySendLimit),
          hourlySendLimit: Number(hourlySendLimit),
          batchPauseEvery: Number(batchPauseEvery),
          batchPauseMinutes: Number(batchPauseMinutes),
          defaultCountryCode:
            defaultCountryCode.trim().toLowerCase() === AUTO_COUNTRY_CODE
              ? AUTO_COUNTRY_CODE
              : defaultCountryCode.replace(/[^\d]/g, '') || AUTO_COUNTRY_CODE,
          faqRules: faqRules.map(({ keywordsText, ...rest }) => ({
            ...rest,
            keywords: (keywordsText ?? rest.keywords.join(', '))
              .split(',')
              .map((k) => k.trim())
              .filter(Boolean),
          })),
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed to save');
      setHasApiKey(Boolean(data.hasApiKey));
      if (data.apiKeyMasked) setLlmApiKey(data.apiKeyMasked);
      if (data.fallbackApiKeyMasked) setLlmFallbackApiKey(data.fallbackApiKeyMasked);
      setBanner({ type: 'ok', text: 'AI Auto-Reply settings saved & API key encrypted locally.' });
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Save failed' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/whatsapp/llm-settings/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ llmProvider, llmApiKey, llmModel, llmBaseUrl }),
      });
      const data = await res.json();
      if (data.success) {
        setTestResult({
          ok: true,
          text: `Connected (${data.model}) in ${data.latencyMs}ms • Reply: "${data.reply}"`,
        });
      } else {
        setTestResult({ ok: false, text: data.error || 'Connection test failed' });
      }
    } catch (err: any) {
      setTestResult({ ok: false, text: err?.message || 'Network error' });
    } finally {
      setTesting(false);
    }
  };

  const handleSyncWebhooks = async () => {
    setSyncingWebhooks(true);
    setBanner(null);
    try {
      const res = await fetch('/api/whatsapp/llm-settings/sync-webhooks', { method: 'POST' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Sync failed');
      setBanner({
        type: 'ok',
        text: `Synced webhooks for ${data.syncedCount}/${data.totalSessions} WhatsApp session(s) -> ${data.webhookUrl}`,
      });
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Webhook sync failed' });
    } finally {
      setSyncingWebhooks(false);
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    const msg = simInput.trim();
    if (!msg || simLoading) return;
    setSimInput('');
    const nextHistory: PlaygroundTurn[] = [...simHistory, { role: 'user', content: msg }];
    setSimHistory(nextHistory);
    setSimLoading(true);
    try {
      const res = await fetch('/api/whatsapp/llm-settings/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: msg,
          history: simHistory.map((t) => ({ role: t.role, content: t.content })),
          settings: {
            llmProvider,
            llmApiKey,
            llmModel,
            llmBaseUrl,
            llmTemperature: Number(llmTemperature),
            llmMaxTokens: Number(llmMaxTokens),
            llmFallbackProvider,
            llmFallbackModel,
            llmFallbackApiKey,
            businessName,
            businessDescription,
            businessKnowledgeBase,
            systemPrompt,
            llmCustomPrompt,
            aiTone,
            aiLanguage,
            activeHoursEnabled,
            activeHoursStart,
            activeHoursEnd,
            outsideHoursMessage,
            handoverKeywords,
            faqRules: faqRules.map(({ keywordsText, ...rest }) => ({
              ...rest,
              keywords: (keywordsText ?? rest.keywords.join(', '))
                .split(',')
                .map((k) => k.trim())
                .filter(Boolean),
            })),
          },
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Simulation error');
      const d = data.decision;
      const meta =
        d.source === 'faq'
          ? '0 tokens • Instant FAQ Fast-Path'
          : d.source === 'guardrail'
          ? `0 tokens • Guardrail (${d.action})`
          : `${d.tokensUsed || 0} tokens • ${d.latencyMs || 0}ms • ${d.model || llmModel}`;
      setSimHistory([
        ...nextHistory,
        {
          role: 'assistant',
          content: d.response || '(Ignored — add an API key or FAQ rule to reply)',
          meta,
        },
      ]);
    } catch (err: any) {
      setSimHistory([...nextHistory, { role: 'assistant', content: `Error: ${err.message}`, meta: 'error' }]);
    } finally {
      setSimLoading(false);
    }
  };

  const addFaqRule = () => {
    setFaqRules((prev) => [
      ...prev,
      { id: `faq-${Date.now()}`, keywords: ['price', 'سعر'], keywordsText: 'price, سعر', reply: '', enabled: true },
    ]);
  };

  const currentPreset = presets[llmProvider];

  if (loading) {
    return (
      <div className="glass-panel rounded-2xl p-12 flex items-center justify-center gap-3 text-white/60">
        <Loader2 className="w-5 h-5 animate-spin text-[#00a884]" />
        <span className="text-sm">Loading AI Auto-Reply engine...</span>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-6xl mx-auto pb-12">
      {/* Top Control Bar */}
      <div className="wa-card p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-full bg-[#25D366] border border-[#111B21] flex items-center justify-center text-[#111B21] shrink-0">
            <Bot className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-[20px] font-normal text-[var(--wa-ink)] flex items-center gap-2.5 flex-wrap">
              <span>AI Auto-Reply (BYOK)</span>
              <span
                className={`px-3 py-0.5 rounded-full text-xs font-medium border ${
                  autoReply
                    ? 'wa-alert-mint'
                    : 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)]'
                }`}
              >
                {autoReply ? 'Active' : 'Paused'}
              </span>
            </h2>
            <p className="text-xs text-[var(--wa-ink-muted)] mt-0.5">
              Bring your own API key • Zero-token FAQ fast-path • Auto-pause on human reply
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="px-3.5 py-2 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] text-xs flex items-center gap-3">
            <span className="text-[var(--wa-ink-muted)]">
              Replies: <strong className="text-[var(--wa-ink)]">{totalRepliesSent.toLocaleString()}</strong>
            </span>
            <span className="text-[var(--wa-border-strong)]">|</span>
            <span className="text-[var(--wa-ink-muted)]">
              Tokens: <strong className="text-[#008069] dark:text-[#25D366]">{totalTokensUsed.toLocaleString()}</strong>
            </span>
          </div>

          <button
            type="button"
            onClick={() => void handleSyncWebhooks()}
            disabled={syncingWebhooks}
            className="px-4 py-2 wa-pill-secondary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {syncingWebhooks ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Webhook className="w-3.5 h-3.5 text-[#008069]" />}
            <span>Sync webhooks</span>
          </button>

          <label className="flex items-center gap-2 px-3.5 py-2 rounded-full bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] cursor-pointer text-xs font-medium text-[var(--wa-ink)]">
            <input
              type="checkbox"
              checked={autoReply}
              onChange={(e) => setAutoReply(e.target.checked)}
              className="accent-[#008069] w-4 h-4"
            />
            <span>Enabled</span>
          </label>

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="px-5 py-2 wa-pill-primary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Save settings</span>
          </button>
        </div>
      </div>

      {!allowAiAutoReply && (
        <TrialFeatureLock
          compact
          title="AI Auto-Reply is locked in Free Trial."
          description="Upgrade to enable automated LLM replies, FAQ triggers, and handover rules."
        />
      )}

      {banner && (
        <div
          className={`p-3.5 rounded-2xl border text-xs flex items-center gap-2 ${
            banner.type === 'ok' ? 'wa-alert-mint' : 'wa-alert-error'
          }`}
        >
          {banner.type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0 text-[#008069]" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{banner.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left & Center Columns: Configuration */}
        <div className="xl:col-span-2 space-y-6">
          {/* 1. API Provider & Key Vault */}
          <section className="glass-panel rounded-2xl p-5 border border-white/10 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#25D366]" />
                <span>1. Your LLM API Configuration (AES-256 Encrypted)</span>
              </h3>
              {hasApiKey && (
                <span className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                  Key Stored Securely
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-white/60 mb-1.5">AI Provider</label>
                <select
                  value={llmProvider}
                  onChange={(e) => handleProviderChange(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00a884]"
                >
                  {Object.values(presets).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs text-white/60 mb-1.5">Model</label>
                <input
                  list="llm-model-suggestions"
                  value={llmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                  placeholder={currentPreset?.defaultModel || 'gpt-4o-mini'}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#00a884]"
                />
                <datalist id="llm-model-suggestions">
                  {(currentPreset?.models || []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label className="block text-xs text-white/60 mb-1.5">API Key</label>
                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={llmApiKey}
                    onChange={(e) => setLlmApiKey(e.target.value)}
                    placeholder={currentPreset?.apiKeyPlaceholder || 'Paste your API key...'}
                    className="w-full bg-[#0b141a] border border-white/15 rounded-xl pl-3 pr-10 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#00a884]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/40 hover:text-white cursor-pointer"
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => void handleTestConnection()}
                  disabled={testing}
                  className="w-full py-2 px-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5 text-amber-400" />}
                  <span>Test API Connection</span>
                </button>
              </div>
            </div>

            {testResult && (
              <div
                className={`p-2.5 rounded-xl text-xs border ${
                  testResult.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'bg-red-500/10 border-red-500/30 text-red-200'
                }`}
              >
                {testResult.text}
              </div>
            )}

            {(llmProvider === 'ollama' || llmProvider === 'custom' || llmBaseUrl) && (
              <div>
                <label className="block text-xs text-white/60 mb-1.5">Custom Base URL</label>
                <input
                  type="url"
                  value={llmBaseUrl}
                  onChange={(e) => setLlmBaseUrl(e.target.value)}
                  placeholder="http://localhost:11434/v1/chat/completions"
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#00a884]"
                />
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
              <div>
                <label className="block text-[11px] text-white/55 mb-1">Temperature ({llmTemperature})</label>
                <input
                  type="range"
                  min={0}
                  max={1.2}
                  step={0.1}
                  value={llmTemperature}
                  onChange={(e) => setLlmTemperature(Number(e.target.value))}
                  className="w-full accent-[#00a884]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-white/55 mb-1">Max Output Tokens</label>
                <input
                  type="number"
                  min={50}
                  max={2000}
                  value={llmMaxTokens}
                  onChange={(e) => setLlmMaxTokens(Number(e.target.value))}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
              <div>
                <label className="block text-[11px] text-white/55 mb-1">Fallback Provider</label>
                <select
                  value={llmFallbackProvider}
                  onChange={(e) => {
                    const nextFb = e.target.value;
                    setLlmFallbackProvider(nextFb);
                    if (nextFb && presets[nextFb] && !llmFallbackModel) {
                      setLlmFallbackModel(presets[nextFb].defaultModel);
                    }
                  }}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="">None</option>
                  {Object.values(presets).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-white/55 mb-1">Fallback Model</label>
                <input
                  list="llm-fallback-model-suggestions"
                  value={llmFallbackModel}
                  onChange={(e) => setLlmFallbackModel(e.target.value)}
                  placeholder={presets[llmFallbackProvider]?.defaultModel || 'e.g. gpt-4o-mini'}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white"
                />
                <datalist id="llm-fallback-model-suggestions">
                  {(presets[llmFallbackProvider]?.models || []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-[11px] text-white/55 mb-1">Fallback Key</label>
                <div className="relative">
                  <input
                    type={showFallbackKey ? 'text' : 'password'}
                    value={llmFallbackApiKey}
                    onChange={(e) => setLlmFallbackApiKey(e.target.value)}
                    placeholder="Optional backup key"
                    className="w-full bg-[#0b141a] border border-white/15 rounded-lg pl-2.5 pr-7 py-1.5 text-xs font-mono text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowFallbackKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-white/40 hover:text-white cursor-pointer"
                  >
                    {showFallbackKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* 2. Business Profile & Knowledge Base */}
          <section className="glass-panel rounded-2xl p-5 border border-white/10 space-y-4">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#25D366]" />
              <span>2. Business Persona & Knowledge Base</span>
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs text-white/60 mb-1.5">Business Name</label>
                <input
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  placeholder="e.g. Horizon Dental Clinic"
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00a884]"
                />
              </div>
              <div>
                <label className="block text-xs text-white/60 mb-1.5">Reply Tone</label>
                <select
                  value={aiTone}
                  onChange={(e) => setAiTone(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                >
                  <option value="friendly_professional">Friendly & Professional</option>
                  <option value="casual_egyptian">Casual Egyptian Arabic</option>
                  <option value="formal_executive">Formal Executive</option>
                  <option value="sales_closer">Sales Closer</option>
                  <option value="support_specialist">Support Specialist</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-white/60 mb-1.5">Reply Language</label>
                <select
                  value={aiLanguage}
                  onChange={(e) => setAiLanguage(e.target.value as 'auto' | 'ar' | 'en')}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                >
                  <option value="auto">Auto-Match Customer Language</option>
                  <option value="ar">Force Arabic</option>
                  <option value="en">Force English</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs text-white/60 mb-1.5">Short Business Summary</label>
              <input
                value={businessDescription}
                onChange={(e) => setBusinessDescription(e.target.value)}
                placeholder="What do you sell / offer in 1-2 sentences?"
                className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00a884]"
              />
            </div>

            <div>
              <label className="block text-xs text-white/60 mb-1.5">
                Knowledge Base (Prices, Products, Working Hours, Policies — Ground Truth for AI)
              </label>
              <textarea
                rows={4}
                value={businessKnowledgeBase}
                onChange={(e) => setBusinessKnowledgeBase(e.target.value)}
                placeholder="Paste your pricing, packages, delivery rules, booking link, and common answers here..."
                className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00a884]"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-white/60 mb-1.5">System Instructions</label>
                <textarea
                  rows={3}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00a884]"
                />
              </div>
              <div>
                <label className="block text-xs text-white/60 mb-1.5">Additional Guardrail Rules</label>
                <textarea
                  rows={3}
                  value={llmCustomPrompt}
                  onChange={(e) => setLlmCustomPrompt(e.target.value)}
                  placeholder="e.g. Never promise unapproved discounts. Always ask for phone or city before booking."
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00a884]"
                />
              </div>
            </div>
          </section>

          {/* 3. Optimization, Safety & Zero-Token FAQ Fast-Path */}
          <section className="glass-panel rounded-2xl p-5 border border-white/10 space-y-4">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Sliders className="w-4 h-4 text-[#25D366]" />
              <span>3. Token Optimization & Human Takeover Controls</span>
            </h3>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-white/55 mb-1">Debounce Burst (ms)</label>
                <input
                  type="number"
                  min={0}
                  max={15000}
                  step={500}
                  value={debounceMs}
                  onChange={(e) => setDebounceMs(Number(e.target.value))}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-white/55 mb-1">History Window (turns)</label>
                <input
                  type="number"
                  min={2}
                  max={40}
                  value={maxHistoryTurns}
                  onChange={(e) => setMaxHistoryTurns(Number(e.target.value))}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-white/55 mb-1">Auto-Pause on Manual Reply (min)</label>
                <input
                  type="number"
                  min={0}
                  max={1440}
                  value={humanTakeoverMinutes}
                  onChange={(e) => setHumanTakeoverMinutes(Number(e.target.value))}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-white/55 mb-1">Per-Chat Cooldown (sec)</label>
                <input
                  type="number"
                  min={0}
                  max={3600}
                  value={cooldownSeconds}
                  onChange={(e) => setCooldownSeconds(Number(e.target.value))}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
            </div>

            {/* Anti-Ban Daily/Hourly Caps & Country Default */}
            <div className="p-3.5 rounded-xl bg-[#0b141a] border border-white/10 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-white">Anti-Ban Send Caps & Phone Normalization</div>
                <span className="text-[11px] text-white/60 font-mono">
                  Sent today: <strong className="text-[#25D366]">{dailySentCount}</strong> / {dailySendLimit}
                </span>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <div>
                  <label className="block text-[11px] text-white/55 mb-1">Daily Send Cap</label>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={dailySendLimit}
                    onChange={(e) => setDailySendLimit(Number(e.target.value))}
                    className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-white/55 mb-1">Hourly Send Cap</label>
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    value={hourlySendLimit}
                    onChange={(e) => setHourlySendLimit(Number(e.target.value))}
                    className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-white/55 mb-1">Batch Pause Every</label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    value={batchPauseEvery}
                    onChange={(e) => setBatchPauseEvery(Number(e.target.value))}
                    className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-white/55 mb-1">Batch Pause (min)</label>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={batchPauseMinutes}
                    onChange={(e) => setBatchPauseMinutes(Number(e.target.value))}
                    className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-white/55 mb-1">Default Country Code</label>
                  <CountryCodeSelector
                    value={defaultCountryCode}
                    onChange={setDefaultCountryCode}
                    compact
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
              <div>
                <label className="block text-xs text-white/60 mb-1 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                  <span>Handover Keywords (triggers human pause, 0 tokens)</span>
                </label>
                <input
                  value={handoverKeywords}
                  onChange={(e) => setHandoverKeywords(e.target.value)}
                  className="w-full bg-[#0b141a] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>

              <div className="flex flex-col justify-end gap-2">
                <label className="flex items-center gap-2 text-xs text-white/80 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ignoreGroups}
                    onChange={(e) => setIgnoreGroups(e.target.checked)}
                    className="accent-[#00a884] w-4 h-4"
                  />
                  <span>Ignore WhatsApp Group messages (1-on-1 DMs only)</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-white/80 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={activeHoursEnabled}
                    onChange={(e) => setActiveHoursEnabled(e.target.checked)}
                    className="accent-[#00a884] w-4 h-4"
                  />
                  <Clock className="w-3.5 h-3.5 text-white/50" />
                  <span>Only reply with AI during active working hours</span>
                </label>
              </div>
            </div>

            {activeHoursEnabled && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3 rounded-xl bg-[#0b141a] border border-white/10">
                <div>
                  <label className="block text-[11px] text-white/55 mb-1">Start Time</label>
                  <input
                    type="time"
                    value={activeHoursStart}
                    onChange={(e) => setActiveHoursStart(e.target.value)}
                    className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-white/55 mb-1">End Time</label>
                  <input
                    type="time"
                    value={activeHoursEnd}
                    onChange={(e) => setActiveHoursEnd(e.target.value)}
                    className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-white/55 mb-1">Outside Hours Auto-Reply</label>
                  <input
                    value={outsideHoursMessage}
                    onChange={(e) => setOutsideHoursMessage(e.target.value)}
                    placeholder="We'll reply during business hours..."
                    className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
              </div>
            )}

            {/* Zero-Token FAQ Rules */}
            <div className="pt-2 border-t border-white/10 space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-white">Zero-Token FAQ Fast-Path Rules</div>
                  <div className="text-[11px] text-white/50">
                    Matches keywords instantly for 0 LLM cost before calling your API
                  </div>
                </div>
                <button
                  type="button"
                  onClick={addFaqRule}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Rule</span>
                </button>
              </div>

              {faqRules.map((rule, idx) => (
                <div
                  key={rule.id}
                  className="p-3 rounded-xl bg-[#0b141a] border border-white/10 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-start"
                >
                  <div className="md:col-span-4">
                    <label className="block text-[10px] text-white/45 mb-1">Keywords (comma-separated)</label>
                    <input
                      value={rule.keywordsText ?? rule.keywords.join(', ')}
                      onChange={(e) => {
                        const rawText = e.target.value;
                        const kws = rawText.split(',').map((k) => k.trim()).filter(Boolean);
                        setFaqRules((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, keywordsText: rawText, keywords: kws } : r))
                        );
                      }}
                      placeholder="location, address, العنوان"
                      className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div className="md:col-span-7">
                    <label className="block text-[10px] text-white/45 mb-1">Instant Reply</label>
                    <input
                      value={rule.reply}
                      onChange={(e) =>
                        setFaqRules((prev) => prev.map((r, i) => (i === idx ? { ...r, reply: e.target.value } : r)))
                      }
                      placeholder="Exact instant answer..."
                      className="w-full bg-[#0b141a] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div className="md:col-span-1 flex items-center justify-end pt-5">
                    <button
                      type="button"
                      onClick={() => setFaqRules((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-red-400 hover:text-red-300 cursor-pointer"
                      title="Delete rule"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 4. Auto-React Emoji Rules (powered by OpenWA v0.40 reactions) */}
          <section className="wa-card p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-[var(--wa-ink)] flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#1D63FF]" />
                  <span>4. Auto-React Emoji Rules</span>
                </h3>
                <p className="text-xs text-[var(--wa-ink-muted)]">
                  When an incoming message contains a keyword (Arabic or English), the agent automatically reacts with your chosen emoji.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoReactEnabled}
                onClick={() => setAutoReactEnabled((v) => !v)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  autoReactEnabled
                    ? 'bg-[var(--quart-cta-bg)] text-[var(--quart-cta-ink)] border-[var(--quart-cta-bg)]'
                    : 'bg-[var(--wa-panel-alt)] text-[var(--wa-ink-muted)] border-[var(--wa-border-strong)] hover:text-[var(--wa-ink)]'
                }`}
              >
                {autoReactEnabled ? '● Enabled' : 'Off'}
              </button>
            </div>

            <div className="space-y-2.5">
              {autoReactRules.map((rule, idx) => (
                <div
                  key={rule.id}
                  className="p-3 rounded-xl bg-[var(--wa-panel-alt)] border border-[var(--wa-border-strong)] space-y-2"
                >
                  <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) =>
                        setAutoReactRules((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, enabled: e.target.checked } : r))
                        )
                      }
                      className="rounded cursor-pointer shrink-0"
                      title="Enable/disable rule"
                    />
                    <input
                      dir="auto"
                      value={rule.keyword}
                      onChange={(e) =>
                        setAutoReactRules((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, keyword: e.target.value } : r))
                        )
                      }
                      placeholder="thanks, شكرا, تسلم (comma-separated)"
                      className="flex-1 min-w-[160px] bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--wa-ink)] placeholder:text-[var(--wa-ink-muted)]"
                    />
                    <input
                      value={rule.emoji}
                      onChange={(e) =>
                        setAutoReactRules((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, emoji: e.target.value.slice(0, 8) } : r))
                        )
                      }
                      className="w-12 text-center bg-[var(--wa-input-bg)] border border-[var(--wa-border-strong)] rounded-lg px-1.5 py-1 text-base"
                      title="Emoji to react with"
                    />
                    <button
                      type="button"
                      onClick={() => setAutoReactRules((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1.5 rounded-lg wa-alert-error cursor-pointer shrink-0"
                      title="Delete emoji rule"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex items-center gap-1 flex-wrap pl-6">
                    {QUICK_REACTION_EMOJIS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() =>
                          setAutoReactRules((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, emoji: em } : r))
                          )
                        }
                        className={`w-7 h-7 rounded-lg text-sm flex items-center justify-center border cursor-pointer transition-colors ${
                          rule.emoji === em
                            ? 'bg-[var(--quart-cta-bg)] border-[var(--quart-cta-bg)]'
                            : 'bg-[var(--wa-panel)] border-[var(--wa-border)] hover:bg-[var(--wa-hover)]'
                        }`}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              <button
                type="button"
                onClick={() =>
                  setAutoReactRules((prev) => [
                    ...prev,
                    { id: `react-${Date.now()}`, keyword: '', emoji: '👍', enabled: true },
                  ])
                }
                className="px-3.5 py-1.5 rounded-full wa-pill-secondary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add keyword reaction rule</span>
              </button>
            </div>
          </section>
        </div>

        {/* Right Column: Authentic WhatsApp AI Simulator */}
        <div className="wa-card overflow-hidden flex flex-col h-[680px]">
          <div className="px-5 py-4 bg-[var(--wa-panel-alt)] border-b border-[var(--wa-border)] flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <MessageSquare className="w-4 h-4 text-[#008069]" />
              <div>
                <h3 className="text-sm font-semibold text-[var(--wa-ink)]">AI Playground</h3>
                <p className="text-[11px] text-[var(--wa-ink-muted)]">Test your prompt &amp; FAQ rules live</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSimHistory([])}
              className="text-xs wa-link cursor-pointer"
            >
              Clear
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3 wa-chat-bg">
            {simHistory.length === 0 && (
              <div className="h-full flex flex-col items-center justify-center text-center text-[var(--wa-ink-muted)] px-4 gap-2">
                <div className="w-12 h-12 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-ink)] flex items-center justify-center">
                  <Cpu className="w-5 h-5 text-[#008069]" />
                </div>
                <p className="text-xs bg-[var(--wa-panel)]/90 px-4 py-2.5 rounded-xl border border-[var(--wa-border)]">
                  Send a test customer message below (English or Arabic) to preview latency, tokens, and FAQ matches.
                </p>
              </div>
            )}

            {simHistory.map((turn, i) => (
              <div
                key={i}
                className={`flex flex-col ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-xs whitespace-pre-wrap shadow-sm ${
                    turn.role === 'user'
                      ? 'bg-[var(--wa-bubble-out)] text-[var(--wa-ink)] rounded-tr-none'
                      : 'bg-[var(--wa-bubble-in)] text-[var(--wa-ink)] rounded-tl-none'
                  }`}
                >
                  {turn.content}
                </div>
                {turn.meta && (
                  <span className="text-[10px] text-[var(--wa-ink-muted)] bg-[var(--wa-panel)]/80 px-2 py-0.5 rounded-full mt-1 font-mono">
                    {turn.meta}
                  </span>
                )}
              </div>
            ))}

            {simLoading && (
              <div className="flex items-center gap-2 text-xs text-[var(--wa-ink-muted)] bg-[var(--wa-panel)] px-3 py-1.5 rounded-full w-fit">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#008069]" />
                <span>Typing...</span>
              </div>
            )}
          </div>

          <form onSubmit={handleSimulate} className="p-3.5 bg-[var(--wa-panel-alt)] border-t border-[var(--wa-border)] flex gap-2">
            <input
              value={simInput}
              onChange={(e) => setSimInput(e.target.value)}
              placeholder="Type a simulated customer message..."
              className="flex-1 bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] rounded-full px-4 py-2 text-xs text-[var(--wa-ink)] focus:outline-none focus:border-[#008069]"
            />
            <button
              type="submit"
              disabled={simLoading || !simInput.trim()}
              className="px-4 py-2 wa-pill-primary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
