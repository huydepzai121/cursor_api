import { describe, expect, it, vi } from "vitest";

import {
  deriveBridgeKey,
  handleGrpcChatCompletion,
  parseMessages,
  buildMcpToolDefinitions,
  type OpenAIMessage,
  type OpenAIToolDef,
} from "./cursor-grpc.js";

// Mock the bridge spawner so handleGrpcChatCompletion doesn't spawn real processes
vi.mock("./h2-bridge-spawn.js", () => ({
  spawnBridge: vi.fn(),
  frameConnectMessage: vi.fn((data: Uint8Array) => data),
}));

describe("parseMessages", () => {
  it("extracts system prompt from system messages", () => {
    const messages: OpenAIMessage[] = [
      { role: "system", content: "You are a cat." },
      { role: "user", content: "Hello" },
    ];
    const result = parseMessages(messages);
    expect(result.systemPrompt).toBe("You are a cat.");
    expect(result.userText).toBe("Hello");
  });

  it("joins multiple system messages", () => {
    const messages: OpenAIMessage[] = [
      { role: "system", content: "Rule 1" },
      { role: "system", content: "Rule 2" },
      { role: "user", content: "Hi" },
    ];
    const result = parseMessages(messages);
    expect(result.systemPrompt).toBe("Rule 1\nRule 2");
  });

  it("uses default system prompt when none provided", () => {
    const messages: OpenAIMessage[] = [
      { role: "user", content: "Hello" },
    ];
    const result = parseMessages(messages);
    expect(result.systemPrompt).toBe("You are a helpful assistant.");
  });

  it("pairs user/assistant messages into turns", () => {
    const messages: OpenAIMessage[] = [
      { role: "user", content: "Q1" },
      { role: "assistant", content: "A1" },
      { role: "user", content: "Q2" },
    ];
    const result = parseMessages(messages);
    expect(result.turns).toEqual([{ userText: "Q1", assistantText: "A1" }]);
    expect(result.userText).toBe("Q2");
  });

  it("handles consecutive user messages without assistant response", () => {
    const messages: OpenAIMessage[] = [
      { role: "user", content: "First" },
      { role: "user", content: "Second" },
    ];
    const result = parseMessages(messages);
    expect(result.turns).toEqual([{ userText: "First", assistantText: "" }]);
    expect(result.userText).toBe("Second");
  });

  it("extracts tool results from tool role messages", () => {
    const messages: OpenAIMessage[] = [
      { role: "user", content: "Call tool" },
      { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "fn", arguments: "{}" } }] },
      { role: "tool", content: "result data", tool_call_id: "tc1" },
    ];
    const result = parseMessages(messages);
    expect(result.toolResults).toEqual([
      { toolCallId: "tc1", content: "result data" },
    ]);
  });

  it("handles messages with only tool results (no new user text)", () => {
    const messages: OpenAIMessage[] = [
      { role: "user", content: "Call tool" },
      { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "fn", arguments: "{}" } }] },
      { role: "tool", content: "result", tool_call_id: "tc1" },
    ];
    const result = parseMessages(messages);
    expect(result.toolResults).toHaveLength(1);
    // userText is empty because user/assistant were paired, and pairs.pop()
    // is skipped when toolResults.length > 0 (tool resume path)
    expect(result.userText).toBe("");
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0].userText).toBe("Call tool");
  });

  it("handles null content gracefully", () => {
    const messages: OpenAIMessage[] = [
      { role: "user", content: null },
    ];
    const result = parseMessages(messages);
    expect(result.userText).toBe("");
  });
});

describe("deriveBridgeKey", () => {
  it("produces stable key across initial request and tool-result follow-up", () => {
    const baseMessages: OpenAIMessage[] = [
      { role: "system", content: "You are helpful" },
      { role: "user", content: "Use the tool" },
    ];

    const followUpMessages: OpenAIMessage[] = [
      { role: "system", content: "You are helpful" },
      { role: "user", content: "Use the tool" },
      { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "fn", arguments: "{}" } }] },
      { role: "tool", content: "result", tool_call_id: "tc1" },
    ];

    const key1 = deriveBridgeKey("gpt-4", baseMessages);
    const key2 = deriveBridgeKey("gpt-4", followUpMessages);
    expect(key1).toBe(key2);
  });

  it("produces different keys for different models", () => {
    const messages: OpenAIMessage[] = [
      { role: "user", content: "Hello" },
    ];
    const key1 = deriveBridgeKey("gpt-4", messages);
    const key2 = deriveBridgeKey("claude-3", messages);
    expect(key1).not.toBe(key2);
  });

  it("produces different keys for different messages", () => {
    const key1 = deriveBridgeKey("gpt-4", [
      { role: "user", content: "Hello" },
    ]);
    const key2 = deriveBridgeKey("gpt-4", [
      { role: "user", content: "Goodbye" },
    ]);
    expect(key1).not.toBe(key2);
  });

  it("handles empty message array", () => {
    const key = deriveBridgeKey("gpt-4", []);
    expect(key).toHaveLength(32);
  });

  it("returns 32-char hex string", () => {
    const key = deriveBridgeKey("model", [
      { role: "user", content: "test" },
    ]);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("buildMcpToolDefinitions", () => {
  it("converts OpenAI tool definitions to MCP format", () => {
    const tools: OpenAIToolDef[] = [
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Get current weather",
          parameters: {
            type: "object",
            properties: { location: { type: "string" } },
            required: ["location"],
          },
        },
      },
    ];
    const result = buildMcpToolDefinitions(tools);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("get_weather");
    expect(result[0].description).toBe("Get current weather");
    expect(result[0].providerIdentifier).toBe("opencode");
    expect(result[0].toolName).toBe("get_weather");
    expect(result[0].inputSchema).toBeInstanceOf(Uint8Array);
    expect(result[0].inputSchema.length).toBeGreaterThan(0);
  });

  it("handles tool without parameters", () => {
    const tools: OpenAIToolDef[] = [
      {
        type: "function",
        function: { name: "no_params" },
      },
    ];
    const result = buildMcpToolDefinitions(tools);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("no_params");
    expect(result[0].inputSchema).toBeInstanceOf(Uint8Array);
  });

  it("handles empty tools array", () => {
    expect(buildMcpToolDefinitions([])).toEqual([]);
  });

  it("uses empty description when none provided", () => {
    const tools: OpenAIToolDef[] = [
      { type: "function", function: { name: "fn" } },
    ];
    const result = buildMcpToolDefinitions(tools);
    expect(result[0].description).toBe("");
  });
});

describe("handleGrpcChatCompletion", () => {
  it("returns 400 when no user message found", async () => {
    let statusCode = 0;
    let body = "";
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn((chunk: string) => { body += chunk; }),
      end: vi.fn((data?: string) => {
        if (data) body += data;
        res.writableEnded = true;
      }),
    };
    // Intercept json() output via writeHead
    res.writeHead.mockImplementation((code: number) => {
      statusCode = code;
    });

    await handleGrpcChatCompletion(
      res as any,
      {
        model: "gpt-4",
        messages: [{ role: "system", content: "You are helpful" }],
      },
      "access-token",
      "gpt-4",
    );

    // The json() helper calls writeHead with status code, then end with JSON body
    expect(statusCode).toBe(400);
    expect(body).toContain("No user message found");
  });
});
