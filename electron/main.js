// WhatsApp AI Sales Agent â€” Single-EXE Electron Main Process
// Runs the local API server + the OpenWA gateway sidecar
// from ONE Windows executable. No Node.js / Docker needed on the PC.
//
// Layout inside the packaged app (process.resourcesPath):
//   standalone/server.js      <- local server production server (built)
//   standalone/.next/static   <- local server static assets
//   standalone/public         <- public assets
//   standalone/prisma/        <- Prisma schema (for first-run db push)
//   openwa/dist/main.js       <- OpenWA gateway sidecar (optional but bundled)
//
// Writable runtime data lives in %APPDATA%/<app>/ (app.getPath('userData')).

// Handle Squirrel.Windows install/update/uninstall events when packaged with Squirrel (optional).
try {
  if (require('electron-squirrel-startup')) {
    const { app } = require('electron');
    app.quit();
    process.exit(0);
  }
} catch { /* NSIS builds do not bundle electron-squirrel-startup */ }

const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, dialog, shell, powerSaveBlocker, session } = require('electron');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn, execSync, execFileSync } = require('child_process');
const fs = require('fs');
const { LicenseManager } = require('./license/license-manager');
const { DEFAULT_LICENSE_SERVER_URL } = require('./license/public-key');
const { findDatabaseTemplate, syncSqliteFromTemplate } = require('./schema-sync');
const { parseSafeExternalUrl, isAllowedNavigationUrl } = require('./url-guard');

// Strict Chromium & V8 memory/idle optimization flags (must run before app.whenReady)
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512');
app.commandLine.appendSwitch('disable-gpu-vsync');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-extensions');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-translate');
app.commandLine.appendSwitch('no-first-run');

let licenseManager = null;
let licenseHeartbeatTimer = null;
let memoryHygieneTimer = null;

let mainWindow = null;
let tray = null;
let backendProcess = null;
let openwaProcess = null;
let isQuitting = false;
let notificationServer = null;
let resolvedAppPort = parseInt(process.env.PORT || '3000', 10);
let powerSaveBlockerId = null;
let openwaWatchdogTimer = null;
let openwaRestartTimer = null;
let openwaRestartAttempts = 0;
let openwaConsecutiveFailures = 0;
let openwaStartedAt = 0;
let lastOpenwaLaunchConfig = null;

const APP_PORT = parseInt(process.env.PORT || '3000', 10);
const OPENWA_PORT = parseInt(process.env.OPENWA_PORT || '2785', 10);
const NOTIFICATION_PORT = 39281;

/**
 * Resolve or create a stable per-machine OpenWA API master key (>= 32 chars).
 * Persisted in userData/openwa-runtime/data/.api-key and verified against
 * OpenWA's main.sqlite api_keys table so Launch #2+ or upgrades never mismatch.
 */
function ensureMainSqliteSyncedWithKey(openwaRuntime, resolvedKey) {
  const mainDb = path.join(openwaRuntime, 'data', 'main.sqlite');
  if (!fs.existsSync(mainDb)) return;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(mainDb);
    try {
      const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='api_keys'").get();
      if (!row) return;
      const pepper = process.env.API_KEY_PEPPER;
      const expectedHash = pepper
        ? crypto.createHmac('sha256', pepper).update(resolvedKey).digest('hex')
        : crypto.createHash('sha256').update(resolvedKey).digest('hex');
      const match = db.prepare('SELECT 1 AS ok FROM api_keys WHERE keyHash = ? AND isActive = 1 LIMIT 1').get(expectedHash);
      if (!match) {
        db.exec('DELETE FROM api_keys;');
        console.log('[OpenWA] Cleared mismatched api_keys in main.sqlite to re-seed persisted key.');
      }
    } finally {
      db.close();
    }
  } catch (err) {
    console.warn('[OpenWA] Could not verify/reset api_keys in main.sqlite:', err.message);
  }
}

function isValidOpenwaKey(val) {
  return typeof val === 'string' && /^[a-zA-Z0-9._-]{32,256}$/.test(val);
}

function resolvePersistentOpenwaKey(openwaRuntime, isPackaged) {
  const envKey = (process.env.OPENWA_API_KEY || process.env.API_MASTER_KEY || '').trim();
  if (isValidOpenwaKey(envKey)) {
    ensureMainSqliteSyncedWithKey(openwaRuntime, envKey);
    return envKey;
  }

  if (!isPackaged) {
    const devKeyPath = path.join(process.cwd(), 'openwa', 'data', '.api-key');
    try {
      if (fs.existsSync(devKeyPath)) {
        const devKey = fs.readFileSync(devKeyPath, 'utf8').trim();
        if (isValidOpenwaKey(devKey)) return devKey;
      }
    } catch { /* ignore */ }
  }

  const keyFile = path.join(openwaRuntime, 'data', '.api-key');
  let resolved = null;
  try {
    if (fs.existsSync(keyFile)) {
      const saved = fs.readFileSync(keyFile, 'utf8').trim();
      if (isValidOpenwaKey(saved)) resolved = saved;
      else console.warn('[OpenWA] Discarding corrupted .api-key file; regenerating.');
    }
  } catch { /* ignore */ }

  if (!resolved) {
    resolved = crypto.randomBytes(32).toString('hex');
    try {
      fs.mkdirSync(path.dirname(keyFile), { recursive: true });
      const tmpFile = `${keyFile}.tmp`;
      fs.writeFileSync(tmpFile, resolved, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpFile, keyFile);
    } catch (err) {
      console.warn('[OpenWA] Could not persist .api-key file:', err.message);
    }
  }

  ensureMainSqliteSyncedWithKey(openwaRuntime, resolved);
  return resolved;
}

function resolvePersistentWebhookSecret(userDataPath) {
  const envSecret = (process.env.WHATSAPP_WEBHOOK_SECRET || '').trim();
  if (envSecret) return envSecret;

  const secretFile = path.join(userDataPath, '.webhook-secret');
  try {
    if (fs.existsSync(secretFile)) {
      const saved = fs.readFileSync(secretFile, 'utf8').trim();
      if (isValidOpenwaKey(saved)) return saved;
    }
  } catch { /* ignore */ }

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    const tmpFile = `${secretFile}.tmp`;
    fs.writeFileSync(tmpFile, generated, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, secretFile);
  } catch (err) {
    console.warn('[Webhook] Could not persist .webhook-secret file:', err.message);
  }
  return generated;
}

function verifyBackendIntegrity(serverPath) {
  const manifestPath = path.join(__dirname, 'backend-integrity.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('Backend integrity manifest missing. Please reinstall Whats-Flow.');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest?.serverSha256) {
    throw new Error('Backend integrity manifest invalid. Please reinstall Whats-Flow.');
  }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(serverPath)).digest('hex');
  if (actual !== manifest.serverSha256) {
    throw new Error('Backend integrity verification failed. Please reinstall Whats-Flow.');
  }
}
// whatsapp-web.js inject/auth budget for slow machines (default 30s). Raises
// both the auth wait and the outer init deadline (auth + 30s), keeping the
// navigation-retry affordable on low-resource Windows PCs (upstream #353).
const WWEBJS_AUTH_TIMEOUT_MS = '120000';

// ---------------------------------------------------------------------------
// 0. Single instance lock (packaged mode only) — second launch focuses window
// ---------------------------------------------------------------------------
if (app.isPackaged) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    process.exit(0);
  }
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ---------------------------------------------------------------------------
// 1. Paths: dev (repo) vs packaged (single exe resources)
// ---------------------------------------------------------------------------
function getAppPaths() {
  const isPackaged = app.isPackaged;
  // In packaged builds, forge extraResource puts these next to the exe resources.
  const resourceRoot = isPackaged ? process.resourcesPath : process.cwd();
  // Packaged layout uses the staged bundle (resources/openwa-bundle); in dev,
  // run straight from ./openwa so no staging step is needed.
  const openwaBase = fs.existsSync(path.join(resourceRoot, 'openwa', 'dist', 'main.js'))
    ? 'openwa'
    : 'openwa-bundle';
  return {
    isPackaged,
    resourceRoot,
    backendDir: path.join(resourceRoot, 'backend'),
    backendServer: path.join(resourceRoot, 'backend', 'server.js'),
    openwaDir: path.join(resourceRoot, openwaBase),
    openwaEntry: path.join(resourceRoot, openwaBase, 'dist', 'main.js'),
    prismaSchema: path.join(resourceRoot, 'backend', 'prisma', 'schema.prisma'),
    prismaSchemaFallback: path.join(resourceRoot, 'prisma', 'schema.prisma'),
    iconPng: path.join(resourceRoot, 'public', 'icon.png'),
  };
}

// ---------------------------------------------------------------------------
// 2. Writable SQLite database in userData (works without admin rights)
// ---------------------------------------------------------------------------
function syncPrismaSchema(dbPath, resourceRoot, prismaSchema, prismaSchemaFallback) {
  const schemaPath = fs.existsSync(prismaSchema)
    ? prismaSchema
    : fs.existsSync(prismaSchemaFallback)
    ? prismaSchemaFallback
    : null;
  if (!schemaPath) return false;

  const prismaCli = path.join(resourceRoot, 'node_modules', 'prisma', 'build', 'index.js');
  const backendPrismaCli = path.join(
    resourceRoot, 'backend', 'node_modules', 'prisma', 'build', 'index.js'
  );
  const cli = fs.existsSync(prismaCli)
    ? prismaCli
    : fs.existsSync(backendPrismaCli)
    ? backendPrismaCli
    : null;
  if (!cli) return false;

  execFileSync(
    process.execPath,
    [cli, 'db', 'push', `--schema=${schemaPath}`, '--skip-generate'],
    {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        DATABASE_URL: `file:${dbPath}`,
      },
      stdio: 'ignore',
      timeout: 120000,
      windowsHide: true,
    }
  );
  return true;
}

// Prefer the real Prisma CLI when it happens to be bundled (handles destructive
// schema changes); otherwise fall back to the additive template sync above.
function syncDatabaseSchema(dbPath, resourceRoot, prismaSchema, prismaSchemaFallback, templatePath) {
  let cliSynced = false;
  try {
    cliSynced = syncPrismaSchema(dbPath, resourceRoot, prismaSchema, prismaSchemaFallback);
  } catch (err) {
    console.warn('[Database] prisma db push failed:', err.message);
  }

  let repair = null;
  if (templatePath) {
    try {
      repair = syncSqliteFromTemplate(dbPath, templatePath);
      if (repair) {
        const { createdTables, addedColumns, createdIndexes } = repair;
        if (createdTables.length || addedColumns.length || createdIndexes.length) {
          console.log(
            `[Database] Self-healed schema: ${createdTables.length} table(s), ` +
            `${addedColumns.length} column(s), ${createdIndexes.length} index(es).`
          );
          if (createdTables.length) console.log('[Database] Created tables:', createdTables.join(', '));
          if (addedColumns.length) console.log('[Database] Added columns:', addedColumns.join(', '));
        }
      }
    } catch (err) {
      console.warn('[Database] Template schema sync warning:', err.message);
    }
  }

  return cliSynced || Boolean(repair);
}

function computeSchemaMarker(prismaSchema, prismaSchemaFallback) {
  const appVer = app.getVersion();
  const schemaPath = fs.existsSync(prismaSchema)
    ? prismaSchema
    : fs.existsSync(prismaSchemaFallback)
    ? prismaSchemaFallback
    : null;
  if (!schemaPath) return appVer;
  try {
    const hash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(schemaPath))
      .digest('hex')
      .slice(0, 12);
    return `${appVer}:${hash}`;
  } catch {
    return appVer;
  }
}

function setupUserDataDatabase() {
  const userDataPath = app.getPath('userData');
  const dbDir = path.join(userDataPath, 'database');
  if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

  const dbPath = path.join(dbDir, 'whatsapp_sales_agent.db');
  const markerPath = path.join(dbDir, '.schema-version');
  process.env.DATABASE_URL = `file:${dbPath}`;
  console.log(`[Database] SQLite at ${dbPath}`);

  const { resourceRoot, prismaSchema, prismaSchemaFallback } = getAppPaths();
  const currentMarker = computeSchemaMarker(prismaSchema, prismaSchemaFallback);
  const templatePath = findDatabaseTemplate(resourceRoot);

  // First launch or empty database: copy the bundled database template or push schema.
  const needsInit = !fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0;
  if (needsInit) {
    if (templatePath) {
      console.log(`[Database] Initializing database from template: ${templatePath}`);
      try {
        fs.copyFileSync(templatePath, dbPath);
        console.log('[Database] Database initialized from template successfully.');
      } catch (copyErr) {
        console.warn('[Database] Failed to copy template:', copyErr.message);
      }
    }

    console.log('[Database] Ensuring database schema is synced...');
    try {
      if (syncDatabaseSchema(dbPath, resourceRoot, prismaSchema, prismaSchemaFallback, templatePath)) {
        fs.writeFileSync(markerPath, currentMarker);
        console.log('[Database] Schema synced.');
      }
    } catch (err) {
      console.warn('[Database] Schema sync warning:', err.message);
    }
  } else {
    // Existing database: back up + migrate when app version/schema changes.
    let savedMarker = '';
    try {
      if (fs.existsSync(markerPath)) {
        savedMarker = fs.readFileSync(markerPath, 'utf-8').trim();
      }
    } catch { /* ignore */ }

    const schemaChanged = savedMarker !== currentMarker;
    if (schemaChanged) {
      console.log(`[Database] Schema/version upgrade detected (${savedMarker || 'none'} -> ${currentMarker}). Migrating existing SQLite DB...`);
      try {
        fs.copyFileSync(dbPath, `${dbPath}.bak`);
      } catch (bakErr) {
        console.warn('[Database] Pre-migration backup warning:', bakErr.message);
      }
    }

    // Always run the additive self-heal, even when the marker matches: a marker
    // written by an older build can claim the DB is current while columns or
    // tables added later are still missing. The check is cheap and idempotent.
    try {
      if (syncDatabaseSchema(dbPath, resourceRoot, prismaSchema, prismaSchemaFallback, templatePath)) {
        if (schemaChanged || !fs.existsSync(markerPath)) {
          fs.writeFileSync(markerPath, currentMarker);
        }
        console.log('[Database] Existing database schema is up to date.');
      }
    } catch (err) {
      console.warn('[Database] Existing DB migration warning:', err.message);
    }
  }
  return dbPath;
}

// ---------------------------------------------------------------------------
// 3. Port helpers â€” pick a free port if the default is taken
// ---------------------------------------------------------------------------
function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const tester = net.createServer()
      .once('error', () => resolve(false))
      .once('listening', () => tester.once('close', () => resolve(true)).close())
      .listen(port, host);
  });
}

async function resolvePort(preferred) {
  if (await isPortFree(preferred)) return preferred;
  console.warn(`[Ports] Port ${preferred} busy â€” searching for a free one...`);
  for (let p = preferred + 1; p < preferred + 50; p++) {
    if (await isPortFree(p)) {
      console.log(`[Ports] Using ${p} instead of ${preferred}.`);
      return p;
    }
  }
  return preferred; // last resort: let the server report the conflict
}

function waitForServer(url, timeoutMs = 90000) {
  const startTime = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode >= 200 && res.statusCode < 500) resolve(true);
        else retry();
      });
      req.on('error', retry);
      req.setTimeout(2000, () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - startTime > timeoutMs) reject(new Error(`Timed out waiting for ${url}`));
      else setTimeout(check, 600);
    };
    check();
  });
}

function scheduleOpenwaRestart(reason) {
  if (isQuitting || !lastOpenwaLaunchConfig || openwaRestartTimer) return;
  if (openwaStartedAt > 0 && Date.now() - openwaStartedAt > 60000) {
    openwaRestartAttempts = 0;
  }
  const delayMs = Math.min(30000, 2000 * Math.pow(2, Math.min(openwaRestartAttempts, 4)));
  openwaRestartAttempts += 1;
  console.warn(`[OpenWA] Scheduling restart #${openwaRestartAttempts} in ${delayMs}ms (${reason})`);
  openwaRestartTimer = setTimeout(() => {
    openwaRestartTimer = null;
    if (isQuitting || !lastOpenwaLaunchConfig) return;
    spawnOpenwaSidecar(lastOpenwaLaunchConfig);
  }, delayMs);
  if (openwaRestartTimer.unref) openwaRestartTimer.unref();
}

function spawnOpenwaSidecar(cfg) {
  const { paths, openwaRuntime, openwaPort, appPort, baseEnv, userDataPath } = cfg;
  lastOpenwaLaunchConfig = cfg;
  if (!fs.existsSync(paths.openwaEntry)) return;

  console.log(`[OpenWA] Launching bundled gateway on port ${openwaPort}...`);
  try {
    const engineType = process.env.ENGINE_TYPE || process.env.OPENWA_ENGINE || 'baileys';
    let resolvedBrowser = null;
    if (engineType === 'whatsapp-web.js') {
      reapStaleSessionBrowsers(openwaRuntime, path.join(userDataPath, 'logs'));
      resolvedBrowser = process.env.PUPPETEER_EXECUTABLE_PATH || findSystemOrBundledBrowser(paths.openwaDir);
      if (resolvedBrowser) console.log(`[OpenWA] Using browser executable at ${resolvedBrowser}`);
      else console.warn('[OpenWA] No browser found for whatsapp-web.js — set PUPPETEER_EXECUTABLE_PATH or switch to baileys.');
    } else {
      console.log('[OpenWA] Engine: baileys (browser-free WebSocket, zero extra Chromium RAM)');
    }
    const openwaOut = openLogFile(path.join(userDataPath, 'logs'), 'openwa-sidecar.log');
    const openwaErr = openLogFile(path.join(userDataPath, 'logs'), 'openwa-sidecar.error.log');
    const apiMasterKey = cfg.apiMasterKey || resolvePersistentOpenwaKey(openwaRuntime, paths.isPackaged);

    openwaStartedAt = Date.now();
    openwaConsecutiveFailures = 0;

    const child = spawn(process.execPath, ['--max-old-space-size=384', paths.openwaEntry], {
      cwd: paths.openwaDir,
      env: {
        ...baseEnv,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: String(openwaPort),
        API_PORT: String(openwaPort),
        API_MASTER_KEY: apiMasterKey,
        BOOTSTRAP_KEY_FILE: path.join(openwaRuntime, 'data', '.api-key'),
        SERVE_DASHBOARD: 'false',
        ENABLE_SWAGGER: 'false',
        ...(resolvedBrowser ? { PUPPETEER_EXECUTABLE_PATH: resolvedBrowser } : {}),
        DATABASE_TYPE: 'sqlite',
        DATABASE_NAME: path.join(openwaRuntime, 'data', 'openwa.sqlite'),
        MAIN_DATABASE_NAME: path.join(openwaRuntime, 'data', 'main.sqlite'),
        SESSION_DATA_PATH: path.join(openwaRuntime, 'data', 'sessions'),
        BAILEYS_AUTH_DIR: path.join(openwaRuntime, 'data', 'baileys'),
        STORAGE_LOCAL_PATH: path.join(openwaRuntime, 'data', 'media'),
        PLUGINS_DIR: path.join(openwaRuntime, 'data', 'plugins'),
        DATABASE_SYNCHRONIZE: 'false',
        AUTO_START_SESSIONS: 'true',
        SIMULATE_TYPING: 'true',
        ENGINE_TYPE: engineType,
        WWEBJS_WEB_VERSION: process.env.WWEBJS_WEB_VERSION || 'off',
        WWEBJS_AUTH_TIMEOUT_MS: process.env.WWEBJS_AUTH_TIMEOUT_MS || WWEBJS_AUTH_TIMEOUT_MS,
        WEBHOOK_SSRF_PROTECT: 'false',
        SSRF_ALLOWED_HOSTS: '127.0.0.1,localhost',
        CORS_ORIGINS: `http://127.0.0.1:${appPort},http://localhost:${appPort}`,
        RATE_LIMIT_SHORT_LIMIT: process.env.RATE_LIMIT_SHORT_LIMIT || '200',
        RATE_LIMIT_MEDIUM_LIMIT: process.env.RATE_LIMIT_MEDIUM_LIMIT || '5000',
        RATE_LIMIT_LONG_LIMIT: process.env.RATE_LIMIT_LONG_LIMIT || '100000',
        PUPPETEER_ARGS: process.env.PUPPETEER_ARGS || '--no-sandbox,--disable-setuid-sandbox,--disable-gpu,--disable-dev-shm-usage,--no-first-run,--no-zygote,--disable-extensions,--disable-sync,--disable-translate,--js-flags=--max-old-space-size=384,--disable-blink-features=AutomationControlled,--enable-features=QuotaUnlimitedPoolSize,--disk-cache-size=52428800,--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      },
      stdio: ['ignore', openwaOut, openwaErr],
      windowsHide: true,
    });
    openwaProcess = child;
    child.on('error', (e) => {
      console.error(`[OpenWA] spawn error: ${e.message}`);
      if (openwaProcess === child) openwaProcess = null;
      scheduleOpenwaRestart(`spawn error: ${e.message}`);
    });
    child.on('exit', (code, signal) => {
      console.log(`[OpenWA] exited with code ${code} signal=${signal || 'none'} (see logs/openwa-sidecar.error.log)`);
      if (openwaProcess === child) {
        openwaProcess = null;
        if (!isQuitting) {
          scheduleOpenwaRestart(`unexpected exit code ${code}`);
        }
      }
    });
  } catch (e) {
    console.warn('[OpenWA] Could not start sidecar:', e.message);
    openwaProcess = null;
    scheduleOpenwaRestart(`start failure: ${e.message}`);
  }
}

function startOpenwaWatchdog(openwaPort, resolvedKey) {
  if (openwaWatchdogTimer) {
    clearInterval(openwaWatchdogTimer);
    openwaWatchdogTimer = null;
  }
  const apiKey = resolvedKey || process.env.OPENWA_API_KEY || process.env.API_MASTER_KEY || '';
  openwaWatchdogTimer = setInterval(() => {
    if (isQuitting || !lastOpenwaLaunchConfig) return;
    if (!openwaProcess) {
      if (!openwaRestartTimer) {
        scheduleOpenwaRestart('process missing during watchdog check');
      }
      return;
    }
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: openwaPort,
        path: '/api/sessions',
        headers: apiKey ? { 'X-API-Key': apiKey } : {},
        timeout: 5000,
      },
      (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          openwaConsecutiveFailures = 0;
          if (openwaStartedAt > 0 && Date.now() - openwaStartedAt > 60000) {
            openwaRestartAttempts = 0;
          }
        } else {
          openwaConsecutiveFailures += 1;
        }
      }
    );
    req.on('timeout', () => {
      req.destroy();
      openwaConsecutiveFailures += 1;
      if (openwaConsecutiveFailures >= 3 && openwaProcess?.pid) {
        console.warn('[OpenWA] Watchdog detected 3 consecutive timeouts; restarting sidecar...');
        const stalePid = openwaProcess.pid;
        openwaProcess = null;
        killProcessTree(stalePid);
        scheduleOpenwaRestart('health check timeout');
      }
    });
    req.on('error', () => {
      openwaConsecutiveFailures += 1;
      if (openwaConsecutiveFailures >= 3 && openwaProcess?.pid) {
        console.warn('[OpenWA] Watchdog detected 3 consecutive probe errors; restarting sidecar...');
        const stalePid = openwaProcess.pid;
        openwaProcess = null;
        killProcessTree(stalePid);
        scheduleOpenwaRestart('health check error');
      }
    });
  }, 30000);
  if (openwaWatchdogTimer.unref) openwaWatchdogTimer.unref();
}

// ---------------------------------------------------------------------------
// 4. Backend services: OpenWA sidecar + local API server
// ---------------------------------------------------------------------------
async function startBackendServices(appPort, openwaPort) {
  setupUserDataDatabase();
  const paths = getAppPaths();
  const userDataPath = app.getPath('userData');

  const baseEnv = {
    ...process.env,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    ELECTRON_DESKTOP: 'true',
  };

  // Point the Electron process & child services at the resolved OpenWA port BEFORE launching services
  if (fs.existsSync(paths.openwaEntry)) {
    if (!process.env.OPENWA_URL) {
      process.env.OPENWA_URL = `http://127.0.0.1:${openwaPort}`;
    }
    if (!process.env.OPENWA_GATEWAY_URL) {
      process.env.OPENWA_GATEWAY_URL = `http://127.0.0.1:${openwaPort}`;
    }
  }

  // ---- 4a. OpenWA gateway sidecar (bundled) ----
  // Writable runtime dir so session/auth data survives updates and needs no admin.
  const openwaRuntime = path.join(userDataPath, 'openwa-runtime');
  for (const sub of [
    '',
    'data',
    '.wwebjs_auth',
    '.wwebjs_cache',
    path.join('data', 'sessions'),
    path.join('data', 'baileys'),
    path.join('data', 'media'),
    path.join('data', 'plugins'),
  ]) {
    const d = path.join(openwaRuntime, sub);
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }

  const apiMasterKey = resolvePersistentOpenwaKey(openwaRuntime, paths.isPackaged);
  process.env.OPENWA_API_KEY = apiMasterKey;
  process.env.API_MASTER_KEY = apiMasterKey;

  if (fs.existsSync(paths.openwaEntry)) {
    spawnOpenwaSidecar({ paths, openwaRuntime, openwaPort, appPort, baseEnv, userDataPath, apiMasterKey });
    startOpenwaWatchdog(openwaPort, apiMasterKey);
  } else {
    console.log('[OpenWA] No bundled gateway found — app will use OPENWA_URL from settings (external gateway).');
  }

  // ---- 4b. local API server ----
  // Packaged: run the bundled standalone/server.js. Dev: assume `npm run dev` is running.
  if (!paths.isPackaged) {
    console.log('[Server] Dev mode â€” expecting `npm run dev` on port', appPort);
    return;
  }
  if (!fs.existsSync(paths.backendServer)) {
    throw new Error(`Backend server not found at ${paths.backendServer}. Rebuild the installer.`);
  }
  verifyBackendIntegrity(paths.backendServer);
  console.log('[Server] Launching bundled production server...');
  const apiKey = apiMasterKey;
  const webhookSecret = resolvePersistentWebhookSecret(userDataPath);
  const nextOut = openLogFile(path.join(userDataPath, 'logs'), 'server.log');
  const nextErr = openLogFile(path.join(userDataPath, 'logs'), 'server.error.log');
  backendProcess = spawn(process.execPath, ['--max-old-space-size=384', paths.backendServer], {
    cwd: paths.backendDir,
    env: {
      ...baseEnv,
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(appPort),
      HOSTNAME: '127.0.0.1',
      OPENWA_URL: `http://127.0.0.1:${openwaPort}`,
      OPENWA_GATEWAY_URL: `http://127.0.0.1:${openwaPort}`,
      OPENWA_API_KEY: apiKey,
      API_MASTER_KEY: apiKey,
      WHATSAPP_WEBHOOK_URL: `http://127.0.0.1:${appPort}/api/whatsapp/webhook`,
      WHATSAPP_WEBHOOK_SECRET: webhookSecret,
      LICENSE_DATA_DIR: userDataPath,
      LICENSE_SERVER_URL: process.env.LICENSE_SERVER_URL || DEFAULT_LICENSE_SERVER_URL,
    },
    stdio: ['ignore', nextOut, nextErr],
    windowsHide: true,
  });
  backendProcess.on('error', (e) => console.error(`[Server] spawn error: ${e.message}`));
  backendProcess.on('exit', (code) => console.log(`[Server] exited with code ${code} (see logs/server.error.log)`));
}

// ---------------------------------------------------------------------------
// 5. Notification bridge (local server -> native Windows toast)
// ---------------------------------------------------------------------------
function startNotificationServer() {
  notificationServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/notify') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body);
          showNativeNotification(payload.title || 'WhatsApp Sales Agent', payload.body || '', payload.type);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
    } else { res.writeHead(404); res.end(); }
  });
  notificationServer.listen(NOTIFICATION_PORT, '127.0.0.1', () => {
    console.log(`[Notifications] Bridge on 127.0.0.1:${NOTIFICATION_PORT}`);
  });
  notificationServer.on('error', (err) => console.warn('[Notifications] Bridge error:', err.message));
}

function resolveIcon() {
  const paths = getAppPaths();
  const candidates = [
    paths.iconPng,
    path.join(__dirname, '..', 'public', 'icon.png'),
    path.join(process.resourcesPath, 'public', 'icon.png'),
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  return undefined;
}

// Locate the Chromium bundled by the installer (openwa/.chrome), e.g.
// resources/openwa/.chrome/chrome/win64-150.0.7871.24/chrome-win64/chrome.exe.
// Returns the executable path or null when nothing is bundled.
// Locate an optional bundled Chromium OR pre-installed system Edge/Chrome
// (only used if a user explicitly overrides ENGINE_TYPE=whatsapp-web.js).
function findSystemOrBundledBrowser(openwaDir) {
  const bundled = findBundledChrome(openwaDir);
  if (bundled) return bundled;

  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ]
      : process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch { /* ignore */ }
  }
  return null;
}

// Block third-party telemetry beacons and heavy non-essential WhatsApp Web media
// payloads inside Electron's default session, and schedule idle cache pruning.
function setupSessionOptimization() {
  try {
    const blockedHosts = [
      'google-analytics.com',
      'googletagmanager.com',
      'doubleclick.net',
      'sentry.io',
      'segment.io',
    ];
    const heavyWaMediaTypes = new Set(['media', 'font']);
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      try {
        const url = details.url || '';
        if (
          url.startsWith('http://127.0.0.1') ||
          url.startsWith('http://localhost') ||
          url.startsWith('data:') ||
          url.startsWith('blob:') ||
          url.startsWith('devtools:')
        ) {
          return callback({ cancel: false });
        }
        const host = new URL(url).hostname.toLowerCase();
        if (blockedHosts.some((b) => host === b || host.endsWith(`.${b}`))) {
          return callback({ cancel: true });
        }
        if (
          (host.endsWith('whatsapp.net') || host.endsWith('whatsapp.com')) &&
          heavyWaMediaTypes.has(details.resourceType)
        ) {
          return callback({ cancel: true });
        }
      } catch { /* allow malformed/custom schemes */ }
      return callback({ cancel: false });
    });
  } catch (err) {
    console.warn('[Memory] webRequest filter warning:', err.message);
  }

  // Periodically clear Chromium HTTP/code caches when idle to keep 24h+ RAM flat
  if (memoryHygieneTimer) clearInterval(memoryHygieneTimer);
  memoryHygieneTimer = setInterval(() => {
    if (isQuitting) return;
    try {
      const hidden = !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible();
      if (hidden) {
        void session.defaultSession.clearCache().catch(() => {});
        void session.defaultSession.clearCodeCaches({}).catch(() => {});
      }
    } catch { /* ignore */ }
  }, 30 * 60 * 1000);
  if (memoryHygieneTimer.unref) memoryHygieneTimer.unref();
}

function findBundledChrome(openwaDir) {
  const chromeRoot = path.join(openwaDir, '.chrome');
  try {
    if (!fs.existsSync(chromeRoot)) return null;
    const stack = [chromeRoot];
    while (stack.length) {
      const dir = stack.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (/^chrome(\.exe)?$/i.test(entry.name)) return full;
      }
    }
  } catch { /* best-effort: no bundled browser */ }
  return null;
}

// Open a log file for append. Child stdio wired to files can never apply
// backpressure to the parent (a GUI app with no console), and the files are
// the only record when a sidecar fails â€” see %APPDATA%/<app>/logs.
function openLogFile(logsDir, name) {
  if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });
  return fs.openSync(path.join(logsDir, name), 'a');
}

// Kill Chromium processes left over from a crash/kill whose profile lives
// under our runtime dir, and drop their stale Singleton lock files. A new
// browser launched into a locked profile collides on LevelDB locks and dies
// with "Execution context was destroyed" â€” an unrecoverable session failure.
// Only touches browsers using OUR runtime path; the user's own Chrome is left
// alone. Runs before the sidecar spawns (no gateway owns those browsers yet).
function reapStaleSessionBrowsers(openwaRuntime, logsDir) {
  // 1. Kill stale browsers by profile path (Windows only: WMI query).
  if (process.platform === 'win32') {
    try {
      const psScript = [
        'param([string]$RuntimeDir)',
        "$esc = $RuntimeDir.Replace('[', '`[').Replace(']', '`]')",
        "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" -ErrorAction SilentlyContinue |",
        '  Where-Object { $_.CommandLine -like \"*$esc*\" } |',
        '  Stop-Process -Force -ErrorAction SilentlyContinue',
      ].join('\r\n');
      const scriptPath = path.join(logsDir, 'reap-browsers.ps1');
      if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });
      fs.writeFileSync(scriptPath, psScript);
      execFileSync(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-RuntimeDir', openwaRuntime],
        { stdio: 'ignore', timeout: 30000, windowsHide: true }
      );
    } catch { /* best-effort: WMI/powershell unavailable */ }
  }
  // 2. Drop stale Singleton lock files and corrupt wa-web-cache so the next launch never contends.
  try {
    const sessionsDir = path.join(openwaRuntime, 'data', 'sessions');
    if (fs.existsSync(sessionsDir)) {
      const waWebCache = path.join(sessionsDir, '.wa-web-cache');
      if (fs.existsSync(waWebCache)) {
        try { fs.rmSync(waWebCache, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      for (const entry of fs.readdirSync(sessionsDir)) {
        for (const lock of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
          try {
            fs.rmSync(path.join(sessionsDir, entry, lock), { force: true });
          } catch { /* keep going */ }
        }
      }
    }
  } catch { /* best-effort */ }
}

function showNativeNotification(title, body, type = 'info') {
  if (!Notification.isSupported()) return;
  const notif = new Notification({
    title: title || 'WhatsApp AI Sales Agent',
    body,
    icon: resolveIcon(),
    urgency: type === 'urgent' ? 'critical' : 'normal',
  });
  notif.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  notif.show();
}

// ---------------------------------------------------------------------------
// 6. Window + tray
// ---------------------------------------------------------------------------
function createWindow(appPort) {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1080,
    minHeight: 720,
    title: 'Quart — WhatsFlow Outreach Engine',
    icon: resolveIcon(),
    backgroundColor: '#EDEAE3',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  if (app.isPackaged) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      const key = (input.key || '').toLowerCase();
      if (
        key === 'f12' ||
        ((input.control || input.meta) && input.shift && (key === 'i' || key === 'j' || key === 'c'))
      ) {
        event.preventDefault();
      }
    });
    mainWindow.webContents.on('devtools-opened', () => {
      mainWindow.webContents.closeDevTools();
    });
  }

  const uiUrl = app.isPackaged
    ? `http://127.0.0.1:${appPort}`
    : (process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173');
  const allowedOrigin = new URL(uiUrl).origin;
  const localDashboardOrigin = new URL(`http://127.0.0.1:${appPort}`).origin;
  const allowedHttpOrigins = Array.from(
    new Set([allowedOrigin, localDashboardOrigin].filter((origin) => origin.startsWith('http://')))
  );

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isAllowedNavigationUrl(navigationUrl, allowedOrigin)) {
      console.warn('[Security] Blocked navigation outside app origin:', navigationUrl);
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const safeUrl = parseSafeExternalUrl(url, { allowedHttpOrigins });
    if (safeUrl) {
      Promise.resolve(shell.openExternal(safeUrl.toString())).catch((err) => {
        console.warn('[Security] Failed to open external URL:', err?.message || err);
      });
    } else {
      console.warn('[Security] Blocked external URL with disallowed scheme or origin:', url);
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(uiUrl);

  // Minimize to tray instead of quitting (background engine keeps running).
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      try {
        tray?.displayBalloon?.({
          title: 'Whats-Flow by quart-ai',
          content: 'Minimized to system tray. The Whats-Flow engine keeps running in the background.',
        });
      } catch { /* balloon is best-effort */ }
    }
  });
}

function setupTray(appPort) {
  const dir = path.dirname(resolveIcon() || path.join(__dirname, '..', 'public', 'icon.png'));
  const trayIcon = fs.existsSync(path.join(dir, 'tray-icon.png'))
    ? path.join(dir, 'tray-icon.png')
    : resolveIcon();
  if (!trayIcon || !fs.existsSync(trayIcon)) {
    console.warn('[Tray] No tray icon found â€” running without tray.');
    return;
  }
  tray = new Tray(trayIcon);
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Whats-Flow Dashboard',
      click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } },
    },
    {
      label: 'Open in Browser',
      click: () => {
        const localUrl = `http://127.0.0.1:${appPort}`;
        const safeUrl = parseSafeExternalUrl(localUrl, {
          allowedHttpOrigins: [new URL(localUrl).origin],
        });
        if (safeUrl) {
          Promise.resolve(shell.openExternal(safeUrl.toString())).catch((err) => {
            console.warn('[Tray] Failed to open dashboard in browser:', err?.message || err);
          });
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (menuItem) => {
        app.setLoginItemSettings({ openAtLogin: menuItem.checked, openAsHidden: true });
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Whats-Flow',
      click: () => { isQuitting = true; app.quit(); },
    },
  ]);
  tray.setToolTip('Whats-Flow by quart-ai (Running)');
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });
}

// ---------------------------------------------------------------------------
// 7. Cleanup
// ---------------------------------------------------------------------------
function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execSync(`taskkill /pid ${pid} /f /t`, { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

let hasCleanedUp = false;
function cleanupChildProcesses() {
  if (hasCleanedUp) return;
  hasCleanedUp = true;
  console.log('[App] Cleaning up backend processes...');
  if (licenseHeartbeatTimer) { clearInterval(licenseHeartbeatTimer); licenseHeartbeatTimer = null; }
  if (memoryHygieneTimer) { clearInterval(memoryHygieneTimer); memoryHygieneTimer = null; }
  if (openwaWatchdogTimer) { clearInterval(openwaWatchdogTimer); openwaWatchdogTimer = null; }
  if (openwaRestartTimer) { clearTimeout(openwaRestartTimer); openwaRestartTimer = null; }
  if (powerSaveBlockerId !== null) {
    try {
      if (powerSaveBlocker.isStarted(powerSaveBlockerId)) {
        powerSaveBlocker.stop(powerSaveBlockerId);
      }
    } catch { /* ignore */ }
    powerSaveBlockerId = null;
  }
  if (notificationServer) {
    try { notificationServer.close(); } catch { /* ignore */ }
    notificationServer = null;
  }
  if (tray) {
    try { tray.destroy(); } catch { /* ignore */ }
    tray = null;
  }
  if (backendProcess?.pid) { killProcessTree(backendProcess.pid); backendProcess = null; }
  if (openwaProcess?.pid) { killProcessTree(openwaProcess.pid); openwaProcess = null; }
}

// ---------------------------------------------------------------------------
// 8. IPC + License Management
// ---------------------------------------------------------------------------
function getLicenseManager() {
  if (!licenseManager) {
    licenseManager = new LicenseManager(app.getPath('userData'));
  }
  return licenseManager;
}

ipcMain.on('notify', (_event, { title, body, type }) => showNativeNotification(title, body, type));
ipcMain.handle('get-app-info', () => ({
  version: app.getVersion(),
  name: app.getName(),
  userData: app.getPath('userData'),
  isPackaged: app.isPackaged,
  openwaBundled: fs.existsSync(getAppPaths().openwaEntry),
}));
ipcMain.handle('license:get-status', async () => getLicenseManager().getStatus());
ipcMain.handle('license:activate', async (_event, { licenseKey, serverUrl, termsVersionAccepted }) =>
  getLicenseManager().activate(licenseKey, serverUrl, app.getVersion(), termsVersionAccepted || '')
);
ipcMain.handle('license:refresh', async () =>
  getLicenseManager().verifyOnline(app.getVersion())
);
ipcMain.handle('license:deactivate', async () =>
  getLicenseManager().deactivate()
);

// ---------------------------------------------------------------------------
// 9. Lifecycle â€” one exe starts everything
// ---------------------------------------------------------------------------
app.whenReady().then(async () => {
  try {
    powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  } catch (e) {
    console.warn('[PowerSave] Could not start blocker:', e.message);
  }
  setupSessionOptimization();
  startNotificationServer();

  const appPort = await resolvePort(APP_PORT);
  const openwaPort = await resolvePort(OPENWA_PORT);
  resolvedAppPort = appPort;

  try {
    await startBackendServices(appPort, openwaPort);
  } catch (err) {
    console.error('[Error] Backend startup failed:', err.message);
    dialog.showErrorBox('Startup Failed',
      `Could not start the WhatsApp Agent background server:\n${err.message}`);
    app.quit();
    return;
  }

  try {
    // Only block window display on the lightweight local API server (+ Vite in dev)
    // for sub-2s cold startup; OpenWA gateway finishes warming up asynchronously.
    const checks = [waitForServer(`http://127.0.0.1:${appPort}`)];
    if (!app.isPackaged) {
      checks.push(waitForServer(process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173'));
    }
    await Promise.all(checks);
    createWindow(appPort);
    setupTray(appPort);

    if (openwaProcess) {
      waitForServer(`http://127.0.0.1:${openwaPort}`, 90000)
        .then(() => console.log(`[OpenWA] Gateway ready on http://127.0.0.1:${openwaPort}`))
        .catch((e) => console.warn('[OpenWA] Background gateway warmup notice:', e.message));
    }

    try {
      const { initAutoUpdater } = require('./updater');
      initAutoUpdater(mainWindow);
    } catch (e) {
      console.warn('[AutoUpdater] Disabled:', e.message);
    }

    // Silent background license verification on startup and every 30 minutes
    getLicenseManager().verifyOnline(app.getVersion()).then((status) => {
      mainWindow?.webContents?.send('license-status', status);
    }).catch(() => {});
    licenseHeartbeatTimer = setInterval(() => {
      getLicenseManager().verifyOnline(app.getVersion()).then((status) => {
        mainWindow?.webContents?.send('license-status', status);
      }).catch(() => {});
    }, 30 * 60 * 1000);
    if (licenseHeartbeatTimer.unref) licenseHeartbeatTimer.unref();
  } catch (err) {
    console.error('[Error] Server startup timeout:', err.message);
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title: 'Startup Failed',
      message: `The dashboard did not start in time.\n${err.message}`,
      buttons: ['Retry', 'Quit'],
      defaultId: 0,
    });
    if (choice === 0) {
      isQuitting = true;
      app.relaunch();
      app.quit();
    } else {
      app.quit();
    }
  }
});

function bestEffortFlushTelemetryOnQuit() {
  try {
    if (!resolvedAppPort) return;
    const payload = JSON.stringify({ event: 'flush', force: true });
    const req = http.request({
      hostname: '127.0.0.1',
      port: resolvedAppPort,
      path: '/api/telemetry',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: 1200,
    });
    req.on('error', () => {});
    req.on('timeout', () => { req.destroy(); });
    req.write(payload);
    req.end();
  } catch {}
}

app.on('before-quit', () => { isQuitting = true; bestEffortFlushTelemetryOnQuit(); cleanupChildProcesses(); });
app.on('will-quit', () => { isQuitting = true; cleanupChildProcesses(); });
process.on('SIGINT', () => { isQuitting = true; cleanupChildProcesses(); process.exit(0); });
process.on('SIGTERM', () => { isQuitting = true; cleanupChildProcesses(); process.exit(0); });
process.on('exit', () => { cleanupChildProcesses(); });
app.on('window-all-closed', () => { /* stay alive in tray */ });
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow(resolvedAppPort);
  else if (mainWindow) mainWindow.show();
});

