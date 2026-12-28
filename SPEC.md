# Nightkeel design

A hidden reserve that repays part of a Venus loan before it can be liquidated. This document describes the whole design and marks what exists today.

| Part | State |
|---|---|
| Rescue contracts | Built. Tested on fixtures and on a read-only fork of BNB Chain mainnet. Not deployed, not audited |
| Watcher: health, sizing, states, recovery | Built. Tested offline |
| NEAR Intents and Noir wallet clients | Built against doubles. Never used with the live services |
| Practice page | Built |
| Live grant signer, durable storage, wallet bridge | Not built |

**In scope:** USDT debt with BNB collateral in the Venus Core Pool.

**Out of scope:** loans in BNB, Venus e-mode pools, other lending markets, holding other people's money, and any promise of anonymity or of a guaranteed rescue.

## 1. Contracts

Source: [spike/src/RescueBox.sol](spike/src/RescueBox.sol), Solidity 0.8.28.

```solidity
contract RescueBoxFactory {
    function boxOf(address borrower, IVToken market) external view returns (address);  // known before it exists
    function open(address borrower, IVToken market) external returns (RescueBox);      // refuses unlisted markets
    function rescue(address borrower, IVToken market) external returns (uint256 repaid, uint256 returned);
    function rescueChecked(address borrower, IVToken market, uint256 minRepaid, uint256 minLiquidity, uint256 deadline)
        external returns (uint256 repaid, uint256 returned);
    function openForReclaim(IVToken market) external returns (RescueBox);              // after a delisting
}
contract RescueBox {                                                                   // no owner, no settings
    function settle() external returns (uint256 repaid, uint256 returned);             // anyone
    function settleChecked(uint256 minRepaid, uint256 minLiquidity, uint256 deadline)
        external returns (uint256 repaid, uint256 returned);                           // anyone
    function reclaim() external returns (uint256 returned);                            // borrower only
}
```

Rules that must always hold:

1. Money leaves a box only into that borrower's loan or to the borrower.
2. The caller never gains a token.
3. After a settlement the box is empty, apart from dust in a token that rounds balances. BSC USDT does not.
4. The debt falls by exactly what is reported as repaid.
5. If Venus refuses the repayment, the borrower can still take the money back.
6. A market that Venus does not list is refused.
7. A checked rescue meets every limit it was given, or changes nothing.

Mainnet addresses used by the fork tests:

| Contract | Address |
|---|---|
| Venus Comptroller | `0xfD36E2c2a6789Db23113685031d7F16329158384` |
| vUSDT | `0xfD5840Cd36d94D7229439859C0112a4185BC0255` |
| vBNB | `0xA07c5b74C9B40447a954e1466938b865b6BBea36` |
| USDT | `0x55d398326f99059fF775485246999027B3197955` |

BNB collateral counts at 80%.

## 2. Confidential account

The reserve would sit in an account of the NEAR Agent API, `https://api.agentsonintents.com`. The owner signs one rulebook. The watcher holds a grant bound to its own key, and signs each request.

```json
{
  "frozen": false,
  "actions": ["swap", "withdraw"],
  "confidential": true,
  "owner_approval": false,
  "assets": [
    "nep141:zec.omft.near",
    "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near"
  ],
  "limits": {},
  "max_actions_per_hour": 12,
  "destinations": {
    "mode": "only",
    "list": [
      { "action": "withdraw", "chain": "bsc", "address": "<rescue box, lowercase>", "memo": null },
      { "action": "withdraw", "chain": "zec", "address": "<owner's shielded address>", "memo": null }
    ]
  },
  "budget": { "daily_usd": "<2.2 times the reserve>", "weekly_usd": null, "monthly_usd": null },
  "timelock_ms": 0
}
```

With the placeholders filled in, this policy is valid under the schema NEAR published on 28 December 2026.

- A swap counts against the dollar budget as well as the payment after it, so the daily budget is 2.2 times the reserve.
- **The policy limits what can be sold, not what a swap may buy.** Whoever takes over the watcher could swap the reserve into another token. The safer set-up swaps to USDT first, then has the owner sign a second policy that allows only `withdraw`.
- Before signing, the owner should see the full box address, computed from the published formula and the factory's code read from two nodes.

## 3. Watcher

Health is weighted collateral divided by debt. Below 1.00 the loan can be liquidated.

**Size of a payout.** With C the weighted collateral and D the debt, pay `D − C × (1 − 0.056) / 1.25`, and never more than the reserve. 5.6% is the worst 60-second fall of BNB on 4 December 2026, and 1.25 is the health to reach after another such fall. With D = $1,000 and health 1.10, that is $169.

**What a reserve buys** for a loan at health 1.25. The new breaking point is `1 − (D − R) / C`.

| Reserve, share of the debt | The loan breaks at a fall of |
|---|---|
| 0% | 20% |
| 10% | 28% |
| 20% | 36% |
| 30% | 44% |

**When to act.** The page and [watcher/replay.ts](watcher/replay.ts) derive these times from one crash.

| Payout ordered at health | Shortest warning | Suits |
|---|---|---|
| 1.03 | 21 s | Nothing |
| 1.10 | 155 s | USDT already waiting, 25 to 36 s |
| 1.15 | 1,435 s | ZEC sent from the owner's own wallet, quoted at 460 s |

**States**

```
READY ──health ≤ 1.20, no USDT──► PREPARING ──USDT visible, or the swap failed──► READY
READY ──health ≤ 1.10──► PAYING ──credit seen in the box──► LANDED ──rescued──► READY
PAYING ──final failure or wrong credit──► REVIEW ──released──► READY
PAYING ──no clear answer──► stays PAYING, asks again with the same key, never pays twice
```

- One key per order, derived from the box and the block of the decision. A retry sends the same key and the same request.
- Two nodes. When they differ by more than 0.5%, a second, newer block must confirm before any payment, and the lower health counts.
- The API's word is not enough: an order closes only when the transfer to the box is read from BNB Chain.
- Anyone can finish a rescue. If the watcher stops after paying, the money can still reach the loan.
- Not built: hiding the loan among 63 others in each request, so that a node cannot tell which one matters.

## 4. ZEC

1. **In.** The owner's wallet pays a one-time deposit address from its shielded balance.
2. **Hold.** The reserve stays ZEC until health 1.20. ZEC lost 24.6% from its peak on 4 and 5 December 2026, so it counts at 75% of its price.
3. **Out.** Unused ZEC returns to the owner's shielded address.
4. **Cold route.** The ZEC stays in the owner's own wallet, and is sent at health 1.15.

The amount and time of a deposit are public on Zcash. Only the sender is hidden. The reserve should be funded early, not on the day it is needed.

## 5. What the user must be told

1. NEAR's operators can see the reserve. So can whoever runs the watcher.
2. The Agent API is experimental, and funds can be lost.
3. A rescue can fail: an outage, a fall faster than the payment, an empty reserve.
4. After the first rescue everyone knows that the loan has help. A later payout below the sizing rule shows that the reserve is used up.
5. The contracts are not audited.
6. Automatic repayment is not new. Hiding the reserve is.

## 6. Threats

| If this happens | Then |
|---|---|
| The watcher's machine is stolen | The thief can repay the owner's loan, send ZEC to the owner's address, or swap the reserve into another token that stays stuck until the owner lists it. The owner freezes the account |
| The partner key leaks | The thief can read balances and cannot move money. The key is revoked |
| The page shows a false box address | The owner would sign a wrong rule. Hence the full address, two nodes and a published formula |
| A stranger sends tokens to a box | They repay the borrower's debt. They cannot stop the next rescue |
| Venus pauses repayments | `reclaim()` returns the money to the borrower |
| The market is delisted before the box exists | `openForReclaim()`, then `reclaim()` |
| The answer to a payment is lost | The order stays open and is asked about again with the same key |
| One node reports a false health | It cannot veto a payment, nor order one with a single reading. Two readings can order one, and the money still only reaches the borrower's loan or wallet |

## 7. Next

1. Partner key, then one confidential dry quote and one small live payout, timed.
2. One full circle in ZEC: shielded wallet, reserve, rescue, shielded wallet, with transaction numbers.
3. Durable storage for the watcher, and a drill for every failure above.
4. An independent audit before anyone else's money.
