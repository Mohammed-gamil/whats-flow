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
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { DEFAULT_LICENSE_SERVER_URL } = require('./license/public-key');

const MIN_EXTRA_FREE_BYTES = 64 * 1024 * 1024; // 64 MB safety headroom
const MAX_DOWNLOAD_RETRIES = 2;
const PROGRESS_THROTTLE_MS = 250;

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

function getUpdatesDir() {
  try {
    const dir = path.join(app.getPath('userData'), 'updates');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return os.tmpdir();
  }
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
    const parsed = new URL(targetUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(
      targetUrl,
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
          return fetchJson(new URL(res.headers.location, targetUrl).toString(), timeoutMs, redirectsLeft - 1).then(resolve, reject);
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
    const parsed = new URL(targetUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(
      targetUrl,
      {
        timeout: 60000,
        headers: { 'User-Agent': `Whats-Flow/${app.getVersion()}` },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) return reject(new Error('Too many redirects while downloading update'));
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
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
      const alreadyReady =
        fs.existsSync(cachedPath) &&
        (process.platform !== 'win32' || isValidWindowsExecutable(cachedPath));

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

  const updatesDir = getUpdatesDir();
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
  const version = String(latestManifest.latestVersion || 'latest').replace(/[^a-zA-Z0-9._-]/g, '');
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

    const expectedSha = String(latestManifest.sha256 || '').trim().toLowerCase();
    if (expectedSha && expectedSha.length === 64 && result.sha256.toLowerCase() !== expectedSha) {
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

module.exports = { initAutoUpdater, compareSemver };
