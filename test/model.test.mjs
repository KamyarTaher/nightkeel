import assert from "node:assert/strict";
import test from "node:test";
import replay from "../../watcher/fixtures/bnbusdt.json" with { type: "json" };
import timing from "../../watcher/fixtures/leadtime.json" with { type: "json" };
import vector from "../../spike/test/fixtures/settlement.json" with { type: "json" };
import "../prices.js";
import "../model.js";

const { NightkeelModel: m, NightkeelPrices: prices } = globalThis;
const lows = m.decodeLows(prices);
const records = m.recordLows(lows);

test("the page's 108,000 prices give the watcher's 307 record lows", () => {
  assert.equal(lows.length, replay.seconds);
  assert.equal(prices.start, replay.start);
  assert.equal(prices.firstClose, replay.firstClose);
  assert.deepEqual(records, replay.recordLows);
  assert.throws(() => m.decodeLows({ ...prices, rows: prices.rows.slice(1) }), /incomplete/);
});

test("every trigger on the page repeats the published timing table", () => {
  for (const [trigger, saved] of Object.entries(timing.lead)) {
    const s = m.summary(m.warnings(records, prices.firstClose, Number(trigger)));
    assert.deepEqual(
      [s.cases, s.shortest, s.tenth, s.median],
      [saved.cases, saved.min_s, saved.p10_s, saved.median_s],
    );
    for (const [seconds, percent] of Object.entries(saved.pct_under)) {
      assert.equal(Math.round(s.late(Number(seconds)) * 1000 / s.cases) / 10, percent);
    }
  }
});

test("263 loans, 155 s of warning, 35 s payout, 120 s left", () => {
  const { cases, worst, late } = m.summary(m.warnings(records, prices.firstClose, 1.1));
  assert.deepEqual([cases, worst.lead, worst.lead - 35, late(35)], [263, 155, 120, 0]);
  assert.equal(
    new Date((prices.start + worst.triggered) * 1000).toISOString(),
    "2026-12-04T22:46:33.000Z",
  );
  assert.equal(
    new Date((prices.start + worst.liquidated) * 1000).toISOString(),
    "2026-12-04T22:49:08.000Z",
  );
});

test("the replayed payout equals the one the Solidity test settles", () => {
  const { worst } = m.summary(m.warnings(records, prices.firstClose, 1.1));
  const { payout, remaining } = m.rescueOf(worst, lows, m.usd(200));
  assert.equal(payout.toString(), vector.payout);
  assert.equal(remaining.toString(), vector.remaining);
  const settledAt = worst.triggered + 35;
  assert.equal(String(prices.start + settledAt), vector.settledAt);
  const low = records.findLast(([second]) => second <= settledAt)[1];
  assert.equal(m.weightedAt(low, worst.price).toString(), vector.weighted);
});

test("one payout keeps every modeled loan above the lowest price of the crash", () => {
  const lowest = records.at(-1)[1];
  for (const trigger of Object.keys(timing.lead)) {
    for (const loan of m.warnings(records, prices.firstClose, Number(trigger))) {
      assert.ok(m.rescueOf(loan, lows, m.usd(200)).newPrice < lowest);
    }
  }
  // At 1.03 the rule asks for more than the reserve holds. 1% stays back, as in the watcher.
  const late = m.summary(m.warnings(records, prices.firstClose, 1.03)).worst;
  assert.equal(m.rescueOf(late, lows, m.usd(200)).payout, m.usd(200) * 100n / 101n);
});

test("30% fall: $125 short, 200 repaid, $800 of debt and $75 of room", () => {
  const loan = { ...m.openLoan(), fallBps: 3000 };
  assert.equal(m.account(loan).shortfall, m.usd(125));
  const done = m.rescueChecked({ ...loan, box: m.usd(200) }, m.usd(200), 0n);
  assert.deepEqual([done.repaid, done.returned], [m.usd(200), 0n]);
  assert.equal(done.loan.debt, m.usd(800));
  assert.equal(done.loan.box, 0n);
  assert.equal(m.account(done.loan).liquidity, m.usd(75));
  const strict = m.rescueChecked({ ...loan, box: m.usd(200) }, m.usd(200), m.usd(75) + 1n);
  assert.equal(strict.reverted.error, "LiquidityCheckFailed");
  const more = m.rescueChecked({ ...loan, box: m.usd(200) }, m.usd(200) + 1n, 0n);
  assert.deepEqual(more.reverted, { error: "BelowMinimum", repaid: m.usd(200) });
});

test("50% fall: the checked call changes nothing and only the borrower takes the money back", () => {
  const funded = { ...m.openLoan(), fallBps: 5000, box: m.usd(200) };
  const refused = m.rescueChecked(funded, m.usd(200), 0n);
  assert.deepEqual(refused.reverted, {
    error: "LiquidityCheckFailed",
    liquidity: 0n,
    shortfall: m.usd(175),
  });
  assert.equal(refused.loan, funded);
  assert.equal(m.reclaim(funded, "stranger").reverted.error, "OnlyBorrower");
  const back = m.reclaim(funded, "borrower").loan;
  assert.deepEqual([back.box, back.borrower, back.debt], [0n, m.usd(200), m.usd(1000)]);
  assert.equal(m.account(m.rescue(funded).loan).shortfall, m.usd(175));
});

test("the reserve moves the breaking point from 20% to 36%, and a surplus goes to the borrower", () => {
  assert.equal(m.breakingFall(m.usd(1000)), 2000);
  assert.equal(m.breakingFall(m.usd(800)), 3600);
  const over = m.rescue({ ...m.openLoan(), debt: m.usd(150), box: m.usd(200) });
  assert.deepEqual([over.loan.debt, over.loan.borrower], [0n, m.usd(50)]);
  assert.equal(m.rescueChecked(m.openLoan(), 0n, 0n).reverted.error, "BelowMinimum");
});
