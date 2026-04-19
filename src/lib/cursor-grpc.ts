/**
 * gRPC-direct proxy engine for Cursor API.
 * Translates OpenAI chat completion format ↔ Cursor's protobuf/HTTP2 Connect protocol.
 * Supports streaming, tool calling via MCP protocol, and multi-turn conversations.
 *
 * Ported from opencode-cursor/src/proxy.ts, adapted for Node.js + http.ServerResponse.
 */
import { randomUUID, createHash } from "node:crypto";
import type * as http from "node:http";

import {
  create,
  fromBinary,
  fromJson,
  type JsonValue,
  toBinary,
  toJson,
} from "@bufbuild/protobuf";
import { ValueSchema } from "@bufbuild/protobuf/wkt";

import {
  AgentClientMessageSchema,
  AgentRunRequestSchema,
  AgentServerMessageSchema,
  ClientHeartbeatSchema,
  ConversationActionSchema,
  ConversationStateStructureSchema,
  ConversationStepSchema,
  AgentConversationTurnStructureSchema,
  ConversationTurnStructureSchema,
  AssistantMessageSchema,
  BackgroundShellSpawnResultSchema,
  DeleteResultSchema,
  DeleteRejectedSchema,
  DiagnosticsResultSchema,
  ExecClientMessageSchema,
  FetchErrorSchema,
  FetchResultSchema,
  GetBlobResultSchema,
  GrepErrorSchema,
  GrepResultSchema,
  KvClientMessageSchema,
  LsRejectedSchema,
  LsResultSchema,
  McpErrorSchema,
  McpResultSchema,
  McpSuccessSchema,
  McpTextContentSchema,
  McpToolDefinitionSchema,
  McpToolNotFoundSchema,
  McpToolResultContentItemSchema,
  ModelDetailsSchema,
  ReadRejectedSchema,
  ReadResultSchema,
  RequestContextResultSchema,
  RequestContextSchema,
  RequestContextSuccessSchema,
  SetBlobResultSchema,
  ShellRejectedSchema,
  ShellResultSchema,
  UserMessageActionSchema,
  UserMessageSchema,
  WriteRejectedSchema,
  WriteResultSchema,
  WriteShellStdinErrorSchema,
  WriteShellStdinResultSchema,
  type AgentServerMessage,
  type ExecServerMessage,
  type KvServerMessage,
  type McpToolDefinition,
} from "./proto/agent_pb.js";

import {
  spawnBridge,
  frameConnectMessage,
  type BridgeHandle,
} from "./h2-bridge-spawn.js";

import { json, writeSseHeaders } from "./http.js";

// --- Constants ---

const CONNECT_END_STREAM_FLAG = 0b00000010;

// --- Types ---

interface OpenAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: OpenAIToolCall[];
}

export interface OpenAIToolDef {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

interface CursorRequestPayload {
  requestBytes: Uint8Array;
  blobStore: Map<string, Uint8Array>;
  mcpTools: McpToolDefinition[];
}

interface PendingExec {
  execId: string;
  execMsgId: number;
  toolCallId: string;
  toolName: string;
  decodedArgs: string;
}

interface ActiveBridge {
  bridge: BridgeHandle;
  heartbeatTimer: ReturnType<typeof setInterval>;
  bridgeTimeout: ReturnType<typeof setTimeout>;
  blobStore: Map<string, Uint8Array>;
  mcpTools: McpToolDefinition[];
  pendingExecs: PendingExec[];
}

interface StreamState {
  thinkingActive: boolean;
  toolCallIndex: number;
  pendingExecs: PendingExec[];
}

interface ToolResultInfo {
  toolCallId: string;
  content: string;
}

interface ParsedMessages {
  systemPrompt: string;
  userText: string;
  turns: Array<{ userText: string; assistantText: string }>;
  toolResults: ToolResultInfo[];
}

// Active bridges keyed by session token
const activeBridges = new Map<string, ActiveBridge>();

// --- Public API ---

export interface GrpcChatCompletionRequest {
  model: string;
  messages: OpenAIMessage[];
  stream?: boolean;
  tools?: OpenAIToolDef[];
}

/**
 * Handle a chat completion request via gRPC-direct mode.
 * Writes response directly to the http.ServerResponse.
 * Returns a Promise that resolves when the response is fully sent.
 */
export function handleGrpcChatCompletion(
  res: http.ServerResponse,
  body: GrpcChatCompletionRequest,
  accessToken: string,
  modelId: string,
): Promise<void> {
  const { systemPrompt, userText, turns, toolResults } = parseMessages(
    body.messages,
  );
  const tools = body.tools ?? [];

  if (!userText && toolResults.length === 0) {
    json(res, 400, {
      error: {
        message: "No user message found",
        type: "invalid_request_error",
      },
    });
    return Promise.resolve();
  }

  const bridgeKey = deriveBridgeKey(modelId, body.messages);
  const activeBridge = activeBridges.get(bridgeKey);

  if (activeBridge && toolResults.length > 0) {
    clearTimeout(activeBridge.bridgeTimeout);
    activeBridges.delete(bridgeKey);
    return handleToolResultResume(
      res,
      activeBridge,
      toolResults,
      modelId,
      bridgeKey,
    );
  }

  // Clean up stale bridge
  if (activeBridge) {
    clearTimeout(activeBridge.bridgeTimeout);
    clearInterval(activeBridge.heartbeatTimer);
    activeBridge.bridge.end();
    activeBridges.delete(bridgeKey);
  }

  const mcpTools = buildMcpToolDefinitions(tools);
  const payload = buildCursorRequest(modelId, systemPrompt, userText, turns);
  payload.mcpTools = mcpTools;

  if (body.stream === false) {
    return handleNonStreamingResponse(res, payload, accessToken, modelId);
  }
  return handleStreamingResponse(res, payload, accessToken, modelId, bridgeKey);
}

/**
 * Clean up all active bridges. Call on server shutdown.
 */
export function cleanupBridges(): void {
  for (const [key, active] of activeBridges) {
    clearTimeout(active.bridgeTimeout);
    clearInterval(active.heartbeatTimer);
    active.bridge.end();
    activeBridges.delete(key);
  }
}

// --- Message Parsing ---

export function parseMessages(messages: OpenAIMessage[]): ParsedMessages {
  let systemPrompt = "You are a helpful assistant.";
  const pairs: Array<{ userText: string; assistantText: string }> = [];
  const toolResults: ToolResultInfo[] = [];

  const systemParts = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content ?? "");
  if (systemParts.length > 0) {
    systemPrompt = systemParts.join("\n");
  }

  const nonSystem = messages.filter((m) => m.role !== "system");
  let pendingUser = "";

  for (const msg of nonSystem) {
    if (msg.role === "tool") {
      toolResults.push({
        toolCallId: msg.tool_call_id ?? "",
        content: msg.content ?? "",
      });
    } else if (msg.role === "user") {
      if (pendingUser) {
        pairs.push({ userText: pendingUser, assistantText: "" });
      }
      pendingUser = msg.content ?? "";
    } else if (msg.role === "assistant") {
      const text = msg.content ?? "";
      if (pendingUser) {
        pairs.push({ userText: pendingUser, assistantText: text });
        pendingUser = "";
      }
    }
  }

  let lastUserText = "";
  if (pendingUser) {
    lastUserText = pendingUser;
  } else if (pairs.length > 0 && toolResults.length === 0) {
    const last = pairs.pop()!;
    lastUserText = last.userText;
  }

  return { systemPrompt, userText: lastUserText, turns: pairs, toolResults };
}

// --- MCP Tool Definitions ---

export function buildMcpToolDefinitions(tools: OpenAIToolDef[]): McpToolDefinition[] {
  return tools.map((t) => {
    const fn = t.function;
    const jsonSchema: JsonValue =
      fn.parameters && typeof fn.parameters === "object"
        ? (fn.parameters as JsonValue)
        : { type: "object", properties: {}, required: [] };
    const inputSchema = toBinary(
      ValueSchema,
      fromJson(ValueSchema, jsonSchema),
    );
    return create(McpToolDefinitionSchema, {
      name: fn.name,
      description: fn.description || "",
      providerIdentifier: "opencode",
      toolName: fn.name,
      inputSchema,
    });
  });
}

function decodeMcpArgValue(value: Uint8Array): unknown {
  try {
    const parsed = fromBinary(ValueSchema, value);
    return toJson(ValueSchema, parsed);
  } catch {
    /* empty */
  }
  return new TextDecoder().decode(value);
}

function decodeMcpArgsMap(
  args: Record<string, Uint8Array>,
): Record<string, unknown> {
  const decoded: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    decoded[key] = decodeMcpArgValue(value);
  }
  return decoded;
}

// --- gRPC Request Building ---

function buildCursorRequest(
  modelId: string,
  systemPrompt: string,
  userText: string,
  turns: Array<{ userText: string; assistantText: string }>,
): CursorRequestPayload {
  const blobStore = new Map<string, Uint8Array>();

  const turnBytes: Uint8Array[] = [];
  for (const turn of turns) {
    const userMsg = create(UserMessageSchema, {
      text: turn.userText,
      messageId: randomUUID(),
    });
    const userMsgBytes = toBinary(UserMessageSchema, userMsg);

    const stepBytes: Uint8Array[] = [];
    if (turn.assistantText) {
      const step = create(ConversationStepSchema, {
        message: {
          case: "assistantMessage",
          value: create(AssistantMessageSchema, { text: turn.assistantText }),
        },
      });
      stepBytes.push(toBinary(ConversationStepSchema, step));
    }

    const agentTurn = create(AgentConversationTurnStructureSchema, {
      userMessage: userMsgBytes,
      steps: stepBytes,
    });
    const turnStructure = create(ConversationTurnStructureSchema, {
      turn: { case: "agentConversationTurn", value: agentTurn },
    });
    turnBytes.push(toBinary(ConversationTurnStructureSchema, turnStructure));
  }

  // System prompt → blob store
  const systemJson = JSON.stringify({
    role: "system",
    content: systemPrompt,
  });
  const systemBytes = new TextEncoder().encode(systemJson);
  const systemBlobId = new Uint8Array(
    createHash("sha256").update(systemBytes).digest(),
  );
  blobStore.set(Buffer.from(systemBlobId).toString("hex"), systemBytes);

  const conversationState = create(ConversationStateStructureSchema, {
    rootPromptMessagesJson: [systemBlobId],
    turns: turnBytes,
    todos: [],
    pendingToolCalls: [],
    previousWorkspaceUris: [],
    fileStates: {},
    fileStatesV2: {},
    summaryArchives: [],
    turnTimings: [],
    subagentStates: {},
    selfSummaryCount: 0,
    readPaths: [],
  });

  const userMessage = create(UserMessageSchema, {
    text: userText,
    messageId: randomUUID(),
  });
  const action = create(ConversationActionSchema, {
    action: {
      case: "userMessageAction",
      value: create(UserMessageActionSchema, { userMessage }),
    },
  });

  const modelDetails = create(ModelDetailsSchema, {
    modelId,
    displayModelId: modelId,
    displayName: modelId,
  });

  const runRequest = create(AgentRunRequestSchema, {
    conversationState,
    action,
    modelDetails,
    conversationId: randomUUID(),
  });

  const clientMessage = create(AgentClientMessageSchema, {
    message: { case: "runRequest", value: runRequest },
  });

  return {
    requestBytes: toBinary(AgentClientMessageSchema, clientMessage),
    blobStore,
    mcpTools: [],
  };
}

// --- Connect Protocol Helpers ---

function parseConnectEndStream(data: Uint8Array): Error | null {
  try {
    const payload = JSON.parse(new TextDecoder().decode(data));
    const error = payload?.error;
    if (error) {
      const code = typeof error.code === "string" ? error.code : "unknown";
      const message =
        typeof error.message === "string" ? error.message : "Unknown error";
      return new Error(`Connect error ${code}: ${message}`);
    }
    return null;
  } catch {
    return new Error("Failed to parse Connect end stream");
  }
}

function makeHeartbeatBytes(): Uint8Array {
  const heartbeat = create(AgentClientMessageSchema, {
    message: {
      case: "clientHeartbeat",
      value: create(ClientHeartbeatSchema, {}),
    },
  });
  return frameConnectMessage(
    toBinary(AgentClientMessageSchema, heartbeat),
  );
}

// --- Server Message Processing ---

function processServerMessage(
  msg: AgentServerMessage,
  blobStore: Map<string, Uint8Array>,
  mcpTools: McpToolDefinition[],
  sendFrame: (data: Uint8Array) => void,
  state: StreamState,
  onText: (text: string, isThinking?: boolean) => void,
  onMcpExec: (exec: PendingExec) => void,
): void {
  const msgCase = msg.message.case;

  if (msgCase === "interactionUpdate") {
    handleInteractionUpdate(msg.message.value, onText);
  } else if (msgCase === "kvServerMessage") {
    handleKvMessage(
      msg.message.value as KvServerMessage,
      blobStore,
      sendFrame,
    );
  } else if (msgCase === "execServerMessage") {
    handleExecMessage(
      msg.message.value as ExecServerMessage,
      mcpTools,
      sendFrame,
      onMcpExec,
    );
  }
}

function handleInteractionUpdate(
  update: { message?: { case?: string; value?: unknown } },
  onText: (text: string, isThinking?: boolean) => void,
): void {
  const updateCase = update.message?.case;
  const value = update.message?.value as { text?: string } | undefined;

  if (updateCase === "textDelta") {
    const delta = value?.text || "";
    if (delta) onText(delta, false);
  } else if (updateCase === "thinkingDelta") {
    const delta = value?.text || "";
    if (delta) onText(delta, true);
  }
}

function handleKvMessage(
  kvMsg: KvServerMessage,
  blobStore: Map<string, Uint8Array>,
  sendFrame: (data: Uint8Array) => void,
): void {
  const kvCase = kvMsg.message.case;

  if (kvCase === "getBlobArgs") {
    const blobId = kvMsg.message.value.blobId;
    const blobIdKey = Buffer.from(blobId).toString("hex");
    const blobData = blobStore.get(blobIdKey);

    const response = create(KvClientMessageSchema, {
      id: kvMsg.id,
      message: {
        case: "getBlobResult",
        value: create(GetBlobResultSchema, blobData ? { blobData } : {}),
      },
    });

    const clientMsg = create(AgentClientMessageSchema, {
      message: { case: "kvClientMessage", value: response },
    });
    sendFrame(
      frameConnectMessage(toBinary(AgentClientMessageSchema, clientMsg)),
    );
  } else if (kvCase === "setBlobArgs") {
    const { blobId, blobData } = kvMsg.message.value;
    blobStore.set(Buffer.from(blobId).toString("hex"), blobData);

    const response = create(KvClientMessageSchema, {
      id: kvMsg.id,
      message: {
        case: "setBlobResult",
        value: create(SetBlobResultSchema, {}),
      },
    });

    const clientMsg = create(AgentClientMessageSchema, {
      message: { case: "kvClientMessage", value: response },
    });
    sendFrame(
      frameConnectMessage(toBinary(AgentClientMessageSchema, clientMsg)),
    );
  }
}

function handleExecMessage(
  execMsg: ExecServerMessage,
  mcpTools: McpToolDefinition[],
  sendFrame: (data: Uint8Array) => void,
  onMcpExec: (exec: PendingExec) => void,
): void {
  const execCase = execMsg.message.case;

  if (execCase === "requestContextArgs") {
    const requestContext = create(RequestContextSchema, {
      rules: [],
      repositoryInfo: [],
      tools: mcpTools,
      gitRepos: [],
      projectLayouts: [],
      mcpInstructions: [],
      fileContents: {},
      customSubagents: [],
    });
    const result = create(RequestContextResultSchema, {
      result: {
        case: "success",
        value: create(RequestContextSuccessSchema, { requestContext }),
      },
    });
    sendExecResult(execMsg, "requestContextResult", result, sendFrame);
    return;
  }

  if (execCase === "mcpArgs") {
    const mcpArgs = execMsg.message.value as {
      args?: Record<string, Uint8Array>;
      toolCallId?: string;
      toolName?: string;
      name?: string;
    };
    const decoded = decodeMcpArgsMap(mcpArgs.args ?? {});
    onMcpExec({
      execId: execMsg.execId,
      execMsgId: execMsg.id,
      toolCallId: mcpArgs.toolCallId || randomUUID(),
      toolName: mcpArgs.toolName || mcpArgs.name || "unknown",
      decodedArgs: JSON.stringify(decoded),
    });
    return;
  }

  // Reject native Cursor tools
  const REJECT_REASON =
    "Tool not available in this environment. Use the MCP tools provided instead.";

  if (execCase === "readArgs") {
    const args = execMsg.message.value as { path?: string };
    const result = create(ReadResultSchema, {
      result: {
        case: "rejected",
        value: create(ReadRejectedSchema, {
          path: args.path ?? "",
          reason: REJECT_REASON,
        }),
      },
    });
    sendExecResult(execMsg, "readResult", result, sendFrame);
    return;
  }
  if (execCase === "lsArgs") {
    const args = execMsg.message.value as { path?: string };
    const result = create(LsResultSchema, {
      result: {
        case: "rejected",
        value: create(LsRejectedSchema, {
          path: args.path ?? "",
          reason: REJECT_REASON,
        }),
      },
    });
    sendExecResult(execMsg, "lsResult", result, sendFrame);
    return;
  }
  if (execCase === "grepArgs") {
    const result = create(GrepResultSchema, {
      result: {
        case: "error",
        value: create(GrepErrorSchema, { error: REJECT_REASON }),
      },
    });
    sendExecResult(execMsg, "grepResult", result, sendFrame);
    return;
  }
  if (execCase === "writeArgs") {
    const args = execMsg.message.value as { path?: string };
    const result = create(WriteResultSchema, {
      result: {
        case: "rejected",
        value: create(WriteRejectedSchema, {
          path: args.path ?? "",
          reason: REJECT_REASON,
        }),
      },
    });
    sendExecResult(execMsg, "writeResult", result, sendFrame);
    return;
  }
  if (execCase === "deleteArgs") {
    const args = execMsg.message.value as { path?: string };
    const result = create(DeleteResultSchema, {
      result: {
        case: "rejected",
        value: create(DeleteRejectedSchema, {
          path: args.path ?? "",
          reason: REJECT_REASON,
        }),
      },
    });
    sendExecResult(execMsg, "deleteResult", result, sendFrame);
    return;
  }
  if (execCase === "shellArgs" || execCase === "shellStreamArgs") {
    const args = execMsg.message.value as { command?: string; workingDirectory?: string };
    const result = create(ShellResultSchema, {
      result: {
        case: "rejected",
        value: create(ShellRejectedSchema, {
          command: args.command ?? "",
          workingDirectory: args.workingDirectory ?? "",
          reason: REJECT_REASON,
          isReadonly: false,
        }),
      },
    });
    sendExecResult(execMsg, "shellResult", result, sendFrame);
    return;
  }
  if (execCase === "backgroundShellSpawnArgs") {
    const args = execMsg.message.value as { command?: string; workingDirectory?: string };
    const result = create(BackgroundShellSpawnResultSchema, {
      result: {
        case: "rejected",
        value: create(ShellRejectedSchema, {
          command: args.command ?? "",
          workingDirectory: args.workingDirectory ?? "",
          reason: REJECT_REASON,
          isReadonly: false,
        }),
      },
    });
    sendExecResult(
      execMsg,
      "backgroundShellSpawnResult",
      result,
      sendFrame,
    );
    return;
  }
  if (execCase === "writeShellStdinArgs") {
    const result = create(WriteShellStdinResultSchema, {
      result: {
        case: "error",
        value: create(WriteShellStdinErrorSchema, { error: REJECT_REASON }),
      },
    });
    sendExecResult(execMsg, "writeShellStdinResult", result, sendFrame);
    return;
  }
  if (execCase === "fetchArgs") {
    const args = execMsg.message.value as { url?: string };
    const result = create(FetchResultSchema, {
      result: {
        case: "error",
        value: create(FetchErrorSchema, {
          url: args.url ?? "",
          error: REJECT_REASON,
        }),
      },
    });
    sendExecResult(execMsg, "fetchResult", result, sendFrame);
    return;
  }
  if (execCase === "diagnosticsArgs") {
    const result = create(DiagnosticsResultSchema, {});
    sendExecResult(execMsg, "diagnosticsResult", result, sendFrame);
    return;
  }

  // MCP resource/screen/computer exec types
  const miscCaseMap: Record<string, string> = {
    listMcpResourcesExecArgs: "listMcpResourcesExecResult",
    readMcpResourceExecArgs: "readMcpResourceExecResult",
    recordScreenArgs: "recordScreenResult",
    computerUseArgs: "computerUseResult",
  };
  const resultCase = miscCaseMap[execCase as string];
  if (resultCase) {
    sendExecResult(
      execMsg,
      resultCase,
      create(McpResultSchema, {}),
      sendFrame,
    );
    return;
  }

  console.error(`[grpc-proxy] unhandled exec: ${execCase}`);
}

function sendExecResult(
  execMsg: ExecServerMessage,
  messageCase: string,
  value: unknown,
  sendFrame: (data: Uint8Array) => void,
): void {
  const execClientMessage = create(ExecClientMessageSchema, {
    id: execMsg.id,
    execId: execMsg.execId,
    message: { case: messageCase as any, value: value as any },
  });
  const clientMessage = create(AgentClientMessageSchema, {
    message: { case: "execClientMessage", value: execClientMessage },
  });
  sendFrame(
    frameConnectMessage(toBinary(AgentClientMessageSchema, clientMessage)),
  );
}

// --- Bridge Key ---

export function deriveBridgeKey(modelId: string, messages: OpenAIMessage[]): string {
  // Filter out tool-call assistant messages and tool result messages
  // so the key stays stable between initial request and tool result follow-up
  const stableMessages = messages.filter(
    (m) => m.role !== "tool" && !(m.role === "assistant" && m.tool_calls?.length),
  );
  const content = stableMessages
    .map((m) => `${m.role}:${(m.content ?? "").slice(0, 100)}`)
    .join("|");
  return createHash("sha256")
    .update(`${modelId}:${content}`)
    .digest("hex")
    .slice(0, 32);
}

// --- Common Streaming Core ---

interface StreamingContext {
  res: http.ServerResponse;
  bridge: BridgeHandle;
  heartbeatTimer: ReturnType<typeof setInterval>;
  blobStore: Map<string, Uint8Array>;
  mcpTools: McpToolDefinition[];
  modelId: string;
  bridgeKey: string;
  resolve: () => void;
}

/**
 * Attach the common SSE streaming pipeline to a bridge.
 * Shared by both initial streaming and tool result resume.
 */
function attachStreamPipeline(ctx: StreamingContext): void {
  const { res, bridge, heartbeatTimer, blobStore, mcpTools, modelId, bridgeKey, resolve } = ctx;

  const completionId = `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 28)}`;
  const created = Math.floor(Date.now() / 1000);

  writeSseHeaders(res);

  const sendSSE = (data: object) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  const sendDone = () => {
    if (res.writableEnded) return;
    res.write("data: [DONE]\n\n");
  };

  const makeChunk = (
    delta: Record<string, unknown>,
    finishReason: string | null = null,
  ) => ({
    id: completionId,
    object: "chat.completion.chunk",
    created,
    model: modelId,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });

  const state: StreamState = {
    thinkingActive: false,
    toolCallIndex: 0,
    pendingExecs: [],
  };

  let mcpExecReceived = false;
  let resolved = false;
  let pendingBuffer = Buffer.alloc(0);

  const processChunk = (incoming: Buffer) => {
    pendingBuffer = Buffer.concat([pendingBuffer, incoming]);

    while (pendingBuffer.length >= 5) {
      const flags = pendingBuffer[0]!;
      const msgLen = pendingBuffer.readUInt32BE(1);
      if (pendingBuffer.length < 5 + msgLen) break;

      const messageBytes = pendingBuffer.subarray(5, 5 + msgLen);
      pendingBuffer = pendingBuffer.subarray(5 + msgLen);

      if (flags & CONNECT_END_STREAM_FLAG) {
        const endError = parseConnectEndStream(messageBytes);
        if (endError) {
          sendSSE(makeChunk({ content: `\n[Error: ${endError.message}]` }));
        }
        continue;
      }

      try {
        const serverMessage = fromBinary(AgentServerMessageSchema, messageBytes);
        processServerMessage(
          serverMessage,
          blobStore,
          mcpTools,
          (data) => bridge.write(data),
          state,
          (text, isThinking) => {
            if (isThinking) {
              if (!state.thinkingActive) {
                state.thinkingActive = true;
                sendSSE(makeChunk({ role: "assistant", content: "<think>" }));
              }
              sendSSE(makeChunk({ content: text }));
            } else {
              if (state.thinkingActive) {
                state.thinkingActive = false;
                sendSSE(makeChunk({ content: "</think>" }));
              }
              sendSSE(makeChunk({ content: text }));
            }
          },
          (exec) => {
            state.pendingExecs.push(exec);
            mcpExecReceived = true;

            if (state.thinkingActive) {
              sendSSE(makeChunk({ content: "</think>" }));
              state.thinkingActive = false;
            }

            const toolCallIndex = state.toolCallIndex++;
            sendSSE(
              makeChunk({
                tool_calls: [
                  {
                    index: toolCallIndex,
                    id: exec.toolCallId,
                    type: "function",
                    function: {
                      name: exec.toolName,
                      arguments: exec.decodedArgs,
                    },
                  },
                ],
              }),
            );

            // Keep bridge alive for tool result continuation
            const bridgeTimeout = setTimeout(() => {
              console.error(`[cursor-grpc] Bridge ${bridgeKey} timed out waiting for tool results`);
              activeBridges.delete(bridgeKey);
              clearInterval(heartbeatTimer);
              bridge.kill();
            }, 300_000); // 5 minutes
            activeBridges.set(bridgeKey, {
              bridge,
              heartbeatTimer,
              bridgeTimeout,
              blobStore,
              mcpTools,
              pendingExecs: state.pendingExecs,
            });

            sendSSE(makeChunk({}, "tool_calls"));
            sendDone();
            if (!res.writableEnded) res.end();
            if (!resolved) { resolved = true; resolve(); }
          },
        );
      } catch (err) {
        console.error(
          `[cursor-grpc] Failed to parse server message:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  };

  bridge.onData(processChunk);

  bridge.onClose(() => {
    clearInterval(heartbeatTimer);
    // Clean up orphaned bridge entry (client never sent tool results)
    activeBridges.delete(bridgeKey);
    if (!mcpExecReceived) {
      if (state.thinkingActive) {
        sendSSE(makeChunk({ content: "</think>" }));
      }
      sendSSE(makeChunk({}, "stop"));
      sendDone();
      if (!res.writableEnded) res.end();
    }
    if (!resolved) { resolved = true; resolve(); }
  });
}

// --- Streaming Handler ---

function handleStreamingResponse(
  res: http.ServerResponse,
  payload: CursorRequestPayload,
  accessToken: string,
  modelId: string,
  bridgeKey: string,
): Promise<void> {
  const bridge = spawnBridge(accessToken);
  bridge.write(frameConnectMessage(payload.requestBytes));

  const heartbeatTimer = setInterval(() => {
    bridge.write(makeHeartbeatBytes());
  }, 5_000);

  return new Promise<void>((resolve) => {
    attachStreamPipeline({
      res,
      bridge,
      heartbeatTimer,
      blobStore: payload.blobStore,
      mcpTools: payload.mcpTools,
      modelId,
      bridgeKey,
      resolve,
    });
  });
}

// --- Tool Result Resume ---

function handleToolResultResume(
  res: http.ServerResponse,
  active: ActiveBridge,
  toolResults: ToolResultInfo[],
  modelId: string,
  bridgeKey: string,
): Promise<void> {
  const { bridge, heartbeatTimer, blobStore, mcpTools, pendingExecs } = active;

  // Send mcpResult for each pending exec
  for (const exec of pendingExecs) {
    const result = toolResults.find((r) => r.toolCallId === exec.toolCallId);
    const mcpResult = result
      ? create(McpResultSchema, {
          result: {
            case: "success",
            value: create(McpSuccessSchema, {
              content: [
                create(McpToolResultContentItemSchema, {
                  content: {
                    case: "text",
                    value: create(McpTextContentSchema, {
                      text: result.content,
                    }),
                  },
                }),
              ],
              isError: false,
            }),
          },
        })
      : create(McpResultSchema, {
          result: {
            case: "error",
            value: create(McpErrorSchema, {
              error: "Tool result not provided",
            }),
          },
        });

    const execClientMessage = create(ExecClientMessageSchema, {
      id: exec.execMsgId,
      execId: exec.execId,
      message: { case: "mcpResult" as any, value: mcpResult as any },
    });

    const clientMessage = create(AgentClientMessageSchema, {
      message: { case: "execClientMessage", value: execClientMessage },
    });

    bridge.write(
      frameConnectMessage(toBinary(AgentClientMessageSchema, clientMessage)),
    );
  }

  return new Promise<void>((resolve) => {
    attachStreamPipeline({
      res,
      bridge,
      heartbeatTimer,
      blobStore,
      mcpTools,
      modelId,
      bridgeKey,
      resolve,
    });
  });
}

// --- Non-Streaming Handler ---

function handleNonStreamingResponse(
  res: http.ServerResponse,
  payload: CursorRequestPayload,
  accessToken: string,
  modelId: string,
): Promise<void> {
  const completionId = `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 28)}`;
  const created = Math.floor(Date.now() / 1000);

  let fullText = "";

  const bridge = spawnBridge(accessToken);
  bridge.write(frameConnectMessage(payload.requestBytes));

  const heartbeatTimer = setInterval(() => {
    bridge.write(makeHeartbeatBytes());
  }, 5_000);

  const state: StreamState = {
    thinkingActive: false,
    toolCallIndex: 0,
    pendingExecs: [],
  };

  let pendingBuffer = Buffer.alloc(0);

  return new Promise<void>((resolve) => {
    const processChunk = (incoming: Buffer) => {
      pendingBuffer = Buffer.concat([pendingBuffer, incoming]);

      while (pendingBuffer.length >= 5) {
        const flags = pendingBuffer[0]!;
        const msgLen = pendingBuffer.readUInt32BE(1);
        if (pendingBuffer.length < 5 + msgLen) break;

        const messageBytes = pendingBuffer.subarray(5, 5 + msgLen);
        pendingBuffer = pendingBuffer.subarray(5 + msgLen);

        if (flags & CONNECT_END_STREAM_FLAG) continue;

        try {
          const serverMessage = fromBinary(AgentServerMessageSchema, messageBytes);
          processServerMessage(
            serverMessage,
            payload.blobStore,
            payload.mcpTools,
            (data) => bridge.write(data),
            state,
            (text) => {
              fullText += text;
            },
            () => {
              console.warn(`[cursor-grpc] Tool call received in non-streaming mode (unsupported) — tool call will be dropped`);
            },
          );
        } catch (err) {
          console.error(
            `[cursor-grpc] Failed to parse server message:`,
            err instanceof Error ? err.message : err,
          );
        }
      }
    };

    bridge.onData(processChunk);

    bridge.onClose(() => {
      clearInterval(heartbeatTimer);
      json(res, 200, {
        id: completionId,
        object: "chat.completion",
        created,
        model: modelId,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: fullText },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      });
      resolve();
    });
  });
}
