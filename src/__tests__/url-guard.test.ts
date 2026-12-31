import axios from 'axios';
import { sanitizeExternalUrl, isSafeExternalUrl as isSafeAppExternalUrl } from '@/lib/safe-url';
import * as licenseVerifier from '@/lib/license/license-verifier';
import { GET as getUpdates } from '@/server/api/updates/route';

const {
  isSafeExternalUrl,
  parseSafeExternalUrl,
  isAllowedNavigationUrl,
} = require('../../electron/url-guard');

describe('Electron URL guard (electron/url-guard.js)', () => {
  describe('isSafeExternalUrl / parseSafeExternalUrl', () => {
    it('allows legitimate https URLs', () => {
      expect(isSafeExternalUrl('https://wa.me/1234567890')).toBe(true);
      expect(
        isSafeExternalUrl('https://github.com/Mohammed-gamil/whats-flow/releases/download/v2.1.0/Setup.exe')
      ).toBe(true);
      const parsed = parseSafeExternalUrl('  https://example.com/checkout?plan=pro  ');
      expect(parsed).not.toBeNull();
      expect(parsed.toString()).toBe('https://example.com/checkout?plan=pro');
    });

    it('restricts http URLs to loopback origins and allowedHttpOrigins when provided', () => {
      expect(isSafeExternalUrl('http://127.0.0.1:3000/dashboard')).toBe(true);
      expect(isSafeExternalUrl('http://localhost:5173/')).toBe(true);
      expect(isSafeExternalUrl('http://example.com/phishing')).toBe(false);
      expect(isSafeExternalUrl('http://127.0.0.1:3000/', { allowLoopbackHttp: false })).toBe(false);

      const opts = { allowedHttpOrigins: ['http://127.0.0.1:5173', 'http://127.0.0.1:3000'] };
      expect(isSafeExternalUrl('http://127.0.0.1:3000/settings', opts)).toBe(true);
      expect(isSafeExternalUrl('http://127.0.0.1:5173/', opts)).toBe(true);
      expect(isSafeExternalUrl('http://127.0.0.1:9999/foreign-origin', opts)).toBe(false);
    });

    it('blocks dangerous schemes and malformed or empty URLs without throwing', () => {
      const blocked = [
        'marker-scheme://example/marker',
        'file:///etc/passwd',
        'file:///C:/Windows/System32/calc.exe',
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        'smb://attacker/share/payload.exe',
        '',
        '   ',
        'not-a-valid-url',
        '://missing-scheme',
        null,
        undefined,
        12345,
      ];

      for (const candidate of blocked) {
        expect(() => isSafeExternalUrl(candidate)).not.toThrow();
        expect(isSafeExternalUrl(candidate)).toBe(false);
        expect(parseSafeExternalUrl(candidate)).toBeNull();
      }
    });
  });

  describe('isAllowedNavigationUrl', () => {
    const allowedOrigin = 'http://127.0.0.1:5173';

    it('allows same-origin navigation', () => {
      expect(isAllowedNavigationUrl('http://127.0.0.1:5173/', allowedOrigin)).toBe(true);
      expect(isAllowedNavigationUrl('http://127.0.0.1:5173/campaigns?tab=active', allowedOrigin)).toBe(true);
    });

    it('blocks cross-origin and non-http(s) navigations', () => {
      const blocked = [
        'http://127.0.0.1:9999/foreign-origin',
        'http://localhost:5173/',
        'https://127.0.0.1:5173/',
        'https://evil.example.com/',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'marker-scheme://example/marker',
        'about:blank',
        '',
        'not a url',
        null,
        undefined,
      ];

      for (const target of blocked) {
        expect(() => isAllowedNavigationUrl(target, allowedOrigin)).not.toThrow();
        expect(isAllowedNavigationUrl(target, allowedOrigin)).toBe(false);
      }

      // Guard against null-origin bypasses
      expect(isAllowedNavigationUrl('file:///etc/passwd', 'null')).toBe(false);
      expect(isAllowedNavigationUrl('data:text/html,hi', 'null')).toBe(false);
    });
  });
});

describe('Shared safe-url helper (src/lib/safe-url.ts)', () => {
  it('allows https and optional loopback http while blocking unsafe schemes', () => {
    expect(sanitizeExternalUrl('https://wa.me/15551234567')).toBe('https://wa.me/15551234567');
    expect(sanitizeExternalUrl('http://127.0.0.1:3000/checkout', { allowLocalHttp: true })).toBe(
      'http://127.0.0.1:3000/checkout'
    );
    expect(sanitizeExternalUrl('http://127.0.0.1:3000/checkout', { allowLocalHttp: false })).toBe('');
    expect(sanitizeExternalUrl('http://example.com/download.exe', { allowLocalHttp: true })).toBe('');
    expect(isSafeAppExternalUrl('marker-scheme://example/marker', { allowLocalHttp: true })).toBe(false);
    expect(isSafeAppExternalUrl('file:///etc/passwd', { allowLocalHttp: true })).toBe(false);
    expect(isSafeAppExternalUrl('javascript:alert(1)', { allowLocalHttp: true })).toBe(false);
    expect(isSafeAppExternalUrl('not-a-url', { allowLocalHttp: true })).toBe(false);
  });
});

describe('Server boundary URL validation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('strips disallowed downloadUrl schemes in /api/updates', async () => {
    jest.spyOn(licenseVerifier, 'getLocalLicenseStatus').mockReturnValue({
      valid: true,
      code: 'ACTIVE',
      hwid: 'HW-TEST',
      serverUrl: 'https://license.example.com',
      update: null,
    } as any);

    jest.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: {
        latestVersion: '9.9.9',
        minRequiredVersion: '1.0.0',
        downloadUrl: 'marker-scheme://example/marker',
        sha256: 'abc',
        releaseNotes: 'test',
      },
    } as any);

    const res = await getUpdates();
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.downloadUrl).toBe('');
  });

  it('preserves valid https downloadUrl in /api/updates', async () => {
    jest.spyOn(licenseVerifier, 'getLocalLicenseStatus').mockReturnValue({
      valid: true,
      code: 'ACTIVE',
      hwid: 'HW-TEST',
      serverUrl: 'https://license.example.com',
      update: null,
    } as any);

    const validUrl = 'https://github.com/Mohammed-gamil/whats-flow/releases/download/v9.9.9/Setup.exe';
    jest.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: {
        latestVersion: '9.9.9',
        minRequiredVersion: '1.0.0',
        downloadUrl: validUrl,
        sha256: 'abc',
        releaseNotes: 'test',
      },
    } as any);

    const res = await getUpdates();
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.downloadUrl).toBe(validUrl);
  });

  it('always returns a safe https/local checkout URL from buildCheckoutUrl', () => {
    const url = licenseVerifier.buildCheckoutUrl({ renew: true, plan: 'pro' });
    expect(url).not.toBe('');
    expect(isSafeAppExternalUrl(url, { allowLocalHttp: true })).toBe(true);
    expect(url).toContain('/checkout?');
  });
});
