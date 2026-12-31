import fs from "fs";
import os from "os";
import path from "path";
import { WhatsAppService } from "@/services/whatsapp-service";

describe("WhatsAppService API key caching and async resolution", () => {
  let tempDir: string;
  let cwdSpy: jest.SpyInstance;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-key-cache-"));
    cwdSpy = jest.spyOn(process, "cwd").mockReturnValue(tempDir);
    delete process.env.OPENWA_API_KEY;
    delete process.env.API_MASTER_KEY;
    WhatsAppService.clearOpenWaApiKeyCache();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
    WhatsAppService.clearOpenWaApiKeyCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("reads .api-key asynchronously and caches it for 30 seconds across async and sync callers", async () => {
    const keyDir = path.join(tempDir, "openwa", "data");
    const keyFile = path.join(keyDir, ".api-key");
    fs.mkdirSync(keyDir, { recursive: true });
    fs.writeFileSync(keyFile, "file_secret_key_v1\n", "utf-8");

    const readFileSpy = jest.spyOn(fs.promises, "readFile");
    const readFileSyncSpy = jest.spyOn(fs, "readFileSync");

    const first = await WhatsAppService.resolveOpenWaApiKey();
    expect(first).toBe("file_secret_key_v1");
    expect(readFileSpy).toHaveBeenCalledTimes(1);

    // Overwrite on disk; cached value should still be returned within 30s TTL
    fs.writeFileSync(keyFile, "file_secret_key_v2\n", "utf-8");

    const secondAsync = await WhatsAppService.resolveOpenWaApiKey();
    const secondSync = WhatsAppService.getOpenWaApiKey();
    expect(secondAsync).toBe("file_secret_key_v1");
    expect(secondSync).toBe("file_secret_key_v1");
    expect(readFileSpy).toHaveBeenCalledTimes(1);
    expect(readFileSyncSpy).not.toHaveBeenCalled();
  });

  it("refreshes the cached .api-key after the 30-second TTL expires", async () => {
    const keyDir = path.join(tempDir, "openwa", "data");
    const keyFile = path.join(keyDir, ".api-key");
    fs.mkdirSync(keyDir, { recursive: true });
    fs.writeFileSync(keyFile, "key_before_expiry", "utf-8");

    let now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);

    expect(await WhatsAppService.resolveOpenWaApiKey()).toBe("key_before_expiry");

    fs.writeFileSync(keyFile, "key_after_expiry", "utf-8");

    // Still within TTL (29.9s)
    now += 29_900;
    expect(await WhatsAppService.resolveOpenWaApiKey()).toBe("key_before_expiry");

    // Past 30s TTL
    now += 200;
    expect(await WhatsAppService.resolveOpenWaApiKey()).toBe("key_after_expiry");
  });

  it("preserves exact fallback order when no .api-key file exists", async () => {
    // Ensure candidate paths outside tempDir don't match by stubbing fs.promises.readFile to ENOENT
    jest.spyOn(fs.promises, "readFile").mockRejectedValue(
      Object.assign(new Error("ENOENT"), { code: "ENOENT" })
    );

    // 1. Fail-closed empty string when no file, env var, or settings key exists
    expect(await WhatsAppService.resolveOpenWaApiKey()).toBe("");

    // 2. settingsApiKey beats default
    expect(await WhatsAppService.resolveOpenWaApiKey("  settings_key  ")).toBe("settings_key");

    // 3. API_MASTER_KEY beats settingsApiKey
    process.env.API_MASTER_KEY = "  env_master_key  ";
    expect(await WhatsAppService.resolveOpenWaApiKey("settings_key")).toBe("env_master_key");

    // 4. OPENWA_API_KEY beats API_MASTER_KEY
    process.env.OPENWA_API_KEY = "  env_openwa_key  ";
    expect(await WhatsAppService.resolveOpenWaApiKey("settings_key")).toBe("env_openwa_key");

    // Sync getter reads from the same cache and preserves the same fallback order
    expect(WhatsAppService.getOpenWaApiKey("settings_key")).toBe("env_openwa_key");
  });
});
