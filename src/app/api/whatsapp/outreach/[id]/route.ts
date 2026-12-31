import { NextRequest, NextResponse } from "next/server";
import { WhatsAppService } from "@/services/whatsapp-service";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!id || !id.trim()) {
      return NextResponse.json(
        { success: false, error: "Outreach ID is required" },
        { status: 400 }
      );
    }

    const outreach = await WhatsAppService.getOutreachById(id);
    if (!outreach) {
      return NextResponse.json(
        { success: false, error: "Outreach not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, outreach });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Failed to fetch outreach" },
      { status: 500 }
    );
  }
}
