import fs from "fs";
import axios from "axios";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret, maskSecret } from "@/lib/crypto-vault";
import { WhatsAppService } from "@/services/whatsapp-service";
import { GET as settingsGet, POST as settingsPost } from "@/server/api/whatsapp/settings/route";
import { getZohoAccessToken, getZohoConfig } from "@/lib/zoho-client";
import * as licenseGuard from "@/lib/license/guard";

describe("Settings API key masking and secret encryption at rest", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      LLM_VAULT_SECRET: "unit-test-vault-secret-0123456789abcdef",
    };
    WhatsAppService.clearOpenWaApiKeyCache();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    WhatsAppService.clearOpenWaApiKeyCache();
    jest.restoreAllMocks();
  });

  it("masks apiKey in GET /api/whatsapp/settings and never leaks plaintext", async () => {
    const markerKey = "MARKER_OPENWA_API_KEY_99887766";
    const encryptedKey = encryptSecret(markerKey);

    jest.spyOn(WhatsAppService, "getSettings").mockResolvedValue({
      id: "default",
      gatewayUrl: "http://localhost:2785",
      apiKey: encryptedKey,
      systemPrompt: "Hello",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
      updatedAt: new Date(),
    });

    const res = await settingsGet();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect("apiKey" in body.settings).toBe(false);
    expect(body.settings.hasApiKey).toBe(true);
    expect(body.settings.apiKeyMasked).toBe(maskSecret(markerKey));
    expect(JSON.stringify(body)).not.toContain(markerKey);
    expect(JSON.stringify(body)).not.toContain("enc:v1:");
  });

  it("gates POST /api/whatsapp/settings behind requireValidLicense()", async () => {
    jest.spyOn(licenseGuard, "requireValidLicense").mockResolvedValue({
      valid: false,
      status: { valid: false, code: "NO_LICENSE", error: "License required" } as any,
      response: NextResponse.json(
        { success: false, error: "License required", code: "NO_LICENSE" },
        { status: 402 }
      ),
    });

    const updateSpy = jest.spyOn(WhatsAppService, "updateSettings");

    const req = new NextRequest("http://127.0.0.1:3000/api/whatsapp/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ delaySeconds: 10 }),
    });

    const res = await settingsPost(req);
    expect(res.status).toBe(402);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("allows licensed POST, ignores masked apiKey placeholders, rejects unmasked injection, and returns masked response", async () => {
    const markerKey = "MARKER_OPENWA_API_KEY_99887766";
    const encryptedKey = encryptSecret(markerKey);

    jest.spyOn(licenseGuard, "requireValidLicense").mockResolvedValue({
      valid: true,
      status: { valid: true, code: "ACTIVE" } as any,
    });

    const updateSpy = jest.spyOn(WhatsAppService, "updateSettings").mockResolvedValue({
      id: "default",
      gatewayUrl: "http://localhost:2785",
      apiKey: encryptedKey,
      systemPrompt: "Updated prompt",
      delaySeconds: 12,
      autoReply: false,
      slangEnabled: true,
      updatedAt: new Date(),
    });

    // Masked placeholder + echoed read-only flags should be ignored cleanly
    const validReq = new NextRequest("http://127.0.0.1:3000/api/whatsapp/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        systemPrompt: "Updated prompt",
        delaySeconds: 12,
        autoReply: false,
        apiKey: maskSecret(markerKey),
        hasApiKey: true,
        apiKeyMasked: maskSecret(markerKey),
      }),
    });

    const validRes = await settingsPost(validReq);
    expect(validRes.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith({
      systemPrompt: "Updated prompt",
      delaySeconds: 12,
      autoReply: false,
    });

    const validBody = await validRes.json();
    expect("apiKey" in validBody.settings).toBe(false);
    expect(validBody.settings.hasApiKey).toBe(true);
    expect(validBody.settings.apiKeyMasked).toBe(maskSecret(markerKey));
    expect(JSON.stringify(validBody)).not.toContain(markerKey);

    // Unmasked apiKey or gatewayUrl injection must be rejected with 400
    const badReq = new NextRequest("http://127.0.0.1:3000/api/whatsapp/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        delaySeconds: 10,
        apiKey: "unmasked-injected-key",
      }),
    });
    const badRes = await settingsPost(badReq);
    expect(badRes.status).toBe(400);
  });

  it("encrypts apiKey when WhatsAppService.getSettings() creates or backfills and decrypts in getOpenWaApiKey()", async () => {
    const markerKey = "MARKER_OPENWA_API_KEY_99887766";
    process.env.OPENWA_API_KEY = markerKey;

    let storedData: any = null;
    jest.spyOn(prisma.whatsAppSetting, "findUnique").mockResolvedValue(null);
    jest.spyOn(prisma.whatsAppSetting, "create").mockImplementation((async (args: any) => {
      storedData = args.data;
      return {
        ...args.data,
        updatedAt: new Date(),
      };
    }) as any);

    await WhatsAppService.getSettings();

    expect(storedData).toBeTruthy();
    expect(storedData.apiKey).toMatch(/^enc:v2:/);
    expect(storedData.apiKey).not.toContain(markerKey);
    expect(decryptSecret(storedData.apiKey)).toBe(markerKey);

    // Decrypt when env var and local .api-key file are absent
    delete process.env.OPENWA_API_KEY;
    delete process.env.API_MASTER_KEY;
    WhatsAppService.clearOpenWaApiKeyCache();
    const origExistsSync = fs.existsSync;
    const existsSpy = jest.spyOn(fs, "existsSync").mockImplementation((p) => {
      if (String(p).endsWith(".api-key")) return false;
      return origExistsSync(p);
    });

    expect(WhatsAppService.getOpenWaApiKey(storedData.apiKey)).toBe(markerKey);
    // Legacy plaintext row remains readable
    expect(WhatsAppService.getOpenWaApiKey("LEGACY_PLAINTEXT_KEY_12345")).toBe(
      "LEGACY_PLAINTEXT_KEY_12345"
    );
    existsSpy.mockRestore();
  });

  it("re-encrypts legacy plaintext apiKey during WhatsAppService.updateSettings()", async () => {
    const legacyKey = "LEGACY_OPENWA_KEY_55443322";
    let capturedUpsert: any = null;

    jest.spyOn(prisma.whatsAppSetting, "findUnique").mockResolvedValue({
      id: "default",
      gatewayUrl: "http://localhost:2785",
      apiKey: legacyKey,
      systemPrompt: "Old",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
      updatedAt: new Date(),
    });

    jest.spyOn(prisma.whatsAppSetting, "upsert").mockImplementation((async (args: any) => {
      capturedUpsert = args;
      return {
        id: "default",
        gatewayUrl: "http://localhost:2785",
        apiKey: args.update.apiKey,
        systemPrompt: args.update.systemPrompt || "Old",
        delaySeconds: args.update.delaySeconds ?? 5,
        autoReply: args.update.autoReply ?? true,
        slangEnabled: true,
        updatedAt: new Date(),
      };
    }) as any);

    await WhatsAppService.updateSettings({ delaySeconds: 8 });

    expect(capturedUpsert.update.apiKey).toMatch(/^enc:v2:/);
    expect(decryptSecret(capturedUpsert.update.apiKey)).toBe(legacyKey);
    expect(capturedUpsert.create.apiKey).toMatch(/^enc:v2:/);
  });

  it("encrypts refreshed zohoAccessToken in getZohoAccessToken() and decrypts Zoho secrets in getZohoConfig()", async () => {
    const refreshedToken = "1000.marker_refreshed_zoho_access_token";
    jest.spyOn(axios, "post").mockResolvedValue({
      data: { access_token: refreshedToken },
    } as any);

    let updatedTokenValue = "";
    jest.spyOn(prisma.systemSetting, "update").mockImplementation((async (args: any) => {
      updatedTokenValue = args.data.zohoAccessToken;
      return {} as any;
    }) as any);

    const returnedToken = await getZohoAccessToken({
      zohoEnabled: true,
      zohoClientId: "client-id",
      zohoClientSecret: "client-secret",
      zohoRefreshToken: "refresh-token",
      zohoAccessToken: "",
      zohoDomain: "com",
      zohoModule: "Leads",
    });

    expect(returnedToken).toBe(refreshedToken);
    expect(updatedTokenValue).toMatch(/^enc:v2:/);
    expect(updatedTokenValue).not.toContain(refreshedToken);
    expect(decryptSecret(updatedTokenValue)).toBe(refreshedToken);

    // Encrypted Zoho secrets are decrypted transparently
    const encryptedSecret = encryptSecret("MARKER_ZOHO_SECRET_11223344");
    const encryptedRefresh = encryptSecret("MARKER_ZOHO_REFRESH_55667788");
    const encryptedAccess = encryptSecret(refreshedToken);

    jest.spyOn(prisma.systemSetting, "findUnique").mockResolvedValue({
      id: "default",
      zohoEnabled: true,
      zohoClientId: "zoho-client-id",
      zohoClientSecret: encryptedSecret,
      zohoRefreshToken: encryptedRefresh,
      zohoAccessToken: encryptedAccess,
      zohoDomain: "com",
      zohoModule: "Leads",
      zohoWebhookUrl: "",
    } as any);

    const cfg = await getZohoConfig();
    expect(cfg?.zohoClientSecret).toBe("MARKER_ZOHO_SECRET_11223344");
    expect(cfg?.zohoRefreshToken).toBe("MARKER_ZOHO_REFRESH_55667788");
    expect(cfg?.zohoAccessToken).toBe(refreshedToken);

    // Legacy plaintext Zoho secrets remain readable
    jest.spyOn(prisma.systemSetting, "findUnique").mockResolvedValue({
      id: "default",
      zohoEnabled: true,
      zohoClientId: "zoho-client-id",
      zohoClientSecret: "legacy-plain-secret",
      zohoRefreshToken: "legacy-plain-refresh",
      zohoAccessToken: "legacy-plain-access",
      zohoDomain: "eu",
      zohoModule: "Contacts",
      zohoWebhookUrl: "",
    } as any);

    const legacyCfg = await getZohoConfig();
    expect(legacyCfg?.zohoClientSecret).toBe("legacy-plain-secret");
    expect(legacyCfg?.zohoRefreshToken).toBe("legacy-plain-refresh");
    expect(legacyCfg?.zohoAccessToken).toBe("legacy-plain-access");
  });
});
