#!/usr/bin/env node

import fs from "node:fs";
import { fileURLToPath } from "node:url";

import pkg from "../package.json" with { type: "json" };
import { loadBridgeConfig } from "./lib/config.js";
import { authLogin } from "./lib/auth-cli.js";
import { startBridgeServer } from "./lib/server.js";

const __filename = fileURLToPath(import.meta.url);
const realArgv1 = process.argv[1]
  ? fs.realpathSync(process.argv[1])
  : "";
const isMainModule = realArgv1 === fs.realpathSync(__filename);

export function parseArgs(argv: string[]) {
  let tailscale = false;
  let help = false;

  for (const arg of argv) {
    if (arg === "--tailscale") {
      tailscale = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return { tailscale, help };
}

function printHelp() {
  console.log("cursor-api-proxy");
  console.log("");
  console.log("Usage:");
  console.log("  cursor-api-proxy [--tailscale]");
  console.log("  cursor-api-proxy auth login [--id <account-id>]");
  console.log("");
  console.log("Commands:");
  console.log("  auth login   Authenticate a Cursor account via OAuth");
  console.log("    --id <id>  Account ID (default: \"default\")");
  console.log("");
  console.log("Options:");
  console.log("  --tailscale  Bind to 0.0.0.0 for tailnet/LAN access");
  console.log("  -h, --help   Show this help message");
}

async function handleAuthCommand(argv: string[]): Promise<boolean> {
  if (argv[0] !== "auth") return false;

  const subCmd = argv[1];
  if (subCmd !== "login") {
    if (subCmd === "--help" || subCmd === "-h" || !subCmd) {
      console.log("Usage: cursor-api-proxy auth login [--id <account-id>]");
      return true;
    }
    throw new Error(`Unknown auth subcommand: ${subCmd}`);
  }

  // Parse --id flag
  let accountId = "default";
  const remaining = argv.slice(2);
  for (let i = 0; i < remaining.length; i++) {
    if (remaining[i] === "--id" && remaining[i + 1]) {
      accountId = remaining[i + 1];
      i++;
    } else if (remaining[i] === "--help" || remaining[i] === "-h") {
      console.log("Usage: cursor-api-proxy auth login [--id <account-id>]");
      return true;
    } else {
      throw new Error(`Unknown auth login argument: ${remaining[i]}`);
    }
  }

  const config = loadBridgeConfig({});
  await authLogin(accountId, config.accountsConfigPath);
  return true;
}

async function main() {
  const argv = process.argv.slice(2);

  // Check for auth subcommand first
  if (argv[0] === "auth") {
    await handleAuthCommand(argv);
    return;
  }

  const args = parseArgs(argv);

  if (args.help) {
    printHelp();
    return;
  }

  const config = loadBridgeConfig({ tailscale: args.tailscale });
  startBridgeServer({ version: pkg.version, config });
}

if (isMainModule) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
