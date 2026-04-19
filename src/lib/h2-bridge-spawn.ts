/**
 * Spawn the Node H2 bridge child process and provide read/write handles.
 * Adapted from opencode-cursor proxy.ts spawnBridge(), using Node.js APIs.
 *
 * The bridge uses length-prefixed framing on stdin/stdout:
 *   [4 bytes big-endian length][payload]
 */
import { spawn } from "node:child_process";
import { resolve as pathResolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = pathResolve(__dirname, "h2-bridge.mjs");
const CURSOR_API_URL = "https://api2.cursor.sh";

/** Length-prefix a message: [4-byte BE length][payload] */
export function lpEncode(data: Uint8Array): Buffer {
  const buf = Buffer.alloc(4 + data.length);
  buf.writeUInt32BE(data.length, 0);
  buf.set(data, 4);
  return buf;
}

/** Connect protocol frame: [1-byte flags][4-byte BE length][payload] */
export function frameConnectMessage(data: Uint8Array, flags = 0): Buffer {
  const frame = Buffer.alloc(5 + data.length);
  frame[0] = flags;
  frame.writeUInt32BE(data.length, 1);
  frame.set(data, 5);
  return frame;
}

export interface BridgeHandle {
  write: (data: Uint8Array) => void;
  end: () => void;
  onData: (cb: (chunk: Buffer) => void) => void;
  onClose: (cb: (code: number) => void) => void;
  kill: () => void;
}

/**
 * Spawn the Node H2 bridge and return read/write handles.
 */
export function spawnBridge(accessToken: string): BridgeHandle {
  const proc = spawn("node", [BRIDGE_PATH], {
    stdio: ["pipe", "pipe", "ignore"],
  });

  // Send config as first message
  const config = JSON.stringify({
    accessToken,
    url: CURSOR_API_URL,
    path: "/agent.v1.AgentService/Run",
  });
  proc.stdin!.write(lpEncode(new TextEncoder().encode(config)));

  const cbs = {
    data: null as ((chunk: Buffer) => void) | null,
    close: null as ((code: number) => void) | null,
  };

  // Read stdout with length-prefixed framing
  let pending = Buffer.alloc(0);

  proc.stdout!.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);

    while (pending.length >= 4) {
      const len = pending.readUInt32BE(0);
      if (pending.length < 4 + len) break;
      const payload = Buffer.from(pending.subarray(4, 4 + len));
      pending = pending.subarray(4 + len);
      cbs.data?.(payload);
    }
  });

  proc.on("exit", (code) => {
    cbs.close?.(code ?? 1);
  });

  return {
    write(data) {
      try {
        proc.stdin!.write(lpEncode(data));
      } catch (err) {
        console.error(
          `[h2-bridge] stdin write failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    },
    end() {
      try {
        proc.stdin!.write(lpEncode(new Uint8Array(0)));
        proc.stdin!.end();
      } catch (err) {
        console.error(
          `[h2-bridge] stdin end failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    },
    onData(cb) {
      cbs.data = cb;
    },
    onClose(cb) {
      cbs.close = cb;
    },
    kill() {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already dead
      }
    },
  };
}
