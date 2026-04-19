import { describe, expect, it } from "vitest";

import { lpEncode, frameConnectMessage } from "./h2-bridge-spawn.js";

describe("lpEncode", () => {
  it("encodes empty data as 4-byte zero header", () => {
    const result = lpEncode(new Uint8Array(0));
    expect(result).toHaveLength(4);
    expect(result.readUInt32BE(0)).toBe(0);
  });

  it("encodes payload with correct big-endian length prefix", () => {
    const payload = new Uint8Array([0x01, 0x02, 0x03]);
    const result = lpEncode(payload);
    expect(result).toHaveLength(7);
    expect(result.readUInt32BE(0)).toBe(3);
    expect(result[4]).toBe(0x01);
    expect(result[5]).toBe(0x02);
    expect(result[6]).toBe(0x03);
  });

  it("handles larger payloads correctly", () => {
    const payload = new Uint8Array(1000).fill(0xaa);
    const result = lpEncode(payload);
    expect(result).toHaveLength(1004);
    expect(result.readUInt32BE(0)).toBe(1000);
    expect(result[4]).toBe(0xaa);
    expect(result[1003]).toBe(0xaa);
  });
});

describe("frameConnectMessage", () => {
  it("encodes with default flags=0", () => {
    const payload = new Uint8Array([0x10, 0x20]);
    const result = frameConnectMessage(payload);
    expect(result).toHaveLength(7);
    expect(result[0]).toBe(0); // flags
    expect(result.readUInt32BE(1)).toBe(2); // length
    expect(result[5]).toBe(0x10);
    expect(result[6]).toBe(0x20);
  });

  it("encodes with custom flags byte", () => {
    const payload = new Uint8Array([0xff]);
    const result = frameConnectMessage(payload, 0b00000010);
    expect(result[0]).toBe(0b00000010);
    expect(result.readUInt32BE(1)).toBe(1);
    expect(result[5]).toBe(0xff);
  });

  it("produces correct 5-byte header for empty payload", () => {
    const result = frameConnectMessage(new Uint8Array(0));
    expect(result).toHaveLength(5);
    expect(result[0]).toBe(0);
    expect(result.readUInt32BE(1)).toBe(0);
  });

  it("round-trips with lpEncode-style parsing", () => {
    const payload = new TextEncoder().encode("hello");
    const frame = frameConnectMessage(payload, 0);

    // Parse: 1 byte flags + 4 byte length + payload
    const flags = frame[0];
    const len = frame.readUInt32BE(1);
    const body = frame.subarray(5, 5 + len);

    expect(flags).toBe(0);
    expect(len).toBe(5);
    expect(new TextDecoder().decode(body)).toBe("hello");
  });
});
