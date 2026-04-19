import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAccountsConfig } from "./accounts-config.js";

describe("loadAccountsConfig", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-config-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeConfig(data: unknown): string {
    const filePath = path.join(tmpDir, "accounts.json");
    fs.writeFileSync(filePath, JSON.stringify(data));
    return filePath;
  }

  it("returns undefined when file does not exist", () => {
    const result = loadAccountsConfig(path.join(tmpDir, "nonexistent.json"));
    expect(result).toBeUndefined();
  });

  it("parses valid config with defaults", () => {
    const filePath = writeConfig({
      accounts: [{ id: "acct-1", apiKey: "cur_xxx" }],
    });
    const result = loadAccountsConfig(filePath);
    expect(result).toBeDefined();
    expect(result!.accounts).toHaveLength(1);
    expect(result!.accounts[0]).toEqual({
      id: "acct-1",
      apiKey: "cur_xxx",
      maxConcurrent: 1,
      enabled: true,
    });
  });

  it("parses valid config with all fields", () => {
    const filePath = writeConfig({
      accounts: [
        { id: "a1", apiKey: "k1", maxConcurrent: 3, enabled: false },
        { id: "a2", apiKey: "k2", maxConcurrent: 2, enabled: true },
      ],
      routing: { keyMap: { "sk-abc": "a1" } },
    });
    const result = loadAccountsConfig(filePath);
    expect(result).toBeDefined();
    expect(result!.accounts).toHaveLength(2);
    expect(result!.accounts[0].maxConcurrent).toBe(3);
    expect(result!.accounts[0].enabled).toBe(false);
    expect(result!.routing?.keyMap).toEqual({ "sk-abc": "a1" });
  });

  it("throws on malformed JSON", () => {
    const filePath = path.join(tmpDir, "accounts.json");
    fs.writeFileSync(filePath, "not json{{{");
    expect(() => loadAccountsConfig(filePath)).toThrow("invalid JSON");
  });

  it("throws when accounts is not an array", () => {
    const filePath = writeConfig({ accounts: "bad" });
    expect(() => loadAccountsConfig(filePath)).toThrow(
      '"accounts" must be an array',
    );
  });

  it("throws when account missing id", () => {
    const filePath = writeConfig({
      accounts: [{ apiKey: "k1" }],
    });
    expect(() => loadAccountsConfig(filePath)).toThrow(
      'missing required field "id"',
    );
  });

  it("throws when account id is whitespace-only", () => {
    const filePath = writeConfig({
      accounts: [{ id: "  ", apiKey: "k1" }],
    });
    expect(() => loadAccountsConfig(filePath)).toThrow(
      'missing required field "id"',
    );
  });

  it("throws when account has neither apiKey nor oauth", () => {
    const filePath = writeConfig({
      accounts: [{ id: "a1" }],
    });
    expect(() => loadAccountsConfig(filePath)).toThrow(
      'must have at least "apiKey" or "oauth"',
    );
  });

  it("throws when account has whitespace-only apiKey and no oauth", () => {
    const filePath = writeConfig({
      accounts: [{ id: "a1", apiKey: "   " }],
    });
    expect(() => loadAccountsConfig(filePath)).toThrow(
      'must have at least "apiKey" or "oauth"',
    );
  });

  it("accepts account with oauth only (no apiKey)", () => {
    const filePath = writeConfig({
      accounts: [{
        id: "a1",
        oauth: { accessToken: "tok", refreshToken: "ref", expires: Date.now() + 3600000 },
      }],
    });
    const result = loadAccountsConfig(filePath);
    expect(result).toBeDefined();
    expect(result!.accounts[0].apiKey).toBeUndefined();
    expect(result!.accounts[0].oauth).toBeDefined();
    expect(result!.accounts[0].oauth!.accessToken).toBe("tok");
  });

  it("accepts account with both apiKey and oauth", () => {
    const filePath = writeConfig({
      accounts: [{
        id: "a1",
        apiKey: "k1",
        oauth: { accessToken: "tok", refreshToken: "ref", expires: Date.now() + 3600000 },
      }],
    });
    const result = loadAccountsConfig(filePath);
    expect(result!.accounts[0].apiKey).toBe("k1");
    expect(result!.accounts[0].oauth).toBeDefined();
  });

  it("rejects account with invalid oauth (missing fields)", () => {
    const filePath = writeConfig({
      accounts: [{ id: "a1", oauth: { accessToken: "tok" } }],
    });
    expect(() => loadAccountsConfig(filePath)).toThrow(
      'must have at least "apiKey" or "oauth"',
    );
  });

  it("throws on duplicate account IDs", () => {
    const filePath = writeConfig({
      accounts: [
        { id: "a1", apiKey: "k1" },
        { id: "a1", apiKey: "k2" },
      ],
    });
    expect(() => loadAccountsConfig(filePath)).toThrow(
      'duplicate account id "a1"',
    );
  });

  it("returns undefined with warning for empty accounts array", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const filePath = writeConfig({ accounts: [] });
    const result = loadAccountsConfig(filePath);
    expect(result).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("empty accounts array"),
    );
    warnSpy.mockRestore();
  });

  it("defaults maxConcurrent to 1 for invalid values", () => {
    const filePath = writeConfig({
      accounts: [{ id: "a1", apiKey: "k1", maxConcurrent: -1 }],
    });
    const result = loadAccountsConfig(filePath);
    expect(result!.accounts[0].maxConcurrent).toBe(1);
  });

  it("handles config without routing section", () => {
    const filePath = writeConfig({
      accounts: [{ id: "a1", apiKey: "k1" }],
    });
    const result = loadAccountsConfig(filePath);
    expect(result!.routing).toBeUndefined();
  });

  it("throws when keyMap references unknown account ID", () => {
    const filePath = writeConfig({
      accounts: [{ id: "a1", apiKey: "k1" }],
      routing: { keyMap: { "sk-client": "nonexistent" } },
    });
    expect(() => loadAccountsConfig(filePath)).toThrow(
      'references unknown account "nonexistent"',
    );
  });
});
