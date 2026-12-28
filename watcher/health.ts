import { createHash } from "node:crypto";
import { atomic, BSC_USDT, checkBox, USDT, ZEC } from "./oneclick.ts";

export const WAD = 10n ** 18n;
export const ZATS = 100_000_000n;

// Single stablecoin debt. Both debt and risk-weighted collateral use the same atomic USD units.
export function sizeRescue(collateral: bigint, debt: bigint, available: bigint): bigint {
  if (debt < 0n || collateral < 0n || available < 0n) throw Error("Negative balance");
  // Round the affordable debt down, so rounding never reduces the requested payment.
  const targetDebt = collateral * 9440n / 12500n;
  if (targetDebt >= debt) return 0n;
  return available < debt - targetDebt ? available : debt - targetDebt;
}

export function reserveValue(zats: bigint, usdPerZec: bigint): bigint {
  if (zats <= 0n || usdPerZec <= 0n) throw Error("Invalid reserve");
  return zats * usdPerZec * 75n / (ZATS * 100n);
}

// The API compares the floor with the guaranteed output of a fresh quote. Start from that figure of the dry quote, not
// from its amount_out estimate, and leave 1% for drift.
export function prepareSwap(zats: bigint, usdPerZec: bigint, dryQuote: { min_amount_out: string }) {
  const floor = reserveValue(zats, usdPerZec);
  const guaranteed = atomic(dryQuote.min_amount_out);
  if (guaranteed < floor) throw Error("Quote below reserve valuation");
  const limit = guaranteed * 99n / 100n;
  const minimum = floor > limit ? floor : limit;
  return {
    origin_asset: ZEC,
    destination_asset: USDT,
    confidential: true,
    amount: zats.toString(),
    min_amount_out: minimum.toString(),
  } as const;
}

type Snapshot = Readonly<{
  block: number;
  observedAt: number;
  weighted: bigint;
  debt: bigint;
}>;

// Weighted collateral over debt, 1e18 is 1. A loan without debt gives the healthiest answer there is.
function health({ weighted, debt }: Snapshot): bigint {
  return debt === 0n ? 1n << 256n : weighted * WAD / debt;
}

type State = "READY" | "PREPARING" | "PAYING" | "REVIEW" | "LANDED";
type Order = Readonly<{ key: string; amount: bigint; box: string }>;
// A token transfer and a Rescued event, as decoded from BNB Chain logs.
type Credit = Readonly<{ to: string; token: string; amount: bigint; block: number }>;
type Rescued = Readonly<{ repaid: bigint; returned: bigint; block: number }>;
// Everything that must survive a restart.
type Saved = Readonly<{ state: State; frozen: boolean; block: number; order?: Order; credit?: Credit }>;
type Decision =
  | { kind: "hold"; reason: string }
  | { kind: "prepare" }
  | { kind: "cold"; order: Order }
  | { kind: "withdraw"; order: Order; body: ReturnType<typeof withdrawal> };

// Exact output: the box receives `amount` to the unit. What the route does not need of the ceiling stays in the balance.
function withdrawal(order: Order, fee: bigint) {
  return Object.freeze({
    asset: USDT,
    amount_out: order.amount.toString(),
    max_amount_in: ((order.amount + fee) * 101n / 100n).toString(),
    chain: "bsc",
    recipient: order.box,
    reference: "nk-" + order.key,
    confidential: true,
    async: true,
  });
}

function hold(reason: string): Decision {
  return { kind: "hold", reason };
}

// One instance per box. The cold path uses the wallet instead of a prepared Agent balance.
// Balances are read, not tracked: fees, refunds and the price of ZEC move them outside this class.
export class LoanWatcher {
  readonly box: string;
  readonly route: "warm" | "cold";
  #saved: Saved;
  #disputedAt = -Infinity;

  // After a restart, pass the stored `saved`. A watcher that forgot its open order or its last block can pay twice.
  constructor(
    box: string,
    route: "warm" | "cold",
    saved: Saved = { state: "READY", frozen: false, block: -1 },
  ) {
    checkBox(box);
    if (saved.order && saved.order.box !== box) throw Error("Order of another box");
    this.box = box;
    this.route = route;
    this.#saved = saved;
  }

  // Store this after every call below, and before acting on a decision.
  get saved(): Saved {
    return this.#saved;
  }
  #save(change: Partial<Saved>) {
    this.#saved = Object.freeze({ ...this.#saved, ...change });
  }

  // Stops new orders only. Keep following an open one. To lift it, start a watcher with { ...saved, frozen: false }.
  freeze() {
    this.#save({ frozen: true });
  }

  // Call when the balance shows the USDT, or when the swap has finally failed. The next block then asks again.
  prepared() {
    if (this.#saved.state !== "PREPARING") throw Error("Unexpected swap result");
    this.#save({ state: "READY" });
  }

  // `available` is a fresh reading of what this route can spend now, in USDT: the Agent's spendable balance, or the
  // wallet's ZEC through reserveValue(). `fee` is the previewed cost of a withdrawal. Pass 0 when the balance, less
  // the fee and 1%, is below the route's minimum.
  observe(a: Snapshot, b: Snapshot, now: number, available: bigint, fee = 0n): Decision {
    if (available < 0n || fee < 0n) throw Error("Invalid balance or fee");
    if (this.#saved.frozen) return hold("FROZEN");
    if (this.#saved.state !== "READY") return hold(this.#saved.state);
    if (
      !Number.isSafeInteger(now) || !Number.isSafeInteger(a.block) || a.block !== b.block ||
      a.block <= this.#saved.block || [a, b].some((v) =>
        !Number.isSafeInteger(v.observedAt) ||
        v.observedAt > now || now - v.observedAt > 15_000 || v.weighted < 0n || v.debt < 0n
      )
    ) {
      return hold("stale or inconsistent observation");
    }
    this.#save({ block: a.block });
    // A dispute counts for the next accepted reading only.
    const since = now - this.#disputedAt;
    this.#disputedAt = -Infinity;

    const [low, high] = health(a) <= health(b) ? [a, b] : [b, a];
    const lowest = health(low);
    // Keep 1% for a live quote that costs more than the preview. Under 1% of the debt a payout is not worth the half
    // minute it takes, so the remainder of a spent reserve counts as empty if every node that shows a debt agrees.
    const net = available * 100n / 101n - fee;
    const empty = [a, b].every(({ debt }) => debt === 0n || net * 100n < debt);
    if (this.route === "warm" && empty && lowest * 100n <= WAD * 120n) {
      this.#save({ state: "PREPARING" });
      return { kind: "prepare" };
    }
    if (lowest * 100n > WAD * (this.route === "warm" ? 110n : 115n)) return hold("above trigger");
    // One reading of one node can neither order a payment nor veto one. More than 0.5% apart, wait for a newer block,
    // at most 15 seconds later, then believe the lower answer.
    if (health(high) * 10_000n > lowest * 10_050n && (since < 0 || since > 15_000)) {
      this.#disputedAt = now;
      return hold("confirm lower health on next block");
    }
    if (empty) return hold("reserve does not cover a payment");

    const amount = sizeRescue(low.weighted, low.debt, net);
    // Each block is decided on once, so its number never gives the same key twice.
    const key = createHash("sha256").update(JSON.stringify([this.box, a.block])).digest("hex");
    const order = Object.freeze({ key, amount, box: this.box });
    this.#save({ state: "PAYING", order });
    return this.route === "cold"
      ? { kind: "cold", order }
      : { kind: "withdraw", order, body: withdrawal(order, fee) };
  }

  // The API's word is not enough: SUCCESS needs the transfer to this exact box, read from BNB Chain. Only a final
  // failure opens a review. Anything else may still pay, NEEDS_REVIEW included, and keeps the order open.
  reconcile(key: string, status: string, credit?: Credit) {
    const { state, order } = this.#saved;
    if (order?.key !== key || state === "LANDED") throw Error("Unexpected operation");
    if (status !== "SUCCESS" || !credit) {
      this.#save({
        state: ["FAILED", "REFUNDED", "INCOMPLETE_DEPOSIT"].includes(status) ? "REVIEW" : "PAYING",
      });
    } else if (
      credit.to.toLowerCase() !== this.box || credit.token.toLowerCase() !== BSC_USDT ||
      credit.amount < order.amount
    ) {
      this.#save({ state: "REVIEW" });
    } else {
      this.#save({ state: "LANDED", credit });
    }
  }

  // Close an order that ended without a payout, once the balance shows any refund. The next order gets a new key.
  release(key: string) {
    const { state, order } = this.#saved;
    if (state !== "REVIEW" || order?.key !== key) throw Error("Unexpected operation");
    this.#save({ state: "READY", order: undefined });
  }

  // Takes the first Rescued event after the credit. A box settles its whole balance and anyone can add to it, so the
  // total may exceed the payout. It is never less.
  settled(key: string, { repaid, returned, block }: Rescued) {
    const { order, credit } = this.#saved;
    if (
      !credit || order?.key !== key || !Number.isSafeInteger(block) || block < credit.block ||
      repaid + returned < credit.amount
    ) throw Error("Settlement does not reconcile");
    // A node behind this block still shows the old debt.
    this.#save({
      state: "READY",
      order: undefined,
      credit: undefined,
      block: Math.max(this.#saved.block, block),
    });
  }
}
