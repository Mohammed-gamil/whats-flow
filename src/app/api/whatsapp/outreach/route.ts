import { NextRequest, NextResponse } from "next/server";
import { WhatsAppService } from "@/services/whatsapp-service";
import { requireApiAuth } from "@/lib/auth";

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const authError = requireApiAuth(req);
  if (authError) return authError;

  try {
    const searchParams = new URL(req.url).searchParams;
    const limitParam = searchParams.get("limit");
    const cursorParam = searchParams.get("cursor");

    let limit: number | undefined;
    if (limitParam !== null && limitParam.trim() !== "") {
      if (!/^\d+$/.test(limitParam.trim())) {
        return NextResponse.json(
          { success: false, error: "Invalid limit parameter: must be a positive integer" },
          { status: 400 }
        );
      }
      const parsed = Number.parseInt(limitParam.trim(), 10);
      if (parsed < 1) {
        return NextResponse.json(
          { success: false, error: "Invalid limit parameter: must be at least 1" },
          { status: 400 }
        );
      }
      limit = Math.min(parsed, 100);
    }

    const cursor = cursorParam?.trim() || undefined;
    const { outreaches, nextCursor, hasMore, queuedCount } =
      await WhatsAppService.getOutreaches({ limit, cursor });

    return NextResponse.json({
      success: true,
      outreaches,
      nextCursor,
      hasMore,
      queuedCount,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || "Failed to fetch outreaches" },
      { status: 500 }
    );
  }
}
