// The browser and the command have to say the same about the same record, whatever is missing or wrong. Each case goes
// through web/chain.js, which the judges' page and all texts use, and through tools/rescue-record.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import "../reserve.js";
import "../chain.js";
import "../evidence/rescues.js";
import { Missing, verdict as command, voices } from "../../tools/rescue-record.mjs";
import { address, full, hash, nearEntry, node, sample, WITNESS } from "./doubles.mjs";

const { Silent, evidence, verdict } = globalThis.NightkeelChain;
const codes = { complete: 0, incomplete: 3, wrong: 1 };
const { order: _order, seen: _seen, ...undecided } = full;
const { orderedAt: _at, ...untimed } = undecided;
const receipt = nearEntry(full);
const quiet = nearEntry(full, { destination_tx_hash: undefined });
const part = (name, values) => ({ ...full, [name]: { ...full[name], ...values } });
const less = String(BigInt(full.payout.amount) - 1n);
const other = nearEntry(); // signed by the same witness, for an order that nobody knows

const good = () => node([full]);
const spoiled = (edit) => () => node([full], edit);
// The command and the browser each have their own word for a source that says nothing.
const silent = (kind) => () =>
  Promise.reject(new (kind === "command" ? Missing : Silent)("node.example: no answer"));

async function both(records, receipts, nodes = [good, good]) {
  const proofs = Object.fromEntries(
    records.map((r, i) => [r.payout.tx, receipts[i]]).filter(([, proof]) => proof !== undefined),
  );
  const run = (kind) => nodes.map((make) => make(kind));
  const page = await verdict(records, proofs, run("browser"), WITNESS);
  const { code, text } = await command(records, proofs, run("command"), WITNESS);
  return {
    page,
    code,
    text,
    said: page.entries.flatMap((e) => e.lines.map((l) => `${l.state} ${l.text}`)).join("\n"),
  };
}

// [what is missing, record, receipt, nodes, what the page has to say about it]
const missing = [
  ["NEAR's receipt", full, undefined, undefined, /open NEAR's signed receipt is missing/],
  [
    "the watcher's order",
    undecided,
    receipt,
    undefined,
    /open Our record does not hold the watcher's own order/,
  ],
  [
    "the order and its time",
    untimed,
    receipt,
    undefined,
    /open Our record does not hold the watcher's own order/,
  ],
  ["the receipt and the order", untimed, undefined, undefined, /open NEAR's signed receipt is missing/],
  [
    "one node",
    full,
    receipt,
    [good, silent],
    /open Did the money reach[^]*open Node 2: node\.example: no answer/,
  ],
  ["the other node", full, receipt, [silent, good], /open Is the debt lower[^]*open Node 1/],
  ["both nodes", full, receipt, [silent, silent], /open Node 1[^]*open Node 2/],
  [
    "the payout on one node",
    full,
    receipt,
    [good, spoiled((c) => delete c.receipts[full.payout.tx])],
    /open Node 2: no receipt for/,
  ],
  [
    "a block on one node",
    full,
    receipt,
    [spoiled((c) => delete c.times["0x6c"]), good],
    /open Node 1: no block for/,
  ],
];
for (const [what, record, proof, nodes, reason] of missing) {
  test(`missing: ${what}. The page and the command both say incomplete`, async () => {
    const { page, code, text, said } = await both([record], [proof], nodes);
    assert.equal(page.word, "incomplete", said);
    assert.equal(code, 3, text);
    assert.match(text, /Entry 1: INCOMPLETE/);
    assert.match(said, reason);
    assert.doesNotMatch(said, /^wrong /m);
  });
}

test("only all parts together are complete, in every combination of what is there", async () => {
  for (let set = 0; set < 16; set++) {
    const has = (bit) => (set & (1 << bit)) !== 0;
    const { page, code } = await both(
      [has(0) ? full : undecided],
      [has(1) ? receipt : undefined],
      [has(2) ? good : silent, has(3) ? good : silent],
    );
    assert.equal(page.word, set === 15 ? "complete" : "incomplete", String(set));
    assert.equal(code, codes[page.word], String(set));
  }
});

test("a receipt that names no transaction still counts for both, and both call it circumstantial", async () => {
  const named = await both([full], [receipt]);
  assert.deepEqual([named.page.word, named.code], ["complete", 0], named.text);
  assert.match(named.said, /It names this very transaction/);
  const { page, code, text, said } = await both([full], [quiet]);
  assert.deepEqual([page.word, code], ["complete", 0], text);
  for (const words of [said, text]) assert.match(words, /names no transaction\. [^]*circumstantial/);
});

test("whatever contradicts the record is wrong for both, and never only incomplete", async () => {
  const cases = [
    ["another amount", full, nearEntry(full, { amount_out: less })],
    ["another box", full, nearEntry(full, { recipient: address("9") })],
    ["another token", full, nearEntry(full, { asset: "nep141:wrap.near" })],
    ["another transaction", full, nearEntry(full, { destination_tx_hash: hash("9") })],
    ["not confidential", full, nearEntry(full, { confidential: false })],
    ["another order", full, other],
    ["another ceiling", part("order", { ceiling: "3100000000000000001" }), receipt],
    ["another decision", part("order", { block: 89 }), receipt],
    ["a decision after the payout", part("order", { block: 100 }), receipt],
    ["the same without a receipt", part("order", { block: 100 }), undefined],
    ["a payout above its ceiling", part("order", { ceiling: less }), receipt],
    ["an order without its times", { ...full, seen: undefined }, receipt],
    ["times out of order", part("seen", { settled: full.orderedAt }), receipt],
    ["changed terms", full, {
      ...receipt,
      receipt: { ...receipt.receipt, terms: receipt.receipt.terms + " " },
    }],
    ["another signature", full, { ...receipt, head: { ...receipt.head, signature: "A".repeat(86) + "==" } }],
    ["another repayment", part("rescue", { repaid: less, returned: "1" }), receipt],
    ["another sender", part("payout", { from: address("8") }), receipt],
    ["the borrower's own money", part("payout", { from: full.borrower }), undefined],
    ["a failed payout", full, receipt, [good, spoiled((_, paid) => paid.status = "0x0")]],
    ["a node of another chain", full, receipt, [good, spoiled((c) => c.id = "0x61")]],
    ["a transfer that is not there", full, receipt, [spoiled((_, paid) => paid.logs = []), good]],
    ["another debt on one node", full, receipt, [good, () => node([full], undefined, 1n)]],
  ];
  for (const [what, record, proof, nodes] of cases) {
    const { page, code, text, said } = await both([record], [proof], nodes);
    assert.equal(page.word, "wrong", `${what}\n${said}`);
    assert.equal(code, 1, `${what}\n${text}`);
  }
});

test("several entries are as good as the weakest of them, and nothing counts twice", async () => {
  const second = {
    ...full,
    payout: { ...full.payout, tx: hash("3"), block: 200, time: full.payout.time + 600 },
    rescue: { ...full.rescue, tx: hash("4"), block: 208, time: full.rescue.time + 600 },
    order: { ...full.order, block: 190 },
    orderedAt: full.orderedAt + 600,
    seen: Object.fromEntries(Object.entries(full.seen).map(([step, at]) => [step, at + 600])),
  };
  const nodes = [() => node([full, second]), () => node([full, second])];
  // The log's stand-in gives every entry the same number, so the second one gets one of its own.
  const proof = nearEntry(second, {}, { resourceId: "op_" + "u".repeat(43) });
  const complete = await both([full, second], [receipt, proof], nodes);
  assert.deepEqual([complete.page.word, complete.code], ["complete", 0], complete.text);
  const open = await both([full, second], [receipt, undefined], nodes);
  assert.deepEqual([open.page.word, open.code], ["incomplete", 3], open.text);
  assert.deepEqual(open.page.entries.map((e) => e.word), ["complete", "incomplete"]);
  const twice = await both([full, full], [receipt, receipt]);
  assert.deepEqual([twice.page.word, twice.code], ["wrong", 1]);
  assert.match(
    twice.page.twice.join("\n"),
    /payout of entry 2[^]*repayment of entry 2[^]*receipt of NEAR of entry 2/,
  );
  const borrowed = await both([full, second], [receipt, nearEntry(second)], nodes);
  assert.deepEqual([borrowed.page.word, borrowed.code], ["wrong", 1]);
  assert.deepEqual(borrowed.page.twice, ["The receipt of NEAR of entry 2 counts already"]);
});

test("how much is proven, without asking anyone", async () => {
  const level = async (record, proof) => {
    const { level, missing } = await evidence(record, proof, WITNESS);
    return [level, missing.length];
  };
  assert.deepEqual(await level(full, undefined), ["repaid", 1]);
  assert.deepEqual(await level(undecided, receipt), ["repaid", 1]);
  assert.deepEqual(await level(full, quiet), ["matched", 0]);
  assert.deepEqual(await level(full, receipt), ["signed", 0]);
  await assert.rejects(evidence(full, other, WITNESS), /answers another order/);
  // With the real key of NEAR's witness, no invented receipt gets through.
  await assert.rejects(evidence(full, receipt), /did not sign/);
  assert.equal((await verdict([sample], {}, [good(), good()], WITNESS)).word, "incomplete");
});

test("the command asks the nodes of the page, and a spare one for each that is silent", async () => {
  // Free nodes can go away in the weeks of the judging. bsc-rpc.publicnode.com forgot a receipt within half a day.
  const source = readFileSync(new URL("../../tools/rescue-record.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /publicnode/);
  const { NODES, SPARES } = globalThis.NightkeelChain;
  const run = async (silent, forgetful = []) => {
    const asked = new Set();
    const http = async (url, { body }) => {
      asked.add(url);
      if (silent.includes(url)) throw Error("down");
      const { id, method, params } = JSON.parse(body);
      const result = forgetful.includes(url) && method === "eth_getTransactionReceipt"
        ? null
        : await good()(method, params);
      return Response.json({ jsonrpc: "2.0", id, result });
    };
    const { code } = await command([full], { [full.payout.tx]: receipt }, voices(http), WITNESS);
    return [code, [...asked].sort()];
  };
  const every = (...lists) => lists.flat().sort();
  assert.deepEqual(await run([]), [0, every(NODES)]);
  assert.deepEqual(await run([NODES[0]]), [0, every(NODES, SPARES[0])]);
  assert.deepEqual(await run([NODES[1]]), [0, every(NODES, SPARES[1])]);
  assert.deepEqual(await run(NODES), [0, every(NODES, SPARES)]);
  assert.deepEqual(await run([], [NODES[1]]), [0, every(NODES, SPARES[1])]); // it answers, but it has forgotten
  // A whole line that is silent leaves the proof open, and never makes it wrong.
  assert.deepEqual(await run([NODES[0], SPARES[0]]), [3, every(NODES, SPARES[0])]);
  assert.deepEqual(await run([...NODES, ...SPARES]), [3, every(NODES, SPARES)]);
});

test("a rehearsal can put in its own witness, and then page, texts and command all follow it", async () => {
  // tools/rehearsal/local.mjs does it like this. Without it our own witness counts, and it has not signed this receipt.
  const real = globalThis.NightkeelChain;
  await assert.rejects(real.evidence(full, receipt), /the witness did not sign this/);
  const logged = (record, entry, key) => real.logged(record, entry, key ?? WITNESS);
  globalThis.NightkeelChain = { ...real, logged };
  try {
    assert.equal((await globalThis.NightkeelChain.evidence(full, receipt)).level, "signed");
  } finally {
    globalThis.NightkeelChain = real;
  }
});
