import { NextRequest, NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  buildSessionCookieOptions,
  createSessionToken,
  verifyLoginCredentials,
} from "@/lib/auth";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";

    if (!username || !password) {
      return NextResponse.json(
        { success: false, error: "Username and password are required" },
        { status: 400 }
      );
    }

    const result = verifyLoginCredentials(username, password);
    if (result.misconfigured) {
      return NextResponse.json(
        { success: false, error: "Authentication is not configured on the server" },
        { status: 503 }
      );
    }

    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: "Invalid credentials" },
        { status: 401 }
      );
    }

    const token = createSessionToken(username);
    const response = NextResponse.json({
      success: true,
      user: { username },
    });
    response.cookies.set(SESSION_COOKIE_NAME, token, buildSessionCookieOptions());
    return response;
  } catch {
    return NextResponse.json(
      { success: false, error: "Login failed" },
      { status: 500 }
    );
  }
}
