import { atomic, checkZcashAddress, type Clock, type Quote, timestamp, ZEC } from "./oneclick.ts";

type Payment = { to: string; amount: string; fundingSource: "shielded"; memo?: string };
export interface NoirWallet {
  readonly shieldedAddress: string;
  // The wallet must check the network, checksum and receiver capabilities, including unified addresses.
  validateRecipient(address: string): Promise<{ shielded: boolean }>;
  signAndSendTransaction(payment: Payment): Promise<string>;
}

export interface AgentDeposit {
  status: "PENDING_DEPOSIT";
  correlation_id: string;
  details: { deposit_address: string; min_amount: string; expires_at: string; memo?: string | null };
}

export function depositRequest(zats: bigint) {
  if (zats <= 0n) throw Error("Invalid deposit amount");
  return { origin_asset: ZEC, amount: zats.toString(), confidential: true } as const;
}

export function zecAmount(zats: bigint): string {
  if (zats <= 0n) throw Error("Invalid ZEC amount");
  return (zats / 100_000_000n).toString() + "." + (zats % 100_000_000n).toString().padStart(8, "0");
}

// One store per wallet, kept across restarts. `add` must have saved when it returns, because the payment follows.
type Attempts = { has(deposit: string): boolean; add(deposit: string): unknown };

export function shieldedFunding(wallet: NoirWallet, clock: Clock, attempted: Attempts) {
  const owner = wallet.shieldedAddress;
  async function fund(to: string, zats: bigint, expires: number, memo?: string | null) {
    checkZcashAddress(to);
    if (!owner || wallet.shieldedAddress !== owner) throw Error("Wallet account changed");
    if (!Number.isSafeInteger(expires) || clock.now() >= expires) throw Error("Expired deposit");
    const payment: Payment = { to, amount: zecAmount(zats), fundingSource: "shielded" };
    const receiver = await wallet.validateRecipient(to);
    if (memo) {
      if (!receiver.shielded || new TextEncoder().encode(memo).length > 512) throw Error("Unsupported memo");
      payment.memo = memo;
    }
    if (wallet.shieldedAddress !== owner) throw Error("Wallet account changed");
    if (clock.now() >= expires) throw Error("Expired deposit");
    const attemptKey = payment.memo ? `${to}\0${payment.memo}` : to;
    if (attempted.has(attemptKey)) throw Error("Reconcile the previous deposit first");
    // An interrupted wallet reply may already have broadcast. Never automatically retry.
    attempted.add(attemptKey);
    return await wallet.signAndSendTransaction(payment);
  }

  // The Agent withdrawal returns unused ZEC to the owner's wallet. Never sign a second wallet payment.
  async function returnRequest(zats: bigint) {
    // The Agent API caps a recipient at 128 characters. An Orchard-only address has 106, one with Sapling 178.
    if (
      !owner || owner.length > 128 || owner !== wallet.shieldedAddress ||
      !(await wallet.validateRecipient(owner)).shielded || owner !== wallet.shieldedAddress
    ) {
      throw Error("Owner shielded receiver required");
    }
    if (zats <= 0n) throw Error("Invalid return amount");
    return {
      asset: ZEC,
      amount: zats.toString(),
      chain: "zec",
      recipient: owner,
      confidential: true,
    } as const;
  }

  return {
    returnRequest,
    async reserve(address: AgentDeposit, zats: bigint) {
      const d = address?.details;
      if (
        !d || typeof address.correlation_id !== "string" || !address.correlation_id ||
        address.status !== "PENDING_DEPOSIT" || zats !== atomic(d.min_amount)
      ) {
        throw Error("Exact deposit required");
      }
      await returnRequest(zats); // no way back, no deposit
      return await fund(d.deposit_address, zats, timestamp(d.expires_at), d.memo);
    },
    async cold(q: Quote) {
      if (!q.deposit) throw Error("A dry quote cannot be funded");
      if (q.refundTo !== owner) throw Error("Refund destination differs from wallet");
      // 1Click starts the refund at the deadline, so a swap funded later than this could not finish.
      const expires = q.deadlineMs - q.estimateSeconds * 1000;
      return await fund(q.deposit.depositAddress, q.zats, expires, q.deposit.depositMemo);
    },
  };
}
