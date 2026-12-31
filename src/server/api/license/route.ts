import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  activateLicenseOnline,
  buildCheckoutUrl,
  deactivateLicenseOnline,
  getLocalLicenseStatus,
  refreshLicenseOnline,
  startTrialOnline,
} from '@/lib/license/license-verifier';
import { getDailyUsageSnapshot, syncLicenseAndUsageWithServer } from '@/lib/license/entitlements';
import { TERMS_VERSION } from '@/lib/terms';

export const dynamic = 'force-dynamic';

async function getSettingMeta() {
  try {
    const s = await prisma.systemSetting.findUnique({
      where: { id: 'default' },
      select: { termsAcceptedVersion: true, termsAcceptedAt: true, uiTheme: true },
    });
    return {
      termsAcceptedVersion: s?.termsAcceptedVersion || '',
      termsAcceptedAt: s?.termsAcceptedAt ? s.termsAcceptedAt.toISOString() : null,
      uiTheme: s?.uiTheme === 'dark' ? 'dark' : 'light',
    };
  } catch {
    return { termsAcceptedVersion: '', termsAcceptedAt: null, uiTheme: 'light' as const };
  }
}

export async function GET(req: NextRequest) {
  const forceSync = req?.nextUrl?.searchParams?.get('sync') === '1';
  let status = getLocalLicenseStatus();
  if (
    !status.valid &&
    (status.code === 'LEASE_EXPIRED' || status.code === 'NO_LEASE' || (forceSync && status.code === 'EXPIRED'))
  ) {
    status = await refreshLicenseOnline();
  }
  if (status.valid) {
    const syncRes = await syncLicenseAndUsageWithServer({ force: forceSync });
    if (syncRes.synced) {
      status = syncRes.status;
    }
  }
  const [usage, meta] = await Promise.all([getDailyUsageSnapshot(), getSettingMeta()]);
  const needsTermsAcceptance = Boolean(status.valid && meta.termsAcceptedVersion !== TERMS_VERSION);

  return NextResponse.json({
    success: status.valid,
    ...status,
    daysRemaining: usage.daysRemaining ?? status.daysRemaining ?? 0,
    usage,
    termsAcceptedVersion: meta.termsAcceptedVersion,
    termsAcceptedAt: meta.termsAcceptedAt,
    requiredTermsVersion: TERMS_VERSION,
    needsTermsAcceptance,
    uiTheme: meta.uiTheme,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || 'activate');

    if (action === 'activate') {
      if (body.termsAccepted !== true) {
        return NextResponse.json(
          {
            success: false,
            code: 'TERMS_REQUIRED',
            error: 'Please accept the Terms & Conditions and Privacy Policy before activating.',
          },
          { status: 400 }
        );
      }

      const status = await activateLicenseOnline(
        String(body.licenseKey || ''),
        body.serverUrl,
        TERMS_VERSION
      );

      if (status.valid) {
        await prisma.systemSetting.upsert({
          where: { id: 'default' },
          update: { termsAcceptedVersion: TERMS_VERSION, termsAcceptedAt: new Date() },
          create: { id: 'default', termsAcceptedVersion: TERMS_VERSION, termsAcceptedAt: new Date() },
        });
        await syncLicenseAndUsageWithServer({ force: true });
      }

      const [usage, meta] = await Promise.all([getDailyUsageSnapshot(), getSettingMeta()]);
      const httpStatus = status.valid
        ? 200
        : status.code === 'INVALID_SERVER_URL' || status.code === 'BAD_REQUEST'
        ? 400
        : 403;
      return NextResponse.json(
        {
          success: status.valid,
          ...status,
          usage,
          ...meta,
          requiredTermsVersion: TERMS_VERSION,
          needsTermsAcceptance: Boolean(status.valid && meta.termsAcceptedVersion !== TERMS_VERSION),
        },
        { status: httpStatus }
      );
    }

    if (action === 'start-trial') {
      if (body.termsAccepted !== true) {
        return NextResponse.json(
          {
            success: false,
            code: 'TERMS_REQUIRED',
            error: 'Please accept the Terms & Conditions and Privacy Policy before starting your trial.',
          },
          { status: 400 }
        );
      }

      const status = await startTrialOnline(
        {
          customerName: String(body.customerName || '').trim().slice(0, 120),
          customerPhone: String(body.customerPhone || '').trim().slice(0, 32),
          customerEmail: String(body.customerEmail || '').trim().slice(0, 160),
        },
        TERMS_VERSION
      );

      if (status.valid) {
        await prisma.systemSetting.upsert({
          where: { id: 'default' },
          update: { termsAcceptedVersion: TERMS_VERSION, termsAcceptedAt: new Date() },
          create: { id: 'default', termsAcceptedVersion: TERMS_VERSION, termsAcceptedAt: new Date() },
        });
        await syncLicenseAndUsageWithServer({ force: true });
      }

      const [usage, meta] = await Promise.all([getDailyUsageSnapshot(), getSettingMeta()]);
      return NextResponse.json(
        {
          success: status.valid,
          ...status,
          usage,
          ...meta,
          requiredTermsVersion: TERMS_VERSION,
          needsTermsAcceptance: Boolean(status.valid && meta.termsAcceptedVersion !== TERMS_VERSION),
        },
        { status: status.valid ? 200 : 403 }
      );
    }

    if (action === 'checkout-url') {
      const url = buildCheckoutUrl({
        renew: Boolean(body.renew),
        plan: body.plan ? String(body.plan).trim().slice(0, 64) : undefined,
      });
      if (!url) {
        return NextResponse.json(
          { success: false, error: 'Invalid license server URL' },
          { status: 400 }
        );
      }
      return NextResponse.json({ success: true, url });
    }

    if (action === 'accept-terms') {
      if (body.termsAccepted !== true) {
        return NextResponse.json(
          { success: false, error: 'You must agree to the Terms & Conditions.' },
          { status: 400 }
        );
      }
      const now = new Date();
      await prisma.systemSetting.upsert({
        where: { id: 'default' },
        update: { termsAcceptedVersion: TERMS_VERSION, termsAcceptedAt: now },
        create: { id: 'default', termsAcceptedVersion: TERMS_VERSION, termsAcceptedAt: now },
      });
      return NextResponse.json({
        success: true,
        termsAcceptedVersion: TERMS_VERSION,
        termsAcceptedAt: now.toISOString(),
        needsTermsAcceptance: false,
      });
    }

    if (action === 'set-theme') {
      const uiTheme = body.theme === 'dark' ? 'dark' : 'light';
      await prisma.systemSetting.upsert({
        where: { id: 'default' },
        update: { uiTheme },
        create: { id: 'default', uiTheme },
      });
      return NextResponse.json({ success: true, uiTheme });
    }

    if (action === 'refresh') {
      const syncRes = await syncLicenseAndUsageWithServer({ force: true });
      let status = syncRes.synced ? syncRes.status : await refreshLicenseOnline();
      const [usage, meta] = await Promise.all([getDailyUsageSnapshot(), getSettingMeta()]);
      return NextResponse.json(
        {
          success: status.valid,
          ...status,
          daysRemaining: usage.daysRemaining ?? status.daysRemaining ?? 0,
          usage,
          ...meta,
          requiredTermsVersion: TERMS_VERSION,
          needsTermsAcceptance: Boolean(status.valid && meta.termsAcceptedVersion !== TERMS_VERSION),
        },
        { status: status.valid ? 200 : 403 }
      );
    }

    if (action === 'deactivate') {
      const status = await deactivateLicenseOnline();
      const [usage, meta] = await Promise.all([getDailyUsageSnapshot(), getSettingMeta()]);
      return NextResponse.json({ success: true, ...status, usage, ...meta, requiredTermsVersion: TERMS_VERSION });
    }

    return NextResponse.json({ success: false, error: 'Unsupported license action' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'License operation failed' },
      { status: 500 }
    );
  }
}
