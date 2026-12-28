// Offline adapters only. None of the identifiers below is a wallet address or receipt for a real payment.
import { LoanWatcher, prepareSwap, reserveValue, WAD, ZATS } from "./health.ts";
import { depositRequest, type NoirWallet, shieldedFunding } from "./noir.ts";
import { BSC_USDT, type Clock, oneClick, type Transport } from "./oneclick.ts";
import { historyStart, initialDebt, lowThrough, observations, snapshot, timing } from "./replay.ts";

export const BOX = "0x1111111111111111111111111111111111111111";
export const OWNER = "u1fixtureowner";
const price = 800n * WAD;
const swapZats = 25_000_000n;

export class SimClock implements Clock {
  time = historyStart;
  now() {
    return this.time;
  }
  sleep(ms: number) {
    this.time += ms;
    return Promise.resolve();
  }
}

export class MockNoir implements NoirWallet {
  shieldedAddress = OWNER;
  payments: Parameters<NoirWallet["signAndSendTransaction"]>[0][] = [];
  validateRecipient(address: string) {
    if (![OWNER, "t1mockagent", "t1mockcold", "u1mockmemo"].includes(address)) {
      throw Error("Unknown fixture address");
    }
    return Promise.resolve({ shielded: address === OWNER || address === "u1mockmemo" });
  }
  signAndSendTransaction(payment: Parameters<NoirWallet["signAndSendTransaction"]>[0]) {
    this.payments.push(payment);
    return Promise.resolve("mock-transfer-" + this.payments.length);
  }
}

function trigger(
  watcher: LoanWatcher,
  clock: SimClock,
  liquidationPrice: number,
  available: () => bigint,
  prepare?: () => void,
) {
  for (const sample of observations(liquidationPrice)) {
    clock.time = sample.observedAt;
    const decision = watcher.observe(sample, { ...sample }, clock.now(), available());
    if (decision.kind === "prepare") {
      if (!prepare) throw Error("No swap route");
      prepare();
      watcher.prepared();
    } else if (decision.kind !== "hold") {
      return decision;
    }
  }
  throw Error("No payout trigger");
}

function finish(
  watcher: LoanWatcher,
  key: string,
  amount: bigint,
  receivedAt: number,
  deadlineMs: number,
  worst: ReturnType<typeof timing>["worst"],
) {
  const margin = worst.liquidation - receivedAt;
  if (margin <= 0) throw Error("Settlement too late");
  const atSettlement = snapshot(receivedAt, lowThrough(receivedAt), worst.liquidationPrice);
  if (atSettlement.observedAt >= deadlineMs) throw Error("Settlement deadline expired");
  // One second is one block here, and every payout is smaller than the debt.
  watcher.reconcile(key, "SUCCESS", { token: BSC_USDT, amount, to: BOX, block: receivedAt });
  watcher.settled(key, { repaid: amount, returned: 0n, block: receivedAt });
  const remaining = initialDebt - amount;
  const liquidity = atSettlement.weighted - remaining;
  return {
    triggerUTC: new Date(historyStart + worst.touch * 1000).toISOString(),
    unassistedThresholdUTC: new Date(historyStart + worst.liquidation * 1000).toISOString(),
    warningSeconds: worst.lead,
    settlementSeconds: receivedAt - worst.touch,
    marginSeconds: margin,
    // Shared with the Foundry replay test. Never round balances through JavaScript Number.
    vector: {
      debt: initialDebt.toString(),
      weighted: atSettlement.weighted.toString(),
      payout: amount.toString(),
      remaining: remaining.toString(),
      liquidity: liquidity.toString(),
      settledAt: String(historyStart / 1000 + receivedAt),
      deadline: String(deadlineMs / 1000),
      unassistedThreshold: String(historyStart / 1000 + worst.liquidation),
    },
  };
}

// An exact Agent deposit, a private swap at 1.20, a prepared USDT withdrawal at 1.10.
// This mock assumes no spread or fee. 25–35 s is an external estimate for the withdrawal leg only.
export async function simulateWarm(seconds: number) {
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw Error("Invalid settlement delay");
  const { cases, worst } = timing("1.1");
  const clock = new SimClock();
  const wallet = new MockNoir();
  const funding = shieldedFunding(wallet, clock, new Set());
  const deposit = depositRequest(30_000_000n);
  await funding.reserve({
    correlation_id: "op_mock",
    status: "PENDING_DEPOSIT",
    details: {
      deposit_address: "t1mockagent",
      min_amount: deposit.amount,
      expires_at: new Date(clock.now() + 86_400_000).toISOString(),
    },
  }, BigInt(deposit.amount));

  const watcher = new LoanWatcher(BOX, "warm");
  let zecBalance = BigInt(deposit.amount);
  let usdtBalance = 0n;
  const request = trigger(watcher, clock, worst.liquidationPrice, () => usdtBalance, () => {
    const swap = prepareSwap(swapZats, price, { min_amount_out: (swapZats * price / ZATS).toString() });
    const sold = BigInt(swap.amount);
    if (sold > zecBalance) throw Error("Not enough ZEC");
    zecBalance -= sold;
    usdtBalance = sold * price / ZATS;
    if (usdtBalance < BigInt(swap.min_amount_out)) throw Error("Swap outside limits");
  });
  if (request.kind !== "withdraw" || request.body.recipient !== BOX) {
    throw Error("Withdrawal was not requested");
  }
  if (clock.now() !== historyStart + worst.touch * 1000) throw Error("Trigger drift");
  const deadline = clock.now() + 60_000;
  const amount = BigInt(request.body.amount_out);
  if (BigInt(request.body.max_amount_in) > usdtBalance) throw Error("Not enough USDT");
  usdtBalance -= amount; // no fee in this mock, so the rest of the ceiling never leaves the balance
  await clock.sleep(seconds * 1000);
  const result = finish(
    watcher,
    request.order.key,
    amount,
    (clock.now() - historyStart) / 1000,
    deadline,
    worst,
  );
  const returnLeg = await funding.returnRequest(zecBalance);
  return {
    ...result,
    cases,
    unusedZatsReturned: returnLeg.amount,
    remainingUsdt: usdtBalance.toString(),
    walletPayments: wallet.payments.length,
  };
}

// A separate loan uses a direct confidential quote at 1.15. The 460 s delay is a scenario.
export async function simulateCold() {
  const { cases, worst } = timing("1.15");
  const clock = new SimClock();
  const wallet = new MockNoir();
  const watcher = new LoanWatcher(BOX, "cold");
  const request = trigger(watcher, clock, worst.liquidationPrice, () => reserveValue(swapZats, price));
  if (clock.now() !== historyStart + worst.touch * 1000) throw Error("Trigger drift");
  if (request.kind !== "cold") throw Error("Cold trigger was missed");
  const started = clock.now();
  const output = swapZats * price / ZATS;
  let signed: Record<string, unknown> | undefined;
  const transport: Transport = (body) => {
    if ("swapType" in body) {
      signed = {
        quoteRequest: body,
        signature: "mock-only",
        timestamp: new Date(started).toISOString(),
        quote: {
          amountIn: body.amount,
          amountOut: output.toString(),
          minAmountOut: (output * 99n / 100n).toString(),
          timeEstimate: 460,
          depositAddress: "t1mockcold",
          deadline: body.deadline,
        },
      };
      return Promise.resolve(signed);
    }
    if (wallet.payments[0]?.to !== body.depositAddress) throw Error("Missing shielded deposit");
    const status = clock.now() - started < 460_000 ? "PROCESSING" : "SUCCESS";
    return Promise.resolve({
      status,
      quoteResponse: signed,
      swapDetails: { amountIn: swapZats.toString(), amountOut: output.toString() },
    });
  };
  const client = oneClick(transport, (response) => response === signed, clock);
  const quote = await client.quote({
    box: request.order.box,
    zats: swapZats,
    minUsdt: request.order.amount,
    refundTo: wallet.shieldedAddress,
    deadlineMs: started + 900_000,
    dry: false,
  });
  await shieldedFunding(wallet, clock, new Set()).cold(quote);
  const status = await client.poll(quote);
  if (status !== "SUCCESS") throw Error("Cold payout unresolved");
  const receivedAt = (clock.now() - historyStart) / 1000;
  return {
    ...finish(watcher, request.order.key, output, receivedAt, quote.deadlineMs, worst),
    cases,
    walletPayments: wallet.payments.length,
  };
}
