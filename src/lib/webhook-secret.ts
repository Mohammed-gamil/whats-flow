import crypto from "crypto";
import fs from "fs";
import path from "path";
import { getLicenseDataDir } from "@/lib/license/license-verifier";

const SECRET_FILENAME = ".webhook-secret";
const VALID_SECRET_RE = /^[a-zA-Z0-9._-]{32,256}$/;

let cachedInstallationSecret: string | null = null;

/**
 * Resets the in-memory cached webhook secret (for unit tests).
 */
export function resetWebhookSecretCacheForTesting(): void {
  cachedInstallationSecret = null;
}

/**
 * Returns the webhook authentication secret:
 * 1. Explicit `WHATSAPP_WEBHOOK_SECRET` environment variable if non-empty.
 * 2. Cached or persisted per-installation secret in `<LICENSE_DATA_DIR>/.webhook-secret`.
 * 3. Newly generated 256-bit cryptographically random hex secret persisted with mode 0600.
 *
 * Never logs the secret value.
 */
export function getOrCreateWebhookSecret(): string {
  const envSecret = process.env.WHATSAPP_WEBHOOK_SECRET?.trim();
  if (envSecret) {
    return envSecret;
  }

  if (cachedInstallationSecret) {
    return cachedInstallationSecret;
  }

  const dir = getLicenseDataDir();
  const secretFile = path.join(dir, SECRET_FILENAME);

  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, "utf8").trim();
      if (VALID_SECRET_RE.test(existing)) {
        cachedInstallationSecret = existing;
        return existing;
      }
    }
  } catch {
    // Fall through to generate a fresh secret
  }

  const generated = crypto.randomBytes(32).toString("hex");
  cachedInstallationSecret = generated;

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  } catch {
    // Read-only or unavailable data dir: keep the generated secret in memory
  }

  return generated;
}

/**
 * Constant-time string comparison using SHA-256 digests and crypto.timingSafeEqual.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  if (!a || !b) return false;
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Verifies an inbound OpenWA webhook request using HMAC-SHA256 signature headers
 * or a shared secret header with constant-time comparison. Fails closed when the
 * secret or authentication header is missing or malformed.
 */
export function verifyWebhookRequest(
  headers: Headers,
  rawBody: string,
  secret: string
): boolean {
  const trimmedSecret = secret?.trim();
  if (!trimmedSecret) {
    return false;
  }

  const signatureHeader = (
    headers.get("x-openwa-signature") ||
    headers.get("x-webhook-signature") ||
    headers.get("x-hub-signature-256")
  )?.trim();

  if (signatureHeader) {
    const expectedHex = crypto
      .createHmac("sha256", trimmedSecret)
      .update(rawBody, "utf8")
      .digest("hex");
    const expectedPrefixed = `sha256=${expectedHex}`;
    const normalizedHeader = signatureHeader.toLowerCase();
    // Fail closed if a signature header is present: do not fall back to other headers
    return (
      timingSafeEqualStrings(normalizedHeader, expectedPrefixed) ||
      timingSafeEqualStrings(normalizedHeader, expectedHex)
    );
  }

  const secretHeader = (
    headers.get("x-webhook-secret") ||
    headers.get("x-openwa-webhook-secret")
  )?.trim();

  if (secretHeader) {
    return timingSafeEqualStrings(secretHeader, trimmedSecret);
  }

  return false;
}
