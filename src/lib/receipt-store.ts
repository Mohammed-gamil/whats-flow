import axios from 'axios';
import { getKv } from '@/lib/redis';
import { normalizeDncPhone } from '@/lib/dnc-store';

export type ReceiptStatus = 'sent' | 'delivered' | 'read';

export interface LeadReceiptEntry {
  status: ReceiptStatus;
  messageId?: string;
  sessionId?: string;
  updatedAt: string;
}

const KEY_PREFIX = 'wa:receipt:';

function receiptKey(phone: string): string {
  const digits = normalizeDncPhone(phone) || String(phone || '').replace(/[^\d]/g, '');
  return `${KEY_PREFIX}${digits}`;
}

export async function saveLeadReceipt(phone: string, entry: LeadReceiptEntry): Promise<void> {
  const key = receiptKey(phone);
  if (key === KEY_PREFIX) return;
  try {
    const kv = await getKv();
    const existingRaw = await kv.get(key);
    if (existingRaw) {
      const existing = JSON.parse(existingRaw) as LeadReceiptEntry;
      // Never downgrade 'read' back to 'delivered' or 'sent' for the same message
      const rank: Record<ReceiptStatus, number> = { sent: 1, delivered: 2, read: 3 };
      if (
        existing.messageId &&
        entry.messageId &&
        existing.messageId === entry.messageId &&
        (rank[existing.status] || 0) > (rank[entry.status] || 0)
      ) {
        return;
      }
    }
    await kv.set(key, JSON.stringify(entry));
  } catch {
    // best-effort receipt cache
  }
}

export async function getLeadReceiptsMap(phones: string[]): Promise<Record<string, LeadReceiptEntry>> {
  const result: Record<string, LeadReceiptEntry> = {};
  if (!Array.isArray(phones) || phones.length === 0) return result;
  try {
    const kv = await getKv();
    await Promise.all(
      phones.map(async (phone) => {
        const key = receiptKey(phone);
        if (key === KEY_PREFIX) return;
        const raw = await kv.get(key);
        if (!raw) return;
        try {
          result[phone] = JSON.parse(raw) as LeadReceiptEntry;
        } catch {
          // skip corrupt entry
        }
      })
    );
  } catch {
    // best-effort
  }
  return result;
}

/**
 * Fetches delivery/read receipts for a single outbound message from OpenWA
 * GET /api/sessions/:sessionUuid/messages/:chatId/:messageId/receipts
 */
export async function fetchAndStoreMessageReceipt(input: {
  base: string;
  headers: Record<string, string>;
  sessionUuid: string;
  chatId: string;
  messageId: string;
  phone: string;
}): Promise<ReceiptStatus | null> {
  if (!input.sessionUuid || !input.chatId || !input.messageId || !input.phone) return null;
  try {
    const base = input.base.replace(/\/+$/, '');
    const apiBase = base.endsWith('/api') ? base : `${base}/api`;
    const res = await axios.get(
      `${apiBase}/sessions/${encodeURIComponent(input.sessionUuid)}/messages/${encodeURIComponent(
        input.chatId
      )}/${encodeURIComponent(input.messageId)}/receipts`,
      { headers: input.headers, timeout: 4000, validateStatus: () => true }
    );
    if (!res || res.status >= 400 || !res.data) return null;

    const readArr = Array.isArray(res.data.read) ? res.data.read : [];
    const playedArr = Array.isArray(res.data.played) ? res.data.played : [];
    const deliveryArr = Array.isArray(res.data.delivery) ? res.data.delivery : [];

    const status: ReceiptStatus =
      readArr.length > 0 || playedArr.length > 0
        ? 'read'
        : deliveryArr.length > 0
        ? 'delivered'
        : 'sent';

    await saveLeadReceipt(input.phone, {
      status,
      messageId: input.messageId,
      sessionId: input.sessionUuid,
      updatedAt: new Date().toISOString(),
    });
    return status;
  } catch {
    return null;
  }
}
