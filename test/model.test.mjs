import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import replay from "../../watcher/fixtures/bnbusdt.json" with { type: "json" };
import timing from "../../watcher/fixtures/leadtime.json" with { type: "json" };
import vector from "../../spike/test/fixtures/settlement.json" with { type: "json" };
import { LoanWatcher, sizeRescue, STANDARD } from "../../watcher/health.ts";
import "../prices.js";
import "../rule.js";
import "../model.js";

const { NightkeelModel: m, NightkeelPrices: prices, NightkeelRule: rule } = globalThis;
const lows = m.decodeLows(prices);
const records = m.recordLows(lows);
const pay = rule.pay / 100;

// --- The page works with the watcher's own rule ---

test("the page's thresholds are the watcher's", () => {
  const watcher = Object.fromEntries(Object.entries(STANDARD).map(([name, value]) => [name, Number(value)]));
  assert.deepEqual({ ...rule }, watcher, "run node web/render.mjs");
});

test("the page sizes a payment exactly like the watcher", () => {
  const debts = [m.usd(1000), m.usd(7) / 3n, 1n, m.usd(234_567)];
  for (const debt of debts) {
    for (const health of [80n, 99n, 100n, 107n, 110n, 115n, 120n, 125n, 132n, 133n, 200n]) {
      for (const reserve of [0n, 1n, debt / 7n, debt, debt * 5n]) {
        const weighted = debt * health / 100n;
        assert.equal(
          m.sizeRescue(weighted, debt, reserve),
          sizeRescue(weighted, debt, reserve * 100n / 101n, STANDARD.target),
        );
      }
    }
  }
});

test("the watcher itself makes the payments of the first picture and of the game, to the last unit", () => {
  const box = "0x" + "b".repeat(40);
  const runs = [[m.STORY.reserve, m.STORY.fall], ...m.PAIR.reserves.map((reserve) => [reserve, m.PAIR.fall])];
  for (const [reserve, fall] of runs) {
    const watcher = new LoanWatcher(box, "warm");
    let left = reserve;
    let [debt, block] = [m.usd(1000), 10];
    const { payments } = m.follow(reserve, fall);
    assert.ok(payments.length >= 2);
    for (const payment of payments) {
      const seen = (weighted) => ({ block: ++block, observedAt: block * 1000, weighted, debt });
      // The smallest step above the threshold that health can show: nothing happens.
      const calm = seen(payment.weighted + 1000n);
      assert.equal(watcher.observe(calm, calm, calm.observedAt, left).kind, "hold");
      const touch = seen(payment.weighted);
      const { kind, order } = watcher.observe(touch, touch, touch.observedAt, left);
      assert.deepEqual([kind, order.amount], ["withdraw", payment.amount]);
      const credit = {
        to: box,
        token: "0x55d398326f99059ff775485246999027b3197955",
        amount: order.amount,
        block,
      };
      watcher.reconcile(order.key, "SUCCESS", credit);
      watcher.settled(order.key, { repaid: order.amount, returned: 0n, block });
      [debt, left] = [debt - order.amount, left - order.amount];
      assert.deepEqual([debt, left], [payment.debt, payment.left]);
    }
    // At the end of the fall no further payment is due, or the page would leave one out.
    const end = { block: ++block, observedAt: block * 1000, weighted: m.weightedOf({ fallBps: fall }), debt };
    assert.notEqual(watcher.observe(end, end, end.observedAt, left).kind, "withdraw");
  }
});

// --- Two reserves, one first payment ---

test("reserves of $200 and $400 pay the same first $131.52, then one loan is $25.68 short and one has $119.94", () => {
  const [small, large] = m.PAIR.reserves.map((r) => m.follow(r, m.PAIR.fall));
  assert.deepEqual([small.reserve, large.reserve], [m.usd(200), m.usd(400)]);
  const [first, second] = [small, large].map((one) => one.payments[0]);
  assert.equal(first.weighted, m.usd(1000) * BigInt(rule.pay) / 100n);
  assert.deepEqual([first.amount, first.debt], [second.amount, second.debt]);
  assert.equal(first.amount.toString(), "131520000000000000000");
  assert.deepEqual([first.left, second.left].map(m.money), ["$68.48", "$268.48"]);
  // The second payments differ. The small reserve pays all it has, which is less than the rule asks for.
  assert.equal(small.payments[1].amount.toString(), "67801980198019801980");
  assert.equal(large.payments[1].amount.toString(), "114222489600000000000");
  assert.equal(small.payments[1].due, large.payments[1].amount);
  assert.deepEqual([small.payments.length, large.payments.length], [2, 3]);
  assert.deepEqual([small.shortfall, large.liquidity].map(m.money), ["$25.68", "$119.94"]);
  assert.deepEqual([small.liquidity, large.shortfall], [0n, 0n]);
});

test("whoever knows what is left can work out where the loan breaks: at 36% or at 52%", () => {
  const breaks = m.PAIR.reserves.map((r) => m.breakingFall(m.follow(r).debt));
  assert.deepEqual(breaks.map((fall) => Math.round(fall / 100)), [36, 52]);
  // Just before that fall the loan still floats, and just after it does not.
  for (const [i, reserve] of m.PAIR.reserves.entries()) {
    assert.equal(m.follow(reserve, breaks[i] - 1).shortfall, 0n);
    assert.ok(m.follow(reserve, breaks[i] + 1).shortfall > 0n);
  }
});

test("the first picture: $131.52 and $67.80 paid, afloat after 30% with $74.32, and $125 short without it", () => {
  const { payments, liquidity } = m.follow(m.STORY.reserve, m.STORY.fall);
  assert.deepEqual(payments.map((p) => m.money(p.amount)), ["$131.52", "$67.80"]);
  assert.deepEqual(payments.map((p) => m.fallOf(p.weighted)), [800, 2009.984]);
  assert.equal(m.money(liquidity), "$74.32");
  assert.equal(m.money(m.account({ ...m.openLoan(), fallBps: m.STORY.fall }).shortfall), "$125");
});

// --- The simulator, against the figures of the contract tests ---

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

test("money is shown to the cent", () => {
  assert.equal(m.money(m.usd(1234567)), "$1,234,567");
  assert.equal(m.money(m.usd(1) / 200n), "$0.01");
  assert.equal(m.money(0n), "$0");
});

// --- The replay with recorded prices ---

test("the page's 108,000 prices give the watcher's 307 record lows", () => {
  assert.equal(lows.length, replay.seconds);
  assert.equal(prices.start, replay.start);
  assert.equal(prices.firstClose, replay.firstClose);
  assert.deepEqual(records, replay.recordLows);
  assert.throws(() => m.decodeLows({ ...prices, rows: prices.rows.slice(1) }), /incomplete/);
});

test("every trigger on the page repeats the published timing table", () => {
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const select = page.match(/<select id="trigger">[^]*?<\/select>/)[0];
  assert.deepEqual(
    [...select.matchAll(/<option value="([\d.]+)"/g)].map(([, value]) => value),
    Object.keys(timing.lead).toSorted(),
  );
  assert.ok(
    select.includes(`<option value="${pay}" selected>`),
    "the replay starts at the watcher's threshold",
  );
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

test("a pause of ten minutes is too long for 82 of 263 modeled loans at 1.10, and for none of 174 at 1.15", () => {
  const [early, now] = [1.1, 1.15].map((t) => m.summary(m.warnings(records, prices.firstClose, t)));
  assert.deepEqual([early.cases, early.missed(600)], [263, 82]);
  assert.deepEqual([now.cases, now.missed(600), now.shortest], [174, 0, 1435]);
  // A debt that falls in the very second of the threshold falls too late.
  assert.deepEqual([154, 155].map(early.missed), [0, 4]);
  assert.deepEqual([1434, 1435].map((s) => now.missed(s) > 0), [false, true]);
});

test("the replayed payout equals the one the Solidity test settles, ordered at 1.10", () => {
  const { worst } = m.summary(m.warnings(records, prices.firstClose, 1.1));
  const { payout, remaining } = m.rescueOf(worst, lows, m.usd(200));
  assert.equal(payout.toString(), vector.payout);
  assert.equal(remaining.toString(), vector.remaining);
  const settledAt = Number(vector.settledAt) - prices.start;
  assert.ok(settledAt > worst.triggered && settledAt < worst.liquidated);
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
