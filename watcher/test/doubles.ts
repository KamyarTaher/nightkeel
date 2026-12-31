// NEAR's Agent API and BNB Chain as the adapters see them, without a network. Both refuse what the real ones are
// documented to refuse, so a wrong request fails here too. No key, address or transaction in this file is real.
import { Buffer } from "node:buffer";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type JsonWebKey,
  type KeyObject,
  sign,
  verify,
} from "node:crypto";
import {
  boxAddress,
  type Build,
  calldata,
  COMPTROLLER,
  factoryCode,
  RESCUED,
  type Rpc,
  type Signer,
  TRANSFER,
  VUSDT,
} from "../bnb.ts";
import { WAD } from "../health.ts";
import { keccak256 } from "../keccak.ts";
import type { Settings } from "../live.ts";
import { BSC_USDT, type Clock, USDT, ZEC } from "../oneclick.ts";

type Json = Record<string, unknown>;

export const FACTORY = "0x" + "fa".repeat(20);
export const BORROWER = "0x" + "b0".repeat(20);
export const SETTLER = "0x" + "5e".repeat(20);
export const STRANGER = "0x" + "77".repeat(20);
export const HOME = "0x" + "4e".repeat(20);
const VBNB = "0xa07c5b74c9b40447a954e1466938b865b6bbea36";
const REPAY = keccak256(Buffer.from("RepayBorrow(address,address,uint256,uint256,uint256)"));

// Two short pieces of bytecode in place of the compiled contracts. The gap is where the comptroller goes.
export const boxBuild: Build = {
  bytecode: { object: "0x60016002600360046005" },
  deployedBytecode: { object: "0x6001" },
};
export const factoryBuild: Build = {
  bytecode: { object: "0x6002" },
  deployedBytecode: {
    object: "0x60aa" + "00".repeat(32) + "60bb",
    immutableReferences: { "7": [{ start: 2, length: 32 }] },
  },
};
export const BOX = boxAddress(FACTORY, BORROWER, boxBuild.bytecode.object);

const word = (value: string | bigint) =>
  (typeof value === "bigint" ? value.toString(16) : value.slice(2)).padStart(64, "0");
const hex = (value: number | bigint) => "0x" + value.toString(16);
const selector = (signature: string) => calldata(signature);
const words = (data: string) => (data.slice(10).match(/.{64}/g) ?? []).map((w) => BigInt("0x" + w));

// Not a signature: the fields one after the other, so that the chain below can read them back.
export const signer: Signer = {
  address: SETTLER,
  sign: ({ chainId, nonce, gasPrice, gas, to, data }) =>
    Promise.resolve(
      "0x" + [chainId, nonce, gasPrice, gas].map((n) => BigInt(n).toString(16).padStart(16, "0")).join("") +
        to.slice(2) + data.slice(2),
    ),
};
const unsign = (raw: string) => {
  const field = (i: number) => BigInt("0x" + raw.slice(2 + 16 * i, 18 + 16 * i));
  return {
    chainId: field(0),
    nonce: Number(field(1)),
    gasPrice: field(2),
    to: "0x" + raw.slice(66, 106),
    data: "0x" + raw.slice(106),
    hash: keccak256(Buffer.from(raw.slice(2), "hex")),
  };
};

type Log = { address: string; topics: string[]; data: string; block: number; index: number; tx: string };
type Block = { time: number; weighted: bigint; debt: bigint };
// What one node does differently.
export type View = {
  behind?: number;
  down?: boolean;
  noLogs?: boolean;
  edit?: (method: string, answer: unknown) => unknown;
};

export class ChainDouble {
  readonly first = 141_900_000;
  blocks: Block[] = [];
  weighted = 1300n * WAD;
  debt = 1000n * WAD;
  otherDebt = 0n;
  paused = false;
  code = factoryCode(factoryBuild);
  usdt = new Map<string, bigint>();
  logs: Log[] = [];
  receipts = new Map<string, { block: number; from: string; good: boolean }>();
  pool: string[] = [];
  sent: string[] = []; // every signed transaction a node accepted
  nonce = 0;
  gasPrice = 50_000_000n;
  needs = 0n; // a call that pays less gas than this is not mined
  requests: { method: string; params: unknown[] }[] = [];

  constructor(time: number) {
    for (let i = 10; i >= 0; i--) this.mine(time - i * 450);
  }
  get head() {
    return this.first + this.blocks.length - 1;
  }
  // One block. Everything that waits and pays enough goes in.
  mine(time: number) {
    this.blocks.push({ time, weighted: this.weighted, debt: this.debt });
    for (const raw of this.pool.splice(0)) {
      const { nonce, gasPrice, data, hash } = unsign(raw);
      if (nonce < this.nonce) continue;
      if (nonce > this.nonce || gasPrice < this.needs) {
        this.pool.push(raw);
        continue;
      }
      this.nonce++;
      let good = true;
      try {
        this.settle(data, hash);
      } catch {
        good = false;
      }
      this.receipts.set(hash, { block: this.head, from: SETTLER, good });
    }
    Object.assign(this.blocks.at(-1)!, { weighted: this.weighted, debt: this.debt });
  }
  #log(address: string, topics: string[], data: string, tx: string) {
    const index = this.logs.filter((l) => l.block === this.head).length;
    this.logs.push({ address, topics, data, block: this.head, index, tx });
  }
  // A transfer from anyone, in the current block.
  transfer(from: string, to: string, amount: bigint, token = BSC_USDT): string {
    const tx = keccak256(Buffer.from(`transfer ${this.logs.length}`));
    if (token === BSC_USDT) this.usdt.set(to, (this.usdt.get(to) ?? 0n) + amount);
    this.#log(token, [TRANSFER, "0x" + word(from), "0x" + word(to)], "0x" + word(amount), tx);
    this.receipts.set(tx, { block: this.head, from, good: true });
    return tx;
  }
  // rescue() and rescueChecked() of spike/src/RescueBox.sol. Without a transaction it only tries.
  settle(data: string, tx?: string) {
    const checked = data.startsWith(selector("rescueChecked(address,address,uint256,uint256,uint256)"));
    if (!checked && !data.startsWith(selector("rescue(address,address)"))) throw Error("unknown call");
    const [borrower, market, minRepaid, minLiquidity, deadline] = words(data);
    if (borrower !== BigInt(BORROWER) || market !== BigInt(VUSDT)) throw Error("another loan");
    if (checked && BigInt(Math.floor(this.blocks.at(-1)!.time / 1000)) >= deadline) throw Error("Expired");
    const balance = this.usdt.get(BOX) ?? 0n;
    const repaid = balance < this.debt ? balance : this.debt;
    if (checked && (repaid === 0n || repaid < minRepaid)) throw Error("BelowMinimum");
    const room = this.weighted - (this.debt - repaid);
    if (checked && (room < 0n || room < minLiquidity)) throw Error("LiquidityCheckFailed");
    if (tx === undefined || balance === 0n) return;
    this.debt -= repaid;
    this.usdt.set(BOX, 0n);
    const told = [BOX, BORROWER, repaid, this.debt, 10n ** 24n].map(word).join("");
    if (repaid > 0n) this.#log(VUSDT, [REPAY], "0x" + told, tx);
    this.settled(repaid, balance - repaid, tx);
  }
  settled(repaid: bigint, returned: bigint, tx: string) {
    this.#log(
      BOX,
      [RESCUED, "0x" + word(BORROWER), "0x" + word(VUSDT)],
      "0x" + word(repaid) + word(returned),
      tx,
    );
  }
  // Somebody else calls the box, in the current block.
  strangerSettles() {
    const tx = keccak256(Buffer.from(`stranger ${this.logs.length}`));
    this.settle(calldata("rescue(address,address)", BORROWER, VUSDT), tx);
    this.receipts.set(tx, { block: this.head, from: STRANGER, good: true });
    return tx;
  }

  node(view: View = {}): Rpc {
    return (method, params) => {
      this.requests.push({ method, params });
      try {
        if (view.down) throw Error("no answer");
        const answer = this.#answer(method, params, view);
        return Promise.resolve(view.edit ? view.edit(method, answer) : answer);
      } catch (error) {
        return Promise.reject(Error(`double, ${method}: ${(error as Error).message}`));
      }
    };
  }
  #answer(method: string, params: unknown[], { behind = 0, noLogs }: View): unknown {
    const head = this.head - behind;
    const at = (tag: unknown) => {
      const number = tag === "latest" ? head : tag === "finalized" ? head - 3 : Number(tag);
      if (number > head || number < this.first) throw Error("header not found");
      return { number, ...this.blocks[number - this.first] };
    };
    const shown = ({ address, topics, data, block, index, tx }: Log) => ({
      address,
      topics,
      data,
      blockNumber: hex(block),
      blockHash: "0x" + word(BigInt(block)),
      logIndex: hex(index),
      transactionHash: tx,
    });
    switch (method) {
      case "eth_chainId":
        return "0x38";
      case "eth_blockNumber":
        return hex(head);
      case "eth_gasPrice":
        return hex(this.gasPrice);
      case "eth_getBalance":
        return hex(3n * 10n ** 15n);
      case "eth_getTransactionCount":
        return hex(this.nonce);
      case "eth_getCode":
        return params[0] === FACTORY ? this.code : "0x";
      case "eth_getBlockByNumber": {
        const { number, time } = at(params[0]);
        const hash = "0x" + word(BigInt(number));
        return { number: hex(number), timestamp: hex(Math.floor(time / 1000)), hash };
      }
      case "eth_getTransactionReceipt": {
        const tx = params[0] as string;
        const found = this.receipts.get(tx);
        if (!found || found.block > head) return null;
        return {
          transactionHash: tx,
          status: found.good ? "0x1" : "0x0",
          from: found.from,
          blockNumber: hex(found.block),
          blockHash: "0x" + word(BigInt(found.block)),
          logs: this.logs.filter((l) => l.tx === tx).map(shown),
        };
      }
      case "eth_getLogs": {
        const { address, topics = [], fromBlock, toBlock } = params[0] as {
          address: string;
          topics?: (string | null)[];
          fromBlock: string;
          toBlock: string;
        };
        const [from, to] = [Number(fromBlock), Number(toBlock)];
        if (noLogs || to - from >= 5000 || to > head) throw Error("limit exceeded");
        return this.logs.filter((l) =>
          l.block >= from && l.block <= to && l.address === address &&
          topics.every((t, i) => t === null || t === l.topics[i])
        ).map(shown);
      }
      case "eth_estimateGas": {
        const { from, to, data } = params[0] as { from: string; to: string; data: string };
        if (from !== SETTLER || to !== FACTORY) throw Error("unexpected call");
        // Some nodes look at the pending block unless they are told otherwise.
        if (params[1] !== "latest" && this.pool.length > 0) throw Error("BelowMinimum");
        this.settle(data);
        return hex(920_872);
      }
      case "eth_sendRawTransaction": {
        const raw = params[0] as string;
        const { chainId, nonce, gasPrice, to, hash } = unsign(raw);
        if (chainId !== 56n || to !== FACTORY) throw Error("invalid sender");
        if (nonce < this.nonce) throw Error("nonce too low");
        const stuck = this.pool.findIndex((other) => unsign(other).nonce === nonce);
        if (this.pool[stuck] === raw) throw Error("already known");
        if (stuck >= 0 && gasPrice * 10n < unsign(this.pool[stuck]).gasPrice * 11n) {
          throw Error("replacement transaction underpriced");
        }
        if (stuck >= 0) this.pool.splice(stuck, 1);
        this.pool.push(raw);
        if (!this.sent.includes(raw)) this.sent.push(raw);
        return hash;
      }
      case "eth_call":
        return this.#call(params[0] as { to: string; data: string }, at(params[1]));
    }
    throw Error("unknown method " + method);
  }
  #call({ to, data }: { to: string; data: string }, { weighted, debt }: Block) {
    const is = (signature: string) => data.startsWith(selector(signature));
    const answer = (...values: bigint[]) => "0x" + values.map(word).join("");
    const [first] = words(data);
    if (to === COMPTROLLER && is("getAccountLiquidity(address)") && first === BigInt(BORROWER)) {
      const room = weighted - debt - this.otherDebt;
      return answer(0n, room > 0n ? room : 0n, room < 0n ? -room : 0n);
    }
    if (to === COMPTROLLER && is("getAssetsIn(address)")) return answer(32n, 2n, BigInt(VBNB), BigInt(VUSDT));
    if (to === COMPTROLLER && is("mintedVAIs(address)")) return answer(0n);
    if (to === COMPTROLLER && is("actionPaused(address,uint8)")) return answer(this.paused ? 1n : 0n);
    if (to === VUSDT && is("borrowBalanceStored(address)") && first === BigInt(BORROWER)) return answer(debt);
    if (to === VBNB && is("borrowBalanceStored(address)")) return answer(this.otherDebt);
    if (to === BSC_USDT && is("balanceOf(address)")) {
      return answer(this.usdt.get("0x" + word(first).slice(24)) ?? 0n);
    }
    if (to === FACTORY && is("boxOf(address,address)")) return answer(BigInt(BOX));
    throw Error("execution reverted");
  }
}

type Fault = { status: number; code: string; meta?: Json };
type Operation = {
  id: string;
  kind: string;
  key: string;
  grant: string;
  body: string;
  status: string;
  at: number;
  due: number;
  error?: Fault;
  tx?: string;
  dispatched?: boolean; // false if NEAR ended it before it reached the wallet
  details?: Json; // what else NEAR says about it
  receipt?: ReturnType<LogDouble["record"]>;
};
type Grant = { id: string; label: string; jwk: JsonWebKey; revoked: string | null; expires: string };
type Signature = { id: string; body: Json; intent: Json; expires: number; status: string; details: Json };

const stamp = "2026-12-31T00:00:00.000Z";
const cap = { limit_usd: null, spent_usd: null, remaining_usd: null, resets_at: null };
const budget = { daily: cap, weekly: cap, monthly: cap };
const withdrawal = ["asset", "chain", "recipient", "reference", "confidential", "async", "dry"];
const depositAddress = ({ id }: Operation) =>
  "0x" + createHash("sha256").update(id).digest("hex").slice(0, 40);
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest();
const publicOf = ({ kty, crv, x }: JsonWebKey) => ({ kty, crv, x });
const rawPublic = (key: KeyObject) => Buffer.from(key.export({ format: "jwk" }).x!, "base64url");

// NEAR's canonical JSON, and the hash of a first set of rules with its grant, as its SDK computes them.
const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value !== null && typeof value === "object"
    ? `{${
      Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Json)[k])}`).join(",")
    }}`
    : JSON.stringify(value);
const digest = (value: Json) => sha(canonical(value)).toString("hex");

// Reads Borsh back, so that a signature counts only over exactly the call that was written.
class Reader {
  #data: Buffer;
  at = 0;
  constructor(data: Buffer) {
    this.#data = data;
  }
  take(size: number): Buffer {
    this.at += size;
    if (this.at > this.#data.length) throw Error("too short");
    return this.#data.subarray(this.at - size, this.at);
  }
  number(size: number): bigint {
    return this.take(size).reduceRight((value, byte) => value * 256n + BigInt(byte), 0n);
  }
  blob = () => this.take(Number(this.number(4)));
  text = () => this.blob().toString();
  get done() {
    return this.at === this.#data.length;
  }
}
const littleEndian = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
};
function rawKey(base58: string): Buffer {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const value = [...base58].reduce((sum, letter) => sum * 58n + BigInt(alphabet.indexOf(letter)), 0n);
  return Buffer.from(value.toString(16).padStart(64, "0"), "hex");
}
const ed25519 = (raw: Buffer) =>
  createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") }, format: "jwk" });

// NEAR's public log of receipts, and the witness that signs its state. It is a tree of hashes as in RFC 9162, handed out
// in tiles of 256. The leaves before ours are other people's.
const parent = (left: Buffer, right: Buffer) => sha(Buffer.concat([Buffer.of(1), left, right]));
function root(leaves: Buffer[]): Buffer {
  if (leaves.length === 1) return leaves[0];
  let half = 1;
  while (half * 2 < leaves.length) half *= 2;
  return parent(root(leaves.slice(0, half)), root(leaves.slice(half)));
}
export class LogDouble {
  readonly origin = "api.agentsonintents.com/log";
  #witness = generateKeyPairSync("ed25519");
  readonly key = rawPublic(this.#witness.publicKey).toString("hex");
  leaves = Array.from({ length: 700 }, (_, i) => sha("leaf " + i));
  signed = Infinity; // how many of them the witness has seen
  partial = true; // whether a tile that has filled up is still handed out in parts
  down = false;

  // Writes one settled payout into the log and gives the receipt for it.
  record(id: string, terms: Json, at: number) {
    const text = canonical(terms);
    const opened = {
      action: "execute.receipt",
      createdAt: new Date(at).toISOString(),
      evidenceHash: sha(text).toString("hex"),
      resourceId: id,
      salt: sha("salt of " + id).toString("base64"),
    };
    const opening = "near-intents-agent-api/audit/v1\n" + JSON.stringify(opened);
    this.leaves.push(sha(Buffer.concat([Buffer.of(0), sha(opening)])));
    const leaf_index = String(this.leaves.length - 1);
    return { version: 1, origin: this.origin, leaf_index, opening, terms: text };
  }
  sign(payload: string) {
    const text = Buffer.from("naa-checkpoint-witness/v1/response\n" + payload);
    return { payload, signature: sign(null, text, this.#witness.privateKey).toString("base64") };
  }
  http: typeof fetch = (input) => {
    const url = new URL(String(input));
    if (this.down) return Promise.reject(new TypeError("fetch failed"));
    if (url.origin + url.pathname === "https://api.agentsonintents.com/tee/witness") {
      const nonce = url.searchParams.get("nonce") ?? "";
      if (!/^[0-9a-f]{64}$/.test(nonce)) return Promise.resolve(new Response("", { status: 400 }));
      const seen = this.leaves.slice(0, this.signed);
      const checkpoint = `${this.origin}\n${seen.length}\n${root(seen).toString("base64")}\n`;
      return Promise.resolve(Response.json(this.sign(JSON.stringify({ nonce, checkpoint }))));
    }
    const tile = /^\/tile\/(\d)\/((?:x\d{3}\/)*\d{3})(?:\.p\/(\d+))?$/.exec(url.pathname);
    if (url.origin !== "https://log.agentsonintents.com" || !tile) {
      return Promise.resolve(new Response("", { status: 404 }));
    }
    const under = 256 ** Number(tile[1]); // leaves under one hash of this tile
    const first = Number(tile[2].replace(/[x/]/g, "")) * 256;
    const width = tile[3] === undefined ? 256 : Number(tile[3]);
    const all = Math.floor(this.leaves.length / under);
    if (first + width > all || (width < 256 && !this.partial && first + 256 <= all)) {
      return Promise.resolve(new Response("", { status: 404 }));
    }
    const hashes = Array.from({ length: width }, (_, i) => {
      const from = (first + i) * under;
      return root(this.leaves.slice(from, from + under));
    });
    return Promise.resolve(new Response(Buffer.concat(hashes)));
  };
}

export class NearDouble {
  log = new LogDouble();
  readonly agentId = "a1".repeat(32);
  readonly apiKey = "partner-key-of-a-test";
  readonly grantKey: JsonWebKey = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  grants: Grant[] = [{
    id: "9a".repeat(32),
    label: "Watcher",
    jwk: publicOf(this.grantKey),
    revoked: null,
    expires: "2027-12-01T00:00:00.000Z",
  }];
  owner: Json = {}; // set when an account is opened
  ownerNonce = 7n;
  signatures: Signature[] = [];
  revision = 1;
  hidden = false; // whether a lookup by key shows nothing, as while a request is still being admitted
  documented = false; // whether a preview over a limit gets the warning that NEAR documents, and not what it really answered
  cooldown = 600_000; // before the rules can change again, and before a second unfreeze
  logged = 60_000; // from the transfer to the receipt
  policyAt = -Infinity; // when the rules were last changed
  unfrozenAt = -Infinity;
  usdt = 0n;
  zec = 0n;
  zecPrice: number | null = 800;
  fee = WAD / 100n;
  minimum = 0n;
  seconds = 30; // from the order to the transfer
  operations: Operation[] = [];
  requests: { method: string; path: string; live: boolean; body?: Json }[] = [];
  fault?: (kind: string) => Fault | undefined; // an answer in place of the real one, with nothing recorded
  deliver: (box: string, amount: bigint) => string | undefined = () => "0x" + "0".repeat(64);
  policy: Json = {
    frozen: false,
    actions: ["withdraw"],
    confidential: true,
    owner_approval: false,
    assets: [USDT],
    destinations: { mode: "only", list: [{ action: "withdraw", chain: "bsc", address: BOX, memo: null }] },
    timelock_ms: 0,
    limits: {},
    max_actions_per_hour: null,
    budget: { daily_usd: null, weekly_usd: null, monthly_usd: null },
  };
  view: Json = { status: "APPLIED", provider_policy_synced: true };
  token: Json = {
    asset_id: USDT,
    symbol: "USDT",
    decimals: 18,
    blockchain: "bsc",
    price: 1,
    price_updated_at: stamp,
    price_expires_at: null,
  };
  #spent = new Set<string>();
  #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  // Orders that NEAR has accepted go on without the watcher.
  progress() {
    for (const o of this.operations) {
      if (o.status !== "PROCESSING" || this.#now() < o.due) continue;
      const body = JSON.parse(o.body);
      if (o.kind === "withdraw") {
        const amount = body.amount_out ? BigInt(body.amount_out) : BigInt(body.amount) - this.fee;
        this.usdt -= amount + this.fee;
        o.tx = this.deliver(body.recipient, amount);
      } else {
        this.zec -= BigInt(body.amount);
        this.usdt += BigInt(body.min_amount_out);
      }
      o.status = "SUCCESS";
    }
  }
  sent(kind: string) {
    return this.operations.filter((o) => o.kind === kind && !o.error);
  }
  // Somebody pays a deposit address.
  pay(address: string, amount: bigint) {
    const found = this.operations.find((o) => o.kind === "deposit" && depositAddress(o) === address);
    if (!found || JSON.parse(found.body).amount !== amount.toString()) throw Error("nobody expects this");
    this.usdt += amount;
    found.status = "SUCCESS";
  }
  // The NEAR node: what is known about the owner's key.
  chain: typeof fetch = (_input, init) => {
    const { params } = JSON.parse(init!.body as string);
    const known = params.request_type === "view_access_key" && params.account_id !== "nobody.near";
    const result = { nonce: Number(this.ownerNonce), permission: "FullAccess", block_height: 231_436_590 };
    return Promise.resolve(Response.json(known ? { result } : { error: { name: "HANDLER_ERROR" } }));
  };

  http: typeof fetch = (input, init = {}) => {
    const url = new URL(String(input));
    const headers = init.headers as Record<string, string>;
    const body = init.body as string | undefined;
    const parsed = body === undefined ? undefined : JSON.parse(body) as Json;
    const live = init.method === "POST" && parsed?.dry !== true;
    this.requests.push({ method: init.method!, path: url.pathname, live, body: parsed });
    let answer: { status: number; body: unknown };
    try {
      if (url.origin !== "https://api.agentsonintents.com" || init.redirect !== "error") {
        throw Error("wrong request");
      }
      if (headers["X-API-Key"] !== this.apiKey) throw this.#error(401, "invalid_api_key");
      answer = init.method === "POST" ? this.#post(url.pathname, body!, headers) : this.#get(url);
    } catch (error) {
      if (error instanceof Error) throw error;
      const { status, code, meta } = error as Fault;
      const errors = [{
        status: String(status),
        code,
        layer: "request",
        title: code,
        ...(meta ? { meta } : {}),
      }];
      answer = { status, body: { errors, meta: {} } };
    }
    return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
  };
  #error(status: number, code: string, meta?: Json): Fault {
    return { status, code, meta };
  }

  // The rules of "What a proof signs" in NEAR's documentation. Returns the grant that signed.
  #authorize(path: string, body: string, headers: Record<string, string>): Grant {
    const refuse = () => this.#error(401, "grant_proof_invalid");
    const proof = headers["X-Grant-Proof"];
    if (!proof) throw this.#error(403, "agent_grant_required");
    const parts = proof.split(".");
    const [header, claims] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, "base64url").toString()));
    const grant = this.grants.find((g) => g.id === claims.grant_id);
    if (!grant || grant.revoked !== null || Date.parse(grant.expires) <= this.#now()) throw refuse();
    const key = createPublicKey({ key: grant.jwk, format: "jwk" });
    const { crv, kty, x } = grant.jwk;
    const thumbprint = sha(JSON.stringify({ crv, kty, x })).toString("base64url");
    const signature = Buffer.from(parts[2], "base64url");
    const seconds = this.#now() / 1000;
    if (
      parts.length !== 3 || header.alg !== "EdDSA" ||
      !verify(null, Buffer.from(parts[0] + "." + parts[1]), key, signature) ||
      claims.iss !== "urn:ietf:params:oauth:jwk-thumbprint:sha-256:" + thumbprint ||
      claims.sub !== claims.iss ||
      claims.aud !== "https://api.agentsonintents.com" + path || claims.htm !== "POST" ||
      claims.idempotency_key !== headers["Idempotency-Key"] ||
      claims.body_sha256 !== sha(body).toString("hex") ||
      claims.exp - claims.iat > 300 || claims.exp < seconds || claims.iat > seconds + 30 ||
      claims.jti.length < 16 || this.#spent.has(claims.jti)
    ) throw refuse();
    this.#spent.add(claims.jti);
    return grant;
  }

  #post(path: string, text: string, headers: Record<string, string>) {
    const kind = path.split("/").at(-1)!;
    const body = JSON.parse(text) as Json;
    const dry = body.dry === true;
    if (path === "/v1/generate-intent") return this.#generate(body);
    if (path === "/v1/submit-intent") return this.#submit(body);
    if (path !== `/v1/agents/${this.agentId}/${kind}` || headers["Content-Type"] !== "application/json") {
      throw this.#error(404, "not_found");
    }
    const fields = kind === "swap"
      ? ["origin_asset", "destination_asset", "amount", "min_amount_out", "confidential", "dry"]
      : kind === "deposit"
      ? ["origin_asset", "amount", "confidential"]
      : body.amount
      ? [...withdrawal, "amount", "min_amount_out"]
      : [...withdrawal, "amount_out", "max_amount_in"];
    if (Object.keys(body).some((name) => !fields.includes(name))) throw this.#error(400, "validation_failed");
    if (this.policy.frozen) throw this.#error(409, "wallet_frozen");
    if (kind === "swap" && dry) return this.#swapQuote(body);
    const key = headers["Idempotency-Key"] ?? "";
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) throw this.#error(400, "idempotency_key_required");
    if (kind === "deposit") return this.#deposit(key, text);
    const grant = this.#authorize(path, text, headers);
    if (dry) return this.#preview(body);

    const known = this.operations.find((o) => o.key === key && o.kind === kind && o.grant === grant.id);
    if (known && known.body !== text) throw this.#error(409, "idempotency_conflict");
    if (known?.error) throw known.error;
    if (known) return { status: 202, body: this.#show(known) };

    const fault = this.fault?.(kind);
    if (fault) throw fault;
    const paid = BigInt((body.max_amount_in ?? body.amount) as string);
    const [refusal] = this.#refusals(kind, body, paid);
    if (refusal) throw this.#error(403, refusal);
    const [asset, held] = kind === "swap" ? [body.origin_asset, this.zec] : [body.asset, this.usdt];
    if (asset !== (kind === "swap" ? ZEC : USDT)) throw this.#error(400, "unsupported_token");
    if (held < paid) throw this.#error(400, "insufficient_balance", { retryable: false });

    // From here on NEAR keeps a record, also of a refusal.
    const operation: Operation = {
      id: "op_" + String(this.operations.length).padStart(43, "0"),
      kind,
      key,
      grant: grant.id,
      body: text,
      status: "PROCESSING",
      at: this.#now(),
      due: this.#now() + this.seconds * 1000,
    };
    if (this.operations.some((o) => o.status === "PROCESSING")) {
      operation.error = this.#error(409, "wallet_busy");
    } else if (kind === "withdraw" && BigInt((body.amount_out ?? body.amount) as string) < this.minimum) {
      operation.error = this.#error(409, "amount_too_low");
    } else if (body.amount_out && BigInt(body.amount_out as string) + this.fee > paid) {
      operation.error = this.#error(409, "above_max_amount_in");
    }
    if (operation.error) operation.status = "FAILED";
    this.operations.push(operation);
    if (operation.error) throw operation.error;
    return { status: 202, body: this.#show(operation) };
  }
  // The owner's rules that this request breaks, in NEAR's order. Nothing is recorded for them.
  #refusals(kind: string, body: Json, paid: bigint): string[] {
    const { actions, destinations, limits, max_actions_per_hour } = this.policy;
    const { list } = destinations as { list: Json[] };
    const { per_transaction = {}, hourly = {}, daily = {} } = limits as Record<
      string,
      Record<string, string>
    >;
    const [hour, day] = [3_600_000, 86_400_000];
    // An open payout counts, and one that is done for the whole hour or day after its end. One that never ran does not.
    const ended = ({ status, at, due }: Operation) =>
      status === "PROCESSING" ? this.#now() : Number.isFinite(due) ? Math.max(at, due) : at;
    const within = (ms: number) =>
      this.sent(kind).filter((o) => o.dispatched !== false && this.#now() - ended(o) < ms);
    const spent = (ms: number) =>
      within(ms).reduce((sum, { body }) => {
        const { max_amount_in, amount } = JSON.parse(body);
        return sum + BigInt(max_amount_in ?? amount);
      }, 0n);
    const asset = (kind === "swap" ? body.origin_asset : body.asset) as string;
    const over = (limit: string | undefined, ms: number) =>
      limit !== undefined && spent(ms) + paid > BigInt(limit);
    const found = [
      (actions as string[]).includes(kind) ? "" : "policy_action_denied",
      kind === "swap" || list.some((d) => d.chain === body.chain && d.address === body.recipient)
        ? ""
        : "policy_destination_denied",
      paid > BigInt(per_transaction[asset] ?? paid) ? "policy_transaction_limit_exceeded" : "",
      over(hourly[asset], hour) || over(daily[asset], day) ? "policy_limit_exceeded" : "",
      within(hour).length >= ((max_actions_per_hour ?? Infinity) as number)
        ? "policy_action_limit_exceeded"
        : "",
    ];
    return found.filter(Boolean);
  }
  #deposit(key: string, text: string) {
    let made = this.operations.find((o) => o.key === key && o.kind === "deposit");
    if (made && made.body !== text) throw this.#error(409, "idempotency_conflict");
    if (!made) {
      const id = "op_" + String(this.operations.length).padStart(43, "0");
      const [at, due] = [this.#now(), Infinity];
      made = { id, kind: "deposit", key, grant: "", body: text, status: "PENDING_DEPOSIT", at, due };
      this.operations.push(made);
    }
    return { status: 202, body: this.#show(made) };
  }

  // What NEAR writes for the owner to sign. A change of the wallet's own rules is a call, and everything else a message.
  #generate(body: Json) {
    const { type } = body;
    // A freeze and its end write the same rules again, as the live service does.
    const freeze = type === "agent_freeze" || type === "agent_unfreeze";
    const policy = freeze ? { ...this.policy, frozen: type === "agent_freeze" } : body.policy;
    const id = "intent_" + String(this.signatures.length).padStart(43, "0");
    if (type === "agent_create") this.owner = body.owner as Json;
    if (type === "policy_update") {
      if (body.expected_revision !== this.revision) throw this.#error(409, "policy_revision_conflict");
      // Its documentation leaves open what NEAR does here, so nobody may rely on it.
      if ((policy as Json).frozen !== this.policy.frozen) throw this.#error(400, "validation_failed");
      if (this.#now() - this.policyAt < this.cooldown) {
        throw this.#wait("policy_change_throttled", this.policyAt);
      }
    }
    if (type === "agent_unfreeze" && this.#now() - this.unfrozenAt < this.cooldown) {
      throw this.#wait("agent_unfreeze_throttled", this.unfrozenAt);
    }
    const asked = (type === "agent_create" ? body.grant : body) as Json;
    // The first grant of an account has a fixed nonce and id. The later ones are this double's own.
    const [tenant, agent] = ["tenant", this.agentId];
    const first = digest({
      domain: "near-intents-agent-api.agent-create-grant.v1",
      tenantId: tenant,
      agentId: agent,
    });
    const nonce = type === "agent_create" ? first : sha(id).toString("hex");
    const grantId = digest({ tenant, agent, nonce });
    const signed = {
      domain: "near-intents-agent-api.agent-grant.v6",
      owner: this.owner,
      tenant_id: "tenant",
      agent_id: this.agentId,
      wallet_id: "wallet",
      label: asked.label,
      credential: asked.credential,
      network: "mainnet",
      issued_at_ms: this.#now(),
      expires_at_ms: Date.parse(String(asked.expires_at)),
      owner_epoch: 1,
      nonce,
      recipient: "api.agentsonintents.com",
    };
    const named = { tenantId: "tenant", agentId: this.agentId, revision: this.revision + 1, policy };
    let hash = digest({ domain: "near-intents-agent-api.policy.v1", ...named });
    if (type === "agent_create") {
      const policy_commitment = digest({ domain: "near-intents-agent-api.policy.v1", ...named, revision: 1 });
      hash = digest({ domain: "near-intents-agent-api.agent-create.v1", policy_commitment, grant: signed });
    }
    const local = ["destinations", "budget", "timelock_ms"]; // rules that NEAR's service keeps by itself
    const wallet = type === "policy_update" &&
      Object.entries(policy as Json).some(([name, value]) =>
        !local.includes(name) && canonical(value) !== canonical(this.policy[name])
      );
    const call = (...calls: [string, Json][]) => ({
      standard: "nep366",
      payload: {
        receiverId: "outlayer.near",
        actions: calls.map(([methodName, args]) => ({
          type: "FunctionCall",
          params: { methodName, args, gas: "30000000000000", deposit: "1" },
        })),
      },
    });
    const say = (message: Json) => ({
      standard: "nep413",
      payload: {
        message: JSON.stringify(message),
        recipient: "api.agentsonintents.com",
        nonce: sha(id).toString("base64"),
      },
    });
    const store: [string, Json] = [
      "store_wallet_policy",
      { wallet_pubkey: "ed25519:x", agent_policy_hash: hash },
    ];
    const intent = type === "agent_create" || wallet
      ? call(store)
      : freeze
      ? call(store, [type === "agent_freeze" ? "freeze_wallet" : "unfreeze_wallet", {
        wallet_pubkey: "ed25519:x",
      }])
      : type === "grant_issue"
      ? say(signed)
      : say({ agent_id: this.agentId, action: type, grant_id: body.grant_id, policy });
    const expires = this.#now() + 290_000;
    const details: Json = type === "agent_create"
      ? { agent_id: this.agentId, grant: { grant_id: grantId }, grant_install: "installed" }
      : { grant: { grant_id: grantId } };
    this.signatures.push({ id, body, intent, expires, status: "PENDING_SIGNATURE", details });
    const issues = type === "agent_create" || type === "grant_issue";
    const preview = {
      summary: String(type),
      ...(policy
        ? {
          policy,
          policy_hash: digest({ shown: policy }),
          revision: type === "agent_create" ? 1 : this.revision + 1,
        }
        : {}),
      ...(issues ? { grant: { grant_id: grantId, owner_message: signed } } : {}),
    };
    return {
      status: 201,
      body: {
        correlation_id: id,
        type,
        agent_id: this.agentId,
        status: "PENDING_SIGNATURE",
        expires_at: new Date(expires).toISOString(),
        signer: this.owner,
        intent,
        preview,
      },
    };
  }
  #wait(code: string, since: number) {
    return this.#error(429, code, {
      retryable: true,
      available_at: new Date(since + this.cooldown).toISOString(),
    });
  }
  // Only the owner's own signature over exactly that text or call counts.
  #submit({ type, correlation_id, signed_data }: Json) {
    const found = this.signatures.find((s) => s.id === correlation_id);
    const { signed_delegate, public_key, signature, ...intent } = signed_data as Record<string, string>;
    if (!found || found.body.type !== type) throw this.#error(404, "intent_not_found");
    if (canonical(intent) !== canonical(found.intent)) throw this.#error(409, "intent_payload_mismatch");
    if (this.#now() > found.expires) throw this.#error(409, "intent_expired");
    const raw = rawKey(String(this.owner.public_key).slice("ed25519:".length));
    const payload = found.intent.payload as Json;
    if (found.intent.standard === "nep366") {
      const bytes = Buffer.from(signed_delegate, "base64");
      const read = new Reader(bytes);
      const [sender, receiver] = [read.text(), read.text()];
      const calls = Array.from({ length: Number(read.number(4)) }, () => {
        if (read.number(1) !== 2n) throw this.#error(400, "signature_invalid");
        const [methodName, args] = [read.text(), JSON.parse(read.text())];
        const [gas, deposit] = [read.number(8), read.number(16)];
        return {
          type: "FunctionCall",
          params: { methodName, args, gas: String(gas), deposit: String(deposit) },
        };
      });
      const [nonce, height] = [read.number(8), read.number(8)];
      const key = read.number(1) === 0n ? read.take(32) : Buffer.alloc(32);
      const end = read.at;
      const proof = read.number(1) === 0n ? read.take(64) : Buffer.alloc(64);
      const text = Buffer.concat([littleEndian(2 ** 30 + 366), bytes.subarray(0, end)]);
      if (sender !== this.owner.account_id || !key.equals(raw)) {
        throw this.#error(403, "policy_delegate_owner_mismatch");
      }
      if (nonce <= this.ownerNonce || height < 231_436_590n) {
        throw this.#error(409, "policy_delegate_expired");
      }
      if (canonical({ receiverId: receiver, actions: calls }) !== canonical(payload)) {
        throw this.#error(409, "wallet_request_mismatch");
      }
      if (!read.done || !verify(null, sha(text), ed25519(raw), proof)) {
        throw this.#error(401, "policy_delegate_signature_invalid");
      }
      this.ownerNonce = nonce;
    } else {
      const text = (value: unknown) => {
        const data = Buffer.from(String(value));
        return Buffer.concat([littleEndian(data.length), data]);
      };
      const message = Buffer.concat([
        littleEndian(2 ** 31 + 413),
        text(payload.message),
        Buffer.from(String(payload.nonce), "base64"),
        text(payload.recipient),
        Buffer.from([0]),
      ]);
      if (public_key !== this.owner.public_key) throw this.#error(409, "signer_mismatch");
      if (!verify(null, sha(message), ed25519(raw), Buffer.from(signature, "base64"))) {
        throw this.#error(401, "owner_proof_invalid");
      }
    }
    found.status = "SUCCESS";
    this.#apply(found);
    return { status: 202, body: { ...this.#signed(found), status: "PROCESSING" } };
  }
  #apply({ body, details }: Signature) {
    const asked = (body.type === "agent_create" ? body.grant : body) as Json;
    if (body.type === "agent_create") this.grants = [];
    if (body.type === "agent_create" || body.type === "grant_issue") {
      this.grants.push({
        id: String((details.grant as Json).grant_id),
        label: String(asked.label),
        jwk: (asked.credential as { jwk: JsonWebKey }).jwk,
        revoked: null,
        expires: String(asked.expires_at),
      });
    }
    if (body.policy) {
      this.policy = body.policy as Json;
      if (body.type === "policy_update") {
        this.revision++;
        this.policyAt = this.#now();
      }
    }
    if (body.type === "grant_revoke") {
      this.grants.find((g) => g.id === body.grant_id)!.revoked = new Date(this.#now()).toISOString();
    }
    if (body.type === "agent_freeze") this.policy = { ...this.policy, frozen: true };
    if (body.type === "agent_unfreeze") {
      this.policy = { ...this.policy, frozen: false };
      this.unfrozenAt = this.#now();
    }
  }
  // NEAR documents that the owner's rules never refuse a preview and only warn, with the code of the order. On 31 December 2026
  // its live service did something else: a ceiling above what was left of the day got 409 policy_denied and no quote, because the
  // wallet behind the service had looked at the preview too. That wallet also keeps the limit for one payment and those for an
  // hour, and it judges the price, so they are taken to act alike. Where money may go is a rule of the service itself, and that
  // stayed a warning.
  #preview(body: Json) {
    const amount = BigInt(body.amount_out as string);
    const paid = BigInt(body.max_amount_in as string);
    const warnings = this.#refusals("withdraw", body, paid);
    if (!this.documented && warnings.some((code) => code.endsWith("limit_exceeded"))) {
      throw this.#error(409, "policy_denied", { retryable: false });
    }
    if (amount < this.minimum) {
      throw this.#error(409, "amount_too_low", { retryable: false, min_amount: this.minimum.toString() });
    }
    if (this.usdt < paid) warnings.push("insufficient_balance");
    if (amount + this.fee > paid) {
      const quoted_amount_in = (amount + this.fee).toString();
      if (!this.documented) {
        throw this.#error(409, "above_max_amount_in", { retryable: false, quoted_amount_in });
      }
      warnings.push("above_max_amount_in");
    }
    const quote = { amount_in: (amount + this.fee).toString(), amount_out: amount.toString() };
    const owner_approval = this.policy.owner_approval;
    const spend = { amount_usd: null, budget };
    const shown = warnings.map((code) => ({ code, detail: "" }));
    return {
      status: 200,
      body: { dry: true, type: "withdraw", quote, spend, owner_approval, fee: null, warnings: shown },
    };
  }
  #swapQuote(body: Json) {
    const out = BigInt(body.amount as string) * BigInt(this.zecPrice ?? 0) * 10n ** 10n;
    const quote = {
      amount_in: body.amount,
      amount_out: String(out),
      min_amount_out: String(out * 99n / 100n),
    };
    const spend = { amount_usd: null, budget };
    return {
      status: 200,
      body: { dry: true, type: "swap", quote, spend, owner_approval: false, fee: null, warnings: [] },
    };
  }
  #status(id: string, type: string, status: string, failure_code: string | null, details: Json) {
    const times = { created_at: stamp, updated_at: stamp, dispatch_committed_at: null };
    const grant = null;
    return {
      correlation_id: id,
      agent_id: this.agentId,
      type,
      status,
      failure_code,
      ...times,
      grant,
      details,
    };
  }
  #show(operation: Operation) {
    const { id, kind, status, error, tx, body } = operation;
    const { async: _async, dry: _dry, ...request } = JSON.parse(body); // NEAR leaves these two out
    const deposit = kind !== "deposit" ? {} : {
      deposit_address: depositAddress(operation),
      memo: null,
      min_amount: request.amount,
      expires_at: new Date(this.#now() + 86_400_000).toISOString(),
    };
    const details = {
      action: kind,
      request,
      destination_tx_hash: tx ?? null,
      ...deposit,
      ...operation.details,
    };
    const early = error || kind === "deposit" || operation.dispatched === false;
    return {
      ...this.#status(id, kind, status, error?.code ?? null, details),
      dispatch_committed_at: early ? null : stamp,
    };
  }
  #signed({ id, body, status, details }: Signature) {
    const changed = { revision: this.revision, policy_hash: null, transaction_hash: null };
    const type = body.type as string;
    const [grant] = this.#grantViews().filter((g) => g.grant_id === (details.grant as Json).grant_id);
    const shown: Record<string, Json> = {
      agent_create: {
        ...changed,
        ...details,
        grant: { ...(details.grant as Json), label: "Recovery", credential_type: "public_key" },
      },
      grant_issue: { grant: grant ?? null },
      grant_revoke: {
        grant_id: body.grant_id as string,
        committed_correlation_ids: [],
        committed_cancellations: [],
        committed_truncated: false,
      },
    };
    return this.#status(id, type, status, null, shown[type] ?? changed);
  }
  #grantViews(): Json[] {
    return this.grants.map((g) => ({
      grant_id: g.id,
      agent_id: this.agentId,
      wallet_id: "wallet",
      label: g.label,
      issued_at: stamp,
      expires_at: g.expires,
      revoked_at: g.revoked,
      revoked_reason: null,
      owner_epoch: 1,
      credential_type: "public_key",
      owner_message: {
        domain: "near-intents-agent-api.agent-grant.v6",
        owner: this.owner,
        tenant_id: "tenant",
        agent_id: this.agentId,
        wallet_id: "wallet",
        label: g.label,
        credential: { type: "public_key", jwk: g.jwk },
        network: "mainnet",
        issued_at_ms: 1,
        expires_at_ms: Date.parse(g.expires),
        owner_epoch: 1,
        nonce: "0".repeat(16),
        recipient: "api.agentsonintents.com",
      },
      issued_via: { type: "grant_issue" },
    })).toReversed();
  }

  #get(url: URL): { status: number; body: unknown } {
    const account = "/v1/agents/" + this.agentId;
    const query = url.searchParams;
    const receipt = /^\/v1\/agents\/[0-9a-f]{64}\/operations\/(op_\w{43})\/receipt$/.exec(url.pathname);
    if (receipt) return this.#receipt(receipt[1]);
    switch (url.pathname) {
      case "/v1/status": {
        const signed = this.signatures.find((s) => s.id === query.get("correlation_id"));
        if (signed) return { status: 200, body: this.#signed(signed) };
        const found = this.operations.find((o) => o.id === query.get("correlation_id"));
        if (!found) throw this.#error(404, "operation_not_found");
        return { status: 200, body: this.#show(found) };
      }
      case account + "/operations": {
        const found = this.operations.filter((o) => o.key === query.get("idempotency_key")).toReversed();
        const data = this.hidden ? [] : found.map((o) => this.#show(o));
        return { status: 200, body: { data, retired: [] } };
      }
      case account + "/balances": {
        const held = [
          { asset_id: USDT, symbol: "USDT", decimals: 18, blockchain: "bsc", price: 1, raw: this.usdt },
          {
            asset_id: ZEC,
            symbol: "ZEC",
            decimals: 8,
            blockchain: "zec",
            price: this.zecPrice,
            raw: this.zec,
          },
        ];
        const balances = held.filter((b) => b.asset_id === query.get("asset") && b.raw > 0n).map(
          ({ raw, ...asset }) => ({
            ...asset,
            price_updated_at: stamp,
            price_expires_at: null,
            balance_raw: raw.toString(),
            balance: null,
            available_raw: raw.toString(),
            available: null,
          }),
        );
        return { status: 200, body: { near_account_id: "a.near", source: query.get("source"), balances } };
      }
      case "/v1/whoami":
        return { status: 200, body: { tenant_id: "tenant" } };
      case account + "/policy":
        return {
          status: 200,
          body: {
            wallet_id: "wallet",
            revision: this.revision,
            policy_hash: null,
            applied_at: stamp,
            transaction_hash: null,
            cooldowns: { policy_change_available_at: null, unfreeze_available_at: null },
            usage: { budget, timelock: { delay_ms: 0, scheduled_count: 0 } },
            ...this.view,
            policy: this.policy,
          },
        };
      case account + "/grants":
        return { status: 200, body: { data: this.#grantViews() } };
      case account + "/containment": {
        const over = ["SUCCESS", "REFUNDED", "FAILED"];
        const open = this.operations.filter((o) => !over.includes(o.status)).map((o) => ({
          operation_id: o.id,
          kind: "execute",
          status: o.status,
          failure_code: null,
          action: o.kind,
          disposition: "open",
          created_at: stamp,
          updated_at: stamp,
        }));
        const page = { next_cursor: null, has_more: false };
        return {
          status: 200,
          body: {
            generated_at: stamp,
            wallet: null,
            grants: { data: [], ...page },
            pending_operations: { data: open, ...page },
            provider_boundary: { enforcement: "unverified", direct_provider_key_bypass: "unverified" },
          },
        };
      }
      case "/v1/tokens":
        return { status: 200, body: { data: [this.token] } };
    }
    throw this.#error(404, "not_found");
  }
  // What the receipt of a payout commits to, with the field names of NEAR's SDK: exact output has a ceiling and no input.
  terms({ body, tx }: Operation): Json {
    const { asset, recipient, chain, reference, amount, amount_out, max_amount_in } = JSON.parse(body);
    const paid = amount ? { amount } : { amount_out, max_amount_in };
    const named = reference ? { reference } : {};
    const hashes = { destination_tx_hash: tx, intent_hash: "9".repeat(44) };
    return { type: "withdraw", asset, chain, confidential: true, recipient, ...paid, ...named, ...hashes };
  }
  // It is there once the public log has a new head.
  #receipt(id: string) {
    const found = this.operations.find((o) => o.id === id && o.status === "SUCCESS");
    if (!found) throw this.#error(409, "receipt_not_available");
    const terms = this.terms(found);
    const { type, ...rest } = terms;
    const proven = this.#now() >= found.due + this.logged;
    if (proven) found.receipt ??= this.log.record(id, terms, found.due);
    return {
      status: 200,
      body: {
        correlation_id: id,
        type,
        status: proven ? "PROVEN" : "PENDING",
        details: { ...rest, settled_at: stamp, grant_id: found.grant },
        receipt: found.receipt ?? null,
      },
    };
  }
}

export class Crash extends Error {}

// Both services and the clock that drives them. They go on while the watcher is dead.
export class World implements Clock {
  time = 1_799_000_000_000;
  chain = new ChainDouble(this.time);
  near = new NearDouble(() => this.time);
  views: [View, View] = [{}, {}];
  // Counts the places where the watcher writes to its disk, asks NEAR or sends a transaction, on both sides of each. At
  // the place `fuse` its process ends if `fatal` is set. Otherwise only this one answer is lost.
  points = 0;
  fuse = Infinity;
  fatal = true;
  dead = false; // nothing that a dead process still tries has an effect

  constructor() {
    this.near.deliver = (box, amount) => this.chain.transfer(STRANGER, box, amount);
  }
  now() {
    return this.time;
  }
  sleep(ms: number) {
    if (this.dead) return Promise.reject(new Crash());
    for (let left = ms; left > 0; left -= 450) {
      this.time += Math.min(left, 450);
      this.chain.mine(this.time);
      this.near.progress();
    }
    return Promise.resolve();
  }
  point() {
    if (this.dead) throw new Crash();
    if (++this.points !== this.fuse) return;
    this.dead = this.fatal;
    throw this.fatal ? new Crash() : new TypeError("fetch failed");
  }
  http: typeof fetch = async (input, init) => {
    this.point();
    const reply = await this.near.http(input, init);
    this.point();
    return reply;
  };
  nodes(): [Rpc, Rpc] {
    return this.views.map((view) => {
      const ask = this.chain.node(view);
      const rpc: Rpc = async (method, params) => {
        if (this.dead) throw new Crash();
        if (method !== "eth_sendRawTransaction") return await ask(method, params);
        this.point();
        const answer = await ask(method, params);
        this.point();
        return answer;
      };
      return rpc;
    }) as [Rpc, Rpc];
  }
  get config(): Settings {
    return {
      NEAR_INTENTS_AGENT_API_KEY: this.near.apiKey,
      NEAR_AGENT_ID: this.near.agentId,
      WATCHER_GRANT_ID: this.near.grants.at(-1)!.id,
      WATCHER_GRANT_KEY: JSON.stringify(this.near.grantKey),
      BNB_RPC_1: "https://one.example",
      BNB_RPC_2: "https://two.example",
      RESCUE_FACTORY: FACTORY,
      BORROWER,
      SETTLER_KEYSTORE: "unused",
      SETTLER_PASSWORD_FILE: "unused",
      HOME_WALLET: HOME,
      NIGHTKEEL_STATE: "unused",
    };
  }
}
