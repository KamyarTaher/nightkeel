import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Credit, LoanWatcher, type Order, type Rescued, type Saved, WAD } from "../health.ts";
import { shieldedFunding } from "../noir.ts";
import { BSC_USDT, oneClick, type Quote, type Transport } from "../oneclick.ts";
import { BOX, MockNoir, OWNER, SimClock } from "../simulation.ts";
import { decode, encode, Store } from "../store.ts";
import { advance, type Agent, type Chain, Refused } from "../worker.ts";

// Real files, in a folder that Git ignores.
const state = fileURLToPath(new URL("../.state/", import.meta.url));
mkdirSync(state, { recursive: true });
const root = mkdtempSync(state);
after(() => rmSync(root, { recursive: true }));
let folders = 0;
function folder() {
  const path = join(root, String(++folders));
  mkdirSync(path);
  return path;
}

const start = 1_796_424_393_000;
const other = "0x" + "2".repeat(40);
class Crash extends Error {}

// A loan, a reserve, NEAR and BNB Chain, all of which keep running while the watcher is dead. `fuse` ends the watcher's
// process at the n-th point where it touches the disk or the network, before or after the effect.
class World implements Agent, Chain {
  fuse = Infinity;
  points = 0;
  block = 1;
  weighted = 1300n * WAD;
  debt = 1000n * WAD;
  balance = 0n;
  box = 0n;
  requests = new Map<string, { body: string; id: string; kind: string; left: number }>();
  events: Rescued[] = [];
  credits: Credit[] = [];
  refuse = (_kind: string) => false;

  point() {
    this.points++;
    if (--this.fuse === 0) throw new Crash();
  }
  now() {
    return start + this.block * 450;
  }
  // One block. Requests that NEAR has accepted go on without the watcher.
  tick() {
    this.block++;
    for (const r of this.requests.values()) {
      if (--r.left !== 0) continue;
      const amount = BigInt(JSON.parse(r.body)[r.kind === "swap" ? "min_amount_out" : "amount_out"]);
      if (r.kind === "swap") this.balance += amount;
      else {
        this.balance -= amount;
        this.box += amount;
        this.credits.push({ to: BOX, token: BSC_USDT, amount, block: this.block });
      }
    }
  }
  #accept(kind: string, key: string, body: string) {
    this.point();
    const first = this.requests.get(key);
    if (first && first.body !== body) throw Error("idempotency_conflict");
    if (!first && this.refuse(kind)) throw new Refused(kind);
    const id = first?.id ?? "op_" + this.requests.size;
    if (!first) this.requests.set(key, { body, id, kind, left: 3 });
    this.point();
    return Promise.resolve(id);
  }
  swap(key: string, body: string) {
    return this.#accept("swap", key, body);
  }
  withdraw(key: string, body: string) {
    return this.#accept("withdraw", key, body);
  }
  status(operation: string) {
    this.point();
    const request = [...this.requests.values()].find((r) => r.id === operation)!;
    return Promise.resolve(request.left > 0 ? "PROCESSING" : "SUCCESS");
  }
  usdt() {
    return Promise.resolve(this.balance);
  }
  credit(order: Order) {
    return Promise.resolve(this.credits.find((c) => c.amount === order.amount));
  }
  rescue(_order?: Order) {
    this.point();
    if (this.box === 0n) throw Error("BelowMinimum"); // as rescueChecked() does on an empty box
    this.debt -= this.box;
    this.events.push({ repaid: this.box, returned: 0n, block: this.block });
    this.box = 0n;
    this.point();
    return Promise.resolve();
  }
  rescued(credit: Credit) {
    return Promise.resolve(this.events.find((e) => e.block >= credit.block));
  }
  sent(kind: string) {
    return [...this.requests.values()].filter((r) => r.kind === kind).length;
  }
}

// One life of the watcher's process, with a crash point on each side of every write.
function boot(world: World, directory: string, create: boolean) {
  const store = new Store(directory, BOX, "warm", { create, sync: false });
  const persist = (saved: Saved) => {
    world.point();
    store.save(saved);
    world.point();
  };
  const [request, operation] = [store.request.bind(store), store.operation.bind(store)];
  store.request = (key, body) => {
    if (body !== undefined) world.point();
    const kept = request(key, body);
    if (body !== undefined) world.point();
    return kept;
  };
  store.operation = (key, id) => {
    if (id !== undefined) world.point();
    const known = operation(key, id);
    if (id !== undefined) world.point();
    return known;
  };
  return { store, watcher: new LoanWatcher(BOX, "warm", store.saved, { persist }) };
}

let quotes = 0;
// A new quote every time, so a repeated request passes only with the body that was kept.
const swapBody = () => Promise.resolve({ min_amount_out: String(200n * WAD + BigInt(++quotes)) });

// Health 1.30, then 1.19, then 1.09. The watcher restarts from disk after every crash.
async function live(world: World, directory: string, blocks = 60) {
  let crashes = 0;
  let life = boot(world, directory, true);
  for (let i = 0; i < blocks; i++) {
    world.tick();
    if (i === 3) world.weighted = 1190n * WAD;
    if (i === 12) world.weighted = 1090n * WAD;
    const reading = {
      block: world.block,
      observedAt: world.now(),
      weighted: world.weighted,
      debt: world.debt,
    };
    try {
      await advance(life.watcher, life.store, world, world, swapBody);
      life.watcher.observe(reading, reading, world.now(), world.balance);
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
      crashes++;
      life.store.close();
      life = boot(world, directory, false);
    }
  }
  const saved = life.watcher.saved;
  life.store.close();
  return { saved, crashes };
}

const paid = 1000n * WAD - 1090n * WAD * 9440n / 12500n;
function rescuedOnce(world: World, saved: Saved, name: string) {
  assert.deepEqual([world.sent("swap"), world.sent("withdraw")], [1, 1], name);
  assert.deepEqual(world.credits.map((c) => c.amount), [paid], name);
  assert.deepEqual(world.events.map((e) => e.repaid), [paid], name);
  assert.equal(world.debt, 1000n * WAD - paid, name);
  assert.equal(world.box, 0n, name);
  assert.equal(saved.state, "READY", name);
}

test("a crash at any write or request still gives exactly one swap, one payout and one repayment", async () => {
  const calm = new World();
  const { saved, crashes } = await live(calm, folder());
  assert.equal(crashes, 0);
  rescuedOnce(calm, saved, "without a crash");
  assert.ok(calm.points > 60);
  for (let fuse = 1; fuse <= calm.points; fuse++) {
    const world = new World();
    world.fuse = fuse;
    const run = await live(world, folder());
    assert.equal(run.crashes, 1);
    rescuedOnce(world, run.saved, "crash at point " + fuse);
  }
});

test("a watcher that dies again and again still finishes, and still pays once", async () => {
  for (const every of [5, 7, 11]) {
    const world = new World();
    world.point = () => {
      if (++world.points % every === 0) throw new Crash();
    };
    const run = await live(world, folder(), 200);
    assert.ok(run.crashes > 5);
    rescuedOnce(world, run.saved, "crash every " + every);
  }
});

const snap = (block: number, weighted: number, observedAt = start) => ({
  weighted: BigInt(weighted) * WAD,
  debt: 1000n * WAD,
  block,
  observedAt,
});
// The same loan seen by a watcher that is stopped and started again from disk between two readings.
function restarted(directory: string, first: (w: LoanWatcher) => unknown) {
  const store = new Store(directory, BOX, "warm", { create: true });
  first(new LoanWatcher(BOX, "warm", store.saved, { persist: store.save }));
  store.close();
  const again = new Store(directory, BOX, "warm");
  again.close();
  return new LoanWatcher(BOX, "warm", again.saved);
}

test("the first of two disagreeing readings survives a restart, for 15 seconds", () => {
  const dispute = (w: LoanWatcher) =>
    assert.deepEqual(w.observe(snap(2, 1090), snap(2, 1110), start, 200n * WAD), {
      kind: "hold",
      reason: "confirm lower health on next block",
    });
  const next = (w: LoanWatcher, block: number, after: number, a: number, b: number) =>
    w.observe(snap(block, a, start + after), snap(block, b, start + after), start + after, 200n * WAD).kind;

  const fresh = restarted(folder(), dispute);
  assert.equal(fresh.saved.disputedAt, start);
  assert.equal(next(fresh, 4, 2000, 1110, 1090), "withdraw");
  assert.equal(fresh.saved.disputedAt, undefined);
  assert.equal(next(restarted(folder(), dispute), 30, 15_000, 1110, 1090), "withdraw");

  const expired = restarted(folder(), dispute);
  assert.equal(next(expired, 31, 15_001, 1110, 1090), "hold");
  assert.equal(expired.saved.disputedAt, start + 15_001);
  assert.equal(next(expired, 33, 17_000, 1110, 1090), "withdraw");

  const healthy = restarted(folder(), (w) => {
    dispute(w);
    assert.equal(next(w, 3, 1000, 1300, 1300), "hold");
  });
  assert.equal(healthy.saved.disputedAt, undefined);
  assert.equal(next(healthy, 4, 2000, 1110, 1090), "hold");

  // A clock that went back proves nothing about the age of the first reading.
  const back = restarted(folder(), dispute);
  assert.equal(next(back, 4, -1, 1110, 1090), "hold");
});

test("a restarted watcher repeats the interrupted payout to the byte", () => {
  let before: unknown;
  const w = restarted(folder(), (w) => {
    const order = w.observe(snap(2, 1090), snap(2, 1090), start, 200n * WAD, WAD / 7n);
    assert.equal(order.kind, "withdraw");
    before = order;
  });
  assert.deepEqual(w.pending(), before);
  assert.equal(w.observe(snap(3, 1000), snap(3, 1000), start, 200n * WAD).kind, "hold");
  assert.equal(new LoanWatcher(BOX, "warm").pending(), undefined);
});

test("no decision leaves the watcher when it cannot be saved", () => {
  let full = false;
  const w = new LoanWatcher(BOX, "warm", undefined, {
    persist: () => {
      if (full) throw Error("disk full");
    },
  });
  full = true;
  assert.throws(() => w.observe(snap(2, 1090), snap(2, 1090), start, 200n * WAD), /disk full/);
  assert.deepEqual(w.saved, { state: "READY", frozen: false, block: -1 });
  full = false;
  assert.equal(w.observe(snap(2, 1090), snap(2, 1090), start, 200n * WAD).kind, "withdraw");
});

test("a lost, foreign, damaged or incomplete state stops the watcher instead of starting it afresh", () => {
  const directory = folder();
  const file = join(directory, BOX + ".sqlite");
  assert.throws(() => new Store(directory, BOX, "warm"), /No saved state/);
  assert.ok(!existsSync(file));
  writeFileSync(file, "");
  assert.throws(() => new Store(directory, BOX, "warm"), /No saved state/);
  assert.equal(statSync(file).size, 0); // a refused start writes nothing
  const store = new Store(directory, BOX, "warm", { create: true });
  assert.equal(statSync(file).mode & 0o077, 0); // the empty file above was made with the default mode
  store.close();
  assert.throws(() => new Store(directory, BOX, "warm", { create: true }), /already has/);
  assert.throws(() => new Store(directory, BOX, "cold"), /another box or route/);
  writeFileSync(file, "not a database, but long enough to look like one".repeat(20));
  assert.throws(() => new Store(directory, BOX, "warm"), /not a database/);

  const order = { key: "a".repeat(64), amount: WAD, box: BOX, ceiling: WAD };
  const base = { frozen: false, block: 5 };
  const resume = (saved: unknown, route: "warm" | "cold" = "warm") => () =>
    new LoanWatcher(BOX, route, saved as Saved);
  assert.doesNotThrow(resume({ ...base, state: "PAYING", order }));
  for (
    const broken of [
      { ...base, state: "PAYING" },
      { ...base, state: "PREPARING" },
      { ...base, state: "LANDED", order },
      { ...base, state: "READY", order },
      { ...base, state: "SLEEPING" },
      { ...base, state: "READY", block: NaN },
      { ...base, state: "READY", disputedAt: null },
      { ...base, state: "PAYING", order: { ...order, amount: "1" } },
      { ...base, state: "PAYING", order: { ...order, ceiling: undefined } },
    ]
  ) assert.throws(resume(broken), /incomplete/);
  assert.throws(resume({ ...base, state: "PAYING", order }, "cold"), /incomplete/);
  assert.throws(resume({ ...base, state: "PAYING", order: { ...order, box: other } }), /another box/);
});

test("one box has one watcher at a time, and its file is private", () => {
  const directory = folder();
  const first = new Store(directory, BOX, "warm", { create: true });
  assert.throws(() => new Store(directory, BOX, "warm"), /Another watcher is running/);
  const second = new Store(directory, other, "warm", { create: true });
  assert.equal(statSync(join(directory, BOX + ".sqlite")).mode & 0o077, 0);
  first.close();
  second.close();
  new Store(directory, BOX, "warm").close();
});

test("amounts survive the disk to the last unit", () => {
  const value = { a: 2n ** 255n + 1n, b: "12n4", c: "123", d: [0n, -5n], e: { f: true, g: 7 } };
  assert.deepEqual(decode(encode({ ...value, d: [0n] })), { ...value, d: [0n] });
  const directory = folder();
  const store = new Store(directory, BOX, "warm", { create: true });
  assert.equal(store.request("k"), undefined);
  assert.equal(store.request("k", { x: 1 }), '{"x":1}');
  assert.equal(store.request("k", { x: 2 }), '{"x":1}');
  assert.equal(store.operation("k"), undefined);
  assert.equal(store.operation("k", "op_1"), "op_1");
  store.close();
  const again = new Store(directory, BOX, "warm");
  assert.deepEqual([again.request("k"), again.operation("k")], ['{"x":1}', "op_1"]);
  again.close();
});

test("a refused payout is ordered again, but a refused repeat waits for a person", async () => {
  const world = new World();
  let refusals = 0;
  world.refuse = (kind) => kind === "withdraw" && ++refusals <= 2;
  const { saved } = await live(world, folder());
  assert.equal(refusals, 3);
  rescuedOnce(world, saved, "after two refusals");

  // The request left, the answer was lost, and the repeat is refused, as after a grant has ended.
  const unclear = new World();
  const directory = folder();
  const { store, watcher } = boot(unclear, directory, true);
  watcher.observe(snap(2, 1090), snap(2, 1090), start, 200n * WAD);
  unclear.withdraw = () => Promise.reject(Error("timeout"));
  await assert.rejects(advance(watcher, store, unclear, unclear, swapBody), /timeout/);
  assert.equal(watcher.saved.state, "PAYING");
  unclear.withdraw = () => Promise.reject(new Refused("grant"));
  await advance(watcher, store, unclear, unclear, swapBody);
  assert.equal(watcher.pending()?.kind, "review");
  await advance(watcher, store, unclear, unclear, swapBody);
  assert.equal(watcher.saved.state, "REVIEW");
  store.close();
});

test("a watcher frozen before its payout left does not send it, and one frozen after follows it", async () => {
  for (const left of [false, true]) {
    const world = new World();
    world.balance = 200n * WAD;
    const { store, watcher } = boot(world, folder(), true);
    watcher.observe(snap(2, 1090), snap(2, 1090), start, 200n * WAD);
    if (left) await advance(watcher, store, world, world, swapBody);
    watcher.freeze();
    for (let i = 0; i < 6; i++) {
      world.tick();
      await advance(watcher, store, world, world, swapBody);
    }
    assert.equal(world.sent("withdraw"), left ? 1 : 0);
    assert.equal(watcher.saved.state, left ? "READY" : "PAYING");
    assert.equal(world.events.length, left ? 1 : 0);
    store.close();
  }
});

test("a direct ZEC payment is not signed twice across a restart", async () => {
  const directory = folder();
  const clock = new SimClock();
  const wallet = new MockNoir();
  const signed = {} as Record<string, unknown>;
  const send: Transport = (request) => {
    if (!("swapType" in request)) throw Error("Only quotes here");
    return Promise.resolve(Object.assign(signed, {
      signature: "mock",
      quoteRequest: request,
      quote: {
        amountIn: request.amount,
        amountOut: String(200n * WAD),
        minAmountOut: String(199n * WAD),
        timeEstimate: 460,
        depositAddress: "t1mockcold",
        deadline: request.deadline,
      },
    }));
  };
  const store = new Store(directory, BOX, "cold", { create: true });
  const w = new LoanWatcher(BOX, "cold", store.saved, { persist: store.save });
  const decision = w.observe(snap(2, 1100), snap(2, 1100), start, 200n * WAD);
  assert.equal(decision.kind, "cold");
  const quote = await oneClick(send, () => true, clock).quote({
    box: BOX,
    zats: 25_000_000n,
    minUsdt: decision.order.amount,
    refundTo: OWNER,
    deadlineMs: clock.now() + 900_000,
    dry: false,
  });
  store.request(decision.order.key, quote);
  await shieldedFunding(wallet, clock, store.attempts).cold(quote);
  store.close(); // the process ends before it learns the transaction

  const again = new Store(directory, BOX, "cold");
  const resumed = new LoanWatcher(BOX, "cold", again.saved, { persist: again.save }).pending();
  assert.deepEqual(resumed, decision);
  const kept = decode(again.request(decision.order.key)!) as Quote;
  assert.deepEqual(kept, quote);
  await assert.rejects(shieldedFunding(wallet, clock, again.attempts).cold(kept), /Reconcile the previous/);
  assert.equal(wallet.payments.length, 1);
  again.close();
});

test("thresholds can be raised for a labeled run on a healthy loan, and never to a pointless payout", () => {
  // 18.40 of counted collateral against 10 of debt is health 1.84, far from liquidation.
  const healthy = { block: 2, observedAt: start, weighted: 184n * WAD / 10n, debt: 10n * WAD };
  const policy = { prepare: 190n, pay: 185n, target: 250n };
  assert.equal(new LoanWatcher(BOX, "warm").observe(healthy, healthy, start, 10n * WAD).kind, "hold");
  const decision = new LoanWatcher(BOX, "warm", undefined, { policy })
    .observe(healthy, healthy, start, 10n * WAD);
  assert.equal(decision.kind, "withdraw");
  assert.equal(decision.order.amount, 10n * WAD - 184n * WAD / 10n * 9440n / 25_000n);
  for (
    const wrong of [
      { prepare: 190n, pay: 185n, target: 125n },
      { prepare: 105n, pay: 110n, target: 125n },
      { prepare: 120n, pay: 100n, target: 125n },
    ]
  ) assert.throws(() => new LoanWatcher(BOX, "warm", undefined, { policy: wrong }), /Invalid policy/);
});
