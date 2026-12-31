# Prior art and disclosures

## Projects that came before

Repaying a loan automatically is a known idea. These are the closest projects we found.

| Project | What it does | Difference |
|---|---|---|
| [Ballast](https://github.com/RaYYeR220/ballast), BNB Chain | Repays or shrinks loans against tokenized stocks on Lista and Venus before the US market closes | Its cushion is on chain and public. It is live on mainnet. Nightkeel has run there in our own drill only |
| [Ballast](https://github.com/SIDDHUX9/BALLAST), Mezo | Keeps a funded vault and lets anyone trigger a repayment of a bitcoin-backed loan | The vault is public |
| [Airbag](https://github.com/Poomchaio/airbag), Hedera | An AI agent that can only repay, add collateral or reduce a loan, within limits | Funds and limits are public |
| [Airbag](https://github.com/MatthewSullivn/airbag), Arc | Pays a bitcoin-backed loan down from the owner's savings when prediction markets signal danger | The savings are public |
| [ShadowMargin](https://shadowmargin.pages.dev), BNB Chain | A confidential margin treasury on NEAR Intents, entered in the same hackathon | It funds trading margin. Nightkeel repays a Venus loan |
| [Guard-1](https://www.mandatemarkets.com/alerts) by Mandate, BNB Chain | Repays a Venus loan from a wallet that its owner controls, within a daily cap. The same site sends free alerts | Everyone can read the balance of that wallet |
| [Intercept](https://github.com/eugenennamdi/Intercept), Solana and Base | Repays loans on Kamino from a standby reserve on Base, through NEAR Intents. Its policy contract is on NEAR's testnet | The closest in its route. The reserve is a public account. What it keeps confidential is the computation, not the balance |
| [Aegis Protocol](https://www.bnbchain.org/en/blog/good-vibes-only-openclaw-edition-winners), BNB Chain | An AI agent that watches DeFi positions and takes protective action on chain | Its description names no confidential reserve |
| [OpButler](https://www.bnbchain.org/en/blog/good-vibes-only-openclaw-edition-winners), BNB Chain | A dashboard with an AI agent that watches positions on several protocols | Its description names no confidential reserve |

Letting anyone settle, working out a contract's address before it exists, and repaying on behalf of someone else are standard techniques.

## What is new in the design

- The balance of the reserve is not published, before or after a rescue. Deposits from a public chain, the payout and the repayment are. Whoever knows every deposit knows the most that can be left ([what the whole trail gives away](web/index.html#trail-title)).
- The reserve is held in USDT. ZEC is not used. Code for it is still in the repository, and only the tests and an offline simulation run it.
- A rescue box has an address before it has code. It needs no deployment before the first payout, but anyone can create it earlier, and an empty box says nothing about a reserve. Its USDT can only reach one loan or its borrower.
- The order goes out at health 1.15. That rests on public data of one crash: the largest gap between payouts of NEAR's bridge on BNB Chain in our sample, and the same 20 real loans under two thresholds ([evidence](web/evidence/december-2026.txt)).

We found no earlier project that keeps the reserve of a BNB Chain loan in a confidential balance. We may have missed one.

## Work done before the hackathon

None. The code, the tests and the page were written for this hackathon, from 27 December 2026.

## How AI was used

AI coding assistants wrote most of the code, tests, documents and the page, reviewed each other's work, and prepared the video script. The voice in the video is synthetic. The author, one person, set the goal and decides what is published.

## Third-party parts

| Part | Licence |
|---|---|
| [Foundry Standard Library](https://github.com/foundry-rs/forge-std) 1.18.0, in `spike/lib/forge-std` | MIT or Apache 2.0 |
| [Alegreya Sans](https://github.com/huertatipografica/Alegreya-Sans), a reduced character set in `web/fonts` | SIL Open Font License 1.1 |
| BNB/USDT one-second prices, in `web/prices.js` and `watcher/fixtures` | Public market data from Binance |

Venus, NEAR Intents, Zcash, Noir Wallet, Binance and BNB Chain are named to describe what Nightkeel is built for. None of them has endorsed it.
