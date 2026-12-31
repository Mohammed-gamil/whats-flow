import { parseCsv, SAMPLE_CSV_DATASETS } from '@/lib/csv-parser';
import type { CsvRow } from '@/types/automation';
import {
  extractVariables,
  extractVariablesFromVariations,
  validateVariablesAgainstHeaders,
  renderMessageTemplate,
  buildRecipientQueue,
} from '@/lib/template-engine';
import { findCompatibleTemplates, DEFAULT_SAVED_TEMPLATES } from '@/lib/template-store';
import { validateAndSanitizeDelay } from '@/lib/automation-engine';

describe('CSV Parsing & Auto-Detection Engine', () => {
  it('should auto-detect column headers and recipient column', () => {
    const csv = `name,phone,result\nAlice,+123456789,Pass\nBob,+987654321,Fail`;
    const parsed = parseCsv(csv);

    expect(parsed.headers).toEqual(['name', 'phone', 'result']);
    expect(parsed.recipientColumn).toBe('phone');
    expect(parsed.rows.length).toBe(2);
    expect(parsed.rows[0].name).toBe('Alice');
    expect(parsed.rows[0].result).toBe('Pass');
  });

  it('should validate CSV headers and rows presence', () => {
    const emptyCsv = ``;
    const parsed = parseCsv(emptyCsv);
    expect(parsed.errors.length).toBeGreaterThan(0);
    expect(parsed.headers.length).toBe(0);
  });

  it('should correctly parse sample datasets', () => {
    const sample = SAMPLE_CSV_DATASETS[0];
    const parsed = parseCsv(sample.csv);
    expect(parsed.headers).toContain('name');
    expect(parsed.headers).toContain('result');
    expect(parsed.rows.length).toBe(5);
  });
});

describe('Message Builder & Dynamic Variables Engine', () => {
  it('should extract variables enclosed in double curly brackets', () => {
    const template = 'Hello {{name}}, your result is {{result}}. Call {{phone}}.';
    const vars = extractVariables(template);
    expect(vars).toEqual(['name', 'result', 'phone']);
  });

  it('should validate that all message variables exist in CSV headers', () => {
    const csvHeaders = ['name', 'phone', 'result'];
    const variations = [
      { id: '1', title: 'V1', content: 'Hello {{name}}, result: {{result}}' },
      { id: '2', title: 'V2', content: 'Hi {{name}}, missing var: {{discount}}' },
    ];

    const validation = validateVariablesAgainstHeaders(variations, csvHeaders);
    expect(validation.isValid).toBe(false);
    expect(validation.validVariables).toEqual(['name', 'result']);
    expect(validation.missingVariables).toEqual(['discount']);
  });

  it('should interpolate template variables with row data', () => {
    const row = { __id: 'row_1', name: 'Sarah', result: 'Passed' };
    const template = 'Hello {{name}}, you {{result}}!';
    const rendered = renderMessageTemplate(template, row);
    expect(rendered).toBe('Hello Sarah, you Passed!');
  });

  it('should resolve Arabic, case-insensitive, and separator-normalized keys consistently across sequential calls', () => {
    const row = {
      __id: 'row_1',
      'Full Name': 'Omar Ali',
      'اسم العميل': 'عمر علي',
      'Order-ID': 'ORD-42',
    };
    const template = 'Hi {{full_name}} ({{اسم_العميل}}) - {{ORDER.ID}} / {{missing}} / {{   }}';

    expect(renderMessageTemplate(template, row)).toBe('Hi Omar Ali (عمر علي) - ORD-42 /  / {{   }}');
    // Sequential call verifies reused global RegExp does not skip matches
    expect(renderMessageTemplate(template, row)).toBe('Hi Omar Ali (عمر علي) - ORD-42 /  / {{   }}');
  });

  it('should preserve first-match precedence for duplicate normalized headers and resolve 1-based numeric indexes', () => {
    const row = {
      __id: 'row_1',
      'Full Name': 'First Match',
      'full_name': 'Second Match',
      'Phone': '+201000000001',
    };

    // Normalized lookup for a non-exact spelling picks the first matching column
    expect(renderMessageTemplate('{{FULL-NAME}}', row)).toBe('First Match');
    // Direct exact match still wins when the key matches verbatim
    expect(renderMessageTemplate('{{full_name}}', row)).toBe('Second Match');
    // 1-based numeric column indexes skip __id
    expect(renderMessageTemplate('{1} | {2} | {3} | {4} | {0}', row)).toBe(
      'First Match | Second Match | +201000000001 |  | '
    );
  });
});

describe('Multiple Variations & Distribution Rules', () => {
  it('should assign exactly one variation to each recipient with no duplicates', () => {
    const rows = [
      { __id: 'r1', phone: '+1001', name: 'User 1' },
      { __id: 'r2', phone: '+1002', name: 'User 2' },
      { __id: 'r3', phone: '+1003', name: 'User 3' },
    ];
    const variations = [
      { id: 'v1', title: 'Var 1', content: 'Hello {{name}} - Option A' },
      { id: 'v2', title: 'Var 2', content: 'Hi {{name}} - Option B' },
    ];

    const queue = buildRecipientQueue(rows, 'phone', variations);
    expect(queue.length).toBe(3);

    // Each recipient should have exactly 1 assigned variation
    queue.forEach((item) => {
      expect(item.assignedVariation).toBeDefined();
      expect(item.resolvedMessage).toContain('User');
      expect(item.status).toBe('queued');
    });
  });

  it('should resolve exact, normalized, Arabic, numeric, and imageUrl variables in buildRecipientQueue', () => {
    const rows = [
      {
        __id: 'r1',
        'Full Name': 'Layla Hassan',
        'اسم العميل': 'ليلى حسن',
        'Phone': '01012345678',
        'Image_Slug': 'layla-card',
      },
      {
        __id: 'r2',
        'Full Name': 'Karim Adel',
        'اسم العميل': 'كريم عادل',
        'Phone': '01087654321',
        'Image_Slug': 'karim-card',
      },
    ];
    const variations = [
      {
        id: 'v1',
        title: 'Var 1',
        content: 'Hello {{full_name}} ({{اسم_العميل}}), col3={3}, exact={{Full Name}}',
        imageUrl: 'https://cdn.example.com/{{image-slug}}/{1}.png',
      },
    ];

    const queue = buildRecipientQueue(rows, 'Phone', variations);
    expect(queue).toHaveLength(2);
    expect(queue[0].resolvedMessage).toBe(
      'Hello Layla Hassan (ليلى حسن), col3=01012345678, exact=Layla Hassan'
    );
    expect(queue[0].imageUrl).toBe('https://cdn.example.com/layla-card/Layla Hassan.png');
    expect(queue[1].resolvedMessage).toBe(
      'Hello Karim Adel (كريم عادل), col3=01087654321, exact=Karim Adel'
    );
    expect(queue[1].imageUrl).toBe('https://cdn.example.com/karim-card/Karim Adel.png');
  });

  it('should fall back to per-row indexing for heterogeneous rows in buildRecipientQueue', () => {
    const rows: CsvRow[] = [
      { __id: 'r1', phone: '01011111111', 'Full Name': 'Alice' },
      { __id: 'r2', phone: '01022222222', 'Full Name': 'Bob', 'Bonus Code': 'VIP2026' },
      { __id: 'r3', 'Bonus Code': 'FIRSTCOL', phone: '01033333333', 'Full Name': 'Charlie' },
    ];
    const variations = [
      {
        id: 'v1',
        title: 'Heterogeneous Var',
        content: '{{full_name}} | {{bonus_code}} | first={1}',
        imageUrl: 'https://cdn.example.com/{{bonus-code}}.png',
      },
    ];

    const queue = buildRecipientQueue(rows, 'phone', variations);
    expect(queue).toHaveLength(3);

    // Row 0: no Bonus Code column
    expect(queue[0].resolvedMessage).toBe('Alice |  | first=01011111111');
    expect(queue[0].imageUrl).toBe('https://cdn.example.com/.png');

    // Row 1: extra Bonus Code key not present on row 0
    expect(queue[1].resolvedMessage).toBe('Bob | VIP2026 | first=01022222222');
    expect(queue[1].imageUrl).toBe('https://cdn.example.com/VIP2026.png');

    // Row 2: reordered keys so {1} resolves to Bonus Code
    expect(queue[2].resolvedMessage).toBe('Charlie | FIRSTCOL | first=FIRSTCOL');
    expect(queue[2].imageUrl).toBe('https://cdn.example.com/FIRSTCOL.png');

    // Parity check with standalone renderMessageTemplate
    rows.forEach((row, idx) => {
      expect(queue[idx].resolvedMessage).toBe(renderMessageTemplate(variations[0].content, row));
      expect(queue[idx].imageUrl).toBe(renderMessageTemplate(variations[0].imageUrl!, row));
    });
  });
});

describe('Delay Control Rule Enforcement', () => {
  it('should enforce a safety minimum delay of 5 seconds', () => {
    const invalidDelay = validateAndSanitizeDelay(2);
    expect(invalidDelay.isValid).toBe(false);
    expect(invalidDelay.sanitizedSeconds).toBe(5);
    expect(invalidDelay.totalSeconds).toBe(5);

    const validFastDelay = validateAndSanitizeDelay(10);
    expect(validFastDelay.isValid).toBe(true);
    expect(validFastDelay.sanitizedSeconds).toBe(10);
    expect(validFastDelay.totalSeconds).toBe(10);

    const valid30sDelay = validateAndSanitizeDelay(30);
    expect(valid30sDelay.isValid).toBe(true);
    expect(valid30sDelay.sanitizedSeconds).toBe(30);
    expect(valid30sDelay.totalSeconds).toBe(30);

    const validMinuteDelay = validateAndSanitizeDelay(3, true); // 3 minutes
    expect(validMinuteDelay.isValid).toBe(true);
    expect(validMinuteDelay.sanitizedMinutes).toBe(3);
    expect(validMinuteDelay.totalSeconds).toBe(180);
  });
});

describe('Saved Templates Compatibility Matching', () => {
  it('should detect compatible templates based on matching CSV column names', () => {
    const csvHeaders = ['name', 'phone', 'course', 'result', 'grade'];
    const matches = findCompatibleTemplates(csvHeaders, DEFAULT_SAVED_TEMPLATES);

    const examTpl = matches.find((m) => m.template.id === 'tpl_exam_results');
    expect(examTpl?.isCompatible).toBe(true);
    expect(examTpl?.compatibilityPercentage).toBe(100);

    const billingTpl = matches.find((m) => m.template.id === 'tpl_billing_notice');
    expect(billingTpl?.isCompatible).toBe(false); // Missing invoice_id, amount
    expect(billingTpl?.missingVariables).toContain('invoice_id');
  });
});
