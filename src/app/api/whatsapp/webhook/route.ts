import { NextRequest, NextResponse } from "next/server";
import { ProcessInboundWebhookUseCase } from "@/application/whatsapp/process-inbound-webhook.use-case";
import {
  enqueueInboundWebhook,
  startInboundWebhookWorker,
} from "@/services/inbound-webhook-queue";
import { getKv } from "@/lib/redis";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const idempotencyKey =
      req.headers.get("x-openwa-idempotency-key")?.trim() || undefined;
    console.log("[WhatsAppWebhook] Inbound webhook received:", body?.event || "event");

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
  } catch (error: any) {
    console.error("[WhatsAppWebhook] Webhook processing exception:", error?.message || error);
    return NextResponse.json(
      { success: false, error: error?.message || "Webhook processing error" },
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
