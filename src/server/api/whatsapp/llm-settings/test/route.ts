import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { decryptSecret, isMaskedPlaceholder } from '@/lib/crypto-vault';
import { LLM_PROVIDER_PRESETS, LlmClient, LlmProviderId } from '@/lib/llm-client';
import { requireValidLicense } from '@/lib/license/guard';
import { assertSafeOutboundUrl } from '@/lib/outbound-url';

export const dynamic = 'force-dynamic';

function normalizeUrlForCompare(raw: string | null | undefined): string {
  return String(raw || '').trim().replace(/\/+$/, '');
}

export async function POST(req: NextRequest) {
  try {
    const lic = await requireValidLicense();
    if (!lic.valid) return lic.response;

    const body = await req.json().catch(() => ({}));
    const sys = await prisma.systemSetting.findUnique({ where: { id: 'default' } }).catch(() => null);

    const provider = (body.llmProvider || sys?.llmProvider || 'openai') as LlmProviderId;
    const preset = LLM_PROVIDER_PRESETS[provider] || LLM_PROVIDER_PRESETS.openai;
    const model = String(body.llmModel || sys?.llmModel || '').trim();

    const bodyBaseUrl =
      body.llmBaseUrl !== undefined && body.llmBaseUrl !== null
        ? String(body.llmBaseUrl).trim()
        : '';
    const savedBaseUrl = String(sys?.llmBaseUrl || '').trim();
    const presetBaseUrl = String(preset?.baseUrl || '').trim();

    const normalizedBodyBaseUrl = normalizeUrlForCompare(bodyBaseUrl);
    const normalizedSavedBaseUrl = normalizeUrlForCompare(savedBaseUrl);
    const normalizedPresetBaseUrl = normalizeUrlForCompare(presetBaseUrl);

    const isBaseUrlOverridden =
      Boolean(normalizedBodyBaseUrl) &&
      normalizedBodyBaseUrl !== normalizedSavedBaseUrl &&
      (!normalizedPresetBaseUrl || normalizedBodyBaseUrl !== normalizedPresetBaseUrl);

    const hasExplicitNewApiKey = Boolean(
      typeof body.llmApiKey === 'string' &&
        body.llmApiKey.trim() &&
        !isMaskedPlaceholder(body.llmApiKey)
    );

    if (isBaseUrlOverridden && !hasExplicitNewApiKey && (preset.requiresApiKey || Boolean(sys?.llmApiKey))) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Cannot reuse the stored API key with a different Base URL. Provide a new API key or save the Base URL first.',
        },
        { status: 400 }
      );
    }

    const baseUrl = String(body.llmBaseUrl ?? sys?.llmBaseUrl ?? '').trim();
    const effectiveUrlToValidate = baseUrl || presetBaseUrl;
    if (effectiveUrlToValidate) {
      await assertSafeOutboundUrl(effectiveUrlToValidate, {
        allowLoopbackHttp: provider === 'ollama',
        label: 'LLM Base URL',
      });
    }

    let apiKey = '';
    if (hasExplicitNewApiKey) {
      apiKey = String(body.llmApiKey).trim();
    } else if (!isBaseUrlOverridden) {
      apiKey = decryptSecret(sys?.llmApiKey);
    }

    const result = await LlmClient.complete(
      {
        provider,
        apiKey,
        model,
        baseUrl,
        temperature: 0,
        maxTokens: 16,
        timeoutMs: 12000,
      },
      'You are a connectivity check. Reply with exactly: OK',
      [{ role: 'user', content: 'Ping' }]
    );

    return NextResponse.json({
      success: true,
      reply: result.text,
      latencyMs: result.latencyMs,
      provider: result.provider,
      model: result.model,
      tokens: result.inputTokens + result.outputTokens,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Connection test failed' },
      { status: 400 }
    );
  }
}
