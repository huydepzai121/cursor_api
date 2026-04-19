## ADDED Requirements

### Requirement: Account pool manages concurrent access to Cursor accounts
The system SHALL maintain an in-memory pool of Cursor accounts. Each account SHALL have a FIFO request queue and track the number of currently active (in-flight) requests.

#### Scenario: Request dispatched to idle account
- **WHEN** a request is assigned to an account with active < maxConcurrent
- **THEN** the request SHALL be dispatched immediately (agent process spawned with that account's `CURSOR_API_KEY`)

#### Scenario: Request queued when account is at capacity
- **WHEN** a request is assigned to an account with active >= maxConcurrent
- **THEN** the request SHALL be added to that account's FIFO queue and dispatched when a slot becomes available

#### Scenario: Request dequeued after completion
- **WHEN** an active request on an account completes (success or error)
- **THEN** the account's active count SHALL decrement and the next queued request (if any) SHALL be dispatched

### Requirement: Least-busy account selection
The system SHALL select accounts using a least-busy strategy when no specific account is requested. The least-busy account is the enabled account with the lowest total of (active + queued) requests.

#### Scenario: Multiple idle accounts available
- **WHEN** a request arrives with no account preference and multiple accounts have zero active+queued requests
- **THEN** the system SHALL select one of them (round-robin among ties)

#### Scenario: All accounts have queued requests
- **WHEN** all enabled accounts have active+queued > 0
- **THEN** the system SHALL select the account with the lowest total (active + queued)

### Requirement: Per-account concurrency limit
Each account SHALL have a configurable `maxConcurrent` value (default: 1). The pool SHALL NOT dispatch more than `maxConcurrent` simultaneous agent processes for a single account.

#### Scenario: maxConcurrent respected
- **WHEN** an account has maxConcurrent=2 and 2 active requests
- **THEN** the next request for that account SHALL be queued, not dispatched

### Requirement: Queue timeout uses shared CURSOR_BRIDGE_TIMEOUT_MS
The total time a request spends in queue + agent execution SHALL NOT exceed `CURSOR_BRIDGE_TIMEOUT_MS`. If the timeout expires while the request is still queued, the system SHALL remove it from the queue and return HTTP 504 Gateway Timeout.

#### Scenario: Request times out in queue
- **WHEN** a request has been queued for the full `CURSOR_BRIDGE_TIMEOUT_MS` duration without being dispatched
- **THEN** the system SHALL return HTTP 504 with `{"error": {"message": "Queue timeout — all accounts busy", "code": "queue_timeout"}}`

### Requirement: Disabled accounts are excluded from pool
Accounts with `enabled: false` SHALL NOT be selected by automatic routing and SHALL NOT accept queued requests.

#### Scenario: All accounts disabled
- **WHEN** a request arrives and all accounts have `enabled: false`
- **THEN** the system SHALL return HTTP 503 with `{"error": {"message": "No available accounts", "code": "no_accounts"}}`
