import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { calldata, castSigner, VUSDT } from "../bnb.ts";
import { keccak256 } from "../keccak.ts";
import { BORROWER, FACTORY } from "./doubles.ts";

const env = { PATH: process.env.PATH };

const state = fileURLToPath(new URL("../.state/", import.meta.url));
mkdirSync(state, { recursive: true });
const folder = mkdtempSync(state);
after(() => rmSync(folder, { recursive: true }));

test("cast signs the box call as asked, from an encrypted keystore, without a node", async () => {
  const [password, wrong] = [join(folder, "password"), join(folder, "wrong")];
  writeFileSync(password, "of a test");
  writeFileSync(wrong, "something else");
  // The sender of the example in EIP-155. Everybody knows its key.
  const example = "0x" + "46".repeat(32);
  execFileSync("cast", ["wallet", "import", "settler", "--keystore-dir", folder, "--private-key", example], {
    env: { ...env, CAST_UNSAFE_PASSWORD: "of a test" },
    stdio: "ignore",
  });
  const keystore = join(folder, "settler");
  await assert.rejects(castSigner(keystore, wrong));
  const signer = await castSigner(keystore, password);
  assert.equal(signer.address, "0x9d8a62f656a8d1615c1294fd71e9cfb3e4855a4f");

  const data = calldata(
    "rescueChecked(address,address,uint256,uint256,uint256)",
    BORROWER,
    VUSDT,
    3n * 10n ** 18n,
    10n ** 16n,
    1_799_000_060n,
  );
  const raw = await signer.sign({
    chainId: 56,
    nonce: 7,
    gasPrice: 100_000_000n,
    gas: 1_151_090n,
    to: FACTORY,
    data,
  });
  const read = JSON.parse(execFileSync("cast", ["decode-transaction", raw], { env, encoding: "utf8" }));
  const { r: _r, s: _s, v: _v, ...fields } = read;
  assert.deepEqual(fields, {
    signer: signer.address,
    type: "0x0",
    chainId: "0x38",
    nonce: "0x7",
    gasPrice: "0x5f5e100",
    gas: "0x119072",
    to: FACTORY,
    value: "0x0",
    input: data,
    hash: keccak256(Buffer.from(raw.slice(2), "hex")), // so the hash in the log is the one on the chain
  });
});
