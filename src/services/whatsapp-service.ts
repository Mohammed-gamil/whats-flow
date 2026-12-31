import { prisma } from "@/lib/prisma";
import { recordChatMessage, setLastSentAt } from "@/lib/chat-store";
import { enqueueSend, drainQueueOnce } from "./send-queue";
import axios from "axios";
import fs from "fs";
import path from "path";
import { validateGatewayUrl } from "@/lib/gateway-url";
import { decryptSecret, encryptSecret, maskSecret } from "@/lib/crypto-vault";
import { getOrCreateWebhookSecret } from "@/lib/webhook-secret";
import {
  assertSafeOutboundUrl,
  validateOutboundUrlSyntax,
  type ValidatedOutboundUrl,
} from "@/lib/outbound-url";
import {
  UpdateWhatsAppSettingsSchema,
  type UpdateWhatsAppSettingsInput,
} from "@/domain/whatsapp/validation";

export interface PublicWhatsAppSettings {
  id: string;
  gatewayUrl: string;
  systemPrompt: string;
  delaySeconds: number;
  autoReply: boolean;
  slangEnabled: boolean;
  updatedAt: Date;
  hasApiKey: boolean;
  apiKeyMasked: string;
}

export interface ConnectLeadsInput {
  leadIds: string[];
  leadType: "lead" | "maps_lead" | "icp_prospect" | "csv_lead";
  sessionId?: string;
  customPrompt?: string;
  customName?: string;
  customPhone?: string;
  customCompany?: string;
  customJobTitle?: string;
  customSector?: string;
  customHook?: string;
  autoSend?: boolean;
}

export class WhatsAppService {
  private static readonly API_KEY_CACHE_TTL_MS = 30_000;
  private static apiKeyCache: { value: string; expiresAt: number } | null = null;

  static clearOpenWaApiKeyCache(): void {
    this.apiKeyCache = null;
  }

  static getOpenWaApiKey(settingsApiKey?: string): string {
    const isCleanKey = (k?: string) => !!k && /^[a-zA-Z0-9._-]{16,256}$/.test(k);

    // 1. Explicit runtime/Electron-injected env vars always win over stale files on disk
    if (isCleanKey(process.env.OPENWA_API_KEY?.trim())) {
      return process.env.OPENWA_API_KEY!.trim();
    }

    if (isCleanKey(process.env.API_MASTER_KEY?.trim())) {
      return process.env.API_MASTER_KEY!.trim();
    }

    // 2. Fallback to persisted .api-key files (cached for 30s to avoid repeated sync disk I/O)
    const now = Date.now();
    if (this.apiKeyCache && now < this.apiKeyCache.expiresAt) {
      if (this.apiKeyCache.value) return this.apiKeyCache.value;
    } else {
      const appData = process.env.APPDATA || '';
      const candidatePaths = [
        ...(appData ? [
          path.join(appData, "whats-flow", "openwa-runtime", "data", ".api-key"),
          path.join(appData, "Whats-Flow", "openwa-runtime", "data", ".api-key"),
        ] : []),
        path.join(process.cwd(), "openwa", "data", ".api-key"),
        path.join(process.cwd(), "data", ".api-key"),
        path.join(__dirname, "..", "..", "openwa", "data", ".api-key"),
        path.join(__dirname, "..", "..", "..", "openwa", "data", ".api-key"),
        ...(appData ? [
          path.join(appData, "whatsapp-ai-sales-agent", "openwa-runtime", "data", ".api-key"),
          path.join(appData, "WhatsApp AI Sales Agent", "openwa-runtime", "data", ".api-key"),
        ] : []),
      ];

      let foundKey = "";
      for (const keyPath of candidatePaths) {
        try {
          if (fs.existsSync(keyPath)) {
            const key = fs.readFileSync(keyPath, "utf-8").trim();
            if (isCleanKey(key)) {
              foundKey = key;
              break;
            }
          }
        } catch (e) {}
      }
      this.apiKeyCache = { value: foundKey, expiresAt: now + this.API_KEY_CACHE_TTL_MS };
      if (foundKey) return foundKey;
    }

    if (settingsApiKey && settingsApiKey.trim()) {
      const decrypted = decryptSecret(settingsApiKey);
      if (decrypted) return decrypted;
    }

    return "";
  }

  static getHeaders(apiKey?: string) {
    const validKey = this.getOpenWaApiKey(apiKey);
    if (!validKey) {
      throw new Error(
        "OpenWA API key is not configured. Set OPENWA_API_KEY or API_MASTER_KEY, configure an API key in WhatsApp settings, or provision openwa/data/.api-key."
      );
    }
    return {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "X-API-Key": validKey,
      "Authorization": `Bearer ${validKey}`,
    };
  }

  static normalizeGatewayUrl(rawUrl?: string): string {
    const fallback =
      process.env.OPENWA_GATEWAY_URL?.trim() ||
      process.env.OPENWA_URL?.trim() ||
      "http://localhost:2785";
    const candidate = (rawUrl && rawUrl.trim()) || fallback;
    validateOutboundUrlSyntax(candidate, {
      allowLoopbackHttp: true,
      label: "Gateway URL",
    });
    return validateGatewayUrl(candidate, { appendApiPath: false });
  }

  private static async resolveSafeGateway(rawUrl?: string): Promise<{
    base: string;
    safe: ValidatedOutboundUrl;
  }> {
    const base = this.normalizeGatewayUrl(rawUrl);
    const safe = await assertSafeOutboundUrl(base, {
      allowLoopbackHttp: true,
      label: "Gateway URL",
    });
    return { base, safe };
  }

  static getEffectiveGatewayUrl(settingsGatewayUrl?: string): string {
    const envUrl =
      process.env.OPENWA_GATEWAY_URL?.trim() ||
      process.env.OPENWA_URL?.trim();
    return this.normalizeGatewayUrl(envUrl || settingsGatewayUrl);
  }

  private static isWorkingStatus(status?: string): boolean {
    const st = (status || "").toLowerCase();
    return st === "ready" || st === "working" || st === "connected" || st === "authenticated";
  }

  private static sanitizeSessionId(sessionId: string): string {
    return sessionId.replace(/[^a-zA-Z0-9-]/g, "-").toLowerCase();
  }

  static async resolveSessionUuid(
    sessionId: string,
    gatewayUrl: string,
    headers: Record<string, string>,
    options?: { requireWorking?: boolean }
  ): Promise<string> {
    const { base, safe } = await this.resolveSafeGateway(gatewayUrl);
    const requireWorking = Boolean(options?.requireWorking);
    try {
      const listRes = await axios.get(`${base}/api/sessions`, {
        headers,
        timeout: 3000,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
      });
      if (Array.isArray(listRes.data) && listRes.data.length > 0) {
        const exact = listRes.data.find(
          (s: any) => s.name === sessionId || s.id === sessionId
        );

        if (requireWorking) {
          if (exact && exact.id && this.isWorkingStatus(exact.status)) {
            return exact.id;
          }
          const ready = listRes.data.find((s: any) => s.id && this.isWorkingStatus(s.status));
          if (ready && ready.id) {
            return ready.id;
          }
          throw new Error(
            `WhatsApp session "${sessionId}" is not connected/WORKING (status: ${exact?.status || "disconnected"}).`
          );
        }

        if (exact && exact.id) return exact.id;

        if (!sessionId) {
          const ready = listRes.data.find((s: any) => s.id && this.isWorkingStatus(s.status));
          if (ready && ready.id) return ready.id;
        }
      } else if (requireWorking) {
        throw new Error(`No active WhatsApp sessions found on gateway for "${sessionId}".`);
      }
    } catch (e: any) {
      if (requireWorking && e?.message?.includes("WhatsApp session")) {
        throw e;
      }
      if (requireWorking) {
        throw new Error(`Unable to verify WORKING WhatsApp session "${sessionId}": ${e?.message || "gateway unreachable"}`);
      }
    }

    if (requireWorking) {
      throw new Error(`WhatsApp session "${sessionId}" is not WORKING.`);
    }

    try {
      const createRes = await axios.post(
        `${base}/api/sessions`,
        { name: sessionId },
        {
          headers,
          timeout: 5000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
      if (createRes.data && createRes.data.id) {
        return createRes.data.id;
      }
    } catch (e) {}

    return sessionId;
  }

  static async ensureWebhook(sessionIdentifier: string, gatewayUrl: string, headers: Record<string, string>) {
    const { base, safe } = await this.resolveSafeGateway(gatewayUrl);
    const sessionUuid = await this.resolveSessionUuid(sessionIdentifier, gatewayUrl, headers);
    const webhookUrl =
      process.env.WHATSAPP_WEBHOOK_URL?.trim() ||
      `http://localhost:${process.env.PORT || 3000}/api/whatsapp/webhook`;
    const webhookSecret = getOrCreateWebhookSecret();
    try {
      const existing = await axios.get(
        `${base}/api/sessions/${sessionUuid}/webhooks`,
        {
          headers,
          timeout: 3000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
      if (Array.isArray(existing.data)) {
        for (const w of existing.data) {
          if (w.url === webhookUrl) {
            await axios.patch(
              `${base}/api/sessions/${sessionUuid}/webhooks/${w.id}`,
              { active: true, events: ["*"], secret: webhookSecret },
              {
                headers,
                timeout: 3000,
                maxRedirects: 0,
                httpAgent: safe.httpAgent,
                httpsAgent: safe.httpsAgent,
              }
            ).catch(() => {});
            return;
          }
        }
      }
    } catch (e) {}

    try {
      await axios.post(
        `${base}/api/sessions/${sessionUuid}/webhooks`,
        { url: webhookUrl, events: ["*"], secret: webhookSecret },
        {
          headers,
          timeout: 5000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
      console.log(`[WhatsAppService] ✅ Webhook registered for session ${sessionUuid} → ${webhookUrl}`);
    } catch (e: any) {
      console.warn(`[WhatsAppService] ⚠️ Could not register webhook: ${e.message}`);
    }
  }

  static async sendTextViaGateway(
    session: { sessionId: string },
    chatId: string,
    text: string
  ): Promise<boolean> {
    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);
    const { base, safe } = await this.resolveSafeGateway(this.getEffectiveGatewayUrl(settings.gatewayUrl));
    const sessionUuid = await this.resolveSessionUuid(session.sessionId, base, headers, {
      requireWorking: true,
    });

    const targetChatId = await this.resolveCanonicalChatId(sessionUuid, chatId, base, headers);

    try {
      const res = await axios.post(
        `${base}/api/sessions/${sessionUuid}/messages/send-text`,
        { chatId: targetChatId, text },
        {
          headers,
          timeout: 10000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
      if (!res.data || res.status >= 400) {
        throw new Error(`OpenWA send failed (${res.status})`);
      }
      return true;
    } catch (err: any) {
      const detail = err.response?.data?.message || err.message;
      const statusCode = err.response?.status || 400;
      throw new Error(`OpenWA send failed (${statusCode}): ${Array.isArray(detail) ? detail.join(', ') : detail}`);
    }
  }

  static async sendImageViaGateway(
    session: { sessionId: string },
    chatId: string,
    imageUrl: string,
    caption?: string
  ): Promise<boolean> {
    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);
    const { base, safe } = await this.resolveSafeGateway(this.getEffectiveGatewayUrl(settings.gatewayUrl));
    const sessionUuid = await this.resolveSessionUuid(session.sessionId, base, headers, {
      requireWorking: true,
    });

    const targetChatId = await this.resolveCanonicalChatId(sessionUuid, chatId, base, headers);

    // Humanization: add randomized typing simulation delay before image send
    const typingMs = Math.min(Math.max((caption?.length || 10) * 40, 1500), 5000);
    await new Promise((resolve) => setTimeout(resolve, typingMs));

    try {
      const sendPayload: any = {
        chatId: targetChatId,
        image: { url: imageUrl },
      };
      if (caption && caption.trim()) {
        sendPayload.caption = caption.trim();
      }

      const res = await axios.post(
        `${base}/api/sessions/${sessionUuid}/messages/send-image`,
        sendPayload,
        {
          headers,
          timeout: 30000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
      if (!res.data || res.status >= 400) {
        throw new Error(`OpenWA send-image failed (${res.status})`);
      }
      return true;
    } catch (err: any) {
      const detail = err.response?.data?.message || err.message;
      const statusCode = err.response?.status || 400;
      console.warn(`[WhatsAppService] send-image failed (${statusCode}): ${Array.isArray(detail) ? detail.join(', ') : detail}`);
      // Fallback to text-only if image send fails
      if (caption && caption.trim()) {
        console.log(`[WhatsAppService] Falling back to text-only for ${chatId}`);
        return this.sendTextViaGateway(session, chatId, caption);
      }
      throw new Error(`OpenWA send-image failed (${statusCode}): ${Array.isArray(detail) ? detail.join(', ') : detail}`);
    }
  }

  static async resolveCanonicalChatId(
    sessionUuid: string,
    chatId: string,
    gatewayUrl: string,
    headers: Record<string, string>
  ): Promise<string> {
    if (chatId.endsWith('@g.us') || chatId.endsWith('@lid')) return chatId;
    const digits = chatId.replace(/[^\d]/g, '');
    if (!digits) return chatId;

    const isLid = digits.startsWith('110') || digits.startsWith('170') || digits.startsWith('180') || digits.length >= 14;

    try {
      const { base, safe } = await this.resolveSafeGateway(gatewayUrl);
      const checkRes = await axios.get(
        `${base}/api/sessions/${sessionUuid}/contacts/check/${digits}`,
        {
          headers,
          timeout: 3000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
      if (checkRes.data?.whatsappId) {
        return checkRes.data.whatsappId;
      }
    } catch (e) {}

    return isLid ? `${digits}@lid` : `${digits}@c.us`;
  }

  static async isSessionReady(session: { sessionId: string }): Promise<boolean> {
    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);
    const { base, safe } = await this.resolveSafeGateway(this.getEffectiveGatewayUrl(settings.gatewayUrl));
    try {
      const listRes = await axios.get(`${base}/api/sessions`, {
        headers,
        timeout: 3000,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
      });
      if (Array.isArray(listRes.data)) {
        if (listRes.data.length === 0) return false;
        const matching = listRes.data.find((s: any) => s.name === session.sessionId || s.id === session.sessionId);
        if (matching) {
          return this.isWorkingStatus(matching.status);
        }
        if (!session.sessionId) {
          return listRes.data.some((s: any) => this.isWorkingStatus(s?.status));
        }
        return false;
      }
    } catch (e: any) {
      console.warn("[WhatsAppService] isSessionReady API check failed:", e?.message);
    }

    const dbSess = await prisma.whatsAppSession.findFirst({
      where: {
        sessionId: session.sessionId,
        status: { in: ["ready", "WORKING", "CONNECTED", "authenticated"] },
      },
    }).catch(() => null);

    return !!dbSess;
  }

  static readonly MASTER_SYSTEM_PROMPT = `You are a concise, helpful WhatsApp AI Assistant representing the business configured in your Business Profile & Knowledge Base.

Core Guidelines:
- Answer inquiries clearly, warmly, and accurately using the provided Business Profile, Knowledge Base, and instructions.
- Keep WhatsApp replies natural, scannable, and concise (typically 1–3 short sentences) with no placeholder brackets or markdown tables.
- Only share pricing, offers, or links that are explicitly provided in your Knowledge Base or instructions; if details are unavailable, offer to connect the user with a team member.
- Match the customer's language and dialect naturally (e.g., Arabic or English).`;

  static async getSettings() {
    let settings = await prisma.whatsAppSetting.findUnique({
      where: { id: "default" },
    });

    const fileApiKey = this.getOpenWaApiKey("");
    const encryptedFileApiKey = fileApiKey ? encryptSecret(fileApiKey) : "";
    const envGatewayUrl =
      process.env.OPENWA_GATEWAY_URL?.trim() ||
      process.env.OPENWA_URL?.trim();

    if (!settings) {
      settings = await prisma.whatsAppSetting.create({
        data: {
          id: "default",
          gatewayUrl: envGatewayUrl || "http://localhost:2785",
          apiKey: encryptedFileApiKey,
          systemPrompt: this.MASTER_SYSTEM_PROMPT,
          delaySeconds: 5,
          autoReply: true,
          slangEnabled: true,
        },
      });
    } else if (!settings.apiKey && encryptedFileApiKey) {
      settings = await prisma.whatsAppSetting.update({
        where: { id: "default" },
        data: { apiKey: encryptedFileApiKey },
      });
    }

    if (envGatewayUrl) {
      return { ...settings, gatewayUrl: this.normalizeGatewayUrl(envGatewayUrl) };
    }

    return { ...settings, gatewayUrl: this.normalizeGatewayUrl(settings.gatewayUrl) };
  }

  static toPublicSettings(settings: {
    id: string;
    gatewayUrl: string;
    apiKey?: string | null;
    systemPrompt: string;
    delaySeconds: number;
    autoReply: boolean;
    slangEnabled: boolean;
    updatedAt: Date;
  }): PublicWhatsAppSettings {
    const decryptedApiKey = decryptSecret(settings.apiKey);
    return {
      id: settings.id,
      gatewayUrl: settings.gatewayUrl,
      systemPrompt: settings.systemPrompt,
      delaySeconds: settings.delaySeconds,
      autoReply: settings.autoReply,
      slangEnabled: settings.slangEnabled,
      updatedAt: settings.updatedAt,
      hasApiKey: Boolean(decryptedApiKey),
      apiKeyMasked: maskSecret(settings.apiKey),
    };
  }

  static async updateSettings(data: UpdateWhatsAppSettingsInput) {
    const validated = UpdateWhatsAppSettingsSchema.parse(data);
    const gatewayUrl = this.getEffectiveGatewayUrl();
    const fileApiKey = this.getOpenWaApiKey("");
    const encryptedFileApiKey = fileApiKey ? encryptSecret(fileApiKey) : "";
    const existing = await prisma.whatsAppSetting.findUnique({
      where: { id: "default" },
    });
    const existingApiKey = existing?.apiKey?.trim() || "";
    const migratedApiKey =
      existingApiKey && !existingApiKey.startsWith("enc:v1:")
        ? encryptSecret(existingApiKey)
        : undefined;

    return prisma.whatsAppSetting.upsert({
      where: { id: "default" },
      update: {
        ...validated,
        ...(migratedApiKey ? { apiKey: migratedApiKey } : {}),
      },
      create: {
        id: "default",
        gatewayUrl,
        apiKey: encryptedFileApiKey,
        systemPrompt: validated.systemPrompt || this.MASTER_SYSTEM_PROMPT,
        delaySeconds: validated.delaySeconds ?? 5,
        autoReply: validated.autoReply ?? true,
        slangEnabled: validated.slangEnabled ?? true,
      },
    });
  }

  static async getSessions() {
    const sessions = await prisma.whatsAppSession.findMany({
      orderBy: { createdAt: "desc" },
    });

    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);
    const { base, safe } = await this.resolveSafeGateway(settings.gatewayUrl);

    for (const session of sessions) {
      try {
        const response = await axios.get(`${base}/api/sessions`, {
          headers,
          timeout: 3000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        });

        if (Array.isArray(response.data)) {
          const matched = response.data.find(
            (s: any) => s.id === session.sessionId || s.name === session.sessionId
          );

          if (matched) {
            let qrCodeUrl = session.qrCodeUrl;
            let status = matched.status?.toUpperCase() || session.status;

            if (matched.status === "qr_ready" || status === "SCAN_QR_CODE") {
              status = "SCAN_QR_CODE";
              try {
                const qrRes = await axios.get(
                  `${base}/api/sessions/${matched.id}/qr`,
                  {
                    headers,
                    timeout: 3000,
                    maxRedirects: 0,
                    httpAgent: safe.httpAgent,
                    httpsAgent: safe.httpsAgent,
                  }
                );
                if (qrRes.data && (qrRes.data.qrCode || qrRes.data.qr)) {
                  qrCodeUrl = qrRes.data.qrCode || qrRes.data.qr;
                }
              } catch (e) {}
            } else if (
              matched.status === "ready" ||
              matched.status === "working" ||
              matched.status === "connected"
            ) {
              status = "WORKING";
              qrCodeUrl = null;
              this.ensureWebhook(matched.id, settings.gatewayUrl, headers).catch(() => {});
            }

            await prisma.whatsAppSession.update({
              where: { id: session.id },
              data: {
                status,
                qrCodeUrl,
                phoneNumber: matched.phone || session.phoneNumber,
              },
            });
            session.status = status;
            session.qrCodeUrl = qrCodeUrl;
            session.phoneNumber = matched.phone || session.phoneNumber;
          }
        }
      } catch (err) {}
    }

    return sessions;
  }

  static async startSession(rawSessionId: string = "sales-agent-1") {
    const sessionId = this.sanitizeSessionId(rawSessionId);
    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);

    let dbSession = await prisma.whatsAppSession.findUnique({
      where: { sessionId },
    });

    if (!dbSession) {
      dbSession = await prisma.whatsAppSession.create({
        data: {
          sessionId,
          engine: "whatsapp-web.js",
          status: "STARTING",
        },
      });
    }

    const openwaSessionId = await this.resolveSessionUuid(sessionId, settings.gatewayUrl, headers);
    const { base, safe } = await this.resolveSafeGateway(settings.gatewayUrl);

    try {
      await axios.post(
        `${base}/api/sessions/${openwaSessionId}/start`,
        {},
        {
          headers,
          timeout: 60000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
    } catch (e: any) {}

    try {
      const statusRes = await axios.get(
        `${base}/api/sessions/${openwaSessionId}`,
        {
          headers,
          timeout: 5000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
      const currentStatus = (statusRes.data?.status || "").toLowerCase();
      if (statusRes.data && (currentStatus === "ready" || currentStatus === "connected" || currentStatus === "working")) {
        this.ensureWebhook(openwaSessionId, base, headers).catch(() => {});
        const updated = await prisma.whatsAppSession.update({
          where: { id: dbSession.id },
          data: {
            status: "WORKING",
            qrCodeUrl: null,
            phoneNumber: statusRes.data.phone || undefined,
          },
        });
        return updated;
      }
    } catch (e) {}

    let qrCodeUrl = null;

    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        const qrRes = await axios.get(
          `${base}/api/sessions/${openwaSessionId}/qr`,
          {
            headers,
            timeout: 4000,
            maxRedirects: 0,
            httpAgent: safe.httpAgent,
            httpsAgent: safe.httpsAgent,
          }
        );

        if (qrRes.data) {
          const rawQr = qrRes.data.qrCode || qrRes.data.qr;
          if (rawQr) {
            qrCodeUrl = rawQr;
            break;
          }
        }
      } catch (e) {}
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }

    if (!qrCodeUrl) {
      this.ensureWebhook(openwaSessionId, settings.gatewayUrl, headers).catch(() => {});
    }

    const updated = await prisma.whatsAppSession.update({
      where: { id: dbSession.id },
      data: {
        status: qrCodeUrl ? "SCAN_QR_CODE" : "WORKING",
        qrCodeUrl,
      },
    });

    return updated;
  }

  static async resetSession(rawSessionId: string = "sales-agent-1") {
    const sessionId = this.sanitizeSessionId(rawSessionId);
    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);

    let dbSession = await prisma.whatsAppSession.findUnique({
      where: { sessionId },
    });

    const openwaSessionId = await this.resolveSessionUuid(sessionId, settings.gatewayUrl, headers);
    const { base, safe } = await this.resolveSafeGateway(settings.gatewayUrl);

    try {
      await axios.post(
        `${base}/api/sessions/${openwaSessionId}/stop`,
        {},
        {
          headers,
          timeout: 5000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
    } catch (e) {}

    try {
      await axios.delete(
        `${base}/api/sessions/${openwaSessionId}`,
        {
          headers,
          timeout: 5000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
    } catch (e) {}

    await new Promise((resolve) => setTimeout(resolve, 800));

    let newOpenwaId = openwaSessionId;
    try {
      const createRes = await axios.post(
        `${base}/api/sessions`,
        { name: sessionId },
        {
          headers,
          timeout: 8000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
      if (createRes.data && createRes.data.id) {
        newOpenwaId = createRes.data.id;
      }
    } catch (e) {}

    try {
      await axios.post(
        `${base}/api/sessions/${newOpenwaId}/start`,
        {},
        {
          headers,
          timeout: 60000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
    } catch (e) {}

    let qrCodeUrl: string | null = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const qrRes = await axios.get(
          `${base}/api/sessions/${newOpenwaId}/qr`,
          {
            headers,
            timeout: 4000,
            maxRedirects: 0,
            httpAgent: safe.httpAgent,
            httpsAgent: safe.httpsAgent,
          }
        );

        if (qrRes.data) {
          const rawQr = qrRes.data.qrCode || qrRes.data.qr || (typeof qrRes.data === 'string' ? qrRes.data : null);
          if (rawQr) {
            qrCodeUrl = rawQr.startsWith('data:') ? rawQr : `data:image/png;base64,${rawQr}`;
            break;
          }
        }
      } catch (e) {}
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }

    if (!dbSession) {
      dbSession = await prisma.whatsAppSession.create({
        data: {
          sessionId,
          engine: "whatsapp-web.js",
          status: qrCodeUrl ? "SCAN_QR_CODE" : "STARTING",
          qrCodeUrl,
        },
      });
    } else {
      dbSession = await prisma.whatsAppSession.update({
        where: { id: dbSession.id },
        data: {
          status: qrCodeUrl ? "SCAN_QR_CODE" : "STARTING",
          qrCodeUrl,
          phoneNumber: null,
          updatedAt: new Date(),
        },
      });
    }

    return dbSession;
  }

  static async requestPairingCode(rawSessionId: string = "sales-agent-1", rawPhone: string) {
    const sessionId = this.sanitizeSessionId(rawSessionId);
    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);

    const phoneNumber = rawPhone.replace(/\D/g, "");
    if (!phoneNumber || phoneNumber.length < 8) {
      throw new Error("Invalid phone number format. Please provide full international number with country code.");
    }

    const openwaSessionId = await this.resolveSessionUuid(sessionId, settings.gatewayUrl, headers);
    const { base, safe } = await this.resolveSafeGateway(settings.gatewayUrl);

    try {
      await axios.post(
        `${base}/api/sessions/${openwaSessionId}/start`,
        {},
        {
          headers,
          timeout: 8000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );
    } catch (e) {}

    try {
      const res = await axios.post(
        `${base}/api/sessions/${openwaSessionId}/pairing-code`,
        { phoneNumber },
        {
          headers,
          timeout: 10000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
        }
      );

      const pairingCode = res.data?.pairingCode || res.data?.code || res.data;

      if (!pairingCode) {
        throw new Error("OpenWA did not return a pairing code. Please use the QR Code scan mode.");
      }

      const dbSession = await prisma.whatsAppSession.findUnique({ where: { sessionId } });
      if (dbSession) {
        await prisma.whatsAppSession.update({
          where: { id: dbSession.id },
          data: {
            status: "PAIRING_CODE",
            phoneNumber,
          },
        });
      }

      return { success: true, pairingCode: String(pairingCode) };
    } catch (err: any) {
      const detail = err.response?.data?.message || err.message;
      throw new Error(
        `Pairing code API is not supported by current engine state: ${detail}. Please use the QR Code Scan mode instead.`
      );
    }
  }

  static async connectLeads(input: ConnectLeadsInput) {
    const { leadIds, leadType, sessionId = "sales-agent-1" } = input;

    let session = await prisma.whatsAppSession.findUnique({
      where: { sessionId: this.sanitizeSessionId(sessionId) },
    });

    if (!session) {
      session = await this.startSession(sessionId);
    }

    const sessionReady = await this.isSessionReady(session);
    if (!sessionReady) {
      console.warn(`[WhatsAppService] Session ${session.sessionId} is not ready — refusing to queue sends`);
      return {
        success: false,
        error:
          "WhatsApp session is not connected yet. Scan the QR code in the Connection tab first, then reconnect leads.",
        connectedCount: 0,
        outreaches: [],
      };
    }

    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);
    this.resolveSessionUuid(session.sessionId, settings.gatewayUrl, headers)
      .then((uuid) => this.ensureWebhook(uuid, settings.gatewayUrl, headers).catch(() => {}))
      .catch(() => {});

    const createdOutreaches = [];

    for (const id of leadIds) {
      let contactPhone: string | null = input.customPhone || null;
      let recipientName: string | null = input.customName || null;
      let leadData: any = null;

      if (leadType === "lead") {
        leadData = await prisma.lead.findUnique({ where: { id } }).catch(() => null);
        if (leadData) {
          contactPhone = contactPhone || leadData.contactPhone;
          recipientName = recipientName || leadData.companyName || leadData.jobTitle || "Lead";
        }
      } else if (leadType === "maps_lead") {
        leadData = await prisma.mapsLead.findUnique({ where: { id } }).catch(() => null);
        if (leadData) {
          contactPhone = contactPhone || leadData.phone;
          recipientName = recipientName || leadData.businessName;
        }
      } else if (leadType === "icp_prospect") {
        leadData = await prisma.icpProspect.findUnique({ where: { id } }).catch(() => null);
        if (leadData) {
          recipientName = recipientName || leadData.companyName;
          if (leadData.contacts && !contactPhone) {
            try {
              const contacts = JSON.parse(leadData.contacts);
              if (contacts.length > 0 && contacts[0].phone) {
                contactPhone = contacts[0].phone;
              }
            } catch (e) {}
          }
        }
      }

      if (!contactPhone) {
        contactPhone = id;
      }
      if (!recipientName) {
        recipientName = input.customName || `Direct Lead (+${id.replace(/[^\d]/g, "")})`;
      }

      const rawDigits = contactPhone.replace(/[^\d]/g, "");
      const jid = rawDigits.endsWith("@c.us") ? rawDigits : `${rawDigits}@c.us`;

      let initialHook = "";
      if (input.customHook && input.customHook.trim()) {
        initialHook = input.customHook.trim();
      } else if (leadType === "icp_prospect" && leadData?.outreachAngle && leadData.outreachAngle.trim()) {
        initialHook = leadData.outreachAngle.trim();
      } else {
        const leadMock = {
          contactPhone,
          phone: contactPhone,
          recipientName,
          name: recipientName,
          companyName: input.customCompany || leadData?.companyName || recipientName,
          jobTitle: input.customJobTitle || leadData?.jobTitle || leadData?.role,
          sector: input.customSector || leadData?.sector || leadData?.niche,
        };
        initialHook = this.generateInitialHook(leadMock, leadType, settings.slangEnabled);
      }

      const outreach = await prisma.whatsAppOutreach.create({
        data: {
          leadId: id,
          leadType,
          contactPhone: jid,
          recipientName,
          status: "queued",
          initialHook,
          sessionId: session.id,
        },
      });

      if (leadData) {
        try {
          if (leadType === "lead") {
            await prisma.lead.update({ where: { id }, data: { status: "whatsapp_queued" } });
          } else if (leadType === "maps_lead") {
            await prisma.mapsLead.update({ where: { id }, data: { status: "whatsapp_queued" } });
          } else if (leadType === "icp_prospect") {
            await prisma.icpProspect.update({ where: { id }, data: { status: "whatsapp_queued" } });
          }
        } catch (e) {}
      }

      if (input.autoSend !== false) {
        try {
          await enqueueSend({
            outreachId: outreach.id,
            chatId: jid,
            text: initialHook,
            kind: "hook",
          });
          await drainQueueOnce();
          outreach.status = "sent";
        } catch (err: any) {
          console.warn(`[WhatsAppService] Could not auto-send hook for ${jid}:`, err?.message);
        }
      } else {
        try {
          await enqueueSend({
            outreachId: outreach.id,
            chatId: jid,
            text: initialHook,
            kind: "hook",
          });
        } catch (err) {
          console.warn(`[WhatsAppService] Could not enqueue hook for ${jid}: ${err}`);
        }
      }

      createdOutreaches.push(outreach);
    }
    return {
      success: true,
      connectedCount: createdOutreaches.length,
      queuedCount: createdOutreaches.length,
      outreaches: createdOutreaches,
    };
  }

  public static applyAntiBanPersonalization(text: string): string {
    if (!text) return text;

    const spinText = text.replace(/\{([^{}]+)\}/g, (_, choices) => {
      const parts = choices.split("|");
      return parts[Math.floor(Math.random() * parts.length)].trim();
    });

    const zwChars = ["\u200B", "\u200C", "\u200D"];
    const randomZw = Array.from({ length: 1 + Math.floor(Math.random() * 3) })
      .map(() => zwChars[Math.floor(Math.random() * zwChars.length)])
      .join("");

    return spinText + randomZw;
  }

  private static generateInitialHook(lead: any, leadType: string, _slangEnabled: Boolean): string {
    const name = lead?.recipientName || lead?.name || lead?.contactName || "";
    const nameGreeting = name && name !== "Lead" && !name.startsWith("Direct Lead") ? ` ${name}` : "";

    if (leadType === "icp_prospect" || leadType === "csv_lead") {
      const company = lead.companyName || "your team";
      const sector = lead.sector || lead.niche || "your industry";
      return this.applyAntiBanPersonalization(
        `{Hi|Hello|Hey}${nameGreeting}! 👋\n\n` +
        `{Noticed|Saw|Following} ${company}'s {work|growth|activity} in ${sector} and wanted to reach out.\n\n` +
        `{Open to a quick chat this week?|Would you be open to connecting briefly?|Let me know if you'd like more details!}`
      );
    }

    if (leadType === "maps_lead") {
      const biz = lead.businessName || lead.name || "your business";
      const niche = lead.niche || "local services";
      const city = lead.city || "your area";
      return this.applyAntiBanPersonalization(
        `{Hi|Hello}${nameGreeting}! 👋\n\n` +
        `{Great presence|Impressive work|Saw your listing} for ${biz} in ${city} (${niche}).\n\n` +
        `{Would you be open to a quick chat?|Open to connecting briefly this week?|Let me know if you'd like to hear how we can help!}`
      );
    }

    const job = lead.jobTitle || lead.role || "your team";
    const company = lead.companyName || "your company";
    return this.applyAntiBanPersonalization(
      `{Hi|Hello}${nameGreeting}! 👋\n\n` +
      `{Saw|Noticed} ${company} is hiring for ${job} and wanted to introduce ourselves.\n\n` +
      `{Open to a quick chat?|Would you be open to connecting briefly?|Let me know if you'd like more info!}`
    );
  }

  static async getOutreaches() {
    return prisma.whatsAppOutreach.findMany({
      include: {
        messages: { orderBy: { createdAt: "asc" } },
        session: true,
      },
      orderBy: { updatedAt: "desc" },
    });
  }

  static async getRedisChats(limit = 100) {
    const { listActiveChats, getRecentMessages } = await import("@/lib/chat-store");
    const chats = await listActiveChats(limit);
    return Promise.all(
      chats.map(async (chat) => ({
        ...chat,
        recentMessages: await getRecentMessages(chat.jid, 10),
      }))
    );
  }

  static async sendMessage(outreachId: string, text: string) {
    const outreach = await prisma.whatsAppOutreach.findUnique({
      where: { id: outreachId },
      include: { session: true },
    });

    if (!outreach) throw new Error("Outreach conversation not found");

    const ready = await this.isSessionReady(outreach.session);
    if (!ready) {
      throw new Error("WhatsApp session is not connected — please check the Connection tab");
    }

    const settings = await this.getSettings();
    const apiKey = this.getOpenWaApiKey(settings.apiKey);
    const headers = this.getHeaders(apiKey);

    const { base, safe } = await this.resolveSafeGateway(this.getEffectiveGatewayUrl(settings.gatewayUrl));
    const sessionUuid = await this.resolveSessionUuid(outreach.session.sessionId, base, headers, {
      requireWorking: true,
    });

    const digits = outreach.contactPhone.replace(/[^\d]/g, "");
    const formattedChatId = outreach.contactPhone.endsWith("@g.us")
      ? outreach.contactPhone
      : `${digits}@c.us`;

    const { enforceDailyMessageQuota, incrementDailySentCount } = await import("@/lib/license/entitlements");
    const quota = await enforceDailyMessageQuota();
    if (!quota.allowed) {
      throw new Error(quota.error || "Daily license message limit reached.");
    }

    const res = await axios.post(
      `${base}/api/sessions/${sessionUuid}/messages/send-text`,
      { chatId: formattedChatId, text },
      {
        headers,
        timeout: 10000,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
      }
    );
    if (res.status >= 400) throw new Error(`OpenWA send failed (${res.status})`);
    await setLastSentAt(outreach.contactPhone);
    await incrementDailySentCount(1);

    const message = await prisma.whatsAppMessage.create({
      data: {
        outreachId: outreach.id,
        direction: "outbound",
        senderJid: "sdr_agent",
        body: text,
        msgType: "text",
      },
    });

    await prisma.whatsAppOutreach.update({
      where: { id: outreachId },
      data: { status: "sent", updatedAt: new Date() },
    });

    await recordChatMessage(
      outreach.contactPhone,
      { direction: "outbound", senderJid: "sdr_agent", body: text, msgType: "text" },
      { recipientName: outreach.recipientName || undefined, outreachId: outreach.id }
    );

    return message;
  }

  static getWebhookCallbackUrl(): string {
    if (process.env.WHATSAPP_WEBHOOK_URL && process.env.WHATSAPP_WEBHOOK_URL.trim()) {
      return process.env.WHATSAPP_WEBHOOK_URL.trim();
    }
    const port = process.env.PORT || "3000";
    return `http://127.0.0.1:${port}/api/whatsapp/webhook`;
  }

  static async ensureSessionWebhook(sessionIdOrUuid: string): Promise<{ registered: boolean; webhookUrl: string; error?: string }> {
    const webhookUrl = this.getWebhookCallbackUrl();
    try {
      const settings = await this.getSettings();
      const apiKey = this.getOpenWaApiKey(settings.apiKey);
      const headers = this.getHeaders(apiKey);
      const { base, safe } = await this.resolveSafeGateway(settings.gatewayUrl);
      const sessionUuid = await this.resolveSessionUuid(sessionIdOrUuid, base, headers);

      const webhookSecret = getOrCreateWebhookSecret();
      const listRes = await axios.get(`${base}/api/sessions/${encodeURIComponent(sessionUuid)}/webhooks`, {
        headers,
        timeout: 5000,
        maxRedirects: 0,
        httpAgent: safe.httpAgent,
        httpsAgent: safe.httpsAgent,
        validateStatus: () => true,
      });
      const existing = Array.isArray(listRes.data) ? listRes.data : (listRes.data?.webhooks || []);
      const matching = existing.find((w: any) => w?.url === webhookUrl);
      if (matching) {
        if (matching.id) {
          await axios.patch(
            `${base}/api/sessions/${encodeURIComponent(sessionUuid)}/webhooks/${encodeURIComponent(matching.id)}`,
            {
              active: true,
              events: ["message.received", "message.sent", "session.status"],
              secret: webhookSecret,
            },
            { headers, timeout: 5000, maxRedirects: 0, validateStatus: () => true }
          ).catch(() => {});
        }
        return { registered: true, webhookUrl };
      }

      const createRes = await axios.post(
        `${base}/api/sessions/${encodeURIComponent(sessionUuid)}/webhooks`,
        {
          url: webhookUrl,
          events: ["message.received", "message.sent", "session.status"],
          retryCount: 3,
          secret: webhookSecret,
        },
        {
          headers,
          timeout: 5000,
          maxRedirects: 0,
          httpAgent: safe.httpAgent,
          httpsAgent: safe.httpsAgent,
          validateStatus: () => true,
        }
      );

      if (createRes.status >= 400) {
        return {
          registered: false,
          webhookUrl,
          error: createRes.data?.message || `HTTP ${createRes.status}`,
        };
      }
      return { registered: true, webhookUrl };
    } catch (err: any) {
      return { registered: false, webhookUrl, error: err?.message || "Webhook sync failed" };
    }
  }
}
