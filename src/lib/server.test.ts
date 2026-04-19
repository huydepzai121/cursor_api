import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { startBridgeServer } from "./server.js";
import type { BridgeConfig } from "./config.js";

vi.mock("./cursor-cli.js", () => ({
  listCursorCliModels: vi.fn().mockResolvedValue([
    { id: "claude-3-opus", name: "Claude 3 Opus" },
    { id: "claude-3-sonnet", name: "Claude 3 Sonnet" },
  ]),
}));

vi.mock("./process.js", () => ({
  run: vi.fn().mockResolvedValue({
    code: 0,
    stdout: "Hello from agent",
    stderr: "",
  }),
  runStreaming: vi.fn().mockImplementation((_cmd, _args, opts) => {
    // Simulate streaming response
    if (opts.onLine) {
      opts.onLine(
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "text", text: "Hello" }] },
        }),
      );
      opts.onLine(JSON.stringify({ type: "result", subtype: "success" }));
    }
    return Promise.resolve({ code: 0, stderr: "" });
  }),
}));

vi.mock("./request-log.js", () => ({
  logIncoming: vi.fn(),
  logTrafficRequest: vi.fn(),
  logTrafficResponse: vi.fn(),
  logAgentError: vi.fn().mockReturnValue("agent error"),
  appendSessionLine: vi.fn(),
}));

const tmpLogPath = "/tmp/cursor-proxy-test-sessions.log";

function createTestConfig(overrides: Partial<BridgeConfig> = {}): BridgeConfig {
  return {
    agentBin: "agent",
    host: "127.0.0.1",
    port: 0, // Let OS assign a free port
    defaultModel: "auto",
    mode: "ask",
    force: false,
    approveMcps: false,
    strictModel: true,
    workspace: process.cwd(),
    timeoutMs: 30_000,
    sessionsLogPath: tmpLogPath,
    chatOnlyWorkspace: true,
    verbose: false,
    maxMode: false,
    freeMode: false,
    accountsConfigPath: "/tmp/nonexistent-accounts.json",
    ...overrides,
  };
}

async function fetchServer(
  server: http.Server,
  path: string,
  options: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; body: string }> {
  const port = (server.address() as { port: number })?.port;
  const url = `http://127.0.0.1:${port}${path}`;

  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe("startBridgeServer", () => {
  let server: http.Server;

  afterEach(() => {
    if (server) {
      server.close();
    }
  });

  it("responds 200 on GET /health", async () => {
    server = startBridgeServer({
      version: "0.1.0",
      config: createTestConfig(),
    });
    await new Promise<void>((resolve) =>
      server.on("listening", () => resolve()),
    );

    const { status, body } = await fetchServer(server, "/health");
    expect(status).toBe(200);
    const data = JSON.parse(body);
    expect(data.ok).toBe(true);
    expect(data.version).toBe("0.1.0");
    expect(data.defaultModel).toBe("auto");
  });

  it("responds 200 on GET /v1/models", async () => {
    server = startBridgeServer({
      version: "0.1.0",
      config: createTestConfig(),
    });
    await new Promise<void>((resolve) =>
      server.on("listening", () => resolve()),
    );

    const { status, body } = await fetchServer(server, "/v1/models");
    expect(status).toBe(200);
    const data = JSON.parse(body);
    expect(data.object).toBe("list");
    expect(data.data).toHaveLength(2);
    expect(data.data[0].id).toBe("claude-3-opus");
  });

  it("returns 401 when requiredKey is set and Authorization is missing", async () => {
    server = startBridgeServer({
      version: "0.1.0",
      config: createTestConfig({ requiredKey: "sk-secret" }),
    });
    await new Promise<void>((resolve) =>
      server.on("listening", () => resolve()),
    );

    const { status, body } = await fetchServer(server, "/health");
    expect(status).toBe(401);
    const data = JSON.parse(body);
    expect(data.error.message).toBe("Invalid API key");
  });

  it("returns 200 when requiredKey matches Authorization", async () => {
    server = startBridgeServer({
      version: "0.1.0",
      config: createTestConfig({ requiredKey: "sk-secret" }),
    });
    await new Promise<void>((resolve) =>
      server.on("listening", () => resolve()),
    );

    const { status } = await fetchServer(server, "/health", {
      headers: { Authorization: "Bearer sk-secret" },
    });
    expect(status).toBe(200);
  });

  it("returns 404 for unknown path", async () => {
    server = startBridgeServer({
      version: "0.1.0",
      config: createTestConfig(),
    });
    await new Promise<void>((resolve) =>
      server.on("listening", () => resolve()),
    );

    const { status, body } = await fetchServer(server, "/unknown");
    expect(status).toBe(404);
    const data = JSON.parse(body);
    expect(data.error.code).toBe("not_found");
  });

  it("returns 200 for POST /v1/chat/completions (non-streaming)", async () => {
    server = startBridgeServer({
      version: "0.1.0",
      config: createTestConfig(),
    });
    await new Promise<void>((resolve) =>
      server.on("listening", () => resolve()),
    );

    const { status, body } = await fetchServer(server, "/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "claude-3-opus",
        messages: [{ role: "user", content: "Hi" }],
      }),
    });
    expect(status).toBe(200);
    const data = JSON.parse(body);
    expect(data.object).toBe("chat.completion");
    expect(data.choices[0].message.content).toBe("Hello from agent");
  });

  describe("multi-account mode", () => {
    let tmpAccountsDir: string;
    let tmpAccountsPath: string;

    beforeEach(() => {
      tmpAccountsDir = fs.mkdtempSync(path.join(os.tmpdir(), "proxy-test-"));
      tmpAccountsPath = path.join(tmpAccountsDir, "accounts.json");
    });

    afterEach(() => {
      try {
        fs.rmSync(tmpAccountsDir, { recursive: true, force: true });
      } catch { /* ignore */ }
    });

    it("passes account apiKey to agent in multi-account mode", async () => {
      const { run } = await import("./process.js");
      fs.writeFileSync(tmpAccountsPath, JSON.stringify({
        accounts: [
          { id: "acct1", apiKey: "key_acct1", maxConcurrent: 1, enabled: true },
        ],
      }));

      server = startBridgeServer({
        version: "0.1.0",
        config: createTestConfig({ accountsConfigPath: tmpAccountsPath }),
      });
      await new Promise<void>((resolve) =>
        server.on("listening", () => resolve()),
      );

      const { status } = await fetchServer(server, "/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "claude-3-opus",
          messages: [{ role: "user", content: "Hi" }],
        }),
      });
      expect(status).toBe(200);
      // Verify the mocked run was called with apiKey
      expect(run).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({ apiKey: "key_acct1" }),
      );
    });

    it("routes to correct account via X-Cursor-Account header", async () => {
      const { run } = await import("./process.js");
      fs.writeFileSync(tmpAccountsPath, JSON.stringify({
        accounts: [
          { id: "acct1", apiKey: "key_acct1", maxConcurrent: 1, enabled: true },
          { id: "acct2", apiKey: "key_acct2", maxConcurrent: 1, enabled: true },
        ],
      }));

      server = startBridgeServer({
        version: "0.1.0",
        config: createTestConfig({ accountsConfigPath: tmpAccountsPath }),
      });
      await new Promise<void>((resolve) =>
        server.on("listening", () => resolve()),
      );

      const { status } = await fetchServer(server, "/v1/chat/completions", {
        method: "POST",
        headers: { "x-cursor-account": "acct2" },
        body: JSON.stringify({
          model: "claude-3-opus",
          messages: [{ role: "user", content: "Hi" }],
        }),
      });
      expect(status).toBe(200);
      expect(run).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({ apiKey: "key_acct2" }),
      );
    });

    it("passes account apiKey to agent for POST /v1/messages", async () => {
      const { run } = await import("./process.js");
      fs.writeFileSync(tmpAccountsPath, JSON.stringify({
        accounts: [
          { id: "acct1", apiKey: "key_acct1", maxConcurrent: 1, enabled: true },
        ],
      }));

      server = startBridgeServer({
        version: "0.1.0",
        config: createTestConfig({ accountsConfigPath: tmpAccountsPath }),
      });
      await new Promise<void>((resolve) =>
        server.on("listening", () => resolve()),
      );

      const { status } = await fetchServer(server, "/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "claude-3-opus",
          max_tokens: 1024,
          messages: [{ role: "user", content: "Hi" }],
        }),
      });
      expect(status).toBe(200);
      expect(run).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({ apiKey: "key_acct1" }),
      );
    });

    it("returns 404 when X-Cursor-Account references nonexistent account", async () => {
      fs.writeFileSync(tmpAccountsPath, JSON.stringify({
        accounts: [
          { id: "acct1", apiKey: "key_acct1", maxConcurrent: 1, enabled: true },
        ],
      }));

      server = startBridgeServer({
        version: "0.1.0",
        config: createTestConfig({ accountsConfigPath: tmpAccountsPath }),
      });
      await new Promise<void>((resolve) =>
        server.on("listening", () => resolve()),
      );

      const { status, body } = await fetchServer(server, "/v1/chat/completions", {
        method: "POST",
        headers: { "x-cursor-account": "nonexistent" },
        body: JSON.stringify({
          model: "claude-3-opus",
          messages: [{ role: "user", content: "Hi" }],
        }),
      });
      expect(status).toBe(404);
      const data = JSON.parse(body);
      expect(data.error.code).toBe("account_not_found");
    });
  });
});
