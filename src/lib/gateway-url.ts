/**
 * Shared isomorphic gateway URL validator (safe for both Node.js and browser bundles).
 * Enforces http/https schemes, blocks link-local & cloud metadata IPs/hosts,
 * and validates hostnames against the trusted gateway allowlist.
 */

const DEFAULT_ALLOWED_HOSTS = ["localhost", "127.0.0.1", "::1"];

const BLOCKED_METADATA_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "metadata.azure.com",
  "instance-data",
  "instance-data.ec2.internal",
]);

function stripBrackets(hostname: string): string {
  return hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
}

function parseIpv4Octets(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isBlockedIpv4Octets(octets: number[]): boolean {
  const [a, b, c, d] = octets;
  // 169.254.0.0/16 — IPv4 link-local & AWS/GCP/Azure cloud metadata (169.254.169.254, 169.254.170.2)
  if (a === 169 && b === 254) return true;
  // 0.0.0.0/8 — "this network" / unspecified address
  if (a === 0) return true;
  // 100.100.100.200 — Alibaba Cloud metadata endpoint
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  return false;
}

function extractMappedIpv4FromIpv6(host: string): number[] | null {
  const lower = host.toLowerCase();
  if (!lower.startsWith("::ffff:")) return null;
  const rest = lower.slice("::ffff:".length);

  // Dotted-quad form: ::ffff:169.254.169.254
  const dotted = parseIpv4Octets(rest);
  if (dotted) return dotted;

  // Hex form produced by WHATWG URL: ::ffff:a9fe:a9fe
  const hexMatch = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }

  return null;
}

/**
 * Returns true if the given hostname or IP address is a link-local address,
 * unspecified address, or known cloud metadata host/IP.
 */
export function isBlockedMetadataOrLinkLocalHost(rawHost: string): boolean {
  const host = stripBrackets(rawHost).replace(/\.+$/, "");
  if (!host) return true;

  if (BLOCKED_METADATA_HOSTNAMES.has(host)) {
    return true;
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    return isBlockedIpv4Octets(ipv4);
  }

  // IPv6 checks
  if (host.includes(":")) {
    // Strip IPv6 zone index if present (e.g., fe80::1%eth0)
    const noZone = host.split("%")[0];

    // Unspecified IPv6 ::
    if (noZone === "::" || /^0+(:0+)*$/.test(noZone)) {
      return true;
    }

    // IPv4-mapped IPv6 (e.g. ::ffff:169.254.169.254 or ::ffff:a9fe:a9fe)
    const mappedIpv4 = extractMappedIpv4FromIpv6(noZone);
    if (mappedIpv4) {
      return isBlockedIpv4Octets(mappedIpv4);
    }

    // Link-local IPv6 fe80::/10 (fe80..febf)
    if (/^fe[89ab][0-9a-f]:/i.test(noZone) || /^fe[89ab][0-9a-f]$/i.test(noZone)) {
      return true;
    }

    // AWS IMDSv2 IPv6 metadata endpoint fd00:ec2::254
    if (noZone === "fd00:ec2::254" || noZone.startsWith("fd00:ec2::")) {
      return true;
    }
  }

  return false;
}

/**
 * Returns true if the given hostname string is an IPv4 or IPv6 literal.
 */
export function isIpLiteral(rawHost: string): boolean {
  const host = stripBrackets(rawHost);
  if (parseIpv4Octets(host) !== null) return true;
  if (host.includes(":")) return true;
  return false;
}

function getEnv(key: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  return process.env[key];
}

function extractHostFromUrlEnv(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = stripBrackets(parsed.hostname);
    return host || null;
  } catch {
    return null;
  }
}

/**
 * Builds the set of trusted gateway hostnames from:
 * - Default local development hosts (localhost, 127.0.0.1, ::1)
 * - Explicitly configured OPENWA_URL / OPENWA_GATEWAY_URL
 * - Comma-separated ALLOWED_GATEWAY_HOSTS environment variable
 */
export function getAllowedGatewayHosts(): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_HOSTS);

  const envUrlHost = extractHostFromUrlEnv(getEnv("OPENWA_URL"));
  if (envUrlHost) allowed.add(envUrlHost);

  const envGatewayUrlHost = extractHostFromUrlEnv(getEnv("OPENWA_GATEWAY_URL"));
  if (envGatewayUrlHost) allowed.add(envGatewayUrlHost);

  const rawAllowlist = getEnv("ALLOWED_GATEWAY_HOSTS");
  if (rawAllowlist && rawAllowlist.trim()) {
    for (const entry of rawAllowlist.split(",")) {
      const trimmed = entry.trim().toLowerCase();
      if (!trimmed) continue;
      // Support entries with or without scheme/port (e.g. "openwa", "openwa:2785", "http://openwa:2785", "[::1]:2785")
      if (trimmed.includes("://")) {
        const extracted = extractHostFromUrlEnv(trimmed);
        if (extracted) allowed.add(extracted);
      } else if (trimmed.startsWith("[")) {
        const endBracket = trimmed.indexOf("]");
        if (endBracket > 1) {
          allowed.add(trimmed.slice(1, endBracket));
        }
      } else {
        const colonIdx = trimmed.indexOf(":");
        const hostOnly = colonIdx > -1 ? trimmed.slice(0, colonIdx) : trimmed;
        if (hostOnly) allowed.add(hostOnly);
      }
    }
  }

  return allowed;
}

export interface ValidateGatewayUrlOptions {
  /** If true, ensures the returned URL ends with /api (used by OpenWaClient). If false, strips trailing /api (used by WhatsAppService). */
  appendApiPath?: boolean;
  /** Optional explicit allowlist override (primarily for testing). */
  allowedHosts?: Iterable<string>;
}

/**
 * Validates and normalizes a gateway URL synchronously:
 * - Parses via `new URL()`
 * - Restricts scheme strictly to `http:` or `https:`
 * - Rejects embedded URL credentials (`username` / `password`)
 * - Unconditionally rejects link-local and cloud metadata hosts/IPs
 * - Verifies hostname against the trusted gateway allowlist
 */
export function validateGatewayUrl(
  rawUrl: string,
  options: ValidateGatewayUrlOptions = {}
): string {
  if (!rawUrl || typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("Gateway URL is required");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid gateway URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported gateway URL scheme "${parsed.protocol}". Only http: and https: are allowed.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error("Gateway URL must not contain embedded credentials");
  }

  const hostname = stripBrackets(parsed.hostname);
  if (!hostname) {
    throw new Error("Gateway URL must include a valid hostname");
  }

  if (isBlockedMetadataOrLinkLocalHost(hostname)) {
    throw new Error(`Gateway URL host "${hostname}" is blocked (link-local or metadata address)`);
  }

  const allowedHosts = options.allowedHosts
    ? new Set(Array.from(options.allowedHosts, (h) => stripBrackets(h)))
    : getAllowedGatewayHosts();

  if (!allowedHosts.has(hostname)) {
    throw new Error(
      `Gateway URL host "${hostname}" is not in the trusted gateway allowlist`
    );
  }

  // Reconstruct normalized origin + pathname (dropping query/hash)
  let cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (options.appendApiPath) {
    if (!cleanPath.endsWith("/api") && !cleanPath.includes("/api/")) {
      cleanPath = `${cleanPath}/api`;
    }
  } else {
    if (cleanPath.endsWith("/api")) {
      cleanPath = cleanPath.slice(0, -4).replace(/\/+$/, "");
    }
  }

  return `${parsed.origin}${cleanPath}`;
}
