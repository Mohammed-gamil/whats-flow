#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Repeatable local benchmark for WhatsApp inbound webhook latency.
 *
 * Seeds 10,000 WhatsAppOutreach rows in a temporary SQLite database,
 * starts a local mock calendar endpoint (500ms simulated latency) and
 * mock LLM endpoint, verifies SQLite EXPLAIN QUERY PLAN, and compares
 * baseline vs. post-fix query counts, p50, and p95 handler durations.
 *
 * Usage:
 *   node scripts/benchmark-inbound-latency.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const Module = require("module");
const { execSync } = require("child_process");
const { performance } = require("perf_hooks");
const ts = require("typescript");

const REPO_ROOT = path.resolve(__dirname, "..");
const BENCH_DB_PATH = path.join(os.tmpdir(), `whats-flow-bench-${process.pid}.db`);
const DATABASE_URL = `file:${BENCH_DB_PATH}`;
const SEED_COUNT = 10_000;
const ITERATIONS = 15;
const CALENDAR_DELAY_MS = 500;

process.env.DATABASE_URL = DATABASE_URL;
process.env.REDIS_URL = "redis://127.0.0.1:1"; // Force instant in-memory KV fallback

// Register lightweight TypeScript + @/ path alias loader for importing src/*
const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith("@/")) {
    const resolved = path.join(REPO_ROOT, "src", request.slice(2));
    return originalResolveFilename.call(this, resolved, parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

require.extensions[".ts"] = function (mod, filename) {
  const source = fs.readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: filename,
  });
  mod._compile(outputText, filename);
};

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function startMockServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url && req.url.startsWith("/calendar")) {
        setTimeout(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              success: true,
              slots: [
                {
                  isoStart: "2026-06-01T11:00:00.000Z",
                  isoEnd: "2026-06-01T11:30:00.000Z",
                  formatted: "Mon 6/1 @ 11:00 AM",
                },
              ],
            })
          );
        }, CALENDAR_DELAY_MS);
        return;
      }

      if (req.url && req.url.startsWith("/llm")) {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: "Our platform starts at $99/month for B2B workflow automation.",
                  },
                },
              ],
            })
          );
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function seedDatabase(prisma, baseUrl) {
  await prisma.whatsAppSession.create({
    data: {
      id: "bench-session",
      sessionId: "bench-session-1",
      status: "WORKING",
    },
  });

  await prisma.whatsAppSetting.create({
    data: {
      id: "default",
      autoReply: true,
      systemPrompt: "You are a concise B2B AI sales assistant.",
    },
  });

  await prisma.systemSetting.create({
    data: {
      id: "default",
      llmProvider: "custom",
      llmApiKey: "sk-bench-valid-key-1234567890",
      llmModel: "gpt-4o-mini",
      llmBaseUrl: `${baseUrl}/llm`,
      llmCustomPrompt: `GOOGLE_CALENDAR_URL=${baseUrl}/calendar`,
    },
  });

  const nowIso = new Date().toISOString();
  const batchSize = 500;
  for (let start = 0; start < SEED_COUNT; start += batchSize) {
    const end = Math.min(SEED_COUNT, start + batchSize);
    const values = [];
    for (let i = start; i < end; i++) {
      const digits = `2010${String(i).padStart(8, "0")}`;
      const id = `outreach-${i}`;
      const leadId = `lead-${i}`;
      const contactPhone = `${digits}@c.us`;
      const name = `Prospect ${i}`;
      values.push(
        `('${id}', '${leadId}', 'inbound', '${contactPhone}', '${name}', 'sent', 'Initial hook', 0, 0, 'bench-session', '${nowIso}', '${nowIso}')`
      );
    }
    await prisma.$executeRawUnsafe(
      `INSERT INTO WhatsAppOutreach (id, leadId, leadType, contactPhone, recipientName, status, initialHook, leadScore, isHumanHandled, sessionId, createdAt, updatedAt) VALUES ${values.join(",")}`
    );
  }
}

async function main() {
  const { server, baseUrl } = await startMockServer();
  let prisma;

  try {
    console.log(`[bench] Creating temp SQLite DB at ${BENCH_DB_PATH}...`);
    execSync("npx prisma db push --skip-generate --accept-data-loss", {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL },
      stdio: "pipe",
    });

    const { PrismaClient } = require("@prisma/client");
    prisma = new PrismaClient({
      datasources: { db: { url: DATABASE_URL } },
      log: [{ emit: "event", level: "query" }],
    });

    let activeQueryCount = 0;
    prisma.$on("query", (e) => {
      const q = (e.query || "").trim().toUpperCase();
      if (
        q.startsWith("SELECT") ||
        q.startsWith("INSERT") ||
        q.startsWith("UPDATE") ||
        q.startsWith("DELETE")
      ) {
        activeQueryCount += 1;
      }
    });

    // Inject benchmark Prisma client into globalThis so src/lib/prisma.ts reuses it
    globalThis.prisma = prisma;

    console.log(`[bench] Seeding ${SEED_COUNT.toLocaleString()} WhatsAppOutreach rows...`);
    const seedStart = performance.now();
    await seedDatabase(prisma, baseUrl);
    console.log(`[bench] Seeded in ${(performance.now() - seedStart).toFixed(0)}ms.\n`);

    // 1. Verify EXPLAIN QUERY PLAN
    const targetDigits = `2010${String(SEED_COUNT - 1).padStart(8, "0")}`;
    const targetJid = `${targetDigits}@c.us`;

    const baselinePlan = await prisma.$queryRawUnsafe(
      `EXPLAIN QUERY PLAN SELECT * FROM WhatsAppOutreach WHERE (contactPhone LIKE '%${targetDigits}%' OR contactPhone = '${targetJid}') LIMIT 1`
    );
    const postFixPlan = await prisma.$queryRawUnsafe(
      `EXPLAIN QUERY PLAN SELECT * FROM WhatsAppOutreach WHERE contactPhone IN ('${targetJid}', '${targetDigits}@s.whatsapp.net', '${targetDigits}') LIMIT 1`
    );

    console.log("=== SQLite EXPLAIN QUERY PLAN ===");
    console.log("Baseline (contains / LIKE '%digits%'):");
    for (const row of baselinePlan) console.log("  ", row.detail);
    console.log("Post-fix (exact IN candidates):");
    for (const row of postFixPlan) console.log("  ", row.detail);
    console.log("");

    const postFixPlanText = postFixPlan.map((r) => r.detail).join(" | ");
    if (postFixPlanText.includes("SCAN WhatsAppOutreach")) {
      throw new Error(`Post-fix query plan unexpectedly scanned table: ${postFixPlanText}`);
    }
    if (!postFixPlanText.includes("WhatsAppOutreach_contactPhone_idx")) {
      throw new Error(`Post-fix query plan did not use contactPhone index: ${postFixPlanText}`);
    }

    // Load real app modules after globalThis.prisma is set
    const axios = require("axios");
    const chatStore = require("../src/lib/chat-store");
    const sendQueue = require("../src/services/send-queue");
    sendQueue.startSendWorker = async () => {};
    sendQueue.enqueueSend = async () => ({ id: "bench-job" });
    const qualifier = require("../src/services/whatsapp-lead-qualifier");
    qualifier.applyLeadScore = async () => ({ qualified: false, newScore: 0 });

    const { ProcessInboundWebhookUseCase } = require("../src/application/whatsapp/process-inbound-webhook.use-case");
    const { CalendarBookingService } = require("../src/services/calendar-booking-service");

    // 2. Benchmark Baseline (pre-fix behavior on the same 10,000-row SQLite DB)
    const baselineDurations = [];
    const baselineQueryCounts = [];

    for (let i = 0; i < ITERATIONS; i++) {
      const idx = SEED_COUNT - 1 - i;
      const digits = `2010${String(idx).padStart(8, "0")}`;
      const fromJid = `${digits}@c.us`;
      const body = "What is your pricing for enterprise plans?";

      activeQueryCount = 0;
      const t0 = performance.now();

      // Pre-fix full-table contains scan
      const outreach = await prisma.whatsAppOutreach.findFirst({
        where: { OR: [{ contactPhone: { contains: digits } }, { contactPhone: fromJid }] },
        include: { session: true },
      });
      // Pre-fix sequential writes & reads
      await prisma.whatsAppMessage.create({
        data: {
          outreachId: outreach.id,
          direction: "inbound",
          senderJid: fromJid,
          body,
          msgType: "text",
          waMessageId: `base-msg-${i}`,
        },
      });
      await chatStore.getChatMeta(outreach.contactPhone);
      await chatStore.recordChatMessage(
        fromJid,
        { direction: "inbound", senderJid: fromJid, body, msgType: "text" },
        { recipientName: outreach.recipientName, outreachId: outreach.id }
      );
      await prisma.whatsAppOutreach.update({
        where: { id: outreach.id },
        data: { status: "replied", updatedAt: new Date() },
      });
      await prisma.whatsAppSetting.findUnique({ where: { id: "default" } });

      // Pre-fix duplicate sequential queries in WhatsAppAiAgent.generateReply
      await prisma.whatsAppMessage.findMany({
        where: { outreachId: outreach.id },
        orderBy: { createdAt: "asc" },
        take: 15,
      });
      await prisma.whatsAppOutreach.findUnique({ where: { id: outreach.id } }); // buildLeadContext
      await prisma.whatsAppOutreach.findUnique({ where: { id: outreach.id } }); // generateDossier
      await prisma.whatsAppSetting.findUnique({ where: { id: "default" } }); // duplicate setting
      await prisma.systemSetting.findUnique({ where: { id: "default" } }); // sysSetting

      // Pre-fix unconditional calendar fetch (also re-queries systemSetting)
      await CalendarBookingService.getAvailableSlots();

      // LLM call + outbound persist
      await axios.post(`${baseUrl}/llm`, { model: "gpt-4o-mini", messages: [{ role: "user", content: body }] });
      await prisma.whatsAppMessage.create({
        data: {
          outreachId: outreach.id,
          direction: "outbound",
          senderJid: "ai_sales_agent",
          body: "Our platform starts at $99/month.",
          msgType: "text",
        },
      });

      baselineDurations.push(performance.now() - t0);
      baselineQueryCounts.push(activeQueryCount);
    }

    // 3. Benchmark Post-fix (actual ProcessInboundWebhookUseCase.execute)
    const postFixDurations = [];
    const postFixQueryCounts = [];

    for (let i = 0; i < ITERATIONS; i++) {
      const idx = SEED_COUNT - 1 - i;
      const digits = `2010${String(idx).padStart(8, "0")}`;
      const fromJid = `${digits}@c.us`;

      activeQueryCount = 0;
      const t0 = performance.now();

      const res = await ProcessInboundWebhookUseCase.execute({
        payload: {
          event: "message",
          data: {
            id: `postfix-msg-${i}`,
            from: fromJid,
            body: "What is your pricing for enterprise plans?",
          },
        },
      });

      if (!res.success || res.status !== "processed") {
        throw new Error(`Unexpected post-fix webhook result: ${JSON.stringify(res)}`);
      }

      postFixDurations.push(performance.now() - t0);
      postFixQueryCounts.push(activeQueryCount);
    }

    baselineDurations.sort((a, b) => a - b);
    postFixDurations.sort((a, b) => a - b);

    const avgBaseQueries =
      baselineQueryCounts.reduce((a, b) => a + b, 0) / baselineQueryCounts.length;
    const avgPostQueries =
      postFixQueryCounts.reduce((a, b) => a + b, 0) / postFixQueryCounts.length;

    const baseP50 = percentile(baselineDurations, 50);
    const baseP95 = percentile(baselineDurations, 95);
    const postP50 = percentile(postFixDurations, 50);
    const postP95 = percentile(postFixDurations, 95);

    console.log("=== Benchmark Results (10,000 rows, 500ms mocked calendar latency) ===");
    console.log(`Iterations per variant : ${ITERATIONS}`);
    console.log(
      `Baseline               : queries/msg=${avgBaseQueries.toFixed(1)} | p50=${baseP50.toFixed(1)}ms | p95=${baseP95.toFixed(1)}ms`
    );
    console.log(
      `Post-fix               : queries/msg=${avgPostQueries.toFixed(1)} | p50=${postP50.toFixed(1)}ms | p95=${postP95.toFixed(1)}ms`
    );
    console.log(
      `Improvement            : -${(avgBaseQueries - avgPostQueries).toFixed(1)} queries/msg | p50 ${(baseP50 / postP50).toFixed(1)}x faster | p95 ${(baseP95 / postP95).toFixed(1)}x faster`
    );
  } finally {
    if (prisma) await prisma.$disconnect();
    server.close();
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const f = `${BENCH_DB_PATH}${suffix}`;
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
}

main().catch((err) => {
  console.error("[bench] FAILED:", err);
  process.exit(1);
});
