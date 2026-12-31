import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { NextResponse } from 'next/server';
import { getLocalLicenseStatus } from '@/lib/license/license-verifier';
import { sanitizeExternalUrl } from '@/lib/safe-url';

export const dynamic = 'force-dynamic';

function compareSemver(a: string, b: string): number {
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

function getCurrentAppVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    const pkgPath = path.join(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg?.version) return String(pkg.version);
    }
  } catch { /* ignore */ }
  return '1.1.0';
}

export async function GET() {
  const currentVersion = getCurrentAppVersion();
  const status = getLocalLicenseStatus();
  const serverUrl = status.serverUrl.replace(/\/+$/, '');

  let manifest = status.update || null;
  try {
    const res = await axios.get(`${serverUrl}/api/updates/latest`, {
      params: { currentVersion },
      timeout: 5000,
      validateStatus: () => true,
    });
    if (res.status === 200 && res.data?.latestVersion) {
      manifest = res.data;
    }
  } catch {
    // Offline fallback to cached manifest from lease verification
  }

  const latestVersion = String(manifest?.latestVersion || currentVersion);
  const minRequiredVersion = String(manifest?.minRequiredVersion || '1.0.0');
  const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
  const forceUpdate = compareSemver(minRequiredVersion, currentVersion) > 0;

  const safeDownloadUrl = sanitizeExternalUrl(manifest?.downloadUrl, {
    allowLocalHttp: process.env.NODE_ENV !== 'production',
  });

  return NextResponse.json({
    success: true,
    currentVersion,
    latestVersion,
    minRequiredVersion,
    updateAvailable,
    forceUpdate,
    downloadUrl: safeDownloadUrl,
    sha256: manifest?.sha256 || '',
    releaseNotes: manifest?.releaseNotes || '',
  });
}
