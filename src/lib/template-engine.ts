import {
  CsvRow,
  MessageVariation,
  RecipientQueueItem,
  VariableValidationResult,
} from '@/types/automation';
import { formatWhatsAppPhone } from './phone-formatter';

/**
 * Robust Regex matching dynamic variables in English, Arabic, numbers, dots, spaces, underscores:
 * Matches: {{name}}, {name}, ${name}, {{اسم_العميل}}, {النتيجة}, {1}, {2}, etc.
 */
const VARIABLE_REGEX = /(?:\$?\{\{|\$?\{)\s*([^{}\r\n]+?)\s*(?:\}\}|\})/g;

/**
 * Sanitizes variable key for matching (lowercasing, trimming spaces, normalizing Unicode).
 */
function normalizeKey(str: string): string {
  if (!str) return '';
  return str.trim().toLowerCase().normalize('NFC').replace(/[\s_\-\.]+/g, '');
}

/**
 * Extracts all unique dynamic variable names from a text template string.
 * Supports English & Arabic variable names (e.g. {{اسم_العميل}}, {1}, {{result}}).
 */
export function extractVariables(text: string): string[] {
  if (!text) return [];
  const matches = new Set<string>();
  let match: RegExpExecArray | null;

  const regex = new RegExp(VARIABLE_REGEX.source, 'g');
  while ((match = regex.exec(text)) !== null) {
    if (match[1]) {
      const cleanVar = match[1].trim();
      if (cleanVar && !cleanVar.startsWith('#')) {
        matches.add(cleanVar);
      }
    }
  }

  return Array.from(matches);
}

/**
 * Extracts all unique variables used across multiple message variations.
 */
export function extractVariablesFromVariations(variations: MessageVariation[]): string[] {
  const allVariables = new Set<string>();
  variations.forEach((varObj) => {
    const vars = extractVariables(varObj.content);
    vars.forEach((v) => allVariables.add(v));
  });
  return Array.from(allVariables);
}

/**
 * Validates whether all variables used in message variations exist in the CSV headers list.
 */
export function validateVariablesAgainstHeaders(
  variations: MessageVariation[],
  csvHeaders: string[]
): VariableValidationResult {
  const usedVariables = extractVariablesFromVariations(variations);
  const normalizedHeaderSet = new Set(csvHeaders.map((h) => normalizeKey(h)));

  const validVariables: string[] = [];
  const missingVariables: string[] = [];

  usedVariables.forEach((variable) => {
    const normVar = normalizeKey(variable);
    // Allow numerical index variables like {1}, {2} if csvHeaders exist
    const isNumIndex = /^\d+$/.test(variable) && parseInt(variable, 10) <= csvHeaders.length;

    if (normalizedHeaderSet.has(normVar) || isNumIndex) {
      validVariables.push(variable);
    } else {
      missingVariables.push(variable);
    }
  });

  return {
    isValid: missingVariables.length === 0,
    usedVariables,
    missingVariables,
    validVariables,
  };
}

interface RowKeyIndex {
  rowKeys: string[];
  normalizedMap: Map<string, string>;
}

interface LiteralSegment {
  type: 'literal';
  value: string;
}

interface VariableSegment {
  type: 'variable';
  varName: string;
  normalizedName: string;
  colIndex: number;
}

type TemplateSegment = LiteralSegment | VariableSegment;

interface CompiledTemplate {
  segments: TemplateSegment[];
  hasVariables: boolean;
  raw: string;
}

const NUMERIC_INDEX_REGEX = /^\d+$/;

/**
 * Builds filtered row keys and a first-match normalized header map for a CSV row.
 */
function buildRowKeyIndex(row: CsvRow): RowKeyIndex {
  const rowKeys: string[] = [];
  const normalizedMap = new Map<string, string>();

  for (const key of Object.keys(row)) {
    if (key.startsWith('__')) continue;
    rowKeys.push(key);
    const norm = normalizeKey(key);
    if (!normalizedMap.has(norm)) {
      normalizedMap.set(norm, key);
    }
  }

  return { rowKeys, normalizedMap };
}

/**
 * Zero-allocation check verifying that a row has the exact same non-internal keys in order.
 */
function hasMatchingRowKeys(row: CsvRow, expectedKeys: string[]): boolean {
  const isPlain = Object.getPrototypeOf(row) === Object.prototype;
  let idx = 0;
  for (const key in row) {
    if (!isPlain && !Object.prototype.hasOwnProperty.call(row, key)) continue;
    if (key.charCodeAt(0) === 95 && key.charCodeAt(1) === 95) continue;
    if (idx >= expectedKeys.length || expectedKeys[idx] !== key) {
      return false;
    }
    idx++;
  }
  return idx === expectedKeys.length;
}

/**
 * Pre-compiles a template string into literal and variable segments so regex parsing
 * and variable key normalization happen once per template instead of once per row.
 */
function compileTemplate(template: string): CompiledTemplate {
  if (!template) {
    return { segments: [], hasVariables: false, raw: '' };
  }

  const segments: TemplateSegment[] = [];
  let hasVariables = false;
  let lastIndex = 0;

  VARIABLE_REGEX.lastIndex = 0;
  for (const match of template.matchAll(VARIABLE_REGEX)) {
    const matchStart = match.index ?? 0;
    const fullMatch = match[0];
    const varName = String(match[1] || '').trim();

    if (matchStart > lastIndex) {
      segments.push({ type: 'literal', value: template.slice(lastIndex, matchStart) });
    }

    if (!varName) {
      segments.push({ type: 'literal', value: fullMatch });
    } else {
      hasVariables = true;
      segments.push({
        type: 'variable',
        varName,
        normalizedName: normalizeKey(varName),
        colIndex: NUMERIC_INDEX_REGEX.test(varName) ? parseInt(varName, 10) - 1 : -1,
      });
    }

    lastIndex = matchStart + fullMatch.length;
  }

  if (lastIndex < template.length) {
    segments.push({ type: 'literal', value: template.slice(lastIndex) });
  }

  return { segments, hasVariables, raw: template };
}

/**
 * Renders a pre-compiled template against a single CSV row using an O(1) header index.
 */
function renderCompiledTemplate(
  compiled: CompiledTemplate,
  row: CsvRow,
  getRowIndex: () => RowKeyIndex
): string {
  if (!compiled.hasVariables) {
    return compiled.raw;
  }

  let output = '';
  const { segments } = compiled;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.type === 'literal') {
      output += seg.value;
      continue;
    }

    // 1. Direct exact key match
    const directVal = row[seg.varName];
    if (directVal !== undefined && directVal !== null) {
      output += String(directVal);
      continue;
    }

    const rowIndex = getRowIndex();

    // 2. Normalized key match (handles Arabic & case-insensitive matching)
    const matchingKey = rowIndex.normalizedMap.get(seg.normalizedName);
    if (matchingKey) {
      const normalizedVal = row[matchingKey];
      if (normalizedVal !== undefined && normalizedVal !== null) {
        output += String(normalizedVal);
        continue;
      }
    }

    // 3. Numerical column index match ({1} -> 1st column, {2} -> 2nd column)
    if (seg.colIndex >= 0 && seg.colIndex < rowIndex.rowKeys.length) {
      const keyAtIdx = rowIndex.rowKeys[seg.colIndex];
      const idxVal = row[keyAtIdx];
      if (idxVal !== undefined && idxVal !== null) {
        output += String(idxVal);
        continue;
      }
    }

    // 4. Fallback if not found in CSV row: empty string
  }

  return output;
}

/**
 * Interpolates variables in a message text template using values from a CSV row.
 * Handles English, Arabic, dynamic headers, index-based variables ({1}, {2}), and missing fallbacks.
 */
export function renderMessageTemplate(template: string, row: CsvRow): string {
  if (!template) return '';

  let rowIndex: RowKeyIndex | null = null;
  const getRowIndex = (): RowKeyIndex => {
    if (!rowIndex) {
      rowIndex = buildRowKeyIndex(row);
    }
    return rowIndex;
  };

  VARIABLE_REGEX.lastIndex = 0;
  return template.replace(VARIABLE_REGEX, (fullMatch, rawVarName) => {
    const varName = String(rawVarName || '').trim();
    if (!varName) return fullMatch;

    // 1. Direct exact key match
    if (row[varName] !== undefined && row[varName] !== null) {
      return String(row[varName]);
    }

    const index = getRowIndex();

    // 2. Normalized key match (handles Arabic & case-insensitive matching)
    const targetNorm = normalizeKey(varName);
    const matchingKey = index.normalizedMap.get(targetNorm);
    if (matchingKey && row[matchingKey] !== undefined && row[matchingKey] !== null) {
      return String(row[matchingKey]);
    }

    // 3. Numerical column index match ({1} -> 1st column, {2} -> 2nd column)
    if (NUMERIC_INDEX_REGEX.test(varName)) {
      const colIdx = parseInt(varName, 10) - 1; // 1-based index to 0-based
      if (colIdx >= 0 && colIdx < index.rowKeys.length) {
        const keyAtIdx = index.rowKeys[colIdx];
        if (row[keyAtIdx] !== undefined && row[keyAtIdx] !== null) {
          return String(row[keyAtIdx]);
        }
      }
    }

    // 4. Fallback if not found in CSV row: return empty string if blank, or key name
    return '';
  });
}

/**
 * Builds the recipient queue by assigning exactly ONE randomly selected variation to each recipient.
 * Formats phone numbers automatically with +20 Egypt / international prefix.
 */
export function buildRecipientQueue(
  rows: CsvRow[],
  recipientColumn: string,
  variations: MessageVariation[],
  defaultCountryCode: string = '20'
): RecipientQueueItem[] {
  if (!rows || rows.length === 0 || !variations || variations.length === 0) {
    return [];
  }

  const validVariations = variations.filter((v) => v.content.trim().length > 0);
  if (validVariations.length === 0) return [];

  const compiledVariations = validVariations.map((variation) => ({
    variation,
    compiledContent: compileTemplate(variation.content),
    compiledImageUrl: variation.imageUrl ? compileTemplate(variation.imageUrl) : undefined,
  }));

  const sharedRowIndex = buildRowKeyIndex(rows[0]);

  return rows.map((row, index) => {
    // Select variation
    const randomIndex = Math.floor(Math.random() * compiledVariations.length);
    const { variation: assignedVariation, compiledContent, compiledImageUrl } =
      compiledVariations[randomIndex];

    // Lazily reuse the shared column index for homogeneous rows; fall back per-row if keys differ
    let resolvedRowIndex: RowKeyIndex | null = null;
    const getRowIndex = (): RowKeyIndex => {
      if (!resolvedRowIndex) {
        resolvedRowIndex =
          index === 0 || hasMatchingRowKeys(row, sharedRowIndex.rowKeys)
            ? sharedRowIndex
            : buildRowKeyIndex(row);
      }
      return resolvedRowIndex;
    };

    // Determine raw contact string
    const rawContact = String(row[recipientColumn] || row.__id || `Recipient #${index + 1}`);

    // Auto-format phone with +20 Egypt / country code prefix
    const formattedContact = formatWhatsAppPhone(rawContact, defaultCountryCode) || rawContact;

    // Render message text specifically for this recipient row (Arabic + English dynamic variables)
    const resolvedMessage = renderCompiledTemplate(compiledContent, row, getRowIndex);

    // Resolve image URL if the variation has one (also interpolate variables in it)
    const resolvedImageUrl = compiledImageUrl
      ? renderCompiledTemplate(compiledImageUrl, row, getRowIndex)
      : undefined;

    return {
      id: `queue_${index + 1}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      recipientId: row.__id,
      recipientContact: formattedContact,
      variationTitle: assignedVariation.title,
      resolvedMessage,
      imageUrl: resolvedImageUrl || undefined,
      status: 'queued',
    };
  });
}
