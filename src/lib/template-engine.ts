import {
  CsvRow,
  MessageVariation,
  RecipientQueueItem,
  VariableValidationResult,
  VariationCondition,
} from '@/types/automation';
import { formatWhatsAppPhone } from './phone-formatter';

/**
 * Robust Regex matching dynamic variables in English, Arabic, numbers, dots, spaces, underscores:
 * Matches: {{name}}, {name}, ${name}, {{اسم_العميل}}, {النتيجة}, {1}, {2}, etc.
 */
const VARIABLE_REGEX = /(?:\$?\{\{|\$?\{)\s*([^{}\r\n]+?)\s*(?:\}\}|\})/g;
const SPINTAX_INNER_REGEX = /(?<!\{)\{([^{}\r\n]*\|[^{}\r\n]*)\}(?!\})/g;

/**
 * Returns true if the template contains at least one {opt1|opt2} spintax block.
 */
export function hasSpintax(text: string): boolean {
  if (!text) return false;
  return new RegExp(SPINTAX_INNER_REGEX.source).test(text);
}

/**
 * Resolves {opt1|opt2|opt3} spintax blocks (including nested blocks) with optional RNG.
 */
export function resolveSpintax(
  text: string,
  rng: () => number = Math.random
): string {
  if (!text) return '';
  let result = text;
  let guard = 0;
  const regex = new RegExp(SPINTAX_INNER_REGEX.source, 'g');

  while (regex.test(result) && guard < 12) {
    guard += 1;
    result = result.replace(
      new RegExp(SPINTAX_INNER_REGEX.source, 'g'),
      (_match, group: string) => {
        const options = group.split('|');
        const idx = Math.min(
          options.length - 1,
          Math.max(0, Math.floor(rng() * options.length))
        );
        return options[idx] ?? '';
      }
    );
    regex.lastIndex = 0;
  }

  return result;
}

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
      // Ignore spintax blocks like {Hello|Hi|Hey} so they aren't treated as missing CSV columns
      if (cleanVar && !cleanVar.startsWith('#') && !cleanVar.includes('|')) {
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
    extractVariables(varObj.content).forEach((v) => allVariables.add(v));
    if (varObj.imageUrl) {
      extractVariables(varObj.imageUrl).forEach((v) => allVariables.add(v));
    }
    if (Array.isArray(varObj.steps)) {
      varObj.steps.forEach((step) => {
        extractVariables(step.content).forEach((v) => allVariables.add(v));
        if (step.imageUrl) extractVariables(step.imageUrl).forEach((v) => allVariables.add(v));
        if (step.audioUrl) extractVariables(step.audioUrl).forEach((v) => allVariables.add(v));
        if (step.documentUrl) extractVariables(step.documentUrl).forEach((v) => allVariables.add(v));
        if (step.documentFilename) extractVariables(step.documentFilename).forEach((v) => allVariables.add(v));
      });
    }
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

/**
 * Interpolates variables in a message text template using values from a CSV row,
 * then resolves any {opt1|opt2} spintax blocks so every recipient receives unique text.
 * Handles English, Arabic, dynamic headers, index-based variables ({1}, {2}), and missing fallbacks.
 */
export function renderMessageTemplate(
  template: string,
  row: CsvRow,
  rng: () => number = Math.random
): string {
  if (!template) return '';

  const rowKeys = Object.keys(row).filter((k) => !k.startsWith('__'));

  const interpolated = template.replace(
    new RegExp(VARIABLE_REGEX.source, 'g'),
    (fullMatch, rawVarName) => {
      const varName = String(rawVarName || '').trim();
      if (!varName) return fullMatch;

      // Preserve single-brace spintax blocks for the spintax pass below
      if (
        varName.includes('|') &&
        !fullMatch.startsWith('{{') &&
        !fullMatch.startsWith('${')
      ) {
        return fullMatch;
      }

      // 1. Direct exact key match
      if (row[varName] !== undefined && row[varName] !== null) {
        return String(row[varName]);
      }

      // 2. Normalized key match (handles Arabic & case-insensitive matching)
      const targetNorm = normalizeKey(varName);
      const matchingKey = rowKeys.find((k) => normalizeKey(k) === targetNorm);
      if (matchingKey && row[matchingKey] !== undefined && row[matchingKey] !== null) {
        return String(row[matchingKey]);
      }

      // 3. Numerical column index match ({1} -> 1st column, {2} -> 2nd column)
      if (/^\d+$/.test(varName)) {
        const colIdx = parseInt(varName, 10) - 1; // 1-based index to 0-based
        if (colIdx >= 0 && colIdx < rowKeys.length) {
          const keyAtIdx = rowKeys[colIdx];
          if (row[keyAtIdx] !== undefined && row[keyAtIdx] !== null) {
            return String(row[keyAtIdx]);
          }
        }
      }

      // 4. Fallback if not found in CSV row: return empty string
      return '';
    }
  );

  return resolveSpintax(interpolated, rng);
}

/**
 * Returns the active (fully populated) conditions for a variation.
 * Supports both the new `conditions[]` array and the legacy single `condition`.
 */
export function getVariationConditions(variation?: MessageVariation | null): VariationCondition[] {
  if (!variation) return [];
  if (Array.isArray(variation.conditions) && variation.conditions.length > 0) {
    return variation.conditions.filter((c) => c && c.column?.trim() && c.value?.trim());
  }
  if (variation.condition && variation.condition.column?.trim() && variation.condition.value?.trim()) {
    return [variation.condition];
  }
  return [];
}

/**
 * Returns all raw condition rows (including partially filled ones) for editing UI.
 */
export function getEditableVariationConditions(variation?: MessageVariation | null): VariationCondition[] {
  if (!variation) return [];
  if (Array.isArray(variation.conditions)) {
    return variation.conditions;
  }
  if (variation.condition) {
    return [variation.condition];
  }
  return [];
}

/**
 * Checks whether a single CSV row satisfies all (or any) active conditions of a variation.
 * Returns true when the variation has no active conditions.
 */
export function rowMatchesVariationConditions(
  row: CsvRow,
  variation?: MessageVariation | null
): boolean {
  const active = getVariationConditions(variation);
  if (active.length === 0) return true;

  const rowKeys = Object.keys(row).filter((k) => !k.startsWith('__'));
  const evalOne = (cond: VariationCondition): boolean => {
    const col = cond.column.trim();
    const expected = cond.value.trim();
    const op = cond.operator === 'is_not' ? 'is_not' : 'is';
    const targetColNorm = normalizeKey(col);
    const actualKey =
      row[col] !== undefined ? col : rowKeys.find((k) => normalizeKey(k) === targetColNorm);
    const actualValue = actualKey ? String(row[actualKey] ?? '') : '';
    const equals = normalizeKey(actualValue) === normalizeKey(expected);
    return op === 'is_not' ? !equals : equals;
  };

  return variation?.conditionMatch === 'any' ? active.some(evalOne) : active.every(evalOne);
}

/**
 * Formats a concise human-readable summary of a variation's active conditions.
 */
export function formatVariationConditionsSummary(variation?: MessageVariation | null): string {
  const active = getVariationConditions(variation);
  if (active.length === 0) return '';
  const joiner = variation?.conditionMatch === 'any' ? ' OR ' : ' AND ';
  return active
    .map((c) => `${c.column.trim()} ${c.operator === 'is_not' ? 'is not' : 'is'} ${c.value.trim()}`)
    .join(joiner);
}

/**
 * Collects unique, trimmed, non-empty values for a column across loaded CSV rows.
 */
export function getUniqueColumnValues(rows: CsvRow[], column: string): string[] {
  const col = column.trim();
  if (!col || !rows || rows.length === 0) return [];
  const targetColNorm = normalizeKey(col);
  const seen = new Map<string, string>();
  for (const row of rows) {
    const actualKey =
      row[col] !== undefined
        ? col
        : Object.keys(row).find((k) => !k.startsWith('__') && normalizeKey(k) === targetColNorm);
    if (!actualKey) continue;
    const raw = String(row[actualKey] ?? '').trim();
    if (!raw) continue;
    const norm = normalizeKey(raw);
    if (!seen.has(norm)) {
      seen.set(norm, raw);
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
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

  const validVariations = variations.filter(
    (v) =>
      v.content.trim().length > 0 ||
      Boolean(v.imageUrl?.trim()) ||
      (Array.isArray(v.steps) &&
        v.steps.some(
          (s) =>
            s.content.trim().length > 0 ||
            Boolean(s.imageUrl?.trim()) ||
            Boolean(s.audioUrl?.trim()) ||
            Boolean(s.documentUrl?.trim())
        ))
  );
  if (validVariations.length === 0) return [];

  const unconditionalVariations = validVariations.filter(
    (v) => getVariationConditions(v).length === 0
  );

  return rows.map((row, index) => {
    // Match optional per-variation rule(s) (e.g. if entity is teacher AND city is not Cairo)
    const matchingConditional = validVariations.filter(
      (v) => getVariationConditions(v).length > 0 && rowMatchesVariationConditions(row, v)
    );

    const pool =
      matchingConditional.length > 0
        ? matchingConditional
        : unconditionalVariations.length > 0
        ? unconditionalVariations
        : validVariations;

    // Select variation from matching pool
    const randomIndex = Math.floor(Math.random() * pool.length);
    const assignedVariation = pool[randomIndex];

    // Determine raw contact string
    const rawContact = String(row[recipientColumn] || row.__id || `Recipient #${index + 1}`);

    // Auto-format phone with +20 Egypt / country code prefix
    const formattedContact = formatWhatsAppPhone(rawContact, defaultCountryCode) || rawContact;

    // Render message text specifically for this recipient row (Arabic + English dynamic variables)
    const resolvedMessage = renderMessageTemplate(assignedVariation.content, row);

    // Resolve image URL if the variation has one (also interpolate variables in it)
    const resolvedImageUrl = assignedVariation.imageUrl
      ? renderMessageTemplate(assignedVariation.imageUrl, row)
      : undefined;

    // Resolve optional ordered follow-up steps (greeting -> offer -> voice note / PDF / image)
    const resolvedSteps = Array.isArray(assignedVariation.steps)
      ? assignedVariation.steps
          .map((step) => {
            const stepContent = renderMessageTemplate(step.content || '', row);
            const stepImageUrl = step.imageUrl
              ? renderMessageTemplate(step.imageUrl, row).trim()
              : '';
            const stepAudioUrl = step.audioUrl
              ? renderMessageTemplate(step.audioUrl, row).trim()
              : '';
            const stepDocumentUrl = step.documentUrl
              ? renderMessageTemplate(step.documentUrl, row).trim()
              : '';
            const stepDocumentFilename = step.documentFilename
              ? renderMessageTemplate(step.documentFilename, row).trim()
              : '';
            const rawDelay = Number(step.delayBeforeSeconds);
            const delayBeforeSeconds = Number.isFinite(rawDelay)
              ? Math.min(Math.max(Math.round(rawDelay), 1), 60)
              : 3;
            const inferredType =
              step.stepType ||
              (stepAudioUrl
                ? 'audio'
                : stepDocumentUrl
                ? 'document'
                : stepImageUrl
                ? 'image'
                : 'text');
            return {
              stepType: inferredType,
              content: stepContent,
              imageUrl: stepImageUrl || undefined,
              audioUrl: stepAudioUrl || undefined,
              documentUrl: stepDocumentUrl || undefined,
              documentFilename: stepDocumentFilename || undefined,
              delayBeforeSeconds,
            };
          })
          .filter(
            (s) =>
              s.content.trim().length > 0 ||
              Boolean(s.imageUrl) ||
              Boolean(s.audioUrl) ||
              Boolean(s.documentUrl)
          )
      : undefined;

    return {
      id: `queue_${index + 1}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      recipientId: row.__id,
      recipientContact: formattedContact,
      rowData: row,
      assignedVariation,
      resolvedMessage,
      imageUrl: resolvedImageUrl || undefined,
      resolvedSteps: resolvedSteps && resolvedSteps.length > 0 ? resolvedSteps : undefined,
      status: 'queued',
    };
  });
}
