import * as fs from "node:fs";

export type OAuthConfig = {
  accessToken: string;
  refreshToken: string;
  expires: number;
};

export type AccountConfig = {
  id: string;
  /** Cursor API key for CLI mode. Optional if oauth is provided. */
  apiKey?: string;
  /** OAuth tokens for gRPC-direct mode. Takes priority over apiKey when present. */
  oauth?: OAuthConfig;
  maxConcurrent: number;
  enabled: boolean;
};

export type RoutingConfig = {
  keyMap?: Record<string, string>;
};

export type AccountsFileConfig = {
  accounts: AccountConfig[];
  routing?: RoutingConfig;
};

type RawAccount = {
  id?: unknown;
  apiKey?: unknown;
  oauth?: unknown;
  maxConcurrent?: unknown;
  enabled?: unknown;
};

type RawConfig = {
  accounts?: unknown;
  routing?: { keyMap?: unknown };
};

/**
 * Load and validate accounts config from a JSON file.
 * Returns undefined if file does not exist (single-account fallback).
 * Throws on malformed JSON, missing required fields, or duplicate IDs.
 */
export function loadAccountsConfig(
  filePath: string,
): AccountsFileConfig | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      (err as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return undefined;
    }
    throw err;
  }

  let parsed: RawConfig;
  try {
    parsed = JSON.parse(raw) as RawConfig;
  } catch {
    throw new Error(`accounts config: invalid JSON in ${filePath}`);
  }

  if (!Array.isArray(parsed.accounts)) {
    throw new Error(
      `accounts config: "accounts" must be an array in ${filePath}`,
    );
  }

  if (parsed.accounts.length === 0) {
    console.warn(
      `[accounts-config] Warning: empty accounts array in ${filePath} — using single-account mode`,
    );
    return undefined;
  }

  const seenIds = new Set<string>();
  const accounts: AccountConfig[] = [];

  for (let i = 0; i < parsed.accounts.length; i++) {
    const entry = parsed.accounts[i] as RawAccount;

    if (typeof entry.id !== "string" || !entry.id.trim()) {
      throw new Error(
        `accounts config: account[${i}] missing required field "id"`,
      );
    }

    const id = entry.id.trim();
    if (seenIds.has(id)) {
      throw new Error(`accounts config: duplicate account id "${id}"`);
    }
    seenIds.add(id);

    const hasApiKey = typeof entry.apiKey === "string" && !!entry.apiKey.trim();
    const hasOauth = isValidOAuthConfig(entry.oauth);

    if (!hasApiKey && !hasOauth) {
      throw new Error(
        `accounts config: account[${i}] ("${id}") must have at least "apiKey" or "oauth"`,
      );
    }

    const maxConcurrent =
      typeof entry.maxConcurrent === "number" &&
      Number.isInteger(entry.maxConcurrent) &&
      entry.maxConcurrent > 0
        ? entry.maxConcurrent
        : 1;

    const enabled = typeof entry.enabled === "boolean" ? entry.enabled : true;

    const account: AccountConfig = { id, maxConcurrent, enabled };
    if (hasApiKey) {
      account.apiKey = (entry.apiKey as string).trim();
    }
    if (hasOauth) {
      const raw = entry.oauth as { accessToken: string; refreshToken: string; expires: number };
      account.oauth = {
        accessToken: raw.accessToken,
        refreshToken: raw.refreshToken,
        expires: raw.expires,
      };
    }

    accounts.push(account);
  }

  let keyMap: Record<string, string> | undefined;
  if (
    parsed.routing?.keyMap &&
    typeof parsed.routing.keyMap === "object" &&
    !Array.isArray(parsed.routing.keyMap)
  ) {
    keyMap = parsed.routing.keyMap as Record<string, string>;
    for (const [clientKey, accountId] of Object.entries(keyMap)) {
      if (typeof accountId !== "string") {
        throw new Error(
          `accounts config: routing.keyMap["${clientKey}"] value must be a string`,
        );
      }
      if (!seenIds.has(accountId)) {
        throw new Error(
          `accounts config: routing.keyMap["${clientKey}"] references unknown account "${accountId}"`,
        );
      }
    }
  }

  const routing: RoutingConfig | undefined = parsed.routing
    ? { keyMap }
    : undefined;

  return { accounts, routing };
}

function isValidOAuthConfig(oauth: unknown): boolean {
  if (!oauth || typeof oauth !== "object") return false;
  const o = oauth as Record<string, unknown>;
  return (
    typeof o.accessToken === "string" &&
    !!o.accessToken &&
    typeof o.refreshToken === "string" &&
    !!o.refreshToken &&
    typeof o.expires === "number"
  );
}
