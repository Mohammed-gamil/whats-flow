'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import {
  Send,
  Inbox,
  Bot,
  Users,
  Smartphone,
  Sun,
  Moon,
  ShieldCheck,
  BookUser,
} from 'lucide-react';
import { CsvAutomationAgent } from '@/components/CsvAutomationAgent';
import { LicenseGate, ClientLicenseStatus } from '@/components/LicenseGate';
import { LicenseBadge } from '@/components/LicenseBadge';
import { TermsModal } from '@/components/TermsModal';
import { UpdateBanner } from '@/components/UpdateBanner';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { CsvParseResult } from '@/types/automation';
import {
  QuartLogoMark,
  QuartPixelAccent,
  SPRING_PRIMARY,
} from '@/components/ui/MotionPrimitives';

// Lazy-load onboarding and secondary workspace panels to keep cold startup fast & RAM lean
const OnboardingFlow = React.lazy(() => import('@/components/OnboardingFlow'));
const MyLeadsPanel = React.lazy(() =>
  import('@/components/MyLeadsPanel').then((m) => ({ default: m.MyLeadsPanel }))
);
const WhatsAppAgentTab = React.lazy(() =>
  import('@/components/WhatsAppAgentTab').then((m) => ({ default: m.WhatsAppAgentTab }))
);
const AiAutoReplySettings = React.lazy(() =>
  import('@/components/AiAutoReplySettings').then((m) => ({ default: m.AiAutoReplySettings }))
);
const GroupSuiteManager = React.lazy(() =>
  import('@/components/groups/GroupSuiteManager').then((m) => ({ default: m.GroupSuiteManager }))
);
const OpenWaSessionsView = React.lazy(() =>
  import('@/components/OpenWaSessionsView').then((m) => ({ default: m.OpenWaSessionsView }))
);

type WorkspaceTab = 'automation' | 'leads' | 'inbox' | 'ai-reply' | 'groups' | 'sessions';

const NAV_ITEMS: Array<{
  id: WorkspaceTab;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'automation',
    label: 'Campaigns',
    subtitle: 'Excel & CSV Personalized Outreach',
    icon: Send,
  },
  {
    id: 'leads',
    label: 'My Leads',
    subtitle: 'Replies, Campaigns, Touchpoints & DNC',
    icon: BookUser,
  },
  {
    id: 'inbox',
    label: 'Chats',
    subtitle: 'Live Inbox & Human Handover',
    icon: Inbox,
  },
  {
    id: 'ai-reply',
    label: 'AI Auto-Reply',
    subtitle: 'BYOK LLM Sales Assistant',
    icon: Bot,
  },
  {
    id: 'groups',
    label: 'Groups',
    subtitle: 'Group Extractor & Member Tools',
    icon: Users,
  },
  {
    id: 'sessions',
    label: 'Settings & Sync',
    subtitle: 'WhatsApp Sessions & Gateway Sync',
    icon: Smartphone,
  },
];

function WorkspaceShell({
  licStatus,
  refreshLic,
}: {
  licStatus: ClientLicenseStatus;
  refreshLic: () => Promise<void>;
}) {
  const prefersReduced = useReducedMotion();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('automation');
  const [followUpDraft, setFollowUpDraft] = useState<CsvParseResult | null>(null);
  const [followUpMeta, setFollowUpMeta] = useState<{ isFollowUp?: boolean; segmentLabel?: string } | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [termsOpen, setTermsOpen] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => {
    try {
      return localStorage.getItem('whatsflow_onboarding_completed') !== 'true';
    } catch {
      return true;
    }
  });
  const [leadsCount, setLeadsCount] = useState<number | null>(null);
  const [gatewayHealth, setGatewayHealth] = useState<{
    status: 'connected' | 'reconnecting' | 'disconnected';
    connectedSessions: number;
    totalSessions: number;
    lastError?: string | null;
  }>({ status: 'reconnecting', connectedSessions: 0, totalSessions: 0 });

  useEffect(() => {
    try {
      const saved = localStorage.getItem('wa_ui_theme');
      const resolved = saved === 'dark' || saved === 'light' ? saved : licStatus.uiTheme || 'light';
      setTheme(resolved);
      if (resolved === 'dark') {
        document.documentElement.setAttribute('data-theme', 'dark');
      } else {
        document.documentElement.removeAttribute('data-theme');
      }
    } catch { /* ignore */ }
  }, [licStatus.uiTheme]);

  useEffect(() => {
    void fetch('/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'app_launch' }),
    }).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    const pollHealth = async () => {
      try {
        const res = await fetch('/api/whatsapp/health', { cache: 'no-store' });
        const data = await res.json().catch(() => null);
        if (!active || !data) return;
        if (data.status === 'connected' || data.status === 'reconnecting' || data.status === 'disconnected') {
          setGatewayHealth({
            status: data.status,
            connectedSessions: Number(data.connectedSessions || 0),
            totalSessions: Number(data.totalSessions || 0),
            lastError: data.lastError || null,
          });
        }
      } catch {
        if (active) {
          setGatewayHealth((prev) => ({ ...prev, status: 'disconnected' }));
        }
      }
    };
    void pollHealth();
    const timer = setInterval(() => void pollHealth(), 15_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const fetchLeadsTotal = async () => {
      try {
        const res = await fetch('/api/whatsapp/leads?limit=1', { cache: 'no-store' });
        const data = await res.json().catch(() => null);
        if (active && data?.success && typeof data.total === 'number') {
          setLeadsCount(data.total);
        }
      } catch { /* ignore */ }
    };
    void fetchLeadsTotal();
    return () => { active = false; };
  }, [activeTab]);

  const handleSelectTab = useCallback((tab: WorkspaceTab) => {
    setActiveTab(tab);
    void fetch('/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'tab_visit', tab }),
    }).catch(() => {});
  }, []);

  const applyTheme = useCallback(async (next: 'light' | 'dark') => {
    setTheme(next);
    try {
      localStorage.setItem('wa_ui_theme', next);
      if (next === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
    } catch { /* ignore */ }
    await fetch('/api/license', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set-theme', theme: next }),
    }).catch(() => {});
  }, []);

  const toggleTheme = () => applyTheme(theme === 'dark' ? 'light' : 'dark');

  const handleFinishOnboarding = useCallback(() => {
    try {
      localStorage.setItem('whatsflow_onboarding_completed', 'true');
    } catch { /* ignore */ }
    setShowOnboarding(false);
    setActiveTab('automation');
  }, []);

  const dailySent = licStatus.usage?.dailySent ?? 0;
  const maxMsgs = licStatus.entitlements?.maxMessagesPerDay ?? licStatus.usage?.maxMessagesPerDay ?? 500;
  const daysLeft = licStatus.usage?.daysRemaining ?? licStatus.daysRemaining ?? 0;

  return (
    <div className="min-h-screen h-screen flex bg-[var(--wa-app-bg)] text-[var(--wa-ink)] overflow-hidden">
      {/* Warm Alabaster Left Navigation Rail */}
      <aside className="w-[232px] shrink-0 bg-[var(--wa-rail)] border-r border-[var(--wa-border)] flex flex-col justify-between p-4 select-none">
        <div className="space-y-5">
          {/* Quart Brand Mark */}
          <div className="flex items-center justify-between px-2 pt-1">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--wa-panel)] border border-[var(--wa-border)] flex items-center justify-center text-[var(--wa-ink)]">
                <QuartLogoMark className="w-5 h-5" />
              </div>
              <div className="leading-tight">
                <div className="font-mono text-xs font-semibold tracking-wider text-[var(--wa-ink)]">
                  QUART
                </div>
                <div className="font-mono text-[10px] text-[var(--wa-ink-muted)]">
                  // Outbox
                </div>
              </div>
            </div>
          </div>

          {/* Primary Navigation List with Sliding Spring Pill */}
          <nav className="space-y-1" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectTab(item.id)}
                  title={`${item.label} — ${item.subtitle}`}
                  className={`relative w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-2 text-xs font-medium transition-colors cursor-pointer ${
                    isActive
                      ? 'text-[var(--quart-cta-ink)] font-semibold'
                      : 'text-[var(--wa-ink)]/85 hover:text-[var(--wa-ink)] hover:bg-[var(--wa-hover)]'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId={prefersReduced ? undefined : 'activeNavPill'}
                      transition={SPRING_PRIMARY}
                      className="absolute inset-0 rounded-xl bg-[var(--quart-cta-bg)] shadow-sm"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>

                  <span className="relative z-10 flex items-center gap-1.5 shrink-0">
                    {item.id === 'leads' && leadsCount !== null && (
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums ${
                          isActive
                            ? 'bg-white/15 text-[var(--quart-cta-ink)]'
                            : 'bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] text-[var(--wa-ink)] font-semibold'
                        }`}
                      >
                        {leadsCount.toLocaleString()}
                      </span>
                    )}
                    {isActive && <QuartPixelAccent />}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Status Footer */}
        <div className="space-y-3 pt-4 border-t border-[var(--wa-border)]">
          <div className="px-2 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between text-[var(--wa-ink-muted)]">
              <span>WhatsApp</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--wa-ink)]">
                <span
                  className={`w-2 h-2 rounded-full ${
                    gatewayHealth.status === 'connected'
                      ? 'bg-[#25D366]'
                      : gatewayHealth.status === 'reconnecting'
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-[#DC2626]'
                  }`}
                />
                <span className="capitalize">{gatewayHealth.status}</span>
              </span>
            </div>
            <div className="flex items-center justify-between text-[var(--wa-ink-muted)] tabular-nums">
              <span>Quota</span>
              <span className="font-mono text-[var(--wa-ink)]">
                {dailySent.toLocaleString()} / {maxMsgs.toLocaleString()}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              onClick={() => void toggleTheme()}
              title={theme === 'dark' ? 'Switch to Warm Alabaster' : 'Switch to Matte Charcoal'}
              className="flex-1 px-3 py-1.5 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] text-[11px] font-medium text-[var(--wa-ink)] flex items-center justify-between gap-2 cursor-pointer hover:border-[var(--wa-border-ink)] transition-colors"
            >
              <span className="flex items-center gap-1.5">
                {theme === 'dark' ? (
                  <Moon className="w-3.5 h-3.5 text-[#1D63FF]" />
                ) : (
                  <Sun className="w-3.5 h-3.5 text-[#6B6A65]" />
                )}
                <span>Theme: {theme === 'dark' ? 'Dark' : 'Warm'}</span>
              </span>
              <span
                className={`w-6 h-3.5 rounded-full p-0.5 border transition-colors flex items-center ${
                  theme === 'dark'
                    ? 'bg-[#1D63FF] border-[#1D63FF] justify-end'
                    : 'bg-[var(--wa-panel-alt)] border-[var(--wa-border-strong)] justify-start'
                }`}
              >
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    theme === 'dark' ? 'bg-white' : 'bg-[var(--wa-ink)]'
                  }`}
                />
              </span>
            </button>

            <button
              type="button"
              onClick={() => setTermsOpen(true)}
              title="Terms & Privacy Policy"
              className="p-1.5 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] text-[var(--wa-ink-muted)] hover:text-[var(--wa-ink)] cursor-pointer transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <UpdateBanner />

        {/* Slim Editorial Top Bar */}
        <header className="h-13 shrink-0 bg-[var(--wa-app-bg)] border-b border-[var(--wa-border)] px-6 py-2.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="font-mono text-xs font-bold tracking-wider text-[var(--wa-ink)] flex items-center gap-1">
              QUART
              <span className="w-1.5 h-1.5 rounded-[1px] bg-[#1D63FF] inline-block -mt-2" />
            </span>
            <span className="quart-eyebrow hidden sm:inline-flex">
              WHATSAPP OUTREACH ENGINE
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleSelectTab('sessions')}
              title={
                gatewayHealth.status === 'connected'
                  ? `WhatsApp Server Connected (${gatewayHealth.connectedSessions}/${gatewayHealth.totalSessions} session(s) active)`
                  : gatewayHealth.status === 'reconnecting'
                  ? `WhatsApp Server Reconnecting... ${gatewayHealth.lastError ? `(${gatewayHealth.lastError})` : ''}`
                  : `WhatsApp Server Disconnected ${gatewayHealth.lastError ? `(${gatewayHealth.lastError})` : ''}`
              }
              className={`px-3 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums ${
                gatewayHealth.status === 'connected'
                  ? 'bg-[#E7FFDB] text-[#143322] border-[#B7E4B0] dark:bg-[#133629] dark:text-[#7CE8A6] dark:border-[#1F5B44]'
                  : gatewayHealth.status === 'reconnecting'
                  ? 'wa-alert-warn'
                  : 'wa-alert-error'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  gatewayHealth.status === 'connected'
                    ? 'bg-[#25D366]'
                    : gatewayHealth.status === 'reconnecting'
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-[#DC2626]'
                }`}
              />
              <span className="capitalize">
                {gatewayHealth.status}
                {gatewayHealth.status === 'connected' && gatewayHealth.connectedSessions > 0
                  ? ` · ${gatewayHealth.connectedSessions} active`
                  : ''}
              </span>
            </button>

            <LicenseBadge status={licStatus} onRefresh={refreshLic} />
            <span className="hidden lg:inline-flex px-3 py-1 rounded-full bg-[var(--wa-panel)] border border-[var(--wa-border-strong)] text-[11px] font-semibold text-[var(--wa-ink)] tabular-nums">
              Subscription: {daysLeft} Days Left
            </span>
          </div>
        </header>

        {/* Workspace Scroll Container */}
        <main className="flex-1 overflow-y-auto p-5 md:p-6 bg-[var(--wa-app-bg)]">
          <div className="max-w-[1380px] mx-auto">
            {activeTab === 'automation' && (
              <CsvAutomationAgent
                initialFollowUpDraft={followUpDraft}
                initialFollowUpMeta={followUpMeta}
                onClearFollowUpDraft={() => {
                  setFollowUpDraft(null);
                  setFollowUpMeta(null);
                }}
                gatewayStatus={gatewayHealth.status}
                entitlements={licStatus.entitlements}
              />
            )}
            <React.Suspense
              fallback={
                <div className="wa-card p-8 text-center text-xs font-mono text-[var(--wa-ink-muted)]">
                  Loading workspace module…
                </div>
              }
            >
              {activeTab === 'leads' && (
                <MyLeadsPanel
                  onCreateFollowUpCampaign={(draft, meta) => {
                    setFollowUpDraft(draft);
                    setFollowUpMeta(meta || { isFollowUp: true });
                    handleSelectTab('automation');
                  }}
                  onOpenChatTab={() => handleSelectTab('inbox')}
                  gatewayStatus={gatewayHealth.status}
                  entitlements={licStatus.entitlements}
                />
              )}
              {activeTab === 'inbox' && <WhatsAppAgentTab />}
              {activeTab === 'ai-reply' && (
                <AiAutoReplySettings allowAiAutoReply={licStatus.entitlements?.allowAiAutoReply} />
              )}
              {activeTab === 'groups' && (
                <GroupSuiteManager onImportToAutomation={() => handleSelectTab('automation')} />
              )}
              {activeTab === 'sessions' && <OpenWaSessionsView />}
            </React.Suspense>
          </div>
        </main>
      </div>

      <TermsModal open={termsOpen} onClose={() => setTermsOpen(false)} />

      <AnimatePresence>
        {showOnboarding && (
          <React.Suspense fallback={null}>
            <OnboardingFlow
              theme={theme}
              onSelectTheme={(next) => {
                void applyTheme(next);
              }}
              licStatus={licStatus}
              onComplete={handleFinishOnboarding}
              onSkip={handleFinishOnboarding}
            />
          </React.Suspense>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function HomePage() {
  return (
    <ToastProvider>
      <LicenseGate>
        {(licStatus, refreshLic) => (
          <WorkspaceShell licStatus={licStatus} refreshLic={refreshLic} />
        )}
      </LicenseGate>
    </ToastProvider>
  );
}
