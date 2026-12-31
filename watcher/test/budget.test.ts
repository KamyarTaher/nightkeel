import { test } from "node:test";
import assert from "node:assert/strict";
import { budget, report } from "../../tools/budget.mjs";
import { calldata, COMPTROLLER, type Rpc, VUSDT } from "../bnb.ts";
import { WAD } from "../health.ts";

const VBNB = "0xa07c5b74c9b40447a954e1466938b865b6bbea36";
const ORACLE = "0x" + "0a".repeat(20);

// A node at these prices: BNB in cents, gas in thousandths of a gwei.
function market({ cents = 46_359, gas = 50, share = 80n, chain = "0x38" } = {}): Rpc {
  const words = (...values: bigint[]) => "0x" + values.map((v) => v.toString(16).padStart(64, "0")).join("");
  const answers: Record<string, string> = {
    [COMPTROLLER + calldata("oracle()")]: words(BigInt(ORACLE)),
    [COMPTROLLER + calldata("markets(address)", VBNB)]: words(1n, share * WAD / 100n, 1n, share * WAD / 100n),
    [ORACLE + calldata("getUnderlyingPrice(address)", VBNB)]: words(BigInt(cents) * WAD / 100n),
    [ORACLE + calldata("getUnderlyingPrice(address)", VUSDT)]: words(999n * WAD / 1000n),
  };
  return (method, params) => {
    if (method === "eth_chainId") return Promise.resolve(chain);
    if (method === "eth_gasPrice") return Promise.resolve("0x" + (gas * 1_000_000).toString(16));
    const [{ to, data }] = params as [{ to: string; data: string }];
    return Promise.resolve(answers[to + data]);
  };
}
const bnb = (tenThousandths: number) => BigInt(tenThousandths) * WAD / 10_000n;
const both = (at: Parameters<typeof market>[0]) => [market(at), market(at)];

test("the most collateral that fits is taken, and every line is priced", async () => {
  const fits = await budget(both({}), undefined);
  assert.deepEqual(fits.wrong, []);
  assert.deepEqual(fits.lines[0].slice(0, 2), [bnb(496), "BNB"]);
  const text = report(fits);
  assert.match(text, /^BNB is 463\.59 USD at Venus, and gas costs 0\.050 gwei\.$/m);
  assert.match(text, /0\.0496 BNB +23\.00 USD {2}borrower: collateral at Venus$/m); // 22.994, rounded up
  assert.match(text, /10\.00 USDT +10\.00 USD {2}reserve: the reserve itself$/m);
  assert.match(text, /33\.98 USD {2}to fund$/m);
  assert.match(text, /health 1\.84, and the watcher pays 3\.05 USDT once\.$/m);
  assert.match(text, /^It fits into 35\.00 USD\.$/m);
  // The sum is the sum of the lines.
  assert.equal(fits.total, fits.lines.map((line) => line[4] as bigint).reduce((a, b) => a + b));
});

test("0.05 BNB fits at 460 USD and no longer at 463.59", async () => {
  assert.deepEqual((await budget(both({ cents: 46_000 }), bnb(500))).wrong, []);
  const { wrong } = await budget(both({}), bnb(500));
  assert.deepEqual(wrong, ["0.0500 BNB is 23.18 USD, above 23.00", "all of it is 35.12 USD, above 35.00"]);
  assert.match(report(await budget(both({}), bnb(500))), /^STOP: 0\.0500 BNB is 23\.18 USD/m);
  assert.doesNotMatch(report(await budget(both({}), bnb(500))), /It fits/);
});

test("dear gas, a thin loan, or two nodes that differ stop the funding", async () => {
  const cases: [Rpc[], bigint | undefined, RegExp][] = [
    [both({ gas: 300 }), undefined, /gas costs too much today for the borrower's wallet/],
    [both({ gas: 130 }), undefined, /gas costs too much today for the settler's wallet/],
    [both({ gas: 400 }), undefined, /gas costs too much today for the reserve's wallet/],
    [both({}), bnb(400), /the loan would start at health 1\.48, below 1\.50/],
    [both({ share: 60n }), undefined, /below 1\.50/],
    [[market(), market({ cents: 46_600 })], undefined, /the nodes give different prices/],
    // BNB so dear that the gas alone breaks its line.
    [both({ cents: 60_000 }), undefined, /gas and fees are 1\.69 USD, above 1\.50/],
  ];
  for (const [nodes, amount, reason] of cases) {
    const { wrong } = await budget(nodes, amount);
    assert.match(wrong.join("; "), reason);
  }
  // The dearer of two close prices counts for the costs, and the cheaper one for the loan.
  const { price, health } = await budget([market(), market({ cents: 46_400 })], bnb(490));
  assert.deepEqual([price, health / 10n ** 15n], [46_400n * WAD / 100n, 1818n]);
  await assert.rejects(budget([market(), market({ chain: "0x61" })], undefined), /not on BNB Chain/);
  await assert.rejects(budget([market(), () => Promise.reject(Error("no answer"))], undefined), /no answer/);
});
