# Nightkeel

**Nightkeel watches a loan on Venus and, when it nears its limit, orders a repayment from a confidential NEAR Intents balance: the repayment is public, and the balance that is left is not.**

> <!-- proof -->**On 31 December 2026, Nightkeel repaid 3.0695 USDT of a real loan of ours on Venus, from a confidential NEAR Intents balance:** [payout](https://bscscan.com/tx/0xc6345f586411e1596538a955e897544ecec76b3f649c3dff2cb46929e4f829b9), [repayment](https://bscscan.com/tx/0xc0e9a2ba871f567adccc3ab55969f25541345863d5c48f256ca473f3f3d7dd78). Healthy loan. We raised the trigger for this drill. The debt fell from 10.00 USDT to 6.9304 USDT, and the health of the loan rose from 1.83 to 2.64. The standard rule orders at health 1.15. Venus, BNB Chain and NEAR's signed log agree. From our order to the lower debt: 31 s. The contracts are not audited.<!-- /proof -->

<!-- loss -->On 4 and 5 December 2026, **114 borrowers on Venus lost 1,000 USD or more each in liquidations, 1.29 million USD together.** 90 of these accounts had no recorded repayment or top-up in the six hours before. In our model of these loans, a reserve of 20% of the debt covers the largest shortfall of all 99 that we could model. Only 46 of them owed USDT and nothing else, and only such a loan can be handled by Nightkeel today.<!-- /loss -->

**The first job is to be there.** Not showing what is left comes second: by our own judgment it matters to teams and large borrowers, and changes little for a small loan. **Whoever can spare the cash should repay now.** That saves interest.

## Do this, see that

| Do | See |
|---|---|
| Open [the page](web/index.html), from its public address or from a clone, and select <!-- select -->“Price −8%”<!-- /select --> | <!-- story -->The reserve pays $131.52 of a $1,000 loan, and the boat rises<!-- /story --> |
| Move the reserve under the boats | <!-- fleet -->With 10% of the debt, the model covers 39 of 99 loans, and 16 of the 46 that owe USDT only. With 20%, all of them<!-- /fleet --> |
| Say if a loan survives, under "A model where something can stay hidden" | <!-- game -->Two reserves fit the same public deposit and the same payment. One loan survives the next fall, the other does not. Then assume that the deposit was all, and you can tell<!-- /game --> |
| `node web/recount.mjs` | <!-- recount -->The 114 borrowers, the 1.29 million USD and a gap of 10 minutes between two payouts of NEAR's bridge, counted again from public data<!-- /recount --> |
| `node web/model-loans.mjs`, one to two minutes | <!-- model -->Our model of the real loans, built again from Venus's API and from what BNB Chain held at noon that day<!-- /model --> |
| `node web/activity.mjs`, about a minute | <!-- activity -->The 90 accounts without a repayment or top-up in the six hours before, counted again from what BNB Chain held every five minutes<!-- /activity --> |
| `node tools/rescue-record.mjs check` | <!-- check -->“Entry 1: complete”, from two BNB Chain nodes, Venus's own event and NEAR's signed log<!-- /check --> |
| `node web/loan.mjs check`, `node web/trail.mjs check` | Our own loan before and after each repayment, and the public trail of the reserve, read again from two nodes |
| `bash verify.sh` | The tests of the contracts, the watcher and the page that need no network. `--fork` adds ten on the real Venus |

The `node` commands need Node 24 and nothing else: no package, no key, no wallet. `verify.sh` needs Deno 2.9, Foundry 1.11 and Solidity 0.8.28. Running `forge build` once inside `spike/` installs the compiler.

## Ten claims, each with its file and its command

<!-- claims -->
| # | Claim | State | File | Command, and what it covers |
|---|---|---|---|---|
| 1 | The money for the live repayment came from a confidential NEAR Intents balance. NEAR's signed log says so for this very transaction, and names no account | Live | [near.js](web/evidence/near.js) | `node tools/rescue-record.mjs check`: NEAR's receipt, both nodes and Venus |
| 2 | After the same public deposit and the same first payment, one loan can survive the next fall and another cannot, if one reserve held $200 more from before. Without that assumption the trail gives the reserve away | Modeled | [model.js](web/model.js) | `node --test web/test/model.test.mjs`: the model, against the watcher's own decisions |
| 3 | USDT in the rescue box can reach only this loan or its borrower. Whoever triggers the repayment gets no fee | Tested | [RescueBox.sol](spike/src/RescueBox.sol) | `bash verify.sh`: the contracts on fixtures |
| 4 | On 4 and 5 December 2026, 114 borrowers on Venus lost 1,000 USD or more each in liquidations, 1.29 million USD together | Counted | [recount.mjs](web/recount.mjs) | `node web/recount.mjs`: both figures, from Venus's API |
| 5 | In our model of 99 of these loans, a reserve of 5, 10, 15 or 20% of the debt covers the largest shortfall of 10, 39, 73 or 99. 46 of them owed USDT only | Modeled | [model-loans.mjs](web/model-loans.mjs) | `node web/model-loans.mjs`: the whole model, built again from public sources in one to two minutes |
| 6 | The order goes out at health 1.15. On the night of 4 December, NEAR's bridge on BNB Chain made no payout in USDT or USDC for 10 minutes | Counted | [health.ts](watcher/health.ts) | `node web/recount.mjs`: the gap, not the choice of 1.15 |
| 7 | Nightkeel repaid part of a real loan on Venus: 3.0695 USDT on 31 December 2026. It was a drill on a healthy loan of our own, with a raised trigger | Live | [rescues.js](web/evidence/rescues.js) | `node tools/rescue-record.mjs check`: both nodes and Venus's own event |
| 8 | Before its first start the watcher checks the contract, the loan, NEAR's rules for the account and a dry payout. If one of them fails, it orders nothing | Tested, with stand-ins | [live.ts](watcher/live.ts) | `node --test watcher/test/live.test.ts`: each refusal, offline |
| 9 | Interrupted at each write and at each request in our tests, the watcher still orders one payout and makes one repayment | Tested, with stand-ins | [resume.test.ts](watcher/test/resume.test.ts) | `node --test watcher/test/resume.test.ts`: these interruptions, offline |
| 10 | If Venus pauses repayments, the borrower can take the money out of the box, as long as nobody has repaid the loan with it | Tested on a copy of BNB Chain | [RescueFork.t.sol](spike/test/RescueFork.t.sol) | `bash verify.sh --fork`: the contracts on the real Venus, read-only |
<!-- /claims -->

The same list stands on [the judges' page](web/judges.html#claims), sorted by the criteria of the NEAR Intents track. A button there makes the check of a live run in the browser, by the same rules as the command. A part of the proof that is missing is shown as missing. [Where every figure about the losses comes from](web/evidence/december-2026.txt), and what it assumes.

## How a rescue works

1. **Set aside.** You put USDT into a confidential balance at NEAR Intents. Its size is not published.
2. **Watch.** <!-- watch -->A program that you run reads the loan from two BNB Chain nodes. It orders at health 1.15. Below 1.00 a loan can be liquidated.<!-- /watch -->
3. **Pay.** It orders USDT from that balance to one fixed address on BNB Chain, the rescue box of this loan.
4. **Repay.** The box repays the loan. Anyone may call it and pays the gas. Only now is the debt lower, so every time here is counted to this point.

Health is the collateral that counts, divided by the debt. Of bitcoin and BNB, Venus [counts 80%](web/evidence/venus-2026-12-31.txt). [INTEGRATION.md](INTEGRATION.md) has the exact calls and the rules for accepting each answer.

<!-- live -->
## What the live run showed

- Tried live before more money moved, with 0.10 USDT at NEAR: the freeze, new rules while it was frozen, the end of the freeze, and the way home. [The way home](https://bscscan.com/tx/0x7a604380e3a0bc7aaf6cbfa4132b634c61ef7bf01b2fdafc9d2b26289655f8a3) is on BNB Chain. The rest is our own word.
- **What the live service taught us:** NEAR sends all the rules again together with a freeze, and its fingerprint of new rules is not the one we had expected. Our own check refused both requests, so neither was signed. We corrected the check, a second AI assistant reviewed it, and all tests passed again before the run.
<!-- /live -->

## Who can see what

NEAR says of its confidential balances: ["It is access control, not cryptography."](https://docs.near-intents.org/api-reference/executions/get-a-deposit-address-that-funds-the-agent-from-another-chain) Its operators can read the balance, and its solvers see each order before it is paid. The deposit and the payment are public on their chains. **Whoever knows every deposit knows the most that can be left.** The reserve stays hidden only as far as money came in earlier or from elsewhere.<!-- own --> **In our own run every deposit is known, so the trail gives the reserve away:** at most 1.9404 USDT was left after the payment.<!-- /own --> Nightkeel is not anonymity. [What the whole trail gives away](web/index.html#trail-title), and [the full table](web/judges.html#sees).

## Not ready, and not promised

- <!-- limit -->The one live repayment was small. It ran on a healthy loan of our own, with a raised trigger, and has not met a crash. The contracts are not audited.<!-- /limit -->
- A rescue can be late, Venus can pause repayments, and prices can fall faster than they did that night. The loan can then be liquidated.
- NEAR's Agent API is experimental. It can be down, and money in it can be lost.
- There is no hosted service. You run your own copy, with your own NEAR partner key. It alerts nobody when it stops, and an order that fails waits for a person.
- <!-- debts -->The watcher handles a loan only if USDT is its one debt. It orders as many payments as its owner has allowed: one in the first live run. NEAR let at most 5.10 USDT a day through.<!-- /debts -->
- **ZEC is not used.** Code for a reserve in ZEC ([noir.ts](watcher/noir.ts), and the swap in [near.ts](watcher/near.ts)) is run by the tests and by an offline simulation only.

## Earlier work, AI and licences

Automatic loan repayment existed before Nightkeel. [PRIOR-ART.md](PRIOR-ART.md) names the projects we know and what differs, and says how AI was used. Nightkeel is a solo project. The [licence](LICENSE) names its author. NEAR Intents provides the confidential balance. It has not endorsed Nightkeel and gives no support for it.

The code is under the [MIT licence](LICENSE), the included Foundry library under [MIT](spike/lib/forge-std/LICENSE-MIT) or [Apache 2.0](spike/lib/forge-std/LICENSE-APACHE), and the typeface, Alegreya Sans, under the [SIL Open Font License](web/fonts/OFL.txt).
