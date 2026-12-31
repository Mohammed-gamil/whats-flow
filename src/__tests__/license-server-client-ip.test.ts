import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

function invokeServer(
  handleRequest: (req: any, res: any) => Promise<void>,
  opts: {
    method: string;
    url: string;
    body?: string | Record<string, any>;
    headers?: Record<string, string>;
    remoteAddress?: string;
  }
): Promise<{ statusCode: number; headers: Record<string, any>; body: any; rawBody: string }> {
  return new Promise((resolve, reject) => {
    const rawStr =
      typeof opts.body === 'string'
        ? opts.body
        : opts.body !== undefined
          ? JSON.stringify(opts.body)
          : '';
    const stream = rawStr ? Readable.from([Buffer.from(rawStr, 'utf8')]) : Readable.from([]);
    const req = Object.assign(stream, {
      method: opts.method,
      url: opts.url,
      headers: {
        host: 'localhost:4100',
        'content-type': 'application/json',
        ...(opts.headers || {}),
      },
      socket: { remoteAddress: opts.remoteAddress ?? '127.0.0.1' },
    });

    const res: any = {
      statusCode: 200,
      headers: {},
      writeHead(code: number, headers?: Record<string, any>) {
        this.statusCode = code;
        this.headers = headers || {};
      },
      end(chunk?: any) {
        const text = chunk ? Buffer.from(chunk).toString('utf8') : '';
        let parsed: any = text;
        try {
          parsed = text ? JSON.parse(text) : {};
        } catch {
          parsed = text;
        }
        resolve({ statusCode: this.statusCode, headers: this.headers, body: parsed, rawBody: text });
      },
    };

    Promise.resolve(handleRequest(req, res)).catch(reject);
  });
}

describe('License Server Client IP Resolution & Rate-Limit/Lockout Protection', () => {
  const savedEnv = { ...process.env };
  const tmpDirs: string[] = [];

  function makeTmpDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-client-ip-'));
    tmpDirs.push(dir);
    return dir;
  }

  function loadServerWithEnv(envOverrides: Record<string, string | undefined>) {
    process.env = { ...savedEnv };
    delete process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.VERCEL;
    delete process.env.TRUST_PROXY;
    for (const [key, val] of Object.entries(envOverrides)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }

    let srv: any;
    jest.isolateModules(() => {
      srv = require('../../license-server/server');
    });
    return srv;
  }

  afterAll(() => {
    process.env = savedEnv;
    for (const dir of tmpDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  });

  it('parses TRUST_PROXY hop counts safely with backwards compatibility', () => {
    const srv = loadServerWithEnv({ LICENSE_DATA_DIR: makeTmpDir() });
    const { parseTrustProxyHops } = srv;

    expect(parseTrustProxyHops(undefined)).toBe(0);
    expect(parseTrustProxyHops('')).toBe(0);
    expect(parseTrustProxyHops('false')).toBe(0);
    expect(parseTrustProxyHops('0')).toBe(0);
    expect(parseTrustProxyHops(false)).toBe(0);
    expect(parseTrustProxyHops('true')).toBe(1);
    expect(parseTrustProxyHops('TRUE')).toBe(1);
    expect(parseTrustProxyHops(true)).toBe(1);
    expect(parseTrustProxyHops('1')).toBe(1);
    expect(parseTrustProxyHops('2')).toBe(2);
    expect(parseTrustProxyHops(' 3 ')).toBe(3);
    expect(parseTrustProxyHops(2)).toBe(2);
    expect(parseTrustProxyHops('-1')).toBe(0);
    expect(parseTrustProxyHops('abc')).toBe(0);
    expect(parseTrustProxyHops('1.5')).toBe(0);
  });

  it('uses socket remoteAddress when TRUST_PROXY is false or 0', () => {
    const srv = loadServerWithEnv({
      LICENSE_DATA_DIR: makeTmpDir(),
      TRUST_PROXY: 'false',
    });

    const ip = srv.getClientIp({
      headers: {
        'x-forwarded-for': '198.51.100.1, 203.0.113.10',
        'x-real-ip': '198.51.100.99',
        'x-vercel-forwarded-for': '198.51.100.88',
      },
      socket: { remoteAddress: '10.0.0.5' },
    });

    expect(ip).toBe('10.0.0.5');
  });

  it('selects the rightmost untrusted hop for single-hop and multi-hop proxy chains', () => {
    const singleHopSrv = loadServerWithEnv({
      LICENSE_DATA_DIR: makeTmpDir(),
      TRUST_PROXY: 'true',
    });

    expect(
      singleHopSrv.getClientIp({
        headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.10' },
        socket: { remoteAddress: '127.0.0.1' },
      })
    ).toBe('203.0.113.10');

    // Whitespace, leading/trailing commas, and empty segments
    expect(
      singleHopSrv.getClientIp({
        headers: { 'x-forwarded-for': ' , 198.51.100.1 , , 203.0.113.10 , ' },
        socket: { remoteAddress: '127.0.0.1' },
      })
    ).toBe('203.0.113.10');

    // Empty / comma-only header falls back to socket.remoteAddress rather than 'unknown'
    expect(
      singleHopSrv.getClientIp({
        headers: { 'x-forwarded-for': ' , , ' },
        socket: { remoteAddress: '10.1.2.3' },
      })
    ).toBe('10.1.2.3');

    // Missing header falls back to socket.remoteAddress
    expect(
      singleHopSrv.getClientIp({
        headers: {},
        socket: { remoteAddress: '10.1.2.4' },
      })
    ).toBe('10.1.2.4');

    // Multi-hop proxy chain (CDN + load balancer => TRUST_PROXY=2)
    const twoHopSrv = loadServerWithEnv({
      LICENSE_DATA_DIR: makeTmpDir(),
      TRUST_PROXY: '2',
    });

    expect(
      twoHopSrv.getClientIp({
        headers: { 'x-forwarded-for': '192.0.2.99, 203.0.113.10, 198.51.100.50' },
        socket: { remoteAddress: '127.0.0.1' },
      })
    ).toBe('203.0.113.10');

    // Clamps to index 0 when fewer hops are present than configured TRUST_PROXY
    expect(
      twoHopSrv.getClientIp({
        headers: { 'x-forwarded-for': '203.0.113.10' },
        socket: { remoteAddress: '127.0.0.1' },
      })
    ).toBe('203.0.113.10');
  });

  it('prefers Vercel platform headers when VERCEL=1', () => {
    const vercelSrv = loadServerWithEnv({
      LICENSE_DATA_DIR: makeTmpDir(),
      VERCEL: '1',
      TRUST_PROXY: '1',
    });

    expect(
      vercelSrv.getClientIp({
        headers: {
          'x-vercel-forwarded-for': '203.0.113.77',
          'x-real-ip': '203.0.113.66',
          'x-forwarded-for': '198.51.100.1, 203.0.113.55',
        },
        socket: { remoteAddress: '127.0.0.1' },
      })
    ).toBe('203.0.113.77');

    expect(
      vercelSrv.getClientIp({
        headers: {
          'x-real-ip': '203.0.113.66',
          'x-forwarded-for': '198.51.100.1, 203.0.113.55',
        },
        socket: { remoteAddress: '127.0.0.1' },
      })
    ).toBe('203.0.113.66');
  });

  it('keeps /api/admin/* lockout enforced when rotating leftmost X-Forwarded-For IP', async () => {
    const srv = loadServerWithEnv({
      LICENSE_DATA_DIR: makeTmpDir(),
      TRUST_PROXY: 'true',
      ADMIN_API_SECRET: 'super-secret-admin-token',
    });

    // 1) Send 10 failed requests with X-Forwarded-For: 198.51.100.1, 203.0.113.10
    for (let i = 0; i < 10; i++) {
      const res = await invokeServer(srv.handleRequest, {
        method: 'GET',
        url: '/api/admin/orders',
        headers: {
          authorization: 'Bearer wrong-token',
          'x-forwarded-for': '198.51.100.1, 203.0.113.10',
        },
      });
      expect(res.statusCode).toBe(401);
    }

    // 2) Attempt 11 with same header returns HTTP 429
    const attempt11 = await invokeServer(srv.handleRequest, {
      method: 'GET',
      url: '/api/admin/orders',
      headers: {
        authorization: 'Bearer wrong-token',
        'x-forwarded-for': '198.51.100.1, 203.0.113.10',
      },
    });
    expect(attempt11.statusCode).toBe(429);

    // 3) Attempt 12 with rotated leftmost IP must still return HTTP 429
    const attempt12 = await invokeServer(srv.handleRequest, {
      method: 'GET',
      url: '/api/admin/orders',
      headers: {
        authorization: 'Bearer wrong-token',
        'x-forwarded-for': '198.51.100.2, 203.0.113.10',
      },
    });
    expect(attempt12.statusCode).toBe(429);
  });

  it('keeps POST /api/license/start-trial rate limiting enforced when rotating leftmost X-Forwarded-For IP', async () => {
    const { privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const srv = loadServerWithEnv({
      LICENSE_DATA_DIR: makeTmpDir(),
      TRUST_PROXY: 'true',
      LICENSE_PRIVATE_KEY_B64: Buffer.from(privateKey, 'utf8').toString('base64'),
    });

    // 5 requests allowed within window
    for (let i = 1; i <= 5; i++) {
      const res = await invokeServer(srv.handleRequest, {
        method: 'POST',
        url: '/api/license/start-trial',
        headers: {
          'x-forwarded-for': '198.51.100.1, 203.0.113.10',
        },
        body: { hwid: `HWID-RATE-TEST-000${i}` },
      });
      expect(res.statusCode).toBe(200);
    }

    // Attempt 6 with same header returns HTTP 429
    const attempt6 = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/license/start-trial',
      headers: {
        'x-forwarded-for': '198.51.100.1, 203.0.113.10',
      },
      body: { hwid: 'HWID-RATE-TEST-0006' },
    });
    expect(attempt6.statusCode).toBe(429);

    // Attempt 7 with rotated leftmost IP must still return HTTP 429
    const attempt7 = await invokeServer(srv.handleRequest, {
      method: 'POST',
      url: '/api/license/start-trial',
      headers: {
        'x-forwarded-for': '198.51.100.2, 203.0.113.10',
      },
      body: { hwid: 'HWID-RATE-TEST-0007' },
    });
    expect(attempt7.statusCode).toBe(429);
  });
});
