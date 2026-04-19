import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearTokenCache,
  getAccessToken,
  saveAccountTokens,
} from "./auth-store.js";
import { refreshCursorToken } from "./cursor-auth.js";

vi.mock("./cursor-auth.js", () => ({
  refreshCursorToken: vi.fn().mockResolvedValue({
    accessToken: "refreshed-access",
    refreshToken: "refreshed-refresh",
    expires: Date.now() + 7200 * 1000,
  }),
}));

describe("auth-store", () => {
  let tmpDir: string;
  let configPath: string;

  beforeEach(() => {
    clearTokenCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "auth-store-test-"));
    configPath = path.join(tmpDir, "accounts.json");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("getAccessToken", () => {
    it("returns token directly when not expired", async () => {
      const oauth = {
        accessToken: "valid-token",
        refreshToken: "ref",
        expires: Date.now() + 3600 * 1000,
      };
      const token = await getAccessToken("acct-1", oauth, configPath);
      expect(token).toBe("valid-token");
    });

    it("refreshes when token is expired", async () => {
      const oauth = {
        accessToken: "expired-token",
        refreshToken: "ref",
        expires: Date.now() - 1000,
      };
      fs.writeFileSync(
        configPath,
        JSON.stringify({ accounts: [{ id: "acct-1", oauth }] }),
      );
      const token = await getAccessToken("acct-1", oauth, configPath);
      expect(token).toBe("refreshed-access");

      // Verify tokens persisted to file
      const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
      expect(saved.accounts[0].oauth.accessToken).toBe("refreshed-access");
    });

    it("deduplicates concurrent refreshes for the same account", async () => {
      vi.mocked(refreshCursorToken).mockClear();
      const oauth = {
        accessToken: "expired",
        refreshToken: "ref",
        expires: Date.now() - 1000,
      };
      fs.writeFileSync(
        configPath,
        JSON.stringify({ accounts: [{ id: "acct-1", oauth }] }),
      );

      const [t1, t2, t3] = await Promise.all([
        getAccessToken("acct-1", oauth, configPath),
        getAccessToken("acct-1", oauth, configPath),
        getAccessToken("acct-1", oauth, configPath),
      ]);

      expect(t1).toBe("refreshed-access");
      expect(t2).toBe("refreshed-access");
      expect(t3).toBe("refreshed-access");
      expect(refreshCursorToken).toHaveBeenCalledTimes(1);
    });

    it("propagates refresh error and allows retry on next call", async () => {
      vi.mocked(refreshCursorToken).mockClear();
      vi.mocked(refreshCursorToken).mockRejectedValueOnce(
        new Error("network failure"),
      );

      const oauth = {
        accessToken: "expired",
        refreshToken: "ref",
        expires: Date.now() - 1000,
      };
      fs.writeFileSync(
        configPath,
        JSON.stringify({ accounts: [{ id: "acct-err", oauth }] }),
      );

      // First call should fail
      await expect(
        getAccessToken("acct-err", oauth, configPath),
      ).rejects.toThrow("network failure");

      // Reset mock to succeed on next call
      vi.mocked(refreshCursorToken).mockResolvedValueOnce({
        accessToken: "recovered-access",
        refreshToken: "recovered-refresh",
        expires: Date.now() + 7200 * 1000,
      });

      // Second call should succeed (pending promise was cleaned up)
      const token = await getAccessToken("acct-err", oauth, configPath);
      expect(token).toBe("recovered-access");
    });
  });

  describe("persistTokens error handling", () => {
    it("does not throw when config file has no matching account", async () => {
      const oauth = {
        accessToken: "expired",
        refreshToken: "ref",
        expires: Date.now() - 1000,
      };
      // Write config with different account ID — persistTokens won't find "acct-miss"
      fs.writeFileSync(
        configPath,
        JSON.stringify({ accounts: [{ id: "other", oauth }] }),
      );

      // Should not throw even though account not found in file
      const token = await getAccessToken("acct-miss", oauth, configPath);
      expect(token).toBe("refreshed-access");
    });

    it("does not throw when config file is corrupted JSON", async () => {
      const oauth = {
        accessToken: "expired",
        refreshToken: "ref",
        expires: Date.now() - 1000,
      };
      fs.writeFileSync(configPath, "not valid json{{{");

      // persistTokens catches the error, getAccessToken still returns
      const token = await getAccessToken("acct-corrupt", oauth, configPath);
      expect(token).toBe("refreshed-access");
    });
  });

  describe("saveAccountTokens", () => {
    it("creates new accounts.json when file does not exist", () => {
      const tokens = {
        accessToken: "a",
        refreshToken: "r",
        expires: 9999999999999,
      };
      saveAccountTokens("test-id", tokens, configPath);

      const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
      expect(saved.accounts).toHaveLength(1);
      expect(saved.accounts[0].id).toBe("test-id");
      expect(saved.accounts[0].oauth.accessToken).toBe("a");
      expect(saved.accounts[0].enabled).toBe(true);
    });

    it("updates existing account in accounts.json", () => {
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          accounts: [
            { id: "existing", apiKey: "k1", maxConcurrent: 2, enabled: true },
          ],
        }),
      );

      const tokens = {
        accessToken: "new-a",
        refreshToken: "new-r",
        expires: 9999999999999,
      };
      saveAccountTokens("existing", tokens, configPath);

      const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
      expect(saved.accounts).toHaveLength(1);
      expect(saved.accounts[0].apiKey).toBe("k1"); // preserved
      expect(saved.accounts[0].oauth.accessToken).toBe("new-a");
    });

    it("adds new account to existing accounts.json", () => {
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          accounts: [{ id: "a1", apiKey: "k1" }],
        }),
      );

      const tokens = {
        accessToken: "a",
        refreshToken: "r",
        expires: 9999999999999,
      };
      saveAccountTokens("a2", tokens, configPath);

      const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
      expect(saved.accounts).toHaveLength(2);
      expect(saved.accounts[1].id).toBe("a2");
    });
  });
});
