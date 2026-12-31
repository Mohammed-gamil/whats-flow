import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { encryptSecret, isMaskedPlaceholder, maskSecret } from '@/lib/crypto-vault';
import { LLM_PROVIDER_PRESETS, LlmProviderId } from '@/lib/llm-client';
import { requireValidLicense } from '@/lib/license/guard';
import { getAutoReactConfig, saveAutoReactConfig } from '@/lib/auto-react-store';
import { assertSafeOutboundUrl, OutboundUrlValidationError } from '@/lib/outbound-url';

export const dynamic = 'force-dynamic';

const UpdateSchema = z.object({
  autoReply: z.boolean().optional(),
  systemPrompt: z.string().max(8000).optional(),
  llmProvider: z
    .enum(['openai', 'gemini', 'anthropic', 'groq', 'deepseek', 'openrouter', 'ollama', 'custom'])
    .optional(),
  llmApiKey: z.string().max(1000).optional(),
  clearApiKey: z.boolean().optional(),
  llmModel: z.string().max(200).optional(),
  llmBaseUrl: z.string().max(500).optional(),
  llmTemperature: z.number().min(0).max(2).optional(),
  llmMaxTokens: z.number().int().min(30).max(4000).optional(),
  llmFallbackProvider: z.string().max(50).optional(),
  llmFallbackModel: z.string().max(200).optional(),
  llmFallbackApiKey: z.string().max(1000).optional(),
  clearFallbackApiKey: z.boolean().optional(),
  llmCustomPrompt: z.string().max(8000).optional(),
  businessName: z.string().max(200).optional(),
  businessDescription: z.string().max(2000).optional(),
  businessKnowledgeBase: z.string().max(30000).optional(),
  aiTone: z.string().max(100).optional(),
  aiLanguage: z.enum(['auto', 'ar', 'en']).optional(),
  debounceMs: z.number().int().min(0).max(15000).optional(),
  maxHistoryTurns: z.number().int().min(2).max(40).optional(),
  cooldownSeconds: z.number().int().min(0).max(3600).optional(),
  humanTakeoverMinutes: z.number().int().min(0).max(1440).optional(),
  ignoreGroups: z.boolean().optional(),
  activeHoursEnabled: z.boolean().optional(),
  activeHoursStart: z.string().max(10).optional(),
  activeHoursEnd: z.string().max(10).optional(),
  outsideHoursMessage: z.string().max(1000).optional(),
  faqRules: z
    .array(
      z.object({
        id: z.string().optional(),
        keywords: z.array(z.string()),
        reply: z.string(),
        enabled: z.boolean().optional(),
        attachmentUrl: z.string().max(1000).optional(),
      })
    )
    .optional(),
  handoverKeywords: z.string().max(500).optional(),
  dailySendLimit: z.number().int().min(1).max(10000).optional(),
  hourlySendLimit: z.number().int().min(1).max(2000).optional(),
  batchPauseEvery: z.number().int().min(0).max(500).optional(),
  batchPauseMinutes: z.number().int().min(0).max(120).optional(),
  defaultCountryCode: z.string().max(10).optional(),
  dailySentCount: z.number().int().min(0).max(100000).optional(),
  autoReactEnabled: z.boolean().optional(),
  autoReactRules: z
    .array(
      z.object({
        id: z.string().optional(),
        keyword: z.string().max(200),
        emoji: z.string().max(32),
        enabled: z.boolean().optional(),
      })
    )
    .optional(),
});

export async function GET() {
  try {
    const [sys, wa, autoReact] = await Promise.all([
      prisma.systemSetting.upsert({
        where: { id: 'default' },
        update: {},
        create: { id: 'default' },
      }),
      prisma.whatsAppSetting.upsert({
        where: { id: 'default' },
        update: {},
        create: { id: 'default' },
      }),
      getAutoReactConfig(),
    ]);

    let faqRules = [];
    try {
      const parsed = JSON.parse(sys.faqRulesJson || '[]');
      if (Array.isArray(parsed)) faqRules = parsed;
    } catch {
      faqRules = [];
    }

    return NextResponse.json({
      success: true,
      presets: LLM_PROVIDER_PRESETS,
      settings: {
        autoReply: wa.autoReply,
        systemPrompt: wa.systemPrompt,
        llmProvider: sys.llmProvider,
        hasApiKey: Boolean(sys.llmApiKey),
        apiKeyMasked: maskSecret(sys.llmApiKey),
        llmModel: sys.llmModel,
        llmBaseUrl: sys.llmBaseUrl,
        llmTemperature: sys.llmTemperature,
        llmMaxTokens: sys.llmMaxTokens,
        llmFallbackProvider: sys.llmFallbackProvider,
        llmFallbackModel: sys.llmFallbackModel,
        hasFallbackApiKey: Boolean(sys.llmFallbackApiKey),
        fallbackApiKeyMasked: maskSecret(sys.llmFallbackApiKey),
        llmCustomPrompt: sys.llmCustomPrompt,
        businessName: sys.businessName,
        businessDescription: sys.businessDescription,
        businessKnowledgeBase: sys.businessKnowledgeBase,
        aiTone: sys.aiTone,
        aiLanguage: sys.aiLanguage,
        debounceMs: sys.debounceMs,
        maxHistoryTurns: sys.maxHistoryTurns,
        cooldownSeconds: sys.cooldownSeconds,
        humanTakeoverMinutes: sys.humanTakeoverMinutes,
        ignoreGroups: sys.ignoreGroups,
        activeHoursEnabled: sys.activeHoursEnabled,
        activeHoursStart: sys.activeHoursStart,
        activeHoursEnd: sys.activeHoursEnd,
        outsideHoursMessage: sys.outsideHoursMessage,
        faqRules,
        handoverKeywords: sys.handoverKeywords,
        dailySendLimit: sys.dailySendLimit,
        hourlySendLimit: sys.hourlySendLimit,
        batchPauseEvery: sys.batchPauseEvery,
        batchPauseMinutes: sys.batchPauseMinutes,
        defaultCountryCode: sys.defaultCountryCode,
        dailySentCount: sys.dailySentCount,
        dailySentDate: sys.dailySentDate,
        totalTokensUsed: sys.totalTokensUsed,
        totalRepliesSent: sys.totalRepliesSent,
        autoReactEnabled: autoReact.enabled,
        autoReactRules: autoReact.rules,
      },
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || 'Failed to load LLM settings' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const lic = await requireValidLicense();
    if (!lic.valid) return lic.response;

    const raw = await req.json();
    const parsed = UpdateSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || 'Invalid settings payload' },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const existingSys = await prisma.systemSetting.findUnique({ where: { id: 'default' } });

    const effectiveProvider = (data.llmProvider || existingSys?.llmProvider || 'openai') as LlmProviderId;
    if (data.llmBaseUrl !== undefined && data.llmBaseUrl.trim()) {
      await assertSafeOutboundUrl(data.llmBaseUrl.trim(), {
        allowLoopbackHttp: effectiveProvider === 'ollama',
        label: 'LLM Base URL',
      });
    }

    if (data.llmCustomPrompt && data.llmCustomPrompt.includes('GOOGLE_CALENDAR_URL=')) {
      const calMatch = data.llmCustomPrompt.match(/GOOGLE_CALENDAR_URL=([^\s]+)/);
      if (calMatch?.[1]) {
        await assertSafeOutboundUrl(calMatch[1], {
          allowLoopbackHttp: false,
          label: 'Google Calendar Webhook URL',
        });
      }
    }

    let nextApiKey = existingSys?.llmApiKey || '';
    if (data.clearApiKey) {
      nextApiKey = '';
    } else if (data.llmApiKey !== undefined && data.llmApiKey.trim() && !isMaskedPlaceholder(data.llmApiKey)) {
      nextApiKey = encryptSecret(data.llmApiKey.trim());
    }

    let nextFallbackApiKey = existingSys?.llmFallbackApiKey || '';
    if (data.clearFallbackApiKey) {
      nextFallbackApiKey = '';
    } else if (
      data.llmFallbackApiKey !== undefined &&
      data.llmFallbackApiKey.trim() &&
      !isMaskedPlaceholder(data.llmFallbackApiKey)
    ) {
      nextFallbackApiKey = encryptSecret(data.llmFallbackApiKey.trim());
    }

    const sysUpdate: Record<string, any> = {
      llmApiKey: nextApiKey,
      llmFallbackApiKey: nextFallbackApiKey,
    };

    const directFields = [
      'llmProvider',
      'llmModel',
      'llmBaseUrl',
      'llmTemperature',
      'llmMaxTokens',
      'llmFallbackProvider',
      'llmFallbackModel',
      'llmCustomPrompt',
      'businessName',
      'businessDescription',
      'businessKnowledgeBase',
      'aiTone',
      'aiLanguage',
      'debounceMs',
      'maxHistoryTurns',
      'cooldownSeconds',
      'humanTakeoverMinutes',
      'ignoreGroups',
      'activeHoursEnabled',
      'activeHoursStart',
      'activeHoursEnd',
      'outsideHoursMessage',
      'handoverKeywords',
      'dailySendLimit',
      'hourlySendLimit',
      'batchPauseEvery',
      'batchPauseMinutes',
      'dailySentCount',
    ] as const;

    for (const f of directFields) {
      if (data[f] !== undefined) sysUpdate[f] = data[f];
    }
    if (data.defaultCountryCode !== undefined) {
      const trimmedCode = data.defaultCountryCode.trim().toLowerCase();
      if (trimmedCode === 'auto') {
        sysUpdate.defaultCountryCode = 'auto';
      } else {
        const normalizedCountryCode = trimmedCode.replace(/[^\d]/g, '');
        if (!normalizedCountryCode || normalizedCountryCode.length > 4) {
          return NextResponse.json(
            { success: false, error: 'Default country code must be "auto" or 1–4 digits (e.g. 20, 966, 1)' },
            { status: 400 }
          );
        }
        sysUpdate.defaultCountryCode = normalizedCountryCode;
      }
    }
    if (data.faqRules !== undefined) {
      sysUpdate.faqRulesJson = JSON.stringify(data.faqRules);
    }

    await prisma.systemSetting.upsert({
      where: { id: 'default' },
      update: sysUpdate,
      create: { id: 'default', ...sysUpdate },
    });

    const waUpdate: Record<string, any> = {};
    if (data.autoReply !== undefined) waUpdate.autoReply = data.autoReply;
    if (data.systemPrompt !== undefined) waUpdate.systemPrompt = data.systemPrompt;

    if (Object.keys(waUpdate).length > 0) {
      await prisma.whatsAppSetting.upsert({
        where: { id: 'default' },
        update: waUpdate,
        create: { id: 'default', ...waUpdate },
      });
    }

    if (data.autoReactEnabled !== undefined || data.autoReactRules !== undefined) {
      const currentAutoReact = await getAutoReactConfig();
      await saveAutoReactConfig({
        enabled: data.autoReactEnabled ?? currentAutoReact.enabled,
        rules:
          data.autoReactRules !== undefined
            ? data.autoReactRules.map((r, idx) => ({
                id: r.id || `rule_${Date.now()}_${idx}`,
                keyword: r.keyword,
                emoji: r.emoji,
                enabled: r.enabled !== false,
              }))
            : currentAutoReact.rules,
      });
    }

    return NextResponse.json({
      success: true,
      hasApiKey: Boolean(nextApiKey),
      apiKeyMasked: maskSecret(nextApiKey),
      hasFallbackApiKey: Boolean(nextFallbackApiKey),
      fallbackApiKeyMasked: maskSecret(nextFallbackApiKey),
    });
  } catch (error: any) {
    if (error instanceof OutboundUrlValidationError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json({ success: false, error: error?.message || 'Failed to save LLM settings' }, { status: 500 });
  }
}
