// Counts which of the accounts did something before their first liquidation on 4 and 5 December 2026: whether their debt went
// down, or their collateral up. It looks at each account every five minutes, in what archive nodes of BNB Chain still hold.
// That sees repayments and supplies by anybody, and collateral that was sent to the account. No key is needed.
//
//   node web/activity.mjs
//
// It takes about a minute and prints counts and no address.
// Exit 1 if the figure of evidence/december.js does not come out, 2 if the nodes did not answer.
import process from "node:process";
import { fileURLToPath } from "node:url";
import "./chain.js";
import "./evidence/december.js";
import { archive, ARCHIVES, question } from "./model-loans.mjs";
import { blockAt, liquidations, victims } from "./recount.mjs";

const COMPTROLLER = "0xfd36e2c2a6789db23113685031d7f16329158384";
const EVERY = 300; // seconds between two looks

// What happened between the looks at one account. Each look holds [collateral, debt] for every market, in the market's own
// units. Debt only grows by itself, and collateral does not change by itself.
export function changes(looks) {
  const found = new Set();
  for (let i = 1; i < looks.length; i++) {
    for (const [market, [held, owed]] of looks[i]) {
      const [before, debt] = looks[i - 1].get(market) ?? [0n, 0n];
      if (owed < debt) found.add("repaid");
      if (held > before) found.add("supplied");
    }
  }
  return found;
}

async function main() {
  const { from, hours, floor, quiet } = globalThis.NightkeelDecember;
  const start = Date.parse(from);
  const around = await liquidations(Date.parse("2026-12-01T00:00:00Z"), Date.parse("2026-12-12T00:00:00Z"));
  const accounts = victims(around, start, start + hours * 3_600_000, floor);
  const block = blockAt(around);
  const chain = archive(ARCHIVES.map((url) => globalThis.NightkeelChain.connect(url)));

  // The looks stand on one grid for all accounts, so that many of them fit into one question. The last one is in the block
  // before the first liquidation of an account, and only that account is asked there.
  const grid = new Map();
  const at = (number, who) => grid.set(number, [...(grid.get(number) ?? []), who]);
  for (const [who, { first, block: hit }] of accounts) {
    const begin = first / 1000 - quiet.hours * 3600;
    for (let time = Math.ceil(begin / EVERY) * EVERY; time < first / 1000; time += EVERY) {
      if (block(time) < hit - 1) at(block(time), who);
    }
    at(block(begin), who);
    at(hit - 1, who);
  }
  console.log(
    `Archive nodes: ${accounts.size} accounts, every ${
      EVERY / 60
    } minutes in the ${quiet.hours} hours before their first liquidation`,
  );
  // The markets that each account had entered at the end of its hours. Collateral elsewhere does not count at Venus.
  const owners = [...accounts];
  const entered = new Map(
    await Promise.all(owners.map(async ([who, { block: hit }]) => {
      const [answer] = await chain([question(COMPTROLLER, "0xabfceffc", who)], hit - 1);
      return [who, answer.slice(2).map((market) => "0x" + market.toString(16).padStart(40, "0"))];
    })),
  );
  const looks = new Map(owners.map(([who]) => [who, []]));
  let done = 0;
  await Promise.all([...grid].map(async ([number, list]) => {
    const pairs = list.flatMap((who) => entered.get(who).map((market) => [who, market]));
    for (let i = 0; i < pairs.length; i += 100) {
      const part = pairs.slice(i, i + 100);
      const answers = await chain(part.map(([who, market]) => question(market, "0xc37f68e2", who)), number);
      part.forEach(([who, market], k) => {
        const [, held, owed] = answers[k];
        looks.get(who).push([number, market, held, owed]);
      });
    }
    if (++done % 50 === 0) console.log(`  ${done} of ${grid.size}`);
  }));

  const found = owners.map(([who]) => {
    const byBlock = new Map();
    for (const [number, market, held, owed] of looks.get(who).sort((a, b) => a[0] - b[0])) {
      if (!byBlock.has(number)) byBlock.set(number, new Map());
      byBlock.get(number).set(market, [held, owed]);
    }
    return changes([...byBlock.values()]);
  });
  const count = (test) => found.filter(test).length;
  const still = count((what) => what.size === 0);
  const ok = still === quiet.borrowers;
  console.log(
    `  ${
      ok ? "ok   " : "WRONG"
    }  for ${still} of ${accounts.size} accounts the debt never went down and the collateral never up`,
  );
  console.log(
    `         ${count((w) => w.has("repaid"))} had less debt at some look, ${
      count((w) => w.has("supplied"))
    } more collateral`,
  );
  console.log(ok ? "It matches evidence/december.js." : "This is not what evidence/december.js says.");
  return ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main().catch((error) => {
    console.error(error.message);
    process.exit(2); // other questions may still be waiting
  });
}
