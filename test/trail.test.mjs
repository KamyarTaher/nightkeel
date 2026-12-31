import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import "../evidence/rescues.js";
import { figures } from "../numbers.mjs";
import { trail } from "../trail.mjs";
import { address, full, hash, topic, USDT, word } from "./doubles.mjs";

const {
  NightkeelChain: { Silent },
  NightkeelReserve: { BRIDGE },
  NightkeelRescues: published,
  NightkeelTrail: written,
} = globalThis;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const WALLET = address("5");
const usd = (cents) => BigInt(cents) * 10n ** 16n;
const start = full.payout.time;

// [transaction, from, to, amount, seconds before or after the payout]
const moves = [
  [hash("a"), WALLET, address("6"), usd(100), -9000],
  [hash("b"), BRIDGE, WALLET, usd(99), -8000],
  [hash("c"), WALLET, address("7"), usd(990), -7000],
  [hash("d"), BRIDGE, WALLET, usd(680), 5000],
];
function node(edit = () => {}) {
  const receipts = Object.fromEntries(moves.map(([tx, from, to, amount, after]) => {
    const number = "0x" + (1_000_000 + after).toString(16);
    const log = { address: USDT, topics: [TRANSFER, topic(from), topic(to)], data: "0x" + word(amount) };
    return [tx, { status: "0x1", blockNumber: number, blockHash: "h" + number, logs: [log] }];
  }));
  edit(receipts);
  return (method, [what]) =>
    Promise.resolve(
      method === "eth_getTransactionReceipt"
        ? receipts[what] ?? null
        : { hash: "h" + what, timestamp: "0x" + (start + Number(what) - 1_000_000).toString(16) },
    );
}
const all = moves.map(([tx]) => tx);
const signed = [{ level: "signed", missing: [], at: "2027-01-01T10:40:31.000Z" }];

test("two nodes give the ends of the run, oldest first, and what an outsider can add up", async () => {
  const found = await trail([node(), node()], WALLET, all.toReversed());
  assert.deepEqual(found.transfers.map((t) => [t.way, t.tx, t.amount]), [
    ["in", hash("a"), String(usd(100))],
    ["out", hash("b"), String(usd(99))],
    ["in", hash("c"), String(usd(990))],
    ["out", hash("d"), String(usd(680))],
  ]);
  const f = figures([full], signed, {}, found);
  assert.match(
    f.filled,
    /^10\.90 USDT from \[0x555555…555555\]\(https:\/\/bscscan\.com\/address\/0x5+\): \[transaction 1\]\(.*\), \[transaction 2\]\(/,
  );
  assert.match(
    f.filled,
    /0\.99 USDT came back before the run: \[transaction\]\(https:\/\/bscscan\.com\/tx\/0xb+\)\.$/,
  );
  // 1.00 in, 0.99 out, 9.90 in: at most 9.91. Then 3.05 are paid, and 6.80 go home.
  assert.deepEqual([f.left1, f.left2, f.left4], [
    "At most 9.91 USDT",
    "At most 6.86 USDT. That ceiling alone does not establish whether another payment would fit.",
    "At most 0.06 USDT",
  ]);
  assert.equal(f.publicLeft, "Here we can calculate only a ceiling, ignoring fees.");
  assert.equal(f.leftNow, "at most 6.86 USDT was left after the payment");
  assert.match(f.home, /^6\.80 USDT: \[transaction\]/);
  // The way home was tried before the run, and that is the one step that anybody can look up.
  const link = "https://bscscan.com/tx/" + hash("b");
  const { tried, triedPlain } = figures([full], signed, { tried: "We tried it." }, found);
  assert.equal(tried, `We tried it. [The way home](${link}) is on BNB Chain. The rest is our own word.`);
  assert.equal(
    triedPlain,
    `We tried it. Only the way home can be looked up, the rest is our own word: ${link}`,
  );
});

test("as long as a part of the trail is not written down, its place says so", () => {
  const f = figures([full], signed);
  for (const name of ["filled", "home", "left1", "left2", "left4"]) {
    assert.equal(f[name], "{Not written down yet}", name);
  }
  assert.equal(f.publicLeft, "");
  assert.match(f.paid, /^3\.05 USDT: \[transaction\]/); // the record itself knows this one
  const half = {
    wallet: WALLET,
    transfers: [{ way: "in", tx: hash("a"), amount: String(usd(990)), time: start - 9 }],
  };
  // The deposits are written down, and nothing has come home since: that is no gap in the record.
  const open = figures([full], signed, { tried: "We tried it." }, half);
  assert.deepEqual([open.left1, open.left2, open.home, open.left4], [
    "At most 9.90 USDT",
    "At most 6.85 USDT. That ceiling alone does not establish whether another payment would fit.",
    "Nothing since the run.",
    "Nothing new",
  ]);
  assert.equal(open.tried, "We tried it."); // no transfer came home before the run, so there is no link
});

test("the payout says what NEAR's receipt adds to it, and nothing without one", () => {
  const paid = (level) => figures([full], [{ level, missing: [] }]).paid;
  assert.match(paid("signed"), /\. NEAR's signed receipt names it, and no account\.$/);
  assert.match(
    paid("matched"),
    /\. NEAR's signed receipt fits it\. It names no account, and no transaction\.$/,
  );
  assert.doesNotMatch(paid("repaid"), /receipt/);
  // Many links are only numbers.
  const many = Array.from(
    { length: 5 },
    (_, i) => ({ ...full, payout: { ...full.payout, tx: hash(String(i)) } }),
  );
  const { paid: all } = figures(many, many.map(() => signed[0]));
  assert.match(all, /^15\.25 USDT: \[1\]\(\S+\) \[2\]\(\S+\) \[3\]\(\S+\) \[4\]\(\S+\) \[5\]\(/);
});

test("what an outsider can say about a second payment turns at the size of the first", () => {
  const paid = BigInt(full.payout.amount);
  const after = (rest) => {
    const amount = String(paid + rest);
    const transfers = [{ way: "in", tx: hash("a"), amount, time: start - 9 }];
    return figures([full], signed, {}, { wallet: WALLET, transfers }).left2.split(". ")[1];
  };
  assert.equal(after(paid), "That ceiling alone does not establish whether another payment would fit.");
  assert.equal(after(paid - 1n), "Too little to pay the same once more.");
});

test("a displayed ceiling cannot be rounded below the public remainder", () => {
  const transfers = [{
    way: "in",
    tx: hash("a"),
    time: start - 9,
    amount: String(BigInt(full.payout.amount) + 1n),
  }];
  const bound = figures([full], signed, {}, { wallet: WALLET, transfers });
  assert.equal(bound.left1, "At most 3.0501 USDT");
  assert.match(bound.left2, /^At most 0\.0001 USDT/);
  assert.match(bound.leftNow, /at most 0\.0001 USDT/);
  const refill = { ...transfers[0], time: start + 100, amount: String(usd(990)) };
  const later = figures([full], signed, {}, { wallet: WALLET, transfers: [...transfers, refill] });
  assert.equal(later.firstTrail, bound.firstTrail);
  assert.match(later.firstTrail, /at most 0\.0001 USDT/);
  assert.match(later.left2, /^At most 9\.9001 USDT/);
  transfers[0].amount = "1";
  assert.equal(figures([full], signed, {}, { wallet: WALLET, transfers }).left2, "{Not written down yet}");
});

test("nothing is written from a transfer that does not fit, or from one node alone", async () => {
  const wrong = [
    [(r) => r[hash("a")].status = "0x0", /failed/],
    [(r) => r[hash("a")].logs = [], /holds 0 transfers/],
    [(r) => r[hash("a")].logs.push(r[hash("a")].logs[0]), /holds 2 transfers/],
    [(r) => r[hash("a")].logs[0].address = address("1"), /holds 0 transfers/],
    [(r) => r[hash("d")].logs[0].topics[1] = topic(address("8")), /somebody else than NEAR's bridge/],
  ];
  for (const [edit, reason] of wrong) await assert.rejects(trail([node(edit), node()], WALLET, all), reason);
  await assert.rejects(trail([node()], WALLET, all), /Two nodes/);
  const other = node((r) => r[hash("c")].logs[0].data = "0x" + word(usd(989)));
  await assert.rejects(trail([node(), other], WALLET, all), /disagree/);
  await assert.rejects(trail([node(), node()], WALLET, [all[0], all[0]]), /twice/);
  await assert.rejects(trail([node(), node()], "me", all), /Not an address/);
  await assert.rejects(trail([node(), node()], WALLET, []), /Not a transaction/);
  const pruned = node((r) => delete r[hash("b")]);
  await assert.rejects(trail([node(), pruned], WALLET, all), (e) => e instanceof Silent);
});

test("the published trail belongs to a published run, and is there once one is", () => {
  assert.deepEqual(Object.keys(written), ["wallet", "transfers"]);
  assert.equal(written.transfers.length > 0, published.length > 0, "web/evidence/trail.js");
  assert.doesNotMatch(readFileSync(new URL("../evidence/trail.js", import.meta.url), "utf8"), /test data/i);
});
