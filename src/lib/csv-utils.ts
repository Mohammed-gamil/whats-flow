const CSV_FORMULA_PREFIX_RE = /^[\s\u0000-\u001F]*[=+\-@\t\r]/;

/**
 * Escapes a single CSV cell per RFC 4180 while neutralizing spreadsheet
 * formula trigger prefixes (=, +, -, @, tab, CR, including after leading
 * whitespace or control characters) with a leading single quote.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = CSV_FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
