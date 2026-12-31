// Builds our model of the real loans of 4 December 2026 again, from public sources and without a key: the accounts from
// Venus's API, their positions at noon and Venus's own oracle prices, minute by minute, from archive nodes of BNB Chain.
//
//   node web/model-loans.mjs
//
// It takes one to two minutes, because it asks 1,801 times for all prices. It prints counts and sums, and no address. The free
// nodes hear which accounts it asks about. These accounts are public at Venus anyway.
// Exit 1 if a figure of evidence/december.js does not come out, 2 if the nodes did not answer.
import process from "node:process";
import { fileURLToPath } from "node:url";
import "./chain.js";
import "./evidence/december.js";
import { blockAt, liquidations, victims } from "./recount.mjs";

export const ARCHIVES = [
  "https://bsc-mainnet.public.blastapi.io",
  "https://bsc-mainnet.gateway.tatum.io",
  "https://bsc.rpc.sentio.xyz",
  "https://api.zan.top/bsc-mainnet",
];
const COMPTROLLER = "0xfd36e2c2a6789db23113685031d7f16329158384";
const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
const VUSDT = "0xfd5840cd36d94d7229439859c0112a4185bc0255";
const MINUTES = 1801; // noon, and each of the 1,800 minutes after it

// --- Many questions in one: tryAggregate(false, (address, bytes)[]) ---

const word = (value) => BigInt(value).toString(16).padStart(64, "0");
export const question = (to, selector, ...args) => ({ to, data: selector + args.map(word).join("") });
export function pack(calls) {
  const tails = calls.map(({ to, data }) => {
    const bytes = data.slice(2);
    return word(to) + word(64) + word(bytes.length / 2) +
      bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
  });
  let offset = 32 * calls.length;
  const heads = tails.map((tail) => {
    const head = word(offset);
    offset += tail.length / 2;
    return head;
  });
  return "0xbce38bd7" + word(0) + word(64) + word(calls.length) + heads.join("") + tails.join("");
}
// The words of each answer, or undefined where the call failed.
export function unpack(answer) {
  const data = answer.slice(2);
  const at = (byte) => BigInt("0x" + data.slice(2 * byte, 2 * byte + 64));
  const base = Number(at(0));
  return Array.from({ length: Number(at(base)) }, (_, i) => {
    const entry = base + 32 + Number(at(base + 32 + 32 * i));
    if (at(entry) === 0n) return undefined;
    const bytes = entry + Number(at(entry + 32));
    return Array.from({ length: Number(at(bytes)) / 32 }, (_, k) => at(bytes + 32 + 32 * k));
  });
}

// Asks the nodes until one of them answers, `abreast` questions at a time for each. A node that refuses rests a little, and
// longer each time, while the others go on. Once no node has answered anything for `patience` milliseconds, it gives up.
export function archive(asks, { abreast = 6, patience = 60_000, rest = 300 } = {}) {
  const idle = Array.from({ length: abreast }, () => asks.map((ask) => ({ ask, refused: 0 }))).flat();
  const waiting = [];
  const take = () =>
    idle.length > 0 ? Promise.resolve(idle.shift()) : new Promise((ready) => waiting.push(ready));
  const give = (line) => waiting.length > 0 ? waiting.shift()(line) : idle.push(line);
  let heard;
  return async (calls, block) => {
    heard ??= Date.now();
    const question = [{ to: MULTICALL, data: pack(calls) }, "0x" + block.toString(16)];
    for (let attempt = 0; attempt < 60; attempt++) {
      const line = await take();
      const answer = await line.ask("eth_call", question).catch(() => undefined);
      if (typeof answer === "string" && answer.length > 66) {
        [line.refused, heard] = [0, Date.now()];
        give(line);
        return unpack(answer);
      }
      line.refused = Math.min(6, line.refused + 1);
      setTimeout(give, rest * 2 ** line.refused, line);
      if (Date.now() - heard > patience) break;
    }
    throw new globalThis.NightkeelChain.Silent("The archive nodes did not answer. Try again later");
  };
}

// --- The model ---

// One loan along all minutes. `positions` holds [market, collateral, debt] in the market's own units, `prices` the oracle's
// answers for each market and minute, `thresholds` the share of each market that counts. `minute` is that of its first
// real liquidation. The need is the largest shortfall, in percent of the debt at noon.
export function follow({ positions, minute }, prices, thresholds) {
  const length = prices.get(positions[0][0]).length;
  const value = (i, part) =>
    positions.reduce((sum, position) => sum + part(position, prices.get(position[0])[i]), 0);
  const health = [];
  let [need, debtAtNoon] = [-Infinity, 0];
  for (let i = 0; i < length; i++) {
    const counted = value(i, ([market, collateral], price) => collateral * price * thresholds.get(market));
    const debt = value(i, ([, , owed], price) => owed * price);
    if (i === 0) debtAtNoon = debt;
    need = Math.max(need, debt - counted);
    health.push(counted / debt);
  }
  const near = health.slice(Math.max(0, minute - 1), minute + 2);
  return { need: need / debtAtNoon * 100, health, fits: near.some((h) => Math.abs(h - 1) <= 0.03) };
}

// From the last minute in which the health falls below the threshold to the first liquidation, in minutes.
export function warning(health, minute, threshold) {
  let start = minute;
  while (start > 0 && health[start - 1] < threshold) start--;
  return minute - start;
}

// The oracle gave no price in some minutes. The last one is carried forward.
export const carried = (row) => {
  let last = 0;
  return row.map((price) => last = price || last);
};

async function main() {
  const { from, hours, floor, bands, usdtLost, warnings } = globalThis.NightkeelDecember;
  const start = Date.parse(from);
  const chain = archive(ARCHIVES.map((url) => globalThis.NightkeelChain.connect(url)));
  const many = async (calls, block) => {
    const parts = Array.from(
      { length: Math.ceil(calls.length / 60) },
      (_, i) => calls.slice(60 * i, 60 * i + 60),
    );
    return (await Promise.all(parts.map((part) => chain(part, block)))).flat();
  };

  console.log("Venus's API: the accounts that lost 1,000 USD or more");
  const around = await liquidations(Date.parse("2026-12-01T00:00:00Z"), Date.parse("2026-12-12T00:00:00Z"));
  const who = [...victims(around, start, start + hours * 3_600_000, floor)];
  const block = blockAt(around);
  const noon = block(start / 1000);

  console.log(`Archive nodes: what these ${who.length} accounts owed and had at noon, in block ${noon}`);
  const owners = who.map(([address]) => address);
  const entered = await many(owners.map((owner) => question(COMPTROLLER, "0xabfceffc", owner)), noon);
  const pairs = owners.flatMap((owner, i) =>
    (entered[i] ?? []).slice(2).map((market) => [owner, "0x" + market.toString(16).padStart(40, "0")])
  );
  const snapshots = await many(pairs.map(([owner, market]) => question(market, "0xc37f68e2", owner)), noon);
  const vai = await many(owners.map((owner) => question(COMPTROLLER, "0x2bc7e29e", owner)), noon);
  const markets = [...new Set(pairs.map(([, market]) => market))].sort();
  const listed = await many(markets.map((market) => question(COMPTROLLER, "0x8e8f294b", market)), noon);
  const thresholds = new Map(markets.map((market, i) => [market, Number(listed[i][3]) / 1e18]));
  const loans = who.map(([, { first, cents }], i) => ({
    cents,
    minute: Math.min(MINUTES - 1, Math.floor((first - start) / 60_000)),
    vai: vai[i][0],
    positions: pairs.flatMap(([owner, market], k) => {
      if (owner !== owners[i] || !snapshots[k]) return [];
      const [, held, owed, rate] = snapshots[k];
      return held + owed === 0n ? [] : [[market, Number(held * rate / 10n ** 18n), Number(owed)]];
    }),
  }));

  console.log(`Archive nodes: Venus's oracle for ${markets.length} markets, ${MINUTES} times`);
  const [[oracle]] = await many([question(COMPTROLLER, "0x7dc0d1d0")], noon);
  const questions = markets.map((market) =>
    question("0x" + oracle.toString(16).padStart(40, "0"), "0xfc57d4df", market)
  );
  let done = 0;
  const rows = await Promise.all(Array.from({ length: MINUTES }, async (_, i) => {
    const answers = await chain(questions, block(start / 1000 + 60 * i));
    if (++done % 300 === 0) console.log(`  ${done}`);
    return answers.map((answer) => answer === undefined ? 0 : Number(answer[0]) / 1e36);
  }));
  const prices = new Map(markets.map((market, j) => [market, carried(rows.map((row) => row[j]))]));

  const paths = loans.map((loan) => ({ ...loan, ...follow(loan, prices, thresholds) })).filter(({ fits }) =>
    fits
  );
  const alone = ({ positions, vai }) =>
    vai === 0n && positions.filter(([, , owed]) => owed > 0).map(([market]) => market).join() === VUSDT;
  let wrong = 0;
  const say = (ok, text) => {
    if (!ok) wrong++;
    console.log(`${ok ? "  ok   " : "  WRONG"}  ${text}`);
  };
  const total = (group) => bands.reduce((sum, band) => sum + band[group], 0);
  const few = paths.filter(alone);
  say(
    paths.length === total("all"),
    `the model is within 3% at the first liquidation of ${paths.length} of ${loans.length} loans`,
  );
  const lost = few.reduce((sum, { cents }) => sum + cents, 0) / 100;
  say(
    few.length === total("usdt") && Math.floor(lost / 10_000) * 10_000 === usdtLost,
    `${few.length} of them owed USDT and nothing else, and lost ${
      Math.round(lost).toLocaleString("en-US")
    } USD together`,
  );
  let [all, usdt] = [0, 0];
  for (const band of bands) {
    [all, usdt] = [all + band.all, usdt + band.usdt];
    const covers = (group) => group.filter(({ need }) => need <= band.upTo).length;
    say(
      covers(paths) === all && covers(few) === usdt,
      `a reserve of ${band.upTo}% of the debt covers ${covers(paths)} of ${paths.length}, and ${
        covers(few)
      } of the ${few.length}`,
    );
  }
  const above = paths.filter(({ health }) => health[0] >= 1.15);
  const [early, now] = [1.1, 1.15].map((t) => Math.min(...above.map((p) => warning(p.health, p.minute, t))));
  say(
    above.length === warnings.loans && early === warnings[110].minutes && now >= warnings[115].minutes,
    `${above.length} loans stood above 1.15 at noon: shortest warning about ${early} minutes at 1.10, over ${
      Math.floor(now / 10) * 10
    } at 1.15`,
  );
  console.log(
    wrong > 0 ? "This is not what evidence/december.js says." : "All of it matches evidence/december.js.",
  );
  return wrong > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main().catch((error) => {
    console.error(error.message);
    process.exit(2); // other questions may still be waiting
  });
}
