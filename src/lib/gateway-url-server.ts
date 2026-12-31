import dns from "dns/promises";
import {
  isBlockedMetadataOrLinkLocalHost,
  isIpLiteral,
  validateGatewayUrl,
  type ValidateGatewayUrlOptions,
} from "./gateway-url";

/**
 * Server-side gateway URL validator that performs synchronous URL/allowlist checks
 * AND resolves hostnames via DNS to reject link-local and cloud metadata IPs
 * (protecting against DNS rebinding or metadata CNAMEs).
 */
export async function assertSafeGatewayUrl(
  rawUrl: string,
  options: ValidateGatewayUrlOptions = {}
): Promise<string> {
  const normalized = validateGatewayUrl(rawUrl, options);
  const parsed = new URL(normalized);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();

  if (isIpLiteral(hostname)) {
    if (isBlockedMetadataOrLinkLocalHost(hostname)) {
      throw new Error(`Gateway URL IP "${hostname}" is blocked (link-local or metadata address)`);
    }
    return normalized;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (err: any) {
    throw new Error(
      `Failed to resolve gateway host "${hostname}": ${err?.message || "DNS lookup failed"}`
    );
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error(`Gateway host "${hostname}" did not resolve to any IP address`);
  }

  for (const record of addresses) {
    if (isBlockedMetadataOrLinkLocalHost(record.address)) {
      throw new Error(
        `Gateway host "${hostname}" resolved to blocked address "${record.address}"`
      );
    }
  }

  return normalized;
}
