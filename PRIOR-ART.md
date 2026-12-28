# Prior art and disclosures

## Projects that came before

Repaying a loan automatically is a known idea. These are the closest projects we found.

| Project | What it does | Difference |
|---|---|---|
| [Ballast](https://github.com/RaYYeR220/ballast), BNB Chain | Repays or shrinks loans against tokenized stocks on Lista and Venus before the US market closes | Its cushion is on chain and public. It is live on mainnet, Nightkeel is not |
| [Ballast](https://github.com/SIDDHUX9/BALLAST), Mezo | Keeps a funded vault and lets anyone trigger a repayment of a bitcoin-backed loan | The vault is public |
| [Airbag](https://github.com/Poomchaio/airbag), Hedera | An AI agent that can only repay, add collateral or reduce a loan, within limits | Funds and limits are public |
| [Airbag](https://github.com/MatthewSullivn/airbag), Arc | Pays a bitcoin-backed loan down from the owner's savings when prediction markets signal danger | The savings are public |
| [ShadowMargin](https://shadowmargin.pages.dev), BNB Chain | A confidential margin treasury on NEAR Intents, entered in the same hackathon | It funds trading margin. Nightkeel repays a Venus loan |

Letting anyone settle, working out a contract's address before it exists, and repaying on behalf of someone else are standard techniques.

## What is new in the design

- The reserve stays confidential until it is needed, and what is left after a rescue is not shown.
- It is funded in shielded ZEC, and unused ZEC returns to the owner's shielded address.
- A rescue box has an address before it has code, so BNB Chain shows nothing about it before the first payout. It can pay only one loan or its borrower.
- The timing rests on a replay of every second of the crash of 4 December 2026.

We found no earlier project that hides the reserve of a BNB Chain loan. We may have missed one.

## Work done before the hackathon

None. The code, the tests and the page were written for this hackathon, from 27 December 2026.

## How AI was used

AI coding assistants wrote most of the code, tests, documents and the page, reviewed each other's work, and prepared the video script. The voice in the video is synthetic. A person set the goal and decides what is published.

## Third-party parts

| Part | Licence |
|---|---|
| [Foundry Standard Library](https://github.com/foundry-rs/forge-std) 1.18.0, in `spike/lib/forge-std` | MIT or Apache 2.0 |
| [Alegreya Sans](https://github.com/huertatipografica/Alegreya-Sans), a reduced character set in `web/fonts` | SIL Open Font License 1.1 |
| BNB/USDT one-second prices, in `web/prices.js` and `watcher/fixtures` | Public market data from Binance |

Venus, NEAR Intents, Zcash, Noir Wallet, Binance and BNB Chain are named to describe what Nightkeel is built for. None of them has endorsed it.
