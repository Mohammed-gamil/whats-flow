import axios from 'axios';
import { getKv } from '@/lib/redis';
import { getEffectiveEntitlements } from '@/lib/license/entitlements';

export interface AutoReactRule {
  id: string;
  keyword: string; // Supports comma-separated synonyms, e.g. "thanks, شكرا, تسلم"
  emoji: string; // Single emoji or short sequence (max 32 chars per OpenWA DTO)
  enabled: boolean;
}

export interface AutoReactConfig {
  enabled: boolean;
  rules: AutoReactRule[];
}

const KV_KEY = 'wa:settings:auto-react';

export const DEFAULT_AUTO_REACT_CONFIG: AutoReactConfig = {
  enabled: false,
  rules: [
    { id: 'r_thanks', keyword: 'thanks, thank you, شكرا, تسلم, يعطيك العافيه', emoji: '🙏', enabled: true },
    { id: 'r_interested', keyword: 'interested, details, مهتم, التفاصيل, سعر, price', emoji: '🔥', enabled: true },
    { id: 'r_ok', keyword: 'ok, okay, تمام, ماشي, حاضر, agreed', emoji: '👍', enabled: true },
    { id: 'r_love', keyword: 'awesome, great, ممتاز, رائع, حلو', emoji: '❤️', enabled: true },
  ],
};

export function normalizeReactionText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function getAutoReactConfig(): Promise<AutoReactConfig> {
  try {
    const kv = await getKv();
    const raw = await kv.get(KV_KEY);
    if (!raw) return DEFAULT_AUTO_REACT_CONFIG;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_AUTO_REACT_CONFIG;
    return {
      enabled: Boolean(parsed.enabled),
      rules: Array.isArray(parsed.rules)
        ? parsed.rules
            .filter((r: any) => r && typeof r.keyword === 'string' && typeof r.emoji === 'string')
            .map((r: any, idx: number) => ({
              id: String(r.id || `rule_${idx}`),
              keyword: String(r.keyword).trim(),
              emoji: String(r.emoji).trim().slice(0, 32),
              enabled: r.enabled !== false,
            }))
        : DEFAULT_AUTO_REACT_CONFIG.rules,
    };
  } catch {
    return DEFAULT_AUTO_REACT_CONFIG;
  }
}

export async function saveAutoReactConfig(config: AutoReactConfig): Promise<AutoReactConfig> {
  const clean: AutoReactConfig = {
    enabled: Boolean(config.enabled),
    rules: (Array.isArray(config.rules) ? config.rules : [])
      .map((r, idx) => ({
        id: String(r.id || `rule_${Date.now()}_${idx}`),
        keyword: String(r.keyword || '').trim().slice(0, 200),
        emoji: String(r.emoji || '').trim().slice(0, 32),
        enabled: r.enabled !== false,
      }))
      .filter((r) => r.keyword.length > 0 && r.emoji.length > 0),
  };
  const kv = await getKv();
  await kv.set(KV_KEY, JSON.stringify(clean));
  return clean;
}

/**
 * Matches the first enabled rule whose keyword (or comma-separated synonym)
 * appears in the message body. Returns the emoji or null.
 */
export function matchAutoReactEmoji(body: string, config: AutoReactConfig): string | null {
  if (!config?.enabled || !body || !Array.isArray(config.rules)) return null;
  const normalizedBody = normalizeReactionText(body);
  if (!normalizedBody) return null;

  for (const rule of config.rules) {
    if (!rule.enabled || !rule.emoji) continue;
    const synonyms = String(rule.keyword || '')
      .split(/[,\n]+/)
      .map((s) => normalizeReactionText(s))
      .filter(Boolean);

    for (const kw of synonyms) {
      if (normalizedBody.includes(kw)) {
        return rule.emoji;
      }
    }
  }
  return null;
}

/**
 * Best-effort: checks keyword auto-react rules and sends a WhatsApp emoji reaction
 * via OpenWA's POST /api/sessions/:sessionUuid/messages/react endpoint.
 */
export async function sendAutoReactionIfMatched(input: {
  sessionUuid: string;
  chatId: string;
  messageId: string;
  body: string;
  gatewayUrl: string;
  headers: Record<string, string>;
}): Promise<{ reacted: boolean; emoji?: string }> {
  if (!input.sessionUuid || !input.chatId || !input.messageId || !input.body) {
    return { reacted: false };
  }
  try {
    if (getEffectiveEntitlements().entitlements.allowAutoReact === false) {
      return { reacted: false };
    }
    const config = await getAutoReactConfig();
    const emoji = matchAutoReactEmoji(input.body, config);
    if (!emoji) return { reacted: false };

    const base = input.gatewayUrl.replace(/\/+$/, '');
    const apiBase = base.endsWith('/api') ? base : `${base}/api`;
    await axios.post(
      `${apiBase}/sessions/${encodeURIComponent(input.sessionUuid)}/messages/react`,
      {
        chatId: input.chatId,
        messageId: input.messageId,
        emoji,
      },
      { headers: input.headers, timeout: 4000 }
    );
    return { reacted: true, emoji };
  } catch (err: any) {
    console.warn('[AutoReact] Failed to send reaction:', err?.response?.data?.message || err?.message || err);
    return { reacted: false };
  }
}
