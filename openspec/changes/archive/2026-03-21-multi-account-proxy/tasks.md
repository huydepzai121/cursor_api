## 1. Accounts Config Loading

- [x] 1.1 Create `src/lib/accounts-config.ts` — define `AccountConfig` type (`id`, `apiKey`, `maxConcurrent`, `enabled`), `AccountsFileConfig` type (with `routing.keyMap`), and `loadAccountsConfig(filePath)` function that reads/validates JSON, returns parsed config or `undefined` (file missing → single-account mode)
- [x] 1.2 Add `CURSOR_BRIDGE_ACCOUNTS` env var to `src/lib/env.ts` — resolve path relative to cwd, default `./accounts.json`
- [x] 1.3 Add `accountsConfigPath` field to `BridgeConfig` in `src/lib/config.ts` and wire it from env
- [x] 1.4 Unit tests for `accounts-config.ts` — valid config, missing file (returns undefined), malformed JSON (throws), missing required fields (throws), duplicate IDs (throws), empty accounts array (returns undefined with warning) ← (verify: all validation scenarios from accounts-config spec covered)

## 2. Account Pool

- [x] 2.1 Create `src/lib/account-pool.ts` — `AccountPool` class with: `constructor(accounts)`, `acquire(accountId?)` returning `Promise<{account, release}>`, internal per-account FIFO queue, least-busy selection, maxConcurrent enforcement
- [x] 2.2 Implement queue timeout — `acquire()` accepts `timeoutMs`, rejects with queue_timeout error if not dispatched within timeout
- [x] 2.3 Implement disabled account filtering — `enabled: false` accounts excluded from auto-selection, return 404-style error when explicitly requested
- [x] 2.4 Unit tests for `account-pool.ts` — acquire/release cycle, queue behavior at maxConcurrent, least-busy selection, timeout, disabled accounts, all-accounts-busy queuing, round-robin among ties ← (verify: all account-pool spec scenarios pass)

## 3. Account Routing

- [x] 3.1 Create `src/lib/account-routing.ts` — `resolveAccount(req, pool, routingConfig)` function implementing resolution priority: (1) `X-Cursor-Account` header, (2) API key mapping, (3) auto pool selection. Returns account ID or error.
- [x] 3.2 Unit tests for `account-routing.ts` — header routing, key-map routing, auto-select fallback, header precedence over key-map, account not found → 404, disabled account → 404 ← (verify: all account-routing spec scenarios pass)

## 4. Wire Into Existing Flow

- [x] 4.1 Update `src/lib/process.ts` — `spawnChild()` accepts optional `apiKey` param, injects `CURSOR_API_KEY` into child env when provided
- [x] 4.2 Update `src/lib/agent-runner.ts` — `runAgentSync()` and `runAgentStream()` accept optional `apiKey`, pass through to `process.ts`
- [x] 4.3 Update `src/lib/request-listener.ts` — load accounts config at startup, create `AccountPool` (or undefined for single-account), resolve account before calling handlers, pass account context to handlers
- [x] 4.4 Update `src/lib/handlers/chat-completions.ts` — accept optional account from context, pass `apiKey` to `runAgentSync`/`runAgentStream`
- [x] 4.5 Update `src/lib/handlers/anthropic-messages.ts` — same as 4.4
- [x] 4.6 Handle pool errors in request-listener — account_not_found → 404, no_accounts → 503, queue_timeout → 504
- [x] 4.7 Verify existing tests still pass, add integration-level test: multi-account config loaded → request routes to account → agent spawned with correct CURSOR_API_KEY ← (verify: backward compat — single-account mode unchanged, all existing tests pass, new integration flow works end-to-end)

## 5. Documentation & Config

- [x] 5.1 Create example `accounts.example.json` at project root
- [x] 5.2 Update `README.md` — document multi-account setup, `CURSOR_BRIDGE_ACCOUNTS` env var, `accounts.json` schema, `X-Cursor-Account` header, API key mapping, queue behavior
- [x] 5.3 Log multi-account info at startup — number of accounts loaded, routing mode ← (verify: startup logs show account info when multi-account, normal logs when single-account)
