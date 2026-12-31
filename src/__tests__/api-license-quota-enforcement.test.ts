import axios from 'axios';
import { NextRequest } from 'next/server';

const todayStr = new Date().toISOString().slice(0, 10);

let memUsageSync: {
  id: string;
  quotaDate: string;
  serverDailyUsed: number;
  serverDailyLimit: number;
  serverTotalUsed: number;
  pendingUsageDelta: number;
  pendingBatchId: string;
  serverExpiresAt: Date | null;
  serverDaysRemaining: number;
  serverTimeMs: bigint;
  lastSyncedAt: Date | null;
  hardStopReason: string | null;
} | null = null;

let memSetting = {
  dailySentCount: 0,
  dailySentDate: todayStr,
};

let memOutreaches = new Map<string, any>();

jest.mock('@/lib/prisma', () => ({
  prisma: {
    usageSyncState: {
      findUnique: jest.fn(async () => (memUsageSync ? { ...memUsageSync } : null)),
      upsert: jest.fn(async ({ update, create }: any) => {
        if (memUsageSync) {
          memUsageSync = { ...memUsageSync, ...update };
        } else {
          memUsageSync = {
            id: 'default',
            quotaDate: todayStr,
            serverDailyUsed: 0,
            serverDailyLimit: 500,
            serverTotalUsed: 0,
            pendingUsageDelta: 0,
            pendingBatchId: '',
            serverExpiresAt: null,
            serverDaysRemaining: 30,
            serverTimeMs: BigInt(Date.now()),
            lastSyncedAt: null,
            hardStopReason: null,
            ...create,
          };
        }
        return { ...memUsageSync };
      }),
    },
    systemSetting: {
      findUnique: jest.fn(async () => ({ ...memSetting })),
      upsert: jest.fn(async ({ update, create }: any) => {
        memSetting = { ...memSetting, ...(update || create) };
        return { ...memSetting };
      }),
    },
    whatsAppOutreach: {
      findUnique: jest.fn(async ({ where }: any) => memOutreaches.get(where.id) || null),
      findMany: jest.fn(async () => Array.from(memOutreaches.values())),
      update: jest.fn(async ({ where, data }: any) => {
        const cur = memOutreaches.get(where.id);
        if (cur) {
          const next = { ...cur, ...data };
          memOutreaches.set(where.id, next);
          return next;
        }
        return null;
      }),
    },
    whatsAppMessage: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => data),
    },
    whatsAppSession: {
      findFirst: jest.fn(async () => ({ id: 'sess-1', sessionId: 'default', status: 'WORKING' })),
    },
  },
}));

jest.mock('@/lib/lead-profile-store', () => ({
  getLeadDetail: jest.fn(async (id: string) => ({
    id,
    phone: '201000000000',
    name: 'Test Lead',
    replies: [{ body: 'Secret lead reply' }],
  })),
}));

jest.mock('@/lib/telemetry', () => ({
  trackEvent: jest.fn(async () => {}),
}));

import * as verifier from '@/lib/license/license-verifier';
import {
  getEffectiveEntitlements,
  enforceFeatureEntitlement,
  enforceDailyMessageQuota,
  LOCKED_ENTITLEMENTS,
} from '@/lib/license/entitlements';
import { GET as leadDetailGet } from '@/server/api/whatsapp/leads/[id]/route';
import { POST as sessionsProxyPost } from '@/server/api/whatsapp/sessions-proxy/route';
import { POST as sendQueuedPost } from '@/server/api/whatsapp/outreach/send-queued/route';
import { enqueueSend, drainQueueOnce } from '@/services/send-queue';
import { WhatsAppService } from '@/services/whatsapp-service';

describe('API License, Entitlement, and Daily Quota Enforcement', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    memUsageSync = {
      id: 'default',
      quotaDate: todayStr,
      serverDailyUsed: 0,
      serverDailyLimit: 500,
      serverTotalUsed: 0,
      pendingUsageDelta: 0,
      pendingBatchId: '',
      serverExpiresAt: new Date(Date.now() + 20 * 86_400_000),
      serverDaysRemaining: 20,
      serverTimeMs: BigInt(Date.now()),
      lastSyncedAt: new Date(),
      hardStopReason: null,
    };
    memSetting = { dailySentCount: 0, dailySentDate: todayStr };
    memOutreaches = new Map();
  });

  describe('getEffectiveEntitlements() fail-closed behavior', () => {
    it('returns LOCKED_ENTITLEMENTS when license status.valid is false', () => {
      jest.spyOn(verifier, 'getLocalLicenseStatus').mockReturnValue({
        valid: false,
        code: 'UNACTIVATED',
        error: 'Not activated',
        hwid: 'HW-TEST',
        serverUrl: 'https://example.test',
      });

      const eff = getEffectiveEntitlements();
      expect(eff.valid).toBe(false);
      expect(eff.entitlements).toEqual(LOCKED_ENTITLEMENTS);
      expect(eff.entitlements.maxSessions).toBe(0);
      expect(eff.entitlements.maxMessagesPerDay).toBe(0);
      expect(eff.entitlements.allowIntentRadar).toBe(false);
      expect(eff.entitlements.allowAiAutoReply).toBe(false);
      expect(eff.entitlements.allowGroupSuite).toBe(false);
      expect(enforceFeatureEntitlement('intent_radar').allowed).toBe(false);
      expect(enforceFeatureEntitlement('ai').allowed).toBe(false);
      expect(enforceFeatureEntitlement('groups').allowed).toBe(false);
    });
  });

  describe('GET /api/whatsapp/leads/[id]', () => {
    it('returns HTTP 402 when unlicensed', async () => {
      jest.spyOn(verifier, 'getLocalLicenseStatus').mockReturnValue({
        valid: false,
        code: 'UNACTIVATED',
        error: 'License required',
        hwid: 'HW-TEST',
        serverUrl: 'https://example.test',
      });

      const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/leads/lead-1');
      const res = await leadDetailGet(req, { params: Promise.resolve({ id: 'lead-1' }) });
      expect(res.status).toBe(402);
    });

    it('returns HTTP 403 TRIAL_FEATURE_LOCKED when allowIntentRadar is teaser', async () => {
      jest.spyOn(verifier, 'getLocalLicenseStatus').mockReturnValue({
        valid: true,
        code: 'ACTIVE',
        hwid: 'HW-TRIAL',
        plan: 'trial-3d',
        daysRemaining: 3,
        serverUrl: 'https://example.test',
        entitlements: {
          maxSessions: 1,
          maxMessagesPerDay: 30,
          allowAiAutoReply: false,
          allowGroupSuite: false,
          allowIntentRadar: 'teaser',
        },
      });

      const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/leads/lead-1');
      const res = await leadDetailGet(req, { params: Promise.resolve({ id: 'lead-1' }) });
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.code).toBe('TRIAL_FEATURE_LOCKED');
    });

    it('returns HTTP 200 with lead detail when allowIntentRadar is true', async () => {
      jest.spyOn(verifier, 'getLocalLicenseStatus').mockReturnValue({
        valid: true,
        code: 'ACTIVE',
        hwid: 'HW-PRO',
        plan: 'pro-monthly',
        daysRemaining: 20,
        serverUrl: 'https://example.test',
        entitlements: {
          maxSessions: 3,
          maxMessagesPerDay: 500,
          allowAiAutoReply: true,
          allowGroupSuite: true,
          allowIntentRadar: true,
        },
      });

      const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/leads/lead-1');
      const res = await leadDetailGet(req, { params: Promise.resolve({ id: 'lead-1' }) });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.lead.id).toBe('lead-1');
    });
  });

  describe('POST /api/whatsapp/sessions-proxy quota enforcement', () => {
    const mockPaidLicense = () =>
      jest.spyOn(verifier, 'getLocalLicenseStatus').mockReturnValue({
        valid: true,
        code: 'ACTIVE',
        hwid: 'HW-PRO',
        plan: 'pro-monthly',
        daysRemaining: 20,
        serverUrl: 'https://example.test',
        entitlements: {
          maxSessions: 3,
          maxMessagesPerDay: 500,
          allowAiAutoReply: true,
          allowGroupSuite: true,
          allowIntentRadar: true,
        },
      });

    it('blocks send-text with HTTP 429 DAILY_LIMIT_REACHED and 0 OpenWA calls at 500/500', async () => {
      mockPaidLicense();
      memUsageSync!.serverDailyUsed = 500;
      memUsageSync!.serverDailyLimit = 500;

      const getSpy = jest.spyOn(axios, 'get');
      const postSpy = jest.spyOn(axios, 'post');

      const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'send-text',
          chatId: '201000000000',
          text: 'MARKER_TEXT',
        }),
      });

      const res = await sessionsProxyPost(req);
      expect(res.status).toBe(429);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.code).toBe('DAILY_LIMIT_REACHED');
      expect(getSpy).not.toHaveBeenCalled();
      expect(postSpy).not.toHaveBeenCalled();
      expect(memUsageSync!.pendingUsageDelta).toBe(0);
    });

    it('blocks send-image with HTTP 429 DAILY_LIMIT_REACHED and 0 OpenWA calls at 500/500', async () => {
      mockPaidLicense();
      memUsageSync!.serverDailyUsed = 500;
      memUsageSync!.serverDailyLimit = 500;

      const getSpy = jest.spyOn(axios, 'get');
      const postSpy = jest.spyOn(axios, 'post');

      const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'send-image',
          chatId: '201000000000',
          imageUrl: 'https://example.com/pic.png',
          caption: 'hello',
        }),
      });

      const res = await sessionsProxyPost(req);
      expect(res.status).toBe(429);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.code).toBe('DAILY_LIMIT_REACHED');
      expect(getSpy).not.toHaveBeenCalled();
      expect(postSpy).not.toHaveBeenCalled();
      expect(memUsageSync!.pendingUsageDelta).toBe(0);
    });

    it('increments daily sent count on successful send-text and send-image', async () => {
      mockPaidLicense();
      memUsageSync!.serverDailyUsed = 10;
      memUsageSync!.serverDailyLimit = 500;

      jest.spyOn(axios, 'get').mockResolvedValue({
        status: 200,
        data: [{ id: 'sess-1', status: 'WORKING' }],
      } as any);
      jest.spyOn(axios, 'post').mockResolvedValue({
        status: 200,
        data: { id: 'msg-1' },
      } as any);

      const textReq = new NextRequest('http://127.0.0.1:3000/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'send-text',
          chatId: '201000000000',
          text: 'Hello',
        }),
      });
      const textRes = await sessionsProxyPost(textReq);
      expect(textRes.status).toBe(200);
      expect(memUsageSync!.pendingUsageDelta).toBe(1);

      const imgReq = new NextRequest('http://127.0.0.1:3000/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'send-image',
          chatId: '201000000000',
          imageUrl: 'https://example.com/pic.png',
          caption: 'Hi',
        }),
      });
      const imgRes = await sessionsProxyPost(imgReq);
      expect(imgRes.status).toBe(200);
      expect(memUsageSync!.pendingUsageDelta).toBe(2);
    });

    it('does NOT increment daily sent count when OpenWA returns an error', async () => {
      mockPaidLicense();
      memUsageSync!.serverDailyUsed = 10;
      memUsageSync!.serverDailyLimit = 500;

      jest.spyOn(axios, 'get').mockResolvedValue({
        status: 200,
        data: [{ id: 'sess-1', status: 'WORKING' }],
      } as any);
      jest.spyOn(axios, 'post').mockRejectedValue({
        message: 'Gateway 502',
        response: { status: 502, data: { message: 'Bad Gateway' } },
      });

      const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'send-text',
          chatId: '201000000000',
          text: 'Fail me',
        }),
      });

      const res = await sessionsProxyPost(req);
      expect(res.status).toBe(502);
      expect(memUsageSync!.pendingUsageDelta).toBe(0);
    });
  });

  describe('send-queue and outreach/send-queued quota enforcement', () => {
    it('rejects POST /api/whatsapp/outreach/send-queued with HTTP 429 when quota is exhausted', async () => {
      jest.spyOn(verifier, 'getLocalLicenseStatus').mockReturnValue({
        valid: true,
        code: 'ACTIVE',
        hwid: 'HW-PRO',
        plan: 'pro-monthly',
        daysRemaining: 20,
        serverUrl: 'https://example.test',
        entitlements: {
          maxSessions: 3,
          maxMessagesPerDay: 500,
          allowAiAutoReply: true,
          allowGroupSuite: true,
          allowIntentRadar: true,
        },
      });
      memUsageSync!.serverDailyUsed = 500;
      memUsageSync!.serverDailyLimit = 500;

      const req = new NextRequest('http://127.0.0.1:3000/api/whatsapp/outreach/send-queued', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const res = await sendQueuedPost(req);
      expect(res.status).toBe(429);
      const json = await res.json();
      expect(json.code).toBe('DAILY_LIMIT_REACHED');
    });

    it('blocks queued sends in send-queue processItem when over quota without calling OpenWA', async () => {
      jest.spyOn(verifier, 'getLocalLicenseStatus').mockReturnValue({
        valid: true,
        code: 'ACTIVE',
        hwid: 'HW-PRO',
        plan: 'pro-monthly',
        daysRemaining: 20,
        serverUrl: 'https://example.test',
        entitlements: {
          maxSessions: 3,
          maxMessagesPerDay: 500,
          allowAiAutoReply: true,
          allowGroupSuite: true,
          allowIntentRadar: true,
        },
      });
      memUsageSync!.serverDailyUsed = 500;
      memUsageSync!.serverDailyLimit = 500;

      memOutreaches.set('out-1', {
        id: 'out-1',
        contactPhone: '201000000000',
        status: 'queued',
        session: { id: 'sess-1', sessionId: 'default', status: 'WORKING' },
      });

      const sendTextSpy = jest.spyOn(WhatsAppService, 'sendTextViaGateway').mockResolvedValue(true);
      const sendImgSpy = jest.spyOn(WhatsAppService, 'sendImageViaGateway').mockResolvedValue(true);

      await enqueueSend({
        outreachId: 'out-1',
        chatId: '201000000000',
        text: 'Blocked queued text',
        kind: 'reply',
      });
      await drainQueueOnce();

      expect(sendTextSpy).not.toHaveBeenCalled();
      expect(sendImgSpy).not.toHaveBeenCalled();
      expect(memUsageSync!.pendingUsageDelta).toBe(0);
      expect(memOutreaches.get('out-1').status).toBe('failed');
      expect((await enforceDailyMessageQuota()).allowed).toBe(false);
    });
  });
});
