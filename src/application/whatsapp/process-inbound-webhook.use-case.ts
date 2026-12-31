import { prisma } from "@/lib/prisma";
import {
  getChatMeta,
  getLastSentAt,
  jidToDigits,
  markMessageProcessed,
  markWebhookProcessed,
  recordChatMessage,
} from "@/lib/chat-store";
import { enqueueSend, startSendWorker } from "@/services/send-queue";
import { WhatsAppAiAgent } from "@/domain/whatsapp/ai-agent";
import { VoiceTranscriptionService } from "@/services/voice-transcription-service";
import { applyLeadScore } from "@/services/whatsapp-lead-qualifier";
import { sendDesktopNotification } from "@/lib/electron-notifier";
import { coalesceInboundMessage, isRecentlyAiSent, markAiSent } from "@/services/message-debouncer";
import { getLocalLicenseStatus } from "@/lib/license/license-verifier";
import { enforceDailyMessageQuota, enforceFeatureEntitlement, incrementDailySentCount } from "@/lib/license/entitlements";
import { isDnc } from "@/lib/dnc-store";
import { checkAndApplyAutoDnc, recordInboundLeadReply } from "@/lib/lead-profile-store";
import { trackContactReach, trackEvent } from "@/lib/telemetry";
import { sendAutoReactionIfMatched } from "@/lib/auto-react-store";
import { WhatsAppService } from "@/services/whatsapp-service";
import { validateSafeMediaUrl } from "@/lib/safe-media-url";

async function findOutreachByPhone(phoneOrJid: string, digits: string) {
  const exactCandidates = Array.from(
    new Set(
      [
        phoneOrJid,
        digits,
        `+${digits}`,
        `${digits}@c.us`,
        `${digits}@s.whatsapp.net`,
        `${digits}@lid`,
      ].filter(Boolean)
    )
  );

  const exact = await prisma.whatsAppOutreach.findFirst({
    where: { contactPhone: { in: exactCandidates } },
    orderBy: { updatedAt: "desc" },
    include: { session: true },
  });
  if (exact) return exact;

  const tail = digits.slice(-8);
  if (tail.length < 6) return null;

  const candidates = await prisma.whatsAppOutreach.findMany({
    where: { contactPhone: { contains: tail } },
    orderBy: { updatedAt: "desc" },
    take: 25,
    include: { session: true },
  });

  return candidates.find((row) => jidToDigits(row.contactPhone) === digits) || null;
}

export interface ProcessInboundPayload {
  payload: any;
  idempotencyKey?: string;
}

export interface ProcessInboundResult {
  success: boolean;
  status: string;
  outreachId?: string;
  error?: string;
}

export class ProcessInboundWebhookUseCase {
  public static async execute(input: ProcessInboundPayload): Promise<ProcessInboundResult> {
    void (async () => { try { await startSendWorker(); } catch { /* background worker */ } })();

    const { payload, idempotencyKey } = input;
    const event: string = payload.event || payload.type || "message";

    if (event && !event.includes("message") && event !== "chat") {
      return { success: true, status: "ignored_event" };
    }

    const data = payload.data || payload.message || payload;
    if (!data) {
      return { success: true, status: "no_data" };
    }

    if (data.fromMe === true || data.key?.fromMe === true) {
      // Detect manual owner replies sent from WhatsApp phone/web -> auto-pause AI for this chat
      const outBody = String(
        data.body ||
          data.text ||
          data.caption ||
          data.message?.conversation ||
          data.message?.extendedTextMessage?.text ||
          payload.body ||
          ""
      ).trim();
      const outTarget = String(data.to || data.chatId || data.key?.remoteJid || "");
      const outDigits = jidToDigits(outTarget);
      if (outDigits && outBody && !isRecentlyAiSent(outDigits, outBody)) {
        const sysCfg = await prisma.systemSetting.findUnique({ where: { id: "default" } }).catch(() => null);
        const pauseMins = sysCfg?.humanTakeoverMinutes ?? 60;
        if (pauseMins > 0) {
          const matchedOutreach = await findOutreachByPhone(outTarget, outDigits);
          if (matchedOutreach) {
            await prisma.whatsAppOutreach.update({
              where: { id: matchedOutreach.id },
              data: { aiPausedUntil: new Date(Date.now() + pauseMins * 60_000) },
            }).catch(() => {});
          }
        }
      }
      return { success: true, status: "ignored_outbound" };
    }
    const sysSettings = await prisma.systemSetting.findUnique({ where: { id: "default" } }).catch(() => null);
    const ignoreGroups = sysSettings?.ignoreGroups !== false;
    if (ignoreGroups && (data.isGroup === true || data.isGroupMsg === true || data.participant)) {
      return { success: true, status: "ignored_group" };
    }

    const candidates = [
      data.phoneNumber,
      data.sender?.phoneNumber,
      data.sender?.id,
      data.chatId,
      data.key?.remoteJid,
      data.from,
      data.author,
      payload.from,
    ].filter((val): val is string => typeof val === "string" && val.trim().length > 0);

    const nonLidCandidate = candidates.find((c) => {
      const d = c.replace(/[^\d]/g, "");
      return d.length > 5 && d.length < 14 && !d.startsWith("110");
    });

    const fromJid: string = nonLidCandidate || candidates[0] || "";
    const waMessageId: string = String(data.id || data.key?.id || payload.id || "");

    const rawMsgType: string = String(
      data.type || data.msgType || data.message?.type || "text"
    ).toLowerCase();

    let body: string = String(
      data.body ||
        data.text ||
        data.caption ||
        data.message?.conversation ||
        data.message?.extendedTextMessage?.text ||
        data.message?.imageMessage?.caption ||
        data.message?.videoMessage?.caption ||
        data.message?.documentMessage?.caption ||
        payload.body ||
        ""
    ).trim();

    if (VoiceTranscriptionService.isVoiceMessage(rawMsgType) && !body) {
      const mediaUrl: string =
        data.mediaUrl ||
        data.body ||
        data.media?.url ||
        data.message?.audioMessage?.url ||
        data.url ||
        "";

      if (typeof mediaUrl === "string" && mediaUrl.trim()) {
        const envGatewayUrl =
          process.env.OPENWA_GATEWAY_URL?.trim() || process.env.OPENWA_URL?.trim();
        let configuredGatewayUrl = envGatewayUrl;
        if (!configuredGatewayUrl) {
          const waSetting = await prisma.whatsAppSetting
            .findUnique({ where: { id: "default" }, select: { gatewayUrl: true } })
            .catch(() => null);
          configuredGatewayUrl = waSetting?.gatewayUrl?.trim() || undefined;
        }
        const mediaCheck = await validateSafeMediaUrl(mediaUrl, {
          openWaUrl: configuredGatewayUrl,
        });
        if (!mediaCheck.ok) {
          console.warn(
            `[webhook] Rejected unsafe voice mediaUrl from ${fromJid} (${mediaCheck.reason})`
          );
          return { success: true, status: "voice_invalid_media_url" };
        }
        const mimeType =
          data.mimetype ||
          data.message?.audioMessage?.mimetype ||
          "audio/ogg; codecs=opus";
        const transcription = await VoiceTranscriptionService.transcribeUrl(
          mediaUrl,
          mimeType,
          { openWaUrl: configuredGatewayUrl }
        );
        if (transcription) {
          body = `[Voice message transcribed]: ${transcription}`;
          console.log(`[webhook] PTT transcribed for ${fromJid}: ${transcription.slice(0, 60)}`);
        } else {
          console.warn(`[webhook] PTT from ${fromJid} — no transcription provider, skipping AI reply`);
          return { success: true, status: "voice_no_transcription" };
        }
      } else {
        return { success: true, status: "voice_no_media_url" };
      }
    }

    if (!fromJid || !body) {
      return { success: true, status: "ignored_empty_body" };
    }

    if (idempotencyKey && !(await markWebhookProcessed(idempotencyKey))) {
      return { success: true, status: "duplicate_delivery" };
    }

    if (waMessageId) {
      const processed = await markMessageProcessed(waMessageId);
      if (!processed) {
        const existing = await prisma.whatsAppMessage.findFirst({
          where: { waMessageId },
          select: { id: true },
        });
        if (existing) {
          return { success: true, status: "duplicate_message" };
        }
      }
    }

    const digits = jidToDigits(fromJid);
    if (!digits || digits.length < 5) {
      return { success: true, status: "invalid_digits" };
    }

    let outreach = await findOutreachByPhone(fromJid, digits);

    if (!outreach) {
      const activeSession =
        (await prisma.whatsAppSession.findFirst({ where: { status: "WORKING" } })) ||
        (await prisma.whatsAppSession.findFirst({ orderBy: { createdAt: "desc" } }));

      if (activeSession) {
        const contactJid = fromJid.includes("@") ? fromJid : `${digits}@c.us`;
        const pushName = data.notifyName || data.sender?.pushname || data.pushname || `Lead +${digits}`;

        outreach = await prisma.whatsAppOutreach.create({
          data: {
            leadId: `inbound-${digits}`,
            leadType: "inbound",
            contactPhone: contactJid,
            recipientName: pushName,
            status: "replied",
            initialHook: "Inbound inquiry on WhatsApp",
            sessionId: activeSession.id,
          },
          include: { session: true },
        });
      }
    }

    if (!outreach) {
      await recordChatMessage(fromJid, {
        direction: "inbound",
        senderJid: fromJid,
        body,
        msgType: "text",
      });
      return { success: true, status: "no_session" };
    }

    await prisma.whatsAppMessage.create({
      data: {
        outreachId: outreach.id,
        direction: "inbound",
        senderJid: fromJid,
        body,
        msgType: "text",
        waMessageId: waMessageId || undefined,
      },
    });

    // Fire-and-forget keyword auto-reaction emoji via OpenWA
    if (waMessageId) {
      void (async () => {
        try {
          const waSettings = await WhatsAppService.getSettings();
          const base = WhatsAppService.getEffectiveGatewayUrl(waSettings.gatewayUrl);
          const apiKey = WhatsAppService.getOpenWaApiKey(waSettings.apiKey);
          const headers = WhatsAppService.getHeaders(apiKey);
          const rawSessionId = String(payload.sessionId || payload.session || outreach.session?.sessionId || "");
          if (!rawSessionId) return;
          const sessionUuid = await WhatsAppService.resolveSessionUuid(rawSessionId, base, headers).catch(() => rawSessionId);
          await sendAutoReactionIfMatched({
            sessionUuid,
            chatId: fromJid.includes("@") ? fromJid : `${digits}@c.us`,
            messageId: waMessageId,
            body,
            gatewayUrl: base,
            headers,
          });
        } catch {
          // best-effort reaction
        }
      })();
    }

    const prevMeta = await getChatMeta(outreach.contactPhone);
    await recordChatMessage(
      fromJid,
      { direction: "inbound", senderJid: fromJid, body, msgType: "text" },
      {
        recipientName: outreach.recipientName || prevMeta?.recipientName || undefined,
        outreachId: outreach.id,
      }
    );

    await prisma.whatsAppOutreach.update({
      where: { id: outreach.id },
      data: {
        status: "replied",
        unreadCount: { increment: 1 },
        updatedAt: new Date(),
      },
    });

    const settings = await prisma.whatsAppSetting.findUnique({ where: { id: "default" } });
    const cc = sysSettings?.defaultCountryCode || "20";

    // Record reply speed, reply hour, organic inbound upsert, and variation attribution
    await recordInboundLeadReply({
      phone: digits,
      replyBody: body,
      defaultCountryCode: cc,
      senderName: outreach.recipientName || data.notifyName || data.sender?.pushname || data.pushname || null,
      waMessageId: waMessageId || null,
      messageTimestampMs: Date.now(),
      isLive: true,
    });

    // Check configurable opt-out keywords for Auto-DNC protection
    const autoDnc = await checkAndApplyAutoDnc({
      phone: digits,
      replyBody: body,
      defaultCountryCode: cc,
    });
    if (autoDnc.matched) {
      console.log(`[webhook] Auto-DNC keyword "${autoDnc.keyword}" matched for ${digits} — blacklisted & AI skipped.`);
      return { success: true, status: "auto_dnc_opt_out", outreachId: outreach.id };
    }

    if (await isDnc(digits, cc)) {
      console.log(`[webhook] Contact ${digits} is on DNC blacklist — AI auto-reply skipped.`);
      return { success: true, status: "dnc_blocked", outreachId: outreach.id };
    }

    if (outreach.isHumanHandled) {
      console.log(`[webhook] Human takeover active for ${outreach.id} — AI skipped.`);
      void sendDesktopNotification({
        title: "🙋 WhatsApp Human Takeover",
        body: `Lead ${outreach.recipientName || digits} sent a message. AI reply paused.`,
        type: "urgent",
      });
      return { success: true, status: "human_handled", outreachId: outreach.id };
    }

    if (outreach.aiPausedUntil && outreach.aiPausedUntil.getTime() > Date.now()) {
      console.log(`[webhook] Auto-pause active until ${outreach.aiPausedUntil.toISOString()} for ${outreach.id}`);
      return { success: true, status: "human_takeover_paused", outreachId: outreach.id };
    }

    if (settings?.autoReply !== false) {
      const lic = getLocalLicenseStatus();
      if (!lic.valid) {
        console.warn(`[webhook] License invalid (${lic.code}) — AI auto-reply blocked.`);
        return { success: false, status: "license_required", outreachId: outreach.id };
      }

      const aiGate = enforceFeatureEntitlement("ai");
      if (!aiGate.allowed) {
        console.warn(`[webhook] AI entitlement blocked: ${aiGate.error}`);
        return { success: false, status: "entitlement_blocked", outreachId: outreach.id };
      }

      const quotaGate = await enforceDailyMessageQuota();
      if (!quotaGate.allowed) {
        console.warn(`[webhook] Daily license quota reached (${quotaGate.used}/${quotaGate.limit}) — AI auto-reply skipped.`);
        return { success: false, status: "entitlement_blocked", outreachId: outreach.id };
      }

      const cooldownSecs = sysSettings?.cooldownSeconds ?? 0;
      if (cooldownSecs > 0) {
        const lastSent = await getLastSentAt(outreach.contactPhone);
        if (lastSent > 0 && Date.now() - lastSent < cooldownSecs * 1000) {
          return { success: true, status: "cooldown_active", outreachId: outreach.id };
        }
      }

      const debounceMs = process.env.NODE_ENV === "test" ? 0 : (sysSettings?.debounceMs ?? 3500);
      const coalescedBody = await coalesceInboundMessage(outreach.id, body, debounceMs);
      if (coalescedBody === null) {
        return { success: true, status: "coalesced_into_later_turn", outreachId: outreach.id };
      }

      const decision = await WhatsAppAiAgent.generateReply(outreach.id, coalescedBody);

      if (decision && decision.action !== "IGNORE" && decision.response) {
        const targetChatJid = `${digits}@c.us`;
        let queuedResponse = false;

        try {
          markAiSent(digits, decision.response);
          await enqueueSend({
            outreachId: outreach.id,
            chatId: targetChatJid,
            text: decision.response,
            kind: "reply",
          });
          queuedResponse = true;
        } catch (queueErr: any) {
          console.error(`[webhook] Failed to queue AI reply for ${outreach.id}:`, queueErr?.message || queueErr);
        }

        if (queuedResponse) {
          void trackContactReach(digits);
          void incrementDailySentCount(1);
          await prisma.whatsAppMessage.create({
            data: {
              outreachId: outreach.id,
              direction: "outbound",
              senderJid: "ai_sales_agent",
              body: decision.response,
              msgType: "text",
            },
          });

          if (decision.attachmentUrl && decision.attachmentUrl.trim()) {
            const attUrl = decision.attachmentUrl.trim();
            const isImage = /\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(attUrl);
            const attBody = isImage ? `[Attachment: ${attUrl}]` : attUrl;
            try {
              markAiSent(digits, attUrl);
              await enqueueSend({
                outreachId: outreach.id,
                chatId: targetChatJid,
                text: isImage ? "" : attUrl,
                imageUrl: isImage ? attUrl : undefined,
                kind: "reply",
              });
              await prisma.whatsAppMessage.create({
                data: {
                  outreachId: outreach.id,
                  direction: "outbound",
                  senderJid: "ai_sales_agent",
                  body: attBody,
                  msgType: isImage ? "media" : "text",
                },
              });
              console.log(`[webhook] Attachment queued for ${outreach.id}: ${attUrl}`);
            } catch (attErr: any) {
              console.warn(`[webhook] Failed to queue attachment for ${outreach.id}:`, attErr?.message || attErr);
            }
          }
        }

        if (!queuedResponse && decision.action === "REPLY") {
          void trackEvent("ai_friction", { errorFallback: true });
        }
        if (decision.sentiment) {
          await prisma.whatsAppOutreach.update({
            where: { id: outreach.id },
            data: {
              status: decision.sentiment === "negative" ? "closed" : "replied",
              sentiment: decision.sentiment,
            },
          });
        }

        if (decision.leadScore && decision.leadScore > 0) {
          void applyLeadScore(outreach.id, decision.leadScore).then((q) => {
            if (q.qualified) {
              console.log(
                `[webhook] ⭐ Outreach ${outreach!.id} qualified (score=${q.newScore}) — Zoho sync: ${
                  q.zohoSynced ? "OK" : q.zohoError || "skipped"
                }`
              );
              void sendDesktopNotification({
                title: "⭐ Hot Lead Qualified!",
                body: `${outreach!.recipientName || digits} reached score ${q.newScore}! (Zoho CRM: ${q.zohoSynced ? "Synced" : "Local"})`,
                type: "success",
              });
            }
          });
        }
      }
    }

    return { success: true, status: "processed", outreachId: outreach.id };
  }
}

export async function processInboundWebhook(rawPayload: any, idempotencyKey?: string): Promise<any> {
  const result = await ProcessInboundWebhookUseCase.execute({ payload: rawPayload, idempotencyKey });
  if (result.status === "ignored_event" || result.status === "no_data") {
    return { success: true, ignored: true };
  }
  return result;
}
