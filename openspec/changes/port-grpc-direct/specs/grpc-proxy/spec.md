## ADDED Requirements

### Requirement: H2 bridge spawn
The system SHALL spawn `h2-bridge.mjs` as a Node child process for each gRPC stream. The bridge communicates via length-prefixed framing on stdin/stdout (4-byte big-endian length + payload).

#### Scenario: Bridge initialization
- **WHEN** a gRPC request is initiated
- **THEN** the system spawns a Node process running `h2-bridge.mjs`, sends a JSON config message `{ accessToken, url, path }` as the first stdin frame, and the bridge connects to `https://api2.cursor.sh` via HTTP/2

### Requirement: Connect protocol framing
The system SHALL frame protobuf messages using the Connect protocol: 1-byte flags + 4-byte big-endian length + payload. Flag `0b00000010` indicates end-of-stream.

#### Scenario: Encode outgoing message
- **WHEN** a protobuf message needs to be sent to Cursor
- **THEN** it is wrapped in a Connect frame (flags=0, length, payload) and written to the bridge stdin

#### Scenario: Decode end-of-stream
- **WHEN** a frame with flag `0b00000010` is received
- **THEN** the system parses the JSON payload for error information

### Requirement: Protobuf request building
The system SHALL construct an `AgentRunRequest` protobuf message from OpenAI chat completion parameters: model ID, system prompt, user text, conversation turns, and conversation state.

#### Scenario: Build request from messages
- **WHEN** an OpenAI chat completion request with messages is received
- **THEN** the system creates an `AgentRunRequest` with: `ConversationStateStructure` (turns + system prompt blob), `ConversationAction` (user message), and `ModelDetails` (model ID)

#### Scenario: System prompt blob store
- **WHEN** a system prompt is provided
- **THEN** it is SHA-256 hashed, stored in a blob map, and referenced by blob ID in `rootPromptMessagesJson`. When Cursor sends `getBlobArgs`, the proxy returns the blob data.

### Requirement: Server message processing
The system SHALL decode `AgentServerMessage` protobuf frames and dispatch based on message type: `interactionUpdate` (text/thinking deltas), `kvServerMessage` (blob get/set), `execServerMessage` (tool execution).

#### Scenario: Text delta
- **WHEN** an `interactionUpdate` with `textDelta` is received
- **THEN** the text is emitted as an SSE content delta chunk

#### Scenario: Thinking delta
- **WHEN** an `interactionUpdate` with `thinkingDelta` is received
- **THEN** the text is wrapped in `<think>...</think>` tags in SSE output

#### Scenario: KV blob get request
- **WHEN** a `getBlobArgs` KV message is received
- **THEN** the proxy looks up the blob ID in its store and responds with `getBlobResult`

### Requirement: Heartbeat
The system SHALL send `ClientHeartbeat` protobuf messages every 5 seconds on active bridge connections to prevent timeout.

#### Scenario: Heartbeat during active stream
- **WHEN** a bridge connection is active (streaming or waiting for tool results)
- **THEN** a heartbeat message is sent every 5 seconds via the bridge

### Requirement: Streaming SSE response
The system SHALL write SSE events directly to `http.ServerResponse` in OpenAI streaming format: `data: {json}\n\n` for chunks, `data: [DONE]\n\n` for completion.

#### Scenario: Stream text response
- **WHEN** text deltas arrive from the gRPC stream
- **THEN** they are emitted as `chat.completion.chunk` SSE events with `choices[0].delta.content`

#### Scenario: Stream completion
- **WHEN** the bridge closes without pending tool calls
- **THEN** a final chunk with `finish_reason: "stop"` is sent, followed by `[DONE]`

### Requirement: Non-streaming response
The system SHALL collect the full text response and return a single JSON `chat.completion` object when `stream: false`.

#### Scenario: Non-streaming chat completion
- **WHEN** a request has `stream: false`
- **THEN** the system collects all text from the gRPC stream and returns a complete `chat.completion` JSON response

### Requirement: Dual-mode routing
The system SHALL route requests to gRPC-direct mode when the resolved account has an `oauth` field with valid tokens, and to CLI spawn mode when the account only has `apiKey`.

#### Scenario: Account with OAuth tokens
- **WHEN** the resolved account has `oauth.accessToken` set
- **THEN** the request is handled via gRPC-direct mode

#### Scenario: Account with only apiKey
- **WHEN** the resolved account has no `oauth` field
- **THEN** the request is handled via CLI spawn mode (existing behavior)

#### Scenario: Single-account mode without OAuth
- **WHEN** no accounts.json exists (single-account mode)
- **THEN** the request is handled via CLI spawn mode (existing behavior unchanged)
