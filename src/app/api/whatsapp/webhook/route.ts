import { NextRequest, NextResponse } from "next/server";
import { ProcessInboundWebhookUseCase } from "@/application/whatsapp/process-inbound-webhook.use-case";
import { verifyWebhookRequest } from "@/lib/auth";
import {
  enqueueInboundWebhook,
  startInboundWebhookWorker,
} from "@/services/inbound-webhook-queue";
import { getKv } from "@/lib/redis";

export async function POST(req: NextRequest) {
  try {
    const secret = process.env.WHATSAPP_WEBHOOK_SECRET?.trim();
    if (!secret) {
      console.error("[WhatsAppWebhook] WHATSAPP_WEBHOOK_SECRET is not configured");
      return NextResponse.json(
        { success: false, error: "Webhook secret is not configured" },
        { status: 503 }
      );
    }

    const rawBody = await req.text();

    if (!verifyWebhookRequest(req, rawBody)) {
      return NextResponse.json(
        { success: false, error: "Invalid or missing webhook signature" },
        { status: 401 }
      );
    }

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { success: false, error: "Invalid JSON payload" },
          { status: 400 }
        );
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON payload" },
        { status: 400 }
      );
    }

    const idempotencyKey =
      req.headers.get("x-openwa-idempotency-key")?.trim() || undefined;
    console.log("[WhatsAppWebhook] Inbound webhook received:", body.event || "event");

    const validation = await ProcessInboundWebhookUseCase.validateAndDedupe({
      payload: body,
      idempotencyKey,
    });

    if (!validation.accepted) {
      if (
        validation.result.status === "ignored_event" ||
        validation.result.status === "no_data"
      ) {
        return NextResponse.json({ success: true, ignored: true }, { status: 200 });
      }
      return NextResponse.json(validation.result, { status: 200 });
    }

    try {
      await enqueueInboundWebhook({
        payload: body,
        idempotencyKey,
      });
    } catch (enqueueErr) {
      // Roll back deduplication keys if enqueuing failed so retries are not dropped
      try {
        const kv = await getKv();
        if (idempotencyKey) {
          await kv.del(`wa:dedupe:wh:${idempotencyKey}`);
        }
        if (validation.normalized.waMessageId) {
          await kv.del(`wa:dedupe:msg:${validation.normalized.waMessageId}`);
        }
      } catch {
        // Best-effort rollback
      }
      throw enqueueErr;
    }

    void startInboundWebhookWorker().catch(() => {
      /* background worker */
    });

    return NextResponse.json({ success: true, status: "queued" }, { status: 202 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[WhatsAppWebhook] Webhook processing exception:", message);
    return NextResponse.json(
      { success: false, error: message || "Webhook processing error" },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    status: "online",
    message: "WhatsApp OpenWA Webhook Endpoint Ready",
  });
}
