## 1. Foundation — Dependencies & Static Files

- [x] 1.1 Add `@bufbuild/protobuf ^2.0.0` to package.json dependencies
- [x] 1.2 Copy `agent_pb.ts` from opencode-cursor `src/proto/agent_pb.ts` → `src/lib/proto/agent_pb.ts`
- [x] 1.3 Copy `h2-bridge.mjs` from opencode-cursor `src/h2-bridge.mjs` → `src/lib/h2-bridge.mjs`
- [x] 1.4 Add build script to copy `h2-bridge.mjs` to `dist/lib/` (tsc doesn't handle .mjs) ← (verify: `npm run build` succeeds, dist/lib/h2-bridge.mjs exists, proto compiles without errors)

## 2. OAuth Auth Module

- [x] 2.1 Create `src/lib/cursor-auth.ts` — port `auth.ts` + `pkce.ts` from opencode-cursor, replace `Bun.sleep` → `setTimeout`+Promise
- [x] 2.2 Create `src/lib/auth-store.ts` — read/write/update OAuth tokens in accounts.json, with in-memory cache and refresh dedup ← (verify: generatePKCE produces valid pair, polling handles 404/200/error, token refresh works, concurrent refresh dedup, file read/write roundtrip preserves existing accounts)

## 3. Account Config Extension

- [x] 3.1 Extend `AccountConfig` type in `accounts-config.ts` — add optional `oauth: { accessToken, refreshToken, expires }`, make `apiKey` optional, validate at least one auth method
- [x] 3.2 Update `loadAccountsConfig` validation — accept accounts with oauth-only (no apiKey), reject accounts with neither
- [x] 3.3 Update `accounts.example.json` with oauth field example ← (verify: config loads with oauth-only account, apiKey-only account, both, and rejects neither)

## 4. gRPC Proxy Engine

- [x] 4.1 Create `src/lib/h2-bridge-spawn.ts` — Node.js bridge spawner adapted from opencode-cursor `proxy.ts` `spawnBridge()`, using `child_process.spawn` + `proc.stdout.on('data')` + `proc.on('exit')`
- [x] 4.2 Create `src/lib/cursor-grpc.ts` — port protobuf request building (`buildCursorRequest`), message parsing (`parseMessages`), Connect protocol helpers from opencode-cursor `proxy.ts`
- [x] 4.3 Add server message processing to `cursor-grpc.ts` — `processServerMessage`, `handleInteractionUpdate`, `handleKvMessage`, `handleExecMessage` with all native tool rejections
- [x] 4.4 Add streaming handler to `cursor-grpc.ts` — write SSE events to `http.ServerResponse` (replace ReadableStream pattern), handle text deltas, thinking tags, bridge lifecycle
- [x] 4.5 Add non-streaming handler to `cursor-grpc.ts` — collect full response and return JSON
- [x] 4.6 Add tool calling to `cursor-grpc.ts` — MCP tool definition conversion, mcpArgs emission as OpenAI tool_calls, bridge session management (activeBridges map), tool result resumption via mcpResult
- [x] 4.7 Add heartbeat mechanism — send ClientHeartbeat every 5s on active bridges ← (verify: gRPC streaming produces SSE output, native tools are rejected, MCP tool calls emit correct OpenAI tool_calls format, bridge stays alive for tool result continuation, non-streaming returns complete response)

## 5. Integration — Dual-Mode Routing

- [x] 5.1 Modify `handleChatCompletions` in `handlers/chat-completions.ts` — detect OAuth account, delegate to `cursor-grpc.ts` handler instead of CLI runner
- [x] 5.2 Add token refresh integration — before gRPC call, check expiry via `auth-store.ts`, refresh if needed, use fresh accessToken
- [x] 5.3 Wire up bridge cleanup on server shutdown ← (verify: OAuth account routes to gRPC, apiKey account routes to CLI, token refresh triggers when expired, server shutdown cleans up bridges)

## 6. Auth CLI Command

- [x] 6.1 Create `src/lib/auth-cli.ts` — implement `auth login [--id <id>]` flow: generate PKCE, open browser (platform-aware), poll, save tokens
- [x] 6.2 Modify `src/cli.ts` — add `auth` subcommand parsing before existing server startup logic
- [x] 6.3 Add platform-aware browser open helper (macOS `open`, Linux `xdg-open`, Windows `start`)
- [x] 6.4 Update CLI help text to include auth subcommand ← (verify: `cursor-api-proxy auth login` opens browser and polls, tokens saved to accounts.json, `--id` flag works, help text shows auth usage)

## 7. Tests & Docs

- [x] 7.1 Add tests for auth-store.ts — config roundtrip, refresh dedup, oauth field parsing
- [x] 7.2 Add tests for accounts-config.ts — oauth-only account validation, mixed accounts, reject neither
- [x] 7.3 Add test for dual-mode routing logic — oauth → gRPC, apiKey → CLI selection
- [x] 7.4 Update README.md — document OAuth login, gRPC mode, tool calling, updated accounts.json format ← (verify: all tests pass via `npm test`, README accurately describes new features)
