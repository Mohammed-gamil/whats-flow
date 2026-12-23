import { prisma } from '@/lib/prisma';
import { addToDnc, normalizeDncPhone, removeFromDnc } from '@/lib/dnc-store';

export const DEFAULT_OPT_OUT_KEYWORDS =
  'stop,unsubscribe,cancel,opt out,remove me,وقف,ايقاف,إيقاف,لا ترسل,ماترسلش,غير مهتم,بلوك,حظر';

export type ReplySpeedClass = 'fast' | 'normal' | 'slow';

export function classifyReplySpeed(delaySec: number): ReplySpeedClass {
  if (delaySec <= 900) return 'fast'; // <= 15 minutes
  if (delaySec <= 14400) return 'normal'; // <= 4 hours
  return 'slow';
}

export function normalizeOptOutText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchAutoDncKeyword(
  replyBody: string,
  keywordsCsv: string = DEFAULT_OPT_OUT_KEYWORDS
): string | null {
  const normalizedBody = normalizeOptOutText(replyBody);
  if (!normalizedBody) return null;

  const rawKeywords = String(keywordsCsv || DEFAULT_OPT_OUT_KEYWORDS)
    .split(/[,\n]+/)
    .map((k) => k.trim())
    .filter(Boolean);

  for (const kw of rawKeywords) {
    const normKw = normalizeOptOutText(kw);
    if (!normKw) continue;

    // Escape regex special chars
    const escaped = normKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isAsciiOnly = /^[\x00-\x7F]+$/.test(normKw);
    if (isAsciiOnly) {
      const re = new RegExp(`\\b${escaped}\\b`, 'i');
      if (re.test(normalizedBody)) return kw;
    } else {
      // Arabic / Unicode boundary check
      const re = new RegExp(`(^|[\\s.,!?؟،؛:"'()\\[\\]{}])${escaped}($|[\\s.,!?؟،؛:"'()\\[\\]{}])`, 'i');
      if (re.test(normalizedBody)) return kw;
    }
  }
  return null;
}

function safeParseVars(raw?: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (k === '__id') continue;
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          out[k] = String(v);
        }
      }
      return out;
    }
  } catch {
    // ignore malformed json
  }
  return {};
}

function extractDisplayName(vars: Record<string, string>): string | null {
  const priorityKeys = ['name', 'full_name', 'fullname', 'contact_name', 'client', 'agency name', 'agency', 'company', 'business'];
  const entries = Object.entries(vars);
  for (const target of priorityKeys) {
    const found = entries.find(([k]) => k.trim().toLowerCase() === target);
    if (found && found[1].trim()) return found[1].trim();
  }
  return null;
}

async function findLeadByPhoneCandidates(phoneOrJid: string, defaultCountryCode: string = '20') {
  const normalized = normalizeDncPhone(phoneOrJid, defaultCountryCode);
  const rawDigits = String(phoneOrJid || '').split('@')[0].replace(/[^\d]/g, '');
  const candidates = Array.from(new Set([normalized, rawDigits].filter(Boolean)));
  if (candidates.length === 0) return null;

  const exact = await prisma.outreachLead?.findFirst({
    where: { phone: { in: candidates } },
  });
  if (exact) return exact;

  const tail = (normalized || rawDigits).slice(-8);
  if (tail.length < 6) return null;

  const partials = await prisma.outreachLead?.findMany({
    where: { phone: { endsWith: tail } },
    take: 5,
  });
  return partials && partials.length > 0 ? partials[0] : null;
}

export interface RecordCampaignSendInput {
  campaignId: string;
  campaignName: string;
  phone: string;
  variables?: Record<string, string>;
  variationId: string;
  variationTitle: string;
  resolvedMessage: string;
  waMessageId?: string;
  status?: 'sent' | 'failed';
  defaultCountryCode?: string;
  sentAt?: Date;
}

/**
 * Records a campaign send to the persistent per-number lead profile and campaign send log.
 */
export async function recordCampaignSend(input: RecordCampaignSendInput): Promise<void> {
  const cc = input.defaultCountryCode || '20';
  const normalizedPhone = normalizeDncPhone(input.phone, cc);
  if (!normalizedPhone || normalizedPhone.length < 5) return;

  const sentAt = input.sentAt || new Date();
  const cleanVars: Record<string, string> = {};
  if (input.variables && typeof input.variables === 'object') {
    for (const [k, v] of Object.entries(input.variables)) {
      if (k === '__id') continue;
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        cleanVars[k] = String(v);
      }
    }
  }

  try {
    const existing = await prisma.outreachLead?.findUnique({
      where: { phone: normalizedPhone },
    });

    const mergedVars = {
      ...safeParseVars(existing?.variablesJson),
      ...cleanVars,
    };
    const displayName = extractDisplayName(mergedVars) || existing?.displayName || null;
    const isSent = (input.status || 'sent') === 'sent';

    const lead = await prisma.outreachLead?.upsert({
      where: { phone: normalizedPhone },
      update: {
        displayName,
        variablesJson: JSON.stringify(mergedVars),
        ...(isSent
          ? {
              lastSentAt: sentAt,
              lastCampaignId: input.campaignId,
              lastCampaignName: input.campaignName,
              lastVariationId: input.variationId,
              lastVariationTitle: input.variationTitle,
              lastMessageBody: input.resolvedMessage,
              totalSentCount: { increment: 1 },
            }
          : {}),
      },
      create: {
        phone: normalizedPhone,
        displayName,
        variablesJson: JSON.stringify(mergedVars),
        responseStatus: 'no_response',
        lastSentAt: isSent ? sentAt : null,
        lastCampaignId: input.campaignId,
        lastCampaignName: input.campaignName,
        lastVariationId: input.variationId,
        lastVariationTitle: input.variationTitle,
        lastMessageBody: input.resolvedMessage,
        totalSentCount: isSent ? 1 : 0,
      },
    });

    if (lead && prisma.campaignSendLog) {
      await prisma.campaignSendLog.create({
        data: {
          campaignId: input.campaignId,
          campaignName: input.campaignName,
          leadId: lead.id,
          phone: normalizedPhone,
          variationId: input.variationId,
          variationTitle: input.variationTitle,
          resolvedMessage: input.resolvedMessage,
          variablesJson: JSON.stringify(cleanVars),
          waMessageId: input.waMessageId || null,
          status: input.status || 'sent',
          sentAt,
        },
      });
    }
  } catch (err) {
    console.warn('[lead-profile-store] recordCampaignSend non-fatal error:', err);
  }
}

/**
 * Correlates an inbound WhatsApp reply to the lead profile and latest sent campaign log,
 * classifying reply speed and logging exact reply hour for insights & variation tracking.
 */
export async function recordInboundLeadReply(input: {
  phone: string;
  replyBody: string;
  repliedAt?: Date;
  defaultCountryCode?: string;
}): Promise<{ matched: boolean; replySpeedClass?: ReplySpeedClass; replyDelaySec?: number }> {
  try {
    const lead = await findLeadByPhoneCandidates(input.phone, input.defaultCountryCode || '20');
    if (!lead) return { matched: false };

    const repliedAt = input.repliedAt || new Date();
    const replyHour = repliedAt.getHours();

    const latestSend = await prisma.campaignSendLog?.findFirst({
      where: { leadId: lead.id, status: 'sent' },
      orderBy: { sentAt: 'desc' },
    });

    const baseSentAt = latestSend?.sentAt || lead.lastSentAt;
    const replyDelaySec = baseSentAt
      ? Math.max(0, Math.floor((repliedAt.getTime() - baseSentAt.getTime()) / 1000))
      : 0;
    const replySpeedClass = classifyReplySpeed(replyDelaySec);

    await prisma.outreachLead?.update({
      where: { id: lead.id },
      data: {
        responseStatus: 'responded',
        replySpeedClass,
        lastReplyDelaySec: replyDelaySec,
        lastRepliedAt: repliedAt,
        lastReplyHour: replyHour,
        totalReplyCount: { increment: 1 },
      },
    });

    if (latestSend && !latestSend.repliedAt) {
      await prisma.campaignSendLog?.update({
        where: { id: latestSend.id },
        data: {
          repliedAt,
          replyDelaySec,
          replyHour,
          replySnippet: String(input.replyBody || '').slice(0, 240),
        },
      });
    }

    return { matched: true, replySpeedClass, replyDelaySec };
  } catch (err) {
    console.warn('[lead-profile-store] recordInboundLeadReply non-fatal error:', err);
    return { matched: false };
  }
}

/**
 * Checks an inbound message against configurable opt-out keywords and automatically
 * flags both DncContact and OutreachLead if matched.
 */
export async function checkAndApplyAutoDnc(input: {
  phone: string;
  replyBody: string;
  defaultCountryCode?: string;
}): Promise<{ matched: boolean; keyword?: string }> {
  try {
    const cc = input.defaultCountryCode || '20';
    const setting = await prisma.systemSetting
      ?.findUnique({
        where: { id: 'default' },
        select: { dncOptOutKeywords: true },
      })
      .catch(() => null);

    const keyword = matchAutoDncKeyword(
      input.replyBody,
      setting?.dncOptOutKeywords || DEFAULT_OPT_OUT_KEYWORDS
    );
    if (!keyword) return { matched: false };

    const reason = `auto_keyword:${keyword}`;
    await addToDnc(input.phone, reason, 'auto_keyword', cc);

    const lead = await findLeadByPhoneCandidates(input.phone, cc);
    if (lead) {
      await prisma.outreachLead?.update({
        where: { id: lead.id },
        data: {
          isDnc: true,
          dncReason: reason,
          dncSource: 'auto_keyword',
          dncAt: new Date(),
        },
      });
    }

    return { matched: true, keyword };
  } catch (err) {
    console.warn('[lead-profile-store] checkAndApplyAutoDnc non-fatal error:', err);
    return { matched: false };
  }
}

/**
 * Toggles DNC status on both OutreachLead and DncContact cleanly.
 */
export async function setLeadDnc(
  phoneOrId: string,
  isDncFlag: boolean,
  reason: string = 'manual',
  source: string = 'manual',
  defaultCountryCode: string = '20'
): Promise<{ phone: string; isDnc: boolean }> {
  const lead = await prisma.outreachLead?.findFirst({
    where: {
      OR: [
        { id: phoneOrId },
        { phone: phoneOrId },
        { phone: normalizeDncPhone(phoneOrId, defaultCountryCode) },
      ],
    },
  });

  const targetPhone = lead?.phone || normalizeDncPhone(phoneOrId, defaultCountryCode);
  if (!targetPhone) {
    throw new Error('Valid phone number or lead ID is required.');
  }

  if (isDncFlag) {
    await addToDnc(targetPhone, reason, source, defaultCountryCode);
  } else {
    await removeFromDnc(targetPhone, defaultCountryCode);
  }

  if (lead) {
    await prisma.outreachLead?.update({
      where: { id: lead.id },
      data: {
        isDnc: isDncFlag,
        dncReason: isDncFlag ? reason : null,
        dncSource: isDncFlag ? source : null,
        dncAt: isDncFlag ? new Date() : null,
      },
    });
  }

  return { phone: targetPhone, isDnc: isDncFlag };
}

export interface LeadQueryFilters {
  campaignId?: string;
  responseStatus?: 'all' | 'responded' | 'no_response';
  replySpeedClass?: 'all' | 'fast' | 'normal' | 'slow';
  lastSentOlderThanDays?: number;
  lastSentWithinDays?: number;
  dncFilter?: 'all' | 'only' | 'exclude';
  search?: string;
  limit?: number;
  offset?: number;
}

export async function queryLeads(filters: LeadQueryFilters = {}) {
  const where: any = {};

  if (filters.campaignId && filters.campaignId !== 'all') {
    where.OR = [
      { lastCampaignId: filters.campaignId },
      { logs: { some: { campaignId: filters.campaignId } } },
    ];
  }
  if (filters.responseStatus && filters.responseStatus !== 'all') {
    where.responseStatus = filters.responseStatus;
  }
  if (filters.replySpeedClass && filters.replySpeedClass !== 'all') {
    where.replySpeedClass = filters.replySpeedClass;
  }
  if (filters.dncFilter === 'only') {
    where.isDnc = true;
  } else if (filters.dncFilter === 'exclude') {
    where.isDnc = false;
  }

  const nowMs = Date.now();
  if (typeof filters.lastSentOlderThanDays === 'number' && filters.lastSentOlderThanDays > 0) {
    where.lastSentAt = {
      ...(where.lastSentAt || {}),
      lte: new Date(nowMs - filters.lastSentOlderThanDays * 86_400_000),
    };
  }
  if (typeof filters.lastSentWithinDays === 'number' && filters.lastSentWithinDays > 0) {
    where.lastSentAt = {
      ...(where.lastSentAt || {}),
      gte: new Date(nowMs - filters.lastSentWithinDays * 86_400_000),
    };
  }

  if (filters.search && filters.search.trim()) {
    const q = filters.search.trim();
    const searchOr = [
      { phone: { contains: q } },
      { displayName: { contains: q } },
      { lastCampaignName: { contains: q } },
    ];
    if (where.OR) {
      where.AND = [{ OR: where.OR }, { OR: searchOr }];
      delete where.OR;
    } else {
      where.OR = searchOr;
    }
  }

  const limit = Math.min(Math.max(filters.limit || 200, 1), 1000);
  const offset = Math.max(filters.offset || 0, 0);

  const [leads, total, rawCampaigns] = await Promise.all([
    prisma.outreachLead.findMany({
      where,
      orderBy: [{ lastSentAt: 'desc' }, { updatedAt: 'desc' }],
      take: limit,
      skip: offset,
    }),
    prisma.outreachLead.count({ where }),
    prisma.campaignSendLog.findMany({
      distinct: ['campaignId'],
      select: { campaignId: true, campaignName: true, sentAt: true },
      orderBy: { sentAt: 'desc' },
      take: 100,
    }),
  ]);

  return {
    leads: leads.map((l) => ({
      ...l,
      variables: safeParseVars(l.variablesJson),
    })),
    total,
    campaigns: rawCampaigns.map((c) => ({
      campaignId: c.campaignId,
      campaignName: c.campaignName,
    })),
  };
}

export async function getLeadDetail(idOrPhone: string, defaultCountryCode: string = '20') {
  const normalized = normalizeDncPhone(idOrPhone, defaultCountryCode);
  const lead = await prisma.outreachLead.findFirst({
    where: {
      OR: [
        { id: idOrPhone },
        { phone: idOrPhone },
        ...(normalized ? [{ phone: normalized }] : []),
      ],
    },
    include: {
      logs: {
        orderBy: { sentAt: 'desc' },
        take: 100,
      },
    },
  });

  if (!lead) return null;

  return {
    ...lead,
    variables: safeParseVars(lead.variablesJson),
    logs: lead.logs.map((log) => ({
      ...log,
      variables: safeParseVars(log.variablesJson),
    })),
  };
}

export interface OverlapMatchItem {
  rawPhone: string;
  normalizedPhone: string;
  leadId: string;
  displayName: string | null;
  responseStatus: 'responded' | 'no_response';
  replySpeedClass: string | null;
  lastSentAt: string | null;
  daysSinceLastSent: number | null;
  lastCampaignId: string | null;
  lastCampaignName: string | null;
  isDnc: boolean;
  variables: Record<string, string>;
}

/**
 * Detects mutual numbers between a candidate campaign list and previously contacted leads.
 */
export async function checkCampaignOverlap(
  phones: string[],
  defaultCountryCode: string = '20'
): Promise<{
  totalChecked: number;
  overlapCount: number;
  matches: OverlapMatchItem[];
}> {
  if (!Array.isArray(phones) || phones.length === 0) {
    return { totalChecked: 0, overlapCount: 0, matches: [] };
  }

  const pairs = phones.map((raw) => {
    const normalized = normalizeDncPhone(raw, defaultCountryCode);
    const digits = String(raw || '').split('@')[0].replace(/[^\d]/g, '');
    return { raw, normalized: normalized || digits, digits };
  });

  const lookupKeys = Array.from(
    new Set(pairs.flatMap((p) => [p.normalized, p.digits]).filter(Boolean))
  );

  if (lookupKeys.length === 0) {
    return { totalChecked: phones.length, overlapCount: 0, matches: [] };
  }

  const [existingLeads, dncEntries] = await Promise.all([
    prisma.outreachLead.findMany({
      where: { phone: { in: lookupKeys } },
    }),
    prisma.dncContact.findMany({
      where: { phone: { in: lookupKeys } },
      select: { phone: true },
    }),
  ]);

  const leadMap = new Map(existingLeads.map((l) => [l.phone, l]));
  const dncSet = new Set(dncEntries.map((d) => d.phone));
  const nowMs = Date.now();
  const seenNormalized = new Set<string>();
  const matches: OverlapMatchItem[] = [];

  for (const pair of pairs) {
    const key = pair.normalized || pair.digits;
    if (!key || seenNormalized.has(key)) continue;

    const lead = leadMap.get(pair.normalized) || leadMap.get(pair.digits);
    const inDncTable = dncSet.has(pair.normalized) || dncSet.has(pair.digits);
    if (!lead && !inDncTable) continue;

    seenNormalized.add(key);
    const lastSentMs = lead?.lastSentAt ? lead.lastSentAt.getTime() : null;
    const daysSinceLastSent =
      lastSentMs !== null ? Math.max(0, Math.floor((nowMs - lastSentMs) / 86_400_000)) : null;

    matches.push({
      rawPhone: pair.raw,
      normalizedPhone: key,
      leadId: lead?.id || `dnc-${key}`,
      displayName: lead?.displayName || null,
      responseStatus: lead?.responseStatus === 'responded' ? 'responded' : 'no_response',
      replySpeedClass: lead?.replySpeedClass || null,
      lastSentAt: lead?.lastSentAt ? lead.lastSentAt.toISOString() : null,
      daysSinceLastSent,
      lastCampaignId: lead?.lastCampaignId || null,
      lastCampaignName: lead?.lastCampaignName || null,
      isDnc: Boolean(lead?.isDnc || inDncTable),
      variables: safeParseVars(lead?.variablesJson),
    });
  }

  return {
    totalChecked: phones.length,
    overlapCount: matches.length,
    matches,
  };
}

export interface VariationStatItem {
  variationId: string;
  variationTitle: string;
  sentCount: number;
  repliedCount: number;
  replyRatePct: number;
}

/**
 * Aggregates A/B variation reply rates for a given campaignId (or the latest campaign).
 */
export async function getVariationStats(campaignId?: string): Promise<{
  campaignId: string | null;
  campaignName: string | null;
  variations: VariationStatItem[];
}> {
  let targetCampaignId = campaignId?.trim() || null;
  let targetCampaignName: string | null = null;

  if (!targetCampaignId) {
    const latest = await prisma.campaignSendLog.findFirst({
      orderBy: { sentAt: 'desc' },
      select: { campaignId: true, campaignName: true },
    });
    if (!latest) {
      return { campaignId: null, campaignName: null, variations: [] };
    }
    targetCampaignId = latest.campaignId;
    targetCampaignName = latest.campaignName;
  }

  const logs = await prisma.campaignSendLog.findMany({
    where: { campaignId: targetCampaignId, status: 'sent' },
    select: {
      campaignName: true,
      variationId: true,
      variationTitle: true,
      repliedAt: true,
    },
  });

  if (logs.length === 0) {
    return { campaignId: targetCampaignId, campaignName: targetCampaignName, variations: [] };
  }

  targetCampaignName = logs[0].campaignName;
  const groups = new Map<
    string,
    { variationId: string; variationTitle: string; sentCount: number; repliedCount: number }
  >();

  for (const log of logs) {
    const key = log.variationId || log.variationTitle;
    const cur = groups.get(key) || {
      variationId: log.variationId,
      variationTitle: log.variationTitle,
      sentCount: 0,
      repliedCount: 0,
    };
    cur.sentCount += 1;
    if (log.repliedAt) cur.repliedCount += 1;
    groups.set(key, cur);
  }

  const variations: VariationStatItem[] = Array.from(groups.values()).map((g) => ({
    ...g,
    replyRatePct: g.sentCount > 0 ? Math.round((g.repliedCount / g.sentCount) * 1000) / 10 : 0,
  }));

  return {
    campaignId: targetCampaignId,
    campaignName: targetCampaignName,
    variations,
  };
}

/**
 * Aggregates lifetime A/B variation reply rates strictly for a specific list of variation IDs
 * (so Reply Insights remembers each template's own variations instead of mixing templates).
 */
export async function getVariationStatsByIds(variationIds: string[]): Promise<{
  campaignId: string | null;
  campaignName: string | null;
  variations: VariationStatItem[];
}> {
  const cleanIds = Array.from(new Set(variationIds.map((id) => String(id).trim()).filter(Boolean)));
  if (cleanIds.length === 0) {
    return { campaignId: null, campaignName: null, variations: [] };
  }

  const logs = await prisma.campaignSendLog.findMany({
    where: { variationId: { in: cleanIds }, status: 'sent' },
    select: {
      variationId: true,
      variationTitle: true,
      repliedAt: true,
    },
  });

  if (logs.length === 0) {
    return { campaignId: null, campaignName: null, variations: [] };
  }

  const groups = new Map<
    string,
    { variationId: string; variationTitle: string; sentCount: number; repliedCount: number }
  >();

  for (const log of logs) {
    const key = log.variationId || log.variationTitle;
    const cur = groups.get(key) || {
      variationId: log.variationId,
      variationTitle: log.variationTitle,
      sentCount: 0,
      repliedCount: 0,
    };
    cur.sentCount += 1;
    if (log.repliedAt) cur.repliedCount += 1;
    groups.set(key, cur);
  }

  const orderMap = new Map(cleanIds.map((id, idx) => [id, idx]));
  const variations: VariationStatItem[] = Array.from(groups.values())
    .sort((a, b) => (orderMap.get(a.variationId) ?? 999) - (orderMap.get(b.variationId) ?? 999))
    .map((g) => ({
      ...g,
      replyRatePct: g.sentCount > 0 ? Math.round((g.repliedCount / g.sentCount) * 1000) / 10 : 0,
    }));

  return {
    campaignId: null,
    campaignName: null,
    variations,
  };
}

function formatHourLabel(hour24: number): string {
  const h = ((hour24 % 24) + 24) % 24;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${suffix}`;
}

export interface BestTimeInsights {
  hasEnoughData: boolean;
  totalRepliesAnalyzed: number;
  fastRepliersCount: number;
  peakWindowLabel: string | null;
  peakStartHour: number | null;
  peakEndHour: number | null;
  hourlyCounts: Array<{ hour: number; label: string; replies: number; fastReplies: number }>;
}

/**
 * Computes peak reply hours using logged reply_timestamp and Fast Replier signals across campaigns.
 */
export async function getBestTimeToSendInsights(): Promise<BestTimeInsights> {
  const logs = await prisma.campaignSendLog.findMany({
    where: {
      repliedAt: { not: null },
      replyHour: { not: null },
    },
    select: {
      replyHour: true,
      replyDelaySec: true,
    },
    take: 5000,
    orderBy: { repliedAt: 'desc' },
  });

  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: formatHourLabel(hour),
    replies: 0,
    fastReplies: 0,
    score: 0,
  }));

  let fastRepliersCount = 0;
  for (const row of logs) {
    const h = typeof row.replyHour === 'number' ? ((row.replyHour % 24) + 24) % 24 : null;
    if (h === null) continue;
    const isFast = typeof row.replyDelaySec === 'number' && row.replyDelaySec <= 900;
    buckets[h].replies += 1;
    if (isFast) {
      buckets[h].fastReplies += 1;
      fastRepliersCount += 1;
    }
    buckets[h].score += isFast ? 1.5 : 1;
  }

  const totalRepliesAnalyzed = logs.length;
  if (totalRepliesAnalyzed === 0) {
    return {
      hasEnoughData: false,
      totalRepliesAnalyzed: 0,
      fastRepliersCount: 0,
      peakWindowLabel: null,
      peakStartHour: null,
      peakEndHour: null,
      hourlyCounts: buckets.map(({ hour, label, replies, fastReplies }) => ({
        hour,
        label,
        replies,
        fastReplies,
      })),
    };
  }

  // Find best 3-hour window
  let bestStart = 9;
  let bestScore = -1;
  for (let start = 0; start < 24; start++) {
    const windowScore =
      buckets[start].score +
      buckets[(start + 1) % 24].score +
      buckets[(start + 2) % 24].score;
    if (windowScore > bestScore) {
      bestScore = windowScore;
      bestStart = start;
    }
  }
  const endHour = (bestStart + 3) % 24;
  const peakWindowLabel = `${formatHourLabel(bestStart)} – ${formatHourLabel(endHour)}`;

  return {
    hasEnoughData: totalRepliesAnalyzed >= 1,
    totalRepliesAnalyzed,
    fastRepliersCount,
    peakWindowLabel,
    peakStartHour: bestStart,
    peakEndHour: endHour,
    hourlyCounts: buckets.map(({ hour, label, replies, fastReplies }) => ({
      hour,
      label,
      replies,
      fastReplies,
    })),
  };
}
