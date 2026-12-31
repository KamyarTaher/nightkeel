import type { Credit, LoanWatcher, Order, Rescued } from "./health.ts";
import type { Store } from "./store.ts";

// Thrown by an adapter when a request was turned down and nothing was sent. A timeout is never a refusal.
export class Refused extends Error {}

// near.ts provides this for a real account.
export interface Agent {
  // Both return NEAR's operation id. The same key and body give the first answer again.
  swap(key: string, body: string): Promise<string>;
  withdraw(key: string, body: string): Promise<string>;
  status(operation: string): Promise<string>;
  usdt(): Promise<bigint>; // spendable, in atomic units
}
// bnb.ts provides this for BNB Chain.
export interface Chain {
  credit(order: Order): Promise<Credit | undefined>; // the confirmed transfer into the box
  rescue(order: Order): Promise<void>;
  rescued(credit: Credit): Promise<Rescued | undefined>; // the first event at or after the credit
}

// One step of whatever the watcher still owes. The loop calls it before every observe(), so a restart needs no path of
// its own: it finds the same key, the same body and the same operation on disk, and goes on from there.
// An error leaves the order open for the next step.
export async function advance(
  watcher: LoanWatcher,
  store: Store,
  agent: Agent,
  chain: Chain,
  swapBody: () => Promise<{ min_amount_out: string }>,
): Promise<void> {
  const todo = watcher.pending();

  // Kept first, sent second, and never sent again once its operation is known.
  async function send(
    key: string,
    body: () => unknown,
    call: (body: string) => Promise<string>,
  ): Promise<{ operation?: string; refused?: "first" | "repeat" }> {
    const known = store.operation(key);
    if (known) return { operation: known };
    // Nothing shows whether this request left before the owner froze the watcher. A person has to look.
    if (watcher.saved.frozen) return {};
    const earlier = store.request(key);
    try {
      const kept = earlier ?? store.request(key, await body())!;
      return { operation: store.operation(key, await call(kept)) };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      // A repeated request can be refused although the first one is on its way.
      return { refused: earlier === undefined ? "first" : "repeat" };
    }
  }

  if (todo?.kind === "prepare") {
    const { operation, refused } = await send(todo.key, swapBody, (body) => agent.swap(todo.key, body));
    if (operation) {
      // The balance decides, not the status. A swap is only ordered when the balance is as good as empty.
      const least = BigInt(JSON.parse(store.request(todo.key)!).min_amount_out);
      if (await agent.usdt() < least && !["FAILED", "REFUNDED"].includes(await agent.status(operation))) {
        return;
      }
    } else if (!refused) return;
    watcher.prepared();
  } else if (todo?.kind === "withdraw") {
    const { order, body } = todo;
    const { operation, refused } = await send(
      order.key,
      () => body,
      (body) => agent.withdraw(order.key, body),
    );
    if (operation) {
      const status = await agent.status(operation);
      watcher.reconcile(order.key, status, status === "SUCCESS" ? await chain.credit(order) : undefined);
    } else if (refused === "first") {
      watcher.refused(order.key);
    } else if (refused) {
      watcher.reconcile(order.key, "FAILED");
    }
  } else if (todo?.kind === "settle") {
    // Anyone can settle a box, so look before calling.
    if (!await chain.rescued(todo.credit)) await chain.rescue(todo.order);
    const event = await chain.rescued(todo.credit);
    if (event) watcher.settled(todo.order.key, event);
  }
  // A review waits for a person. The direct ZEC route needs the owner's wallet.
}
