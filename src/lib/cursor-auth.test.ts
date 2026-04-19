import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  generateCursorAuthParams,
  generatePKCE,
  getTokenExpiry,
  pollCursorAuth,
  refreshCursorToken,
} from "./cursor-auth.js";

describe("getTokenExpiry", () => {
  it("extracts exp from valid JWT and subtracts 5-minute margin", () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
    const token = `header.${payload}.signature`;
    expect(getTokenExpiry(token)).toBe(exp * 1000 - 5 * 60 * 1000);
  });

  it("falls back to 1 hour when token is not a JWT", () => {
    const before = Date.now();
    const result = getTokenExpiry("not-a-jwt");
    expect(result).toBeGreaterThanOrEqual(before + 3600 * 1000 - 100);
    expect(result).toBeLessThanOrEqual(Date.now() + 3600 * 1000 + 100);
  });

  it("falls back when JWT payload has no exp", () => {
    const payload = Buffer.from(JSON.stringify({ sub: "user" })).toString(
      "base64url",
    );
    const token = `h.${payload}.s`;
    const before = Date.now();
    expect(getTokenExpiry(token)).toBeGreaterThanOrEqual(
      before + 3600 * 1000 - 100,
    );
  });

  it("falls back for malformed base64 payload", () => {
    const before = Date.now();
    const result = getTokenExpiry("a.!!!invalid!!!.b");
    expect(result).toBeGreaterThanOrEqual(before + 3600 * 1000 - 100);
  });
});

describe("generatePKCE", () => {
  it("returns verifier and challenge as base64url strings", async () => {
    const { verifier, challenge } = await generatePKCE();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("challenge is SHA-256 of verifier", async () => {
    const { verifier, challenge } = await generatePKCE();
    const data = new TextEncoder().encode(verifier);
    const hash = await crypto.subtle.digest("SHA-256", data);
    expect(Buffer.from(hash).toString("base64url")).toBe(challenge);
  });
});

describe("generateCursorAuthParams", () => {
  it("returns loginUrl pointing to cursor.com/loginDeepControl with required params", async () => {
    const params = await generateCursorAuthParams();
    const url = new URL(params.loginUrl);
    expect(url.origin).toBe("https://cursor.com");
    expect(url.pathname).toBe("/loginDeepControl");
    expect(url.searchParams.get("challenge")).toBe(params.challenge);
    expect(url.searchParams.get("uuid")).toBe(params.uuid);
    expect(url.searchParams.get("mode")).toBe("login");
    expect(url.searchParams.get("redirectTarget")).toBe("cli");
  });

  it("returns verifier and challenge as valid base64url", async () => {
    const params = await generateCursorAuthParams();
    expect(params.verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(params.challenge).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(params.uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});

describe("pollCursorAuth", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("returns tokens on successful poll response", async () => {
    // First call 404, second call success
    fetchSpy
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: "acc-tok",
            refreshToken: "ref-tok",
          }),
          { status: 200 },
        ),
      );

    const result = await pollCursorAuth("uuid-1", "verifier-1");
    expect(result.accessToken).toBe("acc-tok");
    expect(result.refreshToken).toBe("ref-tok");
  });

  it("throws after 3 consecutive fetch errors", async () => {
    fetchSpy.mockRejectedValue(new Error("network error"));

    await expect(pollCursorAuth("uuid-1", "verifier-1")).rejects.toThrow(
      "Too many consecutive errors",
    );
    // Should have been called 3 times (3 consecutive errors)
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("throws on non-404/non-200 response", async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 500 }));

    // The 500 response throws "Poll failed: 500", which is caught and counts as error
    // After 3 consecutive errors it throws
    await expect(pollCursorAuth("uuid-1", "verifier-1")).rejects.toThrow(
      "Too many consecutive errors",
    );
  });
});

describe("refreshCursorToken", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("returns credentials on success", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          accessToken: "new-acc",
          refreshToken: "new-ref",
        }),
        { status: 200 },
      ),
    );

    const result = await refreshCursorToken("old-ref");
    expect(result.accessToken).toBe("new-acc");
    expect(result.refreshToken).toBe("new-ref");
    expect(result.expires).toBeGreaterThan(Date.now());
  });

  it("throws descriptive error on failed refresh", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("invalid token", { status: 401 }),
    );

    await expect(refreshCursorToken("bad-ref")).rejects.toThrow(
      "Cursor token refresh failed: invalid token",
    );
  });

  it("preserves original refreshToken when response has none", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          accessToken: "new-acc",
          refreshToken: "",
        }),
        { status: 200 },
      ),
    );

    const result = await refreshCursorToken("original-ref");
    expect(result.refreshToken).toBe("original-ref");
  });
});
