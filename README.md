# Nightkeel

A reserve the market cannot see, for people who borrow on Venus.

> **Simulated NEAR Intents & ZEC wallet · Modeled Venus loan / Read-only BSC fork verified**
>
> A prototype. Nothing was deployed, no payment was made on any network, and nobody has audited the contracts.

A Venus loan is public. Anyone can read its debt, its collateral and the price at which it can be liquidated. A backup wallet beside it is public too, and shows how much help the borrower has left.

Nightkeel models a reserve that stays out of sight. Shielded ZEC funds a confidential NEAR Intents balance. When BNB falls and the loan comes close to liquidation, that balance pays USDT to one fixed contract on BNB Chain, and anyone can make the contract repay the loan.

## See it

Open [`web/index.html`](web/index.html) in a browser. It needs no server, no wallet and no key, and it makes no network requests.

- **Rescue a loan.** $1,000 of debt against $1,250 of counted collateral. After a 30% fall the loan is $125 short. The $200 reserve repays, and leaves $800 of debt with $75 of room. After a 50% fall the same reserve is not enough: the checked call refuses, nothing moves, and the borrower can take the money back.
- **Replay the crash.** BNB lost 16% within an hour on 4 December 2026. The page replays 108,000 recorded one-second prices against every loan that could have been liquidated on the way down.

## What it shows

| Statement | Status | Check |
|---|---|---|
| Of 263 modeled loans, the one with the least warning had 155 seconds between health 1.10 and liquidation. A 35-second payout leaves 120. | Computed from recorded prices | `bash verify.sh` |
| Anyone can repay a loan on the real Venus contracts through the rescue box, and the caller gains nothing. | Tested on a read-only fork of BNB Chain mainnet | `bash verify.sh --fork` |
| A reserve worth one fifth of the debt moves the breaking point of a loan at health 1.25 from a 20% fall to 36%. | Fork: safe at 35%, broken at 37% | `bash verify.sh --fork` |
| The payout takes 35 seconds. | Assumed. [Bluetail](https://github.com/nicholas-source/bluetail/blob/HEAD/docs/EVIDENCE.md) reported 25 to 36 seconds for seven live payouts | Not measured here |
| Confidential funding, swap and payout through NEAR Intents | Simulated | Needs a partner key |
| Shielded ZEC deposit and return | Simulated | Needs a wallet and a live run |

## How it works

1. **Set aside.** Shielded ZEC goes into a confidential NEAR Intents balance.
2. **Prepare.** At health 1.20 the watcher swaps ZEC for USDT inside that balance.
3. **Pay.** At health 1.10 it sends USDT to the loan's rescue box on BNB Chain.
4. **Settle.** Anyone can call the box. Its money goes into that loan or back to the borrower, nowhere else.

Step 4 is [a tested contract](spike/src/RescueBox.sol). Steps 1 to 3 run against doubles in [`watcher/`](watcher/run.ts). [SPEC.md](SPEC.md) has the design and its threats. [INTEGRATION.md](INTEGRATION.md) has the exact NEAR Intents and Noir wallet calls, and the conditions for accepting each answer.

## Run the checks

You need Deno 2.9, Foundry 1.11 and Solidity 0.8.28. Running `forge build` once inside `spike/` installs the compiler. The Foundry library is included, and there are no packages to install.

```sh
bash verify.sh                       # offline
bash verify.sh --fork                # adds read-only calls to a public BNB Chain node
node --test watcher/test/*.test.ts   # the same watcher tests in Node 24
```

| Check, 28 December 2026 | Result |
|---|---|
| Watcher and page, Deno | 52 tests passed: 44 for the watcher, 8 for the page |
| Contracts, offline | 30 tests passed: 29 unit, fuzz and replay tests, 1 stateful invariant |
| Contracts with the Venus fork | 40 tests passed, 10 of them on the fork |
| Longer random run | 5 fuzz tests × 1,024 cases, 16,384 invariant calls, no failures |

The [recorded run](web/evidence/verification-2026-12-28.txt) has the output and the version of every tool. Fork results can shift slightly with the state of the chain.

`python3 -I tools/leadtime.py OUT.json REPLAY.json PRICES.js` downloads the prices again from Binance's public data and rebuilds the timing table, the watcher fixture and the page's data.

## What confidentiality adds, and what it does not

| | Everyone | NEAR Intents operators | Whoever runs the watcher |
|---|---|---|---|
| The Venus loan | Yes, as today | Yes | Yes |
| That a reserve exists, and its size | No | Yes | Yes |
| The ZEC deposit | Amount and time, not the sender | Yes | Yes |
| The swap to USDT | No | Yes | Yes |
| The rescue payment | Amount and time | Yes | Yes |

This is the design, based on the NEAR Intents documentation, and not a measurement. It is not anonymity. A deposit and a payout can often be matched by amount and time, and the first rescue shows everyone that the loan has help.

## Limits

- A late payout, a paused market or a faster fall can still leave the loan open to liquidation.
- The replay covers one crash, one kind of collateral, and exchange prices instead of the Venus price feed.
- NEAR's Agent API is an experimental mainnet service and has no test network.
- The confidential route was never tried against the live service.

## Earlier work, AI and licences

Automatic loan repayment existed before Nightkeel. [PRIOR-ART.md](PRIOR-ART.md) names the projects we know, says what is new here, and discloses how AI was used.

The code is under the [MIT licence](LICENSE). The included Foundry library is under [MIT](spike/lib/forge-std/LICENSE-MIT) or [Apache 2.0](spike/lib/forge-std/LICENSE-APACHE), and the page's typeface, Alegreya Sans, under the [SIL Open Font License](web/fonts/OFL.txt).
