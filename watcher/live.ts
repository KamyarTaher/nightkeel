// The watcher on a real loan. By default it only checks: it reads, asks for previews and sends nothing.
//
//   node watcher/live.ts [--policy PREPARE,PAY,TARGET]                check everything
//   node watcher/live.ts --live BOX --create --orders N [--policy …]   the first start: follow the loan, pay, settle
//   node watcher/live.ts --live BOX [--orders N] [--policy …]          every later start
//   node watcher/live.ts --release KEY                                 close an order that NEAR itself calls unpaid
//
// BOX is the address that the check prints. Typing it is the approval, and any other address stops the start.
// N is how many payouts may ever be ordered. It is kept on disk, so a restart does not count from zero, and only a larger
// number typed here changes it. When the last one is settled, the program ends. The three figures are health in percent.
// The settings come from the environment. INTEGRATION.md lists them. The output names the loan, so keep it private.
//
// Ctrl-C ends the watcher once no order is open. A second one ends it at once, and the next start goes on from there.
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  address,
  bnbChain,
  boxAddress,
  type Build,
  builds,
  castSigner,
  checkFactory,
  factoryCode,
  node,
  type Rpc,
  type Signer,
} from "./bnb.ts";
import { LoanWatcher, type Policy, sizeRescue, type Snapshot, STANDARD } from "./health.ts";
import { grantSigner, type Log, nearAgent } from "./near.ts";
import type { Clock } from "./oneclick.ts";
import { Store } from "./store.ts";
import { advance, type Agent, Refused } from "./worker.ts";

export function parsePolicy(text?: string): Policy {
  if (text === undefined) return STANDARD;
  if (!/^\d{3},\d{3},\d{3}$/.test(text)) throw Error("A policy is three figures, such as 190,185,250");
  const [prepare, pay, target] = text.split(",").map(BigInt);
  return { prepare, pay, target };
}

const names = [
  "NEAR_INTENTS_AGENT_API_KEY",
  "NEAR_AGENT_ID",
  "WATCHER_GRANT_ID",
  "WATCHER_GRANT_KEY", // the private Ed25519 key, as a JWK
  "BNB_RPC_1",
  "BNB_RPC_2",
  "RESCUE_FACTORY",
  "BORROWER",
  "SETTLER_KEYSTORE", // a Foundry keystore that holds money for gas and nothing else
  "SETTLER_PASSWORD_FILE",
  "HOME_WALLET", // where the owner takes the reserve back to. The watcher must not be able to pay it
  "NIGHTKEEL_STATE", // a private folder for the watcher's memory
] as const;
export type Settings = Record<(typeof names)[number], string>;

export function settings(env: Record<string, string | undefined>): Settings {
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length > 0) throw Error("Missing settings: " + missing.join(", "));
  const found = Object.fromEntries(names.map((name) => [name, env[name]!.trim()])) as Settings;
  for (const name of ["NEAR_AGENT_ID", "WATCHER_GRANT_ID"] as const) {
    if (!/^[0-9a-f]{64}$/.test(found[name])) throw Error(name + " has to be 64 hex characters");
  }
  const [first, second] = [found.BNB_RPC_1, found.BNB_RPC_2].map((url) => new URL(url));
  if (first.host === second.host) throw Error("Two different nodes are needed");
  if ([first, second].some((url) => url.protocol !== "https:")) throw Error("Both nodes need https");
  return found;
}
// The parser's own message would quote the key.
function grantKey(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    throw Error("WATCHER_GRANT_KEY has to be a JSON Web Key");
  }
}

// Everything that a test replaces.
export type Outside = {
  http?: typeof fetch; // for NEAR
  nodes: readonly [Rpc, Rpc];
  signer: Signer;
  clock: Clock;
  log: Log;
  build: { factory: Build; box: Build };
};

// The adapters for one loan, and the watcher once it has a store. `approved` is the box that may be paid.
export function connect(config: Settings, outside: Outside, policy: Policy, approved?: string) {
  const { http, nodes, signer, clock, log } = outside;
  const factory = address(config.RESCUE_FACTORY);
  const borrower = address(config.BORROWER);
  const box = boxAddress(factory, borrower, outside.build.box.bytecode.object);
  if (approved !== undefined && address(approved) !== box) throw Error("This is not the box of this loan");

  let watcher: LoanWatcher | undefined;
  const chain = bnbChain({
    nodes,
    factory,
    borrower,
    box,
    signer,
    clock,
    log,
    approved: approved !== undefined,
    since: () => watcher!.saved.block,
  });
  const near = nearAgent({
    agentId: config.NEAR_AGENT_ID,
    apiKey: config.NEAR_INTENTS_AGENT_API_KEY,
    grant: grantSigner(grantKey(config.WATCHER_GRANT_KEY), config.WATCHER_GRANT_ID, () => clock.now()),
    approved: approved !== undefined,
    http,
    log,
  });

  // What the balance can pay for. NEAR's fee and the least its route takes come from a preview. It is kept for ten
  // minutes, because each one counts as one of the wallet's 1,000 custody operations a day.
  let costs: { fee: bigint; minimum: bigint; warnings: string[]; until: number } | undefined;
  async function budget(loan: readonly Snapshot[], balance: bigint) {
    // A node that shows no debt must not make the reserve look useless, so the larger debt counts.
    const debt = loan.reduce((most, { debt }) => debt > most ? debt : most, 0n);
    // The smallest payout the rule can ask for: at its trigger, or all there is.
    const smallest = (fee: bigint) => {
      const net = balance * 100n / 101n - fee;
      return net > 0n ? sizeRescue(debt * policy.pay / 100n, debt, net, policy.target) : 0n;
    };
    const nothing = { available: 0n, fee: 0n, payout: 0n, warnings: [] as string[] };
    if (smallest(0n) === 0n) return nothing;
    if (!costs || clock.now() >= costs.until) {
      const amount = smallest(costs?.fee ?? 0n) || smallest(0n);
      try {
        const answer = await near.preview({ key: "preview", amount, box, ceiling: balance });
        costs = { ...answer, until: clock.now() + 600_000 };
      } catch (error) {
        if (!costs) throw error; // an old fee is better than no rescue
        costs.until = clock.now() + 30_000;
        log("preview failed", { reason: reason(error) });
      }
    }
    const { fee, minimum, warnings } = costs;
    const payout = smallest(fee);
    // Below the route's minimum every order would be refused, so the reserve counts as empty.
    return payout < minimum ? { ...nothing, warnings } : { available: balance, fee, payout, warnings };
  }

  // `orders` can only raise how many payouts this store allows, and only while none of them is open.
  function start(store: Store, orders = 0) {
    if (orders > store.allowed() && store.saved.state !== "READY") {
      throw Error("The last order is still open, so no other is allowed. Start again without --orders");
    }
    store.allowed(orders);
    watcher = new LoanWatcher(box, "warm", store.saved, { persist: store.save, policy });
    const grant = JSON.stringify(config.WATCHER_GRANT_ID);
    let refused = 0; // orders in a row
    const guarded = (send: Agent["swap"]): Agent["swap"] => async (key, body) => {
      // NEAR counts a key per grant. The same order under a new grant would be a second payment.
      if (store.request("grant of " + key, config.WATCHER_GRANT_ID) !== grant) {
        throw Error(
          "This order belongs to an earlier grant. Look it up with --release before anything else is sent",
        );
      }
      try {
        const operation = await send(key, body);
        log("accepted", { key, operation });
        refused = 0;
        return operation;
      } catch (error) {
        if (error instanceof Refused) {
          refused++;
          log("refused", { key, reason: error.message });
          if (costs) costs.until = Math.min(costs.until, clock.now() + 30_000); // the fee may have changed
        }
        throw error;
      }
    };
    const withdraw = guarded(near.withdraw);
    const agent: Agent = {
      ...near,
      swap: guarded(near.swap),
      // Counted on disk, at the last place before the network, whatever the loop above has decided.
      withdraw: async (key, body) => {
        if (!store.claim(key)) throw Error("This run may order no more payouts");
        return await withdraw(key, body);
      },
    };
    // Refused orders use up the wallet's daily operations too, so the pause after them grows, up to two minutes.
    const patience = () => refused === 0 ? 0 : Math.min(120_000, 1500 * 2 ** refused);
    const finished = () => store.ordered() >= store.allowed();
    // How it ended. Only a run whose last order was paid and settled is good.
    const ending = () => {
      const { state } = watcher!.saved;
      const good = state === "READY" && refused === 0;
      const last = refused > 0 ? ", the last one refused" : "";
      return {
        good,
        text: `${store.ordered()} of ${store.allowed()} payouts ordered${last}, state ${state}`,
      };
    };
    return { watcher, store, agent, patience, finished, ending };
  }

  const verify = () => checkFactory(nodes, factory, factoryCode(outside.build.factory));
  const home = address(config.HOME_WALLET);
  return { near, chain, box, home, budget, start, clock, log, verify };
}
export type Wiring = ReturnType<typeof connect>;
export type Run = ReturnType<Wiring["start"]>;

const percent = ({ weighted, debt }: Snapshot) =>
  debt === 0n ? "no debt" : (Number(weighted * 10_000n / debt) / 10_000).toFixed(2);
const usdt = (amount: bigint) => (Number(amount / 10n ** 12n) / 1e6).toFixed(4) + " USDT";
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

// One line per question. Reads and previews only.
export async function check(wiring: Wiring, policy: Policy) {
  const { near, chain, box, home, budget, clock, verify } = wiring;
  const lines: { label: string; ok: boolean; detail: string }[] = [];
  async function ask(label: string, question: () => Promise<{ wrong?: string[]; detail?: string }>) {
    try {
      const { wrong = [], detail = "" } = await question();
      lines.push({ label, ok: wrong.length === 0, detail: [...wrong, detail].filter(Boolean).join("; ") });
    } catch (error) {
      lines.push({ label, ok: false, detail: reason(error) });
    }
  }
  await ask("Factory, the same on both nodes as built here", async () => {
    await verify();
    return { detail: "box " + box };
  });
  await ask("BNB Chain, Venus and the settler", async () => ({ wrong: await chain.problems() }));
  await ask("Loan", async () => {
    const loan = await chain.loan();
    const wrong = loan.some(({ debt }) => debt === 0n) ? ["there is no USDT debt"] : [];
    const [a, b] = loan.map(percent);
    return { wrong, detail: `health ${a} and ${b}, debt ${usdt(loan[0].debt)}, payout at ${policy.pay}%` };
  });
  await ask("NEAR policy and grant", async () => {
    const { wrong, allows } = await near.rules(box, clock.now());
    return { wrong, detail: allows };
  });
  await ask("Dry payout to the box", async () => {
    const [loan, balance] = await Promise.all([chain.loan(), near.usdt()]);
    const { payout, fee, warnings } = await budget(loan, balance);
    if (payout === 0n) {
      return { wrong: warnings.length > 0 ? warnings : ["the balance cannot pay for a rescue"] };
    }
    // The order as the watcher would write it now, or at its trigger if the loan is better than that. NEAR holds the
    // owner's limits against its ceiling.
    const now = loan.map(({ weighted, debt }) => sizeRescue(weighted, debt, balance - fee, policy.target));
    const amount = [payout, ...now].reduce((a, b) => a > b ? a : b);
    const ceiling = (amount + fee) * 101n / 100n;
    const exact = await near.preview({ key: "preview", amount, box, ceiling });
    return {
      wrong: exact.warnings.filter((code) => code !== "high_fee"),
      detail: `${usdt(amount)}, fee ${usdt(exact.fee)}, at most ${usdt(ceiling)} of ${usdt(balance)}`,
    };
  });
  // The same question for the owner's wallet: there is a way back, and the watcher cannot take it.
  await ask("Dry payout to the owner's wallet", async () => {
    const amount = 10n ** 18n;
    const { fee, warnings } = await near.preview({ key: "preview", amount, box: home, ceiling: 2n * amount });
    if (warnings.includes("amount_too_low")) return { wrong: ["NEAR has no route for 1 USDT"] };
    if (!warnings.includes("policy_destination_denied")) return { wrong: ["the watcher could pay it"] };
    return { detail: `the policy refuses it. The route exists and costs ${usdt(fee)}` };
  });
  return lines;
}

// One step: first whatever is open, then a look at the loan. Returns how long to wait, in milliseconds.
export async function step(wiring: Wiring, run: Run, looking = true): Promise<number> {
  const { near, chain, budget, clock, log } = wiring;
  const { watcher, store, agent } = run;
  const proceed = () => advance(watcher, store, agent, chain, near.swapBody);
  await proceed();
  const open = watcher.pending();
  if (open?.kind === "review") {
    log("review", { key: open.order.key, reason: "a person has to look at this order" });
  }
  if (open || !looking || run.finished()) return 1000;

  const [loan, balance] = await Promise.all([chain.loan(), near.usdt()]);
  log("loan", { health: loan.map(percent) });
  const { available, fee } = await budget(loan, balance);
  const now = clock.now();
  const decision = watcher.observe(loan[0], loan[1], now, available, fee);
  // `unix` is what tools/rescue-record.mjs takes as --ordered.
  const unix = Math.floor(now / 1000);
  if (decision.kind === "hold") log("hold", { reason: decision.reason });
  else if (decision.kind === "prepare") log("swap", { key: decision.key, unix });
  else {
    const { key, amount, ceiling } = decision.order;
    log("ordered", { key, amount, ceiling, block: watcher.saved.block, unix });
  }
  if (decision.kind !== "hold") await proceed();
  return 3000;
}

// Runs until it is told to stop, or has settled its last payout, and never while one is on its way. An error leaves
// everything open for the next step.
export async function follow(wiring: Wiring, run: Run, stopping: () => boolean) {
  for (;;) {
    const open = run.watcher.pending();
    if ((stopping() || run.finished()) && (!open || open.kind === "review")) return;
    let pause: number;
    try {
      pause = await step(wiring, run, !stopping());
    } catch (error) {
      wiring.log("error", { reason: reason(error) });
      pause = run.watcher.pending() ? 1000 : 3000;
    }
    await wiring.clock.sleep(Math.max(pause, run.patience()));
  }
}

// Closes an order that paid nothing, so that a person can allow another one. That it paid nothing has to come from NEAR
// itself. Without that the order stays open, nobody can overrule it here, and the error says what to do.
export async function release({ near }: Wiring, { watcher, store }: Run, key: string): Promise<void> {
  const { state, order } = watcher.saved;
  if (order?.key !== key || state === "LANDED") throw Error("No order that waits for NEAR has this key");
  // Its answer may have been lost, although NEAR has the order.
  const operation = store.operation(key) ?? store.operation(key, await near.lookup(key));
  if (operation === undefined) {
    watcher.reconcile(key, "UNCERTAIN"); // so that the next start repeats it, also after a refused repeat
    throw Error(
      "Nothing was released. NEAR shows no operation for this order, and that proves nothing. Start the watcher again, " +
        "without --orders and with the same grant: it repeats the same request, which settles it and cannot pay twice. " +
        "If that grant has ended, this box must not order again",
    );
  }
  const { status, unpaid } = await near.outcome(operation);
  watcher.reconcile(key, status);
  if (!unpaid) {
    const next = watcher.saved.state === "REVIEW"
      ? "It does not say that nothing was paid, so this box must not order again. Compare the reserve with the box"
      : "Start the watcher again, without --orders: it follows this operation";
    throw Error(`Nothing was released. NEAR reports ${status} for ${operation}. ${next}`);
  }
  watcher.release(key);
}

// Writes an event only when it says something new, so a quiet day stays readable.
export function logger(write: (line: string) => void, now: () => number): Log {
  const latest = new Map<string, string>();
  return (event, details = {}) => {
    const text = JSON.stringify(details, (_, v) => typeof v === "bigint" ? v.toString() : v);
    if (latest.get(event) === text) return;
    latest.set(event, text);
    write(JSON.stringify({ at: new Date(now()).toISOString(), event, ...JSON.parse(text) }));
  };
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      live: { type: "string" },
      create: { type: "boolean", default: false },
      orders: { type: "string" },
      policy: { type: "string" },
      release: { type: "string" },
    },
  });
  if (values.orders !== undefined && !/^[1-9]\d?$/.test(values.orders)) throw Error("--orders is 1 to 99");
  if (values.create && values.orders === undefined) throw Error("--create needs --orders");
  const orders = values.orders === undefined ? undefined : Number(values.orders);
  const config = settings(process.env);
  const policy = parsePolicy(values.policy);
  const clock: Clock = { now: Date.now, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) };
  const wiring = connect(
    config,
    {
      nodes: [node(config.BNB_RPC_1), node(config.BNB_RPC_2)],
      signer: await castSigner(config.SETTLER_KEYSTORE, config.SETTLER_PASSWORD_FILE),
      clock,
      log: logger(console.log, clock.now),
      build: builds(),
    },
    policy,
    values.live,
  );

  if (values.release !== undefined) {
    const store = new Store(config.NIGHTKEEL_STATE, wiring.box, "warm");
    await release(wiring, wiring.start(store), values.release);
    store.close();
    console.log("Released. NEAR says that this order paid nothing. Another one needs a larger --orders.");
    return 0;
  }

  // Always before anything can be paid, also on a restart: the box has to be the one that this factory makes.
  if (values.live !== undefined) await wiring.verify();
  if (values.live === undefined || values.create) {
    const lines = await check(wiring, policy);
    for (const { label, ok, detail } of lines) {
      console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${detail || "fine"}`);
    }
    const ready = lines.every(({ ok }) => ok);
    console.log(ready ? "READY" : "NOT READY");
    if (!ready) return 1;
    if (values.live === undefined) return 0;
  }

  const store = new Store(config.NIGHTKEEL_STATE, wiring.box, "warm", { create: values.create });
  let stops = 0;
  process.on("SIGINT", () => {
    if (++stops > 1) process.exit(130);
    console.log("Stopping once no order is open. Press Ctrl-C again to stop now.");
  });
  const run = wiring.start(store, orders);
  await follow(wiring, run, () => stops > 0);
  const { good, text } = run.ending();
  console.log("Ended: " + text);
  store.close();
  return good ? 0 : 3;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main().catch((error) => {
    console.error(reason(error));
    return 2;
  });
}
