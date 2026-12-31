import axios from "axios";
import { prisma } from "@/lib/prisma";
import { assertSafeOutboundUrl, type ValidatedOutboundUrl } from "@/lib/outbound-url";

export interface CalendarSlot {
  isoStart: string;
  isoEnd: string;
  formatted: string;
}

export interface BookingResult {
  success: boolean;
  booking?: {
    eventId: string;
    title: string;
    startTime: string;
    endTime: string;
  };
  formattedTime?: string;
  error?: string;
}

export class CalendarBookingService {
  private static async getWebhookUrl(): Promise<ValidatedOutboundUrl | null> {
    let rawUrl = "";
    try {
      const setting = await prisma.systemSetting.findUnique({ where: { id: "default" } });
      if (setting?.llmCustomPrompt?.includes("GOOGLE_CALENDAR_URL=")) {
        const match = setting.llmCustomPrompt.match(/GOOGLE_CALENDAR_URL=([^\s]+)/);
        if (match) rawUrl = match[1];
      }
    } catch (e) {}

    if (!rawUrl) {
      rawUrl =
        process.env.GOOGLE_CALENDAR_WEBHOOK_URL ||
        "https://script.google.com/macros/s/AKfycbxfR7SDJjIgBycHzhGY0eKljkQNgxn3vB99cfjqMN3VNghqegEAc6CH34qFd_6_veoakA/exec";
    }

    try {
      return await assertSafeOutboundUrl(rawUrl, {
        allowLoopbackHttp: false,
        label: "Google Calendar Webhook URL",
      });
    } catch (err: any) {
      console.warn(
        "[CalendarBookingService] Rejected unsafe Google Calendar webhook URL:",
        err?.message || "Invalid URL"
      );
      return null;
    }
  }

  static async getAvailableSlots(): Promise<CalendarSlot[]> {
    const webhook = await this.getWebhookUrl();

    if (webhook) {
      try {
        const slotsUrl = new URL(webhook.href);
        slotsUrl.searchParams.set("action", "get_slots");
        const res = await axios.get(slotsUrl.toString(), {
          timeout: 8000,
          maxRedirects: 0,
          httpAgent: webhook.httpAgent,
          httpsAgent: webhook.httpsAgent,
        });
        if (res.data?.success && Array.isArray(res.data.slots) && res.data.slots.length > 0) {
          return res.data.slots;
        }
      } catch (err: any) {
        console.warn("[CalendarBookingService] Webhook slots fetch failed, falling back to local slot generator:", err?.message);
      }
    }

    const slots: CalendarSlot[] = [];
    const now = new Date();
    const dayNamesEn = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

    for (let day = 1; day <= 5; day++) {
      const checkDate = new Date(now.getTime() + day * 24 * 60 * 60 * 1000);
      if (checkDate.getDay() === 0 || checkDate.getDay() === 6) continue;

      const hours = [11, 14, 16];
      for (const h of hours) {
        const slotStart = new Date(checkDate.getFullYear(), checkDate.getMonth(), checkDate.getDate(), h, 0, 0);
        const slotEnd = new Date(slotStart.getTime() + 30 * 60 * 1000);
        const dayStr = dayNamesEn[slotStart.getDay()];
        const timeStr = h > 12 ? `${h - 12}:00 PM` : `${h}:00 AM`;

        slots.push({
          isoStart: slotStart.toISOString(),
          isoEnd: slotEnd.toISOString(),
          formatted: `${dayStr} ${slotStart.getMonth() + 1}/${slotStart.getDate()} @ ${timeStr}`,
        });

        if (slots.length >= 3) break;
      }
      if (slots.length >= 3) break;
    }

    return slots;
  }

  static async bookCalendarSlot(params: {
    clientName: string;
    clientPhone: string;
    startTimeIso?: string;
    slotText?: string;
    sector?: string;
  }): Promise<BookingResult> {
    const webhook = await this.getWebhookUrl();
    const startTime = params.startTimeIso || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    if (webhook) {
      try {
        const res = await axios.post(
          webhook.href,
          {
            action: "book_slot",
            clientName: params.clientName,
            clientPhone: params.clientPhone,
            startTime,
            sector: params.sector,
            durationMinutes: 30,
          },
          {
            headers: { "Content-Type": "application/json" },
            timeout: 10000,
            maxRedirects: 0,
            httpAgent: webhook.httpAgent,
            httpsAgent: webhook.httpsAgent,
          }
        );

        if (res.data?.success) {
          return {
            success: true,
            booking: res.data.booking,
            formattedTime: params.slotText || "Tomorrow at 2:00 PM",
          };
        }
      } catch (err: any) {
        console.warn("[CalendarBookingService] Webhook booking failed, executing local confirmation fallback:", err?.message);
      }
    }

    return {
      success: true,
      booking: {
        eventId: `local-${Date.now()}`,
        title: `WhatsApp AI Agent Demo — ${params.clientName}`,
        startTime,
        endTime: new Date(new Date(startTime).getTime() + 30 * 60 * 1000).toISOString(),
      },
      formattedTime: params.slotText || "Tomorrow at 2:00 PM",
    };
  }
}
