// Keccak-256 as Ethereum uses it. SHA3-256 pads differently and gives other results, and Deno's node:crypto has neither
// name for it. Only public data is hashed here: signatures of functions, bytecode, addresses and signed transactions.
import { Buffer } from "node:buffer";

const mask = (1n << 64n) - 1n;
const rate = 136;
const constants = [
  0x0000000000000001n,
  0x0000000000008082n,
  0x800000000000808an,
  0x8000000080008000n,
  0x000000000000808bn,
  0x0000000080000001n,
  0x8000000080008081n,
  0x8000000000008009n,
  0x000000000000008an,
  0x0000000000000088n,
  0x0000000080008009n,
  0x000000008000000an,
  0x000000008000808bn,
  0x800000000000008bn,
  0x8000000000008089n,
  0x8000000000008003n,
  0x8000000000008002n,
  0x8000000000000080n,
  0x000000000000800an,
  0x800000008000000an,
  0x8000000080008081n,
  0x8000000000008080n,
  0x0000000080000001n,
  0x8000000080008008n,
];

const rotate = (lane: bigint, by: number) => (lane << BigInt(by) | lane >> BigInt(64 - by)) & mask;

function permute(s: bigint[]) {
  for (const constant of constants) {
    const parity = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
    for (let i = 0; i < 25; i++) s[i] ^= parity[(i + 4) % 5] ^ rotate(parity[(i + 1) % 5], 1);
    let [x, y, lane] = [1, 0, s[1]];
    for (let step = 1; step <= 24; step++) {
      [x, y] = [y, (2 * x + 3 * y) % 5];
      const next = s[x + 5 * y];
      s[x + 5 * y] = rotate(lane, step * (step + 1) / 2 % 64);
      lane = next;
    }
    for (let row = 0; row < 25; row += 5) {
      const r = s.slice(row, row + 5);
      for (let i = 0; i < 5; i++) s[row + i] = r[i] ^ (r[(i + 1) % 5] ^ mask) & r[(i + 2) % 5];
    }
    s[0] ^= constant;
  }
}

export function keccak256(input: Uint8Array): string {
  const padded = new Uint8Array(input.length + rate - input.length % rate);
  padded.set(input);
  padded[input.length] = 1;
  padded[padded.length - 1] |= 128;
  const lanes = new DataView(padded.buffer);
  const state = Array<bigint>(25).fill(0n);
  for (let at = 0; at < padded.length; at += rate) {
    for (let i = 0; i < rate / 8; i++) state[i] ^= lanes.getBigUint64(at + 8 * i, true);
    permute(state);
  }
  const digest = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) digest.writeBigUInt64LE(state[i], 8 * i);
  return "0x" + digest.toString("hex");
}
