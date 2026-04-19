import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authLogin, openBrowser } from "./auth-cli.js";
import * as cursorAuth from "./cursor-auth.js";
import { execFile } from "node:child_process";
import { platform } from "node:os";

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

vi.mock("node:os", async (importOriginal) => {
  const orig = await importOriginal<typeof os>();
  return {
    ...orig,
    platform: vi.fn().mockReturnValue("darwin"),
  };
});

vi.mock("./cursor-auth.js", async (importOriginal) => {
  const orig = await importOriginal<typeof cursorAuth>();
  return {
    ...orig,
    generateCursorAuthParams: vi.fn().mockResolvedValue({
      verifier: "test-verifier",
      challenge: "test-challenge",
      uuid: "test-uuid",
      loginUrl: "https://cursor.com/loginDeepControl?challenge=test",
    }),
    pollCursorAuth: vi.fn().mockResolvedValue({
      accessToken: "test-access-token",
      refreshToken: "test-refresh-token",
    }),
  };
});

describe("authLogin", () => {
  let tmpDir: string;
  let configPath: string;

  beforeEach(() => {
    vi.mocked(cursorAuth.generateCursorAuthParams).mockClear();
    vi.mocked(cursorAuth.pollCursorAuth).mockClear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "auth-cli-test-"));
    configPath = path.join(tmpDir, "accounts.json");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("saves tokens to accounts.json after successful login", async () => {
    await authLogin("test-account", configPath);

    const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
    expect(saved.accounts).toHaveLength(1);
    expect(saved.accounts[0].id).toBe("test-account");
    expect(saved.accounts[0].oauth.accessToken).toBe("test-access-token");
    expect(saved.accounts[0].oauth.refreshToken).toBe("test-refresh-token");
    expect(saved.accounts[0].oauth.expires).toBeGreaterThan(Date.now());
  });

  it("calls generateCursorAuthParams and pollCursorAuth", async () => {
    await authLogin("acct", configPath);

    expect(cursorAuth.generateCursorAuthParams).toHaveBeenCalledTimes(1);
    expect(cursorAuth.pollCursorAuth).toHaveBeenCalledWith(
      "test-uuid",
      "test-verifier",
    );
  });
});

describe("openBrowser", () => {
  beforeEach(() => {
    vi.mocked(execFile).mockClear();
  });

  it("calls 'open' on macOS", () => {
    vi.mocked(platform).mockReturnValue("darwin");
    openBrowser("https://example.com");
    expect(execFile).toHaveBeenCalledWith(
      "open",
      ["https://example.com"],
      expect.any(Function),
    );
  });

  it("calls 'xdg-open' on Linux", () => {
    vi.mocked(platform).mockReturnValue("linux");
    openBrowser("https://example.com");
    expect(execFile).toHaveBeenCalledWith(
      "xdg-open",
      ["https://example.com"],
      expect.any(Function),
    );
  });

  it("calls 'cmd /c start' on Windows", () => {
    vi.mocked(platform).mockReturnValue("win32");
    openBrowser("https://example.com");
    expect(execFile).toHaveBeenCalledWith(
      "cmd",
      ["/c", "start", "", "https://example.com"],
      expect.any(Function),
    );
  });
});
