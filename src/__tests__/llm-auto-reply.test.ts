import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  encryptSecret,
  decryptSecret,
  maskSecret,
  clearVaultKeyCache,
} from '../lib/crypto-vault';
import { getHardwareId } from '../lib/license/hwid';
import { WhatsAppService } from '../services/whatsapp-service';
import {
  isWithinActiveHours,
  matchFaqRule,
  matchHandoverKeyword,
  WhatsAppAiAgent,
} from '../domain/whatsapp/ai-agent';
import {
  coalesceInboundMessage,
  clearDebouncerForTesting,
  markAiSent,
  isRecentlyAiSent,
} from '../services/message-debouncer';

describe('BYOK LLM Auto-Reply Optimization', () => {
  afterEach(() => {
    clearDebouncerForTesting();
    clearVaultKeyCache();
    WhatsAppService.clearOpenWaApiKeyCache();
  });

  it('encrypts with enc:v2:, decrypts, and masks API keys without exposing plaintext', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-vault-v2-'));
    const origDir = process.env.LICENSE_DATA_DIR;
    const origSecret = process.env.LLM_VAULT_SECRET;
    try {
      process.env.LICENSE_DATA_DIR = tmpDir;
      delete process.env.LLM_VAULT_SECRET;
      clearVaultKeyCache();

      const raw = 'sk-proj-abc123456789xyz9988';
      const encrypted1 = encryptSecret(raw);
      const encrypted2 = encryptSecret(raw);

      expect(encrypted1).toMatch(/^enc:v2:[0-9a-f]{32}:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
      expect(encrypted1).not.toContain(raw);
      // Per-secret salt and IV produce distinct ciphertexts for identical plaintext
      expect(encrypted1).not.toBe(encrypted2);
      expect(decryptSecret(encrypted1)).toBe(raw);
      expect(decryptSecret(encrypted2)).toBe(raw);
      expect(maskSecret(encrypted1)).toBe('sk-pro••••••9988');

      // Tampering with salt or ciphertext must fail authentication
      const parts = encrypted1.slice('enc:v2:'.length).split(':');
      const tampered = `enc:v2:${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -2)}00`;
      expect(decryptSecret(tampered)).toBe('');

      // Persisted .vault-key should be created with 0600 permissions on POSIX
      const keyFile = path.join(tmpDir, '.vault-key');
      expect(fs.existsSync(keyFile)).toBe(true);
      if (process.platform !== 'win32') {
        expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600);
      }
    } finally {
      if (origDir === undefined) delete process.env.LICENSE_DATA_DIR;
      else process.env.LICENSE_DATA_DIR = origDir;
      if (origSecret === undefined) delete process.env.LLM_VAULT_SECRET;
      else process.env.LLM_VAULT_SECRET = origSecret;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed when LICENSE_DATA_DIR is unwritable and LLM_VAULT_SECRET is unset', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-vault-failclosed-'));
    const blockingFile = path.join(tmpDir, 'not-a-directory');
    fs.writeFileSync(blockingFile, 'blocker', 'utf8');

    const origDir = process.env.LICENSE_DATA_DIR;
    const origSecret = process.env.LLM_VAULT_SECRET;
    try {
      process.env.LICENSE_DATA_DIR = blockingFile;
      delete process.env.LLM_VAULT_SECRET;
      clearVaultKeyCache();

      expect(() => encryptSecret('MARKER_SECRET_VALUE')).toThrow(
        /Failed to load or persist vault key/i
      );
    } finally {
      if (origDir === undefined) delete process.env.LICENSE_DATA_DIR;
      else process.env.LICENSE_DATA_DIR = origDir;
      if (origSecret === undefined) delete process.env.LLM_VAULT_SECRET;
      else process.env.LLM_VAULT_SECRET = origSecret;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves backward-compatible enc:v1: decryption and upgrades to enc:v2: on re-encrypt', () => {
    const origSecret = process.env.LLM_VAULT_SECRET;
    try {
      const vaultSecret = 'test-high-entropy-vault-secret-0123456789abcdef';
      process.env.LLM_VAULT_SECRET = vaultSecret;
      clearVaultKeyCache();

      const raw = 'sk-legacy-v1-secret-998877';
      const hwid = getHardwareId();
      const v1Key = crypto.createHash('sha256').update(`${hwid}:${vaultSecret}`).digest();
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', v1Key, iv);
      const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      const v1Record = `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;

      expect(decryptSecret(v1Record)).toBe(raw);
      const upgraded = encryptSecret(v1Record);
      expect(upgraded).toMatch(/^enc:v2:/);
      expect(decryptSecret(upgraded)).toBe(raw);
    } finally {
      if (origSecret === undefined) delete process.env.LLM_VAULT_SECRET;
      else process.env.LLM_VAULT_SECRET = origSecret;
    }
  });

  it('rejects unprovisioned OpenWA API key without falling back to a hardcoded default', () => {
    const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-openwa-empty-'));
    const origCwd = process.cwd();
    const origOpenwa = process.env.OPENWA_API_KEY;
    const origMaster = process.env.API_MASTER_KEY;
    const origAppData = process.env.APPDATA;
    try {
      delete process.env.OPENWA_API_KEY;
      delete process.env.API_MASTER_KEY;
      delete process.env.APPDATA;
      process.chdir(emptyCwd);
      WhatsAppService.clearOpenWaApiKeyCache();
      const origExistsSync = fs.existsSync;
      const existsSpy = jest.spyOn(fs, 'existsSync').mockImplementation((p) => {
        if (String(p).endsWith('.api-key')) return false;
        return origExistsSync(p);
      });

      const resolved = WhatsAppService.getOpenWaApiKey();
      expect(resolved).toBe('');
      expect(resolved).not.toBe('whats-flow-default-master-key');
      expect(() => WhatsAppService.getHeaders()).toThrow(/OpenWA API key is not configured/i);
      existsSpy.mockRestore();
    } finally {
      process.chdir(origCwd);
      if (origOpenwa === undefined) delete process.env.OPENWA_API_KEY;
      else process.env.OPENWA_API_KEY = origOpenwa;
      if (origMaster === undefined) delete process.env.API_MASTER_KEY;
      else process.env.API_MASTER_KEY = origMaster;
      if (origAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = origAppData;
      WhatsAppService.clearOpenWaApiKeyCache();
      fs.rmSync(emptyCwd, { recursive: true, force: true });
    }
  });

  it('handles legacy plaintext keys transparently in decryptSecret', () => {
    expect(decryptSecret('AIzaSyLegacyPlainKey123')).toBe('AIzaSyLegacyPlainKey123');
  });

  it('matches zero-token FAQ rules case-insensitively', async () => {
    const faqJson = JSON.stringify([
      { id: '1', keywords: ['address', 'location', 'العنوان'], reply: 'Our office is in Maadi, Cairo.', enabled: true },
    ]);
    expect(matchFaqRule('Where is your LOCATION?', faqJson)?.reply).toBe('Our office is in Maadi, Cairo.');

    const sim = await WhatsAppAiAgent.simulateReply('ممكن اعرف العنوان؟', [], {
      faqRulesJson: faqJson,
      activeHoursEnabled: false,
      llmApiKey: '',
    });
    expect(sim.source).toBe('faq');
    expect(sim.tokensUsed).toBe(0);
    expect(sim.response).toBe('Our office is in Maadi, Cairo.');
  });

  it('triggers zero-token human handover on configured keywords', async () => {
    expect(matchHandoverKeyword('I want to talk to a human agent', 'agent,human,موظف')).toBe(true);
    const sim = await WhatsAppAiAgent.simulateReply('عايز اكلم موظف خدمة العملاء', [], {
      handoverKeywords: 'agent,human,موظف',
      activeHoursEnabled: false,
      llmApiKey: '',
    });
    expect(sim.action).toBe('HUMAN_TAKEOVER');
    expect(sim.tokensUsed).toBe(0);
  });

  it('validates active hours including overnight windows', () => {
    const noon = new Date('2026-12-04T12:00:00');
    const midnight = new Date('2026-12-04T23:30:00');
    expect(isWithinActiveHours('09:00', '22:00', noon)).toBe(true);
    expect(isWithinActiveHours('09:00', '22:00', midnight)).toBe(false);
    expect(isWithinActiveHours('20:00', '04:00', midnight)).toBe(true);
  });

  it('coalesces rapid multi-message bursts into one turn', async () => {
    const p1 = coalesceInboundMessage('chat-1', 'Hi', 40);
    const p2 = coalesceInboundMessage('chat-1', 'How much is plan A?', 40);
    const p3 = coalesceInboundMessage('chat-1', 'And delivery time?', 40);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toBeNull();
    expect(r2).toBeNull();
    expect(r3).toBe('Hi\nHow much is plan A?\nAnd delivery time?');
  });

  it('distinguishes AI-sent outbound echoes from manual owner messages', () => {
    markAiSent('201001234567', 'Hello! Here are our prices.');
    expect(isRecentlyAiSent('201001234567@c.us', 'Hello! Here are our prices.')).toBe(true);
    expect(isRecentlyAiSent('201001234567@c.us', 'Hey, Mohammed here, calling you now')).toBe(false);
  });
});
