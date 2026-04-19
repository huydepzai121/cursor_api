/**
 * CLI auth login flow.
 * Generates PKCE, opens browser for OAuth, polls for completion, saves tokens.
 */
import { execFile } from "node:child_process";
import { platform } from "node:os";

import {
  generateCursorAuthParams,
  getTokenExpiry,
  pollCursorAuth,
} from "./cursor-auth.js";
import { saveAccountTokens } from "./auth-store.js";

/**
 * Open a URL in the user's default browser.
 */
export function openBrowser(url: string): void {
  const os = platform();
  let cmd: string;
  let args: string[];
  if (os === "darwin") {
    cmd = "open";
    args = [url];
  } else if (os === "win32") {
    cmd = "cmd";
    args = ["/c", "start", "", url];
  } else {
    cmd = "xdg-open";
    args = [url];
  }
  execFile(cmd, args, (err) => {
    if (err) {
      console.error("Failed to open browser automatically.");
      console.error("Please open this URL manually:", url);
    }
  });
}

/**
 * Run the interactive auth login flow.
 */
export async function authLogin(
  accountId: string,
  accountsConfigPath: string,
): Promise<void> {
  console.log(`\nAuthenticating account: ${accountId}\n`);

  // Generate PKCE and login URL
  const params = await generateCursorAuthParams();
  console.log("Opening browser for Cursor login...");
  console.log(`Login URL: ${params.loginUrl}\n`);

  openBrowser(params.loginUrl);

  console.log("Waiting for authentication...");

  // Poll for completion
  const result = await pollCursorAuth(params.uuid, params.verifier);

  const tokens = {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    expires: getTokenExpiry(result.accessToken),
  };

  // Save to accounts.json
  saveAccountTokens(accountId, tokens, accountsConfigPath);

  console.log(`\nAuthentication successful!`);
  console.log(`Tokens saved to ${accountsConfigPath} (account: ${accountId})`);
}
