import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getHardwareId } from './license/hwid';
import { getLicenseDataDir } from './license/license-verifier';

const VAULT_V1_PREFIX = 'enc:v1:';
const VAULT_V2_PREFIX = 'enc:v2:';
const SAFE_STORAGE_PREFIX = 'safeStorage:';
const VAULT_V2_DOMAIN = 'whats-flow:crypto-vault:v2:aes-256-gcm';
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const V2_SALT_BYTES = 16;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

interface ElectronSafeStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

let cachedVaultSecret: { scope: string; value: string } | null = null;
let cachedV1Key: { scope: string; value: Buffer } | null = null;

export function clearVaultKeyCache(): void {
  cachedVaultSecret = null;
  cachedV1Key = null;
}

function getCacheScope(): string {
  const envSecret = process.env.LLM_VAULT_SECRET?.trim() || '';
  return envSecret ? `env:${envSecret}` : `dir:${getLicenseDataDir()}`;
}

function getElectronSafeStorage(): ElectronSafeStorage | null {
  if (!process.versions?.electron) return null;
  try {
    // Indirection prevents esbuild from attempting to statically bundle `electron`.
    const electronModuleName = 'electron';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronMod = require(electronModuleName);
    const safeStorage = electronMod?.safeStorage as ElectronSafeStorage | undefined;
    if (
      safeStorage &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable()
    ) {
      return safeStorage;
    }
  } catch {
    // Not running inside Electron main process
  }
  return null;
}

function writeVaultKeyAtomically(dir: string, keyFile: string, content: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpFile = path.join(
    dir,
    `.vault-key.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  try {
    fs.writeFileSync(tmpFile, content, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(tmpFile, 0o600);
    } catch {
      // Best-effort on platforms that ignore POSIX file modes (e.g., Windows)
    }
    fs.renameSync(tmpFile, keyFile);
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // Ignore temp file cleanup failure
    }
    throw err;
  }
}

function getOrCreateVaultSecret(): string {
  const envSecret = process.env.LLM_VAULT_SECRET?.trim();
  if (envSecret) {
    return envSecret;
  }

  const scope = getCacheScope();
  if (cachedVaultSecret && cachedVaultSecret.scope === scope) {
    return cachedVaultSecret.value;
  }

  const dir = getLicenseDataDir();
  const keyFile = path.join(dir, '.vault-key');
  const safeStorage = getElectronSafeStorage();

  try {
    if (fs.existsSync(keyFile)) {
      const existing = fs.readFileSync(keyFile, 'utf8').trim();
      if (existing.startsWith(SAFE_STORAGE_PREFIX)) {
        if (!safeStorage) {
          throw new Error(
            'Vault key is protected by Electron safeStorage, which is unavailable in the current runtime.'
          );
        }
        const decrypted = safeStorage
          .decryptString(Buffer.from(existing.slice(SAFE_STORAGE_PREFIX.length), 'base64'))
          .trim();
        if (decrypted.length >= 32) {
          cachedVaultSecret = { scope, value: decrypted };
          return decrypted;
        }
      } else if (existing.length >= 32) {
        cachedVaultSecret = { scope, value: existing };
        return existing;
      }
    }

    const generated = crypto.randomBytes(32).toString('hex');
    const serialized = safeStorage
      ? `${SAFE_STORAGE_PREFIX}${safeStorage.encryptString(generated).toString('base64')}`
      : generated;
    writeVaultKeyAtomically(dir, keyFile, serialized);
    cachedVaultSecret = { scope, value: generated };
    return generated;
  } catch (err: any) {
    throw new Error(
      `Failed to load or persist vault key at "${keyFile}": ${err?.message || String(err)}. Ensure LICENSE_DATA_DIR is writable or set LLM_VAULT_SECRET.`
    );
  }
}

function deriveV1Key(): Buffer {
  const scope = getCacheScope();
  if (cachedV1Key && cachedV1Key.scope === scope) {
    return cachedV1Key.value;
  }
  const hwid = getHardwareId();
  const secret = getOrCreateVaultSecret();
  const key = crypto.createHash('sha256').update(`${hwid}:${secret}`).digest();
  cachedV1Key = { scope, value: key };
  return key;
}

function deriveV2Key(salt: Buffer): Buffer {
  const hwid = getHardwareId();
  const secret = getOrCreateVaultSecret();
  const domainSalt = Buffer.concat([Buffer.from(`${VAULT_V2_DOMAIN}:`, 'utf8'), salt]);
  return crypto.scryptSync(`${hwid}:${secret}`, domainSalt, 32, SCRYPT_PARAMS);
}

export function encryptSecret(plaintext: string): string {
  const clean = (plaintext || '').trim();
  if (!clean) return '';
  if (clean.startsWith(VAULT_V2_PREFIX)) return clean;

  let valueToEncrypt = clean;
  if (clean.startsWith(VAULT_V1_PREFIX)) {
    const decrypted = decryptSecret(clean);
    if (!decrypted) {
      throw new Error('Failed to decrypt legacy enc:v1: secret before re-encrypting to enc:v2:.');
    }
    valueToEncrypt = decrypted;
  }

  const salt = crypto.randomBytes(V2_SALT_BYTES);
  const key = deriveV2Key(salt);
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(VAULT_V2_DOMAIN, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(valueToEncrypt, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_V2_PREFIX}${salt.toString('hex')}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(stored: string | null | undefined): string {
  const clean = (stored || '').trim();
  if (!clean) return '';

  if (clean.startsWith(VAULT_V2_PREFIX)) {
    try {
      const rest = clean.slice(VAULT_V2_PREFIX.length);
      const parts = rest.split(':');
      if (parts.length !== 4) return '';
      const [saltHex, ivHex, tagHex, dataHex] = parts;
      if (!saltHex || !ivHex || !tagHex || !dataHex) return '';

      const salt = Buffer.from(saltHex, 'hex');
      const iv = Buffer.from(ivHex, 'hex');
      const tag = Buffer.from(tagHex, 'hex');
      const data = Buffer.from(dataHex, 'hex');
      if (salt.length !== V2_SALT_BYTES || iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
        return '';
      }

      const key = deriveV2Key(salt);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(VAULT_V2_DOMAIN, 'utf8'));
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      return '';
    }
  }

  if (clean.startsWith(VAULT_V1_PREFIX)) {
    try {
      const rest = clean.slice(VAULT_V1_PREFIX.length);
      const [ivHex, tagHex, dataHex] = rest.split(':');
      if (!ivHex || !tagHex || !dataHex) return '';
      const key = deriveV1Key();
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataHex, 'hex')),
        decipher.final(),
      ]);
      return decrypted.toString('utf8');
    } catch {
      return '';
    }
  }

  // Legacy plaintext key already in SQLite
  return clean;
}

export function maskSecret(storedOrPlain: string | null | undefined): string {
  const plain = decryptSecret(storedOrPlain);
  if (!plain) return '';
  if (plain.length <= 8) return '••••••••';
  return `${plain.slice(0, 6)}••••••${plain.slice(-4)}`;
}

export function isMaskedPlaceholder(value: string | null | undefined): boolean {
  return Boolean(value && value.includes('••••'));
}
