import fs from "fs";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/whatsapp/templates/route";

const TEST_AUTH_TOKEN = "test-templates-auth-token";

function makeGetRequest(): NextRequest {
  return new NextRequest("http://localhost:3000/api/whatsapp/templates", {
    method: "GET",
    headers: { Authorization: `Bearer ${TEST_AUTH_TOKEN}` },
  });
}

function makePostRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost:3000/api/whatsapp/templates", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TEST_AUTH_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
}

describe("/api/whatsapp/templates async storage and write serialization", () => {
  let tempDir: string;
  let cwdSpy: jest.SpyInstance;
  const originalAuthToken = process.env.AUTH_API_TOKEN;

  beforeEach(() => {
    process.env.AUTH_API_TOKEN = TEST_AUTH_TOKEN;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-templates-route-"));
    cwdSpy = jest.spyOn(process, "cwd").mockReturnValue(tempDir);
  });

  afterEach(() => {
    if (originalAuthToken === undefined) {
      delete process.env.AUTH_API_TOKEN;
    } else {
      process.env.AUTH_API_TOKEN = originalAuthToken;
    }
    cwdSpy.mockRestore();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("initializes default templates asynchronously on GET when file is missing", async () => {
    const res = await GET(makeGetRequest());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(Array.isArray(json.templates)).toBe(true);
    expect(json.templates.length).toBeGreaterThan(0);

    const filePath = path.join(tempDir, "prisma", "templates.json");
    expect(fs.existsSync(filePath)).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    expect(onDisk.length).toBe(json.templates.length);
  });

  it("serializes concurrent POST saves without losing writes or corrupting templates.json", async () => {
    const savePromises = Array.from({ length: 15 }, (_, i) =>
      POST(
        makePostRequest({
          action: "save",
          template: {
            id: `tpl_concurrent_${i}`,
            name: `Concurrent Template ${i}`,
            message: `Hello #${i}`,
          },
        })
      )
    );

    const responses = await Promise.all(savePromises);
    for (const res of responses) {
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
    }

    const filePath = path.join(tempDir, "prisma", "templates.json");
    const onDisk = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    const savedIds = new Set(onDisk.map((t: { id: string }) => t.id));
    for (let i = 0; i < 15; i++) {
      expect(savedIds.has(`tpl_concurrent_${i}`)).toBe(true);
    }
  });

  it("deletes a saved template asynchronously via POST", async () => {
    await POST(
      makePostRequest({
        action: "save",
        template: {
          id: "tpl_to_delete",
          name: "Temp Template",
          message: "Will be deleted",
        },
      })
    );

    const delRes = await POST(
      makePostRequest({
        action: "delete",
        id: "tpl_to_delete",
      })
    );
    const delJson = await delRes.json();

    expect(delRes.status).toBe(200);
    expect(delJson.success).toBe(true);
    expect(delJson.templates.some((t: { id: string }) => t.id === "tpl_to_delete")).toBe(false);

    const filePath = path.join(tempDir, "prisma", "templates.json");
    const onDisk = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    expect(onDisk.some((t: { id: string }) => t.id === "tpl_to_delete")).toBe(false);
  });
});
