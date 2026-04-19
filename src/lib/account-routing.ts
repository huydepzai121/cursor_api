import type { IncomingMessage } from "node:http";

import type { AccountPool, AcquiredAccount } from "./account-pool.js";
import { AccountPoolError } from "./account-pool.js";
import type { AccountConfig, RoutingConfig } from "./accounts-config.js";
import { extractBearerToken } from "./http.js";

export type ResolvedAccount = AcquiredAccount;

/**
 * Resolve which account to use for a request.
 *
 * Priority: (1) X-Cursor-Account header, (2) API key mapping, (3) auto pool.
 */
export async function resolveAccount(
  req: IncomingMessage,
  pool: AccountPool,
  routing: RoutingConfig | undefined,
  timeoutMs: number,
): Promise<ResolvedAccount> {
  // 1. Explicit header
  const headerValue = req.headers["x-cursor-account"];
  const accountId =
    typeof headerValue === "string" ? headerValue.trim() : undefined;

  if (accountId) {
    return pool.acquire({ accountId, timeoutMs });
  }

  // 2. API key mapping
  if (routing?.keyMap) {
    const token = extractBearerToken(req);
    if (token && token in routing.keyMap) {
      const mappedId = routing.keyMap[token];
      return pool.acquire({ accountId: mappedId, timeoutMs });
    }
  }

  // 3. Auto pool selection
  return pool.acquire({ timeoutMs });
}

/**
 * Determine routing mode for an account: gRPC-direct (has OAuth) or CLI spawn.
 */
export function resolveRoutingMode(
  account: AccountConfig | undefined,
): "grpc" | "cli" {
  return account?.oauth ? "grpc" : "cli";
}

/**
 * Map AccountPoolError codes to HTTP status codes.
 */
export function poolErrorToStatus(err: AccountPoolError): number {
  switch (err.code) {
    case "account_not_found":
      return 404;
    case "no_accounts":
      return 503;
    case "queue_timeout":
      return 504;
    default:
      return 500;
  }
}
