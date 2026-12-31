import { NextRequest, NextResponse } from "next/server";
import { listActiveChats } from "@/lib/chat-store";
import { requireApiAuth } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const authError = requireApiAuth(req);
  if (authError) return authError;

  try {
    const chats = await listActiveChats(100);
    return NextResponse.json({ success: true, chats });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
