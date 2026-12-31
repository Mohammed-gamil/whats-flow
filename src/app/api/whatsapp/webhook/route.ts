import { NextRequest, NextResponse } from "next/server";
import { ProcessInboundWebhookUseCase } from "@/application/whatsapp/process-inbound-webhook.use-case";
import { verifyWebhookRequest } from "@/lib/auth";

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

    console.log("[WhatsAppWebhook] Inbound webhook received:", body.event || "event");

    const idempotencyKey = req.headers.get("x-openwa-idempotency-key")?.trim() || undefined;
    const result = await ProcessInboundWebhookUseCase.execute({
      payload: body,
      idempotencyKey,
    });
    return NextResponse.json(result);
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
