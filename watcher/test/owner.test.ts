import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, type JsonWebKey } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Order, WAD, withdrawal } from "../health.ts";
import { grantSigner, nearAgent } from "../near.ts";
import { USDT } from "../oneclick.ts";
import {
  accessKey,
  base58,
  decimal,
  DRILL,
  inForce,
  inspect,
  makeKeys,
  nearOwner,
  ownerAccount,
  rulesFor,
  sendHome,
  units,
} from "../owner.ts";
import { BOX, HOME, NearDouble, STRANGER, World } from "./doubles.ts";

type Json = Record<string, unknown>;
const newKey = (): JsonWebKey => generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
const owner = nearOwner(newKey());
const recoveryKey = newKey();
const MINUTES = 60_000;

// NEAR before anything exists: no account, no rules, no grant, no money.
function nothing(who = owner) {
  const world = new World();
  const { near } = world;
  Object.assign(near, { policy: {}, grants: [] });
  const nonce = () => accessKey(who, "https://near.example", near.chain);
  const account = ownerAccount({ apiKey: near.apiKey, owner: who, nonce, http: world.http, clock: world });
  return { world, near, account };
}
// With one of the two keys, as the watcher or the owner uses it.
const client = (world: World, key: JsonWebKey, grant: string) =>
  nearAgent({
    agentId: world.near.agentId,
    apiKey: world.near.apiKey,
    grant: grantSigner(key, grant, () => world.time),
    approved: true,
    http: world.http,
  });
// An account with money in it, as it is before the watcher gets it.
async function opened() {
  const all = nothing();
  const { agent, grant } = await all.account.create(HOME, recoveryKey);
  all.near.usdt = 10n * WAD;
  return { ...all, agent, recovery: client(all.world, recoveryKey, grant) };
}
type Opened = Awaited<ReturnType<typeof opened>>;
const arm = ({ account, agent, near }: Opened) =>
  account.assign(agent, rulesFor(BOX, DRILL), "WATCHER", near.grantKey);
const disarm = ({ account, agent }: Opened, anyway?: boolean) =>
  account.assign(agent, rulesFor(HOME), "RECOVERY", recoveryKey, anyway);
const signed = (near: NearDouble) =>
  near.signatures.filter(({ status }) => status === "SUCCESS").map(({ body }) => body.type);
const pay = (agent: ReturnType<typeof client>, key: string, amount: bigint, box = BOX) => {
  const order: Order = { key: key.repeat(64), amount, box, ceiling: (amount + WAD / 100n) * 101n / 100n };
  return agent.withdraw(order.key, JSON.stringify(withdrawal(order)));
};

test("the owner's signatures are the ones that NEAR's own library makes", () => {
  // The example key of RFC 8037, and what near-api-js 7.5.3 returned for these two requests.
  const example = {
    kty: "OKP",
    crv: "Ed25519",
    x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
    d: "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A",
  };
  const alice = nearOwner(example, "alice.near");
  assert.deepEqual(alice.owner, {
    type: "near",
    account_id: "alice.near",
    public_key: "ed25519:FVen3X669xLzsi6N2V91DoiyzHzg1uAgqiT8jZ9nS96Z",
  });
  // Without a name, the account is the public key itself.
  const implicit = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
  assert.equal(nearOwner(example).owner.account_id, implicit);

  const args = { agent_policy_hash: "ab".repeat(32), note: "é" };
  const params = { methodName: "store_wallet_policy", args, gas: "30000000000000", deposit: "1" };
  const call = { receiverId: "outlayer.near", actions: [{ type: "FunctionCall", params }] };
  const delegate = Buffer.from(alice.delegate(call, { nonce: 7n, block: 100n }), "base64");
  assert.equal(delegate.length, 301);
  assert.equal(
    createHash("sha256").update(delegate).digest("hex"),
    "28a84c6233ab3d67ed92c9a23b2013261fa3d30e2c509698af1ab21ffeac095f",
  );
  const nonce = Buffer.alloc(32, 7).toString("base64");
  const recipient = "api.agentsonintents.com";
  assert.equal(
    alice.message({ message: '{"a":"é"}', recipient, nonce }).signature,
    "KlHMcoCQAoj4cFcSQqWpiG3LzJgcNva4JqVNpdHDTE1mZiCyktUkYIUlUeRRvyMM0SeONk5YvZ1h7s936dreDQ==",
  );
  assert.throws(() => alice.message({ message: "a", recipient, nonce: "AAAA" }), /wrong nonce/);
  assert.equal(base58(Buffer.from([0, 0, 1, 0])), "115R");
});

test("one signature opens an account that can pay the owner's wallet and nobody else", async () => {
  const { world, near, agent, recovery } = await opened();
  assert.equal(agent, near.agentId);
  assert.deepEqual(signed(near), ["agent_create"]);
  assert.deepEqual(near.owner, owner.owner);
  assert.deepEqual(near.policy, {
    frozen: false,
    actions: ["withdraw"],
    confidential: true,
    owner_approval: false,
    assets: [USDT],
    limits: {},
    max_actions_per_hour: 12,
    destinations: {
      mode: "only",
      list: [{ action: "withdraw", chain: "bsc", address: HOME, memo: null }],
    },
    budget: { daily_usd: "20", weekly_usd: null, monthly_usd: null },
    timelock_ms: 0,
  });
  assert.deepEqual((await recovery.rules(HOME, world.time)).wrong, []);
  await assert.rejects(sendHome(recovery, WAD, STRANGER, world.time), /policy_destination_denied/);
});

test("armed, the account pays the box and only the box, and never more than the cap in a day", async () => {
  const all = await opened();
  const { world, near, account, recovery } = all;
  // As in the live drill: first the way home is tried, and NEAR counts that too.
  await account.settled(await sendHome(recovery, WAD, HOME, world.time));
  const watcher = client(world, near.grantKey, await arm(all));
  assert.deepEqual(signed(near), ["agent_create", "grant_revoke", "policy_update", "grant_issue"]);
  assert.deepEqual(await watcher.rules(BOX, world.time), {
    wrong: [],
    allows: "up to 5.1 USDT each, up to 5.1 USDT a day, 2 payouts an hour",
  });
  // The owner's wallet is out of reach for both keys.
  await assert.rejects(sendHome(watcher, 2n * WAD, HOME, world.time), /policy_destination_denied/);
  await assert.rejects(sendHome(recovery, 2n * WAD, HOME, world.time), /grant_proof_invalid/);
  await assert.rejects(pay(watcher, "a", 51n * WAD / 10n), /policy_transaction_limit_exceeded/);

  const first = await pay(watcher, "b", 305n * WAD / 100n);
  await world.sleep(MINUTES);
  assert.equal(await watcher.status(first), "SUCCESS");
  await assert.rejects(pay(watcher, "c", WAD / 10n), /policy_action_limit_exceeded/); // the hour's third
  await world.sleep(60 * MINUTES);
  await assert.rejects(pay(watcher, "c", 305n * WAD / 100n), /policy_limit_exceeded/); // too much for this day
  assert.equal(near.sent("withdraw").length, 2);
  assert.equal(world.chain.usdt.get(BOX), 305n * WAD / 100n);
});

test("disarmed, the reserve goes home under the recovery key and the watcher's key is dead", async () => {
  const all = await opened();
  const { world, near, account } = all;
  const watcher = client(world, near.grantKey, await arm(all));
  // NEAR lets the rules change once in ten minutes, and says when.
  await assert.rejects(disarm(all), /policy_change_throttled, possible again at 20\d\d-/);
  await world.sleep(10 * MINUTES);
  const recovery = client(world, recoveryKey, await disarm(all));
  assert.deepEqual((await recovery.rules(HOME, world.time)).wrong, []);
  await assert.rejects(pay(watcher, "a", WAD), /grant_proof_invalid/);
  await assert.rejects(pay(recovery, "a", WAD), /policy_destination_denied/); // the box
  const id = await sendHome(recovery, 9n * WAD, HOME, world.time);
  await account.settled(id);
  assert.equal(world.chain.usdt.get(HOME), 9n * WAD - near.fee);
});

test("a frozen account pays nobody, and the way home opens while it is frozen", async () => {
  const all = await opened();
  const { world, near, account, agent } = all;
  const watcher = client(world, near.grantKey, await arm(all));
  await account.freeze(agent, true); // no waiting time, right after another change
  await assert.rejects(pay(watcher, "a", WAD), /wallet_frozen/);
  assert.match((await watcher.rules(BOX, world.time)).wrong.join(), /^the account is frozen$/);

  await world.sleep(10 * MINUTES);
  const recovery = client(world, recoveryKey, await disarm(all));
  assert.deepEqual((await recovery.rules(HOME, world.time)).wrong, ["the account is frozen"]);
  await assert.rejects(sendHome(recovery, WAD, HOME, world.time), /wallet_frozen/);
  await account.freeze(agent, false); // by now nothing but the way home is left
  await assert.rejects(pay(watcher, "a", WAD), /grant_proof_invalid/);
  await account.settled(await sendHome(recovery, WAD, HOME, world.time));
  assert.equal(world.chain.usdt.get(HOME), WAD - near.fee);

  await account.freeze(agent, true);
  await assert.rejects(account.freeze(agent, false), /agent_unfreeze_throttled, possible again at/);
});

test("while a payout is open nothing changes, unless the owner insists", async () => {
  const all = await opened();
  const { world, near, account, agent } = all;
  await account.deposit(agent, WAD); // never paid, and no reason to wait
  const watcher = client(world, near.grantKey, await arm(all));
  await world.sleep(10 * MINUTES);
  near.seconds = Infinity;
  const id = await pay(watcher, "a", WAD);
  const before = near.signatures.length;
  await assert.rejects(disarm(all), new RegExp("^Error: Still open at NEAR: " + id + "$"));
  assert.equal(near.signatures.length, before);
  const recovery = client(world, recoveryKey, await disarm(all, true));
  assert.deepEqual((await recovery.rules(HOME, world.time)).wrong, []);
  // The open payout is still found under its key, so nobody takes it for lost.
  assert.equal(await pay(watcher, "a", WAD), id);
  assert.equal(near.sent("withdraw").length, 1);
});

test("a lost answer at any point is made good by the same command, with nothing signed twice", async () => {
  const plain = await opened();
  const begun = plain.world.points;
  await arm(plain);
  const points = plain.world.points - begun;
  assert.ok(points > 20);
  for (let fuse = 1; fuse <= points; fuse++) {
    const all = await opened();
    Object.assign(all.world, { fuse: all.world.points + fuse, fatal: false });
    await assert.rejects(arm(all), /did not answer/, String(fuse));
    const watcher = client(all.world, all.near.grantKey, await arm(all));
    const { wrong, allows } = await watcher.rules(BOX, all.world.time);
    assert.deepEqual([wrong, allows.slice(0, 11)], [[], "up to 5.1 U"], String(fuse));
    const once = ["agent_create", "grant_revoke", "policy_update", "grant_issue"];
    assert.deepEqual(signed(all.near), once, String(fuse));
  }
  // Called again when all is done, it only reads.
  const before = plain.near.signatures.length;
  await arm(plain);
  assert.equal(plain.near.signatures.length, before);
});

test("the owner's key signs nothing but what was asked for", async () => {
  type Made = { preview: Json; intent: { standard: string; payload: Json }; agent_id: string };
  const edited = (value: unknown, from: string, to: string) =>
    JSON.parse(JSON.stringify(value).replaceAll(from, to));
  const calls = ({ intent }: Made) => intent.payload.actions as { params: Json }[];
  const says = (made: Made, change: Json) =>
    made.intent.payload.message = JSON.stringify({
      ...JSON.parse(String(made.intent.payload.message)),
      ...change,
    });
  const store = { params: { methodName: "store_wallet_policy" } };
  const call = (action: Json) => ({
    standard: "nep366",
    payload: { receiverId: "outlayer.near", actions: [action] },
  });
  const other = grantSigner(newKey(), "", () => 0).publicJwk;
  const cases: [string, (made: Made) => unknown, RegExp | null][] = [
    // One call opens the account, so the call has to hold the rules, the grant and nothing else.
    ["agent_create", (m) => m.intent.payload.receiverId = "other.near", /another contract/],
    ["agent_create", (m) => m.intent.payload.actions = [], /another contract/],
    [
      "agent_create",
      (m) => calls(m).push({ params: { methodName: "delete_wallet_policy" } }),
      /end of the acc/,
    ],
    ["agent_create", (m) => calls(m)[0].params.methodName = "other", /no change of the rules/],
    ["agent_create", (m) => calls(m).push({ params: { methodName: "freeze_wallet" } }), /a freeze/],
    ["agent_create", (m) => calls(m).push({ params: { methodName: "unfreeze_wallet" } }), /end of a freeze/],
    ["agent_create", (m) => calls(m)[0].params.args = { agent_policy_hash: "0".repeat(64) }, /hash of other/],
    [
      "agent_create",
      (m) => m.preview.policy = edited(m.preview.policy, HOME, STRANGER),
      /rules, destinations/,
    ],
    ["agent_create", (m) => Object.assign(m.preview.policy as Json, { native: {} }), /other rules, native/],
    ["agent_create", (m) => delete m.preview.policy, /other rules/],
    ["agent_create", (m) => m.preview.grant = edited(m.preview.grant, "public_key", "oidc"), /another key/],
    [
      "agent_create",
      (m) => m.preview.grant = edited(m.preview.grant, "RECOVERY", "OTHER"),
      /something else$/,
    ],
    ["agent_create", (m) => m.preview.grant = edited(m.preview.grant, "expires_at_ms", "x"), /another time/],
    ["agent_create", (m) => m.agent_id = "0".repeat(64), /something else$/],
    [
      "agent_create",
      (m) => m.preview.grant = edited(m.preview.grant, "ed25519:", "ed25519:1"),
      /another owner/,
    ],
    ["agent_create", (m) => m.intent.standard = "webauthn", /a form this owner cannot sign/],
    ["agent_create", (m) => m.intent.standard = "nep413", /something else: agent_create$/],
    // The end of the old grant and the new one are messages.
    ["grant_revoke", (m) => says(m, { grant_id: "0".repeat(64) }), /the end of another grant/],
    ["grant_revoke", (m) => says(m, { agent_id: "0".repeat(64) }), /another account/],
    [
      "policy_update",
      (m) => calls(m)[0].params.args = { agent_policy_hash: "0".repeat(64) },
      /hash of other/,
    ],
    ["policy_update", (m) => m.preview.revision = 9, /hash of other/],
    ["policy_update", (m) => m.agent_id = "0".repeat(64), /another account/],
    ["policy_update", (m) => calls(m).push({ params: { methodName: "other" } }), /another call/],
    ["policy_update", (m) => calls(m).push(calls(m)[0]), /another call/],
    ["policy_update", (m) => (calls(m)[0].params.args as Json).unfreeze = true, /the end of a freeze/],
    ["policy_update", (m) => (calls(m)[0].params.args as Json).locked = true, /a lock/],
    ["grant_revoke", (m) => m.intent = call(store), /a grant is a message/],
    ["grant_issue", (m) => m.intent = call(store), /a grant is a message/],
    ["agent_freeze", (m) => (calls(m)[0].params.args as Json).unfreeze = true, /the end of a freeze/],
    ["agent_freeze", (m) => calls(m).shift(), null],
    [
      "agent_unfreeze",
      (m) => (calls(m).pop(), (calls(m)[0].params.args as Json).unfreeze = true),
      null,
    ],
    ["agent_freeze", (m) => calls(m).pop(), /a freeze/],
    ["agent_freeze", (m) => calls(m)[0].params.args = { agent_policy_hash: "0".repeat(64) }, /hash of other/],
    ["agent_freeze", (m) => (m.preview.policy as Json).frozen = false, /a change of the rules/],
    [
      "agent_freeze",
      (m) => m.preview.policy = edited(m.preview.policy, BOX, STRANGER),
      /a change of the rules/,
    ],
    ["agent_freeze", (m) => m.agent_id = "0".repeat(64), /another account/],
    ["agent_unfreeze", (m) => calls(m).pop(), /the end of a freeze/],
    ["agent_unfreeze", (m) => (m.preview.policy as Json).frozen = true, /a change of the rules/],
    ["agent_unfreeze", (m) => m.preview.policy = edited(m.preview.policy, BOX, STRANGER), /a change of the/],
    [
      "policy_update",
      (m) => m.preview.policy = edited(m.preview.policy, BOX, STRANGER),
      /rules, destinations/,
    ],
    ["policy_update", (m) => m.preview.policy = edited(m.preview.policy, "51000", "99000"), /rules, limits/],
    ["grant_issue", (m) => says(m, { credential: { type: "public_key", jwk: other } }), /another key/],
    ["grant_issue", (m) => says(m, { label: "WATCHER " }), /something else$/],
    ["grant_issue", (m) => says(m, { expires_at_ms: 1 }), /another time/],
    ["grant_issue", (m) => m.intent.payload.message = `for ${m.agent_id}`, /something else$/],
  ];
  for (const [type, change, reason] of cases) {
    const { world, near } = nothing();
    const http: typeof fetch = async (input, init) => {
      const reply = await near.http(input, init);
      if (!String(input).endsWith("generate-intent") || JSON.parse(init!.body as string).type !== type) {
        return reply;
      }
      const made = await reply.json();
      change(made);
      return Response.json(made, { status: 201 });
    };
    const nonce = () => accessKey(owner, "https://near.example", near.chain);
    const account = ownerAccount({ apiKey: near.apiKey, owner, nonce, http, clock: world });
    const all = account.create(HOME, recoveryKey).then(({ agent }) =>
      account.assign(agent, rulesFor(BOX, DRILL), "WATCHER", near.grantKey)
        .then(() => account.freeze(agent, true)).then(() => account.freeze(agent, false))
    );
    if (reason === null) { // allowed as well, so it is signed, and only the double finds that it is not its own text
      await assert.rejects(all, /intent_payload_mismatch/, type + String(change));
      continue;
    }
    await assert.rejects(all, reason, type + String(change));
    assert.ok(!signed(near).includes(type), type + String(change));
  }
  // A change of destinations alone comes as a message, which has to name the new address.
  const all = await opened();
  await all.account.assign(all.agent, rulesFor(STRANGER), "RECOVERY", recoveryKey);
  const { body, intent } = all.near.signatures.at(-1)!;
  assert.equal(intent.standard, "nep413");
  const made = JSON.parse(JSON.stringify({ intent, preview: { policy: body.policy } }));
  inspect(body, made);
  assert.throws(() => inspect(body, edited(made, STRANGER, BOX)), /other/);
  made.intent.payload.message = made.intent.payload.message.replace(STRANGER, BOX);
  assert.throws(() => inspect(body, made), /other destinations/);
  const vote = { type: "approval_vote", agent_id: all.agent };
  const text = { intent: { standard: "nep413", payload: { message: all.agent } } };
  assert.throws(() => inspect(vote, text), /approval_vote/);
});

test("only the owner's own key can act for the account", async () => {
  const { world, near, agent } = await opened();
  const stranger = nearOwner(newKey(), owner.owner.account_id);
  const nonce = () => accessKey(stranger, "https://near.example", near.chain);
  const thief = ownerAccount({ apiKey: near.apiKey, owner: stranger, nonce, http: world.http, clock: world });
  await assert.rejects(thief.freeze(agent, true), /policy_delegate_owner_mismatch/);
  await assert.rejects(thief.assign(agent, rulesFor(STRANGER), "WATCHER", near.grantKey), /signer_mismatch/);
  assert.deepEqual(signed(near), ["agent_create"]);

  // An account without this key is noticed before anything is signed.
  const nobody = nothing(nearOwner(newKey(), "nobody.near"));
  await assert.rejects(nobody.account.create(HOME, recoveryKey), /nobody\.near does not exist/);
  assert.deepEqual(signed(nobody.near), []);
  const answers: [Response | Error, RegExp][] = [
    [new TypeError("fetch failed"), /did not answer/],
    [new Response("<html>"), /does not exist, or this is no full-access key/],
    [
      Response.json({ result: { nonce: 1, block_height: 2, permission: { FunctionCall: {} } } }),
      /no full-acc/,
    ],
  ];
  for (const [answer, reason] of answers) {
    const http = () => answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    await assert.rejects(accessKey(owner, "https://near.example", http), reason);
  }
});

test("a deposit address is asked for once, for the exact amount, and the money can go home", async () => {
  const { world, near, account, agent, recovery } = await opened();
  near.usdt = 0n;
  const deposit = await account.deposit(agent, 10n * WAD);
  assert.match(deposit.to, /^0x[0-9a-f]{40}$/);
  assert.equal((await account.deposit(agent, 10n * WAD)).to, deposit.to); // the answer was lost, say
  assert.equal(near.operations.length, 1);
  assert.equal((await account.status(deposit.id)).status, "PENDING_DEPOSIT");
  near.pay(deposit.to, 10n * WAD);
  assert.equal((await account.settled(deposit.id)).status, "SUCCESS");
  // Asked for again after it was paid, the address is not given out for a second payment.
  await assert.rejects(account.deposit(agent, 10n * WAD), /This deposit is SUCCESS/);

  assert.equal(await recovery.usdt(), 10n * WAD);
  const id = await sendHome(recovery, WAD, HOME, world.time);
  assert.equal(await sendHome(recovery, WAD, HOME, world.time), id); // the same command again pays nothing
  await account.settled(id);
  assert.equal(world.chain.usdt.get(HOME), WAD - near.fee);
  assert.equal(await recovery.usdt(), 9n * WAD);
});

test("an offer of another deposit is refused, and a failed one is named", async () => {
  const { world, near, account, agent } = await opened();
  const offers: [Json, RegExp][] = [
    [{ min_amount: "1" }, /another deposit/],
    [{ memo: "7" }, /another deposit/],
    [{ expires_at: new Date(world.time - 1).toISOString() }, /This deposit is/],
    [{ deposit_address: "op_123" }, /Invalid address/],
  ];
  for (const [change, reason] of offers) {
    const http: typeof fetch = async (input, init) => {
      const body = await (await near.http(input, init)).json();
      return Response.json({ ...body, details: { ...body.details, ...change } });
    };
    const nonce = () => Promise.reject(Error("a deposit needs no signature"));
    const other = ownerAccount({ apiKey: near.apiKey, owner, nonce, http, clock: world });
    await assert.rejects(other.deposit(agent, 10n * WAD), reason);
  }
  const { id } = await account.deposit(agent, 10n * WAD);
  near.operations[0].status = "REFUNDED";
  await assert.rejects(account.settled(id), /REFUNDED/);
});

test("the receipt is handed out once it is in the public log, without the account's own data", async () => {
  const all = await opened();
  const { world, near, account, agent } = all;
  const id = await pay(client(world, near.grantKey, await arm(all)), "a", WAD);
  await assert.rejects(account.receipt(agent, id), /receipt_not_available/);
  await world.sleep(MINUTES);
  assert.equal(await account.receipt(agent, id), null); // paid, and not yet in the log
  await world.sleep(MINUTES);
  const receipt = await account.receipt(agent, id);
  assert.deepEqual(Object.keys(receipt!), ["version", "origin", "leaf_index", "opening", "terms"]);
  assert.equal(JSON.parse(String(receipt!.terms)).reference, "nk-" + "a".repeat(64));
  assert.ok(!JSON.stringify(receipt).includes(near.agentId));
});

test("rules that are still being written are waited for, and other faults are not", async () => {
  const world = new World();
  const answers = (...wrong: string[][]) => () =>
    Promise.resolve({ wrong: wrong.shift() ?? [], allows: "all" });
  const late = ["the policy is not in force", "the account is frozen"];
  const begun = world.time;
  assert.deepEqual(await inForce(answers(late, late), world), { wrong: [], allows: "all" });
  assert.equal(world.time - begun, 4000);
  assert.deepEqual((await inForce(answers(["the account is frozen"]), world)).wrong, [
    "the account is frozen",
  ]);
  const never = () => Promise.resolve({ wrong: late, allows: "all" });
  assert.deepEqual((await inForce(never, world)).wrong, late);
  assert.equal(world.time - begun, 64_000);
});

test("new keys are private files that are never overwritten, and amounts are read exactly", () => {
  const state = fileURLToPath(new URL("../.state/", import.meta.url));
  mkdirSync(state, { recursive: true });
  const folder = mkdtempSync(state);
  after(() => rmSync(folder, { recursive: true }));
  const keys = join(folder, "keys");
  const account = makeKeys(keys);
  const read = (file: string) => readFileSync(join(keys, file), "utf8");
  const settings = { owner: "OWNER_KEY", watcher: "WATCHER_GRANT_KEY", recovery: "RECOVERY_GRANT_KEY" };
  const publicKeys = Object.entries(settings).map(([file, setting]) => {
    assert.equal(statSync(join(keys, file + ".env")).mode & 0o077, 0);
    const [, name, value] = /^(\w+)='(.*)'\n$/.exec(read(file + ".env"))!;
    assert.equal(name, setting);
    return nearOwner(JSON.parse(value)).owner.account_id;
  });
  assert.equal(new Set(publicKeys).size, 3);
  assert.equal(publicKeys[0], account);
  const before = read("owner.env");
  assert.throws(() => makeKeys(keys), /EEXIST|exists/);
  assert.equal(read("owner.env"), before);

  assert.deepEqual(["10", "3.05", "0.000001"].map(units), [10n * WAD, 305n * WAD / 100n, WAD / 1_000_000n]);
  for (const text of ["", "0", "0.0", "-1", "1e3", "1,5", ".5", "1.0000001"]) {
    assert.throws(() => units(text));
  }
  const amounts = [0n, 1n, WAD, 10n * WAD, 100n * WAD, 6828693n * WAD / 1_000_000n];
  const texts = ["0", "0.000000000000000001", "1", "10", "100", "6.828693"];
  assert.deepEqual(amounts.map(decimal), texts);
  assert.throws(() => rulesFor("0x12"), /Invalid address/);
  const passkey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  assert.throws(() => nearOwner(passkey), /Ed25519/);
});
