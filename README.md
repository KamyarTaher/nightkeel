# Nightkeel

**Nightkeel watches a Venus loan and requests a repayment from a confidential NEAR Intents reserve as liquidation approaches.**

> <!-- proof -->**On 2 January 2027, Nightkeel repaid 0.13 USDT of a real loan of ours on Venus, from a confidential NEAR Intents balance:** [payout](https://bscscan.com/tx/0x6a8625b2e4596a297024a5157b42ff4c118f2de57f51c05c20cabe050272cda4), [repayment](https://bscscan.com/tx/0xbfc5de2e382e24b87d1d7186392fcffc26e56c09e55048095bf951a941630519). Our daily rescue. The fall is simulated. The loan, the payout and the repayment are real. The debt fell from 6.802 USDT to 6.672 USDT, and the health of the loan rose from 2.40 to 2.44. The standard rule orders at health 1.15. Venus, BNB Chain and NEAR's signed log agree. From our order to the lower debt: 47 s. Amounts and health are rounded down. Timing starts on our watcher’s clock. The contracts are not audited.<!-- /proof -->

<!-- loss -->On 4 and 5 December 2026, **114 borrowers on Venus lost 1,000 USD or more each in liquidations, 1.29 million USD together.** 90 of these accounts had no recorded repayment or top-up in the six hours before. We could model 99 loans. Assuming timely payment, 20% of each debt covered its largest shortfall. Only 46 owed USDT alone, as Nightkeel requires.<!-- /loss -->

**The borrower may be away when collateral falls.** Privacy comes second. A team may want to keep its remaining budget off the receipt. In our first drill, public deposits still showed that the reserve could not repeat the payment. Repaying early saves interest if you can spare the cash.

[Check the archived transactions](https://kamyartaher.github.io/nightkeel/judges.html#check) · [Compare two reserves after the same public payment](https://kamyartaher.github.io/nightkeel/#model-title) · [See the funding trail](https://kamyartaher.github.io/nightkeel/#trail-title)

[Request a small repayment on our own loan](https://kamyartaher.github.io/nightkeel/judges.html#drill) when available. The drill simulates a price drop and uses a lower target. It moves real USDT if successful. [Published attempts and funding](https://kamyartaher.github.io/nightkeel/judges.html#attempts) include failed attempts.

## Check the repayment and try the model

| Do | See |
|---|---|
| Open [the app](https://kamyartaher.github.io/nightkeel/) or the [local copy](web/index.html) and select <!-- select -->“Price −8%”<!-- /select --> | <!-- story -->The reserve pays $131.52 of a $1,000 loan, and the boat rises<!-- /story --> |
| Move the reserve under the boats | <!-- fleet -->With 10% of the debt, the model covers 39 of 99 loans, and 16 of the 46 that owe USDT only. With 20%, all of them<!-- /fleet --> |
| Try the two reserves under “Can the loan survive another fall?” | <!-- game -->Two reserves fit the same public deposit and the same payment. One loan survives the next fall, the other does not. Then assume that the deposit was all, and you can tell<!-- /game --> |
| `node web/recount.mjs` | <!-- recount -->The 114 borrowers, the 1.29 million USD and a gap of 10 minutes between two payouts of NEAR's bridge, counted again from public data<!-- /recount --> |
| `node web/model-loans.mjs`, one to two minutes | <!-- model -->Our model of the real loans, built again from Venus's API and from what BNB Chain held at noon that day<!-- /model --> |
| `node web/activity.mjs`, about a minute | <!-- activity -->The 90 accounts with no recorded repayment or top-up, sampled every five minutes for six hours before liquidation<!-- /activity --> |
| `node tools/rescue-record.mjs check` | <!-- check -->“Entry 1: complete”, “Entry 2: complete”, “Entry 3: complete”, from two BNB Chain nodes, Venus's own event and NEAR's signed log<!-- /check --> |
| `node web/loan.mjs check`, `node web/trail.mjs check` | Our own loan before and after each repayment, and the public trail of the reserve, read again from two nodes |
| `bash verify.sh` | The tests of the contracts, the watcher and the page that need no network. `--fork` adds ten on the real Venus |

The `node` commands need Node 24 and nothing else: no package, no key, no wallet. `verify.sh` needs Deno 2.9, Foundry 1.11 and Solidity 0.8.28. Running `forge build` once inside `spike/` installs the compiler.

## Ten claims, each with its file and its command

<!-- claims -->
| # | Claim | State | File | Command, and what it covers |
|---|---|---|---|---|
| 1 | The money for the live repayment came from a confidential NEAR Intents balance. NEAR's signed log says so for this very transaction, and names no account | Live | [near.js](web/evidence/near.js) | `node tools/rescue-record.mjs check`: NEAR's receipt, both nodes and Venus |
| 2 | The same deposit and first payment fit two outcomes. An earlier private $200 changes whether the model loan survives the next drop | Modeled | [model.js](web/model.js) | `node --test web/test/model.test.mjs`: the model, against the watcher's own decisions |
| 3 | USDT in the rescue box can reach only this loan or its borrower. Whoever triggers the repayment gets no fee | Tested | [RescueBox.sol](spike/src/RescueBox.sol) | `bash verify.sh`: the contracts on fixtures |
| 4 | On 4 and 5 December 2026, 114 borrowers on Venus lost 1,000 USD or more each in liquidations, 1.29 million USD together | Counted | [recount.mjs](web/recount.mjs) | `node web/recount.mjs`: both figures, from Venus's API |
| 5 | In our model of 99 of these loans, a reserve of 5, 10, 15 or 20% of the debt covers the largest shortfall of 10, 39, 73 or 99. 46 of them owed USDT only | Modeled | [model-loans.mjs](web/model-loans.mjs) | `node web/model-loans.mjs`: the whole model, built again from public sources in one to two minutes |
| 6 | The standard rule requests payment at health 1.15. On the night of 4 December, NEAR's bridge on BNB Chain made no payout in USDT or USDC for 10 minutes | Counted | [health.ts](watcher/health.ts) | `node web/recount.mjs`: the gap, not the choice of 1.15 |
| 7 | Nightkeel repaid part of a real loan on Venus: 0.13 USDT on 2 January 2027. This was a loan of our own. Our daily rescue. The fall is simulated. The loan, the payout and the repayment are real. | Live | [rescues.js](web/evidence/rescues.js) | `node tools/rescue-record.mjs check`: both nodes and Venus's own event |
| 8 | Before its first start the watcher checks the contract, the loan, NEAR's rules for the account and a dry payout. If one of them fails, it orders nothing | Tested, with stand-ins | [live.ts](watcher/live.ts) | `node --test watcher/test/live.test.ts`: each refusal, offline |
| 9 | Interrupted at each write and at each request in our tests, the watcher still orders one payout and makes one repayment | Tested, with stand-ins | [resume.test.ts](watcher/test/resume.test.ts) | `node --test watcher/test/resume.test.ts`: these interruptions, offline |
| 10 | If Venus pauses repayments, the borrower can take the money out of the box, as long as nobody has repaid the loan with it | Tested on a copy of BNB Chain | [RescueFork.t.sol](spike/test/RescueFork.t.sol) | `bash verify.sh --fork`: the contracts on the real Venus, read-only |
<!-- /claims -->

The [judges’ page](https://kamyartaher.github.io/nightkeel/judges.html#claims) groups the claims by the NEAR criteria. The browser and command both flag missing evidence. [Where every figure about the losses comes from](web/evidence/december-2026.txt), and what it assumes.

## How a rescue works

1. **Set aside.** You put USDT into a confidential balance at NEAR Intents. Its size is not published.
2. **Watch.** <!-- watch -->The watcher reads the loan from two BNB Chain nodes. The standard rule requests payment at health 1.15. Below 1.00, Venus can liquidate the loan.<!-- /watch -->
3. **Pay.** It orders USDT from that balance to one fixed address on BNB Chain, the rescue box of this loan.
4. **Repay.** The box repays the loan. Anyone may call it and pays the gas. Only now is the debt lower, so every time here is counted to this point.

Health is the collateral that counts, divided by the debt. Of bitcoin and BNB, Venus [counts 80%](web/evidence/venus-2026-12-31.txt). [INTEGRATION.md](INTEGRATION.md) has the exact calls and the rules for accepting each answer.

<!-- live -->
## What the live run showed

- Tried live before more money moved, with 0.10 USDT at NEAR: the freeze, new rules while it was frozen, the end of the freeze, and the way home. [The way home](https://bscscan.com/tx/0x7a604380e3a0bc7aaf6cbfa4132b634c61ef7bf01b2fdafc9d2b26289655f8a3) is on BNB Chain. The rest is our own word.
- **What the live service taught us:** NEAR sends all the rules again together with a freeze, and its fingerprint of new rules is not the one we had expected. Our own check refused both requests, so neither was signed. We corrected the check, a second AI assistant reviewed it, and all tests passed again before the run.
<!-- /live -->

## Who can see what

NEAR says of its confidential balances: ["It is access control, not cryptography."](https://docs.near-intents.org/api-reference/executions/get-a-deposit-address-that-funds-the-agent-from-another-chain) Its operators can read the balance, and its solvers see each order before it is paid. The deposit and the payment are public on their chains. A receipt omits the reserve balance. An observer who knows all deposits can still subtract public payouts to bound what remains.<!-- own --> **If these are all the deposits, the public trail sets a ceiling.** After the first payout, the recorded deposits allowed at most 1.9405 USDT before fees. That rules out another payment of the same size without more funding.<!-- /own --> Nightkeel is not anonymity. [What the whole trail gives away](web/index.html#trail-title), and [the full table](web/judges.html#sees).

## Not ready, and not promised

- <!-- limit -->The 3 live repayments were small and all on a loan of our own. The first drill used a raised trigger. Later runs have their own labels. These results do not establish performance in a crash. The contracts are not audited.<!-- /limit -->
- A rescue can be late, Venus can pause repayments, and prices can fall faster than they did that night. The loan can then be liquidated.
- NEAR's Agent API is experimental. It can be down, and money in it can be lost.
- We do not monitor other people’s loans. The standalone watcher needs a machine that stays on and your own NEAR partner key. It has no built-in stop alert. Failed orders need human attention.
- <!-- debts -->Only USDT debt is supported. Our first drill allowed one payment with a 5.10 USDT daily limit at NEAR. Under the standard rule, a $10,000 loan would need about 1,315 USDT in its first payment.<!-- /debts -->
- **ZEC is not used.** Code for a reserve in ZEC ([noir.ts](watcher/noir.ts), and the swap in [near.ts](watcher/near.ts)) is run by the tests and by an offline simulation only.

## Earlier work, AI and licences

Automatic loan repayment existed before Nightkeel. [PRIOR-ART.md](PRIOR-ART.md) names the projects we know and what differs, and says how AI was used. Nightkeel is a solo project. The [licence](LICENSE) names its author. NEAR Intents provides the confidential balance. It has not endorsed Nightkeel and gives no support for it.

The code is under the [MIT licence](LICENSE), the included Foundry library under [MIT](spike/lib/forge-std/LICENSE-MIT) or [Apache 2.0](spike/lib/forge-std/LICENSE-APACHE), and the typeface, Alegreya Sans, under the [SIL Open Font License](web/fonts/OFL.txt).
