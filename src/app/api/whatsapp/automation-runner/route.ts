import { NextRequest, NextResponse } from 'next/server';
import { CsvAutomationRunner } from '@/services/csv-automation-runner';
import { requireApiAuth } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const authError = requireApiAuth(req);
  if (authError) return authError;

  try {
    const searchParams = req?.nextUrl?.searchParams;
    const filter = searchParams?.get('filter') || 'all';
    const pageParam = searchParams?.get('page');
    const pageSizeParam = searchParams?.get('pageSize');
    const exportParam = searchParams?.get('export') || undefined;

    const page = pageParam ? Number.parseInt(pageParam, 10) : 1;
    const pageSize = pageSizeParam ? Number.parseInt(pageSizeParam, 10) : 50;

    const runner = CsvAutomationRunner.getInstance();
    const data = await runner.getState({
      filter,
      page,
      pageSize,
      exportMode: exportParam,
    });
    return NextResponse.json({ success: true, ...data });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch automation state' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const authError = requireApiAuth(req);
  if (authError) return authError;

  try {
    const body = await req.json().catch(() => ({}));
    const {
      action,
      queue,
      delaySettings,
      defaultCountryCode,
      simulateTyping,
      recipientId,
      filter,
      page,
      pageSize,
    } = body;

    const viewOptions = {
      filter: typeof filter === 'string' ? filter : 'all',
      page: typeof page === 'number' ? page : 1,
      pageSize: typeof pageSize === 'number' ? pageSize : 50,
    };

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
        delaySettings,
        defaultCountryCode || '20',
        simulateTyping !== false,
        viewOptions
      );
      return NextResponse.json({ success: true, state, pagination: state.pagination });
    }

    if (action === 'pause') {
      const state = await runner.pause(viewOptions);
      return NextResponse.json({ success: true, state, pagination: state.pagination });
    }

    if (action === 'resume') {
      const state = await runner.resume(viewOptions);
      return NextResponse.json({ success: true, state, pagination: state.pagination });
    }

    if (action === 'stop') {
      const state = await runner.stop(viewOptions);
      return NextResponse.json({ success: true, state, pagination: state.pagination });
    }

    if (action === 'retry-failed') {
      const state = await runner.retryFailed(delaySettings, viewOptions);
      return NextResponse.json({ success: true, state, pagination: state.pagination });
    }

    if (action === 'retry-single' && recipientId) {
      const res = await runner.retrySingle(recipientId, viewOptions);
      return NextResponse.json({
        success: res.success,
        state: res.state,
        pagination: res.state.pagination,
        error: res.error,
      });
    }

    if (action === 'sync') {
      const data = await runner.getState(viewOptions);
      return NextResponse.json({ success: true, ...data });
    }

    return NextResponse.json({ success: false, error: 'Invalid action' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Automation runner request error' },
      { status: 500 }
    );
  }
}
