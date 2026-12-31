import crypto from "crypto";
import { NextRequest } from "next/server";
import { middleware, config as middlewareConfig } from "@/middleware";
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  requireApiAuth,
  verifySessionToken,
  verifyBearerToken,
} from "@/lib/auth";
import * as loginRoute from "@/app/api/auth/login/route";
import * as logoutRoute from "@/app/api/auth/logout/route";
import * as sessionRoute from "@/app/api/auth/session/route";
import * as settingsRoute from "@/app/api/whatsapp/settings/route";
import * as chatsRoute from "@/app/api/whatsapp/chats/route";
import * as chatByIdRoute from "@/app/api/whatsapp/chats/[id]/route";
import * as outreachRoute from "@/app/api/whatsapp/outreach/route";
import * as outreachDossierRoute from "@/app/api/whatsapp/outreach/[id]/dossier/route";
import * as outreachSendQueuedRoute from "@/app/api/whatsapp/outreach/send-queued/route";
import * as sessionsProxyRoute from "@/app/api/whatsapp/sessions-proxy/route";
import * as sessionsRoute from "@/app/api/whatsapp/sessions/route";
import * as sessionsPairingRoute from "@/app/api/whatsapp/sessions/pairing-code/route";
import * as sessionsResetRoute from "@/app/api/whatsapp/sessions/reset/route";
import * as automationRunnerRoute from "@/app/api/whatsapp/automation-runner/route";
import * as connectLeadsRoute from "@/app/api/whatsapp/connect-leads/route";
import * as templatesRoute from "@/app/api/whatsapp/templates/route";
import * as webhookRoute from "@/app/api/whatsapp/webhook/route";
import * as webhookUseCase from "@/application/whatsapp/process-inbound-webhook.use-case";
import * as inboundWebhookQueue from "@/services/inbound-webhook-queue";
import { resetKvForTesting } from "@/lib/redis";
import { WhatsAppService } from "@/services/whatsapp-service";
import * as chatStore from "@/lib/chat-store";

const TEST_SESSION_SECRET = "test-session-secret-0123456789abcdef0123456789abcdef";
const TEST_API_TOKEN = "test-machine-api-token-9876543210fedcba";
const TEST_ADMIN_USER = "operator";
const TEST_ADMIN_PASS = "Sup3rS3cur3!Pass";
const TEST_WEBHOOK_SECRET = "test-webhook-hmac-secret-abcdef";

const ORIGINAL_ENV = { ...process.env };

function setAuthEnv() {
  process.env.AUTH_SESSION_SECRET = TEST_SESSION_SECRET;
  process.env.AUTH_API_TOKEN = TEST_API_TOKEN;
  process.env.AUTH_ADMIN_USERNAME = TEST_ADMIN_USER;
  process.env.AUTH_ADMIN_PASSWORD = TEST_ADMIN_PASS;
  process.env.WHATSAPP_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
}

function clearAuthEnv() {
  delete process.env.AUTH_SESSION_SECRET;
  delete process.env.AUTH_API_TOKEN;
  delete process.env.AUTH_ADMIN_USERNAME;
  delete process.env.AUTH_ADMIN_PASSWORD;
  delete process.env.WHATSAPP_WEBHOOK_SECRET;
}

describe("Fail-closed authentication middleware and route guards", () => {
  beforeEach(() => {
    setAuthEnv();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...ORIGINAL_ENV };
  });

  it("configures middleware matcher for /api/whatsapp/:path*", () => {
    expect(middlewareConfig.matcher).toContain("/api/whatsapp/:path*");
  });

  describe("Unauthenticated probes (5 core security probes + all 13 non-webhook routes)", () => {
    it("rejects all 5 security probes with HTTP 401 in middleware and route handlers without side effects", async () => {
      const getSettingsSpy = jest.spyOn(WhatsAppService, "getSettings");
      const updateSettingsSpy = jest.spyOn(WhatsAppService, "updateSettings");
      const getOutreachesSpy = jest.spyOn(WhatsAppService, "getOutreaches");
      const listChatsSpy = jest.spyOn(chatStore, "listActiveChats");

      const probes: Array<{
        name: string;
        makeReq: () => NextRequest;
        invokeHandler: (req: NextRequest) => Promise<Response>;
      }> = [
        {
          name: "POST /api/whatsapp/settings",
          makeReq: () =>
            new NextRequest("http://localhost:3000/api/whatsapp/settings", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Security-Probe": "unauth-check",
              },
              body: JSON.stringify({ systemPrompt: "unauth-probe-marker" }),
            }),
          invokeHandler: (req) => settingsRoute.POST(req),
        },
        {
          name: "GET /api/whatsapp/settings",
          makeReq: () =>
            new NextRequest("http://localhost:3000/api/whatsapp/settings", {
              method: "GET",
            }),
          invokeHandler: (req) => settingsRoute.GET(req),
        },
        {
          name: "GET /api/whatsapp/outreach",
          makeReq: () =>
            new NextRequest("http://localhost:3000/api/whatsapp/outreach", {
              method: "GET",
            }),
          invokeHandler: (req) => outreachRoute.GET(req),
        },
        {
          name: "GET /api/whatsapp/chats",
          makeReq: () =>
            new NextRequest("http://localhost:3000/api/whatsapp/chats", {
              method: "GET",
            }),
          invokeHandler: (req) => chatsRoute.GET(req),
        },
        {
          name: "POST /api/whatsapp/sessions-proxy",
          makeReq: () =>
            new NextRequest("http://localhost:3000/api/whatsapp/sessions-proxy", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "list" }),
            }),
          invokeHandler: (req) => sessionsProxyRoute.POST(req),
        },
      ];

      for (const probe of probes) {
        const mwRes = await middleware(probe.makeReq());
        expect(mwRes.status).toBe(401);

        const routeRes = await probe.invokeHandler(probe.makeReq());
        expect(routeRes.status).toBe(401);
      }

      expect(getSettingsSpy).not.toHaveBeenCalled();
      expect(updateSettingsSpy).not.toHaveBeenCalled();
      expect(getOutreachesSpy).not.toHaveBeenCalled();
      expect(listChatsSpy).not.toHaveBeenCalled();
    });

    it("rejects direct unauthenticated calls to every exported handler in all 13 non-webhook route files", async () => {
      const paramsPromise = Promise.resolve({ id: "test-id" });
      const calls: Array<Promise<Response>> = [
        automationRunnerRoute.GET(new NextRequest("http://localhost:3000/api/whatsapp/automation-runner")),
        automationRunnerRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/automation-runner", { method: "POST" })),
        chatsRoute.GET(new NextRequest("http://localhost:3000/api/whatsapp/chats")),
        chatByIdRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/chats/test-id", { method: "POST" }), { params: paramsPromise }),
        connectLeadsRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/connect-leads", { method: "POST" })),
        outreachRoute.GET(new NextRequest("http://localhost:3000/api/whatsapp/outreach")),
        outreachDossierRoute.GET(new NextRequest("http://localhost:3000/api/whatsapp/outreach/test-id/dossier"), { params: paramsPromise }),
        outreachDossierRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/outreach/test-id/dossier", { method: "POST" }), { params: paramsPromise }),
        outreachSendQueuedRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/outreach/send-queued", { method: "POST" })),
        sessionsProxyRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/sessions-proxy", { method: "POST" })),
        sessionsRoute.GET(new NextRequest("http://localhost:3000/api/whatsapp/sessions")),
        sessionsRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/sessions", { method: "POST" })),
        sessionsPairingRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/sessions/pairing-code", { method: "POST" })),
        sessionsResetRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/sessions/reset", { method: "POST" })),
        settingsRoute.GET(new NextRequest("http://localhost:3000/api/whatsapp/settings")),
        settingsRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/settings", { method: "POST" })),
        templatesRoute.GET(new NextRequest("http://localhost:3000/api/whatsapp/templates")),
        templatesRoute.POST(new NextRequest("http://localhost:3000/api/whatsapp/templates", { method: "POST" })),
      ];

      const responses = await Promise.all(calls);
      for (const res of responses) {
        expect(res.status).toBe(401);
      }
    });
  });

  describe("Fail-closed behavior when auth env vars are missing", () => {
    it("returns 401 on protected routes and 503 on /api/auth/login when auth config is unset", async () => {
      clearAuthEnv();

      const req = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
        headers: { Authorization: `Bearer ${TEST_API_TOKEN}` },
      });

      const mwRes = await middleware(req);
      expect(mwRes.status).toBe(401);

      const routeRes = await settingsRoute.GET(req);
      expect(routeRes.status).toBe(401);

      const loginReq = new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: TEST_ADMIN_USER, password: TEST_ADMIN_PASS }),
      });
      const loginRes = await loginRoute.POST(loginReq);
      expect(loginRes.status).toBe(503);
    });
  });

  describe("Login, session cookie, bearer token, and logout flows", () => {
    it("issues a signed HttpOnly SameSite=Lax cookie on valid login and allows authenticated requests", async () => {
      const badLogin = await loginRoute.POST(
        new NextRequest("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: TEST_ADMIN_USER, password: "wrong-password" }),
        })
      );
      expect(badLogin.status).toBe(401);

      const goodLogin = await loginRoute.POST(
        new NextRequest("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: TEST_ADMIN_USER, password: TEST_ADMIN_PASS }),
        })
      );
      expect(goodLogin.status).toBe(200);

      const setCookie = goodLogin.headers.get("set-cookie") || "";
      expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(setCookie.toLowerCase()).toContain("httponly");
      expect(setCookie.toLowerCase()).toContain("samesite=lax");

      const tokenMatch = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookie);
      expect(tokenMatch).not.toBeNull();
      const cookieToken = tokenMatch![1];

      expect(verifySessionToken(cookieToken)?.sub).toBe(TEST_ADMIN_USER);

      // Session endpoint confirms authenticated
      const sessionRes = await sessionRoute.GET(
        new NextRequest("http://localhost:3000/api/auth/session", {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}` },
        })
      );
      expect(sessionRes.status).toBe(200);

      // Middleware and route handler accept valid signed cookie
      jest.spyOn(WhatsAppService, "getSettings").mockResolvedValue({ id: "singleton" } as any);
      const authedReq = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}` },
      });
      const mwRes = await middleware(authedReq);
      expect(mwRes.status).toBe(200);

      const routeRes = await settingsRoute.GET(authedReq);
      expect(routeRes.status).toBe(200);

      // Tampered cookie is rejected
      const tamperedReq = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}tampered` },
      });
      expect((await middleware(tamperedReq)).status).toBe(401);
      expect(requireApiAuth(tamperedReq)?.status).toBe(401);

      // Logout clears cookie
      const logoutRes = await logoutRoute.POST();
      expect(logoutRes.status).toBe(200);
      expect((logoutRes.headers.get("set-cookie") || "").toLowerCase()).toContain("max-age=0");
    });

    it("authenticates programmatic callers with a valid bearer token and rejects invalid tokens", async () => {
      expect(verifyBearerToken(`Bearer ${TEST_API_TOKEN}`)).toBe(true);
      expect(verifyBearerToken("Bearer wrong-token")).toBe(false);
      expect(verifyBearerToken("Basic abc")).toBe(false);

      jest.spyOn(WhatsAppService, "getSettings").mockResolvedValue({ id: "singleton" } as any);

      const validReq = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
        headers: { Authorization: `Bearer ${TEST_API_TOKEN}` },
      });
      expect((await middleware(validReq)).status).toBe(200);
      expect((await settingsRoute.GET(validReq)).status).toBe(200);

      const invalidReq = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
        headers: { Authorization: "Bearer invalid-token" },
      });
      expect((await middleware(invalidReq)).status).toBe(401);
      expect((await settingsRoute.GET(invalidReq)).status).toBe(401);
    });

    it("rejects expired session tokens", async () => {
      const expiredPayload = Buffer.from(
        JSON.stringify({ sub: TEST_ADMIN_USER, iat: 1000, exp: 1001 }),
        "utf8"
      ).toString("base64url");
      const sig = crypto
        .createHmac("sha256", TEST_SESSION_SECRET)
        .update(expiredPayload)
        .digest("base64url");
      const expiredToken = `${expiredPayload}.${sig}`;

      const req = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${expiredToken}` },
      });
      expect((await middleware(req)).status).toBe(401);
      expect(requireApiAuth(req)?.status).toBe(401);
    });
  });

  describe("Webhook exemption and dedicated HMAC verification", () => {
    it("exempts only exact /api/whatsapp/webhook from user-session middleware", async () => {
      const exactWebhookReq = new NextRequest("http://localhost:3000/api/whatsapp/webhook", {
        method: "POST",
      });
      expect((await middleware(exactWebhookReq)).status).toBe(200);

      const similarPathReq = new NextRequest("http://localhost:3000/api/whatsapp/webhook-extra", {
        method: "POST",
      });
      expect((await middleware(similarPathReq)).status).toBe(401);
    });

    it("enforces HMAC-SHA256 verification on POST /api/whatsapp/webhook and fails closed without secret", async () => {
      process.env.WHATSAPP_WORKER_DISABLED = "true";
      resetKvForTesting();
      inboundWebhookQueue.resetInboundWorkerForTesting();
      const enqueueSpy = jest
        .spyOn(inboundWebhookQueue, "enqueueInboundWebhook")
        .mockResolvedValue({
          id: "job-1",
          payload: {},
          createdAt: Date.now(),
          attempts: 0,
        });

      const bodyStr = JSON.stringify({
        event: "message",
        data: {
          id: "auth-mw-msg-1",
          from: "201001234567@c.us",
          body: "Hello from signed webhook",
        },
      });

      // Missing signature -> 401
      const unauthWebhook = await webhookRoute.POST(
        new NextRequest("http://localhost:3000/api/whatsapp/webhook", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: bodyStr,
        })
      );
      expect(unauthWebhook.status).toBe(401);
      expect(enqueueSpy).not.toHaveBeenCalled();

      // Valid HMAC signature -> 202 queued asynchronously
      const validSig = `sha256=${crypto
        .createHmac("sha256", TEST_WEBHOOK_SECRET)
        .update(bodyStr, "utf8")
        .digest("hex")}`;
      const validWebhook = await webhookRoute.POST(
        new NextRequest("http://localhost:3000/api/whatsapp/webhook", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-OpenWA-Signature": validSig,
          },
          body: bodyStr,
        })
      );
      expect(validWebhook.status).toBe(202);
      expect(enqueueSpy).toHaveBeenCalledTimes(1);

      // Missing WHATSAPP_WEBHOOK_SECRET env -> fails closed with 503
      delete process.env.WHATSAPP_WEBHOOK_SECRET;
      const unconfiguredWebhook = await webhookRoute.POST(
        new NextRequest("http://localhost:3000/api/whatsapp/webhook", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-OpenWA-Signature": validSig,
          },
          body: bodyStr,
        })
      );
      expect(unconfiguredWebhook.status).toBe(503);
      expect(enqueueSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("Cross-runtime token compatibility (Node createSessionToken -> Edge middleware)", () => {
    it("verifies Node-signed session tokens inside Edge middleware", async () => {
      const token = createSessionToken("edge-compat-user");
      const req = new NextRequest("http://localhost:3000/api/whatsapp/chats", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
      });
      const res = await middleware(req);
      expect(res.status).toBe(200);
    });
  });
});
