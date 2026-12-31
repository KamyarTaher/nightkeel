// Prices the one live drill before anything is funded: its ceiling of 35 USD against today's price of BNB and of gas, as two
// BNB Chain nodes give them. It needs no key and sends nothing.
//
//   node tools/budget.mjs [BNB] [--rpc URL --rpc URL]
//
// BNB is the collateral to check, such as 0.05. Without it, the most that fits is taken.
// The price is the one that Venus itself counts with. The gas units were measured on a fork of BNB Chain.
// Exit 0: it fits. 1: it does not, so nothing may be funded. 3: a node did not answer.
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { calldata, COMPTROLLER, node, VUSDT } from "../watcher/bnb.ts";
import { sizeRescue, WAD } from "../watcher/health.ts";

const VBNB = "0xa07c5b74c9b40447a954e1466938b865b6bbea36";
const usd = (cents) => BigInt(cents) * WAD / 100n;

// What the owner agreed to, in USD, and the parts it was split into.
const CEILING = usd(3500);
const MOST_COLLATERAL = usd(2300);
const MOST_COSTS = usd(150); // all gas, the NEAR account, routing both ways and NEAR's fees
const ASIDE = usd(50); // interest and accidents. It is not funded
const ROUTING = usd(45); // 0.5% of the money each way, and NEAR's fee on three transfers
const RESERVE = 10n * WAD; // USDT, and the size of the loan
const TARGET = 250n; // the drill pays enough to bring the loan to health 2.50

// The wallets and the gas of all their transactions: the first run, four smaller ones on later days, and the way out.
// Before each run the watcher asks for 0.001 BNB in the settler's wallet. That much is never spent on one call.
const gas = [
  { who: "borrower", bnb: 4n * WAD / 10_000n, units: 3_438_332n, what: "gas" },
  {
    who: "settler",
    bnb: 14n * WAD / 10_000n,
    units: 3_528_817n,
    spare: WAD / 1000n,
    what: "gas, sent on by the borrower",
  },
  { who: "reserve", bnb: WAD / 10_000n, units: 222_600n, what: "gas" },
];
const ACCOUNT = WAD / 10n; // USDT that becomes NEAR and opens the owner's account

const most = (values) => values.reduce((a, b) => a > b ? a : b);
const least = (values) => values.reduce((a, b) => a < b ? a : b);
const up = (value, by) => (value + by - 1n) / by; // rounded up, so that no cost looks smaller than it is
// Two decimals or more, rounded down, and up with `ceil`.
function text(value, digits = 2, ceil = false) {
  const by = 10n ** BigInt(18 - digits);
  const units = String(ceil ? up(value, by) : value / by).padStart(digits + 1, "0");
  return units.slice(0, -digits) + "." + units.slice(-digits);
}

// The split at today's prices. An empty `wrong` means that it fits.
export async function budget(nodes, collateral) {
  const one = async (rpc) => {
    const view = async (to, signature, ...args) => {
      const answer = await rpc("eth_call", [{ to, data: calldata(signature, ...args) }, "latest"]);
      return String(answer).slice(2).match(/.{64}/g).map((word) => BigInt("0x" + word));
    };
    if (BigInt(await rpc("eth_chainId", [])) !== 56n) throw Error("A node is not on BNB Chain");
    const oracle = "0x" + (await view(COMPTROLLER, "oracle()"))[0].toString(16).padStart(40, "0");
    const [[bnb], [usdt], [, share], price] = await Promise.all([
      view(oracle, "getUnderlyingPrice(address)", VBNB),
      view(oracle, "getUnderlyingPrice(address)", VUSDT),
      view(COMPTROLLER, "markets(address)", VBNB),
      rpc("eth_gasPrice", []),
    ]);
    return { bnb, usdt, share, gas: BigInt(price) };
  };
  const seen = await Promise.all(nodes.map(one));
  const of = (name) => seen.map((s) => s[name]);
  const [price, gasPrice] = [most(of("bnb")), most(of("gas"))]; // the dearer answer, for the costs

  const wrong = [];
  const check = (ok, reason) => ok || wrong.push(reason);
  check(price * 1000n <= least(of("bnb")) * 1005n, "the nodes give different prices for BNB");
  const cost = (bnb) => up(bnb * price, WAD);
  const step = WAD / 10_000n;
  const held = collateral ?? MOST_COLLATERAL * WAD / price / step * step;
  check(
    cost(held) <= MOST_COLLATERAL,
    `${text(held, 4)} BNB is ${text(cost(held), 2, true)} USD, above 23.00`,
  );

  const lines = [[held, "BNB", "borrower", "collateral at Venus"]];
  for (const { who, bnb, units, spare = 0n, what } of gas) {
    lines.push([bnb, "BNB", who, what]);
    // Twice the price of now, which is also what the watcher offers.
    check(units * 2n * gasPrice + spare <= bnb, `gas costs too much today for the ${who}'s wallet`);
  }
  lines.push([RESERVE, "USDT", "reserve", "the reserve itself"]);
  lines.push([ACCOUNT, "USDT", "reserve", "opens the owner's NEAR account"]);
  const value = ([amount, coin]) => coin === "BNB" ? cost(amount) : amount;
  const total = lines.map(value).reduce((a, b) => a + b);
  const costs = total - cost(held) - RESERVE;
  check(costs + ROUTING <= MOST_COSTS, `gas and fees are ${text(costs + ROUTING, 2, true)} USD, above 1.50`);
  check(
    total + ROUTING + ASIDE <= CEILING,
    `all of it is ${text(total + ROUTING + ASIDE, 2, true)} USD, above 35.00`,
  );

  // As the watcher sees the loan once it is open: a debt of 10 USDT, and what Venus counts of the collateral.
  const weighted = RESERVE + held * least(of("bnb")) / WAD * least(of("share")) / WAD -
    RESERVE * most(of("usdt")) / WAD;
  const health = weighted * WAD / RESERVE;
  check(health >= 15n * WAD / 10n, `the loan would start at health ${text(health)}, below 1.50`);
  const payout = sizeRescue(weighted, RESERVE, RESERVE, TARGET);
  check(payout > 0n && payout <= 5n * WAD, `the watcher would pay ${text(payout)} USDT`);
  return {
    wrong,
    lines: lines.map((line) => [...line, value(line)]),
    total,
    price,
    gasPrice,
    health,
    payout,
  };
}

export function report({ wrong, lines, total, price, gasPrice, health, payout }) {
  const row = (amount, value, what) => `  ${amount.padEnd(12)}${value.padStart(6)} USD  ${what}`;
  return [
    `BNB is ${text(price)} USD at Venus, and gas costs ${text(gasPrice * 10n ** 9n, 3)} gwei.`,
    ...lines.map(([amount, coin, who, what, value]) =>
      row(`${text(amount, coin === "BNB" ? 4 : 2)} ${coin}`, text(value, 2, true), `${who}: ${what}`)
    ),
    row("", text(total, 2, true), "to fund"),
    row("", text(ROUTING), "for routing both ways and NEAR's fees"),
    row("", text(ASIDE), "set aside for interest and accidents, not funded"),
    `The loan starts at health ${text(health)}, and the watcher pays ${text(payout)} USDT once.`,
    ...wrong.map((reason) => "STOP: " + reason),
    ...(wrong.length === 0 ? ["It fits into 35.00 USD."] : []),
  ].join("\n");
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { rpc: { type: "string", multiple: true } },
  });
  const [asked, ...more] = positionals;
  if (more.length > 0 || (asked !== undefined && !/^0\.\d{1,4}$/.test(asked))) {
    throw Error("Usage: node tools/budget.mjs [BNB, such as 0.05]");
  }
  const urls = values.rpc ?? ["https://bsc-dataseed.bnbchain.org", "https://bsc-rpc.publicnode.com"];
  if (new Set(urls.map((url) => new URL(url).host)).size < 2) throw Error("Two different nodes are needed");
  const collateral = asked === undefined ? undefined : BigInt(asked.slice(2).padEnd(18, "0"));
  const result = await budget(urls.map((url) => node(url)), collateral).catch((error) => {
    console.error(error.message);
  });
  if (!result) return 3;
  console.log(report(result));
  return result.wrong.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main().catch((error) => {
    console.error(error.message);
    return 1;
  });
}
