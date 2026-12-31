import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_DATA_DIR } from '../../config/configuration';
import { createLogger } from '../../common/services/logger.service';
import { isPathWithin, isSafeStorageKey } from '../../common/utils/path-safety';
import { PluginStatus, PluginStorage, PluginRegistryEntry } from './plugin.interfaces';

/** Unique-per-write counter so concurrent writes to the same key don't collide on the temp file. */
let tmpWriteSeq = 0;

/**
 * Write to a sibling temp file then atomically rename it into place. POSIX rename is atomic on the
 * same filesystem, so a crash (SIGKILL/OOM) mid-write can never leave a truncated/corrupt target —
 * a reader sees either the old complete file or the new complete file, never a partial one.
 */
function atomicWriteFileSync(filePath: string, data: string, options?: { mode?: number }): void {
  const tmp = `${filePath}.${process.pid}.${tmpWriteSeq++}.tmp`;
  try {
    fs.writeFileSync(tmp, data, options);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best-effort temp cleanup */
    }
    throw err;
  }
}

async function atomicWriteFile(filePath: string, data: string, options?: { mode?: number }): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${tmpWriteSeq++}.tmp`;
  try {
    await fs.promises.writeFile(tmp, data, options);
    await fs.promises.rename(tmp, filePath);
  } catch (err) {
    try {
      await fs.promises.rm(tmp, { force: true });
    } catch {
      /* best-effort temp cleanup */
    }
    throw err;
  }
}

const QUOTA_STAT_BATCH_SIZE = 32;

const ENCODED_KEY_PREFIX = 'key-';

/**
 * Default per-plugin bound on ctx.storage writes (plugins.storageMaxBytes / PLUGIN_STORAGE_MAX_BYTES
 * overrides). The worker is not a security boundary, but an unbounded storage.set loop would still
 * fill the host disk — this is a robustness quota, not isolation.
 */
const DEFAULT_MAX_PLUGIN_STORAGE_BYTES = 50 * 1024 * 1024;

function encodeStorageKey(key: string): string {
  return (
    ENCODED_KEY_PREFIX +
    Buffer.from(key, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  );
}

function decodeStorageFileName(stem: string): string | null {
  if (!stem.startsWith(ENCODED_KEY_PREFIX)) return null;
  const encoded = stem.slice(ENCODED_KEY_PREFIX.length);
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (encoded.length % 4)) % 4);
  try {
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    // Only accept it as one of our base64url-encoded names if it round-trips exactly. A literal legacy
    // filename that merely starts with `key-` would otherwise be mis-decoded into a garbage key.
    return encodeStorageKey(decoded) === stem ? decoded : null;
  } catch {
    return null;
  }
}

@Injectable()
export class PluginStorageService {
  private readonly logger = createLogger('PluginStorageService');
  private readonly dataDir: string;
  private readonly registryPath: string;
  private readonly maxPluginStorageBytes: number;
  private registry: Map<string, PluginRegistryEntry> = new Map();

  constructor(private readonly configService: ConfigService) {
    // Same constant the `dataDir` key is built from, so this fallback (hit only by a ConfigService
    // that carries no app config, e.g. in unit tests) can never drift from the configured value.
    this.dataDir = this.configService.get<string>('dataDir') ?? DEFAULT_DATA_DIR;
    this.registryPath = path.join(this.dataDir, 'plugins', 'registry.json');
    this.maxPluginStorageBytes =
      this.configService.get<number>('plugins.storageMaxBytes') ?? DEFAULT_MAX_PLUGIN_STORAGE_BYTES;
    this.loadRegistry();
  }

  private loadRegistry(): void {
    try {
      if (fs.existsSync(this.registryPath)) {
        const content = fs.readFileSync(this.registryPath, 'utf-8');
        const entries = JSON.parse(content) as PluginRegistryEntry[];
        this.registry = new Map(entries.map(e => [e.id, e]));
        this.logger.debug(`Loaded ${this.registry.size} plugins from registry`, {
          action: 'registry_loaded',
        });
      }
    } catch (error) {
      this.logger.error('Failed to load plugin registry', String(error), {
        action: 'registry_load_failed',
      });
    }
  }

  private saveRegistry(): void {
    try {
      const dir = path.dirname(this.registryPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }

      const entries = Array.from(this.registry.values());
      // Owner-only: plugin config can hold secrets (e.g. an API key). writeFileSync's mode only
      // applies on CREATE, so chmod an already-existing, looser file too (best-effort).
      atomicWriteFileSync(this.registryPath, JSON.stringify(entries, null, 2), { mode: 0o600 });
      try {
        fs.chmodSync(this.registryPath, 0o600);
      } catch {
        /* best-effort hardening */
      }
    } catch (error) {
      this.logger.error('Failed to save plugin registry', String(error), {
        action: 'registry_save_failed',
      });
    }
  }

  // ============================================================================
  // Registry Methods
  // ============================================================================

  getPluginEntry(pluginId: string): PluginRegistryEntry | undefined {
    return this.registry.get(pluginId);
  }

  setPluginEntry(entry: PluginRegistryEntry): void {
    entry.updatedAt = new Date();
    this.registry.set(entry.id, entry);
    this.saveRegistry();
  }

  deletePluginEntry(pluginId: string): void {
    this.registry.delete(pluginId);
    this.saveRegistry();
  }

  getAllEntries(): PluginRegistryEntry[] {
    return Array.from(this.registry.values());
  }

  // ============================================================================
  // Status Management
  // ============================================================================

  getPluginStatus(pluginId: string): PluginStatus | null {
    const entry = this.registry.get(pluginId);
    return entry?.status ?? null;
  }

  setPluginStatus(pluginId: string, status: PluginStatus): void {
    const entry = this.registry.get(pluginId);
    if (entry) {
      entry.status = status;
      entry.updatedAt = new Date();
      this.saveRegistry();
    }
  }

  /**
   * Record the operator's standing enable decision, which outlives the process (#856). Deliberately
   * separate from setPluginStatus: `status` tracks where the runtime is right now and is reset on every
   * load, so writing intent through it would lose it on the next boot. Call this only from the
   * operator-facing enable/disable — never from the shutdown teardown, which disables every running
   * plugin and would otherwise erase the decision on the way out.
   */
  setPluginEnabledByOperator(pluginId: string, enabled: boolean): void {
    const entry = this.registry.get(pluginId);
    if (entry) {
      entry.enabledByOperator = enabled;
      entry.updatedAt = new Date();
      this.saveRegistry();
    }
  }

  // ============================================================================
  // Config Management
  // ============================================================================

  getPluginConfig(pluginId: string): Record<string, unknown> | null {
    const entry = this.registry.get(pluginId);
    return entry?.config ?? null;
  }

  setPluginConfig(pluginId: string, config: Record<string, unknown>): void {
    const entry = this.registry.get(pluginId);
    if (entry) {
      entry.config = config;
      entry.updatedAt = new Date();
      this.saveRegistry();
    }
  }

  getPluginSessions(pluginId: string): string[] | null {
    const entry = this.registry.get(pluginId);
    return entry?.activeSessions ?? null;
  }

  setPluginSessions(pluginId: string, sessions: string[]): void {
    const entry = this.registry.get(pluginId);
    if (entry) {
      entry.activeSessions = sessions;
      entry.updatedAt = new Date();
      this.saveRegistry();
    }
  }

  getPluginSessionConfig(pluginId: string): Record<string, Record<string, unknown>> | null {
    const entry = this.registry.get(pluginId);
    return entry?.sessionConfig ?? null;
  }

  setPluginSessionConfig(pluginId: string, sessionConfig: Record<string, Record<string, unknown>>): void {
    const entry = this.registry.get(pluginId);
    if (entry) {
      entry.sessionConfig = sessionConfig;
      entry.updatedAt = new Date();
      this.saveRegistry();
    }
  }

  // ============================================================================
  // Plugin Data Storage (sandboxed per-plugin storage)
  // ============================================================================

  /**
   * Remove a plugin's entire data-storage directory (<dataDir>/plugins/<id>). Called on uninstall.
   * Containment-guarded exactly like the package-dir delete in the loader: an id that resolves
   * outside the storage root is refused, so only the named plugin's directory can ever be touched.
   * Best-effort — a removal failure is logged, never thrown, so the uninstall still completes.
   */
  deletePluginData(pluginId: string): void {
    const root = path.resolve(this.dataDir, 'plugins');
    const dir = path.resolve(root, pluginId);
    if (dir === root || !dir.startsWith(root + path.sep)) {
      this.logger.warn(`Refusing to delete plugin storage outside the storage root: ${pluginId}`, {
        pluginId,
        action: 'plugin_storage_delete_refused',
      });
      return;
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      this.logger.debug(`Deleted plugin storage: ${pluginId}`, { pluginId, action: 'plugin_storage_deleted' });
    } catch (error) {
      this.logger.warn(`Failed to delete plugin storage for ${pluginId}`, {
        pluginId,
        action: 'plugin_storage_delete_failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Reject a write that would push the plugin's storage past maxPluginStorageBytes. Only the encoded
   * `key-*.json` files count — they are the only files a plugin can create through this service (new
   * writes always use the encoded name), and when code and state share a directory the plugin's own
   * package files must not eat its quota. The file being overwritten is excluded from the current
   * usage so replacing a large key does not count its bytes twice.
   */
  private async assertStorageQuota(
    pluginDataDir: string,
    targetPath: string,
    incomingBytes: number,
    pluginId: string,
  ): Promise<void> {
    const entries = await fs.promises.readdir(pluginDataDir);
    const keyFiles: string[] = [];
    for (const entry of entries) {
      if (!entry.startsWith(ENCODED_KEY_PREFIX) || !entry.endsWith('.json')) continue;
      const full = path.join(pluginDataDir, entry);
      if (full === targetPath) continue;
      keyFiles.push(full);
    }

    let used = 0;
    for (let i = 0; i < keyFiles.length; i += QUOTA_STAT_BATCH_SIZE) {
      const batch = keyFiles.slice(i, i + QUOTA_STAT_BATCH_SIZE);
      const sizes = await Promise.all(
        batch.map(async full => {
          try {
            return (await fs.promises.stat(full)).size;
          } catch {
            /* vanished between readdir and stat; ignore */
            return 0;
          }
        }),
      );
      for (const size of sizes) used += size;
    }

    if (used + incomingBytes > this.maxPluginStorageBytes) {
      throw new Error(
        `Plugin ${pluginId} storage quota exceeded: this write would bring the plugin to ${
          used + incomingBytes
        } bytes (max ${this.maxPluginStorageBytes}). Delete unused keys or raise PLUGIN_STORAGE_MAX_BYTES.`,
      );
    }
  }

  createPluginStorage(pluginId: string): PluginStorage {
    const pluginDataDir = path.join(this.dataDir, 'plugins', pluginId);

    // Ensure directory exists. 0o700 (owner-only) because plugin storage holds the same class of
    // secret as the registry (OAuth/refresh tokens, webhook secrets a plugin persists) — mirror the
    // hardening saveRegistry already applies rather than inherit a group/other-readable umask default.
    if (!fs.existsSync(pluginDataDir)) {
      fs.mkdirSync(pluginDataDir, { recursive: true, mode: 0o700 });
    }

    const logger = this.logger;

    // Containment: validate the logical key, then encode it to a filesystem-safe filename. This keeps
    // JID-style keys (`group:sess-1:12345@g.us`) portable on Windows while still rejecting traversal.
    const resolveKeyPath = (key: string): string | null => {
      if (!isSafeStorageKey(key)) return null;
      const fileName = `${encodeStorageKey(key)}.json`;
      return isPathWithin(pluginDataDir, fileName) ? path.join(pluginDataDir, fileName) : null;
    };

    // Backward compatibility for pre-encoded storage files (`state.json`). Reads/deletes consult it,
    // but new writes always use the encoded filename above.
    const resolveLegacyKeyPath = (key: string): string | null => {
      if (!isSafeStorageKey(key)) return null;
      // These are package-owned files when package code and state share a directory. They must never
      // be treated as legacy plugin storage (or get/delete/set migration can read or remove code).
      if (key === 'manifest' || key === 'package') return null;
      const fileName = `${key}.json`;
      return isPathWithin(pluginDataDir, fileName) ? path.join(pluginDataDir, fileName) : null;
    };

    return {
      get: async <T = unknown>(key: string): Promise<T | null> => {
        const filePath = resolveKeyPath(key);
        if (!filePath) {
          logger.warn(`Refusing to read plugin data with an unsafe key: ${pluginId}/${key}`);
          return null;
        }
        try {
          const legacyPath = resolveLegacyKeyPath(key);
          const candidates = legacyPath && legacyPath !== filePath ? [filePath, legacyPath] : [filePath];
          for (const candidate of candidates) {
            try {
              const content = await fs.promises.readFile(candidate, 'utf-8');
              return JSON.parse(content) as T;
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
              throw err;
            }
          }
        } catch (error) {
          logger.error(`Failed to read plugin data: ${pluginId}/${key}`, String(error));
        }
        return null;
      },

      set: async <T = unknown>(key: string, value: T): Promise<void> => {
        const filePath = resolveKeyPath(key);
        if (!filePath) {
          throw new Error(`Unsafe plugin storage key: ${key}`);
        }
        try {
          const payload = JSON.stringify(value, null, 2);
          await this.assertStorageQuota(pluginDataDir, filePath, Buffer.byteLength(payload, 'utf8'), pluginId);
          // 0o600 (owner-only): a plugin-persisted secret must not land in a group/other-readable file.
          // The mode on the temp write carries through the rename; chmod is a backstop if the target
          // pre-existed (writeFile mode only applies on create). Mirrors saveRegistry's hardening.
          await atomicWriteFile(filePath, payload, { mode: 0o600 });
          await fs.promises.chmod(filePath, 0o600);
          // Keep any legacy file in place. Encoded-first reads and de-duplicated lists ensure it cannot
          // shadow this write, while avoiding an unlink outside the service-owned key-* namespace.
        } catch (error) {
          logger.error(`Failed to write plugin data: ${pluginId}/${key}`, String(error));
          throw new Error(error instanceof Error ? error.message : String(error), { cause: error });
        }
      },

      delete: async (key: string): Promise<void> => {
        const filePath = resolveKeyPath(key);
        if (!filePath) {
          throw new Error(`Unsafe plugin storage key: ${key}`);
        }
        try {
          const legacyPath = resolveLegacyKeyPath(key);
          const candidates = legacyPath && legacyPath !== filePath ? [filePath, legacyPath] : [filePath];
          for (const candidate of candidates) {
            try {
              await fs.promises.unlink(candidate);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
            }
          }
        } catch (error) {
          logger.error(`Failed to delete plugin data: ${pluginId}/${key}`, String(error));
          throw new Error(error instanceof Error ? error.message : String(error), { cause: error });
        }
      },

      list: async (prefix?: string): Promise<string[]> => {
        try {
          const files = await fs.promises.readdir(pluginDataDir);
          let keys = Array.from(
            new Set(
              files
                .filter(f => f.endsWith('.json'))
                .map(f => f.slice(0, -'.json'.length))
                .map(stem => decodeStorageFileName(stem) ?? stem),
            ),
          );

          if (prefix) {
            keys = keys.filter(k => k.startsWith(prefix));
          }

          return keys;
        } catch (error) {
          logger.error(`Failed to list plugin data: ${pluginId}`, String(error));
          return [];
        }
      },
    };
  }
}
