## ADDED Requirements

### Requirement: Account resolution by X-Cursor-Account header
When a request includes the `X-Cursor-Account` header, the system SHALL use the header value as the account ID and route the request to that specific account.

#### Scenario: Valid account ID in header
- **WHEN** request has `X-Cursor-Account: acct-1` and account `acct-1` exists and is enabled
- **THEN** the request SHALL be routed to account `acct-1`

#### Scenario: Account ID not found
- **WHEN** request has `X-Cursor-Account: nonexistent`
- **THEN** the system SHALL return HTTP 404 with `{"error": {"message": "Account not found: nonexistent", "code": "account_not_found"}}`

#### Scenario: Account exists but disabled
- **WHEN** request has `X-Cursor-Account: acct-1` and account `acct-1` has `enabled: false`
- **THEN** the system SHALL return HTTP 404 with `{"error": {"message": "Account not found: acct-1", "code": "account_not_found"}}`

### Requirement: Account resolution by API key mapping
When no `X-Cursor-Account` header is present and the client's Bearer token matches a key in `routing.keyMap`, the system SHALL route the request to the mapped account.

#### Scenario: Bearer token maps to account
- **WHEN** request has `Authorization: Bearer sk-client-abc` and `routing.keyMap` contains `{"sk-client-abc": "acct-1"}`
- **THEN** the request SHALL be routed to account `acct-1`

#### Scenario: Mapped account not found or disabled
- **WHEN** the mapped account ID does not exist or is disabled
- **THEN** the system SHALL return HTTP 404 with `{"error": {"message": "Account not found: <id>", "code": "account_not_found"}}`

### Requirement: Automatic pool selection as fallback
When neither `X-Cursor-Account` header nor API key mapping resolves an account, the system SHALL use the account pool's least-busy selection.

#### Scenario: No header, no key mapping
- **WHEN** request has no `X-Cursor-Account` header and Bearer token is not in `routing.keyMap`
- **THEN** the system SHALL select an account via least-busy pool selection

### Requirement: Resolution priority order
The system SHALL resolve accounts in this exact order: (1) `X-Cursor-Account` header, (2) API key mapping, (3) automatic pool selection. The first match wins.

#### Scenario: Header takes precedence over key mapping
- **WHEN** request has both `X-Cursor-Account: acct-2` and a Bearer token that maps to `acct-1`
- **THEN** the request SHALL be routed to `acct-2`
