// Writes the public ends of our own live run into evidence/trail.js: what went from the reserve's wallet to NEAR, and what
// came back. Every amount and time is read from two BNB Chain nodes. It needs no key and sends nothing.
//
//   node web/trail.mjs set WALLET TX [TX …]    all transfers of the reserve, in any order
//   node web/trail.mjs check                   compares evidence/trail.js with both nodes
//
// Leave out what did not go into the reserve, such as the payment that opens the account at NEAR. After it, look at the
// sentences in evidence/observer.js, and then run node web/render.mjs.
// Exit 0: done. 1: something does not fit. 2: there is nothing to check. 3: a node did not answer.
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import "./chain.js";
import "./evidence/trail.js";
import "./reserve.js";

const { NightkeelChain: { NODES, Silent, connect }, NightkeelReserve: { BRIDGE, usdt, utc } } = globalThis;
const USDT = "0x55d398326f99059ff775485246999027b3197955";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const lower = (hex) => String(hex).toLowerCase();
const party = (topic) => "0x" + lower(topic).slice(26);

// The one transfer of USDT between this wallet and somebody else in a transaction, as one node shows it.
async function read(ask, wallet, tx) {
  const receipt = await ask("eth_getTransactionReceipt", [tx]);
  if (!receipt) throw new Silent("no receipt for " + tx);
  if (receipt.status !== "0x1") throw Error("this transaction failed: " + tx);
  const block = await ask("eth_getBlockByNumber", [receipt.blockNumber, false]);
  if (!block || block.hash !== receipt.blockHash) throw new Silent("no block for " + tx);
  const found = receipt.logs.filter((l) => lower(l.address) === USDT && lower(l.topics[0]) === TRANSFER)
    .map((l) => ({ from: party(l.topics[1]), to: party(l.topics[2]), amount: BigInt(l.data).toString() }))
    .filter(({ from, to }) => (from === wallet) !== (to === wallet));
  if (found.length !== 1) {
    throw Error(`${tx} holds ${found.length} transfers of USDT with this wallet, not one`);
  }
  const [{ from, to, amount }] = found;
  const way = from === wallet ? "in" : "out";
  if (way === "out" && from !== BRIDGE) {
    throw Error(`${tx} brings USDT from somebody else than NEAR's bridge`);
  }
  return {
    way,
    tx,
    other: way === "in" ? to : from,
    amount,
    block: Number(receipt.blockNumber),
    time: Number(block.timestamp),
  };
}

// All transfers, oldest first, if both nodes show the same.
export async function trail(nodes, wallet, transactions) {
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) throw Error("Not an address: " + wallet);
  const wrong = transactions.find((tx) => !/^0x[0-9a-f]{64}$/.test(tx));
  if (wrong !== undefined || transactions.length === 0) throw Error("Not a transaction: " + wrong);
  if (new Set(transactions).size < transactions.length) throw Error("A transaction is named twice");
  if (nodes.length < 2) throw Error("Two nodes are needed");
  const [first, ...rest] = await Promise.all(
    nodes.map((ask) => Promise.all(transactions.map((tx) => read(ask, wallet, tx)))),
  );
  if (rest.some((other) => !isDeepStrictEqual(other, first))) throw Error("The nodes disagree");
  return { wallet, transfers: first.toSorted((a, b) => a.block - b.block) };
}

async function main([action, ...rest]) {
  const nodes = NODES.map((url) => connect(url));
  const show = ({ transfers }) =>
    transfers.forEach(({ way, amount, time, tx }) => {
      console.log(`${utc(time)}  ${way === "in" ? "to NEAR  " : "from NEAR"}  ${usdt(amount)}  ${tx}`);
    });
  if (action === "check" && rest.length === 0) {
    const { wallet, transfers } = globalThis.NightkeelTrail;
    if (transfers.length === 0) {
      console.log("No trail is written down, so there is nothing to check.");
      return 2;
    }
    const now = await trail(nodes, wallet, transfers.map(({ tx }) => tx));
    show(now);
    const same = isDeepStrictEqual(now, { wallet, transfers });
    console.log(same ? "Both nodes show the same." : "This is not what evidence/trail.js says.");
    return same ? 0 : 1;
  }
  if (action === "set" && rest.length > 1) {
    const [wallet, ...transactions] = rest.map(lower);
    const now = await trail(nodes, wallet, transactions);
    show(now);
    const file = new URL("./evidence/trail.js", import.meta.url);
    const [head] = readFileSync(file, "utf8").split("globalThis.NightkeelTrail");
    writeFileSync(file, `${head}globalThis.NightkeelTrail = ${JSON.stringify(now, null, 2)};\n`);
    console.log("Written. Next: the sentences in web/evidence/observer.js, then node web/render.mjs");
    return 0;
  }
  console.error("node web/trail.mjs check | set WALLET TX [TX …]");
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    return error instanceof Silent ? 3 : 1;
  });
}
