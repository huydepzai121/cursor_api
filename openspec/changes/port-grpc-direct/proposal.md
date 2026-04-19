## Why

The proxy currently spawns the Cursor CLI (`agent`) for every request, causing ~2-5s overhead per call and making tool calling impossible (the CLI handles tools internally). By porting the gRPC-direct approach from `opencode-cursor`, we can connect to `api2.cursor.sh` directly via HTTP/2+protobuf, eliminating CLI spawn overhead and enabling OpenAI-format tool calling through Cursor's MCP protocol.

## What Changes

- Add OAuth PKCE login flow for Cursor accounts (browser-based, with token refresh)
- Add CLI command `cursor-api-proxy auth login [--id <account-id>]` for interactive OAuth login
- Port HTTP/2 bridge (`h2-bridge.mjs`) and protobuf schemas (`agent_pb.ts`) from opencode-cursor
- Add gRPC proxy engine that translates OpenAI chat completions to Cursor's protobuf/HTTP2 Connect protocol
- Add tool calling support on `/v1/chat/completions` via Cursor's MCP tool protocol (reject native tools → MCP fallback → OpenAI tool_calls SSE)
- Extend `accounts.json` config with optional `oauth` field per account (accessToken, refreshToken, expires)
- Route requests through gRPC-direct when account has OAuth tokens, fallback to CLI spawn when only `apiKey` is present
- Auto-refresh expired OAuth tokens before gRPC requests, persist refreshed tokens

## Capabilities

### New Capabilities
- `cursor-oauth`: OAuth PKCE authentication flow — browser login, polling, token storage, auto-refresh
- `grpc-proxy`: gRPC-direct proxy engine — HTTP/2 bridge, protobuf encode/decode, streaming, Connect protocol handling
- `tool-calling`: OpenAI-format tool calling via Cursor MCP protocol — tool definition injection, native tool rejection, mcpArgs/mcpResult routing, multi-turn tool conversations
- `auth-cli`: CLI subcommand for OAuth login — `auth login [--id <id>]`, interactive browser flow, token persistence to accounts.json

### Modified Capabilities
<!-- No existing specs to modify — this is a new project without prior openspec specs -->

## Impact

- **Dependencies**: Add `@bufbuild/protobuf ^2.0.0`
- **New files**: ~6 new source files + 1 copied proto file (15K lines) + 1 copied h2-bridge.mjs
- **Modified files**: `accounts-config.ts` (oauth field), `chat-completions.ts` handler (dual-mode routing), `cli.ts` (auth subcommand), `config.ts` (new fields), `package.json` (new dep)
- **Build**: `h2-bridge.mjs` must be copied to dist/ (runtime dependency for Node child process)
- **API**: `/v1/chat/completions` gains tool calling support (additive, non-breaking). No changes to `/v1/messages` endpoint.
- **Backward compat**: Fully preserved — accounts with only `apiKey` continue using CLI mode unchanged
