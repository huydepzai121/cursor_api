## [2026-03-21] Round 1 (from spx-apply auto-verify)

### spx-verifier
- Fixed: Non-streaming handler StreamState scoping — moved state declaration outside processChunk loop in handleNonStreamingResponse so thinkingActive persists across messages

### spx-arch-verifier
- Fixed: [CRITICAL C1] Account pool slot released prematurely — changed handleStreamingResponse, handleToolResultResume, and handleNonStreamingResponse to return Promise<void> that resolves when response is fully sent (bridge closes or tool call emitted), so the account pool slot stays held during streaming
- Fixed: [CRITICAL C2] Code duplication between streaming handlers — extracted common SSE streaming pipeline into `attachStreamPipeline()` shared by both handleStreamingResponse and handleToolResultResume
- Fixed: [CRITICAL C3] Bridge key collision — improved deriveBridgeKey to include all message contents (role, content, tool_call_id) for uniqueness instead of just first user message
- Fixed: [CRITICAL C4] Silent error swallowing — added console.error logging in protobuf parsing catch blocks in both streaming and non-streaming handlers

### spx-test-verifier
- Fixed: [CRITICAL 1.1] Added getTokenExpiry tests (4 scenarios: valid JWT, non-JWT, no exp, malformed base64)
- Fixed: [CRITICAL 1.2] Added generatePKCE tests (base64url format, SHA-256 challenge verification)
- Fixed: [CRITICAL 1.3] Added concurrent refresh dedup test (3 concurrent calls → 1 actual refresh)
- Fixed: [WARNING 2.1] Added file persistence verification after token refresh in existing test

## [2026-03-21] Round 2 (from spx-apply re-verify)

### spx-verifier
- Fixed: [CRITICAL] Bridge key mismatch breaks tool result resumption — deriveBridgeKey now filters out tool-call assistant messages and tool result messages so key stays stable between initial request and follow-up

### spx-arch-verifier
- Fixed: [WARNING] Stale bridge entries leak in activeBridges — added activeBridges.delete(bridgeKey) in bridge.onClose callback inside attachStreamPipeline to clean up orphaned entries

## [2026-03-21] Round 3 (from spx-apply fix of spx-verify report)

### spx-arch-verifier
- Fixed: [CRITICAL] Silent error swallowing in h2-bridge-spawn.ts write()/end() — replaced empty catch blocks with console.error logging for bridge stdin write/end failures
- Fixed: [WARNING] Double resolve() in attachStreamPipeline — added `resolved` guard variable to prevent double resolution in onMcpExec and onClose callbacks
- Fixed: [WARNING] Shell injection risk in openBrowser() — replaced exec() with execFile() and array args to prevent shell interpolation
- Fixed: [WARNING] Extensive `as any` casts in cursor-grpc.ts — replaced ~12 `as any` casts with targeted type assertions (mcpArgs fields, exec message value types, interaction update type). Remaining 3 casts are in sendExecResult/mcpResult where protobuf union types require string-to-case mapping.
- Fixed: Extracted `resolveRoutingMode()` helper from account-routing.ts for testable dual-mode routing decision

### spx-test-verifier
- Fixed: [CRITICAL] Added cursor-grpc.test.ts with tests for parseMessages (8 scenarios: system extraction, multi-system join, default prompt, user/assistant pairing, consecutive users, tool result extraction, tool-only messages, null content), deriveBridgeKey (5 scenarios: stable across tool follow-up, different models, different messages, empty array, hex format), buildMcpToolDefinitions (4 scenarios: conversion, no params, empty array, empty description)
- Fixed: [CRITICAL] Added h2-bridge-spawn.test.ts with tests for lpEncode (3 scenarios: empty, payload, large) and frameConnectMessage (4 scenarios: default flags, custom flags, empty payload, round-trip)
- Fixed: [CRITICAL] Added pollCursorAuth tests (3 scenarios: successful poll, 3 consecutive errors, non-200 response) and refreshCursorToken tests (3 scenarios: success, error, preserved refresh token) to cursor-auth.test.ts
- Fixed: [WARNING] Added auth-cli.test.ts with tests for authLogin (2 scenarios: token persistence, mock call verification)
- Fixed: [WARNING] Fixed dual-mode routing test to use exported resolveRoutingMode() instead of local mock function, added undefined account test
- Fixed: [WARNING] Added getAccessToken refresh failure test — verifies error propagation and retry on subsequent call
- Fixed: [WARNING] Added persistTokens error path tests — corrupt JSON and missing account scenarios

## [2026-03-21] Round 4 (from spx-apply re-verify after round 3)

### spx-test-verifier
- Fixed: [WARNING] Added generateCursorAuthParams tests (2 scenarios: URL construction with correct host/path/params, valid base64url + UUID format) to cursor-auth.test.ts
- Fixed: [WARNING] Added openBrowser platform tests (3 scenarios: macOS→open, Linux→xdg-open, Windows→cmd /c start) to auth-cli.test.ts using vi.mock for ESM module mocking
- Fixed: [WARNING] Added handleGrpcChatCompletion 400 test (system-only messages → 400 "No user message found") to cursor-grpc.test.ts with mocked h2-bridge-spawn

## [2026-03-21] Round 5 (from spx-apply re-verify after round 4)

### spx-arch-verifier
- Fixed: [WARNING W1] Missing bridge timeout — added 5-minute setTimeout in attachStreamPipeline that kills bridge and cleans up activeBridges entry. Timeout cleared on tool result resume, stale bridge cleanup, and server shutdown.
- Fixed: [WARNING W2] Windows-incompatible path in saveAccountTokens — replaced `configPath.substring(0, configPath.lastIndexOf("/"))` with `path.dirname(configPath)` from node:path
- Fixed: [WARNING W3] `as any` cast at handler callsite — added `tools` field to `OpenAiChatCompletionRequest` type and spread body with model fallback to satisfy `GrpcChatCompletionRequest` type
- Fixed: [WARNING W4] Non-streaming silent tool call drop — added console.warn in non-streaming onMcpExec callback to log when tool calls are dropped
