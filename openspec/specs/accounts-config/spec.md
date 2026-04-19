## ADDED Requirements

### Requirement: Load accounts from JSON config file
The system SHALL load account configuration from a JSON file at startup. The file path SHALL be determined by the `CURSOR_BRIDGE_ACCOUNTS` env var, defaulting to `./accounts.json` relative to cwd.

#### Scenario: Config file exists and is valid
- **WHEN** the proxy starts and `accounts.json` exists with valid JSON
- **THEN** the system SHALL parse the file and initialize the account pool with the declared accounts

#### Scenario: Config file missing — single-account fallback
- **WHEN** the proxy starts and no `accounts.json` exists (or `CURSOR_BRIDGE_ACCOUNTS` points to a nonexistent file)
- **THEN** the system SHALL operate in single-account mode, identical to current behavior (agent login or `CURSOR_API_KEY` env var)

#### Scenario: Config file is malformed JSON
- **WHEN** the proxy starts and `accounts.json` contains invalid JSON
- **THEN** the system SHALL log an error message and exit with a non-zero code

### Requirement: Account config schema validation
Each account entry SHALL have: `id` (string, unique), `apiKey` (string, non-empty). Optional fields: `maxConcurrent` (positive integer, default 1), `enabled` (boolean, default true).

#### Scenario: Valid account entry
- **WHEN** an account has `{"id": "a1", "apiKey": "cur_xxx"}`
- **THEN** the system SHALL accept it with defaults `maxConcurrent: 1`, `enabled: true`

#### Scenario: Missing required field
- **WHEN** an account entry lacks `id` or `apiKey`
- **THEN** the system SHALL log a validation error and exit with a non-zero code

#### Scenario: Duplicate account IDs
- **WHEN** two accounts share the same `id`
- **THEN** the system SHALL log a validation error and exit with a non-zero code

#### Scenario: Empty accounts array
- **WHEN** `accounts.json` has `{"accounts": []}`
- **THEN** the system SHALL log a warning and operate in single-account mode

### Requirement: Routing config is optional
The `routing` field in `accounts.json` SHALL be optional. When present, `routing.keyMap` maps client Bearer tokens to account IDs.

#### Scenario: No routing config
- **WHEN** `accounts.json` has no `routing` field
- **THEN** the system SHALL use only header-based and pool-based account resolution

#### Scenario: Key map with valid entries
- **WHEN** `routing.keyMap` contains `{"sk-abc": "acct-1"}`
- **THEN** requests with `Authorization: Bearer sk-abc` SHALL route to `acct-1`

### Requirement: Agent process receives account API key
When in multi-account mode, the system SHALL pass the resolved account's `apiKey` as the `CURSOR_API_KEY` environment variable to the spawned agent child process.

#### Scenario: Agent spawned with account key
- **WHEN** a request is dispatched to account `acct-1` with `apiKey: "cur_xxx"`
- **THEN** the agent child process SHALL have `CURSOR_API_KEY=cur_xxx` in its environment

#### Scenario: Single-account mode — no key injection
- **WHEN** operating in single-account mode (no accounts.json)
- **THEN** the agent child process SHALL inherit the parent process environment as before (no additional `CURSOR_API_KEY` injection by the proxy)
