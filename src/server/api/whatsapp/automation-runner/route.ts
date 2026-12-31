import { NextRequest, NextResponse } from 'next/server';
import { CsvAutomationRunner } from '@/services/csv-automation-runner';
import { requireValidLicense } from '@/lib/license/guard';
import { DelaySettings } from '@/types/automation';
import { escapeCsvCell } from '@/lib/csv-utils';

export const dynamic = 'force-dynamic';

function buildMergedDelaySettings(body: any): DelaySettings | undefined {
  const base = body.delaySettings && typeof body.delaySettings === 'object' ? { ...body.delaySettings } : {};
  const minDelay = body.minDelaySeconds ?? body.minDelay ?? base.minDelaySeconds;
  const maxDelay = body.maxDelaySeconds ?? body.maxDelay ?? base.maxDelaySeconds;
  const batchPauseEvery = body.batchPauseEvery ?? base.batchPauseEvery;
  const batchPauseMinutes = body.batchPauseMinutes ?? base.batchPauseMinutes;

  const hasOverrides =
    Object.keys(base).length > 0 ||
    minDelay !== undefined ||
    maxDelay !== undefined ||
    batchPauseEvery !== undefined ||
    batchPauseMinutes !== undefined;

  if (!hasOverrides) return undefined;

  return {
    delaySeconds: Number(base.delaySeconds ?? minDelay ?? 30),
    delayMinutes: base.delayMinutes !== undefined ? Number(base.delayMinutes) : undefined,
    customSeconds: base.customSeconds !== undefined ? Number(base.customSeconds) : undefined,
    minDelaySeconds: minDelay !== undefined ? Number(minDelay) : undefined,
    maxDelaySeconds: maxDelay !== undefined ? Number(maxDelay) : undefined,
    batchPauseEvery: batchPauseEvery !== undefined ? Number(batchPauseEvery) : undefined,
    batchPauseMinutes: batchPauseMinutes !== undefined ? Number(batchPauseMinutes) : undefined,
  };
}

export async function GET(req: NextRequest) {
  try {
    const runner = CsvAutomationRunner.getInstance();
    const data = await runner.getState();
    const savedCampaigns = await runner.listSavedCampaigns();

    const format = (req.nextUrl.searchParams.get('format') || 'json').toLowerCase();
    if (format === 'csv') {
      const header = 'recipient,status,session,variation,sentAt,messageId,errorCode,error,messagePreview';
      const rows = (data.state.queue || []).map((item) =>
        [
          escapeCsvCell(item.recipientContact),
          escapeCsvCell(item.status),
          escapeCsvCell(item.sessionLabel || item.sessionId || ''),
          escapeCsvCell(item.assignedVariation?.title || ''),
          escapeCsvCell(item.sentAt || ''),
          escapeCsvCell(item.messageId || ''),
          escapeCsvCell(item.errorCode || ''),
          escapeCsvCell(item.error || ''),
          escapeCsvCell((item.resolvedMessage || '').slice(0, 160)),
        ].join(',')
      );
      const csv = [header, ...rows].join('\r\n');
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="campaign-delivery-report.csv"',
        },
      });
    }

    return NextResponse.json({ success: true, ...data, savedCampaigns });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch automation state' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const lic = await requireValidLicense();
    if (!lic.valid) return lic.response;

    const body = await req.json().catch(() => ({}));
    const {
      action,
      queue,
      defaultCountryCode,
      simulateTyping,
      recipientId,
      sessionId,
      sessionIds,
      scheduledAt,
      campaignName,
      savedId,
      name,
    } = body;

    const mergedDelaySettings = buildMergedDelaySettings(body);
    const runner = CsvAutomationRunner.getInstance();

    if (action === 'start') {
      if (!Array.isArray(queue) || queue.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Queue items array is required to start automation.' },
          { status: 400 }
        );
      }
      const state = await runner.start(
        queue,
        mergedDelaySettings,
        defaultCountryCode || '20',
        simulateTyping !== false,
        {
          sessionId: sessionId ? String(sessionId).trim() : undefined,
          sessionIds: Array.isArray(sessionIds)
            ? sessionIds.map((s: any) => String(s).trim()).filter(Boolean)
            : undefined,
          scheduledAt: scheduledAt ? String(scheduledAt).trim() : undefined,
          campaignName: campaignName ? String(campaignName).trim() : undefined,
        }
      );
      const savedCampaigns = await runner.listSavedCampaigns();
      return NextResponse.json({ success: true, state, savedCampaigns });
    }

    if (action === 'save-campaign') {
      const saved = await runner.saveCurrentCampaign(name ? String(name).trim() : undefined);
      const data = await runner.getState();
      const savedCampaigns = await runner.listSavedCampaigns();
      return NextResponse.json({ success: Boolean(saved), saved, ...data, savedCampaigns });
    }

    if (action === 'restore-campaign' && savedId) {
      const state = await runner.restoreSavedCampaign(String(savedId));
      const savedCampaigns = await runner.listSavedCampaigns();
      return NextResponse.json({ success: true, state, savedCampaigns });
    }

    if (action === 'delete-campaign' && savedId) {
      const deleted = await runner.deleteSavedCampaign(String(savedId));
      const savedCampaigns = await runner.listSavedCampaigns();
      return NextResponse.json({ success: deleted, savedCampaigns });
    }

    if (action === 'pause') {
      const state = await runner.pause();
      return NextResponse.json({ success: true, state });
    }

    if (action === 'resume') {
      const state = await runner.resume();
      return NextResponse.json({ success: true, state });
    }

    if (action === 'stop') {
      const state = await runner.stop();
      return NextResponse.json({ success: true, state });
    }

    if (action === 'retry-failed') {
      const state = await runner.retryFailed(mergedDelaySettings);
      return NextResponse.json({ success: true, state });
    }

    if (action === 'retry-single' && recipientId) {
      const res = await runner.retrySingle(recipientId);
      return NextResponse.json({ success: res.success, state: res.state, error: res.error });
    }

    if (action === 'sync') {
      const data = await runner.getState();
      const savedCampaigns = await runner.listSavedCampaigns();
      return NextResponse.json({ success: true, ...data, savedCampaigns });
    }

    return NextResponse.json({ success: false, error: 'Invalid action' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Automation runner request error' },
      { status: 500 }
    );
  }
}
