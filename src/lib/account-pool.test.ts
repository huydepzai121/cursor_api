import { describe, expect, it } from "vitest";

import type { AccountConfig } from "./accounts-config.js";
import { AccountPool, AccountPoolError } from "./account-pool.js";

function makeAccount(
  id: string,
  overrides?: Partial<AccountConfig>,
): AccountConfig {
  return {
    id,
    apiKey: `key_${id}`,
    maxConcurrent: 1,
    enabled: true,
    ...overrides,
  };
}

describe("AccountPool", () => {
  describe("acquire and release", () => {
    it("acquires an idle account immediately", async () => {
      const pool = new AccountPool([makeAccount("a1")]);
      const { account, release } = await pool.acquire();
      expect(account.id).toBe("a1");
      release();
    });

    it("release allows next queued request to proceed", async () => {
      const pool = new AccountPool([makeAccount("a1")]);
      const first = await pool.acquire();

      let secondResolved = false;
      const secondPromise = pool.acquire().then((r) => {
        secondResolved = true;
        return r;
      });

      // Second should be queued
      await new Promise((r) => setTimeout(r, 10));
      expect(secondResolved).toBe(false);

      first.release();
      const second = await secondPromise;
      expect(secondResolved).toBe(true);
      expect(second.account.id).toBe("a1");
      second.release();
    });
  });

  describe("maxConcurrent enforcement", () => {
    it("allows up to maxConcurrent simultaneous requests", async () => {
      const pool = new AccountPool([makeAccount("a1", { maxConcurrent: 2 })]);
      const first = await pool.acquire();
      const second = await pool.acquire();
      expect(first.account.id).toBe("a1");
      expect(second.account.id).toBe("a1");

      // Third should queue
      let thirdResolved = false;
      const thirdPromise = pool.acquire().then((r) => {
        thirdResolved = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(thirdResolved).toBe(false);

      first.release();
      await thirdPromise;
      expect(thirdResolved).toBe(true);
      second.release();
    });
  });

  describe("least-busy selection", () => {
    it("selects account with lowest load", async () => {
      const pool = new AccountPool([
        makeAccount("a1"),
        makeAccount("a2"),
      ]);
      // Occupy a1
      const first = await pool.acquire({ accountId: "a1" });
      // Auto-select should pick a2 (idle)
      const second = await pool.acquire();
      expect(second.account.id).toBe("a2");
      first.release();
      second.release();
    });

    it("selects account with lowest total load when all are busy", async () => {
      const pool = new AccountPool([
        makeAccount("a1", { maxConcurrent: 3 }),
        makeAccount("a2", { maxConcurrent: 3 }),
      ]);
      // Occupy a1 with 2 requests, a2 with 1
      const r1 = await pool.acquire({ accountId: "a1" });
      const r2 = await pool.acquire({ accountId: "a1" });
      const r3 = await pool.acquire({ accountId: "a2" });
      // Auto-select should pick a2 (load=1) over a1 (load=2)
      const auto = await pool.acquire();
      expect(auto.account.id).toBe("a2");
      r1.release();
      r2.release();
      r3.release();
      auto.release();
    });

    it("round-robins among tied accounts", async () => {
      const pool = new AccountPool([
        makeAccount("a1", { maxConcurrent: 2 }),
        makeAccount("a2", { maxConcurrent: 2 }),
      ]);
      const r1 = await pool.acquire();
      const r2 = await pool.acquire();
      // Both idle initially — should get different accounts via round-robin
      const ids = new Set([r1.account.id, r2.account.id]);
      expect(ids.size).toBe(2);
      r1.release();
      r2.release();
    });
  });

  describe("explicit account selection", () => {
    it("routes to specified account", async () => {
      const pool = new AccountPool([
        makeAccount("a1"),
        makeAccount("a2"),
      ]);
      const result = await pool.acquire({ accountId: "a2" });
      expect(result.account.id).toBe("a2");
      result.release();
    });

    it("rejects for nonexistent account", async () => {
      const pool = new AccountPool([makeAccount("a1")]);
      await expect(
        pool.acquire({ accountId: "nope" }),
      ).rejects.toThrow(AccountPoolError);
      try {
        await pool.acquire({ accountId: "nope" });
      } catch (err) {
        expect((err as AccountPoolError).code).toBe("account_not_found");
      }
    });
  });

  describe("disabled accounts", () => {
    it("excludes disabled accounts from auto-selection", async () => {
      const pool = new AccountPool([
        makeAccount("a1", { enabled: false }),
        makeAccount("a2"),
      ]);
      const result = await pool.acquire();
      expect(result.account.id).toBe("a2");
      result.release();
    });

    it("rejects explicit request for disabled account", async () => {
      const pool = new AccountPool([
        makeAccount("a1", { enabled: false }),
      ]);
      await expect(
        pool.acquire({ accountId: "a1" }),
      ).rejects.toThrow(AccountPoolError);
      try {
        await pool.acquire({ accountId: "a1" });
      } catch (err) {
        expect((err as AccountPoolError).code).toBe("account_not_found");
      }
    });

    it("returns no_accounts when all are disabled", async () => {
      const pool = new AccountPool([
        makeAccount("a1", { enabled: false }),
        makeAccount("a2", { enabled: false }),
      ]);
      await expect(pool.acquire()).rejects.toThrow(AccountPoolError);
      try {
        await pool.acquire();
      } catch (err) {
        expect((err as AccountPoolError).code).toBe("no_accounts");
      }
    });
  });

  describe("queue timeout", () => {
    it("rejects after timeout when account is busy", async () => {
      const pool = new AccountPool([makeAccount("a1")]);
      const first = await pool.acquire();

      await expect(
        pool.acquire({ timeoutMs: 50 }),
      ).rejects.toThrow("Queue timeout");

      try {
        await pool.acquire({ timeoutMs: 50 });
      } catch (err) {
        expect((err as AccountPoolError).code).toBe("queue_timeout");
      }

      first.release();
    });

    it("dispatches before timeout if slot frees up", async () => {
      const pool = new AccountPool([makeAccount("a1")]);
      const first = await pool.acquire();

      const secondPromise = pool.acquire({ timeoutMs: 5000 });
      // Release quickly
      setTimeout(() => first.release(), 10);
      const second = await secondPromise;
      expect(second.account.id).toBe("a1");
      second.release();
    });
  });

  describe("FIFO queue order", () => {
    it("dispatches queued requests in order", async () => {
      const pool = new AccountPool([makeAccount("a1")]);
      const first = await pool.acquire();

      const order: number[] = [];
      const p1 = pool.acquire().then((r) => {
        order.push(1);
        r.release();
      });
      const p2 = pool.acquire().then((r) => {
        order.push(2);
        r.release();
      });

      first.release();
      await Promise.all([p1, p2]);
      expect(order).toEqual([1, 2]);
    });
  });

  describe("double release safety", () => {
    it("ignores second release call", async () => {
      const pool = new AccountPool([makeAccount("a1")]);
      const { release } = await pool.acquire();
      release();
      release(); // should not throw or double-decrement
      const second = await pool.acquire();
      second.release();
    });
  });
});
