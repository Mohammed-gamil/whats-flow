// Production-grade Auto-Updater for Whats-Flow (Quart)
// Features:
//  - Dual-source discovery (License Server primary + GitHub Releases fallback)
//  - Free disk-space pre-check (fs.statfsSync) before downloading
//  - Cancellable streaming download with auto-retry, speed (B/s), and ETA
//  - Atomic .part download + byte-count + SHA-256 + Windows PE (MZ) verification
//  - Automatic cleanup of stale installers in userData/updates/
//  - Safe Windows launch via shell.openPath (ShellExecuteW) with Explorer fallback

const { app, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { DEFAULT_LICENSE_SERVER_URL } = require('./license/public-key');

const MIN_EXTRA_FREE_BYTES = 64 * 1024 * 1024; // 64 MB safety headroom
const MAX_DOWNLOAD_RETRIES = 2;
const PROGRESS_THROTTLE_MS = 250;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const TRUSTED_GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

let activeWindow = null;
let latestManifest = null;
let downloadedInstallerPath = null;
let isDownloading = false;
let isChecking = false;
let activeRequest = null;
let downloadCancelled = false;

function readUpdateRepo() {
  try {
    const cfgPath = path.join(__dirname, 'update-config.json');
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (raw && typeof raw.repo === 'string' && raw.repo.includes('/')) {
      return raw.repo.trim();
    }
  } catch { /* ignore */ }
  return 'Mohammed-gamil/whats-flow';
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function sendStatus(status, extra = {}) {
  try {
    if (activeWindow && !activeWindow.isDestroyed()) {
      activeWindow.webContents.send('update-status', { status, ...extra });
    }
  } catch { /* ignore */ }
}

function normalizeSha256(value) {
  return String(value || '').trim().toLowerCase();
}

function isValidSha256(value) {
  return SHA256_HEX_RE.test(normalizeSha256(value));
}

function timingSafeSha256Equal(actual, expected) {
  const normActual = normalizeSha256(actual);
  const normExpected = normalizeSha256(expected);
  if (!SHA256_HEX_RE.test(normActual) || !SHA256_HEX_RE.test(normExpected)) {
    return false;
  }
  const bufA = Buffer.from(normActual, 'hex');
  const bufB = Buffer.from(normExpected, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

function getTrustedLicenseServerOrigin() {
  const raw = (process.env.LICENSE_SERVER_URL || DEFAULT_LICENSE_SERVER_URL || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function validateUpdateUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    const err = new Error('Invalid update URL.');
    err.code = 'UNTRUSTED_UPDATE_URL';
    throw err;
  }

  if (parsed.protocol !== 'https:') {
    const err = new Error(`Blocked non-HTTPS update URL protocol: ${parsed.protocol}`);
    err.code = 'UNTRUSTED_UPDATE_URL';
    throw err;
  }

  if (parsed.username || parsed.password) {
    const err = new Error('Blocked update URL containing embedded credentials.');
    err.code = 'UNTRUSTED_UPDATE_URL';
    throw err;
  }

  const hostname = parsed.hostname.toLowerCase();
  const isTrustedGithub =
    TRUSTED_GITHUB_HOSTS.has(hostname) && (parsed.port === '' || parsed.port === '443');
  const trustedLicenseOrigin = getTrustedLicenseServerOrigin();
  const isTrustedLicenseServer = Boolean(trustedLicenseOrigin && parsed.origin === trustedLicenseOrigin);

  if (!isTrustedGithub && !isTrustedLicenseServer) {
    const err = new Error(`Blocked untrusted update host: ${parsed.host}`);
    err.code = 'UNTRUSTED_UPDATE_URL';
    throw err;
  }

  return parsed;
}

function getUpdatesDir() {
  const userDataDir = app.getPath('userData');
  if (!userDataDir) {
    throw new Error('Unable to resolve userData directory for updates.');
  }
  const dir = path.join(userDataDir, 'updates');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function cleanupOldInstallers(keepFilePath) {
  try {
    const dir = getUpdatesDir();
    const keepBase = keepFilePath ? path.basename(keepFilePath) : '';
    for (const entry of fs.readdirSync(dir)) {
      if (entry === keepBase) continue;
      if (entry.startsWith('Whats-Flow-Update-') || entry.startsWith('whatsapp-agent-update-')) {
        try { fs.rmSync(path.join(dir, entry), { force: true }); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
}

function getAvailableDiskBytes(targetDir) {
  try {
    if (typeof fs.statfsSync === 'function') {
      const stat = fs.statfsSync(targetDir);
      return Number(stat.bavail) * Number(stat.bsize);
    }
  } catch { /* ignore */ }
  return null;
}

function isValidWindowsExecutable(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size < 1024 * 1024) return false;
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(2);
    const bytesRead = fs.readSync(fd, header, 0, 2, 0);
    fs.closeSync(fd);
    return bytesRead === 2 && header[0] === 0x4d && header[1] === 0x5a; // 'MZ'
  } catch {
    return false;
  }
}

function fetchJson(targetUrl, timeoutMs = 8000, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = validateUpdateUrl(targetUrl);
    } catch (err) {
      return reject(err);
    }
    const req = https.get(
      parsed.toString(),
      {
        timeout: timeoutMs,
        headers: {
          'User-Agent': `Whats-Flow/${app.getVersion()}`,
          Accept: 'application/json',
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
          let nextUrl;
          try {
            nextUrl = validateUpdateUrl(new URL(res.headers.location, parsed.toString()).toString()).toString();
          } catch (err) {
            return reject(err);
          }
          return fetchJson(nextUrl, timeoutMs, redirectsLeft - 1).then(resolve, reject);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let raw = '';
        res.on('data', (chunk) => { raw += chunk.toString('utf8'); });
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw || '{}'));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); reject(new Error('Update check timed out')); });
    req.on('error', reject);
  });
}

async function fetchGithubLatestManifest() {
  const repo = readUpdateRepo();
  const data = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`, 9000);
  if (!data || !data.tag_name) return null;

  const assets = Array.isArray(data.assets) ? data.assets : [];
  const exeAsset =
    assets.find((a) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.exe')) || null;

  let sha256 = '';
  if (typeof exeAsset?.digest === 'string' && exeAsset.digest.startsWith('sha256:')) {
    sha256 = exeAsset.digest.slice('sha256:'.length).trim().toLowerCase();
  }

  return {
    latestVersion: String(data.tag_name).replace(/^v/i, ''),
    minRequiredVersion: '1.0.0',
    downloadUrl: exeAsset?.browser_download_url || '',
    expectedSize: Number(exeAsset?.size || 0) || 0,
    sha256,
    releaseNotes: String(data.body || '').trim().slice(0, 2000),
    source: 'github',
  };
}

async function resolveLatestManifest(currentVersion) {
  const baseUrl = (process.env.LICENSE_SERVER_URL || DEFAULT_LICENSE_SERVER_URL).trim().replace(/\/+$/, '');
  let serverManifest = null;
  let serverErr = null;

  try {
    const data = await fetchJson(`${baseUrl}/api/updates/latest?currentVersion=${encodeURIComponent(currentVersion)}`, 7000);
    if (data && data.latestVersion) {
      serverManifest = {
        latestVersion: String(data.latestVersion).replace(/^v/i, ''),
        minRequiredVersion: String(data.minRequiredVersion || '1.0.0').replace(/^v/i, ''),
        downloadUrl: String(data.downloadUrl || ''),
        expectedSize: Number(data.size || data.fileSize || 0) || 0,
        sha256: String(data.sha256 || '').trim().toLowerCase(),
        releaseNotes: String(data.releaseNotes || '').trim().slice(0, 2000),
        source: 'license-server',
      };
    }
  } catch (err) {
    serverErr = err;
  }

  // Fallback to GitHub Releases if license server is unreachable or missing a newer release
  let githubManifest = null;
  try {
    githubManifest = await fetchGithubLatestManifest();
  } catch { /* ignore if offline */ }

  if (serverManifest && githubManifest) {
    const winner = compareSemver(githubManifest.latestVersion, serverManifest.latestVersion) > 0
      ? {
          ...githubManifest,
          minRequiredVersion: serverManifest.minRequiredVersion,
        }
      : serverManifest;
    return winner;
  }

  if (serverManifest) return serverManifest;
  if (githubManifest) return githubManifest;
  throw serverErr || new Error('Could not reach update servers.');
}

function downloadFileWithRedirects(targetUrl, destPath, onProgress, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    if (downloadCancelled) return reject(new Error('CANCELLED'));
    let parsed;
    try {
      parsed = validateUpdateUrl(targetUrl);
    } catch (err) {
      return reject(err);
    }
    const req = https.get(
      parsed.toString(),
      {
        timeout: 60000,
        headers: { 'User-Agent': `Whats-Flow/${app.getVersion()}` },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) return reject(new Error('Too many redirects while downloading update'));
          let nextUrl;
          try {
            nextUrl = validateUpdateUrl(new URL(res.headers.location, parsed.toString()).toString()).toString();
          } catch (err) {
            return reject(err);
          }
          return downloadFileWithRedirects(nextUrl, destPath, onProgress, redirectsLeft - 1).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Download failed with HTTP ${res.statusCode}`));
        }

        const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
        let received = 0;
        let lastEmitAt = 0;
        const startedAt = Date.now();
        const hash = crypto.createHash('sha256');
        const file = fs.createWriteStream(destPath);

        res.on('data', (chunk) => {
          if (downloadCancelled) {
            req.destroy();
            file.destroy();
            return;
          }
          received += chunk.length;
          hash.update(chunk);

          const now = Date.now();
          if (now - lastEmitAt >= PROGRESS_THROTTLE_MS || (total > 0 && received >= total)) {
            lastEmitAt = now;
            const elapsedSec = Math.max(0.25, (now - startedAt) / 1000);
            const speedBps = received / elapsedSec;
            const etaSeconds = total > 0 && speedBps > 0 ? Math.max(0, Math.ceil((total - received) / speedBps)) : null;
            const percent = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
            onProgress({ percent, received, total, speedBps, etaSeconds });
          }
        });

        res.pipe(file);
        file.on('finish', () => {
          file.close(() => {
            if (downloadCancelled) {
              try { fs.rmSync(destPath, { force: true }); } catch {}
              return reject(new Error('CANCELLED'));
            }
            resolve({ filePath: destPath, sha256: hash.digest('hex'), received, total });
          });
        });
        file.on('error', (err) => {
          try { fs.rmSync(destPath, { force: true }); } catch {}
          reject(err);
        });
      }
    );
    activeRequest = req;
    req.on('timeout', () => { req.destroy(); reject(new Error('Update download timed out')); });
    req.on('error', (err) => {
      if (downloadCancelled) return reject(new Error('CANCELLED'));
      reject(err);
    });
  });
}

async function checkForUpdates() {
  if (isChecking || isDownloading) return;
  isChecking = true;
  const currentVersion = app.getVersion();
  sendStatus('checking', { currentVersion });

  try {
    const manifest = await resolveLatestManifest(currentVersion);
    latestManifest = manifest;

    const latestVersion = manifest.latestVersion || currentVersion;
    const minRequiredVersion = manifest.minRequiredVersion || '1.0.0';
    const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
    const forceUpdate = compareSemver(minRequiredVersion, currentVersion) > 0;

    if (updateAvailable || forceUpdate) {
      // Check if we already downloaded & verified this exact installer
      const versionSafe = String(latestVersion).replace(/[^a-zA-Z0-9._-]/g, '');
      const cachedPath = path.join(getUpdatesDir(), `Whats-Flow-Update-${versionSafe}.exe`);
      let alreadyReady = false;
      if (fs.existsSync(cachedPath)) {
        const expectedSha = normalizeSha256(manifest.sha256);
        const validPe = process.platform !== 'win32' || isValidWindowsExecutable(cachedPath);
        let hashMatches = false;
        if (validPe && isValidSha256(expectedSha)) {
          try {
            const actualSha = await computeFileSha256(cachedPath);
            hashMatches = timingSafeSha256Equal(actualSha, expectedSha);
          } catch {
            hashMatches = false;
          }
        }
        if (validPe && hashMatches) {
          alreadyReady = true;
        } else {
          try { fs.rmSync(cachedPath, { force: true }); } catch { /* ignore */ }
          downloadedInstallerPath = null;
        }
      }

      if (alreadyReady) {
        downloadedInstallerPath = cachedPath;
        sendStatus('downloaded', {
          currentVersion,
          version: latestVersion,
          minRequiredVersion,
          forceUpdate,
          downloadUrl: manifest.downloadUrl,
          releaseNotes: manifest.releaseNotes,
          percent: 100,
          source: manifest.source,
        });
      } else {
        sendStatus('available', {
          currentVersion,
          version: latestVersion,
          minRequiredVersion,
          forceUpdate,
          downloadUrl: manifest.downloadUrl,
          sha256: manifest.sha256,
          expectedSize: manifest.expectedSize,
          releaseNotes: manifest.releaseNotes,
          source: manifest.source,
        });
      }
    } else {
      sendStatus('up-to-date', { currentVersion, version: latestVersion, source: manifest.source });
    }
  } catch (err) {
    sendStatus('error', { currentVersion, error: err?.message || 'Could not check for updates' });
  } finally {
    isChecking = false;
  }
}

async function downloadUpdate() {
  if (isDownloading) return;
  if (!latestManifest?.downloadUrl) {
    return sendStatus('error', { error: 'No installer download URL published for this release yet.' });
  }

  const version = String(latestManifest.latestVersion || 'latest').replace(/[^a-zA-Z0-9._-]/g, '');

  try {
    validateUpdateUrl(latestManifest.downloadUrl);
  } catch (err) {
    downloadedInstallerPath = null;
    return sendStatus('error', {
      version,
      error: err?.message || 'Untrusted update download URL. HTTPS required.',
    });
  }

  const preflightSha = normalizeSha256(latestManifest.sha256);
  if (!isValidSha256(preflightSha)) {
    downloadedInstallerPath = null;
    return sendStatus('error', {
      version,
      error: 'Update manifest is missing a valid 64-character SHA-256 digest. Aborted for safety.',
    });
  }

  let updatesDir;
  try {
    updatesDir = getUpdatesDir();
  } catch (err) {
    downloadedInstallerPath = null;
    return sendStatus('error', {
      version,
      error: err?.message || 'Unable to prepare updates directory.',
    });
  }
  const requiredBytes = (latestManifest.expectedSize || 170 * 1024 * 1024) + MIN_EXTRA_FREE_BYTES;
  const freeBytes = getAvailableDiskBytes(updatesDir);
  if (freeBytes !== null && freeBytes < requiredBytes) {
    const needMb = Math.ceil(requiredBytes / (1024 * 1024));
    const freeMb = Math.floor(freeBytes / (1024 * 1024));
    return sendStatus('error', {
      version: latestManifest.latestVersion,
      error: `Not enough disk space (${freeMb} MB free, need ~${needMb} MB). Free space and retry.`,
    });
  }

  isDownloading = true;
  downloadCancelled = false;
  const destPath = path.join(updatesDir, `Whats-Flow-Update-${version}.exe`);
  const partPath = `${destPath}.part`;

  sendStatus('downloading', {
    version,
    percent: 0,
    received: 0,
    total: latestManifest.expectedSize || 0,
    speedBps: 0,
    etaSeconds: null,
  });

  try {
    let result = null;
    let lastErr = null;

    for (let attempt = 0; attempt <= MAX_DOWNLOAD_RETRIES; attempt++) {
      if (downloadCancelled) throw new Error('CANCELLED');
      try {
        try { fs.rmSync(partPath, { force: true }); } catch {}
        result = await downloadFileWithRedirects(latestManifest.downloadUrl, partPath, (progress) => {
          sendStatus('downloading', { version, ...progress });
        });
        lastErr = null;
        break;
      } catch (err) {
        if (err?.message === 'CANCELLED' || downloadCancelled) throw new Error('CANCELLED');
        if (err?.code === 'UNTRUSTED_UPDATE_URL') throw err;
        lastErr = err;
        if (attempt < MAX_DOWNLOAD_RETRIES) {
          await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        }
      }
    }

    if (lastErr || !result) throw lastErr || new Error('Update download failed.');

    sendStatus('verifying', { version, percent: 100 });

    if (result.total > 0 && result.received < result.total) {
      try { fs.rmSync(partPath, { force: true }); } catch {}
      downloadedInstallerPath = null;
      return sendStatus('error', {
        version,
        error: `Download incomplete (${result.received} / ${result.total} bytes). Please retry.`,
      });
    }

    const expectedSha = normalizeSha256(latestManifest.sha256);
    if (!isValidSha256(expectedSha) || !timingSafeSha256Equal(result.sha256, expectedSha)) {
      try { fs.rmSync(partPath, { force: true }); } catch {}
      downloadedInstallerPath = null;
      return sendStatus('error', {
        version,
        error: 'Update integrity check (SHA-256) failed. Aborted for safety.',
      });
    }

    if (process.platform === 'win32' && !isValidWindowsExecutable(partPath)) {
      try { fs.rmSync(partPath, { force: true }); } catch {}
      downloadedInstallerPath = null;
      return sendStatus('error', {
        version,
        error: 'Downloaded file is not a valid Windows installer. Please retry or download from GitHub.',
      });
    }

    try { fs.rmSync(destPath, { force: true }); } catch {}
    fs.renameSync(partPath, destPath);
    downloadedInstallerPath = destPath;
    cleanupOldInstallers(destPath);

    sendStatus('downloaded', {
      version,
      percent: 100,
      forceUpdate: compareSemver(latestManifest.minRequiredVersion || '1.0.0', app.getVersion()) > 0,
      releaseNotes: latestManifest.releaseNotes,
    });
  } catch (err) {
    try { fs.rmSync(partPath, { force: true }); } catch {}
    if (err?.message === 'CANCELLED' || downloadCancelled) {
      sendStatus('available', {
        currentVersion: app.getVersion(),
        version: latestManifest.latestVersion,
        minRequiredVersion: latestManifest.minRequiredVersion,
        forceUpdate: compareSemver(latestManifest.minRequiredVersion || '1.0.0', app.getVersion()) > 0,
        downloadUrl: latestManifest.downloadUrl,
        releaseNotes: latestManifest.releaseNotes,
      });
    } else {
      sendStatus('error', { version, error: err?.message || 'Update download failed.' });
    }
  } finally {
    activeRequest = null;
    isDownloading = false;
    downloadCancelled = false;
  }
}

function cancelUpdateDownload() {
  if (!isDownloading) return;
  downloadCancelled = true;
  if (activeRequest) {
    try { activeRequest.destroy(); } catch { /* ignore */ }
    activeRequest = null;
  }
}

async function launchInstallerAndQuit(installerPath) {
  if (!installerPath || !fs.existsSync(installerPath)) {
    sendStatus('error', { error: 'Installer not downloaded yet.' });
    return;
  }

  const expectedSha = normalizeSha256(latestManifest?.sha256);
  if (!isValidSha256(expectedSha)) {
    try { fs.rmSync(installerPath, { force: true }); } catch {}
    downloadedInstallerPath = null;
    sendStatus('error', {
      error: 'Missing or invalid update SHA-256 digest. Installer launch aborted for safety.',
    });
    return;
  }

  let actualSha = '';
  try {
    actualSha = await computeFileSha256(installerPath);
  } catch {
    actualSha = '';
  }

  if (!timingSafeSha256Equal(actualSha, expectedSha)) {
    try { fs.rmSync(installerPath, { force: true }); } catch {}
    downloadedInstallerPath = null;
    sendStatus('error', {
      error: 'Installer integrity check (SHA-256) failed before launch. File removed for safety.',
    });
    return;
  }

  if (process.platform === 'win32' && !isValidWindowsExecutable(installerPath)) {
    try { fs.rmSync(installerPath, { force: true }); } catch {}
    downloadedInstallerPath = null;
    sendStatus('error', {
      error: 'The downloaded installer appears corrupt or blocked. Please download it again.',
    });
    return;
  }

  try {
    if (process.platform === 'win32') {
      const shellErr = await shell.openPath(installerPath);
      if (shellErr) {
        console.warn('[updater] shell.openPath returned:', shellErr);
        shell.showItemInFolder(installerPath);
        sendStatus('error', {
          error: `Could not auto-launch installer (${shellErr}). Its folder has been opened so you can double-click it.`,
        });
        return;
      }
      setTimeout(() => { app.quit(); }, 800);
      return;
    }

    const child = spawn(installerPath, [], { detached: true, stdio: 'ignore' });
    child.on('error', (err) => {
      console.error('[updater] spawn error:', err?.message || err);
      sendStatus('error', { error: `Failed to launch installer: ${err?.message || 'Unknown error'}` });
    });
    child.unref();
    setTimeout(() => { app.quit(); }, 600);
  } catch (err) {
    console.error('[updater] launchInstallerAndQuit error:', err?.message || err);
    try { shell.showItemInFolder(installerPath); } catch {}
    sendStatus('error', {
      error: `Failed to launch installer (${err?.message || 'UNKNOWN'}). Its folder has been opened.`,
    });
  }
}

function initAutoUpdater(mainWindow) {
  activeWindow = mainWindow;
  cleanupOldInstallers(downloadedInstallerPath);

  ipcMain.removeAllListeners('check-for-updates');
  ipcMain.removeAllListeners('download-update');
  ipcMain.removeAllListeners('cancel-update');
  ipcMain.removeAllListeners('install-update');
  ipcMain.removeAllListeners('open-update-folder');

  ipcMain.on('check-for-updates', () => { void checkForUpdates(); });
  ipcMain.on('download-update', () => { void downloadUpdate(); });
  ipcMain.on('cancel-update', () => { cancelUpdateDownload(); });
  ipcMain.on('install-update', () => { void launchInstallerAndQuit(downloadedInstallerPath); });
  ipcMain.on('open-update-folder', () => {
    try {
      if (downloadedInstallerPath && fs.existsSync(downloadedInstallerPath)) {
        shell.showItemInFolder(downloadedInstallerPath);
      } else {
        void shell.openPath(getUpdatesDir());
      }
    } catch { /* ignore */ }
  });

  if (app.isPackaged) {
    setTimeout(() => { void checkForUpdates(); }, 6000);
    const timer = setInterval(() => { void checkForUpdates(); }, 6 * 60 * 60 * 1000);
    if (timer.unref) timer.unref();
  }
}

module.exports = {
  initAutoUpdater,
  compareSemver,
  validateUpdateUrl,
  isValidSha256,
  timingSafeSha256Equal,
  computeFileSha256,
  getUpdatesDir,
  fetchJson,
  downloadFileWithRedirects,
};
