import { createHash } from "node:crypto";
import { atomic, BSC_USDT, checkBox, USDT, ZEC } from "./oneclick.ts";

export const WAD = 10n ** 18n;
export const ZATS = 100_000_000n;

// Single stablecoin debt. Both debt and risk-weighted collateral use the same atomic USD units.
// `target` is the health, in percent, to reach after a further 5.6% fall.
export function sizeRescue(collateral: bigint, debt: bigint, available: bigint, target = 125n): bigint {
  if (debt < 0n || collateral < 0n || available < 0n) throw Error("Negative balance");
  // Round the affordable debt down, so rounding never reduces the requested payment.
  const targetDebt = collateral * 9440n / (target * 100n);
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

export type Snapshot = Readonly<{
  block: number;
  observedAt: number;
  weighted: bigint;
  debt: bigint;
}>;

// Weighted collateral over debt, 1e18 is 1. A loan without debt gives the healthiest answer there is.
function health({ weighted, debt }: Snapshot): bigint {
  return debt === 0n ? 1n << 256n : weighted * WAD / debt;
}

type Route = "warm" | "cold";
const states = ["READY", "PREPARING", "PAYING", "REVIEW", "LANDED"] as const;
// `ceiling` is the most a withdrawal may take from the balance. A direct ZEC payment has none.
export type Order = Readonly<{ key: string; amount: bigint; box: string; ceiling?: bigint }>;
// A token transfer and a Rescued event, as decoded from BNB Chain logs.
export type Credit = Readonly<{ to: string; token: string; amount: bigint; block: number }>;
export type Rescued = Readonly<{ repaid: bigint; returned: bigint; block: number }>;
// Everything that must survive a restart. store.ts keeps it on disk.
export type Saved = Readonly<{
  state: (typeof states)[number];
  frozen: boolean;
  block: number;
  disputedAt?: number; // when two nodes last disagreed, if no reading has settled it since
  swap?: string; // the key of the swap being prepared
  order?: Order;
  credit?: Credit;
}>;
// Health in percent. Swap at `prepare`, pay at `pay`, and pay enough to reach `target`.
export type Policy = Readonly<{ prepare: bigint; pay: bigint; target: bigint }>;
// In the crash of 4 December 2026 NEAR's bridge once sent nothing to BNB Chain for ten minutes. For the same 20 real loans
// on Venus it paid somebody in time in 17 cases for orders at 1.10, and in all 20 for orders at 1.15.
export const STANDARD: Policy = Object.freeze({ prepare: 120n, pay: 115n, target: 125n });
type Hold = { kind: "hold"; reason: string };
type Act =
  | { kind: "prepare"; key: string }
  | { kind: "cold"; order: Order }
  | { kind: "withdraw"; order: Order; body: ReturnType<typeof withdrawal> };
type Pending = Act | { kind: "review"; order: Order } | { kind: "settle"; order: Order; credit: Credit };

// Exact output: the box receives `amount` to the unit. What the route does not need of the ceiling stays in the balance.
export function withdrawal(order: Order) {
  if (order.ceiling === undefined) throw Error("Order without a ceiling");
  return Object.freeze({
    asset: USDT,
    amount_out: order.amount.toString(),
    max_amount_in: order.ceiling.toString(),
    chain: "bsc",
    recipient: order.box,
    reference: "nk-" + order.key,
    confidential: true,
    async: true,
  });
}

function hold(reason: string): Hold {
  return { kind: "hold", reason };
}

// A state with a missing part is refused. Starting over from it could drop an open payment or repeat it.
function checkSaved(saved: Saved, box: string, route: Route) {
  const { state, frozen, block, disputedAt, swap, order, credit } = saved;
  if (order && order.box !== box) throw Error("Order of another box");
  const open = state === "PAYING" || state === "REVIEW" || state === "LANDED";
  if (
    !states.includes(state) || typeof frozen !== "boolean" || !Number.isSafeInteger(block) || block < -1 ||
    (disputedAt !== undefined && !Number.isSafeInteger(disputedAt)) ||
    (state === "PREPARING") !== (typeof swap === "string") || open !== (order !== undefined) ||
    (state === "LANDED") !== (credit !== undefined) ||
    (order && (
      !/^[0-9a-f]{64}$/.test(order.key) || typeof order.amount !== "bigint" || order.amount <= 0n ||
      (route === "warm") !== (typeof order.ceiling === "bigint")
    )) ||
    (credit && (typeof credit.amount !== "bigint" || !Number.isSafeInteger(credit.block)))
  ) throw Error("Saved state is incomplete");
}

// One instance per box. The cold path uses the wallet instead of a prepared Agent balance.
// Balances are read, not tracked: fees, refunds and the price of ZEC move them outside this class.
export class LoanWatcher {
  readonly box: string;
  readonly route: Route;
  readonly policy: Policy;
  #saved: Saved;
  #persist: (saved: Saved) => void;

  // After a restart, pass the stored `saved`. A watcher that forgot its open order or its last block can pay twice.
  // `persist` must have written its argument to disk when it returns. If it throws, no decision is given and nothing
  // changes here either.
  constructor(
    box: string,
    route: Route,
    saved: Saved = { state: "READY", frozen: false, block: -1 },
    { persist = () => {}, policy = STANDARD }: {
      persist?: (saved: Saved) => void;
      policy?: Policy;
    } = {},
  ) {
    checkBox(box);
    checkSaved(saved, box, route);
    // The last condition makes every payout ordered at `pay` a positive amount.
    if (policy.pay <= 100n || policy.prepare < policy.pay || policy.pay * 9440n >= policy.target * 10_000n) {
      throw Error("Invalid policy");
    }
    this.box = box;
    this.route = route;
    this.policy = policy;
    this.#saved = saved;
    this.#persist = persist;
  }

  get saved(): Saved {
    return this.#saved;
  }
  // On disk first. Nobody can act on a decision that a crash would erase.
  #save(change: Partial<Saved>) {
    const next = Object.entries({ ...this.#saved, ...change }).filter(([, value]) => value !== undefined);
    const saved = Object.freeze(Object.fromEntries(next)) as Saved;
    this.#persist(saved);
    this.#saved = saved;
  }

  // What is still owed. After a restart, do this before the first observe(). It repeats the key and the body of the
  // interrupted request, which NEAR answers with the first result instead of paying again.
  pending(): Pending | undefined {
    const { state, swap, order, credit } = this.#saved;
    if (state === "PREPARING") return { kind: "prepare", key: swap! };
    if (!order) return undefined;
    if (state === "REVIEW") return { kind: "review", order };
    if (credit) return { kind: "settle", order, credit };
    return this.route === "cold"
      ? { kind: "cold", order }
      : { kind: "withdraw", order, body: withdrawal(order) };
  }

  // Stops new orders only. Keep following an open one. To lift it, start a watcher with { ...saved, frozen: false }.
  freeze() {
    this.#save({ frozen: true });
  }

  // Call when the balance shows the USDT, or when the swap has finally failed. The next block then asks again.
  prepared() {
    if (this.#saved.state !== "PREPARING") throw Error("Unexpected swap result");
    this.#save({ state: "READY", swap: undefined });
  }

  // `available` is a fresh reading of what this route can spend now, in USDT: the Agent's spendable balance, or less if a
  // limit lets less of it out, or the wallet's ZEC through reserveValue(). `fee` is the previewed cost of a withdrawal.
  // `held` is the whole balance: only when that is empty does a swap help. Pass 0 for both when the balance, less the fee
  // and 1%, is below the route's minimum.
  observe(a: Snapshot, b: Snapshot, now: number, available: bigint, fee = 0n, held = available): Hold | Act {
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
    // A dispute counts for the next accepted reading only, also when a restart lies between the two.
    const since = now - (this.#saved.disputedAt ?? -Infinity);
    const seen = { block: a.block, disputedAt: undefined };
    const wait = (reason: string, disputedAt?: number) => {
      this.#save({ block: a.block, disputedAt });
      return hold(reason);
    };
    // Each block is decided on once, so its number never gives the same key twice.
    const key = createHash("sha256").update(JSON.stringify([this.box, a.block])).digest("hex");

    const [low, high] = health(a) <= health(b) ? [a, b] : [b, a];
    const lowest = health(low);
    // Keep 1% for a live quote that costs more than the preview. Under 1% of the debt a payout is not worth the time it
    // takes, so the remainder of a spent reserve counts as empty if every node that shows a debt agrees.
    const net = (amount: bigint) => amount * 100n / 101n - fee;
    const empty = (amount: bigint) => [a, b].every(({ debt }) => debt === 0n || net(amount) * 100n < debt);
    if (this.route === "warm" && empty(held) && lowest * 100n <= WAD * this.policy.prepare) {
      this.#save({ ...seen, state: "PREPARING", swap: key });
      return { kind: "prepare", key };
    }
    if (lowest * 100n > WAD * this.policy.pay) return wait("above trigger");
    // One reading of one node can neither order a payment nor veto one. More than 0.5% apart, wait for a newer block,
    // at most 15 seconds later, then believe the lower answer.
    if (health(high) * 10_000n > lowest * 10_050n && (since < 0 || since > 15_000)) {
      return wait("confirm lower health on next block", now);
    }
    if (empty(available)) return wait("reserve does not cover a payment");

    const amount = sizeRescue(low.weighted, low.debt, net(available), this.policy.target);
    const order: Order = Object.freeze({
      key,
      amount,
      box: this.box,
      ...(this.route === "warm" ? { ceiling: (amount + fee) * 101n / 100n } : {}),
    });
    this.#save({ ...seen, state: "PAYING", order });
    return this.pending() as Act;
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

  // The first and only request for this order was turned down before NEAR recorded it. Nothing can arrive, so the next
  // block may order again. After a second request that proof is gone: reconcile() with FAILED instead.
  refused(key: string) {
    const { state, order } = this.#saved;
    if (state !== "PAYING" || order?.key !== key) throw Error("Unexpected operation");
    this.#save({ state: "READY", order: undefined });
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
