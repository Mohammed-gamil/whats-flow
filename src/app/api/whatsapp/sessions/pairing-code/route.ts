import { NextRequest, NextResponse } from "next/server";
import { WhatsAppService } from "@/services/whatsapp-service";
import { requireApiAuth } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const authError = requireApiAuth(req);
  if (authError) return authError;

  try {
    const body = await req.json().catch(() => ({}));
    const { sessionId = "sales-agent-1", phoneNumber } = body;

    if (!phoneNumber) {
      return NextResponse.json(
        { success: false, error: "Phone number is required" },
        { status: 400 }
      );
    }

    const result = await WhatsAppService.requestPairingCode(sessionId, phoneNumber);
    return NextResponse.json(result);
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Failed to generate pairing code" },
      { status: 500 }
    );
  }
}
