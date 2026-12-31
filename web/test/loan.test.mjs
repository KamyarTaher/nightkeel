import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loans } from "../loan.mjs";
import { figures } from "../numbers.mjs";
import "../evidence/loan.js";
import "../evidence/rescues.js";
import { full, word } from "./doubles.mjs";

const { NightkeelChain: { Silent }, NightkeelLoan: written, NightkeelRescues: records } = globalThis;
const WAD = 10n ** 18n;
const signed = [{ level: "signed", missing: [], at: "2027-01-01T10:40:31.000Z" }];

// A node that knows the loan at the end of two blocks. Venus gives the room and the shortfall in dollars, and the debt apart.
function node(states) {
  return (_method, [{ data }, block]) => {
    const { debt, room = 0n, short = 0n, code = 0n } = states[Number(block)] ?? {};
    if (debt === undefined) return Promise.resolve("0x"); // this is what a node says that no longer knows the block
    return Promise.resolve(
      "0x" + (data.startsWith("0x5ec88c79") ? [code, room, short].map(word).join("") : word(debt)),
    );
  };
}
const at = full.rescue.block;
const healthy = {
  [at - 1]: { debt: 10n * WAD, room: 8_359n * WAD / 1000n },
  [at]: { debt: 6_950n * WAD / 1000n, room: 11_409n * WAD / 1000n },
};

test("the debt and the health before and after, if both nodes show the same", async () => {
  const found = await loans([node(healthy), node(healthy)], [full]);
  assert.deepEqual(found, {
    [full.rescue.tx]: {
      before: { block: at - 1, debt: String(10n * WAD), health: 1835 }, // 18.359 / 10, rounded down
      after: { block: at, debt: String(6_950n * WAD / 1000n), health: 2641 },
    },
  });
  const { change, health } = figures([full], signed, {}, undefined, {}, found);
  assert.equal(health, "1.83 → 2.64");
  assert.equal(
    change,
    " The debt fell from 10.00 USDT to 6.95 USDT, and the health of the loan rose from 1.83 to 2.64.",
  );
  // A loan that is short has a health below one, and one without debt has none.
  const deep = { ...healthy, [at - 1]: { debt: 10n * WAD, short: WAD }, [at]: { debt: 0n } };
  const ended = await loans([node(deep), node(deep)], [full]);
  assert.equal(ended[full.rescue.tx].before.health, 900);
  assert.equal(figures([full], signed, {}, undefined, {}, ended).health, "0.90 → no debt");
});

test("without this evidence no surface makes up a health", () => {
  const { change, health } = figures([full], signed);
  assert.deepEqual([change, health], ["", "Not recorded"]);
});

test("nothing is written if a node forgot the block, if both differ, or if the debt did not fall", async () => {
  const good = node(healthy);
  await assert.rejects(loans([good], [full]), /Two nodes/);
  await assert.rejects(loans([good, node({})], [full]), (error) => error instanceof Silent);
  const other = node({ ...healthy, [at]: { ...healthy[at], debt: healthy[at].debt + 1n } });
  await assert.rejects(loans([good, other], [full]), /disagree/);
  const same = node({ ...healthy, [at]: healthy[at - 1] });
  await assert.rejects(loans([same, same], [full]), /did not fall/);
  const priceless = node({ ...healthy, [at]: { ...healthy[at], code: 1n } });
  await assert.rejects(loans([priceless, priceless], [full]), /could not value/);
});

test("the published loan belongs to the published runs, and fits what they repaid", () => {
  assert.deepEqual(
    Object.keys(written).sort(),
    records.map((r) => r.rescue.tx).sort(),
    "node web/loan.mjs set",
  );
  for (const { rescue } of records) {
    const { before, after } = written[rescue.tx];
    assert.deepEqual([before.block, after.block], [rescue.block - 1, rescue.block]);
    // Interest accrues in the block of the repayment, so the debt falls by a hair less than what was paid.
    const less = BigInt(rescue.repaid) - (BigInt(before.debt) - BigInt(after.debt));
    assert.ok(less >= 0n && less < BigInt(rescue.repaid) / 100_000n, String(less));
  }
  assert.doesNotMatch(readFileSync(new URL("../evidence/loan.js", import.meta.url), "utf8"), /test data/i);
});
