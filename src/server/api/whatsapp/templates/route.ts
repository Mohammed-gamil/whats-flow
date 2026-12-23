import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { SavedTemplate } from '@/types/automation';
import { DEFAULT_SAVED_TEMPLATES } from '@/lib/template-store';

export const dynamic = 'force-dynamic';

const LEGACY_TEMPLATES_FILE = path.join(process.cwd(), 'prisma', 'templates.json');

/**
 * Resolves the update-safe persistent templates.json path inside Electron's userData
 * (LICENSE_DATA_DIR or SQLite DATABASE_URL folder), never inside the overwritten install dir.
 */
function resolveTemplatesFilePath(): string {
  const dataDir = (process.env.LICENSE_DATA_DIR || '').trim();
  if (dataDir) {
    return path.join(dataDir, 'templates.json');
  }

  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (dbUrl.startsWith('file:')) {
    const dbPath = dbUrl.slice('file:'.length).replace(/^\/+([a-zA-Z]:)/, '$1');
    if (path.isAbsolute(dbPath)) {
      return path.join(path.dirname(dbPath), 'templates.json');
    }
  }

  return LEGACY_TEMPLATES_FILE;
}

function writeJsonAtomic(filePath: string, data: unknown) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function ensureTemplatesFile(): SavedTemplate[] {
  const targetFile = resolveTemplatesFilePath();
  try {
    if (!fs.existsSync(targetFile)) {
      // One-time migration from legacy install-dir prisma/templates.json if present
      if (targetFile !== LEGACY_TEMPLATES_FILE && fs.existsSync(LEGACY_TEMPLATES_FILE)) {
        try {
          const legacyRaw = fs.readFileSync(LEGACY_TEMPLATES_FILE, 'utf-8');
          const legacyParsed = JSON.parse(legacyRaw);
          if (Array.isArray(legacyParsed)) {
            writeJsonAtomic(targetFile, legacyParsed);
            return legacyParsed;
          }
        } catch {
          // Fall through to defaults
        }
      }
      writeJsonAtomic(targetFile, DEFAULT_SAVED_TEMPLATES);
      return DEFAULT_SAVED_TEMPLATES;
    }

    const raw = fs.readFileSync(targetFile, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : DEFAULT_SAVED_TEMPLATES;
  } catch {
    return DEFAULT_SAVED_TEMPLATES;
  }
}

export async function GET() {
  const templates = ensureTemplatesFile();
  return NextResponse.json({ success: true, templates });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { action, template, id } = body;
    const targetFile = resolveTemplatesFilePath();

    let templates = ensureTemplatesFile();

    if (action === 'save' && template && template.name) {
      const now = new Date().toISOString();
      const existingIdx = templates.findIndex((t) => t.id === template.id);
      if (existingIdx !== -1) {
        templates[existingIdx] = {
          ...templates[existingIdx],
          ...template,
          updatedAt: now,
        };
      } else {
        templates.unshift({
          ...template,
          id: template.id || `tpl_srv_${Date.now()}`,
          createdAt: template.createdAt || now,
          updatedAt: now,
        });
      }
      writeJsonAtomic(targetFile, templates);
      return NextResponse.json({ success: true, templates });
    }

    if (action === 'delete' && id) {
      templates = templates.filter((t) => t.id !== id);
      writeJsonAtomic(targetFile, templates);
      return NextResponse.json({ success: true, templates });
    }

    return NextResponse.json({ success: false, error: 'Invalid action or template payload' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message || 'Failed to save template' }, { status: 500 });
  }
}
