import { NextRequest, NextResponse } from 'next/server';
import { requireValidLicense } from '@/lib/license/guard';
import { addToDnc, listDnc, removeFromDnc } from '@/lib/dnc-store';
import { escapeCsvCell } from '@/lib/csv-utils';

export const dynamic = 'force-dynamic';

function parsePhonesFromCsvText(csvText: string): Array<{ phone: string; reason?: string }> {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const items: Array<{ phone: string; reason?: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i]
      .split(/[,;\t]/)
      .map((c) => c.trim().replace(/^["']|["']$/g, ''));
    const first = cols[0] || '';
    if (i === 0 && /^(phone|number|mobile|contact|recipient|tel)/i.test(first)) {
      continue;
    }
    if (first) {
      items.push({ phone: first, reason: cols[1] || undefined });
    }
  }
  return items;
}

export async function GET(req: NextRequest) {
  try {
    const lic = await requireValidLicense();
    if (!lic.valid) return lic.response;

    const searchParams = req.nextUrl.searchParams;
    const format = (searchParams.get('format') || 'json').toLowerCase();
    const search = searchParams.get('search') || undefined;
    const limitParam = searchParams.get('limit');
    const limit = limitParam ? parseInt(limitParam, 10) : 1000;

    const contacts = await listDnc({
      search,
      limit: Number.isFinite(limit) ? limit : 1000,
    });

    if (format === 'csv') {
      const header = 'phone,reason,source,createdAt';
      const rows = contacts.map((c) =>
        [
          escapeCsvCell(c.phone),
          escapeCsvCell(c.reason),
          escapeCsvCell(c.source),
          escapeCsvCell(c.createdAt.toISOString()),
        ].join(',')
      );
      const csv = [header, ...rows].join('\r\n');
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="dnc-blacklist.csv"',
        },
      });
    }

    return NextResponse.json({
      success: true,
      contacts,
      total: contacts.length,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch DNC list' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const lic = await requireValidLicense();
    if (!lic.valid) return lic.response;

    const contentType = req.headers.get('content-type') || '';
    let body: any = {};

    if (contentType.includes('text/csv') || contentType.includes('text/plain')) {
      const rawCsv = await req.text();
      body = { csv: rawCsv, source: 'csv_import' };
    } else {
      body = await req.json().catch(() => ({}));
    }

    const defaultCountryCode = String(body.defaultCountryCode || '20');
    const defaultReason = String(body.reason || 'opt_out');
    const defaultSource = String(body.source || (body.csv ? 'csv_import' : 'manual'));

    const entries: Array<{ phone: string; reason?: string }> = [];

    if (typeof body.csv === 'string' && body.csv.trim()) {
      entries.push(...parsePhonesFromCsvText(body.csv));
    }
    if (Array.isArray(body.phones)) {
      for (const p of body.phones) {
        if (typeof p === 'string' && p.trim()) {
          entries.push({ phone: p.trim() });
        } else if (p && typeof p === 'object' && p.phone) {
          entries.push({ phone: String(p.phone).trim(), reason: p.reason });
        }
      }
    }
    if (typeof body.phone === 'string' && body.phone.trim()) {
      entries.push({ phone: body.phone.trim(), reason: body.reason });
    }

    if (entries.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Provide phone, phones[], or csv to add to DNC blacklist.' },
        { status: 400 }
      );
    }

    const added = [];
    const skipped: Array<{ phone: string; error: string }> = [];

    for (const entry of entries) {
      try {
        const record = await addToDnc(
          entry.phone,
          entry.reason || defaultReason,
          defaultSource,
          defaultCountryCode
        );
        added.push(record);
      } catch (err: any) {
        skipped.push({ phone: entry.phone, error: err.message || 'Invalid phone' });
      }
    }

    return NextResponse.json({
      success: true,
      addedCount: added.length,
      skippedCount: skipped.length,
      added,
      skipped,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to add to DNC blacklist' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const lic = await requireValidLicense();
    if (!lic.valid) return lic.response;

    const searchParams = req.nextUrl.searchParams;
    let target = searchParams.get('id') || searchParams.get('phone') || '';
    let defaultCountryCode = searchParams.get('defaultCountryCode') || '20';

    if (!target) {
      const body = await req.json().catch(() => ({}));
      target = String(body.id || body.phone || '').trim();
      if (body.defaultCountryCode) {
        defaultCountryCode = String(body.defaultCountryCode);
      }
    }

    if (!target) {
      return NextResponse.json(
        { success: false, error: 'Provide id or phone to remove from DNC blacklist.' },
        { status: 400 }
      );
    }

    const removed = await removeFromDnc(target, defaultCountryCode);
    return NextResponse.json({
      success: true,
      removed,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to remove from DNC blacklist' },
      { status: 500 }
    );
  }
}
