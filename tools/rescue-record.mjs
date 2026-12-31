// The public record of live rescues. Each entry joins three sources: the receipt in NEAR's public log, the transfer on BNB
// Chain, and the repayment at Venus. It needs no key and no wallet, and sends no transaction.
//
//   node tools/rescue-record.mjs check
//   node tools/rescue-record.mjs add FACTORY PAYOUT_TX RESCUE_TX --note "What this run was" [--log FILE] [--receipt FILE]
//   node tools/rescue-record.mjs receipt PAYOUT_TX FILE
//
// `check` compares every entry of web/evidence/ with its sources. `add` writes one, after the same checks. NEAR's log
// takes some minutes, so its receipt can also be added later. That file is what `watcher/owner.ts receipt` wrote.
// `--log` is the watcher's output, which stays private. The block of the decision gives the reference that NEAR's receipt
// has to carry. The watcher's clock gives the times that the chain does not know, and nothing here can confirm them.
// `--ordered UNIX_SECONDS` gives the time of the order alone.
// Two nodes must agree on everything. They are the ones of the judges' page, each with a spare one that is asked if it is
// silent. Choose others with --rpc URL --rpc URL.
// Exit 0: complete. 1: something does not match. 2: there is nothing to check. 3: a source is missing or did not answer.
import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import "../web/chain.js";
import "../web/evidence/near.js";
import "../web/evidence/rescues.js";
import "../web/reserve.js";

const USDT = "0x55d398326f99059ff775485246999027b3197955";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const RESCUED = "0x5162553eb146317a3c4d52ee718c9d47981a726a68236aedd81b4a84980e7d5f";
const BOX_OF = "0xc02848b5"; // boxOf(address,address)

// A source that is not there or did not answer. It proves nothing either way. It is the browser's kind of silence too, so
// that a spare node can speak for a silent one.
export class Missing extends globalThis.NightkeelChain.Silent {
  /** @param {string} [message] */
  constructor(message) {
    super(message);
  }
}
const isMissing = (error) => error instanceof Missing || /^no (receipt|block) for/i.test(error.message);

const lower = (hex) => String(hex).toLowerCase();
const word = (data, i) => BigInt("0x" + data.slice(2 + 64 * i, 66 + 64 * i));
function addressOf(value) {
  if (!/^0x0{24}[0-9a-f]{40}$/.test(lower(value))) throw Error("Not an address: " + value);
  return "0x" + lower(value).slice(26);
}

// What one node says about a payout and the repayment that followed it.
export async function read(rpc, factory, payoutTx, rescueTx) {
  if (BigInt(await rpc("eth_chainId", [])) !== 56n) throw Error("This node is not on BNB Chain");
  async function receipt(tx) {
    const r = await rpc("eth_getTransactionReceipt", [tx]);
    if (!r || lower(r.transactionHash) !== lower(tx)) throw Error("No receipt for " + tx);
    if (r.status !== "0x1") throw Error("This transaction failed: " + tx);
    const block = await rpc("eth_getBlockByNumber", [r.blockNumber, false]);
    if (!block || block.hash !== r.blockHash) throw Error("No block for " + tx);
    return { ...r, tx: lower(tx), block: Number(r.blockNumber), time: Number(block.timestamp) };
  }
  const paid = await receipt(payoutTx);
  const settled = await receipt(rescueTx);

  // Anyone can emit an event of this name, so the box must be the one our factory names for this loan.
  const events = settled.logs.filter((l) => l.topics[0] === RESCUED);
  if (events.length !== 1) throw Error("Expected one Rescued event, found " + events.length);
  const [event] = events;
  const [box, borrower, market] = [
    lower(event.address),
    addressOf(event.topics[1]),
    addressOf(event.topics[2]),
  ];
  const call = {
    to: lower(factory),
    data: BOX_OF + [borrower, market].map((a) => a.slice(2).padStart(64, "0")).join(""),
  };
  if (addressOf(await rpc("eth_call", [call, "latest"])) !== box) {
    throw Error("The factory names another box for this loan");
  }
  const credits = paid.logs.filter((l) =>
    lower(l.address) === USDT && l.topics[0] === TRANSFER && addressOf(l.topics[2]) === box
  );
  if (credits.length !== 1) throw Error("Expected one USDT transfer into the box, found " + credits.length);

  return {
    borrower,
    market,
    box,
    factory: lower(factory),
    payout: {
      tx: paid.tx,
      from: addressOf(credits[0].topics[1]),
      amount: word(credits[0].data, 0).toString(),
      block: paid.block,
      time: paid.time,
    },
    rescue: {
      tx: settled.tx,
      caller: lower(settled.from),
      repaid: word(event.data, 0).toString(),
      returned: word(event.data, 1).toString(),
      block: settled.block,
      time: settled.time,
    },
  };
}

// The same answer from every node, or an error.
export async function agreed(nodes, ...transactions) {
  if (nodes.length < 2) throw Error("Two nodes are needed");
  const [first, ...rest] = await Promise.all(nodes.map((rpc) => read(rpc, ...transactions)));
  if (rest.some((other) => !isDeepStrictEqual(other, first))) throw Error("The nodes disagree");
  return first;
}

const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
// What the watcher writes on an order, from the box and the block in which it decided. See watcher/health.ts.
const referenceOf = (box, block) => "nk-" + sha256(Buffer.from(JSON.stringify([box, block]))).toString("hex");

// What the watcher's log says about this rescue: the decision, and when the watcher itself saw each step.
function fromLog(text, { box, payout, rescue }) {
  const events = text.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
  const landed = events.findIndex((e) => e.event === "landed" && e.tx === payout.tx);
  const ordered = events.slice(0, Math.max(landed, 0)).findLast((e) => e.event === "ordered");
  const accepted = events.find((e) => e.event === "accepted" && e.key === ordered?.key); // none if the answer was lost
  const settled = events.find((e) => e.event === "settled" && e.tx === rescue.tx);
  if (!ordered || !settled) throw Error("This log does not follow the rescue to its end");
  if (referenceOf(box, ordered.block) !== "nk-" + ordered.key) throw Error("This log is about another box");
  const called = events.slice(landed).find((e) => e.event === "settling"); // none if somebody else settled it
  const seconds = (e) => Math.floor(Date.parse(e.at) / 1000);
  return {
    orderedAt: ordered.unix,
    order: { block: ordered.block, ceiling: ordered.ceiling },
    seen: {
      ...(accepted ? { accepted: seconds(accepted) } : {}),
      credit: seconds(events[landed]),
      ...(called ? { called: seconds(called) } : {}),
      settled: seconds(settled),
    },
  };
}
// The part of an entry that web/reserve.js does not know: the decision, and the watcher's own clock.
function disorder({ orderedAt, order, seen, payout, rescue }) {
  if (order === undefined && seen === undefined) return [];
  const whole = (value) => Number.isSafeInteger(value) && value > 0;
  const { accepted = orderedAt, credit, called = credit, settled } = seen ?? {};
  if (
    !whole(order?.block) || !/^[1-9]\d{0,40}$/.test(order.ceiling) ||
    ![orderedAt, accepted, credit, called, settled].every(whole)
  ) return ["the watcher's part is incomplete"];
  const found = [];
  if (order.block >= payout.block) found.push("the payout is older than the decision");
  if (BigInt(order.ceiling) < BigInt(payout.amount)) found.push("the payout is above its ceiling");
  // Two clocks are at work here, and a few seconds between them are normal.
  const steps = [orderedAt, accepted, payout.time, credit, called, rescue.time, settled];
  if (steps.some((at, i) => i > 0 && at < steps[i - 1] - 10)) found.push("the times are out of order");
  return found;
}

// A new entry, ready to publish. `log` is the text of the watcher's log, and `orderedAt` the time of the order without it.
export async function entry(nodes, factory, payoutTx, rescueTx, about) {
  const { note, orderedAt, log } = about;
  const chain = await agreed(nodes, factory, payoutTx, rescueTx);
  const own = log !== undefined ? fromLog(log, chain) : orderedAt !== undefined ? { orderedAt } : {};
  const record = { ...chain, note, ...own };
  const wrong = [...globalThis.NightkeelReserve.problems(record), ...disorder(record)];
  if (wrong.length > 0) throw Error("This entry does not add up: " + wrong.join(", "));
  return record;
}

// Every difference between the published entries and the chain.
export async function differences(nodes, records) {
  const found = [];
  for (const [i, record] of records.entries()) {
    const say = (text) => found.push(`Entry ${i + 1}: ${text}`);
    const wrong = globalThis.NightkeelReserve.problems(record);
    wrong.forEach(say);
    if (wrong.length > 0) continue;
    try {
      const chain = await agreed(nodes, record.factory, record.payout.tx, record.rescue.tx);
      const { note: _note, orderedAt: _orderedAt, order: _order, seen: _seen, ...published } = record;
      if (!isDeepStrictEqual(published, chain)) say("differs from the chain");
    } catch (error) {
      say(error.message);
    }
  }
  return found;
}

export function source(records) {
  return "// Live rescues on BNB Chain, oldest first. Only tools/rescue-record.mjs writes here, from the receipts of two nodes.\n" +
    "// Empty means that no live rescue has run. A simulated one never belongs in this file.\n" +
    `globalThis.NightkeelRescues = ${JSON.stringify(records, null, 2)};\n`;
}

// --- NEAR's public log ---

const WITNESS = "https://api.agentsonintents.com/tee/witness";
const TILES = "https://log.agentsonintents.com/tile/";

// The hashes that lead from one leaf to the root of a log with `size` leaves, as in RFC 9162. The log hands them out in
// tiles: 256 neighbours of every eighth level. `tile(level, number, width)` fetches the first `width` of one of them.
export async function pathOf(index, size, tile) {
  const parent = (left, right) => sha256(Buffer.of(1), left, right);
  const tiles = new Map();
  // The hash over `count` leaves from `first` on. A full power of two is in a tile, or a few steps above one.
  async function over(first, count) {
    const half = 2 ** Math.ceil(Math.log2(count) - 1);
    if (half * 2 !== count) {
      return parent(await over(first, half), await over(first + half, count - half));
    }
    const level = Math.floor(Math.log2(count) / 8);
    const under = 256 ** level;
    const at = first / under;
    const number = Math.floor(at / 256);
    const name = `${level}/${number}`;
    if (!tiles.has(name)) {
      tiles.set(name, tile(level, number, Math.min(256, Math.floor(size / under) - 256 * number)));
    }
    const all = await tiles.get(name);
    let hashes = Array.from(
      { length: count / under },
      (_, i) => all.subarray(32 * (at % 256 + i)).subarray(0, 32),
    );
    while (hashes.length > 1) {
      hashes = hashes.flatMap((left, i) => i % 2 === 0 ? [parent(left, hashes[i + 1])] : []);
    }
    return hashes[0];
  }
  const path = [];
  for (let [first, count] = [0, size]; count > 1;) {
    const half = 2 ** Math.ceil(Math.log2(count) - 1);
    const left = index < first + half;
    path.unshift(await (left ? over(first + half, count - half) : over(first, half)));
    [first, count] = left ? [first, half] : [first + half, count - half];
  }
  return path;
}

// Everything that a later check needs, without asking NEAR again: the receipt, the state of the log as its witness signed
// it just now, and the hashes between the two. web/chain.js verifies all three.
export async function prove({ version, origin, leaf_index, opening, terms }, http = fetch) {
  // Nothing if this address does not exist.
  async function get(url) {
    const reply = await http(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    })
      .catch(() => undefined);
    if (reply?.status === 404) return undefined;
    if (!reply?.ok) throw new Missing(new URL(url).host + " did not answer");
    return Buffer.from(await reply.arrayBuffer());
  }
  const nonce = randomBytes(32).toString("hex");
  const head = await get(`${WITNESS}?nonce=${nonce}`);
  if (!head) throw new Missing("NEAR's witness is not there");
  const { payload, signature } = JSON.parse(String(head));
  const said = JSON.parse(payload);
  if (said.nonce !== nonce) throw Error("NEAR's witness answered another question");
  const size = Number(said.checkpoint.split("\n")[1]);
  if (!(Number(leaf_index) < size)) throw new Missing("NEAR's witness has not signed this receipt yet");

  async function tile(level, number, width) {
    const groups = String(number).padStart(3 * Math.ceil(String(number).length / 3), "0").match(/.../g);
    const name = TILES + [level, ...groups.map((g, i) => i < groups.length - 1 ? "x" + g : g)].join("/");
    // A tile that has filled up since has no partial form any more.
    const data = (width < 256 ? await get(`${name}.p/${width}`) : undefined) ?? await get(name);
    if (!data || data.length < 32 * width) throw new Missing("NEAR's log does not hand out this part yet");
    return data;
  }
  const path = await pathOf(Number(leaf_index), size, tile);
  return {
    receipt: { version, origin, leaf_index, opening, terms },
    head: { payload, signature },
    path: path.map((hash) => hash.toString("base64")),
  };
}

// --- The three sources together ---

const doubts = {
  box: "the factory names another box for this loan",
  payout: "the transfer into the box is another one",
  sender: "the money came from somebody else",
  debt: "Venus recorded another repayment",
  rest: "something else came out of the box",
};
// One entry against its sources. `wrong` contradicts it, `open` could not be asked, and `said` is what they confirm. It
// holds only if the first two are empty. `key` is the witness's, for a test with a log of its own.
export async function join(record, proof, nodes, key) {
  const { NightkeelChain: { ask, logged }, NightkeelReserve: { problems, steps, usdt, utc } } = globalThis;
  const [open, said] = [[], []];
  const wrong = problems(record);
  if (wrong.length === 0) wrong.push(...disorder(record));
  if (wrong.length > 0) return { wrong, open, said };

  if (!proof) open.push("NEAR's receipt is missing");
  else {
    try {
      const { terms, at, names } = await logged(record, proof, key);
      said.push(
        `NEAR logged a confidential payout of ${usdt(terms.amount_out)} to the box at ${
          utc(Date.parse(at) / 1000)
        }`,
      );
      said.push(
        names
          ? "NEAR's receipt names this very transaction"
          : "NEAR's receipt names no transaction. Box, amount and reference tie it to this one, which is circumstantial",
      );
      if (record.order === undefined) {
        open.push("without the watcher's decision, NEAR's reference proves nothing");
      } else if (terms.reference !== referenceOf(record.box, record.order.block)) {
        wrong.push("NEAR's receipt belongs to another order");
      } else if (terms.max_amount_in !== record.order.ceiling) {
        wrong.push("NEAR's receipt names another ceiling");
      } else said.push(`its reference is the one of the decision in block ${record.order.block}`);
    } catch (error) {
      wrong.push("NEAR's receipt: " + error.message);
    }
  }

  const { answers, checks } = await ask(record, nodes);
  checks.filter(({ state }) => state === "wrong").forEach(({ name }) => wrong.push(doubts[name]));
  for (const error of answers.filter((a) => a instanceof Error)) {
    (isMissing(error) ? open : wrong).push(error.message);
  }
  if (checks.every(({ state }) => state === "ok")) {
    const [{ venus, rescue }] = answers;
    said.push(
      `${
        usdt(record.payout.amount)
      } reached the box in block ${record.payout.block}, and not from the borrower`,
    );
    said.push(
      `Venus took ${usdt(venus.repaid)} from the box for this loan, and ${usdt(venus.left)} is still owed`,
    );
    said.push(`${usdt(rescue.returned)} went back to the borrower`);
  }
  const seen = steps(record).map(([what, after]) => `${what} ${after} s`);
  if (seen.length > 0) said.push("after the order, partly by the watcher's own clock: " + seen.join(", "));
  return { wrong, open, said };
}

// A payout, a repayment or a receipt that stands in two entries. A receipt can be shown again and again, so it counts once.
function reused(records, proofs) {
  const id = (record) => {
    const { opening } = proofs[record.payout.tx]?.receipt ?? {};
    return opening && JSON.parse(opening.slice(opening.indexOf("{"))).resourceId;
  };
  const found = [];
  const uses = [["payout", (r) => r.payout.tx], ["repayment", (r) => r.rescue.tx], ["receipt of NEAR", id]];
  for (const [what, of] of uses) {
    const values = records.map(of);
    values.forEach((value, i) => {
      if (value !== undefined && values.indexOf(value) < i) {
        found.push(`the ${what} of entry ${i + 1} counts already`);
      }
    });
  }
  return found;
}

// All entries, and the exit code for them.
export async function verdict(records, proofs, nodes, key) {
  const lines = [];
  let code = 0;
  for (const [i, record] of records.entries()) {
    const { wrong, open, said } = await join(record, proofs[record?.payout?.tx], nodes, key);
    const word = wrong.length > 0 ? "DOES NOT MATCH" : open.length > 0 ? "INCOMPLETE" : "complete";
    lines.push(`Entry ${i + 1}: ${word}`);
    for (const [mark, texts] of [["WRONG", wrong], ["OPEN ", open], ["ok   ", said]]) {
      new Set(texts).forEach((text) => lines.push(`  ${mark} ${text}`)); // two nodes often say the same
    }
    if (wrong.length > 0) code = 1;
    else if (open.length > 0 && code === 0) code = 3;
  }
  if (code !== 1) {
    const twice = reused(records, proofs);
    if (twice.length > 0) code = 1;
    twice.forEach((text) => lines.push("  WRONG " + text));
  }
  return { code, text: lines.join("\n") };
}

function connect(url, http = (...request) => fetch(...request)) {
  return async (method, params) => {
    const answer = await http(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    }).then((reply) => reply.json(), () => undefined).catch(() => undefined);
    if (answer?.result === undefined) {
      throw new Missing(`${new URL(url).host}: ${answer?.error?.message ?? "no answer"}`);
    }
    return answer.result;
  };
}

// The two voices of the judges' page: a node, and a spare one that speaks for it once it is silent.
export function voices(http) {
  const { NODES, SPARES, either } = globalThis.NightkeelChain;
  return NODES.map((url, i) => either(connect(url, http), connect(SPARES[i], http)));
}

async function main() {
  const { values, positionals: [action, ...rest] } = parseArgs({
    allowPositionals: true,
    options: {
      rpc: { type: "string", multiple: true },
      note: { type: "string" },
      ordered: { type: "string" },
      log: { type: "string" },
      receipt: { type: "string" },
    },
  });
  if (values.rpc && new Set(values.rpc.map((url) => new URL(url).host)).size < 2) {
    throw Error("Two different nodes are needed");
  }
  const nodes = values.rpc?.map((url) => connect(url)) ?? voices();
  const [records, proofs] = [globalThis.NightkeelRescues, globalThis.NightkeelReceipts];
  const proven = async (file) => await prove(JSON.parse(readFileSync(file, "utf8")));

  // Shows the whole record as it would be, and writes it unless something contradicts it.
  async function publish(nextRecords, nextProofs) {
    const { code, text } = await verdict(nextRecords, nextProofs, nodes);
    console.log(text);
    if (code === 1) return code;
    const near = new URL("../web/evidence/near.js", import.meta.url);
    const [head] = readFileSync(near, "utf8").split("globalThis.NightkeelReceipts");
    writeFileSync(near, `${head}globalThis.NightkeelReceipts = ${JSON.stringify(nextProofs, null, 2)};\n`);
    writeFileSync(new URL("../web/evidence/rescues.js", import.meta.url), source(nextRecords));
    console.log("Written. Next: node web/loan.mjs set, web/evidence/observer.js, then node web/render.mjs");
    return code;
  }

  if (action === "check" && rest.length === 0) {
    if (records.length === 0) {
      console.log("No live rescue is recorded, so there is nothing to check.");
      return 2;
    }
    const { code, text } = await verdict(records, proofs, nodes);
    console.log(text);
    return code;
  }
  if (action === "add" && rest.length === 3 && values.note) {
    const orderedAt = values.ordered === undefined ? undefined : Number(values.ordered);
    const log = values.log === undefined ? undefined : readFileSync(values.log, "utf8");
    const record = await entry(nodes, ...rest, { note: values.note, orderedAt, log });
    const proof = values.receipt === undefined ? {} : { [record.payout.tx]: await proven(values.receipt) };
    return await publish([...records, record], { ...proofs, ...proof });
  }
  if (action === "receipt" && rest.length === 2) {
    const tx = lower(rest[0]);
    if (!records.some((r) => r.payout.tx === tx)) throw Error("No entry has this payout");
    return await publish(records, { ...proofs, [tx]: await proven(rest[1]) });
  }
  console.error("Usage: see the first lines of tools/rescue-record.mjs");
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main().catch((error) => {
    console.error(error.message);
    return isMissing(error) ? 3 : 1;
  });
}
