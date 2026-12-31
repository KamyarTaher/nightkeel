// Reads our own loan around each recorded repayment, in the block before it and in its own, and writes evidence/loan.js: what
// was owed, and the health. So "healthy loan" is no word of ours alone. It needs no key and sends nothing.
//
//   node web/loan.mjs set      all recorded repayments
//   node web/loan.mjs check    compares evidence/loan.js with both nodes
//
// Health is the collateral that counts, divided by the debt. Venus reports the distance to a liquidation in dollars, and the
// loan owes USDT only, so its debt is counted at one dollar each, as the watcher does. Only archive nodes know past blocks.
// Exit 0: done. 1: something does not fit. 2: there is nothing to check. 3: a node did not answer.
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import "./chain.js";
import "./evidence/loan.js";
import "./evidence/rescues.js";
import "./reserve.js";

const { NightkeelChain: { NODES, SPARES, Silent, connect }, NightkeelReserve: { usdt, utc } } = globalThis;
export const ARCHIVE = [NODES[1], SPARES[1]]; // two of the four that the judges' page may ask
const COMPTROLLER = "0xfd36e2c2a6789db23113685031d7f16329158384";
const [LIQUIDITY, OWED] = ["0x5ec88c79", "0x95dd9193"]; // getAccountLiquidity(address), borrowBalanceStored(address)
const pad = (address) => address.slice(2).padStart(64, "0");

// The loan at the end of one block, as one node shows it. The health is in thousandths, rounded down.
async function at(ask, { borrower, market }, block) {
  const call = (to, selector) =>
    ask("eth_call", [{ to, data: selector + pad(borrower) }, "0x" + block.toString(16)]);
  const [liquidity, owed] = await Promise.all([call(COMPTROLLER, LIQUIDITY), call(market, OWED)]);
  const word = (data, i) => {
    const text = String(data).slice(2 + 64 * i, 66 + 64 * i);
    if (!/^[0-9a-f]{64}$/.test(text)) throw new Silent("no state for block " + block);
    return BigInt("0x" + text);
  };
  const [code, room, short, debt] = [
    word(liquidity, 0),
    word(liquidity, 1),
    word(liquidity, 2),
    word(owed, 0),
  ];
  if (code !== 0n) throw Error("Venus could not value this loan");
  if (debt === 0n) return { block, debt: "0" };
  return { block, debt: String(debt), health: Number((debt + room - short) * 1000n / debt) };
}

// Every recorded repayment, under its transaction, if both nodes show the same.
export async function loans(nodes, records) {
  if (nodes.length < 2) throw Error("Two nodes are needed");
  const found = await Promise.all(nodes.map((ask) =>
    Promise.all(records.map(async (r) => {
      const [before, after] = await Promise.all(
        [r.rescue.block - 1, r.rescue.block].map((b) => at(ask, r, b)),
      );
      if (BigInt(before.debt) - BigInt(after.debt) <= 0n) {
        throw Error("The debt did not fall in " + r.rescue.tx);
      }
      return [r.rescue.tx, { before, after }];
    }))
  ));
  const [first, ...rest] = found.map(Object.fromEntries);
  if (rest.some((other) => !isDeepStrictEqual(other, first))) throw Error("The nodes disagree");
  return first;
}

async function main([action, ...rest]) {
  const records = globalThis.NightkeelRescues;
  if (rest.length > 0 || !["check", "set"].includes(action)) {
    console.error("node web/loan.mjs check | set");
    return 1;
  }
  if (records.length === 0) {
    console.log("No live rescue is recorded, so there is nothing to check.");
    return 2;
  }
  const now = await loans(ARCHIVE.map((url) => connect(url)), records);
  for (const { rescue } of records) {
    const [before, after] = ["before", "after"].map((part) => now[rescue.tx][part]);
    const show = ({ debt, health }) =>
      `${usdt(debt)} owed, health ${health === undefined ? "none" : health / 1000}`;
    console.log(`${utc(rescue.time)}  before: ${show(before)}  after: ${show(after)}`);
  }
  if (action === "check") {
    const same = isDeepStrictEqual(now, globalThis.NightkeelLoan);
    console.log(same ? "Both nodes show the same." : "This is not what evidence/loan.js says.");
    return same ? 0 : 1;
  }
  const file = new URL("./evidence/loan.js", import.meta.url);
  const [head] = readFileSync(file, "utf8").split("globalThis.NightkeelLoan");
  writeFileSync(file, `${head}globalThis.NightkeelLoan = ${JSON.stringify(now, null, 2)};\n`);
  console.log("Written. Next: node web/render.mjs");
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    return error instanceof Silent ? 3 : 1;
  });
}
