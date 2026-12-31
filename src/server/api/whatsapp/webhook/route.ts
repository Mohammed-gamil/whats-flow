import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { ProcessInboundWebhookUseCase } from "@/application/whatsapp/process-inbound-webhook.use-case";

function timingSafeEqualStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function verifyWebhookSignature(req: NextRequest, rawBody: string, secret: string): boolean {
  const signatureHeader = req.headers.get("x-openwa-signature")?.trim();
  if (signatureHeader) {
    const expectedSig = `sha256=${crypto
      .createHmac("sha256", secret)
      .update(rawBody, "utf8")
      .digest("hex")}`;
    return timingSafeEqualStrings(signatureHeader, expectedSig);
  }

  const secretHeader = req.headers.get("x-webhook-secret")?.trim();
  if (secretHeader) {
    return timingSafeEqualStrings(secretHeader, secret);
  }

  return false;
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const secret = process.env.WHATSAPP_WEBHOOK_SECRET?.trim();
    if (secret && !verifyWebhookSignature(req, rawBody, secret)) {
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
