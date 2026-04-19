import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";

import type { AccountConfig } from "./accounts-config.js";
import { AccountPool, AccountPoolError } from "./account-pool.js";
import {
  poolErrorToStatus,
  resolveAccount,
  resolveRoutingMode,
} from "./account-routing.js";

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

function fakeReq(headers: Record<string, string> = {}): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

describe("resolveAccount", () => {
  it("routes by X-Cursor-Account header", async () => {
    const pool = new AccountPool([makeAccount("a1"), makeAccount("a2")]);
    const result = await resolveAccount(
      fakeReq({ "x-cursor-account": "a2" }),
      pool,
      undefined,
      5000,
    );
    expect(result.account.id).toBe("a2");
    result.release();
  });

  it("routes by API key mapping", async () => {
    const pool = new AccountPool([makeAccount("a1"), makeAccount("a2")]);
    const result = await resolveAccount(
      fakeReq({ authorization: "Bearer sk-client-abc" }),
      pool,
      { keyMap: { "sk-client-abc": "a1" } },
      5000,
    );
    expect(result.account.id).toBe("a1");
    result.release();
  });

  it("falls back to auto pool selection", async () => {
    const pool = new AccountPool([makeAccount("a1")]);
    const result = await resolveAccount(fakeReq(), pool, undefined, 5000);
    expect(result.account.id).toBe("a1");
    result.release();
  });

  it("header takes precedence over key mapping", async () => {
    const pool = new AccountPool([makeAccount("a1"), makeAccount("a2")]);
    const result = await resolveAccount(
      fakeReq({
        "x-cursor-account": "a2",
        authorization: "Bearer sk-maps-to-a1",
      }),
      pool,
      { keyMap: { "sk-maps-to-a1": "a1" } },
      5000,
    );
    expect(result.account.id).toBe("a2");
    result.release();
  });

  it("rejects when account not found via header", async () => {
    const pool = new AccountPool([makeAccount("a1")]);
    await expect(
      resolveAccount(
        fakeReq({ "x-cursor-account": "nope" }),
        pool,
        undefined,
        5000,
      ),
    ).rejects.toThrow(AccountPoolError);
  });

  it("rejects when disabled account requested via header", async () => {
    const pool = new AccountPool([makeAccount("a1", { enabled: false })]);
    await expect(
      resolveAccount(
        fakeReq({ "x-cursor-account": "a1" }),
        pool,
        undefined,
        5000,
      ),
    ).rejects.toThrow(AccountPoolError);
  });

  it("rejects when mapped account is disabled", async () => {
    const pool = new AccountPool([
      makeAccount("a1", { enabled: false }),
      makeAccount("a2"),
    ]);
    await expect(
      resolveAccount(
        fakeReq({ authorization: "Bearer sk-maps-to-a1" }),
        pool,
        { keyMap: { "sk-maps-to-a1": "a1" } },
        5000,
      ),
    ).rejects.toThrow(AccountPoolError);
  });

  it("rejects when mapped account does not exist", async () => {
    const pool = new AccountPool([makeAccount("a1")]);
    await expect(
      resolveAccount(
        fakeReq({ authorization: "Bearer sk-maps-to-gone" }),
        pool,
        { keyMap: { "sk-maps-to-gone": "nonexistent" } },
        5000,
      ),
    ).rejects.toThrow(AccountPoolError);
  });
});

describe("resolveRoutingMode", () => {
  it("routes to gRPC when account has oauth", () => {
    const account = makeAccount("a1", {
      apiKey: undefined,
      oauth: { accessToken: "tok", refreshToken: "ref", expires: Date.now() + 3600000 },
    });
    expect(resolveRoutingMode(account)).toBe("grpc");
  });

  it("routes to CLI when account has only apiKey", () => {
    expect(resolveRoutingMode(makeAccount("a1"))).toBe("cli");
  });

  it("routes to gRPC when account has both oauth and apiKey (oauth priority)", () => {
    const account = makeAccount("a1", {
      oauth: { accessToken: "tok", refreshToken: "ref", expires: Date.now() + 3600000 },
    });
    expect(resolveRoutingMode(account)).toBe("grpc");
  });

  it("returns cli when account is undefined", () => {
    expect(resolveRoutingMode(undefined)).toBe("cli");
  });
});

describe("poolErrorToStatus", () => {
  it("maps account_not_found to 404", () => {
    expect(
      poolErrorToStatus(new AccountPoolError("x", "account_not_found")),
    ).toBe(404);
  });

  it("maps no_accounts to 503", () => {
    expect(
      poolErrorToStatus(new AccountPoolError("x", "no_accounts")),
    ).toBe(503);
  });

  it("maps queue_timeout to 504", () => {
    expect(
      poolErrorToStatus(new AccountPoolError("x", "queue_timeout")),
    ).toBe(504);
  });
});
