import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { entry } from "../../tools/rescue-record.mjs";
import { type Policy, type Saved, sizeRescue, WAD } from "../health.ts";
import {
  check,
  connect,
  follow,
  logger,
  parsePolicy,
  release,
  type Run,
  settings,
  step,
  type Wiring,
} from "../live.ts";
import { USDT, ZEC } from "../oneclick.ts";
import { Store } from "../store.ts";
import { BOX, boxBuild, FACTORY, factoryBuild, HOME, signer, STRANGER, World } from "./doubles.ts";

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

type Event = { at: string; event: string; [name: string]: unknown };

// The run planned for the live rescue: 10 USDT of debt at health 1.84, a reserve of 10 USDT, and a raised trigger.
const demo = parsePolicy("190,185,250");
const paid = 10n * WAD - 184n * WAD / 10n * 9440n / 25_000n;
function healthy() {
  const world = new World();
  world.chain.weighted = 184n * WAD / 10n;
  world.chain.debt = 10n * WAD;
  world.near.usdt = 10n * WAD;
  world.sleep(4500);
  return world;
}
// 1,000 USDT of debt at health 1.30, before a fall.
function calm(usdt = 200n * WAD) {
  const world = new World();
  world.near.usdt = usdt;
  return world;
}

function wire(world: World, policy: Policy, approved: string | null = BOX, config = world.config) {
  const events: Event[] = [];
  const outside = {
    http: world.http,
    nodes: world.nodes(),
    signer,
    clock: world,
    log: logger((line) => events.push(JSON.parse(line)), () => world.now()),
    build: { factory: factoryBuild, box: boxBuild },
  };
  return { wiring: connect(config, outside, policy, approved ?? undefined), events };
}
// One life of the watcher's process, with a place to stop on each side of every write.
function boot(
  world: World,
  directory: string,
  create: boolean,
  policy: Policy,
  orders = create ? 9 : undefined,
) {
  const { wiring, events } = wire(world, policy);
  const store = new Store(directory, BOX, "warm", { create, sync: false });
  const [save, request, operation] = [store.save, store.request.bind(store), store.operation.bind(store)];
  const claim = store.claim.bind(store);
  const around = <T>(write: boolean, act: () => T): T => {
    if (write) world.point();
    const result = act();
    if (write) world.point();
    return result;
  };
  store.save = (saved: Saved) => around(true, () => save(saved));
  store.request = (key, body) => around(body !== undefined, () => request(key, body));
  store.operation = (key, id) => around(id !== undefined, () => operation(key, id));
  store.claim = (key) => around(true, () => claim(key));
  try {
    return { wiring, events, store, run: wiring.start(store, orders) };
  } catch (error) {
    store.close(); // as the end of the process does
    throw error;
  }
}
// NEAR takes the first order, or never hears of it, its answer is lost either way, and the watcher dies. Returns the key.
async function lostAnswer(world: World, directory: string, policy = demo, arrives = true) {
  const life = boot(world, directory, true, policy, 1);
  const { http } = world.near;
  world.near.http = async (input, init) => {
    const live = String(input).endsWith("/withdraw") && !JSON.parse(String(init!.body)).dry;
    if (!live) return await http(input, init);
    if (arrives) await http(input, init);
    throw new TypeError("fetch failed");
  };
  await assert.rejects(step(life.wiring, life.run), /did not answer/);
  life.store.close();
  world.near.http = http;
  assert.equal(world.near.sent("withdraw").length, arrives ? 1 : 0);
  return life.run.watcher.saved.order!.key;
}
const settledOnce = (world: World, amount: bigint, name = "") => {
  assert.equal(world.near.sent("withdraw").length, 1, name);
  const arrived = world.chain.logs.filter((l) => l.topics[2] === "0x" + BOX.slice(2).padStart(64, "0"));
  assert.deepEqual(arrived.map((l) => BigInt(l.data)), [amount], name);
  assert.equal(world.chain.usdt.get(BOX), 0n, name);
};
// Steps until `done`, as follow() does it.
async function until(world: World, { wiring, run }: { wiring: Wiring; run: Run }, done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) {
    const pause = await step(wiring, run).catch((error) => {
      wiring.log("error", { reason: String(error) });
      return 3000;
    });
    await world.sleep(Math.max(pause, run.patience()));
  }
  assert.ok(done(), "not reached in 100 steps");
}

test("the planned run orders, follows and settles by itself, and its log is enough for the public record", async () => {
  const world = healthy();
  const { wiring, events, store, run } = boot(world, folder(), true, demo, 1);
  let steps = 0;
  const sleep = world.sleep.bind(world);
  world.sleep = (ms) => (steps++, sleep(ms));
  await follow(wiring, run, () => false); // nobody stops it. It ends after its only order
  assert.deepEqual(run.ending(), { good: true, text: "1 of 1 payouts ordered, state READY" });
  settledOnce(world, paid);
  assert.equal(world.chain.debt, 10n * WAD - paid);
  assert.ok(steps < 100);
  store.close();

  const find = (name: string) => events.find(({ event }) => event === name)!;
  const [ordered, landed, settled] = [find("ordered"), find("landed"), find("settled")];
  assert.equal(ordered.amount, paid.toString());
  assert.deepEqual([find("accepted").key, find("accepted").operation], [
    ordered.key,
    world.near.operations[0].id,
  ]);
  // Four different times: the decision, the block of the credit, the block of the call, and when each was seen final.
  const seconds = ({ at }: Event) => Date.parse(at) / 1000;
  const times = [ordered.unix, landed.time, seconds(landed), settled.time, seconds(settled)] as number[];
  assert.deepEqual(times, times.toSorted((a, b) => a - b));
  assert.equal(new Set(times).size, 5);
  // The same tool that writes the public record accepts the two transactions and the time in this log.
  const nodes = [world.chain.node(), world.chain.node()];
  const details = { note: "Test data", orderedAt: ordered.unix as number };
  const record = await entry(nodes, FACTORY, landed.tx, settled.tx, details);
  assert.deepEqual([record.box, record.payout.amount, record.rescue.repaid], [
    BOX,
    String(paid),
    String(paid),
  ]);
  assert.ok(record.payout.time - record.orderedAt >= 30 && record.payout.time - record.orderedAt <= 32);
});

test("a crash, a lost answer or a failed write at any point still gives one payout and one repayment", async () => {
  const live = async (world: World, orders?: number) => {
    const directory = folder();
    let crashes = 0;
    let life = boot(world, directory, true, demo, orders);
    // Goes on for some steps after the repayment, so that a second order would show.
    for (let i = 0, later = 5; i < 100 && later > 0; i++) {
      const pause = await step(life.wiring, life.run).catch(() => 1000);
      if (world.dead) {
        crashes++;
        world.dead = false;
        life.store.close();
        life = boot(world, directory, false, demo);
      }
      await world.sleep(pause);
      if (world.chain.debt < 10n * WAD && life.run.watcher.saved.state === "READY") later--;
    }
    const { state } = life.run.watcher.saved;
    life.store.close();
    return { state, crashes };
  };
  const quick = () => {
    const world = healthy();
    world.near.seconds = 5;
    return world;
  };
  const plain = quick();
  assert.deepEqual(await live(plain), { state: "READY", crashes: 0 });
  settledOnce(plain, paid);
  assert.ok(plain.points > 40);
  for (const fatal of [true, false]) {
    for (let fuse = 1; fuse <= plain.points; fuse++) {
      const world = Object.assign(quick(), { fuse, fatal });
      const name = `${fatal ? "crash" : "loss"} at point ${fuse}`;
      assert.deepEqual(await live(world), { state: "READY", crashes: fatal ? 1 : 0 }, name);
      settledOnce(world, paid, name);
    }
  }
});

// A loan that asks for another payout as soon as the first one is in.
function hungry() {
  const world = healthy();
  world.near.seconds = 5;
  const deliver = world.near.deliver;
  world.near.deliver = (box, amount) => {
    world.chain.weighted = 11n * WAD;
    return deliver(box, amount);
  };
  return world;
}

test("a run for one order ends after it, and no crash, restart or lost answer buys a second", async () => {
  const live = async (world: World, orders: number) => {
    const directory = folder();
    let life = boot(world, directory, true, demo, orders);
    for (;;) {
      const ending = await follow(life.wiring, life.run, () => false).then(life.run.ending, () => undefined);
      life.store.close();
      if (ending) return ending;
      world.dead = false;
      await world.sleep(20_000);
      life = boot(world, directory, false, demo); // as after a power cut, without the number
    }
  };
  const good = { good: true, text: "1 of 1 payouts ordered, state READY" };
  const plain = hungry();
  assert.deepEqual(await live(plain, 1), good);
  settledOnce(plain, paid);
  for (const fatal of [true, false]) {
    for (let fuse = 1; fuse <= plain.points; fuse++) {
      const world = Object.assign(hungry(), { fuse, fatal });
      const name = `${fatal ? "crash" : "loss"} at point ${fuse}`;
      assert.deepEqual(await live(world, 1), good, name);
      settledOnce(world, paid, name);
    }
  }
  // The same loan with room for two gets two, so it is the number that stopped it.
  const two = hungry();
  assert.deepEqual(await live(two, 2), { good: true, text: "2 of 2 payouts ordered, state READY" });
  assert.equal(two.near.sent("withdraw").length, 2);
});

test("only a larger number typed by a person lets a finished run order again", async () => {
  const world = hungry();
  const directory = folder();
  const run = async (create: boolean, orders?: number) => {
    const life = boot(world, directory, create, demo, orders);
    await follow(life.wiring, life.run, () => false);
    const { good, text } = life.run.ending();
    // Past the loop, at the last place before the network, the number holds too.
    const extra = life.run.agent.withdraw("e".repeat(64), "{}");
    await assert.rejects(extra, /may order no more payouts/);
    life.store.close();
    return [good, text];
  };
  // NEAR turns the first order down. It counts all the same, so the run ends and says so.
  world.near.fault = () => ({ status: 409, code: "policy_denied" });
  assert.deepEqual(await run(true, 1), [false, "1 of 1 payouts ordered, the last one refused, state READY"]);
  world.near.fault = undefined;
  assert.deepEqual(await run(false), [true, "1 of 1 payouts ordered, state READY"]);
  assert.deepEqual(await run(false, 1), [true, "1 of 1 payouts ordered, state READY"]);
  assert.equal(world.near.operations.length, 0);
  assert.deepEqual(await run(false, 2), [true, "2 of 2 payouts ordered, state READY"]);
  settledOnce(world, paid);

  // Without a number there is no order at all.
  const other = healthy();
  const store = new Store(folder(), BOX, "warm", { create: true, sync: false });
  const { wiring } = wire(other, demo);
  await follow(wiring, wiring.start(store), () => false);
  assert.equal(other.near.requests.length, 0);
  store.close();
});

test("a lost answer is no failure: neither a release nor a larger number buys a second payout", async () => {
  const small = parsePolicy("190,185,205"); // 1.53 USDT, so that a second one would fit under the day's cap
  const world = healthy();
  const most = { [USDT]: (51n * WAD / 10n).toString() };
  world.near.policy.limits = { per_transaction: most, daily: most };
  const directory = folder();
  const key = await lostAnswer(world, directory, small);
  const again = (orders?: number) => boot(world, directory, false, small, orders);
  const refuses = async (reason: RegExp, asked = key) => {
    const life = again();
    await assert.rejects(release(life.wiring, life.run, asked), reason);
    life.store.close();
    assert.throws(() => again(2), /last order is still open, so no other is allowed/);
  };
  assert.throws(() => again(2), /last order is still open/);
  await refuses(/No order that waits for NEAR has this key/, "e".repeat(64));
  world.near.hidden = true;
  await refuses(/NEAR shows no operation for this order, and that proves nothing\. Start the watcher again/);
  world.near.hidden = false;
  await refuses(/NEAR reports PROCESSING for op_0{43}\. Start the watcher again/);
  await world.sleep(60_000);
  await refuses(/NEAR reports SUCCESS for op_0{43}\. Start the watcher again/);
  assert.equal(world.near.operations.length, 1);

  // The same order goes on to its end. Only then can a person allow another one.
  const life = again();
  await until(world, life, () => life.run.watcher.saved.state === "LANDED");
  await assert.rejects(release(life.wiring, life.run, key), /No order that waits for NEAR/);
  await follow(life.wiring, life.run, () => false);
  assert.deepEqual(life.run.ending(), { good: true, text: "1 of 1 payouts ordered, state READY" });
  await assert.rejects(release(life.wiring, life.run, key), /No order that waits/);
  life.store.close();
  assert.equal(world.near.sent("withdraw").length, 1);
  again(2).store.close();
});

test("only NEAR's own word that nothing was paid releases an order, and it still counts", async () => {
  const cases: [string, Record<string, unknown>, boolean][] = [
    ["FAILED", { dispatched: false }, true], // it ended before it reached the wallet
    ["FAILED", { details: { never_executed: true } }, true],
    ["FAILED", { details: { never_submitted: true } }, true],
    ["REFUNDED", {}, true],
    ["REFUNDED", { details: { amount_out: "1" } }, false],
    ["REFUNDED", { details: { delivered: "1" } }, false],
    ["FAILED", {}, false], // for all that NEAR says, it broke half way
    ["FAILED", { details: { failure_reason: "insufficient_balance" } }, false],
    ["UNCERTAIN", { dispatched: false }, false],
    ["NEEDS_REVIEW", {}, false],
    ["QUEUED", { dispatched: false }, false],
  ];
  for (const known of [true, false]) {
    for (const [status, says, unpaid] of cases) {
      const name = `${status} ${JSON.stringify(says)}, operation ${known ? "known" : "lost"}`;
      const world = healthy();
      world.near.seconds = Infinity;
      const directory = folder();
      if (known) {
        const first = boot(world, directory, true, demo, 1);
        await step(first.wiring, first.run);
        first.store.close();
      } else await lostAnswer(world, directory);
      Object.assign(world.near.operations[0], { status, ...says });

      const life = boot(world, directory, false, demo);
      const answer = await release(life.wiring, life.run, world.near.operations[0].key)
        .then(() => "released", String);
      const { state } = life.run.watcher.saved;
      assert.equal(life.store.ordered(), 1, name);
      life.store.close();
      const ended = ["FAILED", "REFUNDED"].includes(status);
      if (unpaid) {
        assert.deepEqual([answer, state], ["released", "READY"], name);
        boot(world, directory, false, demo, 2).store.close();
      } else {
        assert.match(answer, ended ? /this box must not order again/ : /it follows this operation/, name);
        assert.equal(state, ended ? "REVIEW" : "PAYING", name);
        assert.throws(() => boot(world, directory, false, demo, 2), /still open/, name);
      }
      assert.equal(world.near.operations.length, 1, name);
    }
  }
});

test("a repeat that NEAR turned down proves nothing either, and a later one settles the order with one payout", async () => {
  for (const arrived of [true, false]) {
    const world = healthy();
    world.near.seconds = 5;
    const directory = folder();
    const key = await lostAnswer(world, directory, demo, arrived);
    Object.assign(world.near, { hidden: true }).policy.frozen = true;
    const run = async () => {
      const life = boot(world, directory, false, demo);
      await follow(life.wiring, life.run, () => false);
      const ending = life.run.ending();
      life.store.close();
      return ending.text;
    };
    assert.equal(await run(), "1 of 1 payouts ordered, the last one refused, state REVIEW");
    assert.equal(await run(), "1 of 1 payouts ordered, state REVIEW"); // by itself it does not try again
    const life = boot(world, directory, false, demo);
    await assert.rejects(release(life.wiring, life.run, key), /that proves nothing/);
    life.store.close();
    assert.throws(() => boot(world, directory, false, demo, 2), /still open/);
    Object.assign(world.near, { hidden: false }).policy.frozen = false;
    assert.equal(await run(), "1 of 1 payouts ordered, state READY");
    settledOnce(world, paid);
  }
});

test("whatever is typed and whatever NEAR answers, no payout joins one that is open or unclear", async () => {
  let seed = 11;
  const random = (below: number) => (seed = seed * 48_271 % 2_147_483_647) % below;
  const seen = { payouts: 0, second: 0, released: 0, refused: 0, raised: 0, open: 0 };
  const broken: string[] = []; // the adapter would swallow an error that is thrown inside the network call
  for (let round = 0; round < 150; round++) {
    const world = hungry();
    const { near } = world;
    near.seconds = 40;
    const directory = folder();
    const real = near.http;
    let [lost, allowed, known] = [random(2) === 0, 1, 0];
    near.http = async (input, init) => {
      const reply = await real(input, init);
      const payouts = near.sent("withdraw");
      if (payouts.length > known) {
        // The rule itself, at the moment when NEAR takes a payout.
        for (const { status, dispatched } of payouts.slice(0, -1)) {
          const settled = status === "SUCCESS" && world.chain.usdt.get(BOX) === 0n;
          if (!settled && status !== "REFUNDED" && dispatched !== false) {
            broken.push(`${round}: after ${status}`);
          }
        }
        if (payouts.length > allowed) broken.push(`${round}: ${payouts.length} payouts, ${allowed} allowed`);
        known = payouts.length;
      }
      if (lost && (init?.method === "POST" || random(4) === 0)) throw new TypeError("fetch failed");
      return reply;
    };
    // One start, for some steps, until somebody stops it or it ends by itself. It may also die inside a step.
    const run = async (steps: number, create = false, orders = create ? 1 : undefined) => {
      const life = boot(world, directory, create, demo, orders);
      if (random(3) === 0) world.fuse = world.points + 1 + random(30);
      for (let i = 0; i < steps && !(life.run.finished() && !life.run.watcher.pending()); i++) {
        await world.sleep(await step(life.wiring, life.run).catch(() => 1000)).catch(() => {});
        if (world.dead) break;
      }
      Object.assign(world, { fuse: Infinity, dead: false });
      life.store.close();
    };
    await run(1 + random(12), true);
    for (let turn = 0; turn < 12; turn++) {
      const last = near.sent("withdraw").at(-1);
      const kind = random(13);
      if (kind === 0) lost = !lost;
      else if (kind === 1) near.hidden = !near.hidden;
      else if (kind === 2) near.policy.frozen = !near.policy.frozen;
      else if (kind === 3) await world.sleep(20_000);
      else if (kind <= 5 && last?.status === "PROCESSING") {
        const ends = [{ status: "FAILED" }, { status: "FAILED", dispatched: false }, { status: "REFUNDED" }];
        Object.assign(last, ends[random(3)]);
      } else if (kind <= 7) await run(1 + random(12));
      else if (kind <= 10) {
        const life = boot(world, directory, false, demo);
        const key = life.run.watcher.saved.order?.key ?? "none";
        if (random(3) === 0) world.fuse = world.points + 1 + random(10);
        const released = await release(life.wiring, life.run, key).then(() => true, () => false);
        if (released) seen.released++;
        else seen.refused++;
        Object.assign(world, { fuse: Infinity, dead: false });
        life.store.close();
      } else {
        allowed++;
        await run(1 + random(12), false, allowed).then(() => seen.raised++, () => (allowed--, seen.open++));
      }
    }
    seen.payouts += known;
    if (known > 1) seen.second++;
  }
  assert.deepEqual(broken, []);
  // Every branch was really taken, a second payout after a clean end included.
  assert.ok(Object.values(seen).every((count) => count >= 10), JSON.stringify(seen));
});

test("no node hears of the box before NEAR reports the payout", async () => {
  const world = healthy();
  const life = boot(world, folder(), true, demo);
  const mentions = () => JSON.stringify(world.chain.requests).includes(BOX.slice(2));
  await until(world, life, () => {
    const [order] = world.near.operations;
    if (order?.status !== "SUCCESS") assert.ok(!mentions());
    return world.chain.debt < 10n * WAD;
  });
  assert.ok(mentions());
  life.store.close();
});

test("the check sends nothing, passes a ready account and names what is wrong with another", async () => {
  const ready = healthy();
  const lines = await check(wire(ready, demo, null).wiring, demo);
  assert.deepEqual(lines.filter(({ ok }) => !ok), []);
  assert.match(lines[0].detail, new RegExp(BOX));
  assert.match(lines[2].detail, /health 1\.84 and 1\.84, debt 10\.0000 USDT, payout at 185%/);
  assert.match(lines[3].detail, /^without a limit each/);
  // The order itself is previewed at health 1.84, and not the whole balance, or NEAR's limits would object.
  assert.equal(lines[4].detail, "3.0522 USDT, fee 0.0100 USDT, at most 3.0928 USDT of 10.0000 USDT");
  const capped = healthy();
  const most = { [USDT]: (51n * WAD / 10n).toString() };
  capped.near.policy.limits = { per_transaction: most, daily: most };
  assert.deepEqual((await check(wire(capped, demo, null).wiring, demo)).filter(({ ok }) => !ok), []);
  // Above its trigger, the loan is previewed as it will be at the trigger.
  const better = healthy();
  better.chain.weighted = 30n * WAD;
  better.sleep(4500);
  assert.match((await check(wire(better, demo, null).wiring, demo))[4].detail, /^3\.0144 USDT/);
  assert.match(lines[5].detail, /the policy refuses it\. The route exists and costs 0\.0100 USDT/);
  assert.equal(lines.length, 6);
  assert.equal(ready.near.operations.length + ready.chain.sent.length, 0);
  assert.ok(ready.near.requests.every(({ live }) => !live));

  const where = (w: World) => w.near.policy.destinations as { list: Record<string, unknown>[] };
  const wrong: [(world: World) => unknown, number, RegExp][] = [
    [(w) => w.chain.code = "0x60", 0, /not the one built here/],
    [(w) => w.chain.paused = true, 1, /paused/],
    [(w) => [w.chain.debt = 0n, w.sleep(4500)], 2, /no USDT debt/],
    [(w) => w.near.grants[0].revoked = "2027-01-01T00:00:00Z", 3, /revoked/],
    [(w) => w.near.usdt = 0n, 4, /cannot pay for a rescue/],
    [(w) => w.near.minimum = 5n * WAD, 4, /amount_too_low/],
    [
      (w) => w.near.policy.limits = { per_transaction: { [USDT]: (3n * WAD).toString() } },
      4,
      /^the protection can order only a part of 3\.0522 USDT now \(policy_denied\); 2\.9\d+ USDT, fee/,
    ],
    [
      (w) => w.near.policy.limits = { daily: { [USDT]: (WAD / 10n).toString() } },
      4,
      /^the protection cannot order now \(policy_denied\)$/,
    ],
    [(w) => w.near.policy.max_actions_per_hour = 0, 4, /^the protection cannot order now \(policy_denied\)$/],
    [
      (w) => w.near.policy.max_actions_per_hour = 0,
      5,
      /^a limit refuses even 0\.1 USDT now, so this cannot be seen$/,
    ],
    [(w) => where(w).list = [], 4, /policy_destination_denied/],
    [(w) => w.near.policy.owner_approval = true, 4, /^owner_approval; 3\.0522 USDT, fee/],
    [(w) => where(w).list.push({ ...where(w).list[0], address: HOME }), 3, /money could also go to 0x4e4e/],
    [(w) => where(w).list.push({ ...where(w).list[0], address: HOME }), 5, /the watcher could pay it/],
    [(w) => w.near.minimum = 5n * WAD, 5, /^NEAR has no route for 0\.1 USDT$/],
    [(w) => w.views[1].down = true, 2, /no answer/],
  ];
  for (const [spoil, at, reason] of wrong) {
    const world = healthy();
    spoil(world);
    const line = (await check(wire(world, demo, null).wiring, demo))[at];
    assert.equal(line.ok, false, String(reason));
    assert.match(line.detail, reason);
  }
});

test("only the box of this loan can be approved, and without approval no order leaves", async () => {
  assert.throws(() => wire(healthy(), demo, STRANGER), /not the box of this loan/);
  assert.throws(() => wire(healthy(), demo, "yes"), /Invalid address/);

  const world = healthy();
  const { wiring } = wire(world, demo, null);
  const store = new Store(folder(), BOX, "warm", { create: true, sync: false });
  await assert.rejects(step(wiring, wiring.start(store, 1)), /not been approved/);
  assert.equal(world.near.operations.length + world.chain.sent.length, 0);
  store.close();
});

test("an order that left under one grant is never sent again under another", async () => {
  const world = healthy();
  const directory = folder();
  const first = boot(world, directory, true, demo);
  // The request reaches NEAR and the answer is lost.
  const { http } = world.near;
  world.near.http = async (input, init) => {
    const reply = await http(input, init);
    if (world.near.operations.length > 0) throw new TypeError("fetch failed");
    return reply;
  };
  const broken = wire(world, demo);
  const run = broken.wiring.start(first.store, 1);
  await assert.rejects(step(broken.wiring, run), /did not answer/);
  first.store.close();
  world.near.http = http;
  assert.equal(world.near.operations.length, 1);

  const [old] = world.near.grants;
  world.near.grants = [{ ...old, revoked: "2026-12-31T00:00:00.000Z" }, { ...old, id: "8b".repeat(32) }];
  const later = boot(world, directory, false, demo);
  await assert.rejects(step(later.wiring, later.run), /earlier grant/);
  assert.equal(world.near.operations.length, 1);
  assert.equal(later.run.watcher.saved.state, "PAYING");
  // NEAR finds it by its key all the same. From then on it is followed, and nothing has to be sent.
  const { key } = later.run.watcher.saved.order!;
  await assert.rejects(release(later.wiring, later.run, key), /NEAR reports PROCESSING/);
  await follow(later.wiring, later.run, () => true);
  settledOnce(world, paid);
  later.store.close();
});

test("refused orders are spaced out and ask for the fee again", async () => {
  const world = healthy();
  const life = boot(world, folder(), true, demo);
  const posts = () => world.near.requests.filter(({ live }) => live).length;
  const previews = () => world.near.requests.filter(({ body, live }) => body && !live).length;
  await step(life.wiring, life.run); // the first order leaves at once
  assert.equal(posts(), 1);
  await until(world, life, () => world.chain.debt < 10n * WAD && !life.run.watcher.pending());
  assert.equal(previews(), 2); // one served the whole rescue. The next followed at once, because the payout counts at NEAR

  const refused = healthy();
  const other = boot(refused, folder(), true, demo);
  const orders = () => refused.near.requests.filter(({ live }) => live).length;
  refused.near.fault = () => ({ status: 409, code: "policy_denied" });
  const begun = refused.time;
  await until(refused, other, () => refused.time - begun > 200_000);
  assert.equal(orders(), 7); // 3, 6, 12, 24, 48 and 96 seconds apart, and never more than 120
  refused.near.fault = undefined;
  refused.near.fee = 5n * WAD / 100n; // five times the fee that was known
  await until(refused, other, () => refused.chain.debt < 10n * WAD);
  assert.equal(refused.near.operations.length, 1); // with the old fee, NEAR would have recorded a refusal first
  assert.equal(other.run.patience(), 0);
  life.store.close();
  other.store.close();
});

// --- The owner's limits ---

const usd = (amount: number) => BigInt(Math.round(amount * 1e6)) * WAD / 1_000_000n;
const standard = parsePolicy();
// A loan of `debt` USDT at health 2.65, with NEAR armed as `owner.ts arm` does it, and earlier payouts that count today.
function armed({ debt = 6.93, balance = 7, spent = [] as [number, number][], documented = false } = {}) {
  const world = new World();
  Object.assign(world.chain, { debt: usd(debt), weighted: usd(debt * 2.65) });
  const cap = { [USDT]: usd(5.1).toString() };
  Object.assign(world.near.policy, { limits: { per_transaction: cap, daily: cap }, max_actions_per_hour: 2 });
  Object.assign(world.near, { usdt: usd(balance), fee: usd(0.02), documented });
  for (const [ceiling, hours] of spent) {
    const at = world.time - hours * 3_600_000;
    const body = JSON.stringify({ asset: USDT, amount_out: "1", max_amount_in: String(usd(ceiling)) });
    const id = "op_" + String(world.near.operations.length).padStart(43, "9");
    world.near.operations.push({
      ...{ id, key: id, kind: "withdraw", grant: "x" },
      body,
      status: "SUCCESS",
      at,
      due: at,
    });
  }
  void world.sleep(4500);
  return world;
}
const fall = (world: World, health: number) => {
  world.chain.weighted = world.chain.debt * usd(health) / WAD;
  return world.sleep(4500);
};
// What the rule wants for the loan as it is now.
const wanted = ({ chain: { weighted, debt } }: World) => sizeRescue(weighted, debt, debt, 125n);
const asks = (world: World, live: boolean) =>
  world.near.requests.filter((r) => r.body?.asset && r.live === live);
const ordered = (world: World) =>
  asks(world, true).map((
    { body },
  ) => [BigInt(body!.amount_out as string), BigInt(body!.max_amount_in as string)]);

test("a reserve above the owner's limits protects like any other, however NEAR answers a preview", async () => {
  for (const documented of [false, true]) {
    for (const balance of [1.3, 4.9, 5.1, 7, 9.9, 200]) {
      const world = armed({ balance, documented });
      const name = `${balance} USDT, ${documented ? "warnings" : "refusals"}`;
      assert.deepEqual(
        (await check(wire(world, standard, null).wiring, standard)).filter(({ ok }) => !ok),
        [],
        name,
      );
      world.near.requests = [];
      const life = boot(world, folder(), true, standard);
      for (let i = 0; i < 20; i++) await world.sleep(await step(life.wiring, life.run));
      const [calm, ...more] = asks(world, false);
      // One question in calm times. It covers every order up to health 1.00, and not the whole balance.
      assert.equal(more.length, 0, name);
      const most = (usd(6.93) - usd(6.93) * 9440n / 12_500n + usd(0.05)) * 102n / 100n;
      assert.equal(BigInt(calm.body!.max_amount_in as string), balance === 1.3 ? usd(1.3) : most, name);
      await fall(world, 1.1);
      const want = wanted(world);
      await until(world, life, () => world.chain.debt < usd(6.93));
      assert.deepEqual(ordered(world), [[want, (want + usd(0.02)) * 101n / 100n]], name);
      settledOnce(world, want, name);
      life.store.close();
    }
  }
});

test("a fall that needs more than the day still allows gets that, then nothing, and all of it a day later", async () => {
  for (const documented of [false, true]) {
    // 3.14 of the 5.1 USDT are used. This loan wants 2.09 with its ceiling.
    const world = armed({ debt: 10, balance: 9.9, spent: [[3.14, 4]], documented });
    world.near.zec = 30_000_000n;
    world.near.policy.actions = ["swap", "withdraw"];
    const life = boot(world, folder(), true, standard);
    const go = async (minutes: number) => {
      for (let i = 0; i < minutes; i++) {
        await world.sleep(await step(life.wiring, life.run).catch(() => 1000));
        await world.sleep(60_000);
      }
    };
    await go(3);
    await fall(world, 1.05);
    const want = wanted(world);
    await until(world, life, () => world.chain.debt < usd(10));
    const [[amount, ceiling]] = ordered(world);
    assert.ok(amount < want && ceiling <= usd(1.96) && ceiling > usd(1.96 - 0.11), String(ceiling));
    assert.equal(world.chain.debt, usd(10) - amount);

    // The next fall on the same day: NEAR has nothing left, says so, and gets no order that it would turn down.
    await fall(world, 1.05);
    const [before, start] = [asks(world, false).length, world.time];
    await go(19 * 60);
    assert.equal(ordered(world).length, 1);
    const last = life.events.findLast(({ event }) => event === "preview refused")!;
    assert.deepEqual([last.passes, last.reason], ["0", [
      documented ? "policy_limit_exceeded" : "policy_denied",
    ]]);
    assert.equal(world.near.sent("swap").length, 0); // the reserve is held back and not empty, so no ZEC is sold for it
    assert.equal(life.run.watcher.saved.state, "READY");
    // These questions leave room in the wallet's 1,000 operations a day.
    const daily = (asks(world, false).length - before) * 86_400_000 / (world.time - start);
    assert.ok(daily > 200 && daily < 600, String(daily));
    // A day after the end of the first payout its share is free again, and the watcher finds that by itself.
    await go(70);
    assert.equal(ordered(world).length, 2);
    const freed = world.near.operations[0].due + 86_400_000;
    const { at } = world.near.sent("withdraw").at(-1)!;
    assert.ok(at >= freed && at < freed + 7 * 60_000, String(at - freed));
    assert.ok(world.near.operations.every(({ error }) => !error));
    assert.ok(!life.events.some(({ event }) => event === "refused"));
    life.store.close();
  }
});

test("whatever the limits, the reserve and the loan are, an order takes what the rule wants or what NEAR still lets out", async () => {
  let seed = 5;
  const random = (below: number) => (seed = seed * 48_271 % 2_147_483_647) % below;
  const seen = { full: 0, part: 0, none: 0, small: 0, orders: 0, most: 0 };
  for (let round = 0; round < 400; round++) {
    const debt = [1.2, 6.93, 40, 3000][random(4)] * (1 + random(100) / 100);
    const world = armed({ debt, balance: debt * random(120) / 100, documented: random(2) === 0 });
    const { near } = world;
    const cap = (part: number) => ({ [USDT]: String(usd(debt * part / 100)) });
    near.policy.limits = {
      per_transaction: cap(1 + random(60)),
      hourly: cap(1 + random(90)),
      daily: cap(1 + random(90)),
    };
    near.fee = usd([0.01, 0.02, 0.09][random(3)]);
    near.minimum = usd([0, 0.05, 0.3][random(3)]);
    const { per_transaction, hourly, daily } = near.policy.limits as Record<string, Record<string, string>>;
    const free = [per_transaction, hourly, daily].map((c) => BigInt(c[USDT])).reduce((a, b) => a < b ? a : b);
    const room = free < near.usdt ? free : near.usdt;
    const life = boot(world, folder(), true, standard);
    if (random(2) === 0) await step(life.wiring, life.run); // calm before the fall, or a start in the middle of it
    await fall(world, 0.8 + random(34) / 100);
    const want = wanted(world);
    const [loan, balance] = [await life.wiring.chain.loan(), near.usdt];
    const { able, available, need } = await life.wiring.budget(loan, balance);
    await step(life.wiring, life.run);
    const name = `round ${round}: ${able}, debt ${debt}, room ${room}, want ${want}`;
    const previews = asks(world, false).length;
    seen.most = Math.max(seen.most, previews);
    assert.ok(near.operations.every(({ error }) => !error) && asks(world, true).length <= 1, name);
    assert.ok(available <= room, name);
    assert.equal(need, able === "none" && need === 0n ? 0n : want, name);
    // What could be ordered at all, to within 1% of the debt, for which no further question is asked, and with its headroom.
    // As long as NEAR has not named its fee, 5 cents are kept for it.
    const fee = near.fee > usd(0.05) ? near.fee : usd(0.05);
    const possible = room * 100n / 103n - fee - usd(debt) / 100n;
    const [order] = ordered(world);
    if (order) {
      seen.orders++;
      assert.ok(order[1] <= room && order[0] <= want && order[0] >= near.minimum, name);
      assert.ok(order[0] === want || order[0] >= possible, `${name}, ordered ${order[0]}`);
      // A fee above the guess costs the first answer a little, and the second look has it right.
      if (near.fee < fee) assert.equal(able, order[0] === want ? "full" : "part", name);
    } else {
      // For a loan whose payout at the trigger is below the route's minimum, the reserve counts as empty.
      const small = sizeRescue(usd(debt) * 115n / 100n, usd(debt), usd(debt), 125n) < near.minimum;
      assert.ok(possible < usd(debt) / 100n || possible < 2n * near.minimum || small, name);
      assert.equal(able, "none", name);
      if (small) seen.small++;
    }
    seen[able]++;
    life.store.close();
  }
  assert.ok(Object.values(seen).every((count) => count > 10) && seen.most <= 14, JSON.stringify(seen));
});

test("without an answer to its preview the watcher still orders in a fall, and the check says that it cannot promise to", async () => {
  const lost = () => Promise.reject(new TypeError("fetch failed"));
  const says = (status: number, body: unknown) => () => Promise.resolve(Response.json(body, { status }));
  const failed = (code: string) => ({ errors: [{ code }] });
  const cases: [() => Promise<Response>, RegExp][] = [
    [lost, /NEAR did not answer/],
    [says(500, failed("internal_error")), /internal_error/],
    [says(409, failed("a_code_of_next_year")), /a_code_of_next_year/],
    [says(409, failed("route_unavailable")), /route_unavailable/],
    [says(200, { dry: true, quote: {} }), /invalid amount/],
    [says(200, "<html>"), /HTTP 200/],
  ];
  for (const [answer, reason] of cases) {
    const world = armed();
    const { http } = world.near;
    world.near.http = (input, init) =>
      init?.body && JSON.parse(String(init.body)).dry ? answer() : http(input, init);
    const line = (await check(wire(world, standard, null).wiring, standard))[4];
    assert.deepEqual([line.ok, reason.test(line.detail)], [false, true], line.detail);
    assert.match(line.detail, /^the protection cannot order now \(/);
    const life = boot(world, folder(), true, standard);
    await step(life.wiring, life.run);
    await fall(world, 1.1);
    const want = wanted(world);
    await until(world, life, () => world.chain.debt < usd(6.93));
    assert.deepEqual(ordered(world), [[want, (want + usd(0.05)) * 101n / 100n]], String(reason));
    life.store.close();
  }
  // A yes counts until the next question. If that gets no answer, nobody can promise a rescue until one does.
  for (const [answer, minutes] of [[lost, 0.5], [says(409, failed("wallet_frozen")), 5]] as const) {
    const world = armed();
    const { http } = world.near;
    const { wiring } = wire(world, standard);
    const able = async () => (await wiring.budget(await wiring.chain.loan(), world.near.usdt)).able;
    assert.equal(await able(), "full");
    world.near.http = (input, init) => init?.body ? answer() : http(input, init);
    await world.sleep(599_000);
    assert.equal(await able(), "full");
    await world.sleep(2000);
    assert.equal(await able(), "none");
    world.near.http = http;
    await world.sleep(minutes * 60_000 - 1000);
    assert.equal(await able(), "none");
    await world.sleep(2000);
    assert.equal(await able(), "full");
  }
});

test("after a large payout the account is still ready, and asking what is left of its day costs little", async () => {
  for (const documented of [false, true]) {
    const world = armed({ spent: [[3.1416, 4], [0.1, 5]], documented }); // 1.86 of the 5.1 USDT are left, and 7 are there
    const lines = await check(wire(world, standard, null).wiring, standard);
    assert.deepEqual(lines.filter(({ ok }) => !ok), []);
    assert.match(lines[4].detail, /^0\.9114 USDT, fee 0\.0200 USDT, at most 0\.9407 USDT of 7\.0000 USDT$/);
    // With less than the rule wants at its trigger, NEAR is asked up to nine times, and then not for twenty minutes.
    const late = armed({ spent: [[4.6, 4]], documented });
    const { wiring } = wire(late, standard);
    const loan = await wiring.chain.loan();
    for (let minute = 0; minute < 1200; minute++) {
      const { able, available } = await wiring.budget(loan, late.near.usdt);
      assert.ok(able === "part" && available <= usd(0.5) && available > usd(0.42), `${able}, ${available}`);
      late.time += 60_000;
    }
    assert.ok(asks(late, false).length <= 60 * 9, String(asks(late, false).length));
  }
});

test("a no that NEAR has given stands while it is silent afterwards", async () => {
  for (const [spent, able] of [[4.6, "part"], [5.09, "none"]] as const) {
    const world = armed({ spent: [[spent, 1]] });
    const { wiring } = wire(world, standard);
    const ask = async () => await wiring.budget(await wiring.chain.loan(), world.near.usdt);
    const first = await ask();
    assert.equal(first.able, able);
    const { http } = world.near;
    world.near.http = (input, init) => init?.body ? Promise.reject(new TypeError("x")) : http(input, init);
    for (let i = 0; i < 3; i++) {
      await world.sleep(21 * 60_000);
      const { able, available } = await ask();
      assert.deepEqual([able, available], [first.able, first.available]);
    }
  }
});

test("NEAR falls silent in the middle of the questions: what it has agreed to so far is ordered, and no more", async () => {
  for (const [answers, passes] of [[1, 0], [3, 1.02]] as const) {
    const world = armed({ debt: 10, spent: [[3.14, 4]] });
    const { http } = world.near;
    let heard = 0;
    world.near.http = (input, init) =>
      init?.body && JSON.parse(String(init.body)).dry && ++heard > answers
        ? Promise.reject(new TypeError("fetch failed"))
        : http(input, init);
    const life = boot(world, folder(), true, standard);
    await fall(world, 1.05);
    await step(life.wiring, life.run);
    assert.equal(ordered(world).length, passes > 0 ? 1 : 0);
    if (passes > 0) assert.ok(ordered(world)[0][1] <= usd(1.96) && ordered(world)[0][1] > usd(passes));
    world.near.http = http;
    await until(world, life, () => world.chain.debt < usd(9));
    assert.ok(world.near.operations.every(({ error }) => !error));
    life.store.close();
  }
});

// The day is partly used, so that NEAR says no to the most that this loan can want, and yes to all that it wants now.
const partly = () => armed({ debt: 10, spent: [[2.9, 4]] });
// From the `nth` question of each look on, NEAR gives this answer.
function spoil(world: World, nth: number, answer: () => Promise<Response>) {
  const { http } = world.near;
  let [asked, last] = [0, 0];
  world.near.http = (input, init) => {
    if (!init?.body || !JSON.parse(String(init.body)).dry) return http(input, init);
    asked = world.time === last ? asked + 1 : 1;
    last = world.time;
    return asked < nth ? http(input, init) : answer();
  };
}

test("after a no to the most, an unclear word about less ends in an order that is worth its place in the hour", async () => {
  const lost = () => Promise.reject(new TypeError("fetch failed"));
  const says = (code: string) => () =>
    Promise.resolve(Response.json({ errors: [{ code }] }, { status: 409 }));
  const cases: [string, number, () => Promise<Response>, number, number][] = [
    ["an answer that says nothing about the order", 2, says("route_unavailable"), 0, 5],
    ["too many questions at once", 3, says("provider_rate_limited"), 0, 5],
    ["silence", 2, lost, 85, 110], // NEAR may not hear the order either, so this has to come three times
    ["silence after a yes to a few cents", 3, lost, 85, 110],
    ["silence after a yes to more than half", 4, lost, 0, 5],
  ];
  for (const [name, nth, answer, from, to] of cases) {
    const world = partly();
    spoil(world, nth, answer);
    const life = boot(world, folder(), true, standard);
    await fall(world, 1.05);
    const begun = world.time;
    await until(world, life, () => ordered(world).length === 1);
    const waited = (world.time - begun) / 1000;
    assert.ok(waited >= from && waited <= to, `${name}: ${waited} s`);
    await until(world, life, () => world.chain.debt < usd(10));
    const [[amount, ceiling]] = ordered(world);
    assert.ok(amount > usd(1.1) && ceiling <= usd(2.2), `${name}: ${amount}`);
    assert.ok(world.near.operations.every(({ error }) => !error), name);
    life.store.close();
  }
});

test("NEAR's word stays its word, a guess stays a guess, and a day without answers leaves the wallet its orders", async () => {
  const lost = () => Promise.reject(new TypeError("fetch failed"));
  const world = partly();
  spoil(world, 2, lost);
  const { wiring } = wire(world, standard);
  const loan = await wiring.chain.loan();
  const seen = new Set<string>();
  for (let i = 0; i < 6840; i++) { // 19 hours, and after 20 the day's first payout is free again
    const { able, available, payout } = await wiring.budget(loan, world.near.usdt);
    seen.add(`${able} ${available > 0n} ${payout > 0n}`);
    if (i === 0) assert.equal(available, 0n); // a lost answer holds the order back for half a minute
    world.time += 10_000;
  }
  assert.deepEqual([...seen], ["none false false", "none true true"]); // ordered as a test, and promised to nobody
  const daily = asks(world, false).length * 24 / 19;
  assert.ok(daily > 200 && daily < 620, String(daily));
  // NEAR falls silent altogether. A guess does not become a promise by that.
  spoil(world, 1, lost);
  world.time += 300_000;
  assert.equal((await wiring.budget(loan, world.near.usdt)).able, "none");

  // What it has agreed to before it falls silent is a promise, for as much as that is.
  const other = partly();
  const real = other.near.http;
  const { wiring: second } = wire(other, standard);
  const ask = async (minutes: number) => {
    other.time += minutes * 60_000;
    const { able, available } = await second.budget(loan, other.near.usdt);
    return [able, available > 0n];
  };
  spoil(other, 4, lost);
  assert.notEqual((await ask(0))[0], "none");
  // After an answer to everything the count starts again: two lost ones hold the order back, and the third does not.
  other.near.http = real;
  assert.deepEqual(await ask(5), ["full", true]);
  spoil(other, 2, lost);
  const [held, tested] = [["none", false], ["none", true]];
  assert.deepEqual([await ask(21), await ask(1), await ask(2)], [held, held, tested]);
});

test("a price that rises with every question ends the questions, and a normal one brings the protection back", async () => {
  const world = armed();
  const { wiring } = wire(world, standard);
  const { http } = world.near;
  let [asked, price] = [0, 2];
  world.near.http = (input, init) => {
    if (init?.body) {
      if (++asked > 50) throw new TypeError("this would go on");
      world.near.fee = usd(price += 0.05);
    }
    return http(input, init);
  };
  const able = async () => (await wiring.budget(await wiring.chain.loan(), world.near.usdt)).able;
  assert.deepEqual([await able(), asked], ["none", 3]);
  world.near.http = http;
  world.near.fee = usd(0.02);
  await world.sleep(601_000);
  assert.equal(await able(), "full");
});

test("slow answers and a loan that sinks on hold an order up for one look at most", async () => {
  // Seven questions of four seconds each make the reading too old. The next look has the answers already.
  const world = armed({ debt: 10, spent: [[3.14, 4]] });
  const slow = (pause: number, then: typeof fetch): typeof fetch => async (input, init) => {
    if (init?.body && JSON.parse(String(init.body)).dry) await world.sleep(pause);
    return await then(input, init);
  };
  world.near.http = slow(4000, world.near.http);
  const life = boot(world, folder(), true, standard);
  await fall(world, 1.05);
  const begun = world.time;
  await until(world, life, () => ordered(world).length === 1);
  assert.ok(world.time - begun < 45_000, String(world.time - begun));
  life.store.close();

  // Each preview hangs for half a minute, and BNB falls by 3% in that time. The rule wants more with every look.
  const sinking = armed();
  const other = boot(sinking, folder(), true, standard);
  await step(other.wiring, other.run);
  sinking.near.http = ((real) => async (input, init) => {
    if (!init?.body || !JSON.parse(String(init.body)).dry) return await real(input, init);
    sinking.chain.weighted = sinking.chain.weighted * 97n / 100n;
    await sinking.sleep(30_000);
    throw new TypeError("timed out");
  })(sinking.near.http);
  await fall(sinking, 0.98);
  const fell = sinking.time;
  await until(sinking, other, () => ordered(sinking).length === 1);
  assert.ok(sinking.time - fell < 45_000, String(sinking.time - fell));
  other.store.close();
});

test("more debt or a refill is asked about at once, and a clock that was wrong keeps no answer alive", async () => {
  const world = armed({ balance: 0.5 });
  const { wiring } = wire(world, standard);
  const now = async () => {
    await world.sleep(3000);
    const { able, need, payout } = await wiring.budget(await wiring.chain.loan(), world.near.usdt);
    return [able, need > payout, asks(world, false).length];
  };
  assert.deepEqual(await now(), ["part", true, 1]); // the reserve is too small, and NEAR has nothing against it
  world.near.usdt = usd(4.5);
  assert.deepEqual(await now(), ["full", false, 2]);
  world.chain.debt *= 2n;
  world.chain.weighted *= 2n;
  assert.deepEqual(await now(), ["full", false, 3]);
  world.chain.debt += usd(0.001); // the interest of some days
  assert.deepEqual(await now(), ["full", false, 3]);
  // An answer from a clock an hour ahead.
  world.time += 3_600_000;
  assert.deepEqual(await now(), ["full", false, 4]);
  world.time -= 3_600_000;
  world.chain.blocks.length = 0;
  world.chain.mine(world.time);
  await world.sleep(4500);
  assert.deepEqual(await now(), ["full", false, 5]);
  // A new run asks again, because another wiring may have paid something in between.
  const store = new Store(folder(), BOX, "warm", { create: true, sync: false });
  wiring.start(store);
  assert.deepEqual([await now(), await now()], [["full", false, 6], ["full", false, 6]]);
  store.close();
});

test("an empty reserve without ZEC keeps the watcher looking, so late money still pays", async () => {
  const world = calm(0n);
  const life = boot(world, folder(), true, parsePolicy());
  world.chain.weighted = 1190n * WAD;
  for (let i = 0; i < 5; i++) await world.sleep(await step(life.wiring, life.run));
  assert.equal(life.run.watcher.saved.state, "READY");
  assert.equal(world.near.operations.length, 0);
  world.near.usdt = 200n * WAD;
  world.chain.weighted = 1090n * WAD;
  await until(world, life, () => world.chain.debt < 1000n * WAD);
  settledOnce(world, 1000n * WAD - 1090n * WAD * 9440n / 12_500n);
  life.store.close();
});

test("a reserve in ZEC is swapped at 1.20 and pays below 1.15", async () => {
  const world = calm(0n);
  world.near.zec = 30_000_000n; // worth 240
  world.near.policy.actions = ["swap", "withdraw"];
  world.near.policy.assets = [ZEC];
  const life = boot(world, folder(), true, parsePolicy());
  await world.sleep(await step(life.wiring, life.run));
  assert.equal(world.near.operations.length, 0);
  world.chain.weighted = 1190n * WAD;
  await until(world, life, () => world.near.usdt > 0n && !life.run.watcher.pending());
  assert.equal(world.near.sent("swap").length, 1);
  assert.equal(world.near.sent("withdraw").length, 0);
  world.chain.weighted = 1090n * WAD;
  await until(world, life, () => world.chain.debt < 1000n * WAD);
  settledOnce(world, 1000n * WAD - 1090n * WAD * 9440n / 12_500n);
  life.store.close();
});

test("a payout below the least that the route takes is never ordered", async () => {
  const world = healthy();
  world.near.minimum = 5n * WAD;
  const life = boot(world, folder(), true, demo);
  for (let i = 0; i < 20; i++) await world.sleep(await step(life.wiring, life.run));
  assert.equal(world.near.operations.length, 0);
  assert.equal(world.near.requests.filter(({ body }) => body?.asset).length, 1); // a single preview
  life.store.close();
});

test("one node that shows no debt neither stops a rescue nor empties the reserve", async () => {
  const world = calm();
  world.chain.weighted = 1010n * WAD;
  const blind = (method: string, real: unknown) => method === "eth_call" ? "0x" + "0".repeat(192) : real;
  world.views[1].edit = blind;
  const life = boot(world, folder(), true, parsePolicy());
  await world.sleep(450);
  await until(world, life, () => world.near.operations.length > 0);
  assert.equal(world.near.sent("withdraw").length, 1);
  life.store.close();
});

test("a stop waits for the open order, and takes no new one", async () => {
  const world = healthy();
  const life = boot(world, folder(), true, demo);
  await step(life.wiring, life.run);
  assert.equal(life.run.watcher.saved.state, "PAYING");
  world.chain.weighted = 11n * WAD; // so low that the loan asks for a second payout after the first
  await follow(life.wiring, life.run, () => true);
  assert.equal(life.run.watcher.saved.state, "READY");
  settledOnce(world, paid);
  assert.equal(world.near.operations.length, 1);
  await until(world, life, () => world.near.operations.length === 2); // without a stop it does
  life.store.close();
});

test("settings are complete or refused, and no message quotes one", () => {
  const { config } = healthy();
  assert.deepEqual(settings({ ...config, OTHER: "x" }), config);
  assert.throws(() => settings({ ...config, BORROWER: " ", BNB_RPC_2: undefined }), /: BNB_RPC_2, BORROWER$/);
  assert.throws(
    () => settings({ ...config, NEAR_AGENT_ID: "agent-7" }),
    (e) => !String(e).includes("agent-7"),
  );
  assert.throws(() => settings({ ...config, BNB_RPC_2: "https://one.example/other" }), /Two different nodes/);
  assert.throws(() => settings({ ...config, BNB_RPC_2: "http://two.example" }), /https/);
  const leaky = { ...config, WATCHER_GRANT_KEY: "secret-text" };
  assert.throws(() => wire(healthy(), demo, BOX, leaky), (e) => !String(e).includes("secret"));

  assert.deepEqual(parsePolicy(), { prepare: 120n, pay: 115n, target: 125n });
  assert.deepEqual(demo, { prepare: 190n, pay: 185n, target: 250n });
  for (const text of ["190,185", "1.9,1.85,2.5", "190,185,250,1", "a"]) {
    assert.throws(() => parsePolicy(text));
  }
});

test("the log says a thing once, and says it again only when it changes", () => {
  const lines: string[] = [];
  const log = logger((line) => lines.push(line), () => 0);
  for (const reason of ["a", "a", "b", "b", "a"]) {
    log("hold", { reason });
    log("alive", { amount: 5n });
  }
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    { at: "1970-01-01T00:00:00.000Z", event: "hold", reason: "a" },
    { at: "1970-01-01T00:00:00.000Z", event: "alive", amount: "5" },
    { at: "1970-01-01T00:00:00.000Z", event: "hold", reason: "b" },
    { at: "1970-01-01T00:00:00.000Z", event: "hold", reason: "a" },
  ]);
});
