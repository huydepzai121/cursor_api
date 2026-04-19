## ADDED Requirements

### Requirement: Auth login subcommand
The CLI SHALL support `cursor-api-proxy auth login [--id <account-id>]` to interactively authenticate a Cursor account via OAuth.

#### Scenario: Login with default account ID
- **WHEN** user runs `cursor-api-proxy auth login`
- **THEN** the system uses account ID "default", generates PKCE params, opens the login URL in the browser, polls for completion, and saves tokens to accounts.json

#### Scenario: Login with custom account ID
- **WHEN** user runs `cursor-api-proxy auth login --id myaccount`
- **THEN** the system uses "myaccount" as the account ID and saves tokens under that ID

#### Scenario: Account already exists in accounts.json
- **WHEN** the target account ID already exists in accounts.json
- **THEN** the system updates the existing account's `oauth` field with new tokens (preserving other fields like `maxConcurrent`, `enabled`)

#### Scenario: Account does not exist yet
- **WHEN** the target account ID is not in accounts.json
- **THEN** the system creates a new account entry with `{ id, oauth: {...}, maxConcurrent: 1, enabled: true }`

#### Scenario: accounts.json does not exist
- **WHEN** the accounts.json file does not exist
- **THEN** the system creates it with `{ accounts: [{ new account }] }`

### Requirement: Browser launch for OAuth
The system SHALL open the Cursor login URL in the user's default browser using a platform-appropriate command (`open` on macOS, `xdg-open` on Linux, `start` on Windows).

#### Scenario: macOS
- **WHEN** running on macOS (darwin)
- **THEN** the system executes `open <loginUrl>`

#### Scenario: Linux
- **WHEN** running on Linux
- **THEN** the system executes `xdg-open <loginUrl>`

#### Scenario: Windows
- **WHEN** running on Windows (win32)
- **THEN** the system executes `start <loginUrl>`

### Requirement: CLI help text for auth
The help output SHALL include the `auth login` subcommand with usage information.

#### Scenario: Help output
- **WHEN** user runs `cursor-api-proxy --help` or `cursor-api-proxy auth --help`
- **THEN** the output includes auth login usage: `cursor-api-proxy auth login [--id <account-id>]`

### Requirement: Token persistence to accounts.json
The system SHALL write OAuth tokens to accounts.json using the accounts config path from env (`CURSOR_BRIDGE_ACCOUNTS` or default `./accounts.json`).

#### Scenario: Write tokens to existing file
- **WHEN** tokens are acquired and accounts.json exists
- **THEN** the file is read, the account entry is updated/added, and the file is written back with 2-space JSON indentation

#### Scenario: Write tokens atomically
- **WHEN** writing tokens to accounts.json
- **THEN** the system reads the current file, modifies in memory, and writes the full file (not append), preserving existing accounts and routing config

### Requirement: OAuth field in AccountConfig
The `AccountConfig` type SHALL accept an optional `oauth` field with `{ accessToken: string, refreshToken: string, expires: number }`. When `oauth` is present, `apiKey` becomes optional.

#### Scenario: Account with oauth only (no apiKey)
- **WHEN** an account has `oauth` but no `apiKey`
- **THEN** the account is valid and uses gRPC-direct mode

#### Scenario: Account with both oauth and apiKey
- **WHEN** an account has both `oauth` and `apiKey`
- **THEN** gRPC-direct mode is preferred (oauth takes priority)

#### Scenario: Account with only apiKey (existing behavior)
- **WHEN** an account has `apiKey` but no `oauth`
- **THEN** the account uses CLI spawn mode (unchanged)

#### Scenario: Account with neither oauth nor apiKey
- **WHEN** an account has neither `oauth` nor `apiKey`
- **THEN** the config validation throws an error requiring at least one authentication method
