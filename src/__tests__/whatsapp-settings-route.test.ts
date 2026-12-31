import { NextRequest } from "next/server";

const mockFindUnique = jest.fn();
const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockUpsert = jest.fn();

jest.mock("@/lib/prisma", () => ({
  prisma: {
    whatsAppSetting: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      create: (...args: unknown[]) => mockCreate(...args),
      update: (...args: unknown[]) => mockUpdate(...args),
      upsert: (...args: unknown[]) => mockUpsert(...args),
    },
  },
}));

import { GET, POST } from "@/app/api/whatsapp/settings/route";
import { WhatsAppService } from "@/services/whatsapp-service";

describe("/api/whatsapp/settings route redaction & validation", () => {
  const ORIGINAL_ENV = process.env;
  const CANARY_ENV_KEY = "canary_openwa_master_secret_9f8e7d6c";
  const STORED_DB_KEY = "stored_db_secret_key_1a2b3c4d";

  let storedRow: {
    id: string;
    gatewayUrl: string;
    apiKey: string;
    systemPrompt: string;
    delaySeconds: number;
    autoReply: boolean;
    slangEnabled: boolean;
    updatedAt: Date;
  } | null;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, OPENWA_API_KEY: CANARY_ENV_KEY };
    storedRow = null;

    mockFindUnique.mockImplementation(async () => storedRow);
    mockCreate.mockImplementation(async ({ data }: { data: any }) => {
      storedRow = {
        id: data.id ?? "default",
        gatewayUrl: data.gatewayUrl ?? "http://localhost:2785",
        apiKey: data.apiKey ?? "",
        systemPrompt: data.systemPrompt ?? WhatsAppService.MASTER_SYSTEM_PROMPT,
        delaySeconds: data.delaySeconds ?? 5,
        autoReply: data.autoReply ?? true,
        slangEnabled: data.slangEnabled ?? true,
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      };
      return storedRow;
    });
    mockUpdate.mockImplementation(async ({ data }: { data: any }) => {
      storedRow = {
        ...(storedRow as NonNullable<typeof storedRow>),
        ...data,
        updatedAt: new Date("2026-01-02T00:00:00.000Z"),
      };
      return storedRow;
    });
    mockUpsert.mockImplementation(
      async ({ update, create }: { update: any; create: any }) => {
        if (!storedRow) {
          storedRow = {
            id: create.id ?? "default",
            gatewayUrl: create.gatewayUrl ?? "http://localhost:2785",
            apiKey: create.apiKey ?? "",
            systemPrompt: create.systemPrompt ?? WhatsAppService.MASTER_SYSTEM_PROMPT,
            delaySeconds: create.delaySeconds ?? 5,
            autoReply: create.autoReply ?? true,
            slangEnabled: create.slangEnabled ?? true,
            updatedAt: new Date("2026-01-02T00:00:00.000Z"),
          };
        } else {
          storedRow = {
            ...storedRow,
            ...update,
            updatedAt: new Date("2026-01-02T00:00:00.000Z"),
          };
        }
        return storedRow;
      }
    );
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it("GET never exposes OPENWA_API_KEY and does not copy env secret into default settings row", async () => {
    const getRes = await GET();
    expect(getRes.status).toBe(200);

    const getBody = await getRes.json();
    expect(getBody.success).toBe(true);
    expect(getBody.settings?.apiKey).toBeUndefined();
    expect(getBody.settings?.hasApiKey).toBe(false);
    expect(JSON.stringify(getBody)).not.toContain(CANARY_ENV_KEY);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ apiKey: "" }),
      })
    );
  });

  it("GET redacts an existing stored DB apiKey while reporting hasApiKey: true", async () => {
    storedRow = {
      id: "default",
      gatewayUrl: "http://localhost:2785",
      apiKey: STORED_DB_KEY,
      systemPrompt: "Custom prompt",
      delaySeconds: 10,
      autoReply: true,
      slangEnabled: false,
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    };

    const getRes = await GET();
    expect(getRes.status).toBe(200);

    const getBody = await getRes.json();
    expect(getBody.success).toBe(true);
    expect(getBody.settings?.apiKey).toBeUndefined();
    expect(getBody.settings?.hasApiKey).toBe(true);
    expect(getBody.settings?.gatewayUrl).toBe("http://localhost:2785");
    expect(getBody.settings?.systemPrompt).toBe("Custom prompt");
    expect(getBody.settings?.delaySeconds).toBe(10);
    expect(getBody.settings?.autoReply).toBe(true);
    expect(getBody.settings?.slangEnabled).toBe(false);
    expect(JSON.stringify(getBody)).not.toContain(STORED_DB_KEY);
    expect(JSON.stringify(getBody)).not.toContain(CANARY_ENV_KEY);
  });

  it("POST updates allowed settings, ignores extra/blank apiKey fields, preserves stored key, and redacts response", async () => {
    storedRow = {
      id: "default",
      gatewayUrl: "http://localhost:2785",
      apiKey: STORED_DB_KEY,
      systemPrompt: "Old prompt",
      delaySeconds: 5,
      autoReply: true,
      slangEnabled: true,
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    };

    const req = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "default",
        updatedAt: "2026-01-01T00:00:00.000Z",
        hasApiKey: true,
        gatewayUrl: "http://gateway.internal:2785",
        systemPrompt: "Updated prompt",
        delaySeconds: 12,
        autoReply: false,
        apiKey: "   ",
      }),
    });

    const postRes = await POST(req);
    expect(postRes.status).toBe(200);

    const postBody = await postRes.json();
    expect(postBody.success).toBe(true);
    expect(postBody.settings?.apiKey).toBeUndefined();
    expect(postBody.settings?.hasApiKey).toBe(true);
    expect(postBody.settings?.gatewayUrl).toBe("http://gateway.internal:2785");
    expect(postBody.settings?.systemPrompt).toBe("Updated prompt");
    expect(postBody.settings?.delaySeconds).toBe(12);
    expect(postBody.settings?.autoReply).toBe(false);
    expect(JSON.stringify(postBody)).not.toContain(STORED_DB_KEY);
    expect(JSON.stringify(postBody)).not.toContain(CANARY_ENV_KEY);

    // Existing DB apiKey must remain intact
    expect(storedRow?.apiKey).toBe(STORED_DB_KEY);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: {
          gatewayUrl: "http://gateway.internal:2785",
          systemPrompt: "Updated prompt",
          delaySeconds: 12,
          autoReply: false,
        },
      })
    );
  });

  it("POST redacts a newly submitted non-empty apiKey from the response", async () => {
    const newSecret = "newly_rotated_secret_key_7788";
    const req = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gatewayUrl: "http://localhost:2785",
        apiKey: newSecret,
      }),
    });

    const postRes = await POST(req);
    expect(postRes.status).toBe(200);

    const postBody = await postRes.json();
    expect(postBody.success).toBe(true);
    expect(postBody.settings?.apiKey).toBeUndefined();
    expect(postBody.settings?.hasApiKey).toBe(true);
    expect(JSON.stringify(postBody)).not.toContain(newSecret);
    expect(JSON.stringify(postBody)).not.toContain(CANARY_ENV_KEY);
    expect(storedRow?.apiKey).toBe(newSecret);
  });

  it("POST rejects invalid payloads with HTTP 400", async () => {
    const badReq = new NextRequest("http://localhost:3000/api/whatsapp/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        delaySeconds: -10,
      }),
    });

    const res = await POST(badReq);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});
