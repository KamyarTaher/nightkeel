import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { entry, Missing, pathOf, prove, verdict } from "../../tools/rescue-record.mjs";
import type { Rpc } from "../bnb.ts";
import { WAD } from "../health.ts";
import { connect, follow, logger, parsePolicy } from "../live.ts";
import { ownerAccount } from "../owner.ts";
import { Store } from "../store.ts";
import {
  BORROWER,
  BOX,
  boxBuild,
  FACTORY,
  factoryBuild,
  LogDouble,
  signer,
  STRANGER,
  World,
} from "./doubles.ts";

type Json = Record<string, unknown>;
type Receipt = { version: number; origin: string; leaf_index: string; opening: string; terms: string };
const { rootOf } = (globalThis as unknown as { NightkeelChain: Json }).NightkeelChain as {
  rootOf: (leaf: Uint8Array, index: bigint, size: bigint, path: Uint8Array[]) => Promise<Uint8Array>;
};
const state = fileURLToPath(new URL("../.state/", import.meta.url));
mkdirSync(state, { recursive: true });
const root = mkdtempSync(state);
after(() => rmSync(root, { recursive: true }));

// One whole rescue on the doubles, by the watcher itself, with the log it leaves behind.
async function rescue(settle?: (world: World) => void) {
  const world = new World();
  Object.assign(world.chain, { weighted: 184n * WAD / 10n, debt: 10n * WAD });
  world.near.usdt = 10n * WAD;
  world.sleep(4500);
  if (settle) {
    const { deliver } = world.near;
    world.near.deliver = (box, amount) => {
      const tx = deliver(box, amount);
      settle(world);
      return tx;
    };
  }
  const lines: string[] = [];
  const outside = {
    http: world.http,
    nodes: world.nodes(),
    signer,
    clock: world,
    log: logger((line) => lines.push(line), () => world.now()),
    build: { factory: factoryBuild, box: boxBuild },
  };
  const wiring = connect(world.config, outside, parsePolicy("190,185,250"), BOX);
  const store = new Store(mkdtempSync(root + "/"), BOX, "warm", { create: true, sync: false });
  await follow(wiring, wiring.start(store, 1), () => false);
  store.close();
  await world.sleep(60_000);

  const [operation] = world.near.operations;
  const refuse = () => Promise.reject(Error("a receipt needs no signature"));
  const account = ownerAccount({
    apiKey: world.near.apiKey,
    owner: undefined as never,
    nonce: refuse,
    http: world.http,
    clock: world,
  });
  const receipt = await account.receipt(world.near.agentId, operation.id) as Receipt;
  const settled = world.chain.logs.find(({ address }) => address === BOX)!.tx;
  const nodes = world.nodes();
  const log = lines.join("\n");
  const record: Json & { payout: Json; rescue: Json; order: Json; seen: Json; orderedAt: number } =
    await entry(
      nodes,
      FACTORY,
      operation.tx,
      settled,
      { note: "Test data", log },
    );
  const proof = await prove(receipt, world.near.log.http);
  const ask = (
    records: unknown[],
    proofs: Json,
    rpcs: Rpc[] = nodes,
  ): Promise<{ code: number; text: string }> => verdict(records, proofs, rpcs, world.near.log.key);
  return { world, nodes, log, record, proof, receipt, payout: operation.tx!, settled, ask };
}
type Rescue = Awaited<ReturnType<typeof rescue>>;
const alone = ({ ask, payout, record, proof }: Rescue, change: Json = {}, other: unknown = proof) =>
  ask([{ ...record, ...change }], { [payout]: other });

test("one command joins NEAR's receipt, the transfer and the repayment, and gives each time on its own", async () => {
  const r = await rescue();
  const { code, text } = await alone(r);
  assert.equal(code, 0, text);
  const paid = "3.0521 USDT"; // rounded down
  const said = [
    "Entry 1: complete",
    `NEAR logged a confidential payout of ${paid} to the box at 2027-`,
    "NEAR's receipt names this very transaction",
    `its reference is the one of the decision in block ${r.record.order.block}`,
    `${paid} reached the box in block ${r.record.payout.block}, and not from the borrower`,
    `Venus took ${paid} from the box for this loan, and 6.9478 USDT is still owed`,
    "0.00 USDT went back to the borrower",
  ];
  for (const part of said) assert.ok(text.includes(part), part + "\n" + text);
  assert.match(
    text,
    /accepted by NEAR 0 s, payout in a block 3[01] s, payout final 3\d s, box called 3\d s, repayment in a block 3\d s, repayment final 3\d s/,
  );
  assert.equal(text.match(/^ {2}ok {4}/gm)!.length, text.split("\n").length - 1);
});

test("a changed amount, a changed box and a receipt that counted before are refused", async () => {
  const r = await rescue();
  const { record, proof } = r;
  const { payout, rescue: repaid, order, seen } = record;
  const less = String(BigInt(payout.amount as string) - 1n);
  const terms = (change: Json) => ({
    ...proof,
    receipt: { ...proof.receipt, terms: JSON.stringify({ ...JSON.parse(proof.receipt.terms), ...change }) },
  });
  const other = await rescue((world) => world.time += 0); // another run, with a witness of its own
  const cases: [string, Json, unknown, RegExp][] = [
    [
      "amount",
      { payout: { ...payout, amount: less } },
      proof,
      /NEAR's receipt: it paid another amount[^]*transfer into the box/,
    ],
    [
      "box",
      { box: "0x" + "99".repeat(20) },
      proof,
      /it paid another address[^]*into the box, found 0/,
    ],
    [
      "repaid",
      { rescue: { ...repaid, repaid: less, returned: "1" } },
      proof,
      /Venus recorded another repayment/,
    ],
    ["returned", { rescue: { ...repaid, returned: "1" } }, proof, /something else came out/],
    ["sender", { payout: { ...payout, from: "0x" + "88".repeat(20) } }, proof, /from somebody else/],
    ["own money", { payout: { ...payout, from: BORROWER } }, proof, /the borrower paid the box/],
    ["terms", {}, terms({ amount_out: less }), /the terms were changed/],
    ["witness", {}, other.proof, /the witness did not sign this/],
    ["decision", { order: { ...order, block: Number(order.block) - 1 } }, proof, /belongs to another order/],
    [
      "ceiling",
      { order: { ...order, ceiling: String(BigInt(order.ceiling as string) + 1n) } },
      proof,
      /another ceiling/,
    ],
    ["low ceiling", { order: { ...order, ceiling: less } }, proof, /above its ceiling/],
    ["later decision", { order: { ...order, block: payout.block } }, proof, /older than the decision/],
    ["no times", { seen: undefined }, proof, /the watcher's part is incomplete/],
    ["order of times", { seen: { ...seen, settled: record.orderedAt } }, proof, /out of order/],
  ];
  for (const [name, change, evidence, reason] of cases) {
    const { code, text } = await alone(r, change, evidence);
    assert.equal(code, 1, name + "\n" + text);
    assert.match(text, /DOES NOT MATCH/, name);
    assert.match(text, reason, name);
  }
  // The same rescue twice, and one receipt for two payouts.
  const twice = await r.ask([record, record], { [r.payout]: proof });
  assert.equal(twice.code, 1);
  assert.match(twice.text, /the payout of entry 2 counts already/);
  assert.match(twice.text, /the repayment of entry 2 counts already/);
  assert.match(twice.text, /the receipt of NEAR of entry 2 counts already/);
  // A second payout of the same amount to the same box does not get the first one's receipt.
  const { world } = r;
  const second = world.chain.transfer(STRANGER, BOX, BigInt(payout.amount as string));
  const settled = world.chain.strangerSettles();
  const later = await entry(r.nodes, FACTORY, second, settled, {
    note: "Test data",
    orderedAt: record.orderedAt,
  });
  later.order = { ...order, block: Number(payout.block) + 1 };
  later.seen = { accepted: later.payout.time, credit: later.payout.time, settled: later.payout.time };
  later.orderedAt = later.payout.time;
  const { code, text } = await r.ask([record, later], { [r.payout]: proof, [second]: proof });
  assert.equal(code, 1);
  assert.match(text, /Entry 1: complete[^]*Entry 2: DOES NOT MATCH[^]*another transaction/);
});

test("a source that is missing leaves the entry incomplete, neither good nor bad", async () => {
  const r = await rescue();
  const { ask, payout, record, proof, world } = r;
  const [good] = world.nodes();
  const silent: Rpc = () => Promise.reject(new Missing("two.example: no answer"));
  const pruned: Rpc = (method, params) =>
    method === "eth_getTransactionReceipt" ? Promise.resolve(null) : good(method, params);
  const { order: _order, seen: _seen, ...undecided } = record;
  const cases: [Json, Json, Rpc[], RegExp][] = [
    [record, {}, [good, good], /OPEN {2}NEAR's receipt is missing/],
    [record, { [payout]: proof }, [good, silent], /OPEN {2}two\.example: no answer/],
    [record, { [payout]: proof }, [silent, silent], /no answer(?![^]*reached the box)/],
    [record, { [payout]: proof }, [pruned, good], /OPEN {2}no receipt for/],
    [undecided, { [payout]: proof }, [good, good], /OPEN {2}without the watcher's decision/],
  ];
  for (const [entry, proofs, nodes, reason] of cases) {
    const { code, text } = await ask([entry], proofs, nodes);
    assert.equal(code, 3, text);
    assert.match(text, /Entry 1: INCOMPLETE/);
    assert.match(text, reason);
  }
  // A node that answers something else is not silent. It contradicts.
  const failed: Rpc = async (method, params) => {
    const answer = await good(method, params);
    return method === "eth_getTransactionReceipt" ? { ...answer as Json, status: "0x0" } : answer;
  };
  assert.equal((await ask([record], { [payout]: proof }, [good, failed])).code, 1);
});

test("a receipt that names no transaction still counts, and is called circumstantial", async () => {
  const r = await rescue();
  const { log } = r.world.near;
  const terms = JSON.parse(r.proof.receipt.terms);
  delete terms.destination_tx_hash;
  const at = Number(r.record.payout.time) * 1000;
  const quiet = await prove(log.record("op_" + "q".repeat(43), terms, at), log.http);
  const { code, text } = await alone(r, {}, quiet);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /names no transaction\. Box, amount and reference tie it to this one, which is circumstantial/,
  );
});

test("the way from a receipt to the signed state of the log is right for every size", async () => {
  const log = new LogDouble();
  const leaves = log.leaves;
  for (const size of [1, 2, 3, 255, 256, 257, 511, 512, 513, 700]) {
    log.leaves = leaves.slice(0, size);
    const nonce = "0".repeat(64);
    const head = await (await log.http(`https://api.agentsonintents.com/tee/witness?nonce=${nonce}`)).json();
    const expected = JSON.parse(head.payload).checkpoint.split("\n")[2];
    const tile = async (level: number, number: number, width: number) => {
      const name = `${level}/${String(number).padStart(3, "0")}` + (width < 256 ? `.p/${width}` : "");
      const reply = await log.http(`https://log.agentsonintents.com/tile/${name}`);
      assert.equal(reply.status, 200, `${size}: ${name}`);
      return Buffer.from(await reply.arrayBuffer());
    };
    for (const index of [0, 1, 2, 127, 254, 255, 256, 300, 510, 511, 512, 699, size - 1]) {
      if (index >= size) continue;
      const path = await pathOf(index, size, tile);
      const found = await rootOf(leaves[index], BigInt(index), BigInt(size), path);
      assert.equal(Buffer.from(found).toString("base64"), expected, `leaf ${index} of ${size}`);
    }
  }
});

test("a proof is made only from a fresh signature and a log that answers", async () => {
  const { world, receipt, record, ask, payout } = await rescue();
  const { log } = world.near;
  // The log has grown since the witness looked, and the part that it signed is only there as a whole tile.
  while (log.leaves.length < 1100) log.leaves.push(Buffer.alloc(32, log.leaves.length % 251));
  for (const [signed, partial] of [[705, true], [705, false], [1100, false]] as const) {
    Object.assign(log, { signed, partial });
    const { code, text } = await ask([record], { [payout]: await prove(receipt, log.http) });
    assert.equal(code, 0, text);
  }
  const missing = (reason: RegExp) => (e: Error) => e instanceof Missing && reason.test(e.message);
  log.signed = Number(receipt.leaf_index);
  await assert.rejects(prove(receipt, log.http), missing(/not signed this receipt yet/));
  log.signed = 1100;
  const holes: typeof fetch = (input) =>
    String(input).includes("/tile/") ? Promise.resolve(new Response("", { status: 404 })) : log.http(input);
  await assert.rejects(prove(receipt, holes), missing(/does not hand out this part/));
  log.down = true;
  await assert.rejects(prove(receipt, log.http), missing(/did not answer/));
  log.down = false;
  // An old answer, played again.
  const old = "https://api.agentsonintents.com/tee/witness?nonce=" + "1".repeat(64);
  const replay: typeof fetch = (input) => log.http(String(input).includes("witness") ? old : input);
  await assert.rejects(prove(receipt, replay), /answered another question/);
});

test("the watcher's log has to be the one of this rescue, from the decision to the end", async () => {
  const r = await rescue();
  const { nodes, payout, settled, log } = r;
  const take = (text: string) => entry(nodes, FACTORY, payout, settled, { note: "Test data", log: text });
  const without = (event: string) =>
    log.split("\n").filter((line) => !line.includes(`"${event}"`)).join("\n");
  for (const event of ["ordered", "landed", "settled"]) {
    await assert.rejects(take(without(event)), /does not follow the rescue to its end/, event);
  }
  const block = /"block":(\d+)/.exec(log.split("\n").find((line) => line.includes('"ordered"'))!)![1];
  await assert.rejects(take(log.replace(`"block":${block}`, `"block":${Number(block) - 1}`)), /another box/);
  assert.deepEqual(await take("READY\n" + log + "\nEnded: 1 of 1"), await take(log)); // other output does not disturb

  // NEAR's answer to the order was lost, so nobody saw when it was accepted.
  const lost = await take(without("accepted"));
  assert.equal(lost.seen.accepted, undefined);
  const { code, text } = await r.ask([lost], { [payout]: r.proof });
  assert.equal(code, 0, text);
  assert.match(text, /by the watcher's own clock: payout in a block/);

  // Somebody else settled the box, so there was no call of ours to date.
  const helped = await rescue((world) => world.chain.strangerSettles());
  assert.equal(helped.record.seen.called, undefined);
  assert.equal((helped.record.rescue as Json).caller, STRANGER);
  assert.equal((await alone(helped)).code, 0);
});
