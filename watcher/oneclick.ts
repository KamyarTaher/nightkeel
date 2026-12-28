import process from "node:process";

// 1Click foreign-to-foreign ZEC -> BSC USDT. A prefunded Agent withdrawal has a separate protocol.
export const ZEC = "nep141:zec.omft.near";
export const BSC_USDT = "0x55d398326f99059ff775485246999027b3197955";
export const USDT = `nep141:bnb-${BSC_USDT}.omdep.near`;
const endpoint = "https://1click.chaindefuser.com/v0/";
const slippageBps = 100;
const forbiddenEchoKeys = [
  "appFees",
  "rebates",
  "customRecipientMsg",
  "virtualChainRecipient",
  "virtualChainRefundRecipient",
] as const;

export function checkBox(box: string): void {
  if (!/^0x[0-9a-f]{40}$/.test(box) || /^0x0+$/.test(box)) throw Error("Invalid BSC box");
}

export function checkZcashAddress(address: unknown): asserts address is string {
  if (typeof address !== "string" || !/^(t[13]|u1|zs1)[a-zA-Z0-9]+$/.test(address)) {
    throw Error("Invalid Zcash deposit address");
  }
}

export function atomic(value: unknown): bigint {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,77}$/.test(value)) throw Error("Invalid atomic amount");
  return BigInt(value);
}

export function timestamp(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(value)
  ) throw Error("Invalid timestamp");
  const ms = Date.parse(value);
  if (!Number.isSafeInteger(ms)) throw Error("Invalid timestamp");
  return ms;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid 1Click response");
  return value as Record<string, unknown>;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export type Input = Readonly<{
  box: string;
  refundTo: string; // shielded address selected and validated by the owner's wallet
  zats: bigint;
  minUsdt: bigint;
  deadlineMs: number;
  dry: boolean;
}>;

function requestFor(input: Input) {
  checkBox(input.box);
  if (!/^(u1|zs1)[a-z0-9]+$/.test(input.refundTo)) throw Error("Invalid shielded refund destination");
  if (input.zats <= 0n || input.minUsdt <= 0n || typeof input.dry !== "boolean") {
    throw Error("Invalid quote terms");
  }
  return {
    dry: input.dry,
    swapType: "EXACT_INPUT",
    confidentiality: "basic",
    originAsset: ZEC,
    destinationAsset: USDT,
    depositType: "ORIGIN_CHAIN",
    recipientType: "DESTINATION_CHAIN",
    recipient: input.box,
    refundType: "ORIGIN_CHAIN",
    refundTo: input.refundTo,
    slippageTolerance: slippageBps,
    amount: input.zats.toString(),
    deadline: new Date(input.deadlineMs).toISOString(),
  } as const;
}

export type QuoteRequest = ReturnType<typeof requestFor>;
type Deposit = { depositAddress: string; depositMemo?: string };
export type Transport = (request: QuoteRequest | Deposit) => Promise<unknown>;
// Live callers must bind the official SDK verifyQuoteSignature (>= 0.1.24).
export type VerifyQuote = (response: Record<string, unknown>) => boolean | Promise<boolean>;
export type Quote = Readonly<
  Input & {
    signature: string;
    amountOut: bigint;
    minAmountOut: bigint;
    estimateSeconds: number;
    deposit?: Readonly<Deposit>;
  }
>;

export type Outcome = "SUCCESS" | "REFUNDED" | "FAILED" | "INCOMPLETE_DEPOSIT" | "UNKNOWN";

export function oneClick(send: Transport, verify: VerifyQuote, clock: Clock) {
  async function quote(input: Input): Promise<Quote> {
    const terms = { ...input };
    if (!Number.isSafeInteger(terms.deadlineMs) || clock.now() >= terms.deadlineMs) {
      throw Error("Expired quote");
    }
    const request = Object.freeze(requestFor(terms));
    const response = object(await send(request));
    if (typeof response.signature !== "string" || !response.signature || !(await verify(response))) {
      throw Error("Unverified 1Click quote");
    }
    const echo = object(response.quoteRequest);
    if (
      Object.entries(request).some(([key, value]) => echo[key] !== value) ||
      forbiddenEchoKeys.some((key) => {
        const value = echo[key];
        return value != null && value !== "" && (!Array.isArray(value) || value.length > 0);
      })
    ) {
      throw Error("Quote terms changed");
    }

    const q = object(response.quote);
    const amountOut = atomic(q.amountOut);
    const minAmountOut = atomic(q.minAmountOut);
    if (
      atomic(q.amountIn) !== terms.zats || minAmountOut < terms.minUsdt || minAmountOut > amountOut ||
      minAmountOut < amountOut * BigInt(10_000 - slippageBps) / 10_000n
    ) throw Error("Quote outside limits");
    if (typeof q.timeEstimate !== "number" || !Number.isSafeInteger(q.timeEstimate) || q.timeEstimate < 0) {
      throw Error("Invalid settlement estimate");
    }
    let deadlineMs = terms.deadlineMs;
    for (const t of [q.deadline, q.depositDeadline, q.timeWhenInactive]) {
      if (t != null) deadlineMs = Math.min(deadlineMs, timestamp(t));
    }
    if (clock.now() >= deadlineMs) throw Error("Expired quote");
    let deposit: Deposit | undefined;
    if (!terms.dry) {
      checkZcashAddress(q.depositAddress);
      deposit = { depositAddress: q.depositAddress };
      if (q.depositMemo) {
        if (typeof q.depositMemo !== "string") throw Error("Invalid deposit memo");
        deposit.depositMemo = q.depositMemo;
      }
      Object.freeze(deposit);
    }
    return Object.freeze({
      ...terms,
      deadlineMs,
      signature: response.signature,
      amountOut,
      minAmountOut,
      estimateSeconds: q.timeEstimate,
      deposit,
    });
  }

  // Deadline governs new funding. Continue reconciling an already funded deposit after expiry.
  // The estimate starts when Zcash confirms the deposit, and NEAR allows 15 minutes. Read for 16 by default.
  async function poll(q: Quote, attempts = 200): Promise<Outcome> {
    if (!q.deposit) throw Error("A dry quote cannot be tracked");
    let failures = 0;
    for (let i = 0; i < attempts; i++) {
      if (i) await clock.sleep(5000);
      let reply: unknown;
      try {
        reply = await send(q.deposit);
        failures = 0;
      } catch {
        // A lost GET says nothing about the earlier money movement. Never start another deposit.
        if (++failures >= 3) return "UNKNOWN";
        continue;
      }
      const answer = object(reply);
      const signed = object(answer.quoteResponse);
      const signedQuote = object(signed.quote);
      if (
        signed.signature !== q.signature || !(await verify(signed)) ||
        signedQuote.depositAddress !== q.deposit.depositAddress ||
        (signedQuote.depositMemo || undefined) !== q.deposit.depositMemo
      ) {
        throw Error("Status does not match the signed quote");
      }
      switch (answer.status) {
        case "SUCCESS": {
          const details = object(answer.swapDetails);
          if (atomic(details.amountIn) !== q.zats || atomic(details.amountOut) < q.minAmountOut) {
            throw Error("Settlement outside quote limits");
          }
          return "SUCCESS";
        }
        case "REFUNDED":
        case "FAILED":
        case "INCOMPLETE_DEPOSIT":
          return answer.status;
        case "PENDING_DEPOSIT":
        case "KNOWN_DEPOSIT_TX":
        case "PROCESSING":
          break;
        default:
          return "UNKNOWN";
      }
    }
    return "UNKNOWN";
  }
  return { quote, poll };
}

// No environment access on import. The CLI and all tests use an injected, offline transport.
export function partnerTransport(approved: boolean): Transport {
  if (approved !== true) throw Error("Partner access has not been approved");
  const key = process.env.NEAR_INTENTS_1CLICK_API_KEY?.trim();
  if (!key) throw Error("Missing 1Click partner key");
  return async (request) => {
    const quote = "swapType" in request;
    const url = new URL(quote ? "quote" : "status", endpoint);
    if (!quote) {
      url.searchParams.set("depositAddress", request.depositAddress);
      if (request.depositMemo != null) url.searchParams.set("depositMemo", request.depositMemo);
    }
    const headers: Record<string, string> = { Accept: "application/json", "X-API-Key": key };
    if (quote) headers["Content-Type"] = "application/json";
    const result = await fetch(url, {
      method: quote ? "POST" : "GET",
      headers,
      body: quote ? JSON.stringify(request) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!result.ok) {
      await result.body?.cancel().catch(() => {});
      throw Error("1Click HTTP " + result.status);
    }
    return result.json();
  };
}
