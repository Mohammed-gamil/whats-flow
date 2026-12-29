import axios from 'axios';
import { WhatsAppService } from './whatsapp-service';

export type GatewayHealthStatus = 'connected' | 'reconnecting' | 'disconnected';

export interface OpenWaHealthSnapshot {
  status: GatewayHealthStatus;
  gatewayReachable: boolean;
  connectedSessions: number;
  totalSessions: number;
  lastCheckedAt: string | null;
  consecutiveFailures: number;
  reconnectAttempt: number;
  lastError: string | null;
}

const CONNECTED_SESSION_STATUSES = new Set(['ready', 'working', 'connected', 'authenticated']);
const RECONNECTABLE_SESSION_STATUSES = new Set(['stopped', 'disconnected', 'failed', 'close', 'closed']);
const HEARTBEAT_INTERVAL_MS = 45_000;
const MAX_KNOWN_SESSIONS = 50;
const MAX_BACKOFF_MS = 60_000;

const globalForHealth = globalThis as unknown as {
  __openwaHealthMonitor?: OpenWaHealthMonitor;
};

export class OpenWaHealthMonitor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isChecking = false;
  private knownConnectedSessions = new Set<string>();
  private lastReconnectAt = new Map<string, number>();
  private snapshot: OpenWaHealthSnapshot = {
    status: 'reconnecting',
    gatewayReachable: false,
    connectedSessions: 0,
    totalSessions: 0,
    lastCheckedAt: null,
    consecutiveFailures: 0,
    reconnectAttempt: 0,
    lastError: null,
  };

  private constructor() {}

  public static getInstance(): OpenWaHealthMonitor {
    if (!globalForHealth.__openwaHealthMonitor) {
      globalForHealth.__openwaHealthMonitor = new OpenWaHealthMonitor();
    }
    return globalForHealth.__openwaHealthMonitor;
  }

  public start(): void {
    if (this.timer) return;
    void this.checkOnce();
    this.timer = setInterval(() => {
      void this.checkOnce();
    }, HEARTBEAT_INTERVAL_MS);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async getHealth(forceRefresh: boolean = false): Promise<OpenWaHealthSnapshot> {
    const stale =
      !this.snapshot.lastCheckedAt ||
      Date.now() - Date.parse(this.snapshot.lastCheckedAt) > 12_000;
    if (forceRefresh || stale) {
      await this.checkOnce();
    }
    return { ...this.snapshot };
  }

  public async checkOnce(): Promise<OpenWaHealthSnapshot> {
    if (this.isChecking) {
      return { ...this.snapshot };
    }
    this.isChecking = true;
    try {
      const settings = await WhatsAppService.getSettings().catch(() => null);
      const baseUrl = WhatsAppService.normalizeGatewayUrl(settings?.gatewayUrl);
      const headers = WhatsAppService.getHeaders(settings?.apiKey);

      const res = await axios.get(`${baseUrl}/api/sessions`, {
        headers,
        timeout: 5000,
        validateStatus: () => true,
      });

      if (res.status >= 200 && res.status < 300) {
        const rawList: any[] = Array.isArray(res.data)
          ? res.data
          : Array.isArray(res.data?.sessions)
          ? res.data.sessions
          : Array.isArray(res.data?.data)
          ? res.data.data
          : [];

        let connectedCount = 0;
        let reconnectingSession = false;

        for (const s of rawList) {
          const sid = String(s?.sessionId || s?.id || s?.name || '').trim();
          const st = String(s?.status || '').toLowerCase();
          if (CONNECTED_SESSION_STATUSES.has(st)) {
            connectedCount += 1;
            if (sid) {
              if (!this.knownConnectedSessions.has(sid)) {
                void WhatsAppService.ensureSessionWebhook(sid).catch(() => {});
              }
              if (this.knownConnectedSessions.size >= MAX_KNOWN_SESSIONS) {
                const oldest = this.knownConnectedSessions.values().next().value;
                if (oldest) this.knownConnectedSessions.delete(oldest);
              }
              this.knownConnectedSessions.add(sid);
              this.lastReconnectAt.delete(sid);
            }
          } else if (sid && this.knownConnectedSessions.has(sid) && RECONNECTABLE_SESSION_STATUSES.has(st)) {
            reconnectingSession = true;
            const attempt = this.snapshot.reconnectAttempt + 1;
            const backoffMs = Math.min(MAX_BACKOFF_MS, 2000 * Math.pow(2, Math.min(attempt - 1, 5)));
            const lastAttemptMs = this.lastReconnectAt.get(sid) || 0;
            if (Date.now() - lastAttemptMs >= backoffMs) {
              this.lastReconnectAt.set(sid, Date.now());
              this.snapshot.reconnectAttempt = attempt;
              void axios
                .post(`${baseUrl}/api/sessions/${encodeURIComponent(sid)}/start`, {}, { headers, timeout: 8000 })
                .catch(() => {});
            }
          }
        }

        // Prune stale entries from lastReconnectAt map
        if (this.lastReconnectAt.size > MAX_KNOWN_SESSIONS) {
          this.lastReconnectAt.clear();
        }

        let status: GatewayHealthStatus = 'connected';
        if (reconnectingSession) {
          status = 'reconnecting';
        } else if (rawList.length > 0 && connectedCount === 0 && this.knownConnectedSessions.size > 0) {
          status = 'reconnecting';
        } else {
          this.snapshot.reconnectAttempt = 0;
        }

        this.snapshot = {
          status,
          gatewayReachable: true,
          connectedSessions: connectedCount,
          totalSessions: rawList.length,
          lastCheckedAt: new Date().toISOString(),
          consecutiveFailures: 0,
          reconnectAttempt: status === 'connected' ? 0 : this.snapshot.reconnectAttempt,
          lastError: null,
        };
      } else {
        this.recordFailure(`HTTP ${res.status}`);
      }
    } catch (err: any) {
      this.recordFailure(err?.message || 'Gateway unreachable');
    } finally {
      this.isChecking = false;
    }

    return { ...this.snapshot };
  }

  private recordFailure(message: string): void {
    const failures = this.snapshot.consecutiveFailures + 1;
    const status: GatewayHealthStatus = failures >= 3 ? 'disconnected' : 'reconnecting';
    this.snapshot = {
      ...this.snapshot,
      status,
      gatewayReachable: false,
      consecutiveFailures: failures,
      reconnectAttempt: this.snapshot.reconnectAttempt + 1,
      lastCheckedAt: new Date().toISOString(),
      lastError: message,
    };
  }
}
