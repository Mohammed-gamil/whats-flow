import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { requireValidLicense } from '@/lib/license/guard';
import { getEffectiveEntitlements } from '@/lib/license/entitlements';
import { formatWhatsAppPhone } from '@/lib/phone-formatter';
import { WhatsAppService } from '@/services/whatsapp-service';
import { filterOutDnc } from '@/lib/dnc-store';
import { trackEvent } from '@/lib/telemetry';

export const dynamic = 'force-dynamic';

const CONNECTED_STATUSES = new Set(['ready', 'working', 'connected', 'authenticated']);
const BATCH_SIZE = 3;
const BATCH_DELAY_MS = 200;
const MAX_PHONES_PER_CHECK = 500;

function isSessionConnected(session: any): boolean {
  const status = String(session?.status || '').toLowerCase();
  return CONNECTED_STATUSES.has(status);
}

async function resolveGatewayConfig(): Promise<{
  targetUrl: string;
  headers: Record<string, string>;
}> {
  let rawUrl = process.env.OPENWA_GATEWAY_URL || process.env.OPENWA_URL || '';
  if (!rawUrl) {
    try {
      const settings = await WhatsAppService.getSettings();
      if (settings?.gatewayUrl) rawUrl = settings.gatewayUrl;
    } catch {
      // ignore settings fallback error
    }
  }
  if (!rawUrl) rawUrl = 'http://localhost:2785';

  let targetUrl = rawUrl.trim().replace(/\/+$/, '');
  if (!targetUrl.endsWith('/api')) {
    targetUrl = `${targetUrl}/api`;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const key = WhatsAppService.getOpenWaApiKey();
  if (key) {
    headers['X-API-Key'] = key;
    headers['Authorization'] = `Bearer ${key}`;
  }

  return { targetUrl, headers };
}

export interface NumberCheckResultItem {
  rawPhone: string;
  normalizedPhone: string;
  exists: boolean | null;
  whatsappId: string | null;
  isDnc: boolean;
  error?: string;
}

export async function POST(req: NextRequest) {
  try {
    const lic = await requireValidLicense();
    if (!lic.valid) return lic.response;

    const body = await req.json().catch(() => ({}));
    const phones: string[] = Array.isArray(body.phones)
      ? body.phones.map((p: unknown) => String(p ?? '').trim())
      : [];
    const requestedSessionId = body.sessionId ? String(body.sessionId).trim() : undefined;
    const defaultCountryCode = String(body.defaultCountryCode || '20');

    if (phones.length === 0) {
      return NextResponse.json(
        { success: false, error: 'phones array is required and must not be empty.' },
        { status: 400 }
      );
    }

    const ent = getEffectiveEntitlements().entitlements;
    const trialLimit = typeof ent.maxNumberCheckLimit === 'number' && ent.maxNumberCheckLimit > 0
      ? ent.maxNumberCheckLimit
      : null;
    if (trialLimit !== null && phones.length > trialLimit) {
      return NextResponse.json(
        {
          success: false,
          limitReached: true,
          maxAllowed: trialLimit,
          upgradeRequired: true,
          error: `Trial limit reached (${trialLimit} numbers). Upgrade to verify full lists.`,
        },
        { status: 403 }
      );
    }

    if (phones.length > MAX_PHONES_PER_CHECK) {
      return NextResponse.json(
        {
          success: false,
          error: `Maximum ${MAX_PHONES_PER_CHECK} numbers can be verified per request (received ${phones.length}).`,
        },
        { status: 400 }
      );
    }

    const { targetUrl, headers } = await resolveGatewayConfig();

    const listRes = await axios
      .get(`${targetUrl}/sessions`, { headers, timeout: 10000 })
      .catch(() => null);

    const sessions = Array.isArray(listRes?.data) ? listRes.data : [];
    let activeSession: any = null;

    if (requestedSessionId) {
      activeSession = sessions.find(
        (s: any) => s.id === requestedSessionId || s.name === requestedSessionId
      );
      if (!activeSession || !isSessionConnected(activeSession)) {
        return NextResponse.json(
          {
            success: false,
            error: `Selected WhatsApp session "${requestedSessionId}" is not connected (status: ${activeSession?.status || 'not found'}).`,
          },
          { status: 400 }
        );
      }
    } else {
      activeSession = sessions.find((s: any) => isSessionConnected(s));
      if (!activeSession) {
        return NextResponse.json(
          {
            success: false,
            error: 'No connected WhatsApp session found on Gateway. Please connect a session first.',
          },
          { status: 400 }
        );
      }
    }

    const activeSessionId = String(activeSession.id);
    const { blocked } = await filterOutDnc(phones, defaultCountryCode);
    const blockedRawSet = new Set(blocked);

    const normalizedList = phones.map((raw) => ({
      rawPhone: raw,
      normalizedPhone: formatWhatsAppPhone(raw, defaultCountryCode),
      isDnc: blockedRawSet.has(raw),
    }));

    // Deduplicate valid digits before querying WhatsApp to minimize outbound lookups
    const uniqueDigits = Array.from(
      new Set(
        normalizedList
          .map((item) => item.normalizedPhone)
          .filter((digits) => digits && digits.length >= 6)
      )
    );

    const lookupCache = new Map<
      string,
      { exists: boolean | null; whatsappId: string | null; error?: string }
    >();

    for (let i = 0; i < uniqueDigits.length; i += BATCH_SIZE) {
      const batch = uniqueDigits.slice(i, i + BATCH_SIZE);
      await Promise.all(
        batch.map(async (digits) => {
          try {
            const checkRes = await axios.get(
              `${targetUrl}/sessions/${encodeURIComponent(activeSessionId)}/contacts/check/${encodeURIComponent(digits)}`,
              { headers, timeout: 15000 }
            );
            const data = checkRes.data || {};
            lookupCache.set(digits, {
              exists: typeof data.exists === 'boolean' ? data.exists : Boolean(data.whatsappId),
              whatsappId: data.whatsappId || null,
            });
          } catch (err: any) {
            const msg =
              err.response?.data?.message ||
              err.response?.data?.error ||
              err.message ||
              'Check failed';
            lookupCache.set(digits, {
              exists: null,
              whatsappId: null,
              error: String(msg),
            });
          }
        })
      );

      if (i + BATCH_SIZE < uniqueDigits.length) {
        await new Promise((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
      }
    }

    const results: NumberCheckResultItem[] = normalizedList.map((item) => {
      if (!item.normalizedPhone || item.normalizedPhone.length < 6) {
        return {
          rawPhone: item.rawPhone,
          normalizedPhone: item.normalizedPhone,
          exists: false,
          whatsappId: null,
          isDnc: item.isDnc,
          error: 'Invalid phone number format',
        };
      }
      const cached = lookupCache.get(item.normalizedPhone);
      return {
        rawPhone: item.rawPhone,
        normalizedPhone: item.normalizedPhone,
        exists: cached ? cached.exists : null,
        whatsappId: cached ? cached.whatsappId : null,
        isDnc: item.isDnc,
        error: cached?.error,
      };
    });

    const validCount = results.filter((r) => r.exists === true).length;
    const invalidCount = results.filter((r) => r.exists === false).length;
    const unknownCount = results.filter((r) => r.exists === null).length;
    const dncCount = results.filter((r) => r.isDnc).length;
    void trackEvent('number_check', { total: results.length, invalid: invalidCount });

    return NextResponse.json({
      success: true,
      sessionId: activeSessionId,
      summary: {
        total: results.length,
        validCount,
        invalidCount,
        unknownCount,
        dncCount,
      },
      results,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Number verification failed' },
      { status: 500 }
    );
  }
}
