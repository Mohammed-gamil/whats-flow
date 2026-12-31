import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { SavedTemplate } from '@/types/automation';
import { DEFAULT_SAVED_TEMPLATES } from '@/lib/template-store';
import { requireApiAuth } from '@/lib/auth';

export const dynamic = 'force-dynamic';

function getTemplatesFilePath(): string {
  return path.join(process.cwd(), 'prisma', 'templates.json');
}

let templatesWriteQueue: Promise<void> = Promise.resolve();

function enqueueTemplatesWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = templatesWriteQueue.then(task, task);
  templatesWriteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

async function ensureTemplatesFile(): Promise<SavedTemplate[]> {
  const templatesFile = getTemplatesFilePath();
  try {
    const raw = await fs.promises.readFile(templatesFile, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : [...DEFAULT_SAVED_TEMPLATES];
  } catch (e: any) {
    if (e?.code === 'ENOENT') {
      try {
        await fs.promises.mkdir(path.dirname(templatesFile), { recursive: true });
        await fs.promises.writeFile(
          templatesFile,
          JSON.stringify(DEFAULT_SAVED_TEMPLATES, null, 2),
          'utf-8'
        );
      } catch {}
    }
    return [...DEFAULT_SAVED_TEMPLATES];
  }
}

export async function GET(req: NextRequest) {
  const authError = requireApiAuth(req);
  if (authError) return authError;

  const templates = await ensureTemplatesFile();
  return NextResponse.json({ success: true, templates });
}

export async function POST(req: NextRequest) {
  const authError = requireApiAuth(req);
  if (authError) return authError;

  try {
    const body = await req.json().catch(() => ({}));
    const { action, template, id } = body;

    if (action === 'save' && template && template.name) {
      const templates = await enqueueTemplatesWrite(async () => {
        const current = await ensureTemplatesFile();
        const existingIdx = current.findIndex((t) => t.id === template.id);
        if (existingIdx !== -1) {
          current[existingIdx] = { ...template, updatedAt: new Date().toISOString() };
        } else {
          current.unshift({
            ...template,
            id: template.id || `tpl_srv_${Date.now()}`,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        }
        const templatesFile = getTemplatesFilePath();
        await fs.promises.mkdir(path.dirname(templatesFile), { recursive: true });
        await fs.promises.writeFile(templatesFile, JSON.stringify(current, null, 2), 'utf-8');
        return current;
      });
      return NextResponse.json({ success: true, templates });
    }

    if (action === 'delete' && id) {
      const templates = await enqueueTemplatesWrite(async () => {
        const current = await ensureTemplatesFile();
        const filtered = current.filter((t) => t.id !== id);
        const templatesFile = getTemplatesFilePath();
        await fs.promises.mkdir(path.dirname(templatesFile), { recursive: true });
        await fs.promises.writeFile(templatesFile, JSON.stringify(filtered, null, 2), 'utf-8');
        return filtered;
      });
      return NextResponse.json({ success: true, templates });
    }

    return NextResponse.json({ success: false, error: 'Invalid action or template payload' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message || 'Failed to save template' }, { status: 500 });
  }
}
