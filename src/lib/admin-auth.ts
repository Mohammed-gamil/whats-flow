import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";

const ADMIN_COOKIE_NAMES = ["whatsflow_admin_token", "admin_session"] as const;

function safeTokenEqual(provided: string, expected: string): boolean {
  const providedHash = crypto.createHash("sha256").update(provided, "utf8").digest();
  const expectedHash = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

/**
 * Resolves the configured server-side admin token.
 * Fails closed (returns null) if no token is configured.
 */
export function getConfiguredAdminToken(): string | null {
  const candidates = [
    process.env.ADMIN_API_TOKEN,
    process.env.SETTINGS_ADMIN_TOKEN,
    process.env.API_MASTER_KEY,
  ];
  for (const candidate of candidates) {
    if (candidate && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

/**
 * Extracts a presented admin credential from Authorization Bearer header,
 * X-Admin-Token header, or an HttpOnly admin session cookie.
 */
export function extractPresentedAdminToken(req: NextRequest): string | null {
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }

  const adminHeader = req.headers.get("x-admin-token");
  if (adminHeader && adminHeader.trim()) {
    return adminHeader.trim();
  }

  for (const cookieName of ADMIN_COOKIE_NAMES) {
    const cookieVal = req.cookies?.get?.(cookieName)?.value;
    if (cookieVal && cookieVal.trim()) {
      return cookieVal.trim();
    }
  }

  return null;
}

/**
 * Returns true if the request carries a valid admin token matching the server configuration.
 */
export function isAdminAuthorized(req: NextRequest): boolean {
  const expectedToken = getConfiguredAdminToken();
  if (!expectedToken) {
    return false;
  }

  const presentedToken = extractPresentedAdminToken(req);
  if (!presentedToken) {
    return false;
  }

  return safeTokenEqual(presentedToken, expectedToken);
}

/**
 * Enforces admin authentication on API route handlers.
 * Returns a 401 NextResponse if unauthorized, or null when authorized.
 */
export function requireAdminAuth(req: NextRequest): NextResponse | null {
  if (!isAdminAuthorized(req)) {
    return NextResponse.json(
      { success: false, error: "Unauthorized: valid admin credentials required" },
      { status: 401 }
    );
  }
  return null;
}
