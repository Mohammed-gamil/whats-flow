import { NextRequest, NextResponse } from "next/server";
import { WhatsAppService } from "@/services/whatsapp-service";

let inFlightSessionsSync: Promise<Awaited<ReturnType<typeof WhatsAppService.getSessions>>> | null = null;

export async function GET() {
  try {
    if (!inFlightSessionsSync) {
      const pending = WhatsAppService.getSessions().finally(() => {
        if (inFlightSessionsSync === pending) {
          inFlightSessionsSync = null;
        }
      });
      inFlightSessionsSync = pending;
    }

    const sessions = await inFlightSessionsSync;
    return NextResponse.json({ success: true, sessions });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Failed to fetch sessions" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const sessionId = body.sessionId || "sales-agent-1";
    const session = await WhatsAppService.startSession(sessionId);
    return NextResponse.json({ success: true, session });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Failed to start session" },
      { status: 500 }
    );
  }
}
