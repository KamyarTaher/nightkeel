// The programs that build our figures about the real loans again, with stand-ins for their sources.
import assert from "node:assert/strict";
import test from "node:test";
import { changes } from "../activity.mjs";
import { archive, carried, follow, pack, question, unpack, warning } from "../model-loans.mjs";
import { blockAt, victims } from "../recount.mjs";
import { address, word } from "./doubles.mjs";

const { NightkeelChain: { Silent } } = globalThis;

test("many questions in one, and each answer or its absence comes back in its place", () => {
  // tryAggregate(false, [(0x11…11, 0xabfceffc + word), (0x22…22, 0x7dc0d1d0)]), as `cast calldata` encodes it.
  const calls = [question(address("1"), "0xabfceffc", 5), question(address("2"), "0x7dc0d1d0")];
  const expected = [
    "0xbce38bd7",
    word(0),
    word(64),
    word(2),
    word(64),
    word(224), // two offsets, counted from the first of them
    word(address("1")),
    word(64),
    word(36),
    "abfceffc",
    word(5),
    "0".repeat(56),
    word(address("2")),
    word(64),
    word(4),
    "7dc0d1d0",
    "0".repeat(56),
  ].join("");
  assert.equal(pack(calls), expected);
  // [(true, 0x…07…09), (false, 0x)]
  const answer = [
    "0x",
    word(32),
    word(2),
    word(64),
    word(224),
    word(1),
    word(64),
    word(64),
    word(7),
    word(9),
    word(0),
    word(64),
    word(0),
  ];
  assert.deepEqual(unpack(answer.join("")), [[7n, 9n], undefined]);
});

test("a node that refuses does not stop the others, and silence of all is silence", async () => {
  const answer = "0x" + [32, 1, 32, 1, 64, 32, 42].map(word).join("");
  let refused = 0;
  const deaf = () => (refused++, Promise.reject(Error("limit")));
  const empty = () => Promise.resolve("0x"); // what a node says that no longer knows the block
  const asked = [];
  const good = (_method, [, block]) => (asked.push(block), new Promise((r) => setTimeout(r, 25, answer)));
  // The work takes longer than the patience. That is no silence, as long as answers go on coming.
  const chain = archive([deaf, empty, good], { abreast: 1, patience: 400, rest: 1 });
  const call = [{ to: address("1"), data: "0x7dc0d1d0" }];
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => chain(call, 100 + i)));
  assert.deepEqual(all, Array(20).fill([[42n]]));
  assert.ok(refused > 0);
  assert.equal(new Set(asked).size, 20);
  await assert.rejects(archive([deaf], { patience: 3, rest: 1 })(call, 1), (e) => e instanceof Silent);
});

test("nodes that go silent in the middle of the work end it soon", { timeout: 5000 }, async () => {
  let left = 5;
  const dying = () =>
    left-- > 0 ? Promise.resolve("0x" + [32, 0, 0].map(word).join("")) : Promise.reject(Error("gone"));
  const chain = archive([dying], { patience: 30, rest: 1 });
  const all = Array.from({ length: 40 }, () => chain([], 1));
  await assert.rejects(Promise.all(all), (e) => e instanceof Silent);
  const ends = await Promise.allSettled(all);
  assert.equal(ends.filter(({ status }) => status === "fulfilled").length, 5);
});

test("blocks and times go evenly between two liquidations", () => {
  const events = [[1000, "2026-12-04T12:00:00Z"], [1100, "2026-12-04T12:01:40Z"], [
    1300,
    "2026-12-04T12:03:20Z",
  ]]
    .map(([blockNumber, blockTimestamp]) => ({ blockNumber: String(blockNumber), blockTimestamp }));
  const noon = Date.parse("2026-12-04T12:00:00Z") / 1000;
  const block = blockAt(events);
  assert.deepEqual([0, 50, 100, 150, 200].map((s) => block(noon + s)), [1000, 1050, 1100, 1200, 1300]);
});

test("the accounts that lost enough within the hours, each from its first liquidation there", () => {
  const event = (borrowerAddress, minute, block, taken, paid) => ({
    borrowerAddress,
    blockNumber: String(block),
    blockTimestamp: new Date(Date.UTC(2026, 11, 4, 12, minute)).toISOString(),
    collateralSeizedUsdCents: String(taken * 100),
    repayAmountUsdCents: String(paid * 100),
  });
  const events = [
    event("aa", -1, 90, 9000, 1000), // before the hours
    event("aa", 5, 110, 6600, 6000),
    event("aa", 2, 105, 4400, 4000), // the first within them, though it comes later in the list
    event("bb", 3, 106, 10989, 9990), // one dollar short
    event("cc", 60, 200, 9000, 1000), // after them
  ];
  const noon = Date.UTC(2026, 11, 4, 12);
  const found = victims(events, noon, noon + 3_600_000, 1000);
  assert.deepEqual([...found], [["0xaa", { cents: 100_000, first: noon + 120_000, block: 105 }]]);
});

test("a loan's need is its largest shortfall, in percent of the debt at noon, with its own prices for both sides", () => {
  const thresholds = new Map([["coin", 0.8], ["usd", 0.8]]);
  const prices = new Map([["coin", [100, 90, 60, 80]], ["usd", [1, 1, 1, 1]]]);
  // 15 coins at 80% against 1,000 dollars: 1,200, 1,080, 720 and 960 are counted.
  const loan = { positions: [["coin", 15, 0], ["usd", 0, 1000]], minute: 3 };
  const { need, health, fits } = follow(loan, prices, thresholds);
  assert.ok(Math.abs(need - 28) < 1e-9);
  assert.deepEqual(health.map((h) => h.toFixed(2)), ["1.20", "1.08", "0.72", "0.96"]);
  // At the first liquidation the health has to be within 3% of 1.00, a minute earlier or later. Here it is not.
  assert.equal(fits, false);
  assert.equal(
    follow({ ...loan, positions: [["coin", 15.6, 0], ["usd", 0, 1000]] }, prices, thresholds).fits,
    true,
  );
  const near = (minute) =>
    follow({ positions: [["coin", 15.6, 0], ["usd", 0, 1000]], minute }, prices, thresholds).fits;
  assert.deepEqual([1, 2, 3].map(near), [false, true, true]); // 1.12, 0.75 and then 1.00
  // A loan that never falls short needs less than nothing, and is covered by any reserve.
  assert.ok(follow({ ...loan, positions: [["coin", 30, 0], ["usd", 0, 1000]] }, prices, thresholds).need < 0);
});

test("a warning runs from the last fall below the threshold, and a missing price is the last one", () => {
  const health = [1.3, 1.12, 1.2, 1.14, 1.08, 1.01, 0.99];
  assert.equal(warning(health, 6, 1.15), 3); // it was below 1.15 before, and came back
  assert.equal(warning(health, 6, 1.1), 2);
  assert.equal(warning([1.05, 1.04, 0.99], 2, 1.1), 2); // below from the start
  assert.deepEqual(carried([0, 5, 0, 0, 7, 0]), [0, 5, 5, 5, 7, 7]);
});

test("less debt is a repayment, more collateral a supply, and everything else is nothing", () => {
  const [usdt, coin] = [address("1"), address("2")];
  const look = (...pairs) => new Map(pairs);
  const found = (...looks) => [...changes(looks)].sort();
  const start = look([usdt, [0n, 1000n]], [coin, [50n, 0n]]);
  assert.deepEqual(found(start, start, start), []);
  // Debt grows by itself, and somebody may borrow more or take collateral away.
  assert.deepEqual(found(start, look([usdt, [0n, 1001n]], [coin, [40n, 0n]])), []);
  assert.deepEqual(found(start, look([usdt, [0n, 999n]], [coin, [50n, 0n]])), ["repaid"]);
  assert.deepEqual(found(start, look([usdt, [0n, 1000n]], [coin, [51n, 0n]])), ["supplied"]);
  assert.deepEqual(found(start, look([usdt, [1n, 0n]], [coin, [50n, 0n]])), ["repaid", "supplied"]);
  // Something that was undone before the last look still counts, because every look is compared with the one before it.
  assert.deepEqual(found(start, look([usdt, [0n, 500n]], [coin, [50n, 0n]]), start), ["repaid"]);
  const [borrowed, less] = [2000n, 1500n].map((owed) => look([usdt, [0n, owed]], [coin, [50n, 0n]]));
  assert.deepEqual(found(start, borrowed, less), ["repaid"]);
});
