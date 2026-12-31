// Counts the losses of 4 and 5 December 2026 again, from Venus's own public API, and asks public BNB Chain nodes about the
// largest gap between payouts of NEAR's bridge that night. It needs no key.
//
//   node web/recount.mjs
//
// It prints counts and sums, and no address. Exit 1 if an answer contradicts evidence/december.js, 2 if one did not come.
import process from "node:process";
import { fileURLToPath } from "node:url";
import "./chain.js";
import "./evidence/december.js";
import "./reserve.js";

const API = "https://api.venus.io/liquidations?chainId=56&limit=500&order=asc";
const [VUSDT, VBTC] = [
  "fd5840cd36d94d7229439859c0112a4185bc0255",
  "882c173bc7ff3b7786ca16dfed3dfffb9ee7847b",
];
const USDT = "0x55d398326f99059ff775485246999027b3197955";
const USDC = "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const LISTS = "https://bsc.api.pocket.network"; // the only free node we found that still lists transfers of that night

// All liquidations between two moments. The API hands them out in pages.
export async function liquidations(from, to, http = fetch) {
  const read = async (page) => {
    const reply = await http(`${API}&fromMs=${from}&toMs=${to}&page=${page}`, {
      redirect: "error",
      signal: AbortSignal.timeout(40_000),
    });
    if (!reply.ok) throw Error("Venus's API: HTTP " + reply.status);
    return await reply.json();
  };
  const first = await read(1);
  const events = [...first.events];
  for (let page = 2; events.length < Number(first.count); page++) {
    const { events: more } = await read(page);
    if (more.length === 0) break;
    events.push(...more);
  }
  const distinct = new Map(events.map((e) => [`${e.txHash}:${e.logIndex}`, e]));
  if (distinct.size !== Number(first.count)) throw Error("Venus's API did not hand out every liquidation");
  return [...distinct.values()].filter(({ blockTimestamp }) =>
    Date.parse(blockTimestamp) >= from && Date.parse(blockTimestamp) < to
  );
}

// What the borrowers lost: the collateral that was taken, less the debt that was repaid for it. In whole cents.
export function losses(events, floor) {
  const lost = new Map();
  let [repaid, bitcoin] = [0, 0];
  for (const e of events) {
    const paid = Number(e.repayAmountUsdCents);
    const taken = Number(e.collateralSeizedUsdCents);
    lost.set(e.borrowerAddress, (lost.get(e.borrowerAddress) ?? 0) + taken - paid);
    repaid += paid;
    if (e.debtMarketAddress === VUSDT && e.collateralMarketAddress === VBTC) bitcoin += paid;
  }
  const large = [...lost.values()].filter((cents) => cents >= floor * 100);
  return {
    liquidations: events.length,
    everybody: lost.size,
    borrowers: large.length,
    lost: large.reduce((sum, cents) => sum + cents, 0) / 100,
    bitcoin: repaid === 0 ? 0 : bitcoin / repaid,
  };
}

// The accounts that lost this much between two moments, each with the time and the block of its first liquidation there.
export function victims(events, from, to, floor) {
  const accounts = new Map();
  for (const e of events) {
    const time = Date.parse(e.blockTimestamp);
    if (time < from || time >= to) continue;
    const seen = accounts.get(e.borrowerAddress) ?? { cents: 0, first: Infinity, block: Infinity };
    seen.cents += Number(e.collateralSeizedUsdCents) - Number(e.repayAmountUsdCents);
    if (time < seen.first) [seen.first, seen.block] = [time, Number(e.blockNumber)];
    accounts.set(e.borrowerAddress, seen);
  }
  return new Map(
    [...accounts].filter(([, { cents }]) => cents >= floor * 100).map(([who, seen]) => ["0x" + who, seen]),
  );
}

// How many payouts in USDT and USDC the bridge made in the block before the gap, inside it, and in the block after it.
export async function payouts(ask, [before, after]) {
  const sender = "0x" + globalThis.NightkeelReserve.BRIDGE.slice(2).padStart(64, "0");
  const count = async (from, to) => {
    const [fromBlock, toBlock] = [from, to].map((block) => "0x" + block.toString(16));
    const filter = { fromBlock, toBlock, address: [USDT, USDC], topics: [TRANSFER, sender] };
    return (await ask("eth_getLogs", [filter])).length;
  };
  let during = 0;
  for (let from = before + 1; from < after; from += 450) {
    during += await count(from, Math.min(after - 1, from + 449));
  }
  return [await count(before, before), during, await count(after, after)];
}

// The number of the block at a moment, in seconds. Venus's API gives the block and the time of every liquidation, and between
// two of them the blocks go evenly.
export function blockAt(events) {
  const points = [...new Map(events.map((e) => [Number(e.blockNumber), Date.parse(e.blockTimestamp) / 1000]))]
    .sort((a, b) => a[0] - b[0]);
  return (time) => {
    const next = Math.min(Math.max(points.findIndex(([, at]) => at >= time), 1), points.length - 1);
    const [[a, from], [b, to]] = [points[next - 1], points[next]];
    return to > from ? Math.round(a + (time - from) * (b - a) / (to - from)) : a;
  };
}

// Free nodes refuse now and then, so every question is asked several times, with a longer rest after each refusal.
const patient = (ask, wait = 1200, times = 8) => async (method, params) => {
  for (let attempt = 1;; attempt++) {
    try {
      return await ask(method, params);
    } catch (error) {
      if (attempt === times) throw error;
      await new Promise((ready) => setTimeout(ready, wait * Math.min(attempt, 16)));
    }
  }
};

async function main() {
  const { from, hours, floor, borrowers, lost, gap } = globalThis.NightkeelDecember;
  const { NODES, connect } = globalThis.NightkeelChain;
  const start = Date.parse(from);
  const usd = (value) => Math.round(value).toLocaleString("en-US") + " USD";
  let [wrong, silent] = [0, 0];
  // A source answers with lines of [is it as we say, text]. One that stays silent gets a line too.
  const answered = (who, question) =>
    question().catch((error) => [["?", `${who} did not answer: ${error.message}`]]);
  const print = ([ok, text]) => {
    if (ok === false) wrong++;
    if (ok === "?") silent++;
    const sign = ok === undefined ? "" : ok === "?" ? "?" : ok ? "ok" : "WRONG";
    console.log(`  ${sign.padEnd(5)}  ${text}`);
  };

  console.log(`Venus's API, ${from} and ${hours} hours after it`);
  const losing = await answered("Venus's API", async () => {
    const found = losses(await liquidations(start, start + hours * 3_600_000), floor);
    const all = `${found.liquidations} liquidations of ${found.everybody} borrowers`;
    const share = Math.round(found.bitcoin * 100);
    return [
      [
        found.borrowers === borrowers,
        `${found.borrowers} borrowers lost ${usd(floor)} or more each (${all})`,
      ],
      [Math.floor(found.lost / 10_000) * 10_000 === lost, `${usd(found.lost)} together`],
      [undefined, `${share}% of the debt that was repaid was USDT owed against bitcoin`],
    ];
  });
  losing.forEach(print);

  console.log(`NEAR's bridge on BNB Chain, blocks ${gap.blocks.join(" to ")}`);
  const both = NODES.map((url) => {
    const { host } = new URL(url);
    return answered(host, async () => {
      const ask = patient(connect(url));
      const times = await Promise.all(gap.blocks.map(async (block) => {
        const { timestamp } = await ask("eth_getBlockByNumber", ["0x" + block.toString(16), false]);
        return new Date(Number(timestamp) * 1000).toISOString().replace(".000", "");
      }));
      return [[times.join() === [gap.from, gap.to].join(), `${times.join(" to ")}, says ${host}`]];
    });
  });
  const transfers = answered(new URL(LISTS).host, async () => {
    const [before, during, after] = await payouts(patient(connect(LISTS)), gap.blocks);
    const text =
      `${during} payouts in USDT or USDC between these two blocks, and at least one in each of them`;
    return [[before > 0 && during === 0 && after > 0, text]];
  });
  (await Promise.all([...both, transfers])).flat().forEach(print);

  console.log(
    wrong > 0
      ? "This is not what evidence/december.js says."
      : silent > 0
      ? "Nothing contradicts evidence/december.js, but not every answer came. Try again in a minute."
      : "All of it matches evidence/december.js.",
  );
  return wrong > 0 ? 1 : silent > 0 ? 2 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
