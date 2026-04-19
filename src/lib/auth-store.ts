/**
 * OAuth token storage and refresh management.
 * In-memory cache with file persistence and concurrent refresh deduplication.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { CursorCredentials } from "./cursor-auth.js";
import { refreshCursorToken } from "./cursor-auth.js";

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expires: number;
}

// In-memory token cache keyed by account ID
const tokenCache = new Map<string, OAuthTokens>();

// Pending refresh promises for deduplication
const pendingRefreshes = new Map<string, Promise<OAuthTokens>>();

/**
 * Get a valid access token for the given account.
 * Refreshes automatically if expired; deduplicates concurrent refresh calls.
 */
export async function getAccessToken(
  accountId: string,
  oauth: OAuthTokens,
  accountsConfigPath: string,
): Promise<string> {
  // Use cached tokens if available and not expired
  const cached = tokenCache.get(accountId);
  const tokens = cached ?? oauth;

  if (Date.now() < tokens.expires) {
    return tokens.accessToken;
  }

  // Token expired — refresh (with deduplication)
  const refreshed = await refreshWithDedup(accountId, tokens.refreshToken);

  // Update cache
  tokenCache.set(accountId, refreshed);

  // Persist to accounts.json (best-effort)
  persistTokens(accountId, refreshed, accountsConfigPath);

  return refreshed.accessToken;
}

async function refreshWithDedup(
  accountId: string,
  refreshToken: string,
): Promise<OAuthTokens> {
  const existing = pendingRefreshes.get(accountId);
  if (existing) return existing;

  const promise = refreshCursorToken(refreshToken)
    .then((creds) => ({
      accessToken: creds.accessToken,
      refreshToken: creds.refreshToken,
      expires: creds.expires,
    }))
    .finally(() => {
      pendingRefreshes.delete(accountId);
    });

  pendingRefreshes.set(accountId, promise);
  return promise;
}

/**
 * Persist refreshed tokens back to accounts.json.
 * Best-effort — failures are logged but not thrown.
 */
function persistTokens(
  accountId: string,
  tokens: OAuthTokens,
  configPath: string,
): void {
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const config = JSON.parse(raw) as {
      accounts: Array<{ id: string; oauth?: OAuthTokens; [k: string]: unknown }>;
      [k: string]: unknown;
    };

    const account = config.accounts?.find((a) => a.id === accountId);
    if (account) {
      account.oauth = tokens;
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
    }
  } catch (err) {
    console.error(
      `[auth-store] Failed to persist tokens for ${accountId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * Save OAuth tokens for a new or existing account in accounts.json.
 * Used by the auth CLI command after interactive login.
 */
export function saveAccountTokens(
  accountId: string,
  tokens: OAuthTokens,
  configPath: string,
): void {
  let config: {
    accounts: Array<{ id: string; oauth?: OAuthTokens; maxConcurrent?: number; enabled?: boolean; [k: string]: unknown }>;
    routing?: unknown;
  };

  try {
    const raw = fs.readFileSync(configPath, "utf8");
    config = JSON.parse(raw);
    if (!Array.isArray(config.accounts)) {
      config.accounts = [];
    }
  } catch {
    config = { accounts: [] };
  }

  const existing = config.accounts.find((a) => a.id === accountId);
  if (existing) {
    existing.oauth = tokens;
  } else {
    config.accounts.push({
      id: accountId,
      oauth: tokens,
      maxConcurrent: 1,
      enabled: true,
    });
  }

  // Ensure directory exists
  const dir = path.dirname(configPath);
  if (dir && dir !== ".") {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");

  // Update in-memory cache
  tokenCache.set(accountId, tokens);
}

/**
 * Clear cached tokens (for testing).
 */
export function clearTokenCache(): void {
  tokenCache.clear();
  pendingRefreshes.clear();
}
