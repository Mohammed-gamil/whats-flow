import { NextRequest, NextResponse } from "next/server";
import { isRequestAuthenticatedEdge } from "@/lib/auth-edge";

const WEBHOOK_PATH = "/api/whatsapp/webhook";

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Exempt only the inbound OpenWA webhook endpoint, which enforces its own
  // dedicated webhook signature / secret verification in its route handler.
  if (pathname === WEBHOOK_PATH) {
    return NextResponse.next();
  }

  const authenticated = await isRequestAuthenticatedEdge(req);
  if (!authenticated) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/api/whatsapp/:path*"],
};
