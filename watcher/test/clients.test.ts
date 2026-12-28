import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type Input,
  oneClick,
  partnerTransport,
  type QuoteRequest,
  type Transport,
  USDT,
  ZEC,
} from "../oneclick.ts";
import { type AgentDeposit, depositRequest, shieldedFunding, zecAmount } from "../noir.ts";
import { BOX, MockNoir, OWNER, SimClock } from "../simulation.ts";
import { WAD } from "../health.ts";

function fixture(statuses = ["SUCCESS"]) {
  const clock = new SimClock();
  const wallet = new MockNoir();
  const attempted = new Set<string>();
  const funding = shieldedFunding(wallet, clock, attempted);
  const input: Input = {
    box: BOX,
    zats: 1_000_000n,
    minUsdt: 8n * WAD,
    refundTo: OWNER,
    deadlineMs: clock.now() + 900_000,
    dry: false,
  };
  const quote = {
    amountIn: "1000000",
    amountOut: "8100000000000000000",
    minAmountOut: "8019000000000000000",
    depositAddress: "t1mockcold",
    depositMemo: undefined as string | undefined,
    deadline: new Date(input.deadlineMs).toISOString(),
    timeEstimate: 460,
  };
  const deposit: AgentDeposit = {
    status: "PENDING_DEPOSIT",
    correlation_id: "op_tracking_only",
    details: { deposit_address: "t1mockagent", min_amount: "12", expires_at: quote.deadline },
  };
  const details = { amountIn: quote.amountIn, amountOut: quote.amountOut };
  const echo: Record<string, unknown> = {};
  const calls: Parameters<Transport>[0][] = [];
  let response: Record<string, unknown>;
  let statusSignature = "mock";
  const send: Transport = (request) => {
    calls.push(request);
    if ("swapType" in request) {
      response = {
        quote,
        quoteRequest: { ...request, ...echo },
        timestamp: new Date(clock.now()).toISOString(),
        signature: "mock",
      };
      return Promise.resolve(response);
    }
    return Promise.resolve({
      status: statuses.shift(),
      quoteResponse: { ...response, signature: statusSignature },
      swapDetails: details,
    });
  };
  const client = oneClick(send, (value) => value.signature === "mock", clock);
  return {
    clock,
    wallet,
    attempted,
    funding,
    input,
    quote,
    deposit,
    calls,
    send,
    client,
    echo,
    details,
    changeStatus: () => {
      statusSignature = "other";
    },
  };
}

test("approval gate stops before partner key access", () => {
  assert.throws(() => partnerTransport(false), /approved/);
});

test("confidential exact-input request and status follow the same memo and deposit", async () => {
  const f = fixture(["PENDING_DEPOSIT", "KNOWN_DEPOSIT_TX", "PROCESSING", "SUCCESS"]);
  f.quote.depositAddress = "u1mockmemo";
  f.quote.depositMemo = "channel 7/+";
  const q = await f.client.quote(f.input);
  assert.deepEqual(f.calls[0] as QuoteRequest, {
    dry: false,
    swapType: "EXACT_INPUT",
    confidentiality: "basic",
    slippageTolerance: 100,
    originAsset: ZEC,
    destinationAsset: USDT,
    depositType: "ORIGIN_CHAIN",
    recipientType: "DESTINATION_CHAIN",
    refundType: "ORIGIN_CHAIN",
    refundTo: OWNER,
    recipient: BOX,
    amount: "1000000",
    deadline: f.quote.deadline,
  });
  await f.funding.cold(q);
  assert.deepEqual(f.wallet.payments, [{
    to: "u1mockmemo",
    memo: "channel 7/+",
    amount: "0.01000000",
    fundingSource: "shielded",
  }]);
  const started = f.clock.now();
  assert.equal(await f.client.poll(q, 4), "SUCCESS");
  assert.equal(f.clock.now() - started, 15_000);
  assert.equal(f.calls.length, 5);
  for (const call of f.calls.slice(1)) {
    assert.deepEqual(call, { depositAddress: "u1mockmemo", depositMemo: "channel 7/+" });
  }
});

test("dry quotes can neither fund nor start polling", async () => {
  const f = fixture();
  const q = await f.client.quote({ ...f.input, dry: true });
  assert.equal(q.deposit, undefined);
  await assert.rejects(f.funding.cold(q), /dry quote/);
  await assert.rejects(f.client.poll(q), /dry quote/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.wallet.payments.length, 0);
});

test("reject expired requests locally and honor a shorter signed deadline", async () => {
  const f = fixture();
  await assert.rejects(f.client.quote({ ...f.input, deadlineMs: f.clock.now() }), /Expired quote/);
  assert.equal(f.calls.length, 0);
  f.quote.deadline = new Date(f.clock.now() + 465_000).toISOString();
  const q = await f.client.quote(f.input);
  // The swap needs 460 s and 1Click refunds at the deadline, so funding closes 5 s from now.
  await f.clock.sleep(5000);
  await assert.rejects(f.funding.cold(q), /Expired deposit/);
  await f.clock.sleep(460_000);
  await assert.rejects(f.client.quote(f.input), /Expired quote/);
  assert.equal(f.wallet.payments.length, 0);
});

test("the wallet rechecks time after validating the recipient", async () => {
  const f = fixture();
  const q = await f.client.quote(f.input);
  f.wallet.validateRecipient = async () => {
    await f.clock.sleep(440_000);
    return { shielded: true };
  };
  await assert.rejects(f.funding.cold(q), /Expired deposit/);
  assert.equal(f.wallet.payments.length, 0);
});

test("unverified quote or mismatched status is refused", async () => {
  const f = fixture();
  await assert.rejects(oneClick(f.send, () => false, f.clock).quote(f.input), /Unverified/);
  const q = await f.client.quote(f.input);
  f.changeStatus();
  await assert.rejects(f.client.poll(q), /does not match/);
});

test("fixed destination, confidentiality and slippage checks", async () => {
  for (
    const change of [{ recipient: OWNER }, { confidentiality: "public" }, { refundTo: "other" }, {
      amount: "1",
    }]
  ) {
    const f = fixture();
    Object.assign(f.echo, change);
    await assert.rejects(f.client.quote(f.input), /terms changed/);
  }
  const f = fixture();
  f.quote.minAmountOut = (8n * WAD).toString();
  await assert.rejects(f.client.quote(f.input), /outside limits/);
  f.quote.minAmountOut = "1.2345";
  await assert.rejects(f.client.quote(f.input), /atomic/);
  await assert.rejects(f.client.quote({ ...f.input, box: "0x" + "0".repeat(40) }), /BSC/);
  await assert.rejects(f.client.quote({ ...f.input, refundTo: "t1mockagent" }), /shielded/);
});

test("a status marked SUCCESS must still meet the net minimum", async () => {
  const f = fixture();
  const q = await f.client.quote(f.input);
  f.details.amountOut = (q.minAmountOut - 1n).toString();
  await assert.rejects(f.client.poll(q), /outside quote limits/);
});

test("terminal states and bounded polling never create a second quote", async () => {
  for (const status of ["FAILED", "REFUNDED", "INCOMPLETE_DEPOSIT", "UNRECOGNIZED", "PROCESSING"]) {
    const f = fixture([status, status]);
    const q = await f.client.quote(f.input);
    const answer = await f.client.poll(q, 2);
    assert.equal(answer, status === "PROCESSING" || status === "UNRECOGNIZED" ? "UNKNOWN" : status);
    assert.equal(f.calls.length, status === "PROCESSING" ? 3 : 2);
    assert.equal(f.calls.filter((c) => "swapType" in c).length, 1);
  }
});

test("follow existing deposits beyond expiry without funding again", async () => {
  const f = fixture(["PROCESSING", "SUCCESS"]);
  const q = await f.client.quote(f.input);
  await f.funding.cold(q);
  await f.clock.sleep(901_000);
  assert.equal(await f.client.poll(q), "SUCCESS");
  assert.equal(f.wallet.payments.length, 1);
});

test("exact Agent reserve deposit uses the address and returns only to wallet", async () => {
  const f = fixture();
  assert.deepEqual(depositRequest(12n), { origin_asset: ZEC, amount: "12", confidential: true });
  const { deposit } = f;
  await assert.rejects(f.funding.reserve(deposit, 11n), /Exact deposit/);
  await assert.rejects(
    f.funding.reserve(
      { ...deposit, details: { ...deposit.details, deposit_address: "op_tracking_only" } },
      12n,
    ),
    /address/,
  );
  await f.funding.reserve(deposit, 12n);
  assert.deepEqual(f.wallet.payments, [{
    to: "t1mockagent",
    amount: "0.00000012",
    fundingSource: "shielded",
  }]);
  assert.deepEqual(await f.funding.returnRequest(2n), {
    asset: ZEC,
    amount: "2",
    chain: "zec",
    recipient: OWNER,
    confidential: true,
  });
  assert.equal(zecAmount(100_000_001n), "1.00000001");
  assert.throws(() => zecAmount(0n), /Invalid/);
});

test("no transparent memo or fallback on wallet account change", async () => {
  const f = fixture();
  f.quote.depositMemo = "private";
  await assert.rejects(f.funding.cold(await f.client.quote(f.input)), /memo/);
  f.quote.depositAddress = "u1mockmemo";
  f.quote.depositMemo = "é".repeat(257);
  await assert.rejects(f.funding.cold(await f.client.quote(f.input)), /memo/);
  f.quote.depositMemo = "";
  f.wallet.shieldedAddress = "u1other";
  await assert.rejects(f.funding.cold(await f.client.quote(f.input)), /account changed/);
  await assert.rejects(f.funding.returnRequest(5n), /receiver/);
  assert.equal(f.wallet.payments.length, 0);
});

test("a lost wallet reply blocks duplicate attempts", async () => {
  const f = fixture();
  const q = await f.client.quote(f.input);
  let sends = 0;
  f.wallet.signAndSendTransaction = () => {
    sends++;
    return Promise.reject(Error("timeout"));
  };
  await assert.rejects(f.funding.cold(q), /timeout/);
  await assert.rejects(f.funding.cold(q), /Reconcile/);
  const restarted = shieldedFunding(f.wallet, f.clock, f.attempted);
  await assert.rejects(restarted.cold(q), /Reconcile/);
  assert.equal(sends, 1);
});

test("no deposit is paid when the owner's address is too long to return to", async () => {
  const f = fixture();
  f.wallet.shieldedAddress = "u1" + "q".repeat(176);
  f.wallet.validateRecipient = () => Promise.resolve({ shielded: true });
  await assert.rejects(
    shieldedFunding(f.wallet, f.clock, f.attempted).reserve(f.deposit, 12n),
    /shielded receiver required/,
  );
  f.wallet.shieldedAddress = "u1" + "q".repeat(104);
  await shieldedFunding(f.wallet, f.clock, f.attempted).reserve(f.deposit, 12n);
  assert.equal(f.wallet.payments.length, 1);
});

test("polling outlasts the quoted time by the minutes a Zcash confirmation can take", async () => {
  const f = fixture([...Array(180).fill("PROCESSING"), "SUCCESS"]);
  const q = await f.client.quote(f.input);
  const started = f.clock.now();
  assert.equal(await f.client.poll(q), "SUCCESS");
  assert.equal(f.clock.now() - started, 900_000);
});

test("an empty memo is no memo, whatever form the status gives it", async () => {
  const f = fixture(["SUCCESS"]);
  f.quote.depositMemo = "";
  const q = await f.client.quote(f.input);
  assert.deepEqual(q.deposit, { depositAddress: "t1mockcold" });
  f.quote.depositMemo = undefined;
  assert.equal(await f.client.poll(q), "SUCCESS");
});

test("lost status reply stays unknown and the same deposit can be reconciled", async () => {
  const f = fixture();
  const q = await f.client.quote(f.input);
  await f.funding.cold(q);
  let attempts = 0;
  const disconnected = oneClick(
    () => {
      attempts++;
      return Promise.reject(Error("timeout"));
    },
    () => false,
    f.clock,
  );
  assert.equal(await disconnected.poll(q), "UNKNOWN");
  assert.equal(attempts, 3);
  assert.equal(await f.client.poll(q), "SUCCESS");
  assert.equal(f.wallet.payments.length, 1);
});

test("transient status read errors retry within bounds without re-funding", async () => {
  const f = fixture(["SUCCESS"]);
  const q = await f.client.quote(f.input);
  await f.funding.cold(q);
  let failuresLeft = 2;
  const flaky = oneClick(
    (req) => {
      if (!("swapType" in req) && failuresLeft-- > 0) return Promise.reject(Error("503"));
      return f.send(req);
    },
    (value) => value.signature === "mock",
    f.clock,
  );
  assert.equal(await flaky.poll(q, 5), "SUCCESS");
  assert.equal(f.wallet.payments.length, 1);
});

test("status memo mismatch, extra quote overrides, and malformed deposit inputs are refused", async () => {
  const f = fixture(["SUCCESS"]);
  f.quote.depositAddress = "u1mockmemo";
  f.quote.depositMemo = "memo-a";
  const q = await f.client.quote(f.input);
  f.quote.depositMemo = "memo-b";
  await assert.rejects(f.client.poll(q), /does not match/);

  for (
    const override of [
      { appFees: [{ recipient: "evil", fee: 50 }] },
      { customRecipientMsg: "0xdeadbeef" },
      { virtualChainRecipient: "0x2222222222222222222222222222222222222222" },
    ]
  ) {
    const f2 = fixture();
    Object.assign(f2.echo, override);
    await assert.rejects(f2.client.quote(f2.input), /terms changed/);
  }

  const f3 = fixture();
  f3.quote.depositAddress = "not-a-zec-address";
  await assert.rejects(f3.client.quote(f3.input), /Invalid Zcash deposit address/);

  const f4 = fixture();
  f4.quote.depositAddress = "u1mockmemo";
  f4.quote.depositMemo = "memo-1";
  const q1 = await f4.client.quote(f4.input);
  await assert.rejects(f4.funding.cold({ ...q1, deadlineMs: Number.NaN }), /Expired deposit/);
  await f4.funding.cold(q1);
  await assert.rejects(f4.funding.cold(q1), /Reconcile/);
  f4.quote.depositMemo = "memo-2";
  const q2 = await f4.client.quote(f4.input);
  await f4.funding.cold(q2);
  assert.equal(f4.wallet.payments.length, 2);

  await assert.rejects(f4.funding.reserve({ ...f4.deposit, correlation_id: "" }, 12n), /Exact deposit/);
});
