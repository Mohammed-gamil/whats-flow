import { NextRequest, NextResponse } from "next/server";
import { ProcessInboundWebhookUseCase } from "@/application/whatsapp/process-inbound-webhook.use-case";
import {
  getOrCreateWebhookSecret,
  verifyWebhookRequest,
} from "@/lib/webhook-secret";

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const secret = getOrCreateWebhookSecret();
    if (!verifyWebhookRequest(req.headers, rawBody, secret)) {
      return NextResponse.json(
        { success: false, error: "Invalid or missing webhook signature" },
        { status: 401 }
      );
    }

    let body: any;
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { success: false, error: "Invalid JSON payload" },
          { status: 400 }
        );
      }
      body = parsed;
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON payload" },
        { status: 400 }
      );
    }

    const idempotencyKey =
      req.headers.get("x-openwa-idempotency-key") ||
      (typeof body?.idempotencyKey === "string" ? body.idempotencyKey : undefined);

    console.log("[WhatsAppWebhook] Inbound webhook received:", body?.event || "event");

    const result = await ProcessInboundWebhookUseCase.execute({
      payload: body,
      idempotencyKey,
    });
    return NextResponse.json(result);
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
