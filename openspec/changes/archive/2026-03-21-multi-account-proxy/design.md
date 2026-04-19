## Context

The proxy currently operates as a single-account bridge: one `agent` binary, one login/API key. Each request spawns a child process `agent --print ...` and streams or collects its output.

Key existing modules:
- `config.ts` / `env.ts` — load env vars into `BridgeConfig`
- `process.ts` — `spawn()` child process with `resolveAgentCommand()`
- `agent-runner.ts` — `runAgentSync()` / `runAgentStream()` wrapping `process.ts`
- `agent-cmd-args.ts` — build CLI args array
- `request-listener.ts` — route HTTP requests to handlers
- `handlers/chat-completions.ts`, `handlers/anthropic-messages.ts` — parse request, call agent, format response

Cursor agent CLI supports `--api-key <key>` and `CURSOR_API_KEY` env var for stateless per-invocation auth. No config dir isolation needed.

## Goals / Non-Goals

**Goals:**
- Pool multiple Cursor accounts behind one proxy endpoint
- Per-account concurrency queue (default maxConcurrent=1)
- Round-robin / least-busy automatic account selection
- Optional client-directed routing via `X-Cursor-Account` header
- Optional API key-to-account mapping in config
- Backward compatible: no `accounts.json` → single-account mode unchanged
- Zero new runtime dependencies

**Non-Goals:**
- Account health monitoring / auto-disable (admin manages manually)
- Hot-reload of accounts config (restart to apply changes)
- Per-account model restrictions or quotas
- Admin API for runtime account management
- Streaming improvements for thinking models (CLI limitation)

## Decisions

### D1: Auth isolation via `CURSOR_API_KEY` env var per-spawn

**Choice**: Pass `CURSOR_API_KEY` in the child process env when spawning agent. No `CURSOR_CONFIG_DIR` isolation.

**Why**: Research confirms `CURSOR_API_KEY` is stateless and per-invocation. The agent CLI reads it directly — no file-based credential store involved. This avoids creating/managing per-account home directories.

**Alternative considered**: `CURSOR_CONFIG_DIR` per account — adds complexity for no benefit since API key auth doesn't touch the config dir.

### D2: Account pool with per-account queue

**Choice**: In-memory account pool. Each account has a FIFO queue. When a request arrives, pick the least-busy enabled account (fewest queued + active requests). If the account is at `maxConcurrent`, the request waits in that account's queue.

**Why**: Simple, no external dependencies. Concurrency limit of 1 is the safe default (unknown if Cursor supports parallel requests per account).

**Alternative considered**: External queue (Redis, Bull) — overkill for this use case. SQLite — adds a runtime dependency.

### D3: Account resolution order

**Choice**: Resolution follows this priority:
1. `X-Cursor-Account: <id>` header → find account by id → 404 if not found
2. API key mapping (`routing.keyMap` in accounts.json) → map client's Bearer token to account id
3. Auto-select from pool (round-robin / least-busy)

**Why**: Gives clients explicit control when needed, with sensible auto-routing as default.

### D4: Shared timeout for queue + execution

**Choice**: `CURSOR_BRIDGE_TIMEOUT_MS` (default 300s) covers the entire lifecycle: queue wait + agent spawn + execution.

**Why**: Simpler than separate timeouts. A request that waits 290s in queue and gets 10s of execution is still within the 300s budget — client doesn't care where the time was spent.

### D5: Static `accounts.json` config file

**Choice**: JSON file read at startup. Path from `CURSOR_BRIDGE_ACCOUNTS` env var, default `./accounts.json`. Missing file → single-account mode.

**Format**:
```json
{
  "accounts": [
    {
      "id": "acct-1",
      "apiKey": "cur_xxx",
      "maxConcurrent": 1,
      "enabled": true
    }
  ],
  "routing": {
    "keyMap": {
      "sk-client-abc": "acct-1"
    }
  }
}
```

**Why**: Simple, VPS-friendly, no database. Restart to apply changes is acceptable for a proxy managing a handful of accounts.

### D6: Backward compatibility — no accounts.json means single-account

**Choice**: When `accounts.json` is missing or empty, the proxy behaves exactly as it does today: one agent binary, auth from `agent login` or `CURSOR_API_KEY` env var.

**Why**: Existing users must not be affected. Zero-config upgrade path.

### D7: Inject account into existing handler flow

**Choice**: `request-listener.ts` resolves the account before calling handlers. The resolved account (or `undefined` for single-account mode) is passed through the handler context. `agent-runner.ts` and `process.ts` accept an optional `apiKey` parameter and inject it into the child process env.

**Why**: Minimal changes to handler signatures. Account resolution is a cross-cutting concern handled at the routing layer.

## Risks / Trade-offs

- **[Unknown Cursor concurrency limits]** → Mitigation: default `maxConcurrent: 1` per account. Users can increase after testing.
- **[API key in config file on disk]** → Mitigation: document that `accounts.json` should have restricted file permissions (600). Consider env var interpolation in a future version.
- **[Queue starvation if one account is slow]** → Mitigation: least-busy selection naturally avoids slow accounts. Shared timeout prevents infinite waits.
- **[No hot-reload]** → Mitigation: acceptable for small account pools. Document restart requirement clearly.
