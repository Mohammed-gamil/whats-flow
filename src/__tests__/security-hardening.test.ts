import http from "http";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { WhatsAppService } from "@/services/whatsapp-service";
import { POST as sessionsProxyPost } from "@/app/api/whatsapp/sessions-proxy/route";

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const realExistsSync = fs.existsSync;

function mockMissingApiKeyFiles() {
  return jest.spyOn(fs, "existsSync").mockImplementation((p) => {
    if (String(p).endsWith(".api-key")) return false;
    return realExistsSync(p);
  });
}

describe("Security Hardening: Fail-Closed Secrets, Networking, SSRF Guard, and Non-Root Runner", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.OPENWA_API_KEY;
    delete process.env.API_MASTER_KEY;
    delete process.env.OPENWA_GATEWAY_URL;
    delete process.env.OPENWA_URL;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  describe("WhatsAppService.getOpenWaApiKey", () => {
    it("fails closed (returns empty string) when no key file, env var, or settings key exists", () => {
      mockMissingApiKeyFiles();
      expect(WhatsAppService.getOpenWaApiKey()).toBe("");
      expect(WhatsAppService.getOpenWaApiKey("")).toBe("");
    });

    it("returns OPENWA_API_KEY when set", () => {
      mockMissingApiKeyFiles();
      process.env.OPENWA_API_KEY = "test_openwa_key_abc";
      expect(WhatsAppService.getOpenWaApiKey()).toBe("test_openwa_key_abc");
    });

    it("returns API_MASTER_KEY when OPENWA_API_KEY is unset", () => {
      mockMissingApiKeyFiles();
      process.env.API_MASTER_KEY = "test_master_key_xyz";
      expect(WhatsAppService.getOpenWaApiKey()).toBe("test_master_key_xyz");
    });

    it("returns settingsApiKey when no file or env var is set", () => {
      mockMissingApiKeyFiles();
      expect(WhatsAppService.getOpenWaApiKey("settings_key_123")).toBe("settings_key_123");
    });
  });

  describe("POST /api/whatsapp/sessions-proxy", () => {
    let server: http.Server;
    let port: number;
    let receivedHeaders: http.IncomingHttpHeaders;

    beforeEach(async () => {
      receivedHeaders = {};
      server = http.createServer((req, res) => {
        receivedHeaders = req.headers;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify([]));
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          port = typeof addr === "object" && addr ? addr.port : 0;
          resolve();
        });
      });
      process.env.OPENWA_GATEWAY_URL = `http://127.0.0.1:${port}`;
      process.env.AUTH_API_TOKEN = "test_proxy_auth_token_2026";
    });

    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it("does not send any hardcoded X-API-Key or Authorization header when secrets are unset", async () => {
      mockMissingApiKeyFiles();

      const req = new NextRequest("http://127.0.0.1/api/whatsapp/sessions-proxy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer test_proxy_auth_token_2026",
        },
        body: JSON.stringify({ action: "list" }),
      });

      const res = await sessionsProxyPost(req);
      expect(res.status).toBe(200);
      expect(receivedHeaders["x-api-key"]).toBeUndefined();
      expect(receivedHeaders["authorization"]).toBeUndefined();
    });

    it("sends configured OPENWA_API_KEY when present", async () => {
      mockMissingApiKeyFiles();
      process.env.OPENWA_API_KEY = "valid_runtime_key_456";

      const req = new NextRequest("http://127.0.0.1/api/whatsapp/sessions-proxy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer test_proxy_auth_token_2026",
        },
        body: JSON.stringify({ action: "list" }),
      });

      const res = await sessionsProxyPost(req);
      expect(res.status).toBe(200);
      expect(receivedHeaders["x-api-key"]).toBe("valid_runtime_key_456");
      expect(receivedHeaders["authorization"]).toBe("Bearer valid_runtime_key_456");
    });
  });

  describe("Deployment & Infrastructure Configuration", () => {
    it("docker-compose.yml requires secrets, removes internal host ports, enables Redis auth, and enables SSRF guard", () => {
      const compose = fs.readFileSync(path.join(REPO_ROOT, "docker-compose.yml"), "utf-8");

      expect(compose).not.toContain("esmat_whatsapp_postgres_password_2026");
      expect(compose).not.toContain("esmat_whatsapp_master_key_2026");
      expect(compose).toContain("${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}");
      expect(compose).toContain("${REDIS_PASSWORD:?REDIS_PASSWORD is required}");
      expect(compose).toContain("${OPENWA_API_KEY:?OPENWA_API_KEY is required}");
      expect(compose).toContain("${API_MASTER_KEY:?API_MASTER_KEY is required}");
      expect(compose).toContain("--requirepass");
      expect(compose).toContain('WEBHOOK_SSRF_PROTECT: "true"');
      expect(compose).toContain('SSRF_ALLOWED_HOSTS: "app"');

      expect(compose).not.toMatch(/["']?5432:5432["']?/);
      expect(compose).not.toMatch(/["']?6379:6379["']?/);
      expect(compose).not.toMatch(/["']?2785:2785["']?/);
    });

    it("start.sh and deploy.sh do not use hardcoded secrets and enable SSRF guard", () => {
      const startSh = fs.readFileSync(path.join(REPO_ROOT, "start.sh"), "utf-8");
      const deploySh = fs.readFileSync(path.join(REPO_ROOT, "deploy.sh"), "utf-8");
      const envExample = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf-8");

      for (const content of [startSh, deploySh, envExample]) {
        expect(content).not.toContain("esmat_whatsapp_master_key_2026");
        expect(content).not.toContain("esmat_whatsapp_postgres_password_2026");
      }

      expect(startSh).toContain("openssl rand -hex 32");
      expect(startSh).toContain("WEBHOOK_SSRF_PROTECT=true");
      expect(startSh).toContain("SSRF_ALLOWED_HOSTS=localhost,127.0.0.1");
      expect(deploySh).toContain("openssl rand -hex 32");
    });

    it("Dockerfile runner stage executes as a non-root USER", () => {
      const dockerfile = fs.readFileSync(path.join(REPO_ROOT, "Dockerfile"), "utf-8");
      const runnerStage = dockerfile.split("AS runner")[1] || "";
      expect(runnerStage).toMatch(/^\s*USER\s+(?!root\b)\S+/m);
    });
  });
});
