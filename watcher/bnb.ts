// The live side of `Chain`: the loan at Venus, the payout in the box, and the call that settles it. What the watcher
// decides on has to come from both nodes. The box call needs only one, because the contract checks everything again.
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import process from "node:process";
import { isDeepStrictEqual, promisify } from "node:util";
import { type Order, type Snapshot, WAD } from "./health.ts";
import { keccak256 } from "./keccak.ts";
import type { Log } from "./near.ts";
import { BSC_USDT, type Clock } from "./oneclick.ts";
import type { Chain } from "./worker.ts";

// Venus Core Pool on BNB Chain.
export const COMPTROLLER = "0xfd36e2c2a6789db23113685031d7f16329158384";
export const VUSDT = "0xfd5840cd36d94d7229439859c0112a4185bc0255";
const CHAIN_ID = 56;
const LOG_SPAN = 3000; // blocks in one search. Public nodes refuse long ones

export function address(value: unknown): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw Error("Invalid address");
  return value.toLowerCase();
}
function bytes(hex: unknown): Buffer {
  if (typeof hex !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(hex)) throw Error("Invalid hex data");
  return Buffer.from(hex.slice(2), "hex");
}
function whole(value: unknown): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) throw Error("Invalid number");
  return BigInt(value);
}
const word = (value: string | bigint): string =>
  (typeof value === "bigint" ? value.toString(16) : address(value).slice(2)).padStart(64, "0");
const hex = (value: number) => "0x" + value.toString(16);
export const most = (values: bigint[]) => values.reduce((a, b) => a > b ? a : b);
export const least = (values: bigint[]) => values.reduce((a, b) => a < b ? a : b);

const hash = (signature: string) => keccak256(Buffer.from(signature));
const selector = (signature: string) => hash(signature).slice(0, 10);
export const TRANSFER = hash("Transfer(address,address,uint256)");
export const RESCUED = hash("Rescued(address,address,uint256,uint256)");
export function calldata(signature: string, ...args: (string | bigint)[]): string {
  return selector(signature) + args.map(word).join("");
}
function decode(data: unknown): bigint[] {
  const text = bytes(data).toString("hex");
  if (text.length === 0 || text.length % 64 !== 0) throw Error("Unexpected answer from a contract");
  return text.match(/.{64}/g)!.map((w) => BigInt("0x" + w));
}
const reasons = new Map(
  [
    "Expired()",
    "BelowMinimum(uint256)",
    "LiquidityCheckFailed(uint256,uint256,uint256)",
    "RepayFailed(uint256)",
  ]
    .map((signature) => [selector(signature), signature.split("(")[0]]),
);

export type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

// Only the host appears in an error. The rest of a node's address often holds a key.
export function node(url: string, http: typeof fetch = fetch): Rpc {
  const { host } = new URL(url);
  return async (method, params) => {
    const reply = await http(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    }).catch(() => {
      throw Error(`${host}, ${method}: no answer`);
    });
    const answer = await reply.json().catch(() => undefined);
    if (answer?.result === undefined) {
      const { message = "HTTP " + reply.status, data = "" } = answer?.error ?? {};
      throw Error(`${host}, ${method}: ${reasons.get(String(data).slice(0, 10)) ?? message}`);
    }
    return answer.result;
  };
}

// CREATE2 with a zero salt, as RescueBoxFactory does it.
export function create2(deployer: string, initCode: string): string {
  const parts = "0xff" + address(deployer).slice(2) + word(0n) + keccak256(bytes(initCode)).slice(2);
  return "0x" + keccak256(bytes(parts)).slice(26);
}
// The box of one loan, computed here. A node that is asked for it learns which loan has a helper.
export function boxAddress(factory: string, borrower: string, boxCreationCode: string): string {
  return create2(factory, boxCreationCode + word(borrower) + word(VUSDT));
}

// What `forge build` writes for a contract, as far as it is needed here.
export type Build = {
  bytecode: { object: string };
  deployedBytecode: {
    object: string;
    immutableReferences?: Record<string, { start: number; length: number }[]>;
  };
};
// The factory's code once it is deployed for Venus. The compiler leaves the comptroller's address open.
export function factoryCode({ deployedBytecode: { object, immutableReferences = {} } }: Build): string {
  const code = bytes(object);
  for (const { start } of Object.values(immutableReferences).flat()) {
    code.write(word(COMPTROLLER), start, "hex");
  }
  return "0x" + code.toString("hex");
}

// Both contracts as `forge build` left them in this repository.
export function builds(): { factory: Build; box: Build } {
  const read = (name: string) =>
    JSON.parse(readFileSync(new URL(`../spike/out/RescueBox.sol/${name}.json`, import.meta.url), "utf8"));
  return { factory: read("RescueBoxFactory"), box: read("RescueBox") };
}
// Every node has to show the factory of that build, on BNB Chain. A box of any other contract could keep the money.
export async function checkFactory(nodes: readonly Rpc[], factory: string, expected: string): Promise<void> {
  for (const rpc of nodes) {
    if (whole(await rpc("eth_chainId", [])) !== BigInt(CHAIN_ID)) throw Error("A node is not on BNB Chain");
    if (String(await rpc("eth_getCode", [factory, "latest"])).toLowerCase() !== expected) {
      throw Error("The factory is not the one built here");
    }
  }
}

export type Transaction = Readonly<
  { chainId: number; nonce: number; gasPrice: bigint; gas: bigint; to: string; data: string }
>;
export interface Signer {
  readonly address: string;
  sign(tx: Transaction): Promise<string>; // the signed transaction. Nothing is sent
}

// With every field given, cast asks no node. The address below would answer nothing if a later version tried.
export function castArguments(tx: Transaction): string[] {
  const fields = {
    chain: tx.chainId,
    nonce: tx.nonce,
    "gas-price": tx.gasPrice,
    "gas-limit": tx.gas,
    value: 0,
    "rpc-url": "http://127.0.0.1:9",
  };
  return [
    "mktx",
    tx.to,
    tx.data,
    "--legacy",
    ...Object.entries(fields).flatMap(([name, value]) => ["--" + name, String(value)]),
  ];
}
// Foundry's cast signs, so the key stays in its encrypted keystore and never enters this process.
export async function castSigner(keystore: string, passwordFile: string): Promise<Signer> {
  const run = promisify(execFile);
  const wallet = ["--keystore", resolve(keystore), "--password-file", resolve(passwordFile)];
  // Only the path is handed on. cast would read a price, a chain or a sender from other variables.
  const options = { cwd: tmpdir(), env: { PATH: process.env.PATH }, timeout: 10_000 };
  const cast = async (args: string[]) => (await run("cast", [...args, ...wallet], options)).stdout.trim();
  return {
    address: address(await cast(["wallet", "address"])),
    sign: (tx) => cast(castArguments(tx)),
  };
}

type Entry = { address: string; topics: string[]; data: string; block: number; index: number; tx: string };
type Json = Record<string, unknown>;

function entry(value: unknown): Entry {
  const log = value as Json;
  return {
    address: address(log.address),
    topics: (log.topics as string[]).map((t) => t.toLowerCase()),
    data: String(log.data).toLowerCase(),
    block: Number(whole(log.blockNumber)),
    index: Number(whole(log.logIndex)),
    tx: String(log.transactionHash).toLowerCase(),
  };
}

// Without `approved` it reads, and refuses to send. `since` is the block in which the open order was decided.
export function bnbChain(
  {
    nodes,
    factory,
    borrower,
    box,
    signer,
    since,
    clock,
    approved = false,
    maxFee = 10n ** 15n,
    log = () => {},
  }: {
    nodes: readonly [Rpc, Rpc];
    factory: string;
    borrower: string;
    box: string;
    signer: Signer;
    since: () => number;
    clock: Clock;
    approved?: boolean;
    maxFee?: bigint; // the most that one box call may cost, in wei. The default is 0.001 BNB
    log?: Log;
  },
) {
  let last: { nonce: number; gasPrice: bigint } | undefined; // our latest box call, to replace it if it gets stuck

  const both = <T>(ask: (rpc: Rpc) => Promise<T>) => Promise.all(nodes.map(ask));
  // What the nodes answer, as long as one of them does.
  async function some<T>(ask: (rpc: Rpc) => Promise<T>): Promise<Awaited<T>[]> {
    const answers = await Promise.allSettled(nodes.map(ask));
    const good = answers.flatMap((a) => a.status === "fulfilled" ? [a.value] : []);
    if (good.length > 0) return good;
    throw Error(answers.map((a) => (a as PromiseRejectedResult).reason.message).join("; "));
  }
  const view = async (rpc: Rpc, to: string, signature: string, args: (string | bigint)[], block = "latest") =>
    decode(await rpc("eth_call", [{ to, data: calldata(signature, ...args) }, block]));
  async function header(rpc: Rpc, block: string) {
    const found = await rpc("eth_getBlockByNumber", [block, false]) as Json | null;
    if (!found) throw Error("A node does not have this block");
    return { number: Number(whole(found.number)), time: Number(whole(found.timestamp)) };
  }
  // The last block that both nodes call final. What it holds cannot be undone.
  const final = async () =>
    Math.min(...(await both((rpc) => header(rpc, "finalized"))).map(({ number }) => number));

  // For the log only, so a node that does not answer costs nothing.
  const blockTime = (block: number) =>
    some((rpc) => header(rpc, hex(block))).then(([{ time }]) => time, () => undefined);

  // The first final log that fits and that both nodes confirm. One node is enough to point at a transaction, because
  // public nodes often refuse to search. Both have to show the same receipt for it.
  async function find(
    contract: string,
    topics: (string | null)[],
    from: number,
    accept: (values: bigint[]) => boolean,
  ) {
    const fits = (l: Entry) =>
      l.address === contract && topics.every((t, i) => t === null || l.topics[i] === t) &&
      accept(decode(l.data));
    const end = await final();
    for (let start = from; start <= end; start += LOG_SPAN) {
      const range = { fromBlock: hex(start), toBlock: hex(Math.min(start + LOG_SPAN - 1, end)) };
      const answers = await some((rpc) => rpc("eth_getLogs", [{ address: contract, topics, ...range }]));
      const hits = (answers.flat() as unknown[]).map(entry).filter(fits)
        .sort((a, b) => a.block - b.block || a.index - b.index);
      for (const tx of new Set(hits.map((l) => l.tx))) {
        const [a, b] = await both(async (rpc) => {
          const receipt = await rpc("eth_getTransactionReceipt", [tx]) as Json | null;
          return receipt && {
            good: receipt.status === "0x1",
            block: Number(whole(receipt.blockNumber)),
            hash: receipt.blockHash,
            logs: (receipt.logs as unknown[]).map(entry),
          };
        });
        if (!a?.good || a.block > end || !isDeepStrictEqual(a, b)) continue;
        const found = a.logs.find(fits);
        if (found) return { ...found, values: decode(found.data) };
      }
    }
    return undefined;
  }

  // Signs, and reads back that the signed text holds our call. Nothing is sent.
  async function signed(tx: Transaction): Promise<string> {
    const raw = (await signer.sign(tx)).toLowerCase();
    if (!raw.includes(tx.to.slice(2)) || !raw.includes(tx.data.slice(2))) {
      throw Error("The signer returned another transaction");
    }
    return raw;
  }

  const chain: Chain = {
    // Too small a transfer is a gift from a stranger. Taking it for the payout would stop the rescue.
    async credit(order) {
      const topics = [TRANSFER, null, "0x" + word(box)];
      const found = await find(BSC_USDT, topics, since() + 1, ([amount]) => amount >= order.amount);
      if (!found) return undefined;
      const [amount] = found.values;
      log("landed", { tx: found.tx, block: found.block, time: await blockTime(found.block), amount });
      return { to: "0x" + found.topics[2].slice(26), token: found.address, amount, block: found.block };
    },

    // A box always settles all it holds. An event below the payout came before it.
    async rescued(credit) {
      const topics = [RESCUED, "0x" + word(borrower), "0x" + word(VUSDT)];
      const found = await find(
        box,
        topics,
        credit.block,
        ([repaid, returned]) => repaid + returned >= credit.amount,
      );
      if (!found) return undefined;
      const [repaid, returned] = found.values;
      log("settled", {
        tx: found.tx,
        block: found.block,
        time: await blockTime(found.block),
        repaid,
        returned,
      });
      return { repaid, returned, block: found.block };
    },

    // Asks for the whole payout to reach the debt, and for a loan that is out of danger afterwards. If the contract
    // would refuse, nothing is sent, the money stays in the box and the next step tries again.
    async rescue(order: Order) {
      if (approved !== true) throw Error("Live transactions have not been approved");
      const [balances, debts, heads, nonces, prices] = await Promise.all([
        some((rpc) => view(rpc, BSC_USDT, "balanceOf(address)", [box])),
        some((rpc) => view(rpc, VUSDT, "borrowBalanceStored(address)", [borrower])),
        some((rpc) => header(rpc, "latest")),
        some((rpc) => rpc("eth_getTransactionCount", [signer.address, "latest"])),
        some((rpc) => rpc("eth_gasPrice", [])),
      ]);
      // Settled already, by an earlier call of ours or by somebody else. Its event only has to become final.
      if (balances.every(([balance]) => balance === 0n)) return;

      // The checked call refuses a loan that has been closed. The plain one gives the money back to the borrower.
      const closed = debts.every(([debt]) => debt === 0n);
      const debt = least(debts.map(([d]) => d));
      const data = closed ? calldata("rescue(address,address)", borrower, VUSDT) : calldata(
        "rescueChecked(address,address,uint256,uint256,uint256)",
        borrower,
        VUSDT,
        debt < order.amount ? debt : order.amount,
        most([WAD, debt / 1000n]), // at least 1 USD of room afterwards, or a thousandth of a larger debt
        BigInt(Math.max(...heads.map(({ time }) => time)) + 60),
      );
      const call = { from: signer.address, to: factory, data };
      // On the last block and not on what is pending, where a stuck call of ours has already emptied the box.
      const gas = most((await some((rpc) => rpc("eth_estimateGas", [call, "latest"]))).map(whole)) * 5n / 4n;

      // Always the first unused nonce. A second call then replaces a stuck one, and only one of them can be mined.
      // Nodes want a replacement to pay at least 10% more. Above the limit it is still tried, at the limit.
      const nonce = Number(most(nonces.map(whole)));
      const raised = last?.nonce === nonce ? last.gasPrice * 5n / 4n : 0n;
      const gasPrice = least([most([raised, 2n * most(prices.map(whole))]), maxFee / gas]);
      const raw = await signed({ chainId: CHAIN_ID, nonce, gasPrice, gas, to: factory, data });
      const tx = keccak256(bytes(raw));
      last = { nonce, gasPrice };
      log("settling", { tx, nonce, gas, gasPrice });
      await some((rpc) => rpc("eth_sendRawTransaction", [raw]));

      for (let i = 0; i < 30; i++) {
        await clock.sleep(500);
        const receipts = await some((rpc) => rpc("eth_getTransactionReceipt", [tx])) as (Json | null)[];
        const receipt = receipts.find((r) => r !== null);
        if (receipt && receipt.status !== "0x1") log("box call failed", { tx });
        if (receipt && (receipt.status !== "0x1" || Number(whole(receipt.blockNumber)) <= await final())) {
          return;
        }
      }
    },
  };

  return {
    ...chain,

    // The loan in the same block of both nodes, a second old, so that every server behind a public address has it. The
    // block's own time dates the reading, and a node that has stopped cannot pass for a fresh one. Venus gives the
    // distance to liquidation in USD. With the debt added back, that is the weighted collateral, at 1 USD per USDT and
    // with USDT as the only debt.
    async loan(): Promise<Snapshot[]> {
      const heads = await both(async (rpc) => Number(whole(await rpc("eth_blockNumber", []))));
      const block = Math.min(...heads) - 2;
      return await both(async (rpc) => {
        const [{ time }, [code, room, shortfall], [debt]] = await Promise.all([
          header(rpc, hex(block)),
          view(rpc, COMPTROLLER, "getAccountLiquidity(address)", [borrower], hex(block)),
          view(rpc, VUSDT, "borrowBalanceStored(address)", [borrower], hex(block)),
        ]);
        if (code !== 0n) throw Error("Venus cannot value this loan now");
        return { block, observedAt: time * 1000, weighted: debt + room - shortfall, debt };
      });
    },

    // What else would stop a rescue. Empty means ready. No question here names the box.
    async problems(): Promise<string[]> {
      const found: string[] = [];
      const check = (ok: boolean, text: string) => ok || found.push(text);
      const [heads, assets, vai, paused, funds] = await Promise.all([
        both((rpc) => header(rpc, "latest")),
        both((rpc) => view(rpc, COMPTROLLER, "getAssetsIn(address)", [borrower])),
        both((rpc) => view(rpc, COMPTROLLER, "mintedVAIs(address)", [borrower])),
        both((rpc) => view(rpc, COMPTROLLER, "actionPaused(address,uint8)", [VUSDT, 3n])),
        both((rpc) => rpc("eth_getBalance", [signer.address, "latest"])),
      ]);
      check(Math.abs(heads[0].number - heads[1].number) < 20, "one node is behind the other");
      const age = clock.now() - Math.max(...heads.map(({ time }) => time)) * 1000;
      check(age >= 0 && age < 10_000, `the last block is ${age / 1000} s old by this machine's clock`);

      // The answer is an offset, a count and the markets of this account.
      const markets = assets[0].slice(2).map((m) => "0x" + word(m).slice(24)).filter((m) => m !== VUSDT);
      const debts = await Promise.all(
        markets.map((m) => view(nodes[0], m, "borrowBalanceStored(address)", [borrower])),
      );
      check(
        vai.every(([v]) => v === 0n) && debts.every(([d]) => d === 0n),
        "the loan has another debt than USDT",
      );
      check(paused.every(([p]) => p === 0n), "Venus has paused repayments in USDT");
      check(funds.every((f) => whole(f) >= maxFee), "the settler cannot pay for a box call");

      const end = await final();
      const search = { address: VUSDT, fromBlock: hex(end - 5), toBlock: hex(end) };
      await some((rpc) => rpc("eth_getLogs", [search])).catch(() =>
        check(false, "neither node searches logs")
      );

      // For the chain of a local test node. It means nothing on BNB Chain, and it is not sent anywhere.
      const data = calldata("rescue(address,address)", borrower, VUSDT);
      await signed({ chainId: 31337, nonce: 0, gasPrice: 1n, gas: 21_000n, to: factory, data })
        .catch(() => check(false, "the settler's key does not sign"));
      return found;
    },
  };
}
