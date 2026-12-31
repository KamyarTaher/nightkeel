// The owner's side of the account at NEAR: opens it, funds it, hands it to the watcher and takes it back. The watcher
// needs none of this, and the owner's key does not belong near it.
//
//   node watcher/owner.ts keys FOLDER            three new keys, readable by you only: owner, watcher and recovery
//   node watcher/owner.ts box FACTORY BORROWER   the box of this loan, once two nodes show the factory built here
//   node watcher/owner.ts create HOME            open an account that can pay this wallet and nobody else
//   node watcher/owner.ts deposit USDT           ask for the one-time address that takes exactly this amount
//   node watcher/owner.ts balance                what the reserve holds now
//   node watcher/owner.ts home USDT|all HOME     send this much of the reserve to that wallet
//   node watcher/owner.ts arm BOX                from now on only the box can be paid, by the watcher
//   node watcher/owner.ts disarm HOME            from now on only this wallet can be paid, by the recovery key. With
//                                                "anyway" after it, also while NEAR still has a payout open
//   node watcher/owner.ts freeze | unfreeze      stop every payout, or allow them again
//   node watcher/owner.ts status ID              what became of a deposit, a payout or a signature
//   node watcher/owner.ts receipt ID FILE        the public receipt of a payout, for tools/rescue-record.mjs
//
// The settings come from the environment: NEAR_INTENTS_AGENT_API_KEY, OWNER_KEY, WATCHER_GRANT_KEY, RECOVERY_GRANT_KEY,
// BNB_RPC_1 and BNB_RPC_2, and once the account exists NEAR_AGENT_ID and RECOVERY_GRANT_ID. The owner is an ordinary NEAR
// account. OWNER_ACCOUNT names it. Without it, it is the account whose name is the public key, which exists as soon as
// somebody has sent it a little NEAR. NEAR_RPC is the node that is asked for its nonce.
import { Buffer } from "node:buffer";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type JsonWebKey,
  randomUUID,
  sign,
} from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { address, boxAddress, builds, checkFactory, factoryCode, node } from "./bnb.ts";
import { failure, grantSigner, type Json, list, nearAgent, nearClient, object } from "./near.ts";
import { type Clock, USDT } from "./oneclick.ts";

// Dollars and cents of USDT, as the 18 decimals of BNB Chain count them.
export function units(text: string): bigint {
  const [, whole = "", part = ""] = /^(\d{1,6})(?:\.(\d{1,6}))?$/.exec(text) ?? [];
  const amount = BigInt(whole + part.padEnd(18, "0"));
  if (whole === "" || amount === 0n) throw Error("An amount is written like 10 or 3.05");
  return amount;
}

// The same amount as a text, with every decimal it has.
export function decimal(amount: bigint): string {
  const digits = amount.toString().padStart(19, "0");
  return (digits.slice(0, -18) + "." + digits.slice(-18)).replace(/\.?0+$/, "");
}

// --- What a NEAR account signs ---

const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest();

export function base58(data: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let text = "";
  for (let rest = BigInt("0x0" + Buffer.from(data).toString("hex")); rest > 0n; rest /= 58n) {
    text = alphabet[Number(rest % 58n)] + text;
  }
  return "1".repeat(data.findIndex((byte) => byte !== 0)) + text;
}

// Borsh, the way NEAR writes a message: little-endian numbers, and a length before every text and list.
function number(value: bigint | number, size: number): Buffer {
  const out = Buffer.alloc(size);
  let rest = BigInt(value);
  for (let i = 0; i < size; i++, rest >>= 8n) out[i] = Number(rest & 255n);
  if (rest !== 0n) throw Error("A number does not fit");
  return out;
}
const blob = (data: Buffer) => Buffer.concat([number(data.length, 4), data]);
const text = (value: unknown) => blob(Buffer.from(String(value)));

// The owner: a NEAR account and one of its full-access keys.
export function nearOwner(privateJwk: JsonWebKey, account?: string) {
  const key = createPrivateKey({ key: privateJwk, format: "jwk" });
  const { crv, x } = createPublicKey(key).export({ format: "jwk" });
  if (crv !== "Ed25519") throw Error("The owner's key has to be Ed25519");
  const raw = Buffer.from(x!, "base64url");
  const account_id = account ?? raw.toString("hex");
  const public_key = "ed25519:" + base58(raw);
  return {
    owner: { type: "near", account_id, public_key },

    // NEP-366: a call that NEAR's service sends and pays for. It is good once, and for about ten minutes.
    delegate(payload: Json, { nonce, block }: { nonce: bigint; block: bigint }): string {
      const calls = list(payload.actions).map(({ params }) => object(params)).map((call) =>
        Buffer.concat([
          number(2, 1),
          text(call.methodName),
          blob(Buffer.from(JSON.stringify(call.args))),
          number(BigInt(call.gas as string), 8),
          number(BigInt(call.deposit as string), 16),
        ])
      );
      const action = Buffer.concat([
        text(account_id),
        text(payload.receiverId),
        number(calls.length, 4),
        ...calls,
        number(nonce + 1n, 8),
        number(block + 1000n, 8),
        number(0, 1),
        raw,
      ]);
      const signature = sign(null, hash(Buffer.concat([number(2 ** 30 + 366, 4), action])), key);
      return Buffer.concat([action, number(0, 1), signature]).toString("base64");
    },

    // NEP-413: a text that can never be a transaction.
    message(payload: Json): { public_key: string; signature: string } {
      const nonce = Buffer.from(String(payload.nonce), "base64");
      if (nonce.length !== 32) throw Error("NEAR sent a wrong nonce");
      const data = [
        number(2 ** 31 + 413, 4),
        text(payload.message),
        nonce,
        text(payload.recipient),
        number(0, 1),
      ];
      return { public_key, signature: sign(null, hash(Buffer.concat(data)), key).toString("base64") };
    },
  };
}
export type Owner = ReturnType<typeof nearOwner>;

// The nonce of the owner's key, from any public NEAR node. An account that does not exist, or a key that may not act for
// it, is found here and not at the signature.
export async function accessKey({ owner }: Owner, url: string, http: typeof fetch = fetch) {
  const { account_id, public_key } = owner;
  const params = { request_type: "view_access_key", finality: "final", account_id, public_key };
  const reply = await http(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "query", params }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw Error("The NEAR node did not answer");
  });
  const { result } = object(await reply.json().catch(() => undefined));
  const { nonce, block_height, permission } = object(result);
  if (permission !== "FullAccess") {
    throw Error(`${account_id} does not exist, or this is no full-access key of it`);
  }
  return { nonce: BigInt(nonce as number), block: BigInt(block_height as number) };
}

// --- What the owner agrees to ---

// USDT out of the confidential balance, to one address on BNB Chain and nowhere else. No swap, so whoever takes over a
// key cannot turn the reserve into another token. With `cap`, NEAR itself lets no more than that through in a day, all
// that a payout may take included, in two payouts an hour at most. NEAR also counts what went home before that, so one
// payout an hour would refuse the rescue that follows the owner's test.
export function rulesFor(to: string, cap?: bigint) {
  const most = cap === undefined ? undefined : { [USDT]: cap.toString() };
  return {
    frozen: false,
    actions: ["withdraw"],
    confidential: true,
    owner_approval: false,
    assets: [USDT],
    limits: most === undefined ? {} : { per_transaction: most, daily: most },
    max_actions_per_hour: most === undefined ? 12 : 2,
    destinations: {
      mode: "only",
      list: [{ action: "withdraw", chain: "bsc", address: address(to), memo: null }],
    },
    budget: { daily_usd: "20", weekly_usd: null, monthly_usd: null },
    timelock_ms: 0,
  };
}
// The most that the one payout of a drill may take, in USDT: enough for a loan of 10 USDT down to health 1.30.
export const DRILL = units("5.1");

// NEAR hashes the rules in this form: keys in order, no spaces.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const parts = Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1);
  return `{${parts.map(([name, part]) => JSON.stringify(name) + ":" + canonical(part)).join(",")}}`;
}
const digest = (value: Json) => hash(canonical(value)).toString("hex");
const WALLETS = "outlayer.near"; // the contract that keeps the rules of every account

// NEAR writes the text, so it is read before it is signed: the rules and the key have to be the ones asked for.
// `now` is what NEAR says about the account before the change: its tenant and its rules.
export function inspect(request: Json, made: Json, now: { tenant?: unknown; policy?: Json } = {}): void {
  const demand = (ok: unknown, what: string) => {
    if (!ok) throw Error("NEAR asks the owner to sign something else: " + what);
  };
  const { standard, payload } = object(made.intent);
  const preview = object(made.preview);
  const { receiverId, actions, message } = object(payload);
  const grant = object(request.type === "agent_create" ? request.grant : request);

  const asked = object(request.policy);
  const shown = object(preview.policy);
  // How NEAR hashes a set of rules, whoever changes them.
  const rulesHash = (tenantId: unknown, agentId: unknown, revision: unknown) =>
    digest({ domain: "near-intents-agent-api.policy.v1", tenantId, agentId, revision, policy: shown });
  const stop = request.type === "agent_freeze";
  for (const name of new Set([...Object.keys(asked), ...(request.policy ? Object.keys(shown) : [])])) {
    // The one rule NEAR may fill in by itself. It is about an action that is not allowed.
    if (name !== "limit_order") demand(isDeepStrictEqual(shown[name], asked[name]), "other rules, " + name);
  }
  const sameGrant = (signed: Json, agent: unknown) => {
    demand(signed.agent_id === agent && signed.label === grant.label, "a grant for something else");
    demand(isDeepStrictEqual(signed.credential, grant.credential), "a grant for another key");
    demand(signed.expires_at_ms === Date.parse(String(grant.expires_at)), "a grant for another time");
  };

  if (standard === "nep366") {
    const calls = list(actions).map(({ params }) => object(params));
    const names = calls.map(({ methodName }) => methodName);
    const store = object(calls.find(({ methodName }) => methodName === "store_wallet_policy")?.args);
    demand(receiverId === WALLETS && calls.length > 0, "a call to another contract");
    demand(!String(request.type).startsWith("grant_"), "a call, and a grant is a message");
    demand(!names.includes("delete_wallet_policy"), "the end of the account");
    const written = names.includes("store_wallet_policy");
    // The contract ends a freeze by a call of its own or by an argument of the other one.
    const lifts = names.includes("unfreeze_wallet") || store.unfreeze === true;
    demand(stop === names.includes("freeze_wallet") || asked.frozen === true, "a freeze");
    demand((request.type === "agent_unfreeze") === lifts, "the end of a freeze");
    if (request.policy !== undefined) demand(written, "no change of the rules");
    else if (written) {
      // NEAR writes the rules again with a freeze and with its end. Nothing else in them may change.
      demand(isDeepStrictEqual(shown, { ...now.policy, frozen: stop }), "a change of the rules");
    }
    // Each call once and no other. A lock would need approvers we do not have.
    const known = ["store_wallet_policy", "freeze_wallet", "unfreeze_wallet"];
    demand(known.filter((name) => names.includes(name)).length === calls.length, "another call");
    demand(store.locked !== true, "a lock");
    if (request.type !== "agent_create" && written) {
      demand(made.agent_id === request.agent_id, "another account");
      const hash = rulesHash(now.tenant, request.agent_id, preview.revision);
      demand(store.agent_policy_hash === hash, "a hash of other rules");
    }
    if (request.type === "agent_create") {
      const signed = object(object(preview.grant).owner_message);
      sameGrant(signed, made.agent_id);
      demand(isDeepStrictEqual(signed.owner, request.owner), "a grant by another owner");
      // The published form of a first set of rules together with its grant.
      const policy_commitment = rulesHash(signed.tenant_id, made.agent_id, 1);
      const all = { domain: "near-intents-agent-api.agent-create.v1", policy_commitment, grant: signed };
      demand(store.agent_policy_hash === digest(all), "a hash of other rules");
    }
  } else if (standard === "nep413") {
    const says = String(message);
    demand(says.includes(String(request.agent_id)), "a message about another account");
    if (request.type === "grant_issue") {
      let signed: Json = {};
      try {
        signed = object(JSON.parse(says));
      } catch { /* stays empty, and is refused */ }
      sameGrant(signed, request.agent_id);
    } else if (request.type === "grant_revoke") {
      demand(says.includes(String(request.grant_id)), "the end of another grant");
    } else if (request.type === "policy_update") {
      const { list: where } = object(asked.destinations);
      demand(list(where).every((d) => says.includes(String(d.address))), "other destinations");
    } else demand(false, String(request.type));
  } else demand(false, "a form this owner cannot sign");
}

// --- The account ---

export function ownerAccount({ apiKey, owner, nonce, http, clock }: {
  apiKey: string;
  owner: Owner;
  nonce: () => ReturnType<typeof accessKey>;
  http?: typeof fetch;
  clock: Clock;
}) {
  const { ask, read } = nearClient(apiKey, http);
  async function post(path: string, body: Json, key?: string): Promise<Json> {
    const reply = await ask(path, { body: JSON.stringify(body), key });
    if (reply.status < 200 || reply.status > 202) {
      const { code, availableAt } = failure(reply);
      throw Error("NEAR: " + code + (availableAt ? ", possible again at " + availableAt : ""));
    }
    return reply.body;
  }
  const status = (id: string) => read("/v1/status", { correlation_id: id, wait_ms: "5000" });

  // Waits for the end, for up to five minutes.
  async function settled(id: string): Promise<Json> {
    for (let i = 0; i < 300; i++) {
      const now = await status(id);
      if (now.status === "SUCCESS") return now;
      if (["FAILED", "REFUNDED", "NEEDS_REVIEW"].includes(String(now.status))) {
        throw Error(`NEAR: ${now.status}, ${now.failure_code}. ${id}`);
      }
      await clock.sleep(1000);
    }
    throw Error("Still open at NEAR: " + id);
  }

  async function signed(request: Json): Promise<Json> {
    const made = await post("/v1/generate-intent", request, randomUUID());
    if (object(made.intent).standard === "nep366" && request.type !== "agent_create") {
      const { tenant_id: tenant } = await read("/v1/whoami");
      const { policy } = await read(`/v1/agents/${request.agent_id}/policy`);
      inspect(request, made, { tenant, policy: object(policy) });
    } else inspect(request, made);
    const intent = object(made.intent);
    const payload = object(intent.payload);
    const proof = intent.standard === "nep366"
      ? { signed_delegate: owner.delegate(payload, await nonce()) }
      : owner.message(payload);
    const { correlation_id } = made;
    const signed_data = { ...intent, ...proof };
    await post("/v1/submit-intent", { type: request.type, correlation_id, signed_data });
    return object((await settled(String(correlation_id))).details);
  }

  const grantFor = (label: string, jwk: JsonWebKey) => ({
    label,
    credential: { type: "public_key", jwk: grantSigner(jwk, "", clock.now).publicJwk },
    expires_at: new Date(Math.floor(clock.now() / 1000) * 1000 + 30 * 86_400_000).toISOString(),
  });

  return {
    status,
    settled,

    // A new account pays only the owner's own wallet, so the way back can be tried before anything else.
    async create(home: string, recovery: JsonWebKey) {
      const { agent_id, grant, grant_install } = await signed({
        type: "agent_create",
        name: "Reserve",
        owner: owner.owner,
        policy: rulesFor(home),
        grant: grantFor("RECOVERY", recovery),
      });
      if (grant_install !== "installed") {
        throw Error(`The account ${agent_id} exists without a grant: ${grant_install}`);
      }
      return { agent: String(agent_id), grant: String(object(grant).grant_id) };
    },

    // Gives the account one purpose and one key: ends every other grant, sets the rules, then issues this grant. After a
    // failure half way it can be called again, and does only what is left. A payout can only be asked for again under
    // the grant it was sent with, so nothing changes while one is open. `anyway` is for one that NEAR never closes.
    async assign(
      agent: string,
      rules: ReturnType<typeof rulesFor>,
      label: string,
      jwk: JsonWebKey,
      anyway = false,
    ): Promise<string> {
      const account = "/v1/agents/" + agent;
      const { pending_operations } = await read(account + "/containment");
      // Money that somebody may still send in needs no grant.
      const open = list(object(pending_operations).data).filter(({ status }) => status !== "PENDING_DEPOSIT");
      if (open.length > 0 && !anyway) {
        throw Error("Still open at NEAR: " + open.map(({ operation_id }) => operation_id).join(", "));
      }
      const { credential } = grantFor(label, jwk);
      const live = list((await read(account + "/grants")).data).filter((g) =>
        g.revoked_at === null && Date.parse(String(g.expires_at)) > clock.now()
      );
      const mine = live.find((g) => isDeepStrictEqual(object(g.owner_message).credential, credential));
      for (const { grant_id } of live.filter((g) => g !== mine)) {
        await signed({ type: "grant_revoke", agent_id: agent, grant_id });
      }
      const { policy: now, revision } = await read(account + "/policy");
      const policy = { ...rules, frozen: object(now).frozen === true }; // only `unfreeze` ends a freeze
      const same = Object.entries(policy).every(([name, value]) =>
        isDeepStrictEqual(object(now)[name], value)
      );
      if (!same) {
        await signed({ type: "policy_update", agent_id: agent, policy, expected_revision: revision });
      }
      if (mine) return String(mine.grant_id);
      const { grant } = await signed({ type: "grant_issue", agent_id: agent, ...grantFor(label, jwk) });
      return String(object(grant).grant_id);
    },

    // Only the part that is made to be handed over. The rest of NEAR's answer names the grant and stays here.
    async receipt(agent: string, operation: string): Promise<Json | null> {
      const { status, receipt } = await read(`/v1/agents/${agent}/operations/${operation}/receipt`);
      if (status !== "PROVEN") return null;
      const { version, origin, leaf_index, opening, terms } = object(receipt);
      return { version, origin, leaf_index, opening, terms };
    },

    freeze: (agent: string, frozen: boolean) =>
      signed({ type: frozen ? "agent_freeze" : "agent_unfreeze", agent_id: agent }),

    // The same amount on the same day gives the same address again, so a lost answer never makes a second one.
    async deposit(agent: string, amount: bigint) {
      const day = new Date(clock.now()).toISOString().slice(0, 10);
      const body = { origin_asset: USDT, amount: amount.toString(), confidential: true };
      const made = await post(`/v1/agents/${agent}/deposit`, body, `deposit-${day}-${amount}`);
      const { deposit_address, memo, min_amount, expires_at } = object(made.details);
      if (min_amount !== amount.toString() || memo) throw Error("NEAR offers another deposit");
      if (made.status !== "PENDING_DEPOSIT" || !(Date.parse(String(expires_at)) > clock.now())) {
        throw Error(`This deposit is ${made.status}. ${made.correlation_id}`);
      }
      return { to: address(deposit_address), id: String(made.correlation_id), expires: String(expires_at) };
    },
  };
}

// Out of the reserve to the owner's wallet, under the recovery grant. The same amount to the same wallet goes only once a
// day, so a repeated command never sends it twice.
export async function sendHome(
  agent: ReturnType<typeof nearAgent>,
  amount: bigint,
  home: string,
  now: number,
) {
  const day = new Date(now).toISOString().slice(0, 10);
  const body = {
    asset: USDT,
    amount: amount.toString(),
    chain: "bsc",
    recipient: address(home),
    confidential: true,
    async: true,
  };
  return await agent.withdraw(`home-${day}-${amount}-${body.recipient}`, JSON.stringify(body));
}

// Asks until the rules are in force, for up to a minute.
export async function inForce(ask: () => Promise<{ wrong: string[]; allows: string }>, clock: Clock) {
  for (let i = 0;; i++) {
    const answer = await ask();
    if (i === 30 || !answer.wrong.includes("the policy is not in force")) return answer;
    await clock.sleep(2000);
  }
}

// Three files, so that each key can live where it is needed. Returns the owner's NEAR account.
export function makeKeys(folder: string): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const keys = ["owner", "watcher", "recovery"].map(() =>
    generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" })
  );
  ["OWNER_KEY", "WATCHER_GRANT_KEY", "RECOVERY_GRANT_KEY"].forEach((setting, i) => {
    const file = join(folder, setting.split("_")[0].toLowerCase() + ".env");
    writeFileSync(file, `${setting}='${JSON.stringify(keys[i])}'\n`, { flag: "wx", mode: 0o600 });
  });
  return nearOwner(keys[0]).owner.account_id;
}

async function main([command, ...rest]: string[]): Promise<void> {
  const setting = (name: string): string => {
    const value = process.env[name]?.trim();
    if (!value) throw Error("Missing setting: " + name);
    return value;
  };
  const jwk = (name: string): JsonWebKey => {
    const value = setting(name);
    try {
      return JSON.parse(value);
    } catch {
      throw Error(name + " has to be a JSON Web Key"); // the parser's own message would quote it
    }
  };
  if (command === "keys" && rest.length === 1) {
    const account = makeKeys(rest[0]);
    return console.log(
      `Written: owner.env, watcher.env and recovery.env.\nThe owner's NEAR account: ${account}`,
    );
  }
  if (command === "box" && rest.length === 2) {
    const [factory, borrower] = rest.map(address);
    const { factory: expected, box } = builds();
    await checkFactory(
      [node(setting("BNB_RPC_1")), node(setting("BNB_RPC_2"))],
      factory,
      factoryCode(expected),
    );
    return console.log(boxAddress(factory, borrower, box.bytecode.object));
  }

  const clock: Clock = { now: Date.now, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) };
  const apiKey = setting("NEAR_INTENTS_AGENT_API_KEY");
  const owner = nearOwner(jwk("OWNER_KEY"), process.env.OWNER_ACCOUNT?.trim() || undefined);
  const nonce = () => accessKey(owner, process.env.NEAR_RPC?.trim() || "https://rpc.mainnet.near.org");
  const account = ownerAccount({ apiKey, owner, nonce, clock });
  const agent = () => setting("NEAR_AGENT_ID");
  const client = (key: string, grant: string) =>
    nearAgent({ agentId: agent(), apiKey, grant: grantSigner(jwk(key), grant, clock.now), approved: true });
  const recovery = () => client("RECOVERY_GRANT_KEY", setting("RECOVERY_GRANT_ID"));
  const shown = ({ status, failure_code, details }: Json) => {
    const { tx_hash, destination_tx_hash, amount_out } = object(details);
    console.log(JSON.stringify({ status, failure_code, tx_hash, destination_tx_hash, amount_out }));
  };
  const assign = async (label: "WATCHER" | "RECOVERY", to: string, cap?: bigint, anyway = false) => {
    const key = `${label}_GRANT_KEY`;
    const grant = await account.assign(agent(), rulesFor(to, cap), label, jwk(key), anyway);
    console.log(`${label}_GRANT_ID=${grant}`);
    // Read back from the account, because a signature is not yet a rule. NEAR may need a moment to write it.
    const { wrong, allows } = await inForce(() => client(key, grant).rules(address(to), clock.now()), clock);
    if (wrong.length > 0) throw Error("The account is not ready: " + wrong.join("; "));
    console.log(`Only ${address(to)} can be paid: ${allows}`);
  };

  if (command === "create" && rest.length === 1) {
    const made = await account.create(rest[0], jwk("RECOVERY_GRANT_KEY"));
    console.log(`NEAR_AGENT_ID=${made.agent}\nRECOVERY_GRANT_ID=${made.grant}`);
  } else if (command === "deposit" && rest.length === 1) {
    const { to, id, expires } = await account.deposit(agent(), units(rest[0]));
    console.log(
      `Send exactly ${rest[0]} USDT on BNB Chain, once, to ${to}\nbefore ${expires}. Then: status ${id}`,
    );
  } else if (command === "balance" && rest.length === 0) {
    console.log(decimal(await recovery().usdt()) + " USDT");
  } else if (command === "home" && rest.length === 2) {
    const amount = rest[0] === "all" ? await recovery().usdt() : units(rest[0]);
    if (amount === 0n) throw Error("The reserve is empty");
    const id = await sendHome(recovery(), amount, rest[1], clock.now());
    console.log(id);
    shown(await account.settled(id));
  } else if (command === "arm" && rest.length === 1) {
    await assign("WATCHER", rest[0], DRILL);
  } else if (command === "disarm" && (rest.length === 1 || rest[1] === "anyway")) {
    await assign("RECOVERY", rest[0], undefined, rest[1] === "anyway");
  } else if (command === "receipt" && rest.length === 2) {
    const receipt = await account.receipt(agent(), rest[0]);
    if (receipt === null) {
      throw Error("The public log does not hold this receipt yet. Ask again in some minutes");
    }
    writeFileSync(rest[1], JSON.stringify(receipt) + "\n", { flag: "wx" });
    console.log("Written: " + rest[1]);
  } else if (command === "status" && rest.length === 1) {
    shown(await account.status(rest[0]));
  } else if ((command === "freeze" || command === "unfreeze") && rest.length === 0) {
    await account.freeze(agent(), command === "freeze");
    console.log(command === "freeze" ? "Frozen. Nothing can be paid." : "Payouts are possible again.");
  } else {
    throw Error("Usage: see the first lines of watcher/owner.ts");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
