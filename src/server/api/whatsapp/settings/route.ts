import { NextRequest, NextResponse } from "next/server";
import { WhatsAppService } from "@/services/whatsapp-service";
import { UpdateWhatsAppSettingsSchema } from "@/domain/whatsapp/validation";
import { OutboundUrlValidationError } from "@/lib/outbound-url";

export async function GET() {
  try {
    const settings = await WhatsAppService.getSettings();
    return NextResponse.json({
      success: true,
      settings: WhatsAppService.toPublicSettings(settings),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to load settings";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON request body" },
      { status: 400 }
    );
  }

  const parsed = UpdateWhatsAppSettingsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "Invalid settings payload",
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  try {
    const updated = await WhatsAppService.updateSettings(parsed.data);
    return NextResponse.json({
      success: true,
      settings: WhatsAppService.toPublicSettings(updated),
    });
  } catch (error: unknown) {
    if (error instanceof OutboundUrlValidationError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : "Failed to update settings";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
