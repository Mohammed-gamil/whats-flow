import { NextRequest } from 'next/server';
import { escapeCsvCell } from '@/lib/csv-utils';

const mockListDnc = jest.fn();
const mockAddToDnc = jest.fn();
const mockRemoveFromDnc = jest.fn();

jest.mock('@/lib/license/guard', () => ({
  requireValidLicense: jest.fn(async () => ({ valid: true })),
}));

jest.mock('@/lib/dnc-store', () => ({
  listDnc: (...args: any[]) => mockListDnc(...args),
  addToDnc: (...args: any[]) => mockAddToDnc(...args),
  removeFromDnc: (...args: any[]) => mockRemoveFromDnc(...args),
}));

const mockGetState = jest.fn();
const mockListSavedCampaigns = jest.fn();

jest.mock('@/services/csv-automation-runner', () => ({
  CsvAutomationRunner: {
    getInstance: () => ({
      getState: (...args: any[]) => mockGetState(...args),
      listSavedCampaigns: (...args: any[]) => mockListSavedCampaigns(...args),
    }),
  },
}));

import { GET as getDnc, POST as postDnc } from '@/server/api/whatsapp/dnc/route';
import { GET as getAutomationRunner } from '@/server/api/whatsapp/automation-runner/route';

const { csvCell } = require('../../license-server/server');

describe('CSV formula injection neutralization (escapeCsvCell & csvCell)', () => {
  const implementations: Array<[string, (val: unknown) => string]> = [
    ['src/lib/csv-utils.ts escapeCsvCell', escapeCsvCell],
    ['license-server/server.js csvCell', csvCell],
  ];

  describe.each(implementations)('%s', (_name, fn) => {
    it('neutralizes leading formula trigger characters (=, +, -, @, \\t, \\r)', () => {
      expect(fn('=MARKER_FORMULA')).toBe("'=MARKER_FORMULA");
      expect(fn('+MARKER_EMAIL@example.com')).toBe("'+MARKER_EMAIL@example.com");
      expect(fn('-1+1')).toBe("'-1+1");
      expect(fn('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
      expect(fn('\t=cmd|calc')).toBe("'\t=cmd|calc");
      expect(fn('\r=cmd|calc')).toBe('"\'\r=cmd|calc"');
    });

    it('neutralizes formula characters preceded by whitespace or control characters', () => {
      expect(fn('  =1+1')).toBe("'  =1+1");
      expect(fn('\n+1+1')).toBe('"\'\n+1+1"');
      expect(fn('\u0000=SUM(A1)')).toBe("'\u0000=SUM(A1)");
      expect(fn('\t')).toBe("'\t");
      expect(fn('\r')).toBe('"\'\r"');
    });

    it('neutralizes international phone numbers and negative numbers', () => {
      expect(fn('+201001234567')).toBe("'+201001234567");
      expect(fn(-42)).toBe("'-42");
      expect(fn('-123.45')).toBe("'-123.45");
    });

    it('applies RFC 4180 quoting after formula prefix neutralization', () => {
      expect(fn('=HYPERLINK("http://example.com","click")')).toBe(
        '"\'=HYPERLINK(""http://example.com"",""click"")"'
      );
      expect(fn('+1,2')).toBe('"\'+1,2"');
      expect(fn('-line1\nline2')).toBe('"\'-line1\nline2"');
    });

    it('preserves RFC 4180 quoting for benign values containing commas, quotes, or newlines', () => {
      expect(fn('hello, world')).toBe('"hello, world"');
      expect(fn('say "hi"')).toBe('"say ""hi"""');
      expect(fn('line1\nline2')).toBe('"line1\nline2"');
      expect(fn('line1\r\nline2')).toBe('"line1\r\nline2"');
    });

    it('leaves benign values, empty strings, null, undefined, and positive numbers unprefixed', () => {
      expect(fn('Alice Smith')).toBe('Alice Smith');
      expect(fn('alice@example.com')).toBe('alice@example.com');
      expect(fn('201001234567')).toBe('201001234567');
      expect(fn(12345)).toBe('12345');
      expect(fn('')).toBe('');
      expect(fn(null)).toBe('');
      expect(fn(undefined)).toBe('');
    });
  });
});

describe('Desktop CSV export routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('neutralizes formula cells in GET /api/whatsapp/dnc?format=csv and round-trips +phone on CSV re-import', async () => {
    mockListDnc.mockResolvedValue([
      {
        phone: '+201001234567',
        reason: '=HYPERLINK("http://evil.invalid","opt-out")',
        source: '@import',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const exportReq = new NextRequest('http://localhost/api/whatsapp/dnc?format=csv');
    const exportRes = await getDnc(exportReq);
    expect(exportRes.status).toBe(200);
    const csv = await exportRes.text();
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('phone,reason,source,createdAt');
    expect(lines[1]).toBe(
      `'+201001234567,"'=HYPERLINK(""http://evil.invalid"",""opt-out"")",'@import,2026-01-01T00:00:00.000Z`
    );

    mockAddToDnc.mockResolvedValue({ phone: '+201001234567', reason: 'opt-out', source: 'csv_import' });
    const importCsv = `phone,reason\r\n'+201001234567,opt-out`;
    const importReq = new NextRequest('http://localhost/api/whatsapp/dnc', {
      method: 'POST',
      headers: { 'content-type': 'text/csv' },
      body: importCsv,
    });
    const importRes = await postDnc(importReq);
    expect(importRes.status).toBe(200);
    expect(mockAddToDnc).toHaveBeenCalledWith(
      '+201001234567',
      'opt-out',
      'csv_import',
      expect.any(String)
    );
  });

  it('neutralizes formula cells in GET /api/whatsapp/automation-runner?format=csv', async () => {
    mockGetState.mockResolvedValue({
      state: {
        queue: [
          {
            recipientContact: '+201001234567',
            status: 'failed',
            sessionLabel: 'Main',
            assignedVariation: { title: '-Promo' },
            sentAt: '2026-01-01T00:00:00.000Z',
            messageId: 'msg-1',
            errorCode: 'ERR',
            error: '=cmd|calc',
            resolvedMessage: '@hello, "world"',
          },
        ],
      },
    });
    mockListSavedCampaigns.mockResolvedValue([]);

    const req = new NextRequest('http://localhost/api/whatsapp/automation-runner?format=csv');
    const res = await getAutomationRunner(req);
    expect(res.status).toBe(200);
    const csv = await res.text();
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('recipient,status,session,variation,sentAt,messageId,errorCode,error,messagePreview');
    expect(lines[1]).toBe(
      `'+201001234567,failed,Main,'-Promo,2026-01-01T00:00:00.000Z,msg-1,ERR,'=cmd|calc,"'@hello, ""world"""`
    );
  });
});
