'use strict';

function isLoopbackHostname(hostname) {
  if (typeof hostname !== 'string') return false;
  const normalized = hostname.toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

/**
 * Parses and validates an external URL for safe handoff to shell.openExternal.
 * Allows https: URLs, and optionally http: strictly for loopback origins.
 * Returns a URL instance when safe, or null otherwise.
 */
function parseSafeExternalUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol === 'https:') {
    return parsed;
  }

  if (parsed.protocol === 'http:') {
    if (options.allowLoopbackHttp === false) return null;
    if (!isLoopbackHostname(parsed.hostname)) return null;
    if (Array.isArray(options.allowedHttpOrigins)) {
      return options.allowedHttpOrigins.includes(parsed.origin) ? parsed : null;
    }
    return parsed;
  }

  return null;
}

function isSafeExternalUrl(rawUrl, options = {}) {
  return parseSafeExternalUrl(rawUrl, options) !== null;
}

/**
 * Checks whether a top-level navigation target stays on the allowed app origin.
 */
function isAllowedNavigationUrl(navigationUrl, allowedOrigin) {
  if (typeof navigationUrl !== 'string' || typeof allowedOrigin !== 'string') return false;
  if (!allowedOrigin || allowedOrigin === 'null') return false;
  const trimmed = navigationUrl.trim();
  if (!trimmed) return false;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return parsed.origin === allowedOrigin;
  } catch {
    return false;
  }
}

module.exports = {
  isLoopbackHostname,
  parseSafeExternalUrl,
  isSafeExternalUrl,
  isAllowedNavigationUrl,
};
