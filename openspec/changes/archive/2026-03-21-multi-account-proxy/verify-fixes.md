## [2026-03-21] Round 1 (from spx-apply auto-verify)

### spx-verifier
- Fixed: [CRITICAL] Streaming handlers (chat-completions.ts, anthropic-messages.ts) released account pool slot before agent process completed — changed fire-and-forget `runAgentStream().then()` to `await runAgentStream()` so the `finally` block in request-listener.ts runs after streaming completes
- Fixed: [WARNING] Documented `requiredKey` + `routing.keyMap` mutual incompatibility in README.md Notes section

### spx-arch-verifier
- Fixed: [CRITICAL] Same streaming release issue as spx-verifier C1
- Fixed: [WARNING] `routing.keyMap` values not validated against known account IDs at config load — added cross-reference check in `loadAccountsConfig()` that throws on unknown account IDs
- Noted: [SUGGESTION] Round-robin index wrapping — acknowledged as distribution quality concern, not a correctness bug; no change needed

### spx-test-verifier
- Fixed: [CRITICAL] Added 2 tests for `apiKey` injection in `process.test.ts` (inject when provided, skip when not)
- Fixed: [CRITICAL] Added 3 integration tests in `server.test.ts` for multi-account mode (apiKey passthrough, X-Cursor-Account routing, 404 for unknown account)
- Fixed: [WARNING] Added test for mapped disabled account in `account-routing.test.ts`
- Fixed: [WARNING] Added all-busy least-busy selection test in `account-pool.test.ts`
- Fixed: [SUGGESTION] Added whitespace-only id/apiKey tests in `accounts-config.test.ts`
- Fixed: Added keyMap unknown account ID validation test in `accounts-config.test.ts`

## [2026-03-21] Round 2 (from spx-apply auto-verify)

### spx-verifier
- Fixed: [WARNING] Added `accounts.json` to `.gitignore` to prevent accidental API key commits

### spx-arch-verifier
- Fixed: [WARNING] Added `typeof accountId !== "string"` guard in keyMap validation for clearer error messages on non-string values

### spx-test-verifier
- Fixed: [WARNING] Added `CURSOR_BRIDGE_ACCOUNTS` env var tests in `env.test.ts` (explicit path resolution + default value)
- Fixed: [WARNING] Added `runStreaming` apiKey injection test in `process.test.ts`

## [2026-03-21] Round 3 (from spx-verify + spx-apply fix)

### spx-test-verifier
- Fixed: [WARNING] Added integration test for POST /v1/messages (Anthropic endpoint) in multi-account mode in `server.test.ts`
