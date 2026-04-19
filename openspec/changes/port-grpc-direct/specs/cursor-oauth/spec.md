## ADDED Requirements

### Requirement: PKCE challenge generation
The system SHALL generate a PKCE verifier (96 random bytes, base64url-encoded) and SHA-256 challenge using Web Crypto API (`crypto.subtle`).

#### Scenario: Generate valid PKCE pair
- **WHEN** `generatePKCE()` is called
- **THEN** it returns `{ verifier, challenge }` where verifier is a base64url string and challenge is the SHA-256 hash of verifier in base64url

### Requirement: OAuth login URL construction
The system SHALL construct a Cursor login URL at `https://cursor.com/loginDeepControl` with query params: `challenge`, `uuid` (random UUID), `mode=login`, `redirectTarget=cli`.

#### Scenario: Generate login params
- **WHEN** `generateCursorAuthParams()` is called
- **THEN** it returns `{ verifier, challenge, uuid, loginUrl }` where loginUrl points to `https://cursor.com/loginDeepControl` with correct query parameters

### Requirement: Auth polling
The system SHALL poll `https://api2.cursor.sh/auth/poll?uuid=...&verifier=...` with exponential backoff (base 1s, multiplier 1.2, max 10s) up to 150 attempts.

#### Scenario: User completes login
- **WHEN** the poll endpoint returns HTTP 200 with `{ accessToken, refreshToken }`
- **THEN** the function returns both tokens

#### Scenario: User has not completed login yet
- **WHEN** the poll endpoint returns HTTP 404
- **THEN** the system continues polling with increased delay

#### Scenario: Too many consecutive errors
- **WHEN** 3 consecutive non-404 errors occur during polling
- **THEN** the system throws an error indicating polling failure

#### Scenario: Polling timeout
- **WHEN** 150 attempts are exhausted without success
- **THEN** the system throws a timeout error

### Requirement: Token refresh
The system SHALL refresh expired tokens by POSTing to `https://api2.cursor.sh/auth/exchange_user_api_key` with the refresh token as Bearer auth.

#### Scenario: Successful refresh
- **WHEN** the refresh endpoint returns HTTP 200 with new tokens
- **THEN** the function returns `{ access, refresh, expires }` with expires derived from JWT exp claim minus 5-minute safety margin

#### Scenario: Refresh failure
- **WHEN** the refresh endpoint returns a non-200 status
- **THEN** the function throws an error with the response body

### Requirement: JWT expiry extraction
The system SHALL extract the `exp` claim from a JWT access token and subtract a 5-minute safety margin. If the token cannot be parsed, it SHALL fall back to 1 hour from now.

#### Scenario: Valid JWT with exp claim
- **WHEN** a valid JWT with `exp` field is provided
- **THEN** the expiry is `exp * 1000 - 5 * 60 * 1000` (milliseconds)

#### Scenario: Invalid or unparseable token
- **WHEN** the token is not a valid JWT
- **THEN** the expiry defaults to `Date.now() + 3600 * 1000`

### Requirement: Token auto-refresh before gRPC request
The system SHALL check token expiry before each gRPC request. If the token is expired or within the safety margin, it SHALL refresh and persist the new tokens.

#### Scenario: Token is still valid
- **WHEN** `Date.now() < oauth.expires`
- **THEN** the existing accessToken is used without refresh

#### Scenario: Token is expired
- **WHEN** `Date.now() >= oauth.expires`
- **THEN** the system refreshes the token, updates in-memory cache, and persists to accounts.json

#### Scenario: Concurrent refresh deduplication
- **WHEN** multiple requests trigger refresh for the same account simultaneously
- **THEN** only one refresh request is made; all waiters receive the same result
