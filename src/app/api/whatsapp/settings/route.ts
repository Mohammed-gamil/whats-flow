import { NextRequest, NextResponse } from "next/server";
import { WhatsAppService } from "@/services/whatsapp-service";
import { requireAdminAuth } from "@/lib/admin-auth";
import { UpdateWhatsAppSettingsSchema } from "@/domain/whatsapp/validation";

function redactSettingsForClient<T extends { apiKey?: string | null }>(settings: T) {
  const { apiKey, ...rest } = settings;
  return {
    ...rest,
    hasApiKey: Boolean(apiKey && apiKey.trim()),
  };
}

export async function GET(req: NextRequest) {
  const authError = requireAdminAuth(req);
  if (authError) return authError;

  try {
    const settings = await WhatsAppService.getSettings();
    return NextResponse.json({
      success: true,
      settings: redactSettingsForClient(settings),
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const authError = requireAdminAuth(req);
  if (authError) return authError;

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
      settings: redactSettingsForClient(updated),
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
