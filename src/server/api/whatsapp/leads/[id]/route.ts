import { NextRequest, NextResponse } from 'next/server';
import { getLeadDetail } from '@/lib/lead-profile-store';
import { requireValidLicense } from '@/lib/license/guard';
import { enforceFeatureEntitlement } from '@/lib/license/entitlements';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const lic = await requireValidLicense(req);
    if (!lic.valid) return lic.response;

    if (lic.status.plan !== 'lifetime-master') {
      const radarGate = enforceFeatureEntitlement('intent_radar');
      if (!radarGate.allowed) {
        return NextResponse.json(
          {
            success: false,
            code: radarGate.code || 'TRIAL_FEATURE_LOCKED',
            error:
              radarGate.error ||
              'Lead reply details and bulk retargeting are locked in Free Trial. Upgrade to unlock.',
            upgradeRequired: true,
          },
          { status: 403 }
        );
      }
    }

    const { id } = await context.params;
    const lead = await getLeadDetail(decodeURIComponent(id));
    if (!lead) {
      return NextResponse.json({ success: false, error: 'Lead not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true, lead });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to load lead detail' },
      { status: 500 }
    );
  }
}
