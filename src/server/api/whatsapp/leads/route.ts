import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { syncChatsFromGateway } from '@/services/openwa-sync-service';
import {
  fetchAndStoreMessageReceipt,
  getLeadReceiptsMap,
  ReceiptStatus,
} from '@/lib/receipt-store';
import { WhatsAppService } from '@/services/whatsapp-service';
import { getEffectiveEntitlements } from '@/lib/license/entitlements';
import {
  DEFAULT_OPT_OUT_KEYWORDS,
  getBestTimeToSendInsights,
  queryLeads,
  setLeadDnc,
} from '@/lib/lead-profile-store';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    // Keep My Leads response status in sync with OpenWA (throttled to every 12s)
    await syncChatsFromGateway({ force: sp.get('sync') === '1' }).catch(() => null);
    const campaignId = sp.get('campaignId') || undefined;
    const variationId = sp.get('variationId') || undefined;
    const responseStatus = (sp.get('responseStatus') as 'all' | 'responded' | 'no_response') || 'all';
    const receiptFilter = (sp.get('receiptStatus') || 'all').toLowerCase();
    const syncReceipts = sp.get('syncReceipts') === '1';
    const replySpeedClass = (sp.get('replySpeedClass') as 'all' | 'fast' | 'normal' | 'slow') || 'all';
    const dncFilter = (sp.get('dncFilter') as 'all' | 'only' | 'exclude') || 'all';
    const olderRaw = sp.get('lastSentOlderThanDays');
    const withinRaw = sp.get('lastSentWithinDays');
    const lastSentOlderThanDays = olderRaw ? Number(olderRaw) : undefined;
    const lastSentWithinDays = withinRaw ? Number(withinRaw) : undefined;
    const search = sp.get('search') || undefined;
    const limit = sp.get('limit') ? Number(sp.get('limit')) : 200;
    const offset = sp.get('offset') ? Number(sp.get('offset')) : 0;

    const ent = getEffectiveEntitlements().entitlements;
    const radarLocked = ent.allowIntentRadar === 'teaser' || ent.allowIntentRadar === false;

    const [result, bestTimeToSend, setting] = await Promise.all([
      queryLeads({
        campaignId,
        variationId,
        responseStatus,
        replySpeedClass,
        dncFilter,
        lastSentOlderThanDays: Number.isFinite(lastSentOlderThanDays) ? lastSentOlderThanDays : undefined,
        lastSentWithinDays: Number.isFinite(lastSentWithinDays) ? lastSentWithinDays : undefined,
        search,
        limit,
        offset,
      }),
      getBestTimeToSendInsights(),
      prisma.systemSetting
        .findUnique({ where: { id: 'default' }, select: { dncOptOutKeywords: true } })
        .catch(() => null),
    ]);

    if (radarLocked) {
      return NextResponse.json({
        success: true,
        locked: true,
        reason: 'TRIAL_FEATURE_LOCKED',
        upgradeRequired: true,
        leads: [],
        total: result.total,
        organicCount: result.organicCount,
        statusCounts: result.statusCounts,
        campaigns: [],
        variations: [],
        bestTimeToSend: null,
        dncOptOutKeywords: setting?.dncOptOutKeywords || DEFAULT_OPT_OUT_KEYWORDS,
      });
    }

    const allowReceipts = ent.allowReadReceipts !== false;
    const phones = result.leads.map((l: any) => String(l.phone || ''));
    let receiptsMap = allowReceipts ? await getLeadReceiptsMap(phones) : {};

    // Optional live receipt refresh for up to 20 recent non-responded leads with known messageId
    if (syncReceipts && allowReceipts) {
      try {
        const waSettings = await WhatsAppService.getSettings();
        const base = WhatsAppService.getEffectiveGatewayUrl(waSettings.gatewayUrl);
        const apiKey = WhatsAppService.getOpenWaApiKey(waSettings.apiKey);
        const headers = WhatsAppService.getHeaders(apiKey);
        const targets = result.leads
          .filter((l: any) => {
            const r = receiptsMap[l.phone];
            return (
              l.responseStatus !== 'responded' &&
              r?.messageId &&
              r?.sessionId &&
              r.status !== 'read'
            );
          })
          .slice(0, 20);
        await Promise.all(
          targets.map((l: any) => {
            const r = receiptsMap[l.phone];
            const digits = String(l.phone || '').replace(/[^\d]/g, '');
            return fetchAndStoreMessageReceipt({
              base,
              headers,
              sessionUuid: r.sessionId!,
              chatId: `${digits}@c.us`,
              messageId: r.messageId!,
              phone: l.phone,
            });
          })
        );
        receiptsMap = await getLeadReceiptsMap(phones);
      } catch {
        // best-effort receipt refresh
      }
    }

    let enrichedLeads = result.leads.map((l: any) => ({
      ...l,
      receiptStatus: (receiptsMap[l.phone]?.status as ReceiptStatus) || null,
    }));

    if (receiptFilter === 'read_no_reply') {
      enrichedLeads = enrichedLeads.filter(
        (l: any) => l.receiptStatus === 'read' && l.responseStatus !== 'responded'
      );
    } else if (receiptFilter === 'read' || receiptFilter === 'delivered' || receiptFilter === 'sent') {
      enrichedLeads = enrichedLeads.filter((l: any) => l.receiptStatus === receiptFilter);
    }

    return NextResponse.json({
      success: true,
      locked: false,
      ...result,
      leads: enrichedLeads,
      bestTimeToSend,
      dncOptOutKeywords: setting?.dncOptOutKeywords || DEFAULT_OPT_OUT_KEYWORDS,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load leads' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || '');

    if (action === 'toggle-dnc') {
      const target = String(body.phone || body.leadId || '').trim();
      if (!target) {
        return NextResponse.json({ success: false, error: 'phone or leadId is required' }, { status: 400 });
      }
      const isDnc = Boolean(body.isDnc);
      const reason = String(body.reason || 'manual').slice(0, 120);
      const updated = await setLeadDnc(target, isDnc, reason, 'manual', body.defaultCountryCode || '20');
      return NextResponse.json({ success: true, ...updated });
    }

    if (action === 'update-keywords') {
      const keywords = String(body.dncOptOutKeywords || '').trim();
      await prisma.systemSetting.upsert({
        where: { id: 'default' },
        update: { dncOptOutKeywords: keywords || DEFAULT_OPT_OUT_KEYWORDS },
        create: { id: 'default', dncOptOutKeywords: keywords || DEFAULT_OPT_OUT_KEYWORDS },
      });
      return NextResponse.json({
        success: true,
        dncOptOutKeywords: keywords || DEFAULT_OPT_OUT_KEYWORDS,
      });
    }

    return NextResponse.json({ success: false, error: 'Unsupported action' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to update lead settings' },
      { status: 500 }
    );
  }
}
