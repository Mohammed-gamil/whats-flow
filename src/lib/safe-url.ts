export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

export interface SafeUrlOptions {
  allowLocalHttp?: boolean;
}

/**
 * Parses and validates an external URL.
 * Allows https: URLs, and optionally http: strictly for loopback hosts (127.0.0.1 / localhost / [::1]).
 * Returns the normalized URL string when safe, or an empty string otherwise.
 */
export function sanitizeExternalUrl(rawUrl: unknown, options: SafeUrlOptions = {}): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }

  if (parsed.protocol === 'https:') {
    return parsed.toString();
  }

  if (parsed.protocol === 'http:' && options.allowLocalHttp && isLoopbackHostname(parsed.hostname)) {
    return parsed.toString();
  }

  return '';
}

export function isSafeExternalUrl(rawUrl: unknown, options: SafeUrlOptions = {}): boolean {
  return sanitizeExternalUrl(rawUrl, options) !== '';
}

export function openSafeExternalUrl(rawUrl: unknown, options: SafeUrlOptions = { allowLocalHttp: true }): boolean {
  const safeUrl = sanitizeExternalUrl(rawUrl, options);
  if (!safeUrl || typeof window === 'undefined') return false;
  window.open(safeUrl, '_blank', 'noopener,noreferrer');
  return true;
}
