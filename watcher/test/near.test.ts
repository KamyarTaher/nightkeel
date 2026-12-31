import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { type Order, WAD, withdrawal } from "../health.ts";
import { grantSigner, nearAgent } from "../near.ts";
import { USDT, ZEC } from "../oneclick.ts";
import { Refused } from "../worker.ts";
import { BOX, HOME, NearDouble } from "./doubles.ts";

const start = 1_799_000_000_000;
const key = "c".repeat(64);
const order: Order = { key, amount: 3n * WAD, box: BOX, ceiling: 31n * WAD / 10n };
const body = JSON.stringify(withdrawal(order));

// One account with 10 USDT, and the client that the watcher uses for it.
function account(approved = true) {
  const world = { time: start };
  const near = new NearDouble(() => world.time);
  near.usdt = 10n * WAD;
  let send = near.http;
  const events: [string, Record<string, unknown>?][] = [];
  const agent = nearAgent({
    agentId: near.agentId,
    apiKey: near.apiKey,
    grant: grantSigner(near.grantKey, near.grants[0].id, () => world.time),
    approved,
    http: (input, init) => send(input, init),
    log: (event, details) => events.push([event, details]),
  });
  const through = (next: typeof fetch) => send = next;
  return { world, near, agent, events, through };
}
const lost = () => Promise.reject(new TypeError("fetch failed"));
const revoke = (near: NearDouble) => near.grants[0].revoked = "2026-12-31T00:00:00.000Z";

test("a proof carries the published thumbprint and signs exactly one request", () => {
  // The example key of RFC 8037, appendix A. Its thumbprint is printed there.
  const example = {
    kty: "OKP",
    crv: "Ed25519",
    x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
    d: "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A",
  };
  const signer = grantSigner(example, "grant", () => start + 999);
  assert.deepEqual(signer.publicJwk, { kty: "OKP", crv: "Ed25519", x: example.x });
  const proof = signer.proof("POST", "/v1/agents/a/withdraw", '{"a":"é"}', "key-of-1");
  const [header, claims, signature] = proof.split(".");
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
  assert.deepEqual(read(header), { alg: "EdDSA" });
  const { jti, ...rest } = read(claims);
  assert.match(jti, /^[0-9a-f-]{36}$/);
  const issuer = "urn:ietf:params:oauth:jwk-thumbprint:sha-256:kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k";
  assert.deepEqual(rest, {
    iss: issuer,
    sub: issuer,
    aud: "https://api.agentsonintents.com/v1/agents/a/withdraw",
    grant_id: "grant",
    htm: "POST",
    // sha256 of the UTF-8 bytes, from a separate tool
    body_sha256: "b3a092a6af48807fa9482b2ee140105575daa26d5b24b3c0e60a7e2dee6683b1",
    idempotency_key: "key-of-1",
    iat: start / 1000,
    exp: start / 1000 + 60,
  });
  const publicKey = createPublicKey({ key: example, format: "jwk" });
  assert.ok(verify(null, Buffer.from(header + "." + claims), publicKey, Buffer.from(signature, "base64url")));
  assert.notEqual(signer.proof("POST", "/v1/agents/a/withdraw", '{"a":"é"}', "key-of-1"), proof);

  const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  assert.throws(() => grantSigner(other, "grant", () => start), /Ed25519/);
});

test("a payout whose answer is lost is repeated with the same key and body, and NEAR pays once", async () => {
  const { near, agent, through } = account();
  through(async (input, init) => {
    await near.http(input, init);
    return await lost();
  });
  await assert.rejects(agent.withdraw(key, body), /did not answer/);
  through(near.http);
  // The double accepts no proof twice, so the second request carried a new one.
  const operation = await agent.withdraw(key, body);
  assert.equal(await agent.withdraw(key, body), operation);
  assert.deepEqual(near.sent("withdraw").map((o) => [o.id, o.body]), [[operation, body]]);
  // Another body under this key opens nothing either. What the key has opened is followed.
  assert.equal(await agent.withdraw(key, body.replace("nk-", "nk_")), operation);
  assert.equal(near.operations.length, 1);
});

test("without approval nothing that moves money leaves, and reads and previews still work", async () => {
  const { near, agent } = account(false);
  await assert.rejects(agent.withdraw(key, body), /not been approved/);
  await assert.rejects(agent.swap(key, "{}"), /not been approved/);
  assert.equal(near.requests.length, 0);
  assert.equal(await agent.usdt(), 10n * WAD);
  assert.equal((await agent.preview(order)).fee, WAD / 100n);
  assert.ok(near.requests.every(({ live }) => !live));
});

test("only a documented refusal frees the order, and every unclear answer keeps it open", async () => {
  const refused = [
    [403, "agent_grant_required"],
    [401, "grant_proof_invalid"],
    [409, "wallet_frozen"],
    [403, "policy_destination_denied"],
    [403, "spend_budget_exceeded"],
    [409, "wallet_busy"],
    [409, "above_max_amount_in"],
    [503, "provider_unavailable"], // without `retryable` it is the recorded end of an order that was never sent
  ] as const;
  for (const [status, code] of refused) {
    const { near, agent } = account();
    near.fault = () => ({ status, code });
    await assert.rejects(agent.withdraw(key, body), (e) => e instanceof Refused && e.message.includes(code));
    // The same code with `retryable` may still pass under the same key.
    near.fault = () => ({ status, code, meta: { retryable: true } });
    await assert.rejects(agent.withdraw(key, body), (e) => !(e instanceof Refused));
  }
  const closed = account();
  closed.near.fault = () => ({
    status: 403,
    code: "policy_schedule_denied",
    meta: { retryable: true, available_at: "2027-01-04T08:00:00Z" },
  });
  await assert.rejects(closed.agent.withdraw(key, body), Refused);

  const unclear = [
    [500, "internal_error"],
    [502, "provider_response_invalid"],
    [502, "provider_request_mismatch"],
    [409, "idempotency_conflict"],
    [409, "a_code_of_next_year"],
  ] as const;
  for (const [status, code] of unclear) {
    const { near, agent } = account();
    near.fault = () => ({ status, code });
    await assert.rejects(agent.withdraw(key, body), (e) => !(e instanceof Refused) && /NEAR/.test(String(e)));
  }
  const odd = [
    new Response("<html>Bad gateway</html>", { status: 502 }),
    new Response("[]", { status: 202 }),
    new Response('{"correlation_id":"op_short"}', { status: 202 }),
    new Response('{"dry":true}', { status: 200 }),
  ];
  for (const answer of odd) {
    const { near, agent, through } = account();
    through((input, init) => init?.method === "POST" ? Promise.resolve(answer) : near.http(input, init));
    await assert.rejects(agent.withdraw(key, body), (e) => !(e instanceof Refused));
  }
});

test("a repeat that is turned down finds the first attempt, if that one went through", async () => {
  const { near, agent, through } = account();
  const operation = await agent.withdraw(key, body);
  revoke(near);
  assert.equal(await agent.withdraw(key, body), operation);
  // If NEAR cannot be asked, nobody knows, and that is no refusal. If it shows nothing, the refusal stands, and the worker
  // knows that it was a repeat.
  through((input, init) => init?.method === "GET" ? lost() : near.http(input, init));
  await assert.rejects(agent.withdraw(key, body), (e) => !(e instanceof Refused) && /answer/.test(String(e)));
  through(near.http);
  await assert.rejects(agent.withdraw("d".repeat(64), body), Refused);

  // A recorded refusal is no payout, although NEAR shows it under this key.
  const busy = account();
  await busy.agent.withdraw(key, body);
  await assert.rejects(busy.agent.withdraw("d".repeat(64), body), /wallet_busy/);
  assert.equal(busy.near.operations.length, 2);
});

test("an order is found by its key, and only NEAR's own proof calls it unpaid", async () => {
  const { near, agent, through } = account(false);
  const [lookup, outcome] = [() => agent.lookup(key), () => agent.outcome("op_" + "0".repeat(43))];
  assert.equal(await lookup(), undefined);
  const approved = account();
  const operation = await approved.agent.withdraw(key, body);
  through(approved.near.http);
  assert.equal(await lookup(), operation);
  revoke(approved.near);
  assert.equal(await lookup(), operation); // also under a grant that has ended
  assert.deepEqual(await outcome(), { status: "PROCESSING", unpaid: false });
  Object.assign(approved.near.operations[0], { status: "FAILED" });
  assert.deepEqual(await outcome(), { status: "FAILED", unpaid: false });
  Object.assign(approved.near.operations[0], { dispatched: false });
  assert.deepEqual(await outcome(), { status: "FAILED", unpaid: true });
  // No answer is not "nothing", and an answer about something else is no proof.
  through(lost);
  await assert.rejects(lookup(), /did not answer/);
  const other = { correlation_id: "op_" + "1".repeat(43), status: "FAILED", dispatch_committed_at: null };
  through(() => Promise.resolve(Response.json(other)));
  await assert.rejects(outcome(), /another operation/);
  // An answer that lacks the field does not count as proof.
  through(() => Promise.resolve(Response.json({ correlation_id: operation, status: "FAILED" })));
  assert.deepEqual(await outcome(), { status: "FAILED", unpaid: false });
  assert.ok(near.requests.every(({ live }) => !live));
});

test("status and balance accept only an answer about this operation and this asset", async () => {
  const { near, agent, events, through, world } = account();
  const operation = await agent.withdraw(key, body);
  assert.equal(await agent.status(operation), "PROCESSING");
  world.time += 30_000;
  near.progress();
  assert.equal(await agent.status(operation), "SUCCESS");
  assert.deepEqual(events.map(([, details]) => details?.status), ["PROCESSING", "SUCCESS"]);
  assert.equal(await agent.usdt(), 10n * WAD - 3n * WAD - WAD / 100n);
  await assert.rejects(agent.status("op_" + "9".repeat(43)), /operation_not_found/);

  const answer = (value: unknown) => through(() => Promise.resolve(new Response(JSON.stringify(value))));
  answer({ correlation_id: "op_" + "1".repeat(43), status: "SUCCESS" });
  await assert.rejects(agent.status(operation), /another operation/);
  const entry = { asset_id: USDT, decimals: 18, available_raw: "5" };
  answer({ source: "confidential", balances: [entry] });
  assert.equal(await agent.usdt(), 5n);
  answer({ source: "confidential", balances: [] });
  assert.equal(await agent.usdt(), 0n);
  answer({ source: "public", balances: [entry] });
  await assert.rejects(agent.usdt(), /no confidential balance/);
  answer({ source: "confidential", balances: [{ ...entry, decimals: 6 }] });
  await assert.rejects(agent.usdt(), /counts this asset differently/);
  answer({ source: "confidential", balances: [{ ...entry, available_raw: "1e9" }] });
  await assert.rejects(agent.usdt(), /invalid amount/);
});

test("a preview asks for the same payout, moves nothing and never uses the key of an order", async () => {
  const { near, agent } = account();
  assert.deepEqual(await agent.preview(order), {
    ...{ fee: WAD / 100n, minimum: 0n, warnings: [], against: [] },
  });
  const [{ body: asked, live }] = near.requests;
  assert.deepEqual([asked, live], [{ ...withdrawal(order), dry: true }, false]);
  assert.equal(near.operations.length, 0);
  await agent.withdraw(key, body); // the double would refuse the key with another body

  near.usdt = WAD;
  near.policy.owner_approval = true;
  const { warnings, against } = await agent.preview(order);
  assert.deepEqual([warnings, against], [["insufficient_balance", "owner_approval"], [
    "insufficient_balance",
  ]]);
  near.minimum = 5n * WAD;
  assert.deepEqual(await agent.preview(order), {
    fee: 0n,
    minimum: 5n * WAD,
    warnings: ["amount_too_low"],
    against: [],
  });
  revoke(near);
  await assert.rejects(
    agent.preview(order),
    (e) => e instanceof Refused && /grant_proof_invalid/.test(e.message),
  );
});

test("a limit speaks against an order, whether NEAR refuses its preview, as it does, or only warns, as it documents", async () => {
  const cap = (amount: bigint) => ({ [USDT]: amount.toString() });
  const none = { fee: 0n, minimum: 0n };
  const known = { fee: WAD / 100n, minimum: 0n };
  // The order takes up to 3.1 USDT, and an earlier one of the same size is done.
  const cases: [Record<string, unknown>, string[]][] = [
    [{ limits: { per_transaction: cap(31n * WAD / 10n) } }, []],
    [{ limits: { per_transaction: cap(31n * WAD / 10n - 1n) } }, ["policy_transaction_limit_exceeded"]],
    [{ limits: { daily: cap(62n * WAD / 10n) } }, []],
    [{ limits: { daily: cap(62n * WAD / 10n - 1n) } }, ["policy_limit_exceeded"]],
    [{ limits: { hourly: cap(62n * WAD / 10n - 1n) } }, ["policy_limit_exceeded"]],
    [{ max_actions_per_hour: 2 }, []],
    [{ max_actions_per_hour: 1 }, ["policy_action_limit_exceeded"]],
  ];
  for (const [change, codes] of cases) {
    for (const documented of [false, true]) {
      const { near, agent, world } = account();
      await agent.withdraw(key, body);
      world.time += 30_000;
      near.progress();
      Object.assign(near.policy, change);
      near.documented = documented;
      const said = documented ? codes : codes.map(() => "policy_denied");
      const answer = codes.length > 0 && !documented ? none : known;
      assert.deepEqual(await agent.preview(order), { ...answer, warnings: said, against: said });
      // The order itself gets NEAR's documented refusal, and a day after the end of the first one it is taken.
      if (codes.length === 0) continue;
      await assert.rejects(agent.withdraw("d".repeat(64), body), (e) => String(e).includes(codes[0]));
      world.time += 86_400_000 - 1;
      const later = codes[0] === "policy_limit_exceeded" && "daily" in (change.limits as object) ? said : [];
      if (codes[0] !== "policy_transaction_limit_exceeded") {
        assert.deepEqual((await agent.preview(order)).against, later);
        world.time += 1;
        assert.deepEqual((await agent.preview(order)).against, []);
      }
    }
  }
  // A payout that is too dear for its ceiling is no refusal of the owner's, and its answer names the price.
  for (const documented of [false, true]) {
    const { near, agent } = account();
    Object.assign(near, { fee: WAD, documented });
    assert.deepEqual(await agent.preview(order), {
      ...{ fee: WAD, minimum: 0n, warnings: ["above_max_amount_in"], against: [] },
    });
  }
  // A wrong address alone stays a warning. Over a limit it cannot be seen any more.
  const { near, agent } = account();
  const away = { ...order, box: HOME };
  assert.deepEqual((await agent.preview(away)).warnings, ["policy_destination_denied"]);
  near.policy.limits = { daily: cap(WAD) };
  assert.deepEqual((await agent.preview(away)).warnings, ["policy_denied"]);
});

test("a preview that NEAR cannot give is no answer about the order, and an unknown warning speaks against nothing", async () => {
  const { near, agent, through } = account();
  const answer = (value: unknown, status = 200) =>
    through(() => Promise.resolve(Response.json(value, { status })));
  const failed = (code: string) => ({ errors: [{ code }] });
  // The codes of a refused order can come for its preview as well.
  for (const code of ["policy_limit_exceeded", "policy_destination_denied", "spend_budget_exceeded"]) {
    answer(failed(code), 403);
    assert.deepEqual((await agent.preview(order)).against, [code]);
  }
  for (
    const [status, code] of [[409, "wallet_frozen"], [409, "route_unavailable"], [
      409,
      "policy_not_ready",
    ]] as const
  ) {
    answer(failed(code), status);
    await assert.rejects(agent.preview(order), (e) => e instanceof Refused && e.message === "NEAR: " + code);
  }
  // Without its price, or with one that cannot be, this is no help.
  for (const quoted_amount_in of [undefined, "1"]) {
    answer({ errors: [{ code: "above_max_amount_in", meta: { quoted_amount_in } }] }, 409);
    await assert.rejects(agent.preview(order), Refused);
  }
  // Neither is a limit on requests, whatever it will be called one day. Only the owner's own rules say no to the order.
  for (
    const [status, code] of [
      ...[[500, "internal_error"], [409, "a_code_of_next_year"], [429, "request_quota_exceeded"]],
      ...[[429, "rate_limit_exceeded"], [403, "access_denied"]],
    ] as [number, string][]
  ) {
    answer(failed(code), status);
    await assert.rejects(agent.preview(order), (e) => !(e instanceof Refused) && String(e).includes(code));
  }
  const quote = { amount_in: String(3n * WAD + 5n), amount_out: String(3n * WAD) };
  const warned = (...codes: string[]) =>
    answer({
      dry: true,
      quote,
      owner_approval: false,
      warnings: codes.map((code) => ({ code, detail: "" })),
    });
  warned("high_fee", "asset_delivered_as_is", "above_max_amount_in", "a_word_of_next_year");
  assert.deepEqual((await agent.preview(order)).against, []);
  const against = [
    ...["policy_action_denied", "policy_destination_denied", "policy_asset_denied", "policy_limit_exceeded"],
    ...["policy_transaction_limit_exceeded", "policy_schedule_denied", "policy_action_limit_exceeded"],
    ...[
      "policy_usage_unavailable",
      "spend_budget_exceeded",
      "spend_price_unavailable",
      "approval_backlog_full",
    ],
    ...["insufficient_balance", "provider_would_refuse"],
  ];
  warned(...against);
  assert.deepEqual((await agent.preview(order)).against, against); // every refusal that NEAR documents for a preview
  assert.equal(near.operations.length, 0);
});

test("a swap offers all the ZEC at a fair floor, and gives up at once when there is nothing to swap", async () => {
  const { near, agent } = account();
  await assert.rejects(agent.swapBody(), (e) => e instanceof Refused && /no ZEC/.test(e.message));
  near.zec = 25_000_000n;
  // 0.25 ZEC at 800 USD, less 1% that the quote does not guarantee, less 1% for drift.
  assert.deepEqual(await agent.swapBody(), {
    origin_asset: ZEC,
    destination_asset: USDT,
    confidential: true,
    amount: "25000000",
    min_amount_out: (200n * WAD * 99n / 100n * 99n / 100n).toString(),
  });
  assert.ok(near.requests.every(({ live }) => !live));
  near.zecPrice = null;
  await assert.rejects(agent.swapBody(), (e) => e instanceof Refused && /no price/.test(e.message));

  // A quote far below the market is no reason to wait, only to ask again.
  const cheap = account();
  cheap.near.zec = 25_000_000n;
  cheap.through(async (input, init) => {
    if (init?.method === "POST") cheap.near.zecPrice = 500;
    const reply = await cheap.near.http(input, init);
    cheap.near.zecPrice = 800;
    return reply;
  });
  await assert.rejects(
    cheap.agent.swapBody(),
    (e) => e instanceof Refused && /reserve valuation/.test(e.message),
  );
});

test("the account check names everything that would stop a payout or let one go elsewhere", async () => {
  const { near, agent } = account(false);
  const free = "without a limit each, without a limit a day, any number of payouts an hour";
  assert.deepEqual(await agent.rules(BOX, start), { wrong: [], allows: free });
  const [box] = (near.policy.destinations as { list: Record<string, unknown>[] }).list;
  const only = (...list: unknown[]) => ({ destinations: { mode: "only", list } });
  const rules: [Record<string, unknown>, RegExp][] = [
    [{ frozen: true }, /^the account is frozen$/],
    [{ actions: ["swap"] }, /^confidential payouts are off$/],
    [{ confidential: false }, /^confidential payouts are off$/],
    [{ assets: [ZEC] }, /^the policy does not list USDT$/],
    [{ owner_approval: true }, /^a payout would wait/],
    [{ timelock_ms: 1000 }, /^a payout would wait/],
    [{ schedule: { mode: "only" } }, /^a payout would wait/],
    [{ destinations: { mode: "any", list: [box] } }, /^the policy does not limit where money can go$/],
    [only(), /^the policy does not allow this address$/],
    [only({ ...box, chain: "eth" }), /not allow this address; money could also go to 0x/],
    [only({ ...box, action: "transfer" }), /not allow this address; money could also go to 0x/],
    [only(box, { ...box, address: HOME }), new RegExp(`^money could also go to ${HOME}$`)],
    [only(box, { ...box, memo: "7" }), new RegExp(`^money could also go to ${BOX}$`)],
  ];
  for (const [change, reason] of rules) {
    const other = account(false);
    Object.assign(other.near.policy, change);
    assert.match((await other.agent.rules(BOX, start)).wrong.join("; "), reason);
  }
  const outside: [(near: NearDouble) => unknown, RegExp][] = [
    [(n) => n.view = { status: "SIGNED", provider_policy_synced: true }, /^the policy is not in force$/],
    [(n) => n.view = { status: "APPLIED", provider_policy_synced: false }, /^the policy is not in force$/],
    [(n) => revoke(n), /^this grant is unknown, revoked or over/],
    [(n) => n.grants[0].id = "8".repeat(64), /this grant is unknown.*another grant can still use/],
    [(n) => n.grants[0].expires = new Date(start + 3_600_000).toISOString(), /^the grant ends within a day$/],
    [(n) => n.grants[0].jwk = { ...n.grants[0].jwk, x: "A".repeat(43) }, /^the grant names another key$/],
    [
      (n) => n.grants.push({ ...n.grants[0], id: "8".repeat(64) }),
      /^another grant can still use this account$/,
    ],
    [(n) => n.token = { ...n.token, decimals: 6 }, /6 decimals/],
    [(n) => n.token = { ...n.token, blockchain: "eth" }, /decimals on "eth"/],
  ];
  for (const [change, reason] of outside) {
    const other = account(false);
    change(other.near);
    assert.match((await other.agent.rules(BOX, start)).wrong.join("; "), reason);
  }
  // A grant that has ended is no danger, and the owner's limits are repeated as they are.
  near.grants.push({ ...near.grants[0], id: "8".repeat(64), revoked: "2026-12-31T00:00:00.000Z" });
  const most = { [USDT]: (51n * WAD / 10n).toString() };
  Object.assign(near.policy, { limits: { per_transaction: most, daily: most }, max_actions_per_hour: 1 });
  const capped = "up to 5.1 USDT each, up to 5.1 USDT a day, 1 payouts an hour";
  assert.deepEqual(await agent.rules(BOX, start), { wrong: [], allows: capped });
});

test("no error repeats a key, an address or an account", async () => {
  const { near, agent, through } = account();
  through((input) => Promise.reject(new TypeError(`error sending request for url (${input})`)));
  const messages: string[] = [];
  for (const ask of [() => agent.usdt(), () => agent.withdraw(key, body), () => agent.preview(order)]) {
    messages.push(await ask().then(() => "none", (error) => String(error)));
  }
  assert.deepEqual(messages, Array(3).fill("Error: NEAR did not answer"));
  assert.ok(
    ![near.agentId, near.apiKey, near.grantKey.d!].some((secret) => messages.join().includes(secret)),
  );
});
