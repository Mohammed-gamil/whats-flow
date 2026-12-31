import dns from "dns";
import http from "http";
import https from "https";
import net from "net";

export type OutboundLookupAddress = {
  address: string;
  family: number;
};

export type OutboundDnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true }
) => Promise<OutboundLookupAddress[]>;

export interface OutboundUrlOptions {
  /**
   * When true, permits `http:` (and `https:`) requests strictly to local loopback
   * hosts (`localhost`, `127.0.0.1`, `::1`) while still blocking non-loopback
   * private, link-local, metadata, and ULA addresses. Defaults to `false`.
   */
  allowLoopbackHttp?: boolean;
  /** Human-readable field label for error messages. */
  label?: string;
  /** Optional DNS lookup override (primarily for deterministic unit testing). */
  lookup?: OutboundDnsLookupFn;
}

export interface ValidatedOutboundUrl {
  url: URL;
  href: string;
  hostname: string;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
  httpAgent: http.Agent;
  httpsAgent: https.Agent;
}

export class OutboundUrlValidationError extends Error {
  public readonly statusCode = 400;
  public readonly code: string;

  constructor(message: string, code: string = "INVALID_OUTBOUND_URL") {
    super(message);
    this.name = "OutboundUrlValidationError";
    this.code = code;
  }
}

const BLOCKED_METADATA_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "metadata.azure.com",
  "instance-data",
  "instance-data.ec2.internal",
]);

const defaultDnsLookup: OutboundDnsLookupFn = async (hostname, options) => {
  return dns.promises.lookup(hostname, options);
};

function normalizeHostname(rawHost: string): string {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf("%");
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  return host.replace(/\.+$/, "");
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [parts[0], parts[1], parts[2], parts[3]];
}

function parseIpv6Groups(rawIp: string): number[] | null {
  let ip = normalizeHostname(rawIp);
  if (!net.isIPv6(ip)) return null;

  // Handle embedded dotted-quad IPv4 suffix (e.g., ::ffff:127.0.0.1)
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

function isIpv4Loopback(octets: [number, number, number, number]): boolean {
  return octets[0] === 127;
}

function isPrivateOrReservedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c, d] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba metadata
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

/**
 * Returns true if the given IPv4 or IPv6 address is a loopback address (`127.0.0.0/8`, `::1`, or `::ffff:127.0.0.0/104`).
 */
export function isLoopbackIp(rawIp: string): boolean {
  if (typeof rawIp !== "string" || !rawIp.trim()) return false;
  const ip = normalizeHostname(rawIp);

  const v4 = parseIpv4Octets(ip);
  if (v4) return isIpv4Loopback(v4);

  const groups = parseIpv6Groups(ip);
  if (!groups) return false;

  // ::1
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

  // IPv4-mapped ::ffff:127.0.0.0/104
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return isIpv4Loopback(groupsToIpv4Octets(groups[6], groups[7]));
  }

  return false;
}

/**
 * Returns true if the hostname is a local loopback name or literal (`localhost`, `127.0.0.0/8`, `::1`).
 */
export function isLoopbackHostname(rawHost: string): boolean {
  const host = normalizeHostname(rawHost);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  return isLoopbackIp(host);
}

/**
 * Returns true if an IPv4 or IPv6 address is non-public (loopback, RFC 1918 private,
 * link-local / cloud metadata, IPv6 ULA, unspecified, CGNAT, multicast, reserved).
 * Unparseable inputs fail closed (`true`).
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  if (typeof rawIp !== "string" || !rawIp.trim()) return true;
  const ip = normalizeHostname(rawIp);

  const v4 = parseIpv4Octets(ip);
  if (v4) return isPrivateOrReservedIpv4(v4);

  const groups = parseIpv6Groups(ip);
  if (!groups) return true; // Fail closed

  // Unspecified ::
  if (groups.every((g) => g === 0)) return true;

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

  // Link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfe80) return true;

  // Unique local fc00::/7 (includes AWS IMDSv2 fd00:ec2::254)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;

  // Deprecated site-local fec0::/10
  if ((groups[0] & 0xffc0) === 0xfec0) return true;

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
    return isPrivateOrReservedIpv4(groupsToIpv4Octets(groups[6], groups[7]));
  }

  // IPv4-compatible ::/96
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    return isPrivateOrReservedIpv4(groupsToIpv4Octets(groups[6], groups[7]));
  }

  // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    if (groups[2] === 0x0001) return true;
    if (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
      return isPrivateOrReservedIpv4(groupsToIpv4Octets(groups[6], groups[7]));
    }
  }

  // Discard prefix 100::/64
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return true;
  }

  // Teredo 2001::/32, Benchmarking 2001:2::/48, Documentation 2001:db8::/32
  if (groups[0] === 0x2001 && groups[1] === 0x0000) return true;
  if (groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0x0000) return true;
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

  // 6to4 2002::/16
  if (groups[0] === 0x2002) {
    return isPrivateOrReservedIpv4(groupsToIpv4Octets(groups[1], groups[2]));
  }

  return false;
}

/**
 * Synchronous structural validation for outbound URLs:
 * - Parses via `new URL()`
 * - Enforces `https:` (or `http:` strictly for loopback hosts when `allowLoopbackHttp: true`)
 * - Blocks embedded credentials (`username` / `password`)
 * - Blocks cloud metadata hostnames and private/link-local/ULA IP literals
 */
export function validateOutboundUrlSyntax(
  rawUrl: string,
  options: OutboundUrlOptions = {}
): URL {
  const label = options.label || "Outbound URL";
  const allowLoopbackHttp = Boolean(options.allowLoopbackHttp);

  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new OutboundUrlValidationError(`${label} is required.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new OutboundUrlValidationError(`${label} is not a valid URL.`);
  }

  if (parsed.username || parsed.password) {
    throw new OutboundUrlValidationError(`${label} must not contain embedded credentials.`);
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    throw new OutboundUrlValidationError(`${label} must include a valid hostname.`);
  }

  if (BLOCKED_METADATA_HOSTNAMES.has(hostname)) {
    throw new OutboundUrlValidationError(`${label} host is not allowed.`);
  }

  if (parsed.protocol === "http:") {
    if (!allowLoopbackHttp) {
      throw new OutboundUrlValidationError(`${label} must use https://.`);
    }
    if (!isLoopbackHostname(hostname)) {
      throw new OutboundUrlValidationError(
        `${label} allows http:// only for local loopback hosts (localhost, 127.0.0.1, ::1).`
      );
    }
  } else if (parsed.protocol !== "https:") {
    throw new OutboundUrlValidationError(
      `${label} uses an unsupported protocol "${parsed.protocol}". Only https: is allowed.`
    );
  }

  const isLoopback = isLoopbackHostname(hostname);
  if (isLoopback && !allowLoopbackHttp) {
    throw new OutboundUrlValidationError(`${label} must not target a loopback address.`);
  }

  if (net.isIP(hostname) !== 0) {
    if (isLoopbackIp(hostname)) {
      if (!allowLoopbackHttp) {
        throw new OutboundUrlValidationError(`${label} must not target a loopback address.`);
      }
    } else if (isPrivateOrReservedIp(hostname)) {
      throw new OutboundUrlValidationError(
        `${label} must not target a private, link-local, or reserved IP address.`
      );
    }
  }

  return parsed;
}

/**
 * Creates a Node.js `http`/`https` Agent `lookup` callback pinned to a pre-validated IP address
 * to prevent DNS rebinding between URL validation and socket connection.
 */
export function createPinnedLookup(address: string, family: 4 | 6) {
  return (
    _hostname: string,
    options:
      | dns.LookupOneOptions
      | dns.LookupAllOptions
      | number
      | ((err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void)
      | undefined,
    callback?: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number
    ) => void
  ) => {
    if (typeof options === "function") {
      options(null, address, family);
      return;
    }
    if (typeof options === "object" && options !== null && options.all) {
      callback?.(null, [{ address, family }]);
      return;
    }
    callback?.(null, address, family);
  };
}

/**
 * Full async outbound URL validator:
 * 1. Performs synchronous structural, scheme, credential, and IP literal checks.
 * 2. Resolves hostnames via DNS and verifies every returned IP address is safe
 *    (rejecting loopback unless `allowLoopbackHttp: true` on a loopback host,
 *     and always rejecting RFC 1918 private, link-local, metadata, and IPv6 ULA addresses).
 * 3. Returns pinned `httpAgent` / `httpsAgent` instances bound to the validated IP
 *    to mitigate DNS rebinding.
 */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: OutboundUrlOptions = {}
): Promise<ValidatedOutboundUrl> {
  const label = options.label || "Outbound URL";
  const allowLoopbackHttp = Boolean(options.allowLoopbackHttp);
  const parsed = validateOutboundUrlSyntax(rawUrl, options);
  const hostname = normalizeHostname(parsed.hostname);

  let addresses: OutboundLookupAddress[];
  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 || ipVersion === 6) {
    addresses = [{ address: hostname, family: ipVersion }];
  } else {
    const lookupFn = options.lookup ?? defaultDnsLookup;
    try {
      addresses = await lookupFn(hostname, { all: true, verbatim: true });
    } catch {
      throw new OutboundUrlValidationError(`${label} hostname could not be resolved.`);
    }
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new OutboundUrlValidationError(`${label} hostname did not resolve to any IP address.`);
  }

  const loopbackHostAllowed = allowLoopbackHttp && isLoopbackHostname(hostname);

  for (const record of addresses) {
    if (loopbackHostAllowed) {
      if (!isLoopbackIp(record.address)) {
        throw new OutboundUrlValidationError(
          `${label} loopback hostname resolved to a non-loopback address.`
        );
      }
    } else if (isPrivateOrReservedIp(record.address)) {
      throw new OutboundUrlValidationError(
        `${label} resolved to a blocked private, loopback, or link-local IP address.`
      );
    }
  }

  const primary = addresses[0];
  const pinnedFamily: 4 | 6 = primary.family === 6 || net.isIPv6(primary.address) ? 6 : 4;
  const pinnedLookup = createPinnedLookup(primary.address, pinnedFamily);

  return {
    url: parsed,
    href: parsed.toString(),
    hostname,
    pinnedAddress: primary.address,
    pinnedFamily,
    httpAgent: new http.Agent({ keepAlive: false, lookup: pinnedLookup }),
    httpsAgent: new https.Agent({ keepAlive: false, lookup: pinnedLookup }),
  };
}
