export async function register() {
  {
    try {
      const { startSendWorker } = await import("@/services/send-queue");
      await startSendWorker();
      console.log("[Instrumentation] WhatsApp send queue worker initialized");
    } catch (err) {
      console.warn("[Instrumentation] Could not start send queue worker:", err);
    }

    try {
      const { OpenWaHealthMonitor } = await import("@/services/openwa-health-monitor");
      OpenWaHealthMonitor.getInstance().start();
      console.log("[Instrumentation] OpenWA idle keep-alive health monitor started");
    } catch (err) {
      console.warn("[Instrumentation] Could not start OpenWA health monitor:", err);
    }

    try {
      const { startPassiveRadarLoop } = await import("@/services/openwa-sync-service");
      startPassiveRadarLoop();
    } catch (err) {
      console.warn("[Instrumentation] Could not start passive radar loop:", err);
    }

    try {
      const { ensureBackgroundTelemetryFlush } = await import("@/lib/telemetry");
      ensureBackgroundTelemetryFlush();
    } catch (err) {
      console.warn("[Instrumentation] Could not start background telemetry flush:", err);
    }
  }
}

