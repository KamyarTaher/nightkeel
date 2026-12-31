// Stand-ins for the tests: an invented rescue, nodes that know it, and a log that holds a receipt for it.
// Nothing here ever happened, and none of it may reach the published record.
import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

const a = (digit) => "0x" + digit.repeat(40);
const h = (digit) => "0x" + digit.repeat(64);
export const USDT = "0x55d398326f99059fF775485246999027B3197955";
export const VUSDT = "0xfd5840cd36d94d7229439859c0112a4185bc0255";
export const sample = Object.freeze({
  borrower: a("a"),
  market: VUSDT,
  box: a("b"),
  factory: a("c"),
  payout: { tx: h("1"), from: a("d"), amount: "3050000000000000000", block: 100, time: 1_798_800_031 },
  rescue: {
    tx: h("2"),
    caller: a("e"),
    repaid: "3050000000000000000",
    returned: "0",
    block: 108,
    time: 1_798_800_037,
  },
  note: "Test data",
  orderedAt: 1_798_800_000,
});
// The same rescue with the watcher's own part, as tools/rescue-record.mjs takes it from the log.
export const full = Object.freeze({
  ...sample,
  order: { block: 90, ceiling: "3100000000000000000" },
  seen: { accepted: 1_798_800_002, credit: 1_798_800_034, called: 1_798_800_035, settled: 1_798_800_040 },
});
export const change = (part, values) => ({ ...sample, [part]: { ...sample[part], ...values } });
export const [address, hash] = [a, h];

export const word = (value) => BigInt(value).toString(16).padStart(64, "0");
export const topic = (hex) => "0x" + hex.slice(2).padStart(64, "0");
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const RESCUED = "0x5162553eb146317a3c4d52ee718c9d47981a726a68236aedd81b4a84980e7d5f";
const REPAY = "0x1a2a22cb034d26d1854bdc6666a5b91fe25efbbb5dcad3b0355478d6f5c362a1";

// A node that knows these rescues. `edit` changes its answers. It answers like BNB Chain: mixed case, hex numbers.
export function node(records = [sample], edit = () => {}, left = 6_950_000_000_000_000_000n) {
  const chain = { id: "0x38", boxes: {}, receipts: {}, times: {} };
  const key = (r) => `${r.factory}:0xc02848b5${word(r.borrower)}${word(r.market)}`;
  for (const r of records) {
    chain.boxes[key(r)] = r.box;
    for (const part of ["payout", "rescue"]) {
      const { tx, block, time } = r[part];
      const number = "0x" + block.toString(16);
      chain.receipts[tx] = {
        transactionHash: tx,
        status: "0x1",
        from: r.rescue.caller,
        blockNumber: number,
        blockHash: "hash" + block,
        logs: [],
      };
      chain.times[number] = { hash: "hash" + block, timestamp: "0x" + time.toString(16) };
    }
    chain.receipts[r.payout.tx].logs.push({
      address: USDT,
      topics: [TRANSFER, topic(r.payout.from), topic(r.box)],
      data: "0x" + word(r.payout.amount),
    });
    chain.receipts[r.rescue.tx].logs.push({
      address: VUSDT,
      topics: [REPAY],
      data: "0x" + word(r.box) + word(r.borrower) + word(r.rescue.repaid) + word(left) + word(10n ** 24n),
    }, {
      address: r.box,
      topics: [RESCUED, topic(r.borrower), topic(r.market)],
      data: "0x" + word(r.rescue.repaid) + word(r.rescue.returned),
    });
  }
  const [first] = records;
  edit(chain, chain.receipts[first.payout.tx], chain.receipts[first.rescue.tx], key(first));
  const answers = {
    eth_chainId: () => chain.id,
    eth_getTransactionReceipt: ([tx]) => chain.receipts[tx] ?? null,
    eth_getBlockByNumber: ([number]) => chain.times[number] ?? null,
    eth_call: ([{ to, data }]) => topic(chain.boxes[`${to}:${data}`] ?? "0x0"),
  };
  return (method, params) => Promise.resolve(answers[method](params));
}

// A log with its witness. Entry 5 of 11 is the receipt of this rescue, built the way NEAR builds one.
const witness = generateKeyPairSync("ed25519");
export const WITNESS = Buffer.from(witness.publicKey.export({ format: "jwk" }).x, "base64url").toString(
  "hex",
);
const sha256 = (...parts) =>
  createHash("sha256").update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const parent = (left, right) => sha256([1], left, right);
function root(leaves) {
  if (leaves.length === 1) return leaves[0];
  const half = 2 ** Math.ceil(Math.log2(leaves.length) - 1);
  return parent(root(leaves.slice(0, half)), root(leaves.slice(half)));
}
function pathTo(leaves, index) {
  if (leaves.length === 1) return [];
  const half = 2 ** Math.ceil(Math.log2(leaves.length) - 1);
  return index < half
    ? [...pathTo(leaves.slice(0, half), index), root(leaves.slice(half))]
    : [...pathTo(leaves.slice(half), index - half), root(leaves.slice(0, half))];
}
export const referenceOf = ({ box, order }) =>
  "nk-" + sha256(Buffer.from(JSON.stringify([box, order.block]))).toString("hex");
export function nearEntry(record = sample, terms = {}, opened = {}) {
  const text = JSON.stringify({
    amount_out: record.payout.amount,
    asset: "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
    chain: "bsc",
    confidential: true,
    destination_tx_hash: record.payout.tx,
    max_amount_in: record.order?.ceiling ?? "3100000000000000000",
    recipient: record.box,
    reference: record.order ? referenceOf(record) : "nk-test",
    type: "withdraw",
    ...terms,
  });
  const opening = "near-intents-agent-api/audit/v1\n" + JSON.stringify({
    action: "execute.receipt",
    createdAt: new Date(record.payout.time * 1000).toISOString(),
    evidenceHash: sha256(Buffer.from(text)).toString("hex"),
    resourceId: "op_" + "t".repeat(43),
    salt: Buffer.alloc(32, 7).toString("base64"),
    ...opened,
  });
  const leaves = Array.from({ length: 11 }, (_, i) => sha256([0], sha256([i])));
  leaves[5] = sha256([0], sha256(Buffer.from(opening)));
  const checkpoint = `api.agentsonintents.com/log\n11\n${root(leaves).toString("base64")}\n`;
  const payload = JSON.stringify({ nonce: "00", checkpoint });
  const signature = sign(
    null,
    Buffer.from("naa-checkpoint-witness/v1/response\n" + payload),
    witness.privateKey,
  );
  return {
    receipt: { version: 1, origin: "api.agentsonintents.com/log", leaf_index: "5", opening, terms: text },
    head: { payload, signature: signature.toString("base64") },
    path: pathTo(leaves, 5).map((p) => p.toString("base64")),
  };
}
