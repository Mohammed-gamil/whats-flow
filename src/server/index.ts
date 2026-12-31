// Local HTTP server for the desktop app: serves the Vite UI and the REST API.
// Bound to 127.0.0.1 only; rejects foreign Host/Origin headers.
import http from 'http';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { routes } from './routes.generated';
import { NextRequest } from './next-shim';
import { requireValidLicense } from '../lib/license/guard';

const PUBLIC_API_ROUTES = new Set([
  '/api/license',
  '/api/updates',
  '/api/telemetry',
  '/api/electron/notify',
  '/api/whatsapp/health',
  '/api/whatsapp/webhook',
]);

function isPublicApiRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return PUBLIC_API_ROUTES.has(normalized);
}

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = '127.0.0.1';
const UI_DIR = process.env.UI_DIR || path.join(__dirname, 'ui');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.map': 'application/json',
};

const compiled = routes.map((r) => {
  const names: string[] = [];
  const src = r.pattern.replace(/\[(\w+)\]/g, (_m, n) => { names.push(n); return '([^/]+)'; });
  return { ...r, re: new RegExp(`^${src}/?$`), names };
});

function isLocalHost(h?: string) {
  return !!h && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h);
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 100 * 1024 * 1024) throw new Error('Payload too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  for (const r of compiled) {
    const m = r.re.exec(url.pathname);
    if (!m) continue;
    const method = (req.method || 'GET').toUpperCase();
    const handler = (r.module as any)[method];
    if (typeof handler !== 'function') {
      res.writeHead(405, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Method not allowed' }));
    }
    const params: Record<string, string> = {};
    r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
    const hasBody = !['GET', 'HEAD'].includes(method);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const webReq = new NextRequest(url.toString(), {
      method, headers, body: hasBody ? new Uint8Array(await readBody(req)) : undefined,
    });
    try {
      let out: Response;
      if (!isPublicApiRoute(url.pathname)) {
        const lic = await requireValidLicense(webReq);
        out = lic.valid ? await handler(webReq, { params: Promise.resolve(params) }) : lic.response;
      } else {
        out = await handler(webReq, { params: Promise.resolve(params) });
      }
      const outHeaders: Record<string, string | string[]> = {};
      out.headers.forEach((v, k) => { outHeaders[k] = v; });
      res.writeHead(out.status, outHeaders);
      if (out.body) Readable.fromWeb(out.body as any).pipe(res); else res.end();
    } catch (e: any) {
      console.error('[server] handler error', url.pathname, e);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Internal error' }));
    }
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
}

function serveStatic(res: http.ServerResponse, pathname: string) {
  const safe = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  let file = path.join(UI_DIR, safe);
  if (!file.startsWith(UI_DIR)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(UI_DIR, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end('UI not built'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isLocalHost(req.headers.host)) { res.writeHead(403); return res.end('Forbidden host'); }
    const origin = req.headers.origin;
    if (origin && !isLocalHost(origin.replace(/^https?:\/\//, ''))) { res.writeHead(403); return res.end('Forbidden origin'); }
    const url = new URL(req.url || '/', `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    serveStatic(res, url.pathname);
  } catch (e) {
    console.error('[server] fatal', e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

server.listen(PORT, HOST, async () => {
  console.log(`[WhatsFlow] server on http://${HOST}:${PORT}`);
  try {
    const { register } = await import('./instrumentation');
    await register();
  } catch (e) { console.warn('[WhatsFlow] startup hooks failed', e); }
});
