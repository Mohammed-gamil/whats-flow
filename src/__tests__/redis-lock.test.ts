import { MemoryKv, RedisKv } from "@/lib/redis";
import type Redis from "ioredis";

describe("KV atomic lock operations (extendLock & releaseLock)", () => {
  describe("MemoryKv", () => {
    it("extends lock when token matches and rejects mismatched or missing tokens", async () => {
      const kv = new MemoryKv();
      const acquired = await kv.setnx("wa:worker:lock", "token-a", 60);
      expect(acquired).toBe(true);

      // Mismatched token is rejected
      expect(await kv.extendLock("wa:worker:lock", "token-b", 60)).toBe(false);
      // Matching token succeeds
      expect(await kv.extendLock("wa:worker:lock", "token-a", 120)).toBe(true);
      // Missing key is rejected
      expect(await kv.extendLock("wa:worker:missing", "token-a", 60)).toBe(false);
      // Invalid TTL is rejected
      expect(await kv.extendLock("wa:worker:lock", "token-a", 0)).toBe(false);
      // Owner value remains intact
      expect(await kv.get("wa:worker:lock")).toBe("token-a");
    });

    it("releases lock only for matching token and never deletes a newer worker lock", async () => {
      const kv = new MemoryKv();
      expect(await kv.setnx("wa:worker:lock", "token-a", 60)).toBe(true);

      // Wrong token cannot release
      expect(await kv.releaseLock("wa:worker:lock", "token-b")).toBe(false);
      expect(await kv.get("wa:worker:lock")).toBe("token-a");

      // Matching token releases
      expect(await kv.releaseLock("wa:worker:lock", "token-a")).toBe(true);
      expect(await kv.get("wa:worker:lock")).toBeNull();

      // Releasing already-deleted key returns false
      expect(await kv.releaseLock("wa:worker:lock", "token-a")).toBe(false);
    });

    it("rejects extendLock and releaseLock after key expires and protects newer owner", async () => {
      const nowSpy = jest.spyOn(Date, "now");
      try {
        let currentNow = 1_000_000;
        nowSpy.mockImplementation(() => currentNow);

        const kv = new MemoryKv();
        expect(await kv.setnx("wa:worker:lock", "worker-1", 30)).toBe(true);

        // Advance past 30s TTL
        currentNow += 31_000;

        // Expired worker cannot extend
        expect(await kv.extendLock("wa:worker:lock", "worker-1", 60)).toBe(false);

        // Worker 2 acquires lock
        expect(await kv.setnx("wa:worker:lock", "worker-2", 60)).toBe(true);

        // Expired worker 1 cannot delete worker 2's lock
        expect(await kv.releaseLock("wa:worker:lock", "worker-1")).toBe(false);
        expect(await kv.get("wa:worker:lock")).toBe("worker-2");

        // Worker 2 extends its lease and survives past initial 60s
        currentNow += 40_000;
        expect(await kv.extendLock("wa:worker:lock", "worker-2", 60)).toBe(true);
        currentNow += 40_000;
        expect(await kv.get("wa:worker:lock")).toBe("worker-2");
      } finally {
        nowSpy.mockRestore();
      }
    });
  });

  describe("RedisKv (mocked ioredis client)", () => {
    function createMockRedisClient() {
      const store = new Map<string, { value: string; ttl: number }>();

      const evalMock = jest.fn(
        async (script: string, numKeys: number, key: string, token: string, ttlStr?: string) => {
          expect(numKeys).toBe(1);
          const entry = store.get(key);
          if (!entry || entry.value !== token) {
            return 0;
          }
          if (script.includes('redis.call("expire"')) {
            entry.ttl = Number(ttlStr);
            store.set(key, entry);
            return 1;
          }
          if (script.includes('redis.call("del"')) {
            store.delete(key);
            return 1;
          }
          return 0;
        }
      );

      const setMock = jest.fn(async (key: string, value: string, ...args: unknown[]) => {
        if (args.includes("NX") && store.has(key)) {
          return null;
        }
        const exIdx = args.indexOf("EX");
        const ttl = exIdx >= 0 ? Number(args[exIdx + 1]) : 0;
        store.set(key, { value, ttl });
        return "OK";
      });

      const getMock = jest.fn(async (key: string) => store.get(key)?.value ?? null);

      const client = {
        eval: evalMock,
        set: setMock,
        get: getMock,
      } as unknown as Redis;

      return { client, store, evalMock };
    }

    it("uses Lua script in extendLock to check token before expire", async () => {
      const { client, store, evalMock } = createMockRedisClient();
      const kv = new RedisKv(client);

      expect(await kv.setnx("wa:worker:lock", "redis-token-1", 60)).toBe(true);
      expect(await kv.extendLock("wa:worker:lock", "wrong-token", 60)).toBe(false);
      expect(await kv.extendLock("wa:worker:lock", "redis-token-1", 90)).toBe(true);

      expect(evalMock).toHaveBeenCalledTimes(2);
      expect(evalMock.mock.calls[1][0]).toContain('redis.call("get", KEYS[1]) == ARGV[1]');
      expect(evalMock.mock.calls[1][0]).toContain('redis.call("expire", KEYS[1], ARGV[2])');
      expect(store.get("wa:worker:lock")).toEqual({ value: "redis-token-1", ttl: 90 });
    });

    it("uses Lua script in releaseLock to check token before del", async () => {
      const { client, store, evalMock } = createMockRedisClient();
      const kv = new RedisKv(client);

      expect(await kv.setnx("wa:worker:lock", "redis-token-2", 60)).toBe(true);
      expect(await kv.releaseLock("wa:worker:lock", "stale-token-1")).toBe(false);
      expect(store.get("wa:worker:lock")?.value).toBe("redis-token-2");

      expect(await kv.releaseLock("wa:worker:lock", "redis-token-2")).toBe(true);
      expect(store.has("wa:worker:lock")).toBe(false);

      expect(evalMock).toHaveBeenCalledTimes(2);
      expect(evalMock.mock.calls[1][0]).toContain('redis.call("get", KEYS[1]) == ARGV[1]');
      expect(evalMock.mock.calls[1][0]).toContain('redis.call("del", KEYS[1])');
    });
  });
});
