## ADDED Requirements

### Requirement: OpenAI tool definitions to MCP conversion
The system SHALL convert OpenAI-format tool definitions (`{ type: "function", function: { name, description, parameters } }`) to Cursor's `McpToolDefinition` protobuf format with `inputSchema` encoded as protobuf `Value`.

#### Scenario: Convert tool with JSON schema parameters
- **WHEN** an OpenAI tool definition with `parameters` is provided
- **THEN** it is converted to `McpToolDefinition` with name, description, providerIdentifier="opencode", toolName, and inputSchema (protobuf-encoded JSON schema)

#### Scenario: Convert tool without parameters
- **WHEN** an OpenAI tool definition has no `parameters` field
- **THEN** a default `{ type: "object", properties: {}, required: [] }` schema is used

### Requirement: MCP tool injection via RequestContext
The system SHALL respond to `requestContextArgs` exec messages by providing a `RequestContext` containing all MCP tool definitions from the original request.

#### Scenario: Cursor requests context
- **WHEN** an `execServerMessage` with `requestContextArgs` is received
- **THEN** the proxy responds with `RequestContextResult` containing `tools: [McpToolDefinition...]`

### Requirement: Native tool rejection
The system SHALL reject all Cursor native tool execution requests (`readArgs`, `writeArgs`, `shellArgs`, `deleteArgs`, `lsArgs`, `grepArgs`, `fetchArgs`, `shellStreamArgs`, `backgroundShellSpawnArgs`, `writeShellStdinArgs`) with appropriate rejection/error messages to force the model to use MCP tools instead.

#### Scenario: Read tool request
- **WHEN** a `readArgs` exec message is received
- **THEN** the proxy responds with `ReadRejected` containing reason "Tool not available in this environment. Use the MCP tools provided instead."

#### Scenario: Shell tool request
- **WHEN** a `shellArgs` or `shellStreamArgs` exec message is received
- **THEN** the proxy responds with `ShellRejected` with the rejection reason

#### Scenario: All other native tools
- **WHEN** any other native tool exec message is received (write, delete, ls, grep, fetch, backgroundShellSpawn, writeShellStdin)
- **THEN** the proxy responds with the corresponding rejection/error result

### Requirement: MCP tool call emission
The system SHALL emit OpenAI-format `tool_calls` SSE chunks when Cursor sends `mcpArgs` exec messages, then pause the stream and keep the bridge alive.

#### Scenario: Single tool call
- **WHEN** an `mcpArgs` exec message is received
- **THEN** the proxy decodes the args (protobuf Value → JSON), emits an SSE chunk with `delta.tool_calls[{id, type:"function", function:{name, arguments}}]`, sends a final chunk with `finish_reason: "tool_calls"`, sends `[DONE]`, and keeps the bridge alive

### Requirement: MCP arg value decoding
The system SHALL decode `mcpArgs` argument values from protobuf `Value` binary to JSON, handling nested structures.

#### Scenario: Decode arg map
- **WHEN** `mcpArgs` contains a map of `name → Uint8Array` (protobuf Value bytes)
- **THEN** each value is decoded via `fromBinary(ValueSchema)` and `toJson(ValueSchema)` and combined into a JSON string

### Requirement: Tool result resumption
The system SHALL resume a paused bridge when a follow-up request contains tool results, sending `mcpResult` exec messages for each pending tool call.

#### Scenario: Tool results provided
- **WHEN** a request contains `role: "tool"` messages matching pending tool call IDs
- **THEN** the proxy sends `McpResult` with `McpSuccess` containing the tool result text for each match, then resumes streaming the continuation

#### Scenario: Tool result not provided for a pending call
- **WHEN** a pending tool call has no matching tool result in the follow-up request
- **THEN** the proxy sends `McpResult` with `McpError` containing "Tool result not provided"

### Requirement: Bridge session management
The system SHALL maintain active bridges (keyed by hash of model + first user message) for multi-turn tool conversations. Bridges are cleaned up on completion, timeout, or server shutdown.

#### Scenario: Bridge kept alive after tool call
- **WHEN** a tool call is emitted to the client
- **THEN** the bridge (H2 child process, heartbeat timer, blob store, pending execs) is stored in a map keyed by the session key

#### Scenario: Bridge resumed with tool results
- **WHEN** a follow-up request matches an active bridge key
- **THEN** the stored bridge is retrieved, tool results are sent, and streaming continues on the same H2 connection

#### Scenario: Stale bridge cleanup
- **WHEN** a new request matches a bridge key but has no tool results
- **THEN** the stale bridge is terminated (heartbeat cleared, bridge ended) before starting a new one

#### Scenario: Server shutdown
- **WHEN** the proxy server is shutting down
- **THEN** all active bridges are terminated (heartbeats cleared, bridges ended)
