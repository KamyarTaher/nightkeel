import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, getHashes, randomBytes } from "node:crypto";
import {
  bnbChain,
  boxAddress,
  calldata,
  castArguments,
  checkFactory,
  COMPTROLLER,
  create2,
  factoryCode,
  node,
  RESCUED,
  type Transaction,
  TRANSFER,
  VUSDT,
} from "../bnb.ts";
import { type Order, WAD } from "../health.ts";
import { keccak256 } from "../keccak.ts";
import {
  BORROWER,
  BOX,
  boxBuild,
  FACTORY,
  factoryBuild,
  SETTLER,
  signer,
  STRANGER,
  type View,
  World,
} from "./doubles.ts";

const order: Order = { key: "c".repeat(64), amount: 200n * WAD, box: BOX, ceiling: 202n * WAD };
const ask = "rescueChecked(address,address,uint256,uint256,uint256)";

// A loan of 1,000 at health 1.09, decided on in the block where this starts.
function setting(approved = true, options: { maxFee?: bigint; sign?: typeof signer.sign } = {}) {
  const world = new World();
  world.chain.weighted = 1090n * WAD;
  world.sleep(450);
  const events: [string, Record<string, unknown>?][] = [];
  const since = world.chain.head;
  const chain = bnbChain({
    nodes: world.nodes(),
    factory: FACTORY,
    borrower: BORROWER,
    box: BOX,
    signer: { ...signer, sign: options.sign ?? signer.sign },
    since: () => since,
    clock: world,
    approved,
    maxFee: options.maxFee,
    log: (event, details) => events.push([event, details]),
  });
  return { world, chain, events, view: (i: 0 | 1, change: View) => Object.assign(world.views[i], change) };
}

test("Keccak-256 matches the published values and OpenSSL", (t) => {
  const hash = (text: string) => keccak256(Buffer.from(text));
  assert.equal(hash(""), "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  assert.equal(hash("abc"), "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45");
  assert.equal(hash("x".repeat(300)), "0x956875d0d3af4718863b89e475911881cebd1cd08cfe3c2fcd0890d29def1e37");
  if (!getHashes().includes("keccak-256")) return t.diagnostic("this runtime has no Keccak to compare with");
  for (let length = 0; length <= 300; length++) {
    const data = randomBytes(length);
    assert.equal(keccak256(data), "0x" + createHash("keccak-256").update(data).digest("hex"), String(length));
  }
});

test("calls, events and addresses are encoded as Foundry encodes them", () => {
  const borrower = "0x9d8A62f656a8d1615C1294fd71e9CFb3E4855A4F";
  // cast calldata "rescueChecked(…)" with these arguments
  assert.equal(
    calldata(ask, borrower, VUSDT, 3_050_000_000_000_000_000n, 10_000_000_000_000_000n, 1_798_800_060n),
    "0x70a498c4" +
      "0000000000000000000000009d8a62f656a8d1615c1294fd71e9cfb3e4855a4f" +
      "000000000000000000000000fd5840cd36d94d7229439859c0112a4185bc0255" +
      "0000000000000000000000000000000000000000000000002a53c6d724f10000" +
      "000000000000000000000000000000000000000000000000002386f26fc10000" +
      "000000000000000000000000000000000000000000000000000000006b3782bc",
  );
  const selectors = {
    "rescue(address,address)": "0x4fdf5d1d",
    "getAccountLiquidity(address)": "0x5ec88c79",
    "borrowBalanceStored(address)": "0x95dd9193",
    "balanceOf(address)": "0x70a08231",
    "getAssetsIn(address)": "0xabfceffc",
    "mintedVAIs(address)": "0x2bc7e29e",
    "actionPaused(address,uint8)": "0xe85a2960",
  };
  for (const [signature, expected] of Object.entries(selectors)) assert.equal(calldata(signature), expected);
  assert.equal(TRANSFER, "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef");
  assert.equal(RESCUED, "0x5162553eb146317a3c4d52ee718c9d47981a726a68236aedd81b4a84980e7d5f");

  // EIP-1014, the two examples with a zero salt and the code 0x00
  const zero = "0x" + "0".repeat(40);
  assert.equal(create2(zero, "0x00"), "0x4d1a2e2bb4f88f0250f26ffff098b0b30b26bf38");
  assert.equal(
    create2("0xdeadbeef00000000000000000000000000000000", "0x00"),
    "0xb928f69bb1d91cd65274e3c79d8986362984fda3",
  );
  // cast create2, with this code and the encoded pair as init code
  const factory = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  assert.equal(
    boxAddress(factory, borrower, "0x60016002600360046005"),
    "0x97420e4368b2f87baa61a3414747b3a8c5847b36",
  );
  assert.throws(() => boxAddress(factory, "0x1234", "0x60"), /Invalid address/);
  assert.throws(() => boxAddress(factory, borrower, "0x6"), /Invalid hex/);
});

test("the factory has to be the one built here, on both nodes, on BNB Chain", async () => {
  const expected = factoryCode(factoryBuild);
  assert.equal(expected, "0x60aa" + COMPTROLLER.slice(2).padStart(64, "0") + "60bb");
  await checkFactory(new World().nodes(), FACTORY, expected);
  const edits: [string, unknown, RegExp][] = [
    ["eth_getCode", "0x", /not the one built here/],
    ["eth_getCode", expected.replace("60bb", "60bc"), /not the one built here/],
    ["eth_chainId", "0x61", /not on BNB Chain/],
  ];
  for (const [method, answer, reason] of edits) {
    const world = new World();
    world.views[1].edit = (asked, real) => asked === method ? answer : real;
    await assert.rejects(checkFactory(world.nodes(), FACTORY, expected), reason);
  }
});

test("both nodes read the loan in one block, dated by the block and not by this machine", async () => {
  const { world, chain, view } = setting();
  view(1, { behind: 4 });
  const [a, b] = await chain.loan();
  const block = world.chain.head - 6;
  const time = world.chain.blocks[block - world.chain.first].time;
  assert.deepEqual(a, {
    block,
    observedAt: Math.floor(time / 1000) * 1000,
    weighted: 1300n * WAD, // before the fall. The other node does not know the newer block yet
    debt: 1000n * WAD,
  });
  assert.deepEqual(b, a);
  view(1, { behind: 0 });
  await world.sleep(900);
  assert.equal((await chain.loan())[1].weighted, 1090n * WAD);

  world.chain.weighted = 900n * WAD;
  await world.sleep(1350);
  assert.equal((await chain.loan())[0].weighted, 900n * WAD); // a shortfall counts down from the debt
  view(0, {
    edit: (method, real) => method === "eth_call" ? "0x" + "0".repeat(63) + "9" + "0".repeat(128) : real,
  });
  await assert.rejects(chain.loan(), /cannot value/);
  view(0, { down: true });
  await assert.rejects(chain.loan(), /no answer/);
});

test("the payout counts once both nodes show it in a final block, and a gift never passes for it", async () => {
  const { world, chain, events, view } = setting();
  world.chain.transfer(STRANGER, BOX, order.amount); // in the block of the decision, so before the order
  await world.sleep(450);
  world.chain.transfer(STRANGER, BOX, 1n);
  world.chain.transfer(STRANGER, BOX, order.amount - 1n);
  world.chain.transfer(STRANGER, BORROWER, order.amount);
  world.chain.transfer(STRANGER, BOX, order.amount, "0x" + "2".repeat(40));
  await world.sleep(4500);
  assert.equal(await chain.credit(order), undefined);

  const tx = world.chain.transfer(STRANGER, BOX, order.amount);
  const block = world.chain.head;
  await world.sleep(900);
  assert.equal(await chain.credit(order), undefined); // mined, not final
  await world.sleep(900);
  view(1, { behind: 2 });
  assert.equal(await chain.credit(order), undefined); // not final for the other node
  view(1, { behind: 0, noLogs: true });
  const landed = {
    to: BOX,
    token: "0x55d398326f99059ff775485246999027b3197955",
    amount: order.amount,
    block,
  };
  assert.deepEqual(await chain.credit(order), landed); // one node that searches is enough
  const { time } = world.chain.blocks[block - world.chain.first];
  const told = { tx, block, time: Math.floor(time / 1000), amount: order.amount };
  assert.deepEqual(events.at(-1), ["landed", told]); // with the block's own time, not the time of this look

  view(0, { noLogs: true });
  await assert.rejects(chain.credit(order), /limit exceeded; .*limit exceeded/);
  // A node that invents or hides the payment does not get its way.
  view(0, { noLogs: false });
  for (
    const lie of [
      () => null,
      (receipt: Record<string, unknown>) => ({ ...receipt, status: "0x0" }),
      (receipt: Record<string, unknown>) => ({ ...receipt, blockHash: "0xf0" }),
      (receipt: Record<string, unknown>) => ({ ...receipt, logs: [] }),
    ]
  ) {
    view(1, {
      edit: (method, real) =>
        method === "eth_getTransactionReceipt" ? lie(real as Record<string, unknown>) : real,
    });
    assert.equal(await chain.credit(order), undefined);
  }
  const failed = (method: string, real: unknown) =>
    method === "eth_getTransactionReceipt" ? { ...real as Record<string, unknown>, status: "0x0" } : real;
  view(0, { edit: failed });
  view(1, { edit: failed });
  assert.equal(await chain.credit(order), undefined);
});

test("a payout that landed during a long stop is still found, in searches that a public node accepts", async () => {
  const { world, chain } = setting();
  await world.sleep(450 * 7000);
  world.chain.transfer(STRANGER, BOX, order.amount);
  await world.sleep(4500);
  assert.equal((await chain.credit(order))?.amount, order.amount);
  const searches = world.chain.requests.filter(({ method }) => method === "eth_getLogs").slice(0, 6);
  assert.ok(searches.length >= 6);
});

// The payout is in the box and final.
async function funded(...options: Parameters<typeof setting>) {
  const all = setting(...options);
  await all.world.sleep(450);
  all.world.chain.transfer(STRANGER, BOX, order.amount);
  await all.world.sleep(2250);
  const credit = await all.chain.credit(order);
  assert.ok(credit);
  return { ...all, credit };
}

test("the box call asks for the whole payout and a safe loan, and waits until its result is final", async () => {
  const { world, chain, events, credit } = await funded();
  assert.equal(await chain.rescued(credit), undefined);
  await chain.rescue(order);
  const [raw] = world.chain.sent;
  assert.equal(world.chain.sent.length, 1);
  const time = Math.floor(world.chain.blocks[credit.block + 5 - world.chain.first].time / 1000);
  assert.equal(
    "0x" + raw.slice(106),
    calldata(ask, BORROWER, VUSDT, order.amount, WAD, BigInt(time + 60)),
  );
  const [, sent] = events.find(([event]) => event === "settling")!;
  assert.deepEqual(sent, {
    tx: keccak256(Buffer.from(raw.slice(2), "hex")),
    nonce: 0,
    gas: 920_872n * 5n / 4n,
    gasPrice: 100_000_000n,
  });
  const block = world.chain.receipts.get(sent!.tx as string)!.block;
  assert.deepEqual(await chain.rescued(credit), { repaid: order.amount, returned: 0n, block });
  const mined = Math.floor(world.chain.blocks[block - world.chain.first].time / 1000);
  assert.deepEqual(events.at(-1), [
    "settled",
    { tx: sent!.tx, block, time: mined, repaid: order.amount, returned: 0n },
  ]);
  assert.equal(world.chain.debt, 800n * WAD);

  await chain.rescue(order); // an empty box needs no call
  assert.equal(world.chain.sent.length, 1);
});

test("without approval, or when the contract would refuse, no box call is sent", async () => {
  const blocked = await funded(false);
  await assert.rejects(blocked.chain.rescue(order), /not been approved/);

  // The price fell so far that the loan would stay in danger. The money waits in the box.
  const deep = await funded();
  deep.world.chain.weighted = 790n * WAD;
  await deep.world.sleep(450);
  await assert.rejects(deep.chain.rescue(order), /LiquidityCheckFailed/);
  assert.equal(deep.world.chain.usdt.get(BOX), order.amount);
  deep.world.chain.weighted = 820n * WAD;
  await deep.world.sleep(450);
  await deep.chain.rescue(order);
  assert.equal(deep.world.chain.debt, 800n * WAD);

  const swapped = await funded(true, {
    sign: (tx: Transaction) => signer.sign({ ...tx, to: STRANGER }),
  });
  await assert.rejects(swapped.chain.rescue(order), /another transaction/);
  for (const { world } of [blocked, swapped]) assert.equal(world.chain.sent.length, 0);
});

test("the loan has to end with a dollar of room, or a thousandth of a debt above 1,000", async () => {
  const cases = [[10n, WAD], [1000n, WAD], [5000n, 5n * WAD]] as const;
  for (const [debt, floor] of cases) {
    const asked = async (short: bigint) => {
      const { world, chain } = await funded();
      const payout = { ...order, amount: debt * WAD / 5n };
      world.chain.usdt.set(BOX, payout.amount);
      world.chain.debt = debt * WAD;
      world.chain.weighted = debt * WAD - payout.amount + floor - short; // the room once the payout is in
      await world.sleep(450);
      await chain.rescue(payout);
      return BigInt("0x" + world.chain.sent[0].slice(106).slice(8 + 3 * 64, 8 + 4 * 64));
    };
    assert.equal(await asked(0n), floor);
    await assert.rejects(asked(1n), /LiquidityCheckFailed/); // one unit less, and nothing is sent
  }
});

test("a loan that was closed meanwhile gets the money back to its borrower", async () => {
  const { world, chain, credit } = await funded();
  world.chain.debt = 0n;
  await world.sleep(450);
  await chain.rescue(order);
  assert.ok(world.chain.sent[0].includes(calldata("rescue(address,address)", BORROWER, VUSDT).slice(2)));
  const settled = await chain.rescued(credit);
  assert.deepEqual([settled?.repaid, settled?.returned], [0n, order.amount]);

  // Partly repaid: the call asks for what is left, and the rest goes back.
  const part = await funded();
  part.world.chain.debt = 150n * WAD;
  await part.world.sleep(450);
  await part.chain.rescue(order);
  const rest = await part.chain.rescued(part.credit);
  assert.deepEqual([rest?.repaid, rest?.returned], [150n * WAD, 50n * WAD]);
});

test("a stuck call is replaced under the same nonce at a higher price, up to the limit", async () => {
  const { world, chain, events, credit } = await funded(true, { maxFee: 10n ** 15n });
  world.chain.needs = 150_000_000n;
  await chain.rescue(order); // gives up waiting after 15 s
  assert.equal(await chain.rescued(credit), undefined);
  await chain.rescue(order);
  await chain.rescue(order);
  assert.ok(await chain.rescued(credit));
  const sent = events.filter(([event]) => event === "settling").map(([, d]) => [d?.nonce, d?.gasPrice]);
  assert.deepEqual(sent, [[0, 100_000_000n], [0, 125_000_000n], [0, 156_250_000n]]);
  assert.equal(world.chain.nonce, 1);
  assert.equal(world.chain.debt, 800n * WAD);

  // A node that asks for a fortune gets the limit and no more.
  const dear = await funded(true, { maxFee: 10n ** 15n });
  dear.world.chain.gasPrice = 10n ** 12n;
  await dear.chain.rescue(order);
  const [, call] = dear.events.find(([event]) => event === "settling")!;
  assert.ok((call!.gas as bigint) * (call!.gasPrice as bigint) <= 10n ** 15n);
});

test("whoever settles, the first event that covers the payout counts, and dust before it does not", async () => {
  const { world, chain, credit } = await funded();
  // In the block of the payout, somebody had settled one unit just before it.
  world.chain.logs.unshift({
    ...world.chain.logs[0],
    address: BOX,
    topics: [RESCUED, "0x" + BORROWER.slice(2).padStart(64, "0"), "0x" + VUSDT.slice(2).padStart(64, "0")],
    data: "0x" + "0".repeat(63) + "1" + "0".repeat(64),
    index: 0,
    tx: "0xd0",
  });
  world.chain.receipts.set("0xd0", { block: credit.block, from: STRANGER, good: true });
  world.chain.logs[1].index = 1;
  assert.equal(await chain.rescued(credit), undefined);

  world.chain.strangerSettles();
  const block = world.chain.head;
  await chain.rescue(order); // finds the box empty
  assert.equal(world.chain.sent.length, 0);
  assert.equal(await chain.rescued(credit), undefined); // not final yet
  await world.sleep(1800);
  assert.deepEqual(await chain.rescued(credit), { repaid: order.amount, returned: 0n, block });
});

test("the box call still goes out when one node is down", async () => {
  const { world, chain, view } = await funded();
  view(0, { down: true });
  // Only the wait for a final block needs both nodes.
  await assert.rejects(chain.rescue(order), /no answer/);
  assert.equal(world.chain.sent.length, 1);
  assert.equal(world.chain.debt, 800n * WAD);
  view(1, { down: true });
  await assert.rejects(chain.rescue(order), /no answer; .*no answer/);
});

test("the check names what would stop a rescue, and never the box", async () => {
  const ready = setting(false);
  assert.deepEqual(await ready.chain.problems(), []);
  assert.ok(!JSON.stringify(ready.world.chain.requests).includes(BOX.slice(2)));
  assert.equal(ready.world.chain.sent.length, 0);

  const wrong: [(s: ReturnType<typeof setting>) => unknown, RegExp][] = [
    [(s) => [s.world.sleep(450 * 40), s.view(1, { behind: 25 })], /behind the other/],
    [(s) => s.world.time += 20_000, /s old by this machine's clock/],
    [(s) => s.world.time -= 20_000, /s old by this machine's clock/],
    [(s) => s.world.chain.otherDebt = WAD, /another debt/],
    [(s) => s.world.chain.paused = true, /paused repayments/],
    [(s) => [s.view(0, { noLogs: true }), s.view(1, { noLogs: true })], /neither node searches/],
    [(s) => s.view(0, { edit: (m, real) => m === "eth_getBalance" ? "0x1" : real }), /cannot pay/],
  ];
  for (const [spoil, reason] of wrong) {
    const s = setting(false);
    spoil(s);
    assert.match((await s.chain.problems()).join("; "), reason);
  }
  const mute = setting(false, { sign: () => Promise.reject(Error("wrong password")) });
  assert.deepEqual(await mute.chain.problems(), ["the settler's key does not sign"]);
});

test("a node's errors give the contract's reason and hide the rest of its address", async () => {
  const answers: [Response | Error, RegExp][] = [
    [
      new TypeError("error sending request for url (https://rpc.example/v1/SECRET)"),
      /^Error: rpc.example, m: no/,
    ],
    [new Response("down", { status: 503 }), /^Error: rpc.example, m: HTTP 503$/],
    [Response.json({ error: { code: -32005, message: "limit exceeded" } }), /m: limit exceeded$/],
    [Response.json({ error: { message: "execution reverted", data: "0x203d82d8" } }), /m: Expired$/],
    [
      Response.json({ error: { message: "execution reverted", data: "0x06b2f1c7" + "0".repeat(64) } }),
      /m: BelowMinimum$/,
    ],
    [
      Response.json({ error: { message: "execution reverted", data: "0x4f9a6cc0" + "0".repeat(192) } }),
      /m: LiquidityCheckFailed$/,
    ],
  ];
  for (const [answer, expected] of answers) {
    const http = () => answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    const text = await node("https://rpc.example/v1/SECRET", http)("m", []).then(String, String);
    assert.match(text, expected);
    assert.ok(!text.includes("SECRET"));
  }
  const asked: unknown[] = [];
  const rpc = node("https://rpc.example/v1/SECRET", (_, init) => {
    asked.push(JSON.parse(init!.body as string));
    return Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: null }));
  });
  assert.equal(await rpc("eth_getTransactionReceipt", ["0x1"]), null);
  assert.deepEqual(asked, [{ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: ["0x1"] }]);
});

test("cast gets every field, so it never has to ask a node", () => {
  const tx = { chainId: 56, nonce: 7, gasPrice: 100_000_000n, gas: 1_200_000n, to: FACTORY, data: "0x1234" };
  assert.deepEqual(
    castArguments(tx).join(" "),
    `mktx ${FACTORY} 0x1234 --legacy --chain 56 --nonce 7 --gas-price 100000000 --gas-limit 1200000 --value 0 ` +
      "--rpc-url http://127.0.0.1:9",
  );
  assert.equal(signer.address, SETTLER);
  assert.equal(boxAddress(FACTORY, BORROWER, boxBuild.bytecode.object), BOX);
});
