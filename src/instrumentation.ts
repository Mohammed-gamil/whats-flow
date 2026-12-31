export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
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
