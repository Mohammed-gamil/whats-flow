import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { EventEmitter } from 'events';

const { LicenseStore } = require('../../license-server/store');

function generateSelfSignedCert(dir: string): { key: Buffer; cert: Buffer } {
  const keyPath = path.join(dir, 'test-key.pem');
  const certPath = path.join(dir, 'test-cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-nodes',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' }
  );
  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  };
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('Desktop Auto-Updater Security (HTTPS-only + Mandatory SHA-256)', () => {
  let tmpRoot: string;
  let userDataDir: string;
  let httpsServer: https.Server;
  let httpServer: http.Server;
  let httpsPort: number;
  let httpPort: number;
  let currentManifest: Record<string, unknown>;
  let installerPayload: Buffer;
  let prevGlobalCa: any;
  let prevLicenseUrl: string | undefined;

  let ipcBus: EventEmitter;
  let statusEvents: Array<Record<string, unknown>>;
  let spawnMock: jest.Mock;
  let openPathMock: jest.Mock;
  let quitMock: jest.Mock;
  let getPathMock: jest.Mock;

  let updater: any;

  function loadFreshUpdater() {
    jest.resetModules();
    ipcBus = new EventEmitter();
    statusEvents = [];
    spawnMock = jest.fn(() => {
      const child = new EventEmitter() as any;
      child.unref = jest.fn();
      return child;
    });
    openPathMock = jest.fn().mockResolvedValue('');
    quitMock = jest.fn();
    getPathMock = jest.fn((name: string) => {
      if (name === 'userData') return userDataDir;
      return tmpRoot;
    });

    jest.doMock(
      'electron',
      () => ({
        app: {
          getVersion: () => '1.0.0',
          getPath: getPathMock,
          isPackaged: false,
          quit: quitMock,
        },
        ipcMain: ipcBus,
        shell: {
          openPath: openPathMock,
          showItemInFolder: jest.fn(),
        },
      }),
      { virtual: true }
    );

    jest.doMock('child_process', () => {
      const actual = jest.requireActual('child_process');
      return {
        ...actual,
        spawn: spawnMock,
      };
    });

    updater = require('../../electron/updater');
    const mockWindow = {
      isDestroyed: () => false,
      webContents: {
        send: (_channel: string, payload: Record<string, unknown>) => {
          statusEvents.push(payload);
        },
      },
    };
    updater.initAutoUpdater(mockWindow);
  }

  async function waitForStatus(
    predicate: (evt: Record<string, unknown>) => boolean,
    timeoutMs = 5000
  ): Promise<Record<string, unknown>> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = statusEvents.find(predicate);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Timed out waiting for status. Received: ${JSON.stringify(statusEvents)}`);
  }

  beforeAll(async () => {
    prevGlobalCa = https.globalAgent.options.ca;
    prevLicenseUrl = process.env.LICENSE_SERVER_URL;

    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'whats-flow-updater-test-'));
    userDataDir = path.join(tmpRoot, 'userData');
    fs.mkdirSync(userDataDir, { recursive: true });

    const { key, cert } = generateSelfSignedCert(tmpRoot);
    https.globalAgent.options.ca = cert;
    installerPayload = Buffer.from('MZ_TEST_INSTALLER_PAYLOAD_CONTENT_1234567890');
    currentManifest = {
      latestVersion: '9.9.9',
      minRequiredVersion: '1.0.0',
      downloadUrl: '',
      sha256: '',
      releaseNotes: 'Test release',
    };

    httpServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(installerPayload);
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    httpPort = (httpServer.address() as any).port;

    httpsServer = https.createServer({ key, cert }, (req, res) => {
      const urlPath = (req.url || '').split('?')[0];
      if (urlPath === '/api/updates/latest') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(currentManifest));
        return;
      }
      if (urlPath === '/redirect-to-http') {
        res.writeHead(302, { Location: `http://127.0.0.1:${httpPort}/installer.exe` });
        res.end();
        return;
      }
      if (urlPath === '/redirect-to-untrusted') {
        res.writeHead(302, { Location: 'https://evil.example.invalid/installer.exe' });
        res.end();
        return;
      }
      if (urlPath === '/redirect-to-https') {
        res.writeHead(302, { Location: `https://127.0.0.1:${httpsPort}/installer.exe` });
        res.end();
        return;
      }
      if (urlPath === '/installer.exe') {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(installerPayload.length),
        });
        res.end(installerPayload);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => httpsServer.listen(0, '127.0.0.1', resolve));
    httpsPort = (httpsServer.address() as any).port;

    process.env.LICENSE_SERVER_URL = `https://127.0.0.1:${httpsPort}`;
  });

  afterAll(async () => {
    if (prevGlobalCa === undefined) delete https.globalAgent.options.ca;
    else https.globalAgent.options.ca = prevGlobalCa;
    if (prevLicenseUrl === undefined) delete process.env.LICENSE_SERVER_URL;
    else process.env.LICENSE_SERVER_URL = prevLicenseUrl;

    await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  beforeEach(() => {
    const updatesDir = path.join(userDataDir, 'updates');
    fs.rmSync(updatesDir, { recursive: true, force: true });
    process.env.LICENSE_SERVER_URL = `https://127.0.0.1:${httpsPort}`;
    loadFreshUpdater();
  });

  describe('validateUpdateUrl & transport enforcement', () => {
    it('allows trusted GitHub hosts and configured HTTPS license server origin', () => {
      expect(() =>
        updater.validateUpdateUrl('https://api.github.com/repos/Mohammed-gamil/whats-flow/releases/latest')
      ).not.toThrow();
      expect(() =>
        updater.validateUpdateUrl('https://github.com/Mohammed-gamil/whats-flow/releases/download/v2.0.0/setup.exe')
      ).not.toThrow();
      expect(() =>
        updater.validateUpdateUrl('https://objects.githubusercontent.com/github-production-release-asset/foo')
      ).not.toThrow();
      expect(() =>
        updater.validateUpdateUrl('https://release-assets.githubusercontent.com/foo')
      ).not.toThrow();
      expect(() =>
        updater.validateUpdateUrl(`https://127.0.0.1:${httpsPort}/installer.exe`)
      ).not.toThrow();
    });

    it('rejects cleartext HTTP, untrusted hosts, embedded credentials, and non-443 GitHub ports', () => {
      expect(() => updater.validateUpdateUrl(`http://127.0.0.1:${httpPort}/installer.exe`)).toThrow(/non-HTTPS/i);
      expect(() => updater.validateUpdateUrl('http://github.com/foo/bar.exe')).toThrow(/non-HTTPS/i);
      expect(() => updater.validateUpdateUrl('file:///etc/passwd')).toThrow(/non-HTTPS/i);
      expect(() => updater.validateUpdateUrl('https://evil.example.com/setup.exe')).toThrow(/untrusted/i);
      expect(() => updater.validateUpdateUrl('https://user:pass@github.com/foo/bar.exe')).toThrow(/credentials/i);
      expect(() => updater.validateUpdateUrl('https://github.com:8443/foo/bar.exe')).toThrow(/untrusted/i);
    });

    it('rejects http: and https->http / untrusted redirects in fetchJson and downloadFileWithRedirects', async () => {
      await expect(updater.fetchJson(`http://127.0.0.1:${httpPort}/api/updates/latest`)).rejects.toThrow(
        /non-HTTPS/i
      );
      await expect(updater.fetchJson(`https://127.0.0.1:${httpsPort}/redirect-to-http`)).rejects.toThrow(
        /non-HTTPS/i
      );
      await expect(updater.fetchJson(`https://127.0.0.1:${httpsPort}/redirect-to-untrusted`)).rejects.toThrow(
        /untrusted/i
      );

      const partPath = path.join(userDataDir, 'updates', 'redirect-test.part');
      await expect(
        updater.downloadFileWithRedirects(`http://127.0.0.1:${httpPort}/installer.exe`, partPath, () => {})
      ).rejects.toThrow(/non-HTTPS/i);
      await expect(
        updater.downloadFileWithRedirects(`https://127.0.0.1:${httpsPort}/redirect-to-http`, partPath, () => {})
      ).rejects.toThrow(/non-HTTPS/i);
      await expect(
        updater.downloadFileWithRedirects(`https://127.0.0.1:${httpsPort}/redirect-to-untrusted`, partPath, () => {})
      ).rejects.toThrow(/untrusted/i);

      // Trusted HTTPS->HTTPS redirect succeeds
      const okResult = await updater.downloadFileWithRedirects(
        `https://127.0.0.1:${httpsPort}/redirect-to-https`,
        partPath,
        () => {}
      );
      expect(okResult.sha256).toBe(sha256Hex(installerPayload));
      expect(fs.existsSync(partPath)).toBe(true);
    });
  });

  describe('Acceptance Criteria & End-to-End Integrity Flows', () => {
    it('Case 1: rejects cleartext HTTP downloadUrl + empty sha256 and never emits downloaded', async () => {
      currentManifest = {
        latestVersion: '9.9.9',
        minRequiredVersion: '1.0.0',
        downloadUrl: `http://127.0.0.1:${httpPort}/redirect-to-installer`,
        sha256: '',
      };

      ipcBus.emit('check-for-updates');
      await waitForStatus((e) => e.status === 'available' || e.status === 'error');

      statusEvents.length = 0;
      ipcBus.emit('download-update');
      const errEvt = await waitForStatus((e) => e.status === 'error' || e.status === 'downloaded');

      expect(errEvt.status).toBe('error');
      expect(statusEvents.some((e) => e.status === 'downloaded')).toBe(false);
    });

    it('Case 2: deletes tampered cached installer in checkForUpdates and falls back to available', async () => {
      const updatesDir = path.join(userDataDir, 'updates');
      fs.mkdirSync(updatesDir, { recursive: true });
      const cachedExe = path.join(updatesDir, 'Whats-Flow-Update-9.9.10.exe');
      fs.writeFileSync(cachedExe, Buffer.from('MZ_INERT_TAMPERED_CACHE_MARKER'));

      currentManifest = {
        latestVersion: '9.9.10',
        minRequiredVersion: '1.0.0',
        downloadUrl: `https://127.0.0.1:${httpsPort}/installer.exe`,
        sha256: 'a'.repeat(64),
      };

      ipcBus.emit('check-for-updates');
      const evt = await waitForStatus((e) => e.status === 'available' || e.status === 'downloaded' || e.status === 'error');

      expect(evt.status).toBe('available');
      expect(statusEvents.some((e) => e.status === 'downloaded')).toBe(false);
      expect(fs.existsSync(cachedExe)).toBe(false);
    });

    it('deletes cached installer and falls back to available when manifest sha256 is missing', async () => {
      const updatesDir = path.join(userDataDir, 'updates');
      fs.mkdirSync(updatesDir, { recursive: true });
      const cachedExe = path.join(updatesDir, 'Whats-Flow-Update-9.9.11.exe');
      fs.writeFileSync(cachedExe, installerPayload);

      currentManifest = {
        latestVersion: '9.9.11',
        minRequiredVersion: '1.0.0',
        downloadUrl: `https://127.0.0.1:${httpsPort}/installer.exe`,
        sha256: '',
      };

      ipcBus.emit('check-for-updates');
      const evt = await waitForStatus((e) => e.status === 'available' || e.status === 'downloaded');
      expect(evt.status).toBe('available');
      expect(fs.existsSync(cachedExe)).toBe(false);
    });

    it('aborts downloadUpdate and deletes .part file when sha256 is missing, short, or mismatched', async () => {
      // Mismatched sha256 (valid 64-hex format, wrong digest)
      currentManifest = {
        latestVersion: '9.9.12',
        minRequiredVersion: '1.0.0',
        downloadUrl: `https://127.0.0.1:${httpsPort}/installer.exe`,
        sha256: 'f'.repeat(64),
      };
      ipcBus.emit('check-for-updates');
      await waitForStatus((e) => e.status === 'available');

      statusEvents.length = 0;
      ipcBus.emit('download-update');
      const errEvt = await waitForStatus((e) => e.status === 'error' || e.status === 'downloaded');
      expect(errEvt.status).toBe('error');
      expect(String(errEvt.error)).toMatch(/SHA-256/i);

      const updatesDir = path.join(userDataDir, 'updates');
      expect(fs.existsSync(path.join(updatesDir, 'Whats-Flow-Update-9.9.12.exe.part'))).toBe(false);
      expect(fs.existsSync(path.join(updatesDir, 'Whats-Flow-Update-9.9.12.exe'))).toBe(false);

      // Short / malformed sha256
      currentManifest = {
        latestVersion: '9.9.13',
        minRequiredVersion: '1.0.0',
        downloadUrl: `https://127.0.0.1:${httpsPort}/installer.exe`,
        sha256: 'deadbeef',
      };
      statusEvents.length = 0;
      ipcBus.emit('check-for-updates');
      await waitForStatus((e) => e.status === 'available');

      statusEvents.length = 0;
      ipcBus.emit('download-update');
      const shortErr = await waitForStatus((e) => e.status === 'error' || e.status === 'downloaded');
      expect(shortErr.status).toBe('error');
    });

    it('re-verifies SHA-256 in launchInstallerAndQuit and deletes tampered binary without executing', async () => {
      const validHash = sha256Hex(installerPayload);
      currentManifest = {
        latestVersion: '9.9.14',
        minRequiredVersion: '1.0.0',
        downloadUrl: `https://127.0.0.1:${httpsPort}/installer.exe`,
        sha256: validHash,
      };

      ipcBus.emit('check-for-updates');
      await waitForStatus((e) => e.status === 'available');

      statusEvents.length = 0;
      ipcBus.emit('download-update');
      const dlEvt = await waitForStatus((e) => e.status === 'downloaded' || e.status === 'error');
      expect(dlEvt.status).toBe('downloaded');

      const stagedPath = path.join(userDataDir, 'updates', 'Whats-Flow-Update-9.9.14.exe');
      expect(fs.existsSync(stagedPath)).toBe(true);

      // Tamper with the staged file on disk before install-update
      fs.writeFileSync(stagedPath, Buffer.from('TAMPERED_AFTER_DOWNLOAD'));

      statusEvents.length = 0;
      ipcBus.emit('install-update');
      const launchErr = await waitForStatus((e) => e.status === 'error');
      expect(String(launchErr.error)).toMatch(/SHA-256/i);
      expect(spawnMock).not.toHaveBeenCalled();
      expect(openPathMock).not.toHaveBeenCalled();
      expect(fs.existsSync(stagedPath)).toBe(false);
    });

    it('launches verified installer cleanly when HTTPS + SHA-256 match', async () => {
      const validHash = sha256Hex(installerPayload);
      currentManifest = {
        latestVersion: '9.9.15',
        minRequiredVersion: '1.0.0',
        downloadUrl: `https://127.0.0.1:${httpsPort}/redirect-to-https`,
        sha256: validHash,
      };

      ipcBus.emit('check-for-updates');
      await waitForStatus((e) => e.status === 'available');

      statusEvents.length = 0;
      ipcBus.emit('download-update');
      const dlEvt = await waitForStatus((e) => e.status === 'downloaded' || e.status === 'error');
      expect(dlEvt.status).toBe('downloaded');

      // Re-checking with valid cached installer should emit downloaded immediately
      statusEvents.length = 0;
      ipcBus.emit('check-for-updates');
      const cachedEvt = await waitForStatus((e) => e.status === 'downloaded' || e.status === 'available');
      expect(cachedEvt.status).toBe('downloaded');

      ipcBus.emit('install-update');
      await new Promise((r) => setTimeout(r, 100));
      expect(spawnMock).toHaveBeenCalledTimes(1);
    });

    it('does not fall back to os.tmpdir() in getUpdatesDir', () => {
      getPathMock.mockImplementation(() => {
        throw new Error('userData unavailable');
      });
      expect(() => updater.getUpdatesDir()).toThrow('userData unavailable');

      getPathMock.mockReturnValue('');
      expect(() => updater.getUpdatesDir()).toThrow(/userData/i);
    });
  });

  describe('LicenseStore.saveReleases validation', () => {
    it('rejects non-HTTPS downloadUrl and empty or malformed sha256', async () => {
      const storeDir = path.join(tmpRoot, `store-${Date.now()}`);
      const store = new LicenseStore(storeDir);

      await expect(
        store.saveReleases({
          latestVersion: '2.2.0',
          downloadUrl: 'http://example.com/Whats-Flow-Setup.exe',
          sha256: 'a'.repeat(64),
        })
      ).rejects.toMatchObject({ code: 'INVALID_DOWNLOAD_URL' });

      await expect(
        store.saveReleases({
          latestVersion: '2.2.0',
          downloadUrl: '',
          sha256: 'a'.repeat(64),
        })
      ).rejects.toMatchObject({ code: 'INVALID_DOWNLOAD_URL' });

      await expect(
        store.saveReleases({
          latestVersion: '2.2.0',
          downloadUrl: 'https://github.com/Mohammed-gamil/whats-flow/releases/download/v2.2.0/setup.exe',
          sha256: '',
        })
      ).rejects.toMatchObject({ code: 'INVALID_SHA256' });

      await expect(
        store.saveReleases({
          latestVersion: '2.2.0',
          downloadUrl: 'https://github.com/Mohammed-gamil/whats-flow/releases/download/v2.2.0/setup.exe',
          sha256: 'z'.repeat(64),
        })
      ).rejects.toMatchObject({ code: 'INVALID_SHA256' });

      const saved = await store.saveReleases({
        latestVersion: '2.2.0',
        downloadUrl: 'https://github.com/Mohammed-gamil/whats-flow/releases/download/v2.2.0/setup.exe',
        sha256: 'A'.repeat(64),
        releaseNotes: 'Signed release',
      });
      expect(saved.downloadUrl).toBe(
        'https://github.com/Mohammed-gamil/whats-flow/releases/download/v2.2.0/setup.exe'
      );
      expect(saved.sha256).toBe('a'.repeat(64));
    });
  });
});
