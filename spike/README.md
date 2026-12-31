# Nightkeel contracts and functional checks

Use `forge test -vv` here for all 42 tests, including ten on a local fork of the current BSC Venus Core Pool. The only network dependency is a read-only public RPC. Run `forge test --offline --no-match-contract RescueForkTest -vv` for the 32 local tests. Reproduce the extended randomized checks with the following command.

```sh
FOUNDRY_INVARIANT_RUNS=256 FOUNDRY_INVARIANT_DEPTH=64 forge test --offline --no-match-contract RescueForkTest --fuzz-runs 1024 -vv
```

## Changes since the 27 December spike

- `boxOf` is the factory's one check of a pair, for the address it names and for the box it creates. It refuses a zero borrower, a foreign controller and a market without an underlying token, such as vBNB. Money sent to a box that can never exist would be lost. `open` also requires the market to be listed. Recompute CREATE2 destinations from the new factory and bytecode.
- The box checks its listing and controller, accrues debt once, caps the requested payment at the smaller of balance and debt, then reads the stored debt at the same borrow index. `Rescued` reports the measured debt reduction and borrower credit, so transfer fees never count as repaid. A token that rounds balances can leave dust in a box. It blocks neither the repayment nor the borrower's withdrawal. The intended Venus route uses BSC USDT, which does neither.
- No allowance outlives a settlement. Empty token return data is accepted. A false return, a Venus error code or a failed refund rolls back the entire settlement. A shared transient lock covers settlement and reclaim. Deployment requires Cancun transient storage support.
- Anyone can call `rescue` for a best-effort payment. `rescueChecked` adds a deadline in Unix seconds, minimum net repayment, zero shortfall and a minimum Venus account liquidity in 18-decimal USD. These conditions apply to that transaction. They do not reserve execution priority. The contract performs no swap, and pays no relayer. Reconcile a prior settlement before requesting any more funds.
- Only the borrower can call `reclaim`. If the market is delisted after funding and before deployment, the borrower can call `openForReclaim(market)` first. It still needs readable market metadata and a transferable underlying.
- In the modeled 50% crash a 20% reserve leaves $175 shortfall per $1,000 of debt. The checked route refuses this outcome and the best-effort route permits the partial reduction. [Integration notes](../INTEGRATION.md) describe the separate timing replay.

The current fork measured 920,872 gas for creation plus rescue and 249,579 for the next rescue in the test transaction. The box runtime is 3,171 bytes and contains no storage write or read. The additional checks still cost more than the initial spike. Gas and liquidation amounts depend on fork state. No transaction was broadcast.

### Verification limits

The tests check defined outcomes on fixtures and a fork. This build has no independent audit. Forge lint still reports seven warnings: five on reentrancy and event order around external calls, which the transient `nonReentrant` lock covers, one on the timestamp used for the deadline, and one on the box constructor, whose arguments the factory checks first. Solidity 0.8.28 with via-IR has a [known bug](https://docs.soliditylang.org/en/latest/bugs.html) in `delete` on transient variables. The lock is reset by assignment and the box has no storage, so it is not affected. The shared lock test covers nested entry and a subsequent clean call. The functional checks do not establish that all integration risks are resolved.

## Historical feasibility run, 27 December 2026

The following results and [original log](RESULT.txt) describe the earlier build.

### Spike: can a third-party contract rescue a real Venus loan?

Yes. This is the feasibility test for Nightkeel, not production code. Unaudited, never deployed.

`src/RescueBox.sol` holds two small contracts:

- **RescueBox**: one per borrower and market. Money leaves in two ways only: into that borrower's loan, or to the borrower.
- **RescueBoxFactory**: gives every box an address before the box exists, so nothing has to be deployed before the first rescue. Anyone can still create an empty box earlier, and it says nothing about a reserve.

`test/RescueFork.t.sol` runs against the real Venus Core Pool and the real USDT, on a fork of BNB Chain mainnet. Only the BNB price is moved.

```bash
forge test -vv      # uses a public node, about 15 seconds, no key needed
```

Result of 27 December 2026 (`RESULT.txt`): 8 passed, 0 failed.

| What was tested | Result |
|---|---|
| A 10 BNB loan at 78% of collateral, BNB falls 5% | Venus says it can be liquidated, 91 USD short |
| 400 USDT lands in the box, a stranger presses the button | The loan is safe again, the stranger gets nothing |
| The same loan without a rescue | The liquidator takes 2,020 USD of BNB for 1,837 USD of debt: 182 USD lost |
| Loan at health 1.25 with a reserve of 20% of the debt | Survives a 35% fall, breaks at 37%. Without the reserve it breaks between 19% and 21% |
| An empty box | Changes nothing |
| More money than debt | The rest goes to the borrower |
| Repayments paused by Venus | The borrower takes the money back, nobody else can |
| A market that Venus does not list | Refused |
| 64 random callers and amounts | Every cent ends in the loan or with the borrower |

Gas: 699,638 for the first rescue (it creates the box), 235,385 for the next. At 0.05 gwei and 471 USD per BNB that is about 1.6 cents and 0.6 cents.

Not covered yet: loans in BNB (`vBNB` repays in native coin), Venus e-mode pools, several markets in one rescue.
