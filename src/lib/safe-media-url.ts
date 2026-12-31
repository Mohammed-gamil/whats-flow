import dns from "dns";
import net from "net";

export const MAX_VOICE_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB

export type LookupAddress = {
  address: string;
  family: number;
};

export type DnsLookupFn = (
  hostname: string,
  options: { all: true }
) => Promise<LookupAddress[]>;

export type SafeMediaUrlValidationResult =
  | {
      ok: true;
      url: URL;
      pinnedAddress: string;
      pinnedFamily: 4 | 6;
      isConfiguredGateway: boolean;
    }
  | {
      ok: false;
      reason: string;
    };

export interface ValidateSafeMediaUrlOptions {
  openWaUrl?: string;
  allowedHostSuffixes?: string[];
  lookup?: DnsLookupFn;
}

const DEFAULT_ALLOWED_HOST_SUFFIXES = [
  "whatsapp.net",
  "fbsbx.com",
  "fbcdn.net",
];

const OPENWA_MEDIA_PATH_PATTERNS: RegExp[] = [
  /^\/media\/.+/,
  /^\/files\/.+/,
  /^\/api\/media\/.+/,
  /^\/api\/files\/.+/,
  /^\/api\/sessions\/[^/]+\/media\/.+/,
  /^\/api\/sessions\/[^/]+\/(?:status|messages)\/[^/]+\/media(?:\/.*)?$/,
];

const defaultDnsLookup: DnsLookupFn = async (hostname, options) => {
  return dns.promises.lookup(hostname, options);
};

/**
 * Parse an IPv4 dotted-quad string into 4 octets, or null if invalid.
 */
function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (net.isIPv4(ip) === false) return null;
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [parts[0], parts[1], parts[2], parts[3]];
}

/**
 * Returns true if the IPv4 octets fall in cloud metadata / link-local or unspecified ranges.
 */
function isAlwaysBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 (unspecified / this network)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

/**
 * Returns true if the IPv4 octets are non-public (loopback, private, link-local, CGNAT, reserved, etc.).
 */
function isBlockedIpv4Octets(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (isAlwaysBlockedIpv4(octets)) return true;
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT, RFC6598)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  return false;
}

/**
 * Expand an IPv6 address string (including embedded dotted-IPv4 suffix) into 8 16-bit groups.
 */
function parseIpv6Groups(rawIp: string): number[] | null {
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  if (!net.isIPv6(ip)) return null;

  // Handle embedded IPv4 suffix (e.g., ::ffff:127.0.0.1)
  const lastColon = ip.lastIndexOf(":");
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes(".")) {
    const ipv4Part = ip.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Part);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const nums: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      nums.push(parseInt(token, 16));
    }
    return nums;
  };

  const left = parsePart(halves[0]);
  if (!left) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parsePart(halves[1]);
  if (!right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function groupsToIpv4Octets(hi: number, lo: number): [number, number, number, number] {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

function isAlwaysBlockedIpv6(groups: number[]): boolean {
  // Unspecified ::
  if (groups.every((g) => g === 0)) return true;
  // Link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return true;
  // IPv4-mapped ::ffff:0:0/96
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return isAlwaysBlockedIpv4(groupsToIpv4Octets(groups[6], groups[7]));
  }
  return false;
}

/**
 * Returns true if an IPv4 or IPv6 address belongs to a blocked (non-public) range.
 * Unparseable inputs are treated as blocked (fail-closed).
 */
export function isBlockedIp(rawIp: string): boolean {
  if (typeof rawIp !== "string" || !rawIp.trim()) return true;
  let ip = rawIp.trim();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }

  const ipv4Octets = parseIpv4Octets(ip);
  if (ipv4Octets) {
    return isBlockedIpv4Octets(ipv4Octets);
  }

  const groups = parseIpv6Groups(ip);
  if (!groups) {
    return true; // Fail closed on unrecognized IP format
  }

  if (isAlwaysBlockedIpv6(groups)) return true;

  // Loopback ::1
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1
  ) {
    return true;
  }

  // IPv4-mapped IPv6 ::ffff:0:0/96
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return isBlockedIpv4Octets(groupsToIpv4Octets(groups[6], groups[7]));
  }

  // IPv4-compatible IPv6 ::/96 (deprecated, e.g. ::127.0.0.1)
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    return isBlockedIpv4Octets(groupsToIpv4Octets(groups[6], groups[7]));
  }

  // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    if (groups[2] === 0x0001) return true;
    if (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
      return isBlockedIpv4Octets(groupsToIpv4Octets(groups[6], groups[7]));
    }
  }

  // Unique local addresses fc00::/7
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // Deprecated site-local fec0::/10
  if ((groups[0] & 0xffc0) === 0xfec0) return true;
  // Discard prefix 100::/64
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return true;
  }
  // Teredo 2001::/32
  if (groups[0] === 0x2001 && groups[1] === 0x0000) return true;
  // Benchmarking 2001:2::/48
  if (groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0x0000) return true;
  // Documentation 2001:db8::/32
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;
  // 6to4 2002::/16 (embeds IPv4 in groups 1 and 2)
  if (groups[0] === 0x2002) {
    return isBlockedIpv4Octets(groupsToIpv4Octets(groups[1], groups[2]));
  }

  return false;
}

function isAlwaysBlockedIp(rawIp: string): boolean {
  let ip = rawIp.trim();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  const v4 = parseIpv4Octets(ip);
  if (v4) return isAlwaysBlockedIpv4(v4);
  const v6 = parseIpv6Groups(ip);
  if (v6) return isAlwaysBlockedIpv6(v6);
  return true;
}

function normalizeHostname(hostname: string): string {
  let normalized = hostname.trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    normalized = normalized.slice(1, -1);
  }
  return normalized.replace(/\.+$/, "");
}

function isAllowlistedMediaHost(hostname: string, allowedSuffixes: string[]): boolean {
  const normalized = normalizeHostname(hostname);
  if (!normalized || net.isIP(normalized) !== 0) {
    return false;
  }
  return allowedSuffixes.some((suffix) => {
    const cleanSuffix = suffix.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
    if (!cleanSuffix) return false;
    return normalized === cleanSuffix || normalized.endsWith(`.${cleanSuffix}`);
  });
}

function isAllowedOpenWaMediaPath(pathname: string): boolean {
  if (!pathname || pathname.includes("\0") || pathname.includes("\\")) {
    return false;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes("..") || decoded.includes("\0") || decoded.includes("\\")) {
    return false;
  }
  return OPENWA_MEDIA_PATH_PATTERNS.some((pattern) => pattern.test(pathname));
}

function parseConfiguredGatewayOrigin(rawOpenWaUrl?: string): URL | null {
  const candidate =
    rawOpenWaUrl !== undefined
      ? rawOpenWaUrl
      : process.env.OPENWA_GATEWAY_URL || process.env.OPENWA_URL || "";
  if (!candidate || !candidate.trim()) return null;
  try {
    const parsed = new URL(candidate.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Validates that a voice media URL is safe to fetch server-side:
 * - Only https: (or http: strictly matching the configured OPENWA_URL origin + OpenWA media path)
 * - No embedded credentials
 * - Hostname must be in the media allowlist or match the configured OpenWA gateway origin
 * - DNS resolution must not yield blocked IP ranges (loopback, RFC1918, link-local/metadata, CGNAT, ULA, etc.)
 * - Returns the validated IP address & family to pin on the outbound socket (prevents DNS rebinding)
 */
export async function validateSafeMediaUrl(
  rawUrl: string,
  options: ValidateSafeMediaUrlOptions = {}
): Promise<SafeMediaUrlValidationResult> {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { ok: false, reason: "empty_url" };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "invalid_url" };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "disallowed_scheme" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "embedded_credentials" };
  }

  const configuredGateway = parseConfiguredGatewayOrigin(options.openWaUrl);
  const isConfiguredGateway =
    configuredGateway !== null && parsed.origin === configuredGateway.origin;

  if (isConfiguredGateway) {
    if (!isAllowedOpenWaMediaPath(parsed.pathname)) {
      return { ok: false, reason: "disallowed_gateway_path" };
    }
  } else {
    if (parsed.protocol !== "https:") {
      return { ok: false, reason: "https_required" };
    }
    const allowedSuffixes =
      options.allowedHostSuffixes ?? DEFAULT_ALLOWED_HOST_SUFFIXES;
    if (!isAllowlistedMediaHost(parsed.hostname, allowedSuffixes)) {
      return { ok: false, reason: "host_not_allowlisted" };
    }
  }

  const lookupHostname = normalizeHostname(parsed.hostname);
  if (!lookupHostname) {
    return { ok: false, reason: "empty_hostname" };
  }

  let addresses: LookupAddress[];
  const ipVersion = net.isIP(lookupHostname);
  if (ipVersion === 4 || ipVersion === 6) {
    addresses = [{ address: lookupHostname, family: ipVersion }];
  } else {
    const lookupFn = options.lookup ?? defaultDnsLookup;
    try {
      addresses = await lookupFn(lookupHostname, { all: true });
    } catch {
      return { ok: false, reason: "dns_lookup_failed" };
    }
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { ok: false, reason: "dns_no_records" };
  }

  for (const entry of addresses) {
    if (isConfiguredGateway) {
      // Self-hosted OpenWA gateways may legitimately live on internal/loopback networks,
      // but never on cloud metadata / link-local / unspecified addresses.
      if (isAlwaysBlockedIp(entry.address)) {
        return { ok: false, reason: "blocked_ip_address" };
      }
    } else if (isBlockedIp(entry.address)) {
      return { ok: false, reason: "blocked_ip_address" };
    }
  }

  const primary = addresses[0];
  const pinnedFamily: 4 | 6 = primary.family === 6 || net.isIPv6(primary.address) ? 6 : 4;

  return {
    ok: true,
    url: parsed,
    pinnedAddress: primary.address,
    pinnedFamily,
    isConfiguredGateway,
  };
}

/**
 * Creates a Node.js net/http Agent `lookup` callback pinned to a pre-validated IP address
 * to prevent DNS rebinding between validation and socket connect.
 */
export function createPinnedLookup(address: string, family: 4 | 6) {
  return (
    _hostname: string,
    options: dns.LookupOneOptions | dns.LookupAllOptions | number | undefined,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number
    ) => void
  ) => {
    if (typeof options === "object" && options !== null && options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}
