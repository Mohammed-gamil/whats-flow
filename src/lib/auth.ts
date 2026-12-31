import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  type SessionPayload,
} from "./auth-constants";

export { SESSION_COOKIE_NAME, SESSION_TTL_SECONDS, type SessionPayload };

function getNonEmptyEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : null;
}

/**
 * Constant-time string comparison using SHA-256 + crypto.timingSafeEqual
 * so unequal-length secrets never throw or leak length via early return.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function isAuthConfigured(): boolean {
  return Boolean(getNonEmptyEnv("AUTH_SESSION_SECRET")) || Boolean(getNonEmptyEnv("AUTH_API_TOKEN"));
}

export function isLoginConfigured(): boolean {
  return (
    Boolean(getNonEmptyEnv("AUTH_SESSION_SECRET")) &&
    Boolean(getNonEmptyEnv("AUTH_ADMIN_USERNAME")) &&
    Boolean(getNonEmptyEnv("AUTH_ADMIN_PASSWORD"))
  );
}

export function createSessionToken(username: string): string {
  const secret = getNonEmptyEnv("AUTH_SESSION_SECRET");
  if (!secret) {
    throw new Error("AUTH_SESSION_SECRET is not configured");
  }

  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    sub: username,
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", secret)
    .update(encodedPayload)
    .digest("base64url");

  return `${encodedPayload}.${signature}`;
}

export function verifySessionToken(token: string | undefined): SessionPayload | null {
  const secret = getNonEmptyEnv("AUTH_SESSION_SECRET");
  if (!secret || !token) {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) {
    return null;
  }

  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(encodedPayload)
    .digest("base64url");

  if (!timingSafeEqualStrings(providedSignature, expectedSignature)) {
    return null;
  }

  try {
    const raw = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as Partial<SessionPayload>;
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof parsed.sub !== "string" ||
      parsed.sub.length === 0 ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= now
    ) {
      return null;
    }
    return { sub: parsed.sub, iat: parsed.iat, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function verifyBearerToken(authHeader: string | null): boolean {
  const configuredToken = getNonEmptyEnv("AUTH_API_TOKEN");
  if (!configuredToken || !authHeader) {
    return false;
  }

  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    return false;
  }

  const candidate = match[1].trim();
  if (!candidate) {
    return false;
  }

  return timingSafeEqualStrings(candidate, configuredToken);
}

export function verifyLoginCredentials(
  username: string,
  password: string
): { ok: boolean; misconfigured?: boolean } {
  const expectedUser = getNonEmptyEnv("AUTH_ADMIN_USERNAME");
  const expectedPass = getNonEmptyEnv("AUTH_ADMIN_PASSWORD");
  const sessionSecret = getNonEmptyEnv("AUTH_SESSION_SECRET");

  if (!expectedUser || !expectedPass || !sessionSecret) {
    return { ok: false, misconfigured: true };
  }

  const userMatches = timingSafeEqualStrings(username, expectedUser);
  const passMatches = timingSafeEqualStrings(password, expectedPass);
  return { ok: userMatches && passMatches };
}

export function verifyWebhookRequest(req: NextRequest, rawBody: string): boolean {
  const webhookSecret = getNonEmptyEnv("WHATSAPP_WEBHOOK_SECRET");
  if (!webhookSecret) {
    return false;
  }

  const signatureHeader = req.headers.get("x-openwa-signature")?.trim();
  if (signatureHeader) {
    const expectedSig = `sha256=${crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody, "utf8")
      .digest("hex")}`;
    return timingSafeEqualStrings(signatureHeader, expectedSig);
  }

  const secretHeader = req.headers.get("x-webhook-secret")?.trim();
  if (secretHeader) {
    return timingSafeEqualStrings(secretHeader, webhookSecret);
  }

  return false;
}

export function buildSessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

/**
 * Defense-in-depth route guard for all non-webhook /api/whatsapp/* handlers.
 * Returns null if authenticated, or an HTTP 401 NextResponse if unauthenticated
 * or if authentication environment variables are not configured.
 */
export function requireApiAuth(req: NextRequest): NextResponse | null {
  if (!isAuthConfigured()) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  if (verifyBearerToken(req.headers.get("authorization"))) {
    return null;
  }

  const cookieToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (verifySessionToken(cookieToken)) {
    return null;
  }

  return NextResponse.json(
    { success: false, error: "Unauthorized" },
    { status: 401 }
  );
}
