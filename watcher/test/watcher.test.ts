import { test } from "node:test";
import assert from "node:assert/strict";
import { LoanWatcher, prepareSwap, reserveValue, sizeRescue, WAD } from "../health.ts";
import { BOX, simulateCold, simulateWarm } from "../simulation.ts";
import { firstTouch, snapshot, timing } from "../replay.ts";
import { BSC_USDT, USDT } from "../oneclick.ts";

const now = 1_796_424_393_000;
const usdt = 200n * WAD;
// The public USDT contract on BNB Chain, written the way explorers show it.
const checksummedUsdt = "0x55d398326f99059fF775485246999027B3197955";

// A loan of 1,000 USD, so 1100 of weighted collateral is health 1.10.
const snap = (block: number, weighted: number, observedAt = now) => ({
  weighted: BigInt(weighted) * WAD,
  debt: 1000n * WAD,
  block,
  observedAt,
});

function observe(w: LoanWatcher, block: number, a: number, b = a, available = usdt) {
  return w.observe(snap(block, a), snap(block, b), now, available);
}

// A watcher that has just ordered a payout, at block 100.
function paying(box = BOX) {
  const w = new LoanWatcher(box, "warm");
  assert.equal(observe(w, 100, 1100).kind, "withdraw");
  const { key, amount } = w.saved.order!;
  return { w, key, amount, credit: { to: box, token: BSC_USDT, amount, block: 130 } };
}

// The same payout, seen in the box at block 130.
function landed() {
  const p = paying();
  p.w.reconcile(p.key, "SUCCESS", p.credit);
  assert.equal(p.w.saved.state, "LANDED");
  return p;
}

test("sizing preserves the 5.6% buffer, rounds up, and caps payment", () => {
  assert.equal(sizeRescue(1100n * WAD, 1000n * WAD, 300n * WAD), 16928n * WAD / 100n);
  assert.equal(sizeRescue(1100n, 1000n, 300n), 170n);
  assert.equal(sizeRescue(1100n, 1000n, 11n), 11n);
  assert.equal(sizeRescue(0n, 1n, 20n), 1n);
  assert.equal(sizeRescue(1200n, 0n, 1n), 0n);
  assert.throws(() => sizeRescue(1n, 1n, -1n), /Negative/);
  assert.equal(reserveValue(25_000_000n, 800n * WAD), 150n * WAD);
});

test("the swap floor leaves 1% under the guaranteed output and never drops below 75% of spot", () => {
  const swap = (usd: bigint) =>
    prepareSwap(25_000_000n, 800n * WAD, { min_amount_out: (usd * WAD).toString() }).min_amount_out;
  assert.equal(swap(200n), (198n * WAD).toString());
  assert.equal(swap(151n), (150n * WAD).toString());
  assert.throws(() => swap(149n), /below reserve/);
});

test("by default the watcher prepares once at 1.20 and pays at 1.15", () => {
  const w = new LoanWatcher(BOX, "warm");
  assert.deepEqual(w.policy, { prepare: 120n, pay: 115n, target: 125n });
  assert.equal(new LoanWatcher(BOX, "cold").policy, w.policy);
  assert.equal(observe(w, 1, 1201, 1201, 0n).kind, "hold");
  assert.equal(observe(w, 2, 1200, 1200, 0n).kind, "prepare");
  assert.equal(observe(w, 3, 1150, 1150, 0n).kind, "hold");
  w.prepared();
  assert.equal(observe(w, 4, 1151).kind, "hold");
  const request = observe(w, 5, 1150);
  assert.equal(request.kind, "withdraw");
  assert.equal(request.body.asset, USDT);
  assert.equal(request.body.chain, "bsc");
  assert.equal(request.body.recipient, BOX);
  assert.equal(request.body.confidential, true);
  assert.equal(request.body.amount_out, "131520000000000000000");
  assert.equal(request.body.max_amount_in, "132835200000000000000");
  assert.equal(w.saved.state, "PAYING");
  assert.equal(observe(w, 6, 1050).kind, "hold");
});

test("an empty balance asks for a swap again, after a failed one and after a spent one", () => {
  const w = new LoanWatcher(BOX, "warm");
  assert.throws(() => w.prepared(), /Unexpected swap/);
  assert.equal(observe(w, 1, 1200, 1200, 0n).kind, "prepare");
  w.prepared();
  assert.equal(observe(w, 2, 1090, 1090, 0n).kind, "prepare");
  w.prepared();
  assert.equal(observe(w, 3, 1090).kind, "withdraw");

  const { w: spent, key, amount } = landed();
  spent.settled(key, { repaid: amount, returned: 0n, block: 140 });
  assert.equal(observe(spent, 141, 1150, 1150, 0n).kind, "prepare");
});

test("the last 1% of a spent reserve is not paid out before a new swap", () => {
  // A payout capped at 100 USDT leaves the 0.99 that was kept for a dearer quote.
  const w = new LoanWatcher(BOX, "warm");
  const capped = observe(w, 1, 1100, 1100, 100n * WAD);
  assert.equal(capped.kind, "withdraw");
  const left = 100n * WAD - capped.order.amount;
  assert.ok(left > 0n && left < WAD);
  assert.equal(observe(new LoanWatcher(BOX, "warm"), 2, 1201, 1201, left).kind, "hold");
  assert.equal(observe(new LoanWatcher(BOX, "warm"), 2, 1200, 1200, left).kind, "prepare");
  assert.equal(observe(new LoanWatcher(BOX, "cold"), 2, 1100, 1100, left).kind, "hold");
  // From 1% of the debt a payout counts.
  assert.equal(observe(new LoanWatcher(BOX, "warm"), 2, 1100, 1100, 101n * WAD / 10n).kind, "withdraw");
});

test("cold reserve has its own earlier trigger and no warm withdrawal", () => {
  const w = new LoanWatcher(BOX, "cold");
  assert.equal(observe(w, 1, 1151).kind, "hold");
  assert.equal(observe(w, 2, 1150).kind, "cold");
  assert.equal(observe(w, 3, 1100).kind, "hold");
  assert.deepEqual(observe(new LoanWatcher(BOX, "cold"), 1, 1100, 1100, 0n), {
    kind: "hold",
    reason: "reserve does not cover a payment",
  });
});

test("a ZEC reserve that lost value asks for less instead of an impossible minimum", () => {
  const now400 = reserveValue(25_000_000n, 400n * WAD);
  const decision = observe(new LoanWatcher(BOX, "cold"), 1, 1100, 1100, now400);
  assert.equal(decision.kind, "cold");
  // 0.25 ZEC at 400 USD is worth 100, and a quote guarantees 99 of it.
  assert.ok(decision.order.amount < 99n * WAD);
});

test("different node prices require a second distinct block with lower health", () => {
  const w = new LoanWatcher(BOX, "warm");
  assert.equal(observe(w, 2, 1090, 1110).kind, "hold");
  assert.equal(observe(w, 2, 1090, 1110).kind, "hold");
  const next = observe(w, 3, 1110, 1090);
  assert.equal(next.kind, "withdraw");
  assert.equal(next.order.amount, sizeRescue(1090n * WAD, 1000n * WAD, usdt));
});

test("disputed nodes confirm across non-adjacent fresh blocks and expire stale disputes", () => {
  const w1 = new LoanWatcher(BOX, "warm");
  assert.equal(observe(w1, 2, 1090, 1110).kind, "hold");
  // Realistic BSC polling skips block 3; block 4 within 15s still confirms.
  const later = now + 2000;
  assert.equal(w1.observe(snap(4, 1110, later), snap(4, 1090, later), later, usdt).kind, "withdraw");

  const w2 = new LoanWatcher(BOX, "warm");
  assert.equal(observe(w2, 2, 1090, 1110).kind, "hold");
  // After >15s gap, stale dispute expires and requires a fresh confirmation block.
  const stale = now + 20_000;
  assert.equal(w2.observe(snap(50, 1090, stale), snap(50, 1110, stale), stale, usdt).kind, "hold");
  const fresh = now + 22_000;
  assert.equal(w2.observe(snap(52, 1090, fresh), snap(52, 1110, fresh), fresh, usdt).kind, "withdraw");

  // A healthy reading in between ends the dispute.
  const w3 = new LoanWatcher(BOX, "warm");
  assert.equal(observe(w3, 2, 1090, 1110).kind, "hold");
  assert.equal(observe(w3, 3, 1300).kind, "hold");
  assert.equal(observe(w3, 4, 1090, 1110).kind, "hold");
});

test("one node without the debt cannot veto a rescue", () => {
  for (const weighted of [0n, 5000n * WAD]) {
    const w = new LoanWatcher(BOX, "warm");
    const blind = (block: number) => ({ ...snap(block, 0), weighted, debt: 0n });
    assert.equal(w.observe(blind(2), snap(2, 1010), now, 300n * WAD).kind, "hold");
    const decision = w.observe(snap(3, 1010), blind(3), now, 300n * WAD);
    assert.equal(decision.kind, "withdraw");
    assert.equal(decision.order.amount, sizeRescue(1010n * WAD, 1000n * WAD, 300n * WAD));
    // Nor can it hide that the reserve is empty.
    assert.equal(new LoanWatcher(BOX, "warm").observe(blind(2), snap(2, 1010), now, 0n).kind, "prepare");
    // Without debt on either node there is nothing to pay.
    assert.equal(new LoanWatcher(BOX, "warm").observe(blind(2), blind(2), now, 0n).kind, "hold");
  }
});

test("one node that overstates the debt cannot make a full reserve look empty", () => {
  const wrong = (block: number) => ({ ...snap(block, 1020), debt: 100_000n * WAD });
  const w = new LoanWatcher(BOX, "warm");
  assert.equal(w.observe(wrong(2), snap(2, 1020), now, 400n * WAD).kind, "hold");
  assert.equal(w.saved.state, "READY");
  const decision = observe(w, 3, 1020, 1020, 400n * WAD);
  assert.equal(decision.kind, "withdraw");
  assert.equal(decision.order.amount, sizeRescue(1020n * WAD, 1000n * WAD, 400n * WAD));
});

test("stale reads and freeze prevent payment, and a frozen watcher still shows its open order", () => {
  const w = new LoanWatcher(BOX, "warm");
  for (const at of [now - 15_001, now + 1]) {
    assert.equal(w.observe(snap(2, 900, at), snap(2, 900, at), now, usdt).kind, "hold");
  }
  assert.equal(observe(w, 2, 900).kind, "withdraw");
  w.freeze();
  assert.equal(w.saved.state, "PAYING");
  const { key } = w.saved.order!;
  w.reconcile(key, "FAILED");
  w.release(key);
  assert.deepEqual(observe(w, 3, 900), { kind: "hold", reason: "FROZEN" });
});

test("an exact credit leaves room for the fee and 1%, and never asks for more than the balance", () => {
  const sample = snap(2, 900);
  const order = (available: bigint, fee?: bigint) =>
    new LoanWatcher(BOX, "warm").observe(sample, sample, now, available, fee);
  for (const available of [12n * WAD, 50n * WAD + 7n, 333n * WAD + 1n, 5000n * WAD]) {
    for (const fee of [0n, 1n, WAD / 100n, WAD]) {
      const decision = order(available, fee);
      assert.equal(decision.kind, "withdraw");
      const net = BigInt(decision.body.amount_out);
      const ceiling = BigInt(decision.body.max_amount_in);
      assert.equal(net, decision.order.amount);
      assert.equal(ceiling, (net + fee) * 101n / 100n);
      assert.ok(net > 0n && ceiling <= available);
    }
  }
  assert.equal(order(WAD, WAD).kind, "prepare");
  // A reserve that a limit holds back is not empty. There is nothing to pay with, and no reason to sell the ZEC.
  const held = (available: bigint, all: bigint) => {
    const watcher = new LoanWatcher(BOX, "warm");
    return [watcher.observe(sample, sample, now, available, WAD, all), watcher.saved.state];
  };
  const waits = { kind: "hold", reason: "reserve does not cover a payment" };
  assert.deepEqual(held(0n, usdt), [waits, "READY"]);
  assert.deepEqual(held(WAD, usdt), [waits, "READY"]);
  assert.equal((held(50n * WAD, usdt)[0] as { kind: string }).kind, "withdraw");
  assert.equal(held(0n, 0n)[1], "PREPARING");
  assert.throws(() => order(WAD, -1n), /Invalid balance or fee/);
  assert.throws(() => order(-1n), /Invalid balance or fee/);
});

test("an unclear payout keeps its order open until the credit is seen in the box", () => {
  const { w, key, amount, credit } = paying();
  for (const status of ["UNCERTAIN", "PROCESSING", "NEEDS_REVIEW", "SUCCESS"]) {
    w.reconcile(key, status);
    assert.equal(w.saved.state, "PAYING");
    // NEAR: never send an unclear action again under a new key.
    assert.throws(() => w.release(key), /Unexpected/);
    assert.equal(observe(w, 131, 1000).kind, "hold");
  }
  assert.equal(w.saved.order?.key, key);
  assert.throws(() => w.reconcile("other", "SUCCESS", credit), /Unexpected/);
  w.reconcile(key, "SUCCESS", credit);
  assert.equal(w.saved.state, "LANDED");
  assert.throws(() => w.reconcile(key, "FAILED"), /Unexpected/);
  assert.throws(() => w.release(key), /Unexpected/);
  assert.throws(() => w.settled(key, { repaid: amount - 1n, returned: 0n, block: 140 }), /reconcile/);
  assert.throws(() => w.settled("other", { repaid: amount, returned: 0n, block: 140 }), /reconcile/);
  assert.equal(observe(w, 139, 1000).kind, "hold");
  w.settled(key, { repaid: amount, returned: 0n, block: 140 });
  const next = observe(w, 141, 990, 990, 101n * WAD / 10n);
  assert.equal(next.kind, "withdraw");
  assert.notEqual(next.order.key, key);
  assert.equal(next.order.amount, 10n * WAD);
  assert.equal(next.body.max_amount_in, (101n * WAD / 10n).toString());
  // The first credit is spent. It cannot settle the next order.
  assert.throws(() => w.settled(next.order.key, { repaid: usdt, returned: 0n, block: 150 }), /reconcile/);
});

test("a final failure is reviewed, then released for an order with a new key", () => {
  for (const status of ["FAILED", "REFUNDED", "INCOMPLETE_DEPOSIT"]) {
    for (const route of ["warm", "cold"] as const) {
      const w = new LoanWatcher(BOX, route);
      observe(w, 2, 1000);
      const { key } = w.saved.order!;
      w.reconcile(key, status);
      assert.equal(w.saved.state, "REVIEW");
      assert.equal(observe(w, 3, 1000).kind, "hold");
      assert.throws(() => w.release("other"), /Unexpected/);
      w.release(key);
      observe(w, 4, 1000);
      assert.equal(w.saved.state, "PAYING");
      assert.notEqual(w.saved.order?.key, key);
    }
  }
});

test("a wrong or insufficient credit goes to review", () => {
  const { credit } = paying();
  for (
    const wrong of [{ amount: 1n }, { token: BOX }, { to: "0x" + "2".repeat(40) }, { to: "", token: "" }]
  ) {
    const { w, key } = paying();
    w.reconcile(key, "SUCCESS", { ...credit, ...wrong });
    assert.equal(w.saved.state, "REVIEW");
    // The right transfer can still be presented.
    w.reconcile(key, "SUCCESS", credit);
    assert.equal(w.saved.state, "LANDED");
  }
});

test("a credit read from a BNB Chain log is accepted with checksummed addresses", () => {
  const { w, key, credit } = paying("0x" + "ab".repeat(20));
  w.reconcile(key, "SUCCESS", {
    ...credit,
    to: "0x" + "aB".repeat(20),
    token: checksummedUsdt,
  });
  assert.equal(w.saved.state, "LANDED");
});

test("a wei sent to the box by a stranger cannot stop the next rescue", () => {
  const { w, key, amount } = landed();
  // Nor can the settlement of that wei, or of an earlier rescue, pass for this one.
  assert.throws(() => w.settled(key, { repaid: 1n, returned: 0n, block: 131 }), /reconcile/);
  assert.throws(() => w.settled(key, { repaid: amount, returned: 0n, block: 129 }), /reconcile/);
  assert.throws(() => w.settled(key, { repaid: amount, returned: 0n, block: Number.NaN }), /reconcile/);
  w.settled(key, { repaid: amount + 1n, returned: 0n, block: 131 });
  assert.equal(w.saved.state, "READY");
  assert.equal(observe(w, 132, 900).kind, "withdraw");
});

test("a node behind the settlement block cannot trigger a second payout", () => {
  const { w, key, amount } = landed();
  w.settled(key, { repaid: amount, returned: 0n, block: 140 });
  assert.equal(observe(w, 139, 1100).kind, "hold");
  assert.equal(observe(w, 140, 1100).kind, "hold");
  assert.equal(observe(w, 141, 1100).kind, "withdraw");
});

test("a watcher restarted after every step decides exactly like one that never stopped", () => {
  const run = (restart: (w: LoanWatcher) => LoanWatcher) => {
    let w = new LoanWatcher(BOX, "warm");
    const log: unknown[] = [];
    const step = (act: (w: LoanWatcher) => unknown) => {
      log.push(act(w), w.saved);
      w = restart(w);
    };
    const key = () => w.saved.order!.key;
    step((w) => observe(w, 1, 1200, 1200, 0n));
    step((w) => observe(w, 2, 1100, 1100, 0n)); // still waiting for the swap
    step((w) => w.prepared());
    step((w) => observe(w, 3, 1100));
    step((w) => observe(w, 4, 1000)); // still paying
    step((w) => w.reconcile(key(), "FAILED"));
    step((w) => observe(w, 5, 1000)); // still in review
    step((w) => w.release(key()));
    step((w) => observe(w, 6, 1100));
    const { amount } = w.saved.order!;
    step((w) => w.reconcile(key(), "SUCCESS", { to: BOX, token: BSC_USDT, amount, block: 9 }));
    step((w) => observe(w, 10, 1000)); // still waiting for the settlement
    step((w) => w.settled(key(), { repaid: amount, returned: 0n, block: 12 }));
    step((w) => observe(w, 11, 1100)); // a node behind the settlement
    step((w) => w.freeze());
    step((w) => observe(w, 13, 1000));
    return log;
  };
  const kept = run((w) => w);
  assert.deepEqual(run((w) => new LoanWatcher(w.box, w.route, structuredClone(w.saved))), kept);
  const kinds = kept.map((entry) => (entry as { kind?: string } | undefined)?.kind).filter(Boolean);
  assert.equal(kinds.join(" "), "prepare hold withdraw hold hold withdraw hold hold hold");
  assert.throws(() => new LoanWatcher("0x" + "2".repeat(40), "warm", paying().w.saved), /another box/);
});

test("two loans have distinct keys and separate orders", () => {
  const { w: a, key, amount } = landed();
  const b = paying("0x" + "2".repeat(40));
  assert.notEqual(key, b.key);
  a.settled(key, { repaid: amount, returned: 0n, block: 140 });
  assert.equal(a.saved.state, "READY");
  assert.equal(b.w.saved.state, "PAYING");
});

test("recompute all first-touch summaries from the 307 record lows", () => {
  assert.deepEqual(
    (["1.03", "1.05", "1.08", "1.1", "1.15", "1.2"] as const).map((h) => timing(h).worst.lead),
    [21, 68, 111, 155, 1435, 11002],
  );
});

test("on 4 December an order at 1.15 left 1,435 s for the payout, and one at 1.10 only 155 s", async () => {
  const [day, end] = ["2026-12-04T22:", ":08.000Z"];
  for (
    const [trigger, cases, warning, from, to] of [
      ["1.15", 174, 1435, "45:33.000Z", "2026-12-04T23:09:28.000Z"],
      ["1.1", 263, 155, "46:33.000Z", day + "49" + end],
    ] as const
  ) {
    for (const seconds of [35, 60, warning - 1]) {
      const result = await simulateWarm(seconds, trigger);
      assert.equal(result.cases, cases);
      assert.equal(result.triggerUTC, day + from);
      assert.equal(result.unassistedThresholdUTC, to);
      assert.equal(result.marginSeconds, warning - seconds);
      assert.equal(result.walletPayments, 1);
      assert.equal(result.unusedZatsReturned, "5000000");
      assert.equal(BigInt(result.vector.payout) + BigInt(result.vector.remaining), 1000n * WAD);
      assert.equal(BigInt(result.vector.payout) + BigInt(result.remainingUsdt), 200n * WAD);
      assert.ok(BigInt(result.vector.liquidity) > 0n);
    }
    await assert.rejects(simulateWarm(warning, trigger), /too late/);
  }
  assert.equal((await simulateWarm(60)).warningSeconds, 1435); // the watcher's own trigger
});

test("a separate 460 s ZEC simulation uses the shortest 1.15 case", async () => {
  const result = await simulateCold();
  assert.equal(result.cases, 174);
  assert.equal(result.warningSeconds, 1435);
  assert.equal(result.settlementSeconds, 460);
  assert.equal(result.marginSeconds, 975);
  assert.equal(result.walletPayments, 1);
  assert.equal(result.vector.remaining, (800n * WAD).toString());
});

test("invalid replay and simulation parameters fail closed", async () => {
  await assert.rejects(simulateWarm(-1), /Invalid settlement delay/);
  await assert.rejects(simulateWarm(1.5), /Invalid settlement delay/);
  assert.throws(() => snapshot(-1, 450, 400), /Invalid replay snapshot/);
  assert.throws(() => snapshot(0, 0, 400), /Invalid replay snapshot/);
  assert.throws(() => snapshot(0, 450, 0), /Invalid replay snapshot/);
  assert.throws(() => snapshot(0, Number.NaN, 400), /Invalid replay snapshot/);
  assert.throws(() => firstTouch(Number.POSITIVE_INFINITY), /Price outside sample/);
});
