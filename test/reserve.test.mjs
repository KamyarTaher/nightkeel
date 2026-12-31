import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import "../evidence/rescues.js";
import "../reserve.js";
import { agreed, differences, entry, read, source } from "../../tools/rescue-record.mjs";
import { address as a, change, hash as h, node as stand, sample, topic } from "./doubles.mjs";

const { NightkeelReserve: reserve, NightkeelRescues: published } = globalThis;
const file = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("an entry that proves nothing or does not add up is not shown", () => {
  assert.deepEqual(reserve.problems(sample), []);
  const { orderedAt: _, ...unknown } = sample;
  assert.deepEqual(reserve.problems(unknown), []);
  const wrong = [
    [undefined, /missing/],
    [{ ...sample, note: " " }, /missing/],
    [{ ...sample, borrower: "0x1234" }, /missing/],
    [{ ...sample, box: a("0") }, /missing/],
    [change("payout", { tx: h("1").slice(0, -1) }), /missing/],
    [change("payout", { amount: 3.05 }), /missing/],
    [change("rescue", { block: "108" }), /missing/],
    [{ ...sample, market: a("9") }, /not Venus USDT/],
    [change("payout", { from: sample.borrower }), /the borrower paid/],
    [change("payout", { from: sample.box }), /another party/],
    [change("rescue", { tx: sample.payout.tx }), /same transaction/],
    [change("rescue", { block: 99 }), /before the payout/],
    [change("rescue", { time: sample.payout.time - 1 }), /before the payout/],
    [change("rescue", { repaid: "0", returned: sample.payout.amount }), /nothing was repaid/],
    [change("rescue", { repaid: "3049999999999999999" }), /unaccounted/],
    [{ ...sample, orderedAt: sample.payout.time + 1 }, /do not fit/],
    [{ ...sample, orderedAt: sample.payout.time - 86_400 }, /do not fit/],
  ];
  for (const [record, reason] of wrong) assert.match(reserve.problems(record).join(), reason);
});

test("the published record adds up", () => {
  assert.ok(Array.isArray(published));
  published.forEach((r) => assert.deepEqual(reserve.problems(r), []));
});

test("amounts are rounded down and never look larger than they are", () => {
  assert.equal(reserve.usdt("3050000000000000000"), "3.05 USDT");
  assert.equal(reserve.usdt("3052160000000000000"), "3.0521 USDT");
  assert.equal(reserve.usdt("1234567890000000000000"), "1,234.5678 USDT");
  assert.equal(reserve.usdt("999999999999999999"), "0.9999 USDT");
  assert.equal(reserve.usdt("0"), "0.00 USDT");
  assert.equal(reserve.utc(sample.payout.time), "2027-01-01 10:40:31 UTC");
  assert.equal(reserve.short(sample.payout.from), "0xdddddd…dddddd");
});

test("time runs from the order to the lower debt, and money that only waits in the box does not end it", () => {
  assert.deepEqual(reserve.seconds(sample), { arrive: 31, settle: 6, total: 37 });
  // The same payout, repaid ten minutes later: the arrival is as fast as before, and the rescue is not.
  const late = change("rescue", { time: sample.payout.time + 600 });
  assert.deepEqual(reserve.seconds(late), { arrive: 31, settle: 600, total: 631 });
  const { orderedAt: _, ...unknown } = sample;
  assert.deepEqual(reserve.seconds(unknown), { settle: 6 });
});

test("our slowest rescue counts, and one without a time says nothing", () => {
  const { orderedAt: _, ...unknown } = sample;
  const slower = { ...sample, orderedAt: sample.orderedAt - 9 };
  assert.equal(reserve.slowest([sample, slower, unknown, sample]), 46);
  assert.equal(reserve.slowest([unknown]), undefined);
  assert.equal(reserve.slowest([]), undefined);
});

test("the replay takes a round assumption, and our slowest rescue once there is one", () => {
  const later = { ...sample, orderedAt: sample.orderedAt - 9 };
  const { orderedAt: _, ...unknown } = sample;
  assert.deepEqual(reserve.pace([]), { seconds: 60, measured: false });
  assert.deepEqual(reserve.pace([sample]), { seconds: 40, measured: true }); // 37 s, and 3 s between two looks
  assert.deepEqual(reserve.pace([sample, later]), { seconds: 50, measured: true }); // 46 s
  const second = { ...sample, orderedAt: sample.orderedAt - 1 };
  assert.deepEqual(reserve.pace([second]), { seconds: 45, measured: true }); // 38 s, and 3 s more pass the next step
  assert.deepEqual(reserve.pace([unknown]), { seconds: 60, measured: false });
});

test("every step after the order is listed on its own, and none that nobody saw", () => {
  const seen = {
    accepted: 1_798_800_002,
    credit: 1_798_800_034,
    called: 1_798_800_035,
    settled: 1_798_800_040,
  };
  assert.deepEqual(reserve.steps({ ...sample, seen }), [
    ["accepted by NEAR", 2],
    ["payout in a block", 31],
    ["payout final", 34],
    ["box called", 35],
    ["repayment in a block", 37],
    ["repayment final", 40],
  ]);
  const { called: _, ...others } = seen;
  assert.equal(reserve.steps({ ...sample, seen: others }).length, 5);
  assert.deepEqual(reserve.steps(sample), []);
});

// --- Reading the chain ---

const node = (edit) => stand([sample], edit);
const ids = [sample.factory, sample.payout.tx, sample.rescue.tx];

test("two nodes that agree give the entry, and the file it is written to gives it back", async () => {
  const details = { note: sample.note, orderedAt: sample.orderedAt };
  const record = await entry([node(), node()], ...ids, details);
  assert.deepEqual(record, sample);
  const scope = {};
  new Function("globalThis", source([record]))(scope);
  assert.deepEqual(scope.NightkeelRescues, [sample]);
  assert.equal(source([]), file("../evidence/rescues.js").replace(/= \[[^]*\];/, "= [];"));
  assert.deepEqual(await differences([node(), node()], [record]), []);
  await assert.rejects(entry([node(), node()], ...ids, { note: "" }), /does not add up/);
});

test("a wrong chain, a failed or foreign transaction and a false box are refused", async () => {
  const wrong = [
    [(c) => c.id = "0x61", /not on BNB Chain/],
    [(c) => delete c.receipts[sample.payout.tx], /No receipt/],
    [(_, paid) => paid.status = "0x0", /failed/],
    [(_, __, settled) => settled.blockHash = "fork", /No block/],
    [(c, _paid, _settled, key) => c.boxes[key] = a("f"), /another box/],
    [(_, paid) => paid.logs = [], /found 0/],
    [(_, paid) => paid.logs.push(paid.logs[0]), /found 2/],
    [(_, paid) => paid.logs[0].address = a("7"), /found 0/],
    [(_, paid) => paid.logs[0].topics[2] = topic(a("7")), /found 0/],
    [(_, __, settled) => settled.logs = [], /Rescued event, found 0/],
  ];
  for (const [edit, reason] of wrong) await assert.rejects(read(node(edit), ...ids), reason);
});

test("one node alone, two that disagree and an edited entry do not pass the check", async () => {
  await assert.rejects(agreed([node()], ...ids), /Two nodes/);
  const later = node((c) => c.times["0x6c"].timestamp = "0x" + (sample.rescue.time + 1).toString(16));
  await assert.rejects(agreed([node(), later], ...ids), /disagree/);
  const nodes = [node(), node()];
  assert.match(
    (await differences(nodes, [sample, change("payout", { from: a("8") })])).join(),
    /^Entry 2: differs/,
  );
  assert.match((await differences(nodes, [change("payout", { tx: h("9") })])).join(), /No receipt/);
  assert.match((await differences(nodes, [{ ...sample, note: "" }])).join(), /missing/);
});
