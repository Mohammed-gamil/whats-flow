import type { NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, type SessionPayload } from "./auth-constants";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getNonEmptyEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Constant-time string comparison for Edge Runtime using SHA-256 digesting
 * followed by a non-short-circuiting XOR over all 32 bytes.
 */
async function constantTimeEqualStringsEdge(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(a)),
    globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

export async function verifyBearerTokenEdge(authHeader: string | null): Promise<boolean> {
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

  return constantTimeEqualStringsEdge(candidate, configuredToken);
}

export async function verifySessionCookieEdge(
  cookieValue: string | undefined
): Promise<SessionPayload | null> {
  const secret = getNonEmptyEnv("AUTH_SESSION_SECRET");
  if (!secret || !cookieValue) {
    return null;
  }

  const parts = cookieValue.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) {
    return null;
  }

  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    textEncoder.encode(encodedPayload)
  );
  const expectedSignature = bytesToBase64Url(new Uint8Array(sigBuffer));

  const sigValid = await constantTimeEqualStringsEdge(providedSignature, expectedSignature);
  if (!sigValid) {
    return null;
  }

  const payloadBytes = base64UrlToBytes(encodedPayload);
  if (!payloadBytes) {
    return null;
  }

  try {
    const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as Partial<SessionPayload>;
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

export async function isRequestAuthenticatedEdge(req: NextRequest): Promise<boolean> {
  const hasAnyAuthConfig =
    Boolean(getNonEmptyEnv("AUTH_SESSION_SECRET")) ||
    Boolean(getNonEmptyEnv("AUTH_API_TOKEN"));
  if (!hasAnyAuthConfig) {
    return false;
  }

  if (await verifyBearerTokenEdge(req.headers.get("authorization"))) {
    return true;
  }

  const cookieVal = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifySessionCookieEdge(cookieVal);
  return session !== null;
}
