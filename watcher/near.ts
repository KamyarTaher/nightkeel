// The live side of `Agent`: NEAR's Agent API. The watcher signs each money request with a key of its own, which the
// owner's grant names, so there is no token that could be copied. The owner's policy at NEAR limits what this key can do.
import { Buffer } from "node:buffer";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type JsonWebKey,
  randomUUID,
  sign,
} from "node:crypto";
import { type Order, prepareSwap, withdrawal } from "./health.ts";
import { USDT, ZEC } from "./oneclick.ts";
import { type Agent, Refused } from "./worker.ts";

const server = "https://api.agentsonintents.com";

// One line per event. The caller decides where it goes, and it belongs in no public place.
export type Log = (event: string, details?: Record<string, unknown>) => void;

// Signs one request at a time: this method, path, body and key, for one minute. NEAR accepts each proof once.
export function grantSigner(privateJwk: JsonWebKey, grantId: string, now: () => number) {
  const key = createPrivateKey({ key: privateJwk, format: "jwk" });
  const { kty, crv, x } = createPublicKey(key).export({ format: "jwk" });
  if (crv !== "Ed25519") throw Error("The grant key has to be Ed25519");
  // RFC 7638 fixes these members and their order.
  const thumbprint = createHash("sha256").update(JSON.stringify({ crv, kty, x })).digest("base64url");
  const issuer = "urn:ietf:params:oauth:jwk-thumbprint:sha-256:" + thumbprint;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return {
    grantId,
    publicJwk: { kty, crv, x },
    proof(method: string, path: string, body: string, idempotencyKey: string): string {
      const iat = Math.floor(now() / 1000);
      const input = encode({ alg: "EdDSA" }) + "." + encode({
        iss: issuer,
        sub: issuer,
        aud: server + path,
        grant_id: grantId,
        htm: method,
        body_sha256: createHash("sha256").update(body).digest("hex"),
        idempotency_key: idempotencyKey,
        iat,
        exp: iat + 60,
        jti: randomUUID(),
      });
      return input + "." + sign(null, Buffer.from(input), key).toString("base64url");
    },
  };
}

// The codes that NEAR documents as turned down with nothing sent and nothing left open. With `meta.retryable` the same
// order can still pass. Every other answer, an unknown code included, may hide a payment and keeps the order open.
const refusals = new Set([
  // the request, the key or the grant
  "validation_failed",
  "invalid_json",
  "invalid_api_key",
  "api_key_retired",
  "tenant_not_found",
  "grant_proof_invalid",
  "agent_grant_required",
  "authorization_stale",
  "public_balance_exit_only",
  // the account
  "agent_not_found",
  "agent_not_bound",
  "agent_archived",
  "agent_deleted",
  "agent_deletion_pending",
  "wallet_frozen",
  // the owner's policy and budget
  "policy_not_ready",
  "policy_action_denied",
  "policy_destination_denied",
  "policy_asset_denied",
  "policy_schedule_denied",
  "policy_transaction_limit_exceeded",
  "policy_limit_exceeded",
  "policy_action_limit_exceeded",
  "policy_usage_unavailable",
  "approval_backlog_full",
  "spend_budget_exceeded",
  "spend_price_unavailable",
  // the wallet provider, before anything was signed
  "policy_denied",
  "policy_not_found",
  "insufficient_balance",
  "wallet_busy",
  "amount_too_low",
  "below_min_amount_out",
  "above_max_amount_in",
  "route_unavailable",
  "invalid_address",
  "recipient_storage_unregistered",
  "refund_address_required",
  "unsupported_chain",
  "unsupported_token",
  "provider_limit_reached",
  "provider_rate_limited",
  "provider_refused",
  "provider_unavailable",
  "request_failed",
]);

export type Preview = { fee: bigint; minimum: bigint; warnings: string[]; against: string[] };
export type Json = Record<string, unknown>;
type Reply = { status: number; body: Json };

// Anything of another shape reads as empty, and the check that follows then fails.
export const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
export const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(object) : [];
function units(value: unknown): bigint {
  if (typeof value !== "string" || !/^[0-9]{1,78}$/.test(value)) throw Error("NEAR sent an invalid amount");
  return BigInt(value);
}

export function failure({ status, body }: Reply) {
  const [error = {}] = list(body.errors);
  const meta = object(error.meta);
  return {
    code: typeof error.code === "string" ? error.code : "HTTP " + status,
    retryable: meta.retryable === true,
    minimum: meta.min_amount,
    quoted: meta.quoted_amount_in,
    availableAt: meta.available_at,
  };
}

// One request at a time to NEAR's Agent API. Nothing is repeated here, and no error quotes an address or a key.
export function nearClient(apiKey: string, http: typeof fetch = fetch) {
  // `key` is the Idempotency-Key, and `grant` signs a request that spends from the account.
  async function ask(path: string, { query = {}, body, key, grant }: {
    query?: Record<string, string>;
    body?: string;
    key?: string;
    grant?: ReturnType<typeof grantSigner>;
  } = {}): Promise<Reply> {
    const method = body === undefined ? "GET" : "POST";
    const url = new URL(path, server);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const headers: Record<string, string> = { Accept: "application/json", "X-API-Key": apiKey };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (key !== undefined) headers["Idempotency-Key"] = key;
    if (grant) headers["X-Grant-Proof"] = grant.proof(method, path, body!, key!);
    const reply = await http(url, {
      method,
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(method === "POST" ? 30_000 : 10_000),
    }).catch(() => {
      throw Error("NEAR did not answer");
    });
    return { status: reply.status, body: object(await reply.json().catch(() => undefined)) };
  }
  async function read(path: string, query?: Record<string, string>): Promise<Json> {
    const reply = await ask(path, { query });
    if (reply.status !== 200) throw Error("NEAR: " + failure(reply).code);
    return reply.body;
  }
  return { ask, read };
}

// Without `approved`, reads, quotes and previews work, and a live swap or payout is refused here.
export function nearAgent({ agentId, apiKey, grant, approved = false, http = fetch, log = () => {} }: {
  agentId: string;
  apiKey: string;
  grant: ReturnType<typeof grantSigner>;
  approved?: boolean;
  http?: typeof fetch;
  log?: Log;
}) {
  const account = "/v1/agents/" + agentId;
  const { ask, read } = nearClient(apiKey, http);

  // What this key opened earlier, if NEAR still shows it. An empty answer proves nothing.
  async function find(kind: string, key: string) {
    const { data } = await read(account + "/operations", { idempotency_key: key });
    const operations = list(data).filter((o) => o.type === kind);
    return operations.find((o) => o.status !== "FAILED") ?? operations[0];
  }
  function operationId(operation: Json): string {
    const id = operation.correlation_id;
    if (typeof id !== "string" || !/^op_[A-Za-z0-9_-]{43}$/.test(id)) {
      throw Error("NEAR sent no operation id");
    }
    return id;
  }

  // `body` is the text that was stored, sent byte for byte. The same key and body never pay twice.
  async function execute(kind: "swap" | "withdraw", key: string, body: string): Promise<string> {
    if (approved !== true) throw Error("Live payments have not been approved");
    const reply = await ask(`${account}/${kind}`, { body, key, grant });
    if (reply.status === 202) return operationId(reply.body);
    const { code, retryable } = failure(reply);
    // The next step repeats it. A closed schedule can last for days, and an order that old should not be paid.
    if (retryable && code !== "policy_schedule_denied") throw Error("NEAR: " + code);
    // This attempt was turned down, but an earlier one may be on its way, for example if the grant has ended since. While
    // NEAR does not answer that, the order stays open.
    const earlier = await find(kind, key);
    if (earlier && earlier.status !== "FAILED") return operationId(earlier);
    if (refusals.has(code)) throw new Refused("NEAR: " + code);
    if (earlier) return operationId(earlier);
    throw Error("NEAR: " + code);
  }

  async function balance(asset: string, decimals: number) {
    const { source, balances } = await read(account + "/balances", { source: "confidential", asset });
    if (source !== "confidential" || !Array.isArray(balances)) {
      throw Error("NEAR sent no confidential balance");
    }
    const entry = list(balances).find((b) => b.asset_id === asset);
    if (!entry) return { available: 0n, price: null };
    // null when the provider does not say. Any other number would shift every amount.
    if (entry.decimals !== null && entry.decimals !== decimals) {
      throw Error("NEAR counts this asset differently");
    }
    return { available: units(entry.available_raw), price: entry.price };
  }

  const agent: Agent = {
    swap: (key, body) => execute("swap", key, body),
    withdraw: (key, body) => execute("withdraw", key, body),
    async status(operation) {
      const body = await read("/v1/status", { correlation_id: operation, wait_ms: "5000" });
      if (body.correlation_id !== operation || typeof body.status !== "string") {
        throw Error("NEAR answered about another operation");
      }
      const { destination_tx_hash, failure_reason } = object(body.details);
      log("operation", {
        operation,
        status: body.status,
        failure: body.failure_code ?? undefined,
        reason: failure_reason ?? undefined,
        payout: destination_tx_hash ?? undefined,
      });
      return body.status;
    },
    usdt: async () => (await balance(USDT, 18)).available,
  };

  return {
    ...agent,

    // The operation of an order whose answer was lost, found by our key alone, also under a grant that has ended. To find
    // none proves nothing: the request may still be on its way. NEAR documents that only a repeat settles that.
    async lookup(key: string): Promise<string | undefined> {
      const found = await find("withdraw", key);
      return found && operationId(found);
    },

    // Whether NEAR itself says that a payout paid nothing: it ended before it reached the wallet, it never ran there, or
    // all of it came back. FAILED alone does not say so, because a payout that broke half way is FAILED too.
    async outcome(operation: string): Promise<{ status: string; unpaid: boolean }> {
      const body = await read("/v1/status", { correlation_id: operation, wait_ms: "5000" });
      if (body.correlation_id !== operation) throw Error("NEAR answered about another operation");
      const { never_executed, never_submitted, amount_out, delivered } = object(body.details);
      const never = body.dispatch_committed_at === null || never_executed === true ||
        never_submitted === true;
      const status = String(body.status);
      return {
        status,
        unpaid: status === "FAILED" ? never : status === "REFUNDED" && !amount_out && !delivered,
      };
    },

    // The cost of this payout now, and the least the route takes. `against` is why NEAR would turn the order itself down.
    // Nothing moves, but each preview counts as one of the wallet's 1,000 custody operations a day. The order needs no key
    // of its own.
    async preview(order: Order): Promise<Preview> {
      const body = JSON.stringify({ ...withdrawal(order), dry: true });
      const reply = await ask(account + "/withdraw", { body, key: "preview-" + randomUUID(), grant });
      if (reply.status === 200 && reply.body.dry === true) {
        const quote = object(reply.body.quote);
        const [paid, received] = [units(quote.amount_in), units(quote.amount_out)];
        if (received < order.amount || paid < received) throw Error("NEAR previewed another payout");
        const warnings = list(reply.body.warnings).map((w) => String(w.code));
        if (reply.body.owner_approval !== false) warnings.push("owner_approval");
        // Only what NEAR documents as a refusal. About a code that is not known here, the order itself has to decide.
        const against = warnings.filter((code) =>
          /^(policy|spend|approval)_|^insufficient_balance$|^provider_would_refuse$/.test(code)
        );
        return { fee: paid - received, minimum: 0n, warnings, against };
      }
      const { code, minimum, quoted } = failure(reply);
      const [warnings, none] = [[code], { fee: 0n, minimum: 0n }];
      // For an order that breaks the owner's rules NEAR documents a preview with a warning. Its live service refuses one
      // above a limit instead, with 409 policy_denied (31 December 2026). Both say the same about the order, so both read
      // the same here. Only the owner's rules are meant: a rate limit with a new name says nothing about the order.
      const rules = /^(policy|spend)_(\w+_)?(denied|exceeded)$/;
      if (rules.test(code)) return { ...none, warnings, against: warnings };
      const price = code === "above_max_amount_in" && quoted ? units(quoted) - order.amount : 0n;
      if (price > 0n) return { ...none, fee: price, warnings, against: [] };
      if (code !== "amount_too_low") throw new (refusals.has(code) ? Refused : Error)("NEAR: " + code);
      return { ...none, minimum: minimum ? units(minimum) : order.amount + 1n, warnings, against: [] };
    },

    // All the ZEC there is, held to a fresh quote. `Refused` if there is nothing to swap or no fair price, so that the
    // watcher goes on looking instead of waiting for a swap that was never ordered.
    async swapBody() {
      const { available, price } = await balance(ZEC, 8);
      if (available === 0n) throw new Refused("There is no ZEC to swap");
      if (typeof price !== "number" || !(price > 0)) throw new Refused("ZEC has no price now");
      const body = JSON.stringify({
        origin_asset: ZEC,
        destination_asset: USDT,
        confidential: true,
        amount: available.toString(),
        dry: true,
      });
      const reply = await ask(account + "/swap", { body });
      const { code, retryable } = failure(reply);
      if (reply.status !== 200) throw new (retryable ? Error : Refused)("NEAR: " + code);
      const { min_amount_out } = object(reply.body.quote);
      try {
        const usdPerZec = BigInt(Math.round(price * 1e8)) * 10n ** 10n;
        return prepareSwap(available, usdPerZec, { min_amount_out: String(min_amount_out) });
      } catch (error) {
        throw new Refused((error as Error).message);
      }
    },

    // What would stop a payout to this address, or let one go anywhere else, read from the account itself. `allows` says
    // how much the owner has signed for. An empty `wrong` means ready.
    async rules(to: string, now: number): Promise<{ wrong: string[]; allows: string }> {
      const found: string[] = [];
      const check = (ok: boolean, text: string) => ok || found.push(text);
      const [view, { data }, tokens] = await Promise.all([
        read(account + "/policy"),
        read(account + "/grants"),
        read("/v1/tokens"),
      ]);

      const policy = object(view.policy);
      const has = (names: unknown, name: string) => Array.isArray(names) && names.includes(name);
      const { mode, list: allowed } = object(policy.destinations);
      const others = list(allowed).filter((d) =>
        d.action !== "withdraw" || d.chain !== "bsc" || d.memo !== null ||
        String(d.address).toLowerCase() !== to
      );
      check(view.status === "APPLIED" && view.provider_policy_synced === true, "the policy is not in force");
      check(policy.frozen === false, "the account is frozen");
      check(has(policy.actions, "withdraw") && policy.confidential === true, "confidential payouts are off");
      check(policy.assets === "any" || has(policy.assets, USDT), "the policy does not list USDT");
      check(
        policy.owner_approval === false && policy.timelock_ms === 0 && !policy.schedule,
        "a payout would wait for an approval, a timelock or a schedule",
      );
      check(mode === "only", "the policy does not limit where money can go");
      check(list(allowed).length > others.length, "the policy does not allow this address");
      check(others.length === 0, "money could also go to " + others.map((d) => d.address).join(" and "));

      const live = list(data).filter((g) => g.revoked_at === null && Date.parse(String(g.expires_at)) > now);
      const mine = live.find((g) => g.grant_id === grant.grantId);
      const { type, jwk } = object(object(mine?.owner_message).credential);
      check(mine !== undefined, "this grant is unknown, revoked or over");
      check(Date.parse(String(mine?.expires_at)) > now + 86_400_000, "the grant ends within a day");
      check(type === "public_key" && object(jwk).x === grant.publicJwk.x, "the grant names another key");
      check(live.every((g) => g === mine), "another grant can still use this account");

      const token = list(tokens.data).find((t) => t.asset_id === USDT);
      check(
        token?.decimals === 18 && token.blockchain === "bsc",
        `NEAR lists USDT with ${token?.decimals} decimals on "${token?.blockchain}"`,
      );
      const cap = (name: string) => {
        const units = object(object(policy.limits)[name])[USDT];
        return units === undefined ? "without a limit" : `up to ${Number(units) / 1e18} USDT`;
      };
      const hourly = policy.max_actions_per_hour ?? "any number of";
      return {
        wrong: found,
        allows: `${cap("per_transaction")} each, ${cap("daily")} a day, ${hourly} payouts an hour`,
      };
    },
  };
}
