import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { covered, numbers } from "../numbers.mjs";
import { liquidations, losses, payouts } from "../recount.mjs";

const { NightkeelDecember: december, NightkeelReserve: reserve } = globalThis;
const file = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const [note, page, source] = ["../evidence/december-2026.txt", "../index.html", "../evidence/december.js"]
  .map(
    file,
  );
const shares = [5, 10, 15, 20];

test("reserves of 5, 10, 15 and 20% cover 10, 39, 73 and 99 of the 99 modeled loans, and 4, 16, 30 and 46 of the 46", () => {
  const [all, usdt] = ["all", "usdt"].map((group) => shares.map((share) => covered(share, group)));
  assert.deepEqual([all, usdt], [[10, 39, 73, 99], [4, 16, 30, 46]]);
  assert.deepEqual([covered(100), covered(100, "usdt")], [99, 46]);
  assert.equal(december.borrowers - covered(100), 15);
  // The same figures under the chart, in the note, and as boats in the drawing.
  for (
    const [group, four, line] of [["all", all, "of all 99 loans"], [
      "usdt",
      usdt,
      "owed USDT and nothing else",
    ]]
  ) {
    const shown = shares.map((share) => page.match(new RegExp(`data-text="${group}-${share}">(\\d+)<`))[1]);
    assert.deepEqual(shown.map(Number), four);
    const [, row] = note.match(new RegExp(`${line} +(\\d[\\d ]+)\\n`));
    assert.deepEqual(row.trim().split(/ +/).map(Number), four);
  }
  const [chart] = page.match(/<svg id="fleet"[^]*?<\/svg>/);
  const groups = [...chart.matchAll(/<g data-up-to="(\d+)"( class="afloat")?>(.*?)<\/g>/g)];
  assert.deepEqual(groups.map(([, upTo]) => Number(upTo)), shares);
  const boats = (text, part) => text.split(part).length - 1;
  shares.forEach((share, i) => {
    const under = groups.filter(([, upTo]) => Number(upTo) <= share).map((g) => g[3]).join("");
    assert.deepEqual([boats(under, "<use "), boats(under, 'class="solid"')], [all[i], usdt[i]]);
  });
  // At first the reserve stands at 10%.
  assert.deepEqual(groups.filter((g) => g[2]).map((g) => Number(g[1])), [5, 10]);
  assert.match(page, /<input id="share"[^>]* step="5" value="10"/);
});

test("the note and the data agree on every other figure", () => {
  const { borrowers, gap, quiet, repaid, warnings } = december;
  assert.match(
    note,
    new RegExp(`accounts were liquidated\\. ${borrowers} of them lost 1,000 USD or more each, 1,292,106`),
  );
  assert.match(note, new RegExp(`${quiet.borrowers} of the ${borrowers} accounts had no recorded repayment`));
  assert.match(
    note,
    new RegExp(`${repaid.borrowers} accounts had 10,000 USD or more repaid.*\\. ${repaid.lost} of them`),
  );
  // 17 accounts had a repayment and 9 a supply, two of them both: the other ones had neither.
  const [, paid, supplied] = note.match(/(\d+) had a repayment and (\d+) a supply, two of them both/);
  assert.equal(Number(paid) + Number(supplied) - 2, borrowers - quiet.borrowers);
  const sums = [...note.matchAll(/([\d,]+) USD together/g)].map(([, sum]) => Number(sum.replaceAll(",", "")));
  assert.deepEqual(sums.map((sum) => Math.floor(sum / 10_000) * 10_000), [december.lost, december.usdtLost]);
  for (const [health, minutes] of [[110, "about 2 minutes"], [115, "over 30 minutes"]]) {
    const { reached, minutes: least } = warnings[health];
    const line = new RegExp(`${(health / 100).toFixed(2)} +${reached} of ${warnings.loans} +${minutes}`);
    assert.match(note, line);
    assert.ok(minutes.includes(` ${least} `));
  }
  assert.equal((Date.parse(gap.to) - Date.parse(gap.from)) / 1000, 622);
  assert.ok(gap.blocks.every((block) => note.includes(String(block))));
});

test("the quiet hours are the six that were counted, in every text", () => {
  const words = ["../index.html", "../judges.html", "../../README.md"].map(file).join("\n");
  assert.doesNotMatch(words, /twelve hours|12 hours|no move/i);
  assert.equal(numbers().quietHours, "six");
});

test("a model is called a model, and nobody is said to have been saved, awake or asleep", () => {
  const words = ["../index.html", "../judges.html", "../../README.md"].map(file).join("\n")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.doesNotMatch(words.replaceAll("does not show that anybody would have been saved", ""), /\bsaved\b/i);
  assert.doesNotMatch(words, /\b(awake|asleep|sleep|got away|it worked for)\b/i);
  // Every sentence that names what a reserve covers says that this is our model, or stands under its chart.
  for (const [sentence] of words.matchAll(/[^.]*covers the largest shortfall[^.]*\./g)) {
    assert.match(sentence, /[Ii]n our model|A reserve of 10% of the debt/);
  }
});

test("what we publish about real loans is counts in broad groups, and no account", () => {
  // The only address is that of a public contract, named in the note.
  assert.doesNotMatch(source, /0x[0-9a-f]{40}/i);
  const named = [...note.matchAll(/0x[0-9a-fA-F]{40,}/g)].map(([hex]) => hex.toLowerCase());
  assert.deepEqual(named, [reserve.BRIDGE]);
  assert.deepEqual(Object.keys(december).toSorted(), [
    "bands",
    "borrowers",
    "floor",
    "from",
    "gap",
    "hours",
    "lost",
    "quiet",
    "repaid",
    "usdtLost",
    "warnings",
  ]);
  for (const sum of [december.lost, december.usdtLost]) assert.equal(sum % 10_000, 0);
  // No group of loans is a single loan, and neither is what it lacks.
  for (const { all, usdt } of december.bands) assert.ok(usdt >= 4 && all - usdt >= 4, `${usdt} of ${all}`);
  // No time to the second, and no share finer than the groups.
  assert.doesNotMatch(note, /\b(124|1,?984) s\b|18\.[56]|11\.[56]/);
});

// --- node web/recount.mjs, with stand-ins ---

const [USDT, BITCOIN] = [
  "fd5840cd36d94d7229439859c0112a4185bc0255",
  "882c173bc7ff3b7786ca16dfed3dfffb9ee7847b",
];
const start = Date.parse(december.from);
const event = (who, repaid, taken, more = {}) => ({
  txHash: who + repaid,
  logIndex: 1,
  borrowerAddress: who,
  repayAmountUsdCents: String(repaid * 100),
  collateralSeizedUsdCents: String(taken * 100),
  debtMarketAddress: USDT,
  collateralMarketAddress: "b".repeat(40),
  blockTimestamp: new Date(start + 1000).toISOString(),
  ...more,
});

test("a loss is the collateral taken less the debt repaid, added up for each borrower", () => {
  const events = [
    event("a", 6000, 6600, { collateralMarketAddress: BITCOIN }),
    event("a", 4000, 4400),
    event("b", 9999, 10_998),
    event("c", 10_000, 11_000),
  ];
  const found = losses(events, 1000);
  assert.deepEqual([found.liquidations, found.everybody, found.borrowers, found.lost], [4, 3, 2, 2000]);
  assert.equal(found.bitcoin, 6000 / 29_999);
  assert.deepEqual(losses([], 1000), { liquidations: 0, everybody: 0, borrowers: 0, lost: 0, bitcoin: 0 });
});

test("every page of the API is read, and an answer with a hole is refused", async () => {
  const all = [1, 2, 3, 4, 5].map((i) => event("w" + i, 100 * i, 110 * i));
  all.push(event("late", 1, 2, { blockTimestamp: new Date(start + 7_200_000).toISOString() }));
  const api = (events, count = all.length) => (url) => {
    const page = Number(new URL(url).searchParams.get("page"));
    const body = { count: String(count), events: events.slice(2 * page - 2, 2 * page) };
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  };
  assert.equal((await liquidations(start, start + 3_600_000, api(all))).length, 5);
  await assert.rejects(liquidations(start, start + 1, api(all.slice(1))), /did not hand out every/);
  await assert.rejects(
    liquidations(start, start + 1, api([...all.slice(1), all[1]])),
    /did not hand out every/,
  );
  await assert.rejects(
    liquidations(start, start + 1, () => Promise.resolve({ ok: false, status: 429 })),
    /HTTP 429/,
  );
});

test("the gap holds only if the bridge paid in both blocks and never between them", async () => {
  const { blocks } = december.gap;
  const node = (paid) => (method, [{ fromBlock, toBlock, topics, address }]) => {
    assert.equal(method, "eth_getLogs");
    assert.equal(topics[1], "0x" + reserve.BRIDGE.slice(2).padStart(64, "0"));
    assert.equal(address.length, 2);
    assert.ok(Number(toBlock) - Number(fromBlock) < 500, "free nodes refuse longer ranges");
    return Promise.resolve(paid.filter((b) => b >= Number(fromBlock) && b <= Number(toBlock)));
  };
  assert.deepEqual(await payouts(node(blocks), blocks), [1, 0, 1]);
  // One payout anywhere between them is found, also at both ends of every question.
  for (let block = blocks[0] + 1; block < blocks[1]; block += 1) {
    if ((await payouts(node([...blocks, block]), blocks))[1] !== 1) {
      assert.fail(`block ${block} was not asked`);
    }
  }
});
