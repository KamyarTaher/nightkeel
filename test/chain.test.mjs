import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import real from "./near-log.json" with { type: "json" };
import "../reserve.js";
import "../chain.js";
import { read as tool } from "../../tools/rescue-record.mjs";
import { LoanWatcher } from "../../watcher/health.ts";
import { address, change, hash, nearEntry, node, sample, topic, WITNESS, word } from "./doubles.mjs";

const { ask, compare, connect, decided, logged, read, rootOf } = globalThis.NightkeelChain;
const states = async (record, nodes) =>
  Object.fromEntries((await ask(record, nodes)).checks.map(({ name, state }) => [name, state]));
const all = (state) => ({ box: state, payout: state, sender: state, debt: state, rest: state });

test("two nodes that know the rescue confirm every point, and Venus says what is still owed", async () => {
  assert.deepEqual(await states(sample, [node(), node()]), all("ok"));
  const said = await read(node(), sample);
  assert.deepEqual(said.venus, {
    payer: sample.box,
    repaid: sample.rescue.repaid,
    left: "6950000000000000000",
  });
});

test("the page and the command read the same values from a node", async () => {
  const { borrower: _b, market: _m, note: _n, orderedAt: _o, factory: _f, ...published } = sample;
  const ours = await read(node(), sample);
  const theirs = await tool(node(), sample.factory, sample.payout.tx, sample.rescue.tx);
  const { borrower, market, ...rescue } = ours.rescue;
  assert.deepEqual({ box: ours.box, payout: { tx: sample.payout.tx, ...ours.payout } }, {
    box: theirs.box,
    payout: theirs.payout,
  });
  assert.deepEqual({ tx: sample.rescue.tx, ...rescue }, theirs.rescue);
  assert.deepEqual([borrower, market], [theirs.borrower, theirs.market]);
  assert.deepEqual({ box: theirs.box, payout: theirs.payout, rescue: theirs.rescue }, published);
});

test("a changed record is contradicted at the point that was changed", async () => {
  const nodes = [node(), node()];
  const less = (BigInt(sample.payout.amount) - 1n).toString();
  assert.equal((await states(change("payout", { amount: less }), nodes)).payout, "wrong");
  assert.equal((await states(change("payout", { time: sample.payout.time - 1 }), nodes)).payout, "wrong");
  assert.equal((await states(change("payout", { from: address("8") }), nodes)).sender, "wrong");
  assert.equal((await states(change("rescue", { repaid: less }), nodes)).debt, "wrong");
  assert.equal((await states(change("rescue", { time: sample.rescue.time - 1 }), nodes)).debt, "wrong");
  assert.equal((await states(change("rescue", { returned: "1" }), nodes)).rest, "wrong");
  assert.equal((await states(change("rescue", { caller: address("8") }), nodes)).rest, "wrong");
});

test("a chain that tells another story than the record is caught", async () => {
  const wrong = [
    ["box", (c, _p, _s, key) => c.boxes[key] = address("f")],
    ["sender", (_c, paid) => paid.logs[0].topics[1] = topic(sample.borrower)],
    // The box says that it repaid, and Venus says something else.
    [
      "debt",
      (_c, _p, settled) => settled.logs[0].data = settled.logs[0].data.replace(word(sample.box), word(1)),
    ],
    [
      "debt",
      (_c, _p, settled) =>
        settled.logs[0].data = settled.logs[0].data.replace(word(sample.rescue.repaid), word(3n)),
    ],
  ];
  for (const [name, edit] of wrong) {
    const found = await states(sample, [node([sample], edit), node([sample], edit)]);
    assert.equal(found[name], "wrong", name);
  }
  // One false node is enough to contradict.
  assert.equal((await states(sample, [node(), node([sample], wrong[0][1])])).box, "wrong");
  // Two nodes that name a different debt do not confirm it.
  assert.equal((await states(sample, [node(), node([sample], undefined, 1n)])).debt, "wrong");
});

test("a silent, foreign or incomplete node never confirms anything, and never contradicts either", async () => {
  const silent = [
    () => Promise.reject(Error("no answer")),
    node([sample], (c) => c.id = "0x61"),
    node([sample], (c) => delete c.receipts[sample.payout.tx]),
    node([sample], (_c, paid) => paid.status = "0x0"),
    node([sample], (_c, _p, settled) => settled.blockHash = "fork"),
    node([sample], (_c, paid) => paid.logs = []),
    node([sample], (_c, paid) => paid.logs.push(paid.logs[0])),
    node([sample], (_c, _p, settled) => settled.logs.shift()), // no repayment at Venus
    node([sample], (_c, _p, settled) => settled.logs.pop()), // no Rescued event
    node([sample], (_c, _p, settled) => settled.logs[1].address = address("7")),
  ];
  for (const other of silent) assert.deepEqual(await states(sample, [node(), other]), all("open"));
  assert.deepEqual(await states(sample, [silent[0], silent[0]]), all("open"));
  await assert.rejects(ask(sample, [node()]), /two nodes/);
  assert.deepEqual(new Set(compare(sample, [Error("a"), Error("b")]).map((c) => c.state)), new Set(["open"]));
});

test("a silent node is replaced by the spare one of its own line, and a node that answers never is", async () => {
  const { NODES, SPARES, Silent, either } = globalThis.NightkeelChain;
  const asked = [];
  const says = (name, answer) => () => {
    asked.push(name);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  const tried = async (first, spare) => {
    asked.length = 0;
    const voice = either(says("first", first), says("spare", spare));
    const answers = [await voice("a", []), await voice("b", [])];
    return [...answers, ...asked].join(" ");
  };
  assert.equal(await tried("0x1", "0x2"), "0x1 0x1 first first");
  assert.equal(await tried(new Silent("403"), "0x2"), "0x2 0x2 first spare spare");
  assert.equal(await tried(null, "0x2"), "0x2 0x2 first spare spare"); // it no longer knows this transaction
  await assert.rejects(tried(new Silent("a"), new Silent("b")), (error) => error instanceof Silent);
  await assert.rejects(tried(new TypeError("a fault of our own"), "0x2"), /a fault of our own/);
  // Two voices, four nodes. No node speaks for both.
  assert.deepEqual([NODES.length, SPARES.length], [2, 2]);
  assert.equal(new Set([...NODES, ...SPARES].map((url) => new URL(url).host)).size, 4);
});

test("a question to a node carries nothing but the question", async () => {
  const seen = [];
  const http = (url, options) => {
    seen.push([url, options]);
    return Promise.resolve({ json: () => Promise.resolve({ result: "0x38" }) });
  };
  assert.equal(await connect("https://node.example", http)("eth_chainId", []), "0x38");
  const [[url, options]] = seen;
  assert.equal(url, "https://node.example");
  assert.deepEqual(JSON.parse(options.body), { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] });
  assert.deepEqual(options.headers, { "Content-Type": "application/json" });
  assert.deepEqual([options.redirect, options.referrerPolicy], ["error", "no-referrer"]);
  const refuse = () =>
    Promise.resolve({ json: () => Promise.resolve({ error: { message: "limit exceeded" } }) });
  await assert.rejects(connect("https://node.example", refuse)("eth_call", []), /limit exceeded/);
});

// --- NEAR's receipt ---

test("a receipt that NEAR logged and its witness signed proves the payout", async () => {
  const { terms, at, names } = await logged(sample, nearEntry(), WITNESS);
  assert.deepEqual([terms.confidential, terms.recipient, names], [true, sample.box, true]);
  assert.equal(at, "2027-01-01T10:40:31.000Z");
  const quiet = await logged(sample, nearEntry(sample, { destination_tx_hash: undefined }), WITNESS);
  assert.equal(quiet.names, false);
});

test("a receipt of another payment, or a changed one, proves nothing", async () => {
  const less = (BigInt(sample.payout.amount) - 1n).toString();
  const wrong = [
    [nearEntry(sample, { confidential: false }), /not confidential/],
    [nearEntry(sample, { recipient: address("9") }), /another address/],
    [nearEntry(sample, { amount_out: less }), /another amount/],
    [nearEntry(sample, { asset: "nep141:wrap.near" }), /another token/],
    [nearEntry(sample, { chain: "eth" }), /not a payout to BNB Chain/],
    [nearEntry(sample, { destination_tx_hash: hash("9") }), /another transaction/],
    [nearEntry(sample, {}, { action: "execute.settled" }), /not a receipt/],
    [nearEntry(sample, {}, { agent: "someone" }), /not a receipt/],
  ];
  for (const [entry, reason] of wrong) await assert.rejects(logged(sample, entry, WITNESS), reason);

  const edit = (part, values) => {
    const entry = nearEntry();
    return { ...entry, [part]: { ...entry[part], ...values } };
  };
  const good = nearEntry();
  const forged = [
    [edit("receipt", { terms: good.receipt.terms.replace("nk-test", "nk-fake") }), /terms were changed/],
    [edit("receipt", { opening: good.receipt.opening.replace("2027", "2026") }), /does not hold/],
    [edit("receipt", { leaf_index: "4" }), /does not hold/],
    [edit("receipt", { leaf_index: "11" }), /does not reach/],
    [edit("receipt", { origin: "elsewhere/log" }), /another log/],
    [edit("head", { payload: good.head.payload.replace("\\n11\\n", "\\n12\\n") }), /did not sign/],
    [{ ...good, path: good.path.slice(1) }, /path is too short|does not hold/],
    [{ ...good, path: [...good.path, good.path[0]] }, /too long/],
  ];
  for (const [entry, reason] of forged) await assert.rejects(logged(sample, entry, WITNESS), reason);
  // Signed by somebody else than NEAR's witness, whose key is in chain.js.
  await assert.rejects(logged(sample, nearEntry()), /did not sign/);
});

test("a receipt counts for the order that the watcher itself decided on, and for no other", async () => {
  const usd = 10n ** 18n;
  const watcher = new LoanWatcher(sample.box, "warm");
  const seen = { block: 98, observedAt: 1000, weighted: 11n * usd, debt: 10n * usd };
  const { order, body } = watcher.observe(seen, seen, 1000, 20n * usd, usd / 100n);
  const record = { ...sample, order: { block: seen.block, ceiling: order.ceiling.toString() } };
  assert.equal(await decided(record, body), 98);
  assert.equal(await decided(record, (await logged(record, nearEntry(record), WITNESS)).terms), 98);
  await assert.rejects(
    decided({ ...record, order: { ...record.order, block: 99 } }, body),
    /answers another order/,
  );
  await assert.rejects(decided({ ...record, box: address("9") }, body), /answers another order/);
  await assert.rejects(decided(record, { ...body, max_amount_in: "1" }), /another ceiling/);
  assert.equal(await decided(sample, body), undefined);
});

test("the same arithmetic holds for NEAR's real log", async () => {
  const bytes = (text) => new Uint8Array(Buffer.from(text, "base64"));
  const [, size, root] = JSON.parse(real.head.payload).checkpoint.split("\n");
  const found = await rootOf(bytes(real.leaf), BigInt(real.index), BigInt(size), real.path.map(bytes));
  assert.equal(Buffer.from(found).toString("base64"), root);
  // The witness key in chain.js is the one that signed it: the check gets past the signature, and stops at the receipt.
  const entry = { ...nearEntry(), head: real.head };
  await assert.rejects(logged(sample, entry), /path is too short/);
});
