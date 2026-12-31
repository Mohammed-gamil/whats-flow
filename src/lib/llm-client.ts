import axios from 'axios';
import { assertSafeOutboundUrl } from '@/lib/outbound-url';

export type LlmProviderId =
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'groq'
  | 'deepseek'
  | 'openrouter'
  | 'ollama'
  | 'custom';

export interface ProviderPreset {
  id: LlmProviderId;
  label: string;
  defaultModel: string;
  models: string[];
  baseUrl: string;
  requiresApiKey: boolean;
  apiKeyPlaceholder: string;
}

export const LLM_PROVIDER_PRESETS: Record<LlmProviderId, ProviderPreset> = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4o'],
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-proj-...',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresApiKey: true,
    apiKeyPlaceholder: 'AIzaSy...',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic Claude',
    defaultModel: 'claude-3-5-haiku-latest',
    models: ['claude-3-5-haiku-latest', 'claude-sonnet-4-20250514', 'claude-3-5-sonnet-latest'],
    baseUrl: 'https://api.anthropic.com/v1/messages',
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-ant-...',
  },
  groq: {
    id: 'groq',
    label: 'Groq (Ultra Fast)',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen-qwq-32b'],
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    requiresApiKey: true,
    apiKeyPlaceholder: 'gsk_...',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek (Ultra Low Cost)',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    baseUrl: 'https://api.deepseek.com/v1/chat/completions',
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-...',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (All Models)',
    defaultModel: 'openai/gpt-4o-mini',
    models: ['openai/gpt-4o-mini', 'google/gemini-2.5-flash', 'anthropic/claude-3.5-haiku', 'deepseek/deepseek-chat'],
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-or-v1-...',
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (Local / Free)',
    defaultModel: 'llama3.2',
    models: ['llama3.2', 'qwen2.5', 'mistral', 'gemma2'],
    baseUrl: 'http://localhost:11434/v1/chat/completions',
    requiresApiKey: false,
    apiKeyPlaceholder: 'Optional (local)',
  },
  custom: {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini'],
    baseUrl: '',
    requiresApiKey: true,
    apiKeyPlaceholder: 'Bearer token...',
  },
};

export interface LlmMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface LlmConfig {
  provider: LlmProviderId;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LlmCompletionResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  latencyMs: number;
  provider: string;
  model: string;
}

function isRetryableError(err: any): boolean {
  const status = err?.response?.status;
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  const code = err?.code;
  return code === 'ECONNABORTED' || code === 'ETIMEDOUT' || code === 'ECONNRESET';
}

function normalizeEndpointUrl(rawBase: string | undefined, defaultUrl: string): string {
  const base = (rawBase || '').trim() || defaultUrl;
  if (!base) return defaultUrl;
  if (base.endsWith('/chat/completions')) return base;
  if (base.endsWith('/v1')) return `${base}/chat/completions`;
  if (base === defaultUrl) return base;
  // If user entered a bare host like https://api.example.com/v1/
  const stripped = base.replace(/\/+$/, '');
  return stripped.endsWith('/chat/completions') ? stripped : `${stripped}/chat/completions`;
}

async function callSingleProvider(
  cfg: LlmConfig,
  systemPrompt: string,
  messages: LlmMessage[]
): Promise<LlmCompletionResult> {
  const provider = (cfg.provider || 'openai') as LlmProviderId;
  const preset = LLM_PROVIDER_PRESETS[provider] || LLM_PROVIDER_PRESETS.openai;
  const model = (cfg.model || '').trim() || preset.defaultModel;
  const temperature = cfg.temperature ?? 0.4;
  const maxTokens = cfg.maxTokens ?? 250;
  const timeout = cfg.timeoutMs ?? 15000;
  const startedAt = Date.now();

  if (preset.requiresApiKey && !cfg.apiKey?.trim()) {
    throw new Error(`Missing API key for ${preset.label}`);
  }

  const allowLoopbackHttp = provider === 'ollama';

  // 1. Google Gemini Native API (uses system_instruction for optimal caching/separation)
  if (provider === 'gemini') {
    const base = (cfg.baseUrl || preset.baseUrl).replace(/\/+$/, '');
    const safeUrl = await assertSafeOutboundUrl(
      `${base}/models/${encodeURIComponent(model)}:generateContent`,
      { allowLoopbackHttp, label: 'LLM Base URL' }
    );
    const url = `${safeUrl.href}?key=${encodeURIComponent(cfg.apiKey.trim())}`;
    const contents = messages
      .filter((m) => m.role !== 'system' && m.content.trim())
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const res = await axios.post(
      url,
      {
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
        },
      },
      {
        headers: { 'Content-Type': 'application/json' },
        timeout,
        maxRedirects: 0,
        httpAgent: safeUrl.httpAgent,
        httpsAgent: safeUrl.httpsAgent,
      }
    );

    const text = res.data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
    const usage = res.data?.usageMetadata || {};
    return {
      text,
      inputTokens: Number(usage.promptTokenCount || 0),
      outputTokens: Number(usage.candidatesTokenCount || 0),
      cachedTokens: Number(usage.cachedContentTokenCount || 0),
      latencyMs: Date.now() - startedAt,
      provider,
      model,
    };
  }

  // 2. Anthropic Messages API (with ephemeral prompt caching on system block)
  if (provider === 'anthropic') {
    const rawUrl = (cfg.baseUrl || preset.baseUrl).trim();
    const safeUrl = await assertSafeOutboundUrl(rawUrl, {
      allowLoopbackHttp,
      label: 'LLM Base URL',
    });
    const cleanMsgs = messages
      .filter((m) => m.role !== 'system' && m.content.trim())
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      }));

    const res = await axios.post(
      safeUrl.href,
      {
        model,
        max_tokens: maxTokens,
        temperature,
        system: [
          {
            type: 'text',
            text: systemPrompt,
            cache_control: { type: 'ephemeral' },
          },
        ],
        messages: cleanMsgs,
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.apiKey.trim(),
          'anthropic-version': '2023-06-01',
        },
        timeout,
        maxRedirects: 0,
        httpAgent: safeUrl.httpAgent,
        httpsAgent: safeUrl.httpsAgent,
      }
    );

    const text = res.data?.content?.[0]?.text?.trim() || '';
    const usage = res.data?.usage || {};
    return {
      text,
      inputTokens: Number(usage.input_tokens || 0),
      outputTokens: Number(usage.output_tokens || 0),
      cachedTokens: Number(usage.cache_read_input_tokens || 0),
      latencyMs: Date.now() - startedAt,
      provider,
      model,
    };
  }

  // 3. OpenAI-compatible APIs (OpenAI, Groq, DeepSeek, OpenRouter, Ollama, Custom)
  const endpoint =
    provider === 'custom'
      ? normalizeEndpointUrl(cfg.baseUrl, '')
      : normalizeEndpointUrl(cfg.baseUrl, preset.baseUrl);

  if (!endpoint) {
    throw new Error('Custom provider requires a Base URL.');
  }

  const safeEndpoint = await assertSafeOutboundUrl(endpoint, {
    allowLoopbackHttp,
    label: 'LLM Base URL',
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.apiKey?.trim()) {
    headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
  }
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://whatsapp-ai-agent.local';
    headers['X-Title'] = 'WhatsApp AI Sales Agent';
  }

  const payloadMessages = [
    { role: 'system', content: systemPrompt },
    ...messages.filter((m) => m.role !== 'system' && m.content.trim()),
  ];

  const res = await axios.post(
    safeEndpoint.href,
    {
      model,
      messages: payloadMessages,
      temperature,
      max_tokens: maxTokens,
    },
    {
      headers,
      timeout,
      maxRedirects: 0,
      httpAgent: safeEndpoint.httpAgent,
      httpsAgent: safeEndpoint.httpsAgent,
    }
  );

  const text = res.data?.choices?.[0]?.message?.content?.trim() || '';
  const usage = res.data?.usage || {};
  return {
    text,
    inputTokens: Number(usage.prompt_tokens || 0),
    outputTokens: Number(usage.completion_tokens || 0),
    cachedTokens: Number(usage.prompt_tokens_details?.cached_tokens || 0),
    latencyMs: Date.now() - startedAt,
    provider,
    model,
  };
}

export class LlmClient {
  static async complete(
    primary: LlmConfig,
    systemPrompt: string,
    messages: LlmMessage[],
    fallback?: LlmConfig | null
  ): Promise<LlmCompletionResult> {
    let lastError: any;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await callSingleProvider(primary, systemPrompt, messages);
        if (result.text) return result;
        throw new Error('Empty response returned by LLM provider.');
      } catch (err: any) {
        lastError = err;
        if (attempt === 0 && isRetryableError(err)) {
          await new Promise((r) => setTimeout(r, 650));
          continue;
        }
        break;
      }
    }

    if (fallback && fallback.provider && (fallback.apiKey || fallback.provider === 'ollama')) {
      try {
        return await callSingleProvider(fallback, systemPrompt, messages);
      } catch (fallbackErr: any) {
        lastError = fallbackErr;
      }
    }

    const detail =
      lastError?.response?.data?.error?.message ||
      lastError?.response?.data?.message ||
      lastError?.message ||
      'LLM request failed';
    throw new Error(detail);
  }
}
