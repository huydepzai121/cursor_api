## Why

The proxy currently supports only a single Cursor account (one `agent` binary login or one `CURSOR_API_KEY`). This limits it to local/personal use. Users want to deploy on a VPS with multiple Cursor accounts to pool capacity, distribute load, and serve multiple clients — turning it into a shared, production-grade API gateway.

## What Changes

- Add **account pool** with per-account queue (maxConcurrent=1 default, configurable)
- Add **round-robin / least-busy routing** to distribute requests across accounts
- Add **optional client-directed routing** via `X-Cursor-Account` header or API key mapping
- Add **`accounts.json` config file** for declaring accounts (id, apiKey, maxConcurrent, enabled)
- Pass `CURSOR_API_KEY` per-spawn to the agent child process (no config dir isolation needed)
- **Backward compatible**: no `accounts.json` → single-account mode, identical to current behavior
- When all accounts busy, requests queue with shared `CURSOR_BRIDGE_TIMEOUT_MS` timeout (covers queue wait + agent execution)
- Requested account not found → 404 fail fast
- All accounts disabled → 503

## Capabilities

### New Capabilities
- `account-pool`: Account registry, round-robin/least-busy selection, per-account concurrency queue, busy tracking
- `account-routing`: Request-to-account resolution — header-based (`X-Cursor-Account`), API key mapping, and automatic pool selection
- `accounts-config`: Static `accounts.json` file loading, validation, and backward-compatible single-account fallback

### Modified Capabilities
<!-- No existing spec-level behavior changes. Handlers gain account context but API shape is unchanged. -->

## Impact

- **New files**: `src/lib/account-pool.ts`, `src/lib/accounts-config.ts`, `accounts.json` (example/schema)
- **Modified files**: `src/lib/config.ts`, `src/lib/env.ts`, `src/lib/process.ts`, `src/lib/agent-runner.ts`, `src/lib/agent-cmd-args.ts`, `src/lib/request-listener.ts`, `src/lib/handlers/chat-completions.ts`, `src/lib/handlers/anthropic-messages.ts`
- **No new runtime dependencies** — continues zero-dep design
- **No breaking API changes** — existing clients work without modification
- **Env vars**: no new required env vars; `accounts.json` path optionally configured via `CURSOR_BRIDGE_ACCOUNTS` env var
