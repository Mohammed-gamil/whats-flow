const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');

class OutboundUrlValidationError extends Error {
  constructor(message, code = 'INVALID_OUTBOUND_URL') {
    super(message);
    this.name = 'OutboundUrlValidationError';
    this.statusCode = 400;
    this.code = code;
  }
}

const BLOCKED_METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'metadata.azure.com',
  'instance-data',
  'instance-data.ec2.internal',
]);

function normalizeHostname(rawHost) {
  let host = String(rawHost || '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  return host.replace(/\.+$/, '');
}

function parseIpv4Octets(ip) {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return parts;
}

function parseIpv6Groups(rawIp) {
  let ip = normalizeHostname(rawIp);
  if (!net.isIPv6(ip)) return null;

  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const ipv4Part = ip.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Part);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part) => {
    if (!part) return [];
    const tokens = part.split(':');
    const nums = [];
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

  return [...left, ...Array(missing).fill(0), ...right];
}

function groupsToIpv4Octets(hi, lo) {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

function isIpv4Loopback(octets) {
  return octets[0] === 127;
}

function isPrivateOrReservedIpv4(octets) {
  const [a, b, c, d] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba metadata
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function isLoopbackIp(rawIp) {
  if (typeof rawIp !== 'string' || !rawIp.trim()) return false;
  const ip = normalizeHostname(rawIp);

  const v4 = parseIpv4Octets(ip);
  if (v4) return isIpv4Loopback(v4);

  const groups = parseIpv6Groups(ip);
  if (!groups) return false;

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

function isLoopbackHostname(rawHost) {
  const host = normalizeHostname(rawHost);
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return isLoopbackIp(host);
}

function isPrivateOrReservedIp(rawIp) {
  if (typeof rawIp !== 'string' || !rawIp.trim()) return true;
  const ip = normalizeHostname(rawIp);

  const v4 = parseIpv4Octets(ip);
  if (v4) return isPrivateOrReservedIpv4(v4);

  const groups = parseIpv6Groups(ip);
  if (!groups) return true;

  if (groups.every((g) => g === 0)) return true;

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

  if ((groups[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((groups[0] & 0xfe00) === 0xfc00) return true; // ULA
  if ((groups[0] & 0xffc0) === 0xfec0) return true; // site-local
  if ((groups[0] & 0xff00) === 0xff00) return true; // multicast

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

  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    if (groups[2] === 0x0001) return true;
    if (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
      return isPrivateOrReservedIpv4(groupsToIpv4Octets(groups[6], groups[7]));
    }
  }

  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true;
  if (groups[0] === 0x2001 && groups[1] === 0x0000) return true;
  if (groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0x0000) return true;
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

  if (groups[0] === 0x2002) {
    return isPrivateOrReservedIpv4(groupsToIpv4Octets(groups[1], groups[2]));
  }

  return false;
}

function validateOutboundUrlSyntax(rawUrl, options = {}) {
  const label = options.label || 'Outbound URL';
  const allowLoopbackHttp = Boolean(options.allowLoopbackHttp);

  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new OutboundUrlValidationError(`${label} is required.`);
  }

  let parsed;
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

  if (parsed.protocol === 'http:') {
    if (!allowLoopbackHttp) {
      throw new OutboundUrlValidationError(`${label} must use https://.`);
    }
    if (!isLoopbackHostname(hostname)) {
      throw new OutboundUrlValidationError(
        `${label} allows http:// only for local loopback hosts (localhost, 127.0.0.1, ::1).`
      );
    }
  } else if (parsed.protocol !== 'https:') {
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

function createPinnedLookup(address, family) {
  return (_hostname, options, callback) => {
    if (typeof options === 'function') {
      options(null, address, family);
      return;
    }
    if (typeof options === 'object' && options !== null && options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}

async function assertSafeOutboundUrl(rawUrl, options = {}) {
  const label = options.label || 'Outbound URL';
  const allowLoopbackHttp = Boolean(options.allowLoopbackHttp);
  const parsed = validateOutboundUrlSyntax(rawUrl, options);
  const hostname = normalizeHostname(parsed.hostname);

  let addresses;
  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 || ipVersion === 6) {
    addresses = [{ address: hostname, family: ipVersion }];
  } else {
    const lookupFn = options.lookup || ((h, opts) => dns.promises.lookup(h, opts));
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
  const pinnedFamily = primary.family === 6 || net.isIPv6(primary.address) ? 6 : 4;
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

module.exports = {
  OutboundUrlValidationError,
  isLoopbackIp,
  isLoopbackHostname,
  isPrivateOrReservedIp,
  validateOutboundUrlSyntax,
  createPinnedLookup,
  assertSafeOutboundUrl,
};
