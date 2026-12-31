export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { isAuthConfigured, isLoginConfigured } = await import("@/lib/auth");
    if (!isAuthConfigured()) {
      console.error(
        "[Instrumentation] Auth configuration missing (AUTH_SESSION_SECRET / AUTH_API_TOKEN). Protected API routes will fail closed with HTTP 401."
      );
    } else if (!isLoginConfigured()) {
      console.warn(
        "[Instrumentation] Dashboard login credentials incomplete (AUTH_ADMIN_USERNAME / AUTH_ADMIN_PASSWORD / AUTH_SESSION_SECRET). /api/auth/login will fail closed with HTTP 503."
      );
    }

    try {
      const { startSendWorker } = await import("@/services/send-queue");
      await startSendWorker();
      console.log("[Instrumentation] WhatsApp send queue worker initialized");
    } catch (err) {
      console.warn("[Instrumentation] Could not start send queue worker:", err);
    }

    try {
      const { startInboundWebhookWorker } = await import(
        "@/services/inbound-webhook-queue"
      );
      await startInboundWebhookWorker();
      console.log("[Instrumentation] WhatsApp inbound webhook worker initialized");
    } catch (err) {
      console.warn("[Instrumentation] Could not start inbound webhook worker:", err);
    }
  }
}
