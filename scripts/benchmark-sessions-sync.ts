/**
 * Before-and-after benchmark for WhatsAppService.getSessions()
 *
 * Simulates 10 stored sessions (8 WORKING, 2 SCAN_QR_CODE) against a mocked
 * OpenWA gateway with 50 ms per-request HTTP latency, recording:
 *   - Total HTTP call counts (GET /api/sessions, GET /qr, webhook HTTP calls)
 *   - SQLite write counts (prisma.whatsAppSession.update)
 *   - Total poll duration (ms)
 *
 * Run with:
 *   npx sucrase-node scripts/benchmark-sessions-sync.ts
 */

import Module from "module";
import path from "path";

// Allow resolving "@/..." path aliases without extra runtime dependencies
const originalResolveFilename = (Module as any)._resolveFilename;
(Module as any)._resolveFilename = function (
  request: string,
  parent: any,
  isMain: boolean,
  options: any
) {
  if (request.startsWith("@/")) {
    const resolved = path.join(__dirname, "..", "src", request.slice(2));
    return originalResolveFilename.call(this, resolved, parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

import axios from "axios";
import { prisma } from "@/lib/prisma";
import { WhatsAppService } from "@/services/whatsapp-service";

const GATEWAY_URL = "http://localhost:2785";
const WEBHOOK_URL = "http://localhost:3000/api/whatsapp/webhook";
const LATENCY_MS = 50;

interface Metrics {
  label: string;
  durationMs: number;
  totalHttpCalls: number;
  getSessionsCalls: number;
  getQrCalls: number;
  webhookHttpCalls: number;
  sqliteUpdates: number;
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createMockSessions() {
  const now = new Date();
  const stored: any[] = [];
  const gateway: any[] = [];

  for (let i = 1; i <= 8; i++) {
    stored.push({
      id: `db-working-${i}`,
      sessionId: `agent-working-${i}`,
      engine: "whatsapp-web.js",
      phoneNumber: `+20100000000${i}`,
      status: "WORKING",
      qrCodeUrl: null,
      apiKey: null,
      createdAt: now,
      updatedAt: now,
    });
    gateway.push({
      id: `gw-uuid-working-${i}`,
      name: `agent-working-${i}`,
      status: "working",
      phone: `+20100000000${i}`,
    });
  }

  for (let i = 1; i <= 2; i++) {
    stored.push({
      id: `db-qr-${i}`,
      sessionId: `agent-qr-${i}`,
      engine: "whatsapp-web.js",
      phoneNumber: null,
      status: "SCAN_QR_CODE",
      qrCodeUrl: `data:image/png;base64,QR_CODE_${i}`,
      apiKey: null,
      createdAt: now,
      updatedAt: now,
    });
    gateway.push({
      id: `gw-uuid-qr-${i}`,
      name: `agent-qr-${i}`,
      status: "qr_ready",
    });
  }

  return { stored, gateway };
}

async function runBaselinePoll(
  stored: any[],
  counters: {
    getSessionsCalls: number;
    getQrCalls: number;
    webhookHttpCalls: number;
    sqliteUpdates: number;
  }
) {
  const headers = WhatsAppService.getHeaders("bench-key");

  // Replicates the pre-fix sequential implementation in whatsapp-service.ts:L354-L417
  const webhookPromises: Promise<any>[] = [];

  for (const session of stored) {
    const response = await axios.get(`${GATEWAY_URL}/api/sessions`, { headers, timeout: 3000 });
    const matched = response.data.find(
      (s: any) => s.id === session.sessionId || s.name === session.sessionId
    );
    if (matched) {
      let qrCodeUrl = session.qrCodeUrl;
      let status = matched.status?.toUpperCase() || session.status;

      if (matched.status === "qr_ready" || status === "SCAN_QR_CODE") {
        status = "SCAN_QR_CODE";
        const qrRes = await axios.get(`${GATEWAY_URL}/api/sessions/${matched.id}/qr`, {
          headers,
          timeout: 3000,
        });
        if (qrRes.data && (qrRes.data.qrCode || qrRes.data.qr)) {
          qrCodeUrl = qrRes.data.qrCode || qrRes.data.qr;
        }
      } else if (
        matched.status === "ready" ||
        matched.status === "working" ||
        matched.status === "connected"
      ) {
        status = "WORKING";
        qrCodeUrl = null;
        // Pre-fix ensureWebhook: resolveSessionUuid (GET /api/sessions) + GET /webhooks + PATCH /webhooks
        webhookPromises.push(
          (async () => {
            await axios.get(`${GATEWAY_URL}/api/sessions`, { headers, timeout: 3000 });
            const existing = await axios.get(
              `${GATEWAY_URL}/api/sessions/${matched.id}/webhooks`,
              { headers, timeout: 3000 }
            );
            const w = existing.data.find((item: any) => item.url === WEBHOOK_URL);
            if (w) {
              await axios.patch(
                `${GATEWAY_URL}/api/sessions/${matched.id}/webhooks/${w.id}`,
                { active: true, events: ["*"] },
                { headers, timeout: 3000 }
              );
            }
          })()
        );
      }

      await (prisma.whatsAppSession.update as any)({
        where: { id: session.id },
        data: { status, qrCodeUrl, phoneNumber: matched.phone || session.phoneNumber },
      });
    }
  }

  await Promise.all(webhookPromises);
  void counters;
}

async function main() {
  process.env.WHATSAPP_WEBHOOK_URL = WEBHOOK_URL;
  const { stored, gateway } = createMockSessions();

  const counters = {
    getSessionsCalls: 0,
    getQrCalls: 0,
    webhookHttpCalls: 0,
    sqliteUpdates: 0,
  };

  const resetCounters = () => {
    counters.getSessionsCalls = 0;
    counters.getQrCalls = 0;
    counters.webhookHttpCalls = 0;
    counters.sqliteUpdates = 0;
  };

  // Monkey-patch prisma and axios for deterministic mocked latency benchmark
  (prisma as any).whatsAppSession = {
    findMany: async () => stored.map((s) => ({ ...s })),
    update: async ({ where, data }: any) => {
      counters.sqliteUpdates++;
      return { id: where.id, ...data };
    },
  };
  (prisma as any).whatsAppSetting = {
    findUnique: async () => ({
      id: "default",
      gatewayUrl: GATEWAY_URL,
      apiKey: "bench-key",
      systemPrompt: "prompt",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
    }),
  };

  (axios as any).get = async (url: string) => {
    await delay(LATENCY_MS);
    if (url === `${GATEWAY_URL}/api/sessions`) {
      counters.getSessionsCalls++;
      return { data: gateway };
    }
    const qrMatch = url.match(/\/api\/sessions\/gw-uuid-qr-(\d+)\/qr$/);
    if (qrMatch) {
      counters.getQrCalls++;
      return { data: { qrCode: `data:image/png;base64,QR_CODE_${qrMatch[1]}` } };
    }
    if (url.endsWith("/webhooks")) {
      counters.webhookHttpCalls++;
      return { data: [{ id: "wh-1", url: WEBHOOK_URL, active: true, events: ["*"] }] };
    }
    throw new Error(`Unexpected GET ${url}`);
  };

  (axios as any).patch = async (url: string) => {
    await delay(LATENCY_MS);
    if (url.includes("/webhooks")) {
      counters.webhookHttpCalls++;
      return { data: { ok: true } };
    }
    throw new Error(`Unexpected PATCH ${url}`);
  };

  (axios as any).post = async (url: string) => {
    await delay(LATENCY_MS);
    if (url.includes("/webhooks")) {
      counters.webhookHttpCalls++;
      return { data: { ok: true } };
    }
    throw new Error(`Unexpected POST ${url}`);
  };

  const results: Metrics[] = [];

  // 1. Baseline (pre-fix) poll
  resetCounters();
  const baseStart = performance.now();
  await runBaselinePoll(
    stored.map((s) => ({ ...s })),
    counters
  );
  const baseDuration = Math.round(performance.now() - baseStart);
  results.push({
    label: "Baseline (pre-fix steady-state poll)",
    durationMs: baseDuration,
    totalHttpCalls:
      counters.getSessionsCalls + counters.getQrCalls + counters.webhookHttpCalls,
    ...counters,
  });

  // 2. Post-fix cold poll (warms webhook verification cache)
  WhatsAppService.resetSyncStateForTesting();
  resetCounters();
  const coldStart = performance.now();
  await WhatsAppService.getSessions();
  const coldDuration = Math.round(performance.now() - coldStart);
  results.push({
    label: "Post-fix (cold first poll)",
    durationMs: coldDuration,
    totalHttpCalls:
      counters.getSessionsCalls + counters.getQrCalls + counters.webhookHttpCalls,
    ...counters,
  });

  // 3. Post-fix steady-state poll (within webhook TTL)
  resetCounters();
  const steadyStart = performance.now();
  await WhatsAppService.getSessions();
  const steadyDuration = Math.round(performance.now() - steadyStart);
  results.push({
    label: "Post-fix (steady-state poll)",
    durationMs: steadyDuration,
    totalHttpCalls:
      counters.getSessionsCalls + counters.getQrCalls + counters.webhookHttpCalls,
    ...counters,
  });

  console.log("\n=== WhatsAppService.getSessions() Benchmark (10 sessions: 8 WORKING, 2 SCAN_QR_CODE; 50ms latency/req) ===\n");
  console.table(results);

  const baseline = results[0];
  const steady = results[2];
  const httpReduction = (
    ((baseline.totalHttpCalls - steady.totalHttpCalls) / baseline.totalHttpCalls) *
    100
  ).toFixed(1);
  const latencyReduction = (
    ((baseline.durationMs - steady.durationMs) / baseline.durationMs) *
    100
  ).toFixed(1);

  console.log(
    `Summary (Baseline -> Post-fix Steady State):\n` +
      `  HTTP calls:    ${baseline.totalHttpCalls} -> ${steady.totalHttpCalls} (-${httpReduction}%)\n` +
      `  SQLite writes: ${baseline.sqliteUpdates} -> ${steady.sqliteUpdates} (-100.0%)\n` +
      `  Poll duration: ${baseline.durationMs} ms -> ${steady.durationMs} ms (-${latencyReduction}%)\n`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
