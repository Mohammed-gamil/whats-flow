import { NextRequest, NextResponse } from "next/server";
import { processInboundWebhook } from "@/application/whatsapp/process-inbound-webhook.use-case";
import { verifyWebhookRequest } from "@/lib/auth";

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyWebhookRequest(req, rawBody)) {
      return NextResponse.json(
        { success: false, error: "Unauthorized webhook request" },
        { status: 401 }
      );
    }

    let body: any;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON payload" },
        { status: 400 }
      );
    }

    console.log("[WhatsAppWebhook] Inbound webhook received:", body?.event || "event");

    const result = await processInboundWebhook(body);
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
