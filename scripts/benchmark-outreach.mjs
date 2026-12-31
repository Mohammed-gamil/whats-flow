#!/usr/bin/env node
/**
 * Repeatable local benchmark comparing legacy unpaginated outreach loading
 * (all outreaches + all nested messages + duplicated session with 20 KB QR & API key)
 * against the paginated summary query + on-demand thread query.
 *
 * Usage: node scripts/benchmark-outreach.mjs
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { PrismaClient } from "@prisma/client";

const OUTREACH_COUNT = 200;
const MESSAGES_PER_OUTREACH = 50;
const PAGE_LIMIT = 50;
const QR_BASE64_BYTES = 20 * 1024; // 20 KB base64 QR data URL
const WARMUP_RUNS = 3;
const BENCH_RUNS = 25;

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${bytes} B`;
}

async function measure(label, fn) {
  for (let i = 0; i < WARMUP_RUNS; i++) {
    await fn();
  }

  const timesMs = [];
  let lastPayload = "";
  let lastMessageCount = 0;
  let lastOutreachCount = 0;

  for (let i = 0; i < BENCH_RUNS; i++) {
    const start = performance.now();
    const res = await fn();
    const json = JSON.stringify(res.payload);
    const elapsed = performance.now() - start;
    timesMs.push(elapsed);
    lastPayload = json;
    lastMessageCount = res.messageCount;
    lastOutreachCount = res.outreachCount;
  }

  const sorted = [...timesMs].sort((a, b) => a - b);
  const bytes = Buffer.byteLength(lastPayload, "utf8");
  const hasQr = lastPayload.includes("qrCodeUrl");
  const hasApiKey = lastPayload.includes("apiKey");

  return {
    label,
    outreachCount: lastOutreachCount,
    messageCount: lastMessageCount,
    bytes,
    medianMs: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    hasQr,
    hasApiKey,
  };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "whats-flow-bench-"));
  const dbPath = path.join(tmpDir, "bench.db");
  const dbUrl = `file:${dbPath}`;

  console.log(`Seeding temporary SQLite database at ${dbPath}...`);
  console.log(
    `Dataset: ${OUTREACH_COUNT} outreaches x ${MESSAGES_PER_OUTREACH} messages (${
      OUTREACH_COUNT * MESSAGES_PER_OUTREACH
    } total messages) + ${formatBytes(QR_BASE64_BYTES)} base64 qrCodeUrl`
  );

  let prisma;
  try {
    execSync("npx prisma db push --skip-generate --accept-data-loss", {
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: "pipe",
    });

    prisma = new PrismaClient({
      datasources: { db: { url: dbUrl } },
    });

    const qrBase64 = `data:image/png;base64,${"A".repeat(QR_BASE64_BYTES)}`;
    const session = await prisma.whatsAppSession.create({
      data: {
        sessionId: "bench-session-1",
        engine: "whatsapp-web.js",
        phoneNumber: "201000000000",
        status: "WORKING",
        qrCodeUrl: qrBase64,
        apiKey: "secret-benchmark-api-key-1234567890",
      },
    });

    const statuses = ["queued", "sent", "replied", "closed"];
    const baseTime = Date.now() - 1000 * 60 * 60 * 24;

    const outreachIds = [];
    for (let i = 0; i < OUTREACH_COUNT; i++) {
      const updatedAt = new Date(baseTime + i * 1000);
      const outreach = await prisma.whatsAppOutreach.create({
        data: {
          leadId: `lead_${i}`,
          leadType: "lead",
          contactPhone: `2010${String(10000000 + i)}@c.us`,
          recipientName: `Benchmark Contact ${i}`,
          status: statuses[i % statuses.length],
          initialHook: `Hi Contact ${i}, quick question about automating your workflow.`,
          sessionId: session.id,
          createdAt: updatedAt,
          updatedAt,
        },
      });
      outreachIds.push(outreach.id);

      const messagesData = Array.from({ length: MESSAGES_PER_OUTREACH }, (_, m) => ({
        outreachId: outreach.id,
        direction: m % 2 === 0 ? "outbound" : "inbound",
        senderJid: m % 2 === 0 ? "sdr_agent" : outreach.contactPhone,
        body: `Message #${m + 1} in conversation ${i}: discussing AI workflow readiness and pricing options.`,
        msgType: "text",
        createdAt: new Date(updatedAt.getTime() + m * 1000),
      }));

      await prisma.whatsAppMessage.createMany({ data: messagesData });
    }

    const sampleOutreachId = outreachIds[OUTREACH_COUNT - 1];

    // 1. BEFORE: legacy unpaginated query with all messages and session: true
    const before = await measure("BEFORE (unpaginated + all messages + session)", async () => {
      const outreaches = await prisma.whatsAppOutreach.findMany({
        include: {
          messages: { orderBy: { createdAt: "asc" } },
          session: true,
        },
        orderBy: { updatedAt: "desc" },
      });
      const messageCount = outreaches.reduce((sum, o) => sum + o.messages.length, 0);
      return {
        payload: { success: true, outreaches },
        outreachCount: outreaches.length,
        messageCount,
      };
    });

    // 2. AFTER: paginated summary query (limit 50, latest 1 message, no session, plus queuedCount)
    const afterList = await measure(
      `AFTER (paginated limit=${PAGE_LIMIT} + take:1 message + no session)`,
      async () => {
        const [rows, queuedCount] = await Promise.all([
          prisma.whatsAppOutreach.findMany({
            take: PAGE_LIMIT + 1,
            include: {
              messages: { orderBy: { createdAt: "desc" }, take: 1 },
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
          }),
          prisma.whatsAppOutreach.count({ where: { status: "queued" } }),
        ]);
        const hasMore = rows.length > PAGE_LIMIT;
        const outreaches = hasMore ? rows.slice(0, PAGE_LIMIT) : rows;
        const nextCursor = hasMore ? outreaches[outreaches.length - 1].id : null;
        const messageCount = outreaches.reduce((sum, o) => sum + o.messages.length, 0);
        return {
          payload: { success: true, outreaches, nextCursor, hasMore, queuedCount },
          outreachCount: outreaches.length,
          messageCount,
        };
      }
    );

    // 3. AFTER: on-demand single outreach thread query (no session)
    const afterThread = await measure(
      "AFTER (on-demand GET /api/whatsapp/outreach/[id])",
      async () => {
        const outreach = await prisma.whatsAppOutreach.findUnique({
          where: { id: sampleOutreachId },
          include: {
            messages: { orderBy: { createdAt: "asc" } },
          },
        });
        return {
          payload: { success: true, outreach },
          outreachCount: outreach ? 1 : 0,
          messageCount: outreach ? outreach.messages.length : 0,
        };
      }
    );

    console.log("\n=== Outreach Query + JSON Serialization Benchmark ===");
    for (const r of [before, afterList, afterThread]) {
      console.log(`\n${r.label}`);
      console.log(`  Outreaches serialized : ${r.outreachCount}`);
      console.log(`  Messages serialized   : ${r.messageCount}`);
      console.log(`  Payload size          : ${formatBytes(r.bytes)} (${r.bytes.toLocaleString()} bytes)`);
      console.log(`  Median (p50) latency  : ${r.medianMs.toFixed(2)} ms`);
      console.log(`  p95 latency           : ${r.p95Ms.toFixed(2)} ms`);
      console.log(`  Contains qrCodeUrl    : ${r.hasQr}`);
      console.log(`  Contains apiKey       : ${r.hasApiKey}`);
    }

    const byteReductionPct = ((1 - afterList.bytes / before.bytes) * 100).toFixed(2);
    const p95Speedup = (before.p95Ms / Math.max(afterList.p95Ms, 0.01)).toFixed(2);
    console.log("\n=== Summary ===");
    console.log(
      `List poll payload reduction : ${formatBytes(before.bytes)} -> ${formatBytes(
        afterList.bytes
      )} (-${byteReductionPct}%)`
    );
    console.log(
      `List poll messages          : ${before.messageCount} -> ${afterList.messageCount}`
    );
    console.log(
      `List poll p95 latency       : ${before.p95Ms.toFixed(2)} ms -> ${afterList.p95Ms.toFixed(
        2
      )} ms (${p95Speedup}x faster)`
    );
  } finally {
    if (prisma) await prisma.$disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
