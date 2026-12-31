// The arithmetic behind the page. No DOM, no network, no wallet.
// web/test/model.test.mjs checks it against the watcher's fixtures and the figures the Foundry tests assert.
(() => {
  const WAD = 10n ** 18n;
  const rule = globalThis.NightkeelRule; // from the watcher, see rule.js
  if (!rule) throw Error("rule.js has to be loaded before model.js");
  const usd = (n) => BigInt(n) * WAD;

  // To the cent, and without cents when there are none.
  function money(wei) {
    const cents = (wei * 100n + WAD / 2n) / WAD;
    const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+$)/g, ",");
    return "$" + whole + (cents % 100n === 0n ? "" : "." + (cents % 100n).toString().padStart(2, "0"));
  }

  // --- Recorded prices ---

  // One character per second holds the change in cents, "~" and two digits hold a change above 44 cents.
  function decodeLows({ firstLowCents, seconds, rows }) {
    const lows = new Uint16Array(seconds);
    const text = rows.join("");
    const digit = (i) => {
      const code = text.charCodeAt(i);
      return code < 92 ? code - 35 : code - 36;
    };
    let cents = lows[0] = firstLowCents;
    let at = 1;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "~") {
        cents += digit(i + 1) * 89 + digit(i + 2) - 3960;
        i += 2;
      } else {
        cents += digit(i) - 44;
      }
      lows[at++] = cents;
    }
    if (at !== seconds) throw Error("Price series is incomplete");
    return lows;
  }

  // The first second at which each new lowest price was reached. Enough for every first touch.
  function recordLows(lows) {
    const records = [];
    let lowest = Infinity;
    for (let second = 0; second < lows.length; second++) {
      if (lows[second] < lowest) {
        lowest = lows[second];
        records.push([second, lowest / 100]);
      }
    }
    return records;
  }

  // --- Warning times, on the same grid as watcher/replay.ts and tools/leadtime.py ---

  // One case per possible liquidation price, 0.05% apart, for a loan that was above the trigger at the start.
  function warnings(records, firstClose, trigger) {
    const touch = (price) => records.find(([, low]) => low <= price)[0];
    const cases = [];
    for (let price = records.at(-1)[1]; price * trigger <= firstClose; price *= 1.0005) {
      const triggered = touch(price * trigger);
      const liquidated = touch(price);
      cases.push({ price, triggered, liquidated, lead: liquidated - triggered });
    }
    return cases;
  }

  function summary(cases) {
    const leads = cases.map((c) => c.lead).sort((a, b) => a - b);
    const at = (q) => leads[Math.floor(q * (leads.length - 1))];
    return {
      cases: leads.length,
      shortest: leads[0],
      tenth: at(0.1),
      median: at(0.5),
      worst: cases.find((c) => c.lead === leads[0]),
      late: (seconds) => leads.filter((lead) => lead < seconds).length,
      // A debt that falls in the very second of the threshold falls too late.
      missed: (seconds) => leads.filter((lead) => lead <= seconds).length,
    };
  }

  // --- The loan. Health is weighted collateral divided by debt, 1 is the liquidation threshold ---

  // A $1,000 loan that reaches the threshold at `liquidationPrice`.
  function weightedAt(price, liquidationPrice) {
    return usd(1000) * BigInt(Math.round(price * 1e8)) / BigInt(Math.round(liquidationPrice * 1e8));
  }

  // Repay down to the target health after another 5.6% fall, and never more than the reserve less 1% headroom. The same
  // arithmetic as sizeRescue() in watcher/health.ts.
  function sizeRescue(weighted, debt, reserve) {
    const available = reserve * 100n / 101n;
    const targetDebt = weighted * 9440n / BigInt(rule.target * 100);
    if (targetDebt >= debt) return 0n;
    return available < debt - targetDebt ? available : debt - targetDebt;
  }

  // What one payout does to one loan of the replay. `reserve` is in USDT.
  function rescueOf(loan, lows, reserve) {
    const debt = usd(1000);
    const weighted = weightedAt(lows[loan.triggered] / 100, loan.price);
    const payout = sizeRescue(weighted, debt, reserve);
    const remaining = debt - payout;
    return { payout, remaining, newPrice: loan.price * Number(remaining) / Number(debt) };
  }

  // --- The simulator. The same rules as spike/src/RescueBox.sol on the loan of its test fixture ---

  // $1,000 of debt, 3.125 BNB at $500 counted at 80%.
  const openLoan = () => ({ debt: usd(1000), fallBps: 0, box: 0n, borrower: 0n });
  const weightedOf = (loan) => usd(1250) * BigInt(10_000 - loan.fallBps) / 10_000n;

  function account(loan) {
    const weighted = weightedOf(loan);
    return {
      weighted,
      liquidity: weighted > loan.debt ? weighted - loan.debt : 0n,
      shortfall: loan.debt > weighted ? loan.debt - weighted : 0n,
      health: loan.debt === 0n ? Infinity : Number(weighted) / Number(loan.debt),
    };
  }

  // The fall, in basis points, at which a loan with this much debt reaches the threshold.
  const breakingFall = (debt) => 10_000 - Number(debt * 10_000n / usd(1250));

  // rescue(): best effort. Repays what it can and sends any rest to the borrower. The caller gets nothing.
  function rescue(loan) {
    const repaid = loan.box < loan.debt ? loan.box : loan.debt;
    const returned = loan.box - repaid;
    return {
      loan: { ...loan, debt: loan.debt - repaid, box: 0n, borrower: loan.borrower + returned },
      repaid,
      returned,
    };
  }

  // rescueChecked(): the same, or nothing at all when the loan would still be short.
  function rescueChecked(loan, minRepaid, minLiquidity) {
    const done = rescue(loan);
    if (done.repaid === 0n || done.repaid < minRepaid) {
      return { loan, reverted: { error: "BelowMinimum", repaid: done.repaid } };
    }
    const { liquidity, shortfall } = account(done.loan);
    if (shortfall !== 0n || liquidity < minLiquidity) {
      return { loan, reverted: { error: "LiquidityCheckFailed", liquidity, shortfall } };
    }
    return done;
  }

  // reclaim(): only the borrower, whatever Venus says.
  function reclaim(loan, caller) {
    if (caller !== "borrower") return { loan, reverted: { error: "OnlyBorrower" } };
    return { loan: { ...loan, box: 0n, borrower: loan.borrower + loan.box }, returned: loan.box };
  }

  // The same loan under a slow fall, with a reserve of this size. Each time health touches the watcher's threshold it pays
  // by its rule, and the payment is in the debt before the price falls on. A payment below 1% of the debt is not made.
  // Without a last `fallBps` the fall goes on until the reserve is used up. web/test/model.test.mjs runs the watcher on it.
  function follow(reserve, fallBps = 10_000) {
    let { debt } = openLoan();
    let left = reserve;
    const end = weightedOf({ fallBps });
    const payments = [];
    for (;;) {
      const weighted = debt * BigInt(rule.pay) / 100n;
      if (weighted < end || left * 100n / 101n * 100n < debt) break;
      const due = sizeRescue(weighted, debt, usd(1_000_000)); // what the rule asks for, whatever is there
      const amount = sizeRescue(weighted, debt, left);
      debt -= amount;
      left -= amount;
      payments.push({ weighted, due, amount, debt, left });
    }
    return { reserve, payments, debt, left, ...account({ ...openLoan(), debt, fallBps }) };
  }
  // How far the price has fallen, in basis points, when the counted collateral is worth this much.
  const fallOf = (weighted) => Number(usd(1250) - weighted) * 10_000 / Number(usd(1250));

  // What the pages show: one loan on the first screen, and two reserves that make the same first payment and part later.
  const STORY = { reserve: usd(200), fall: 3000 };
  const PAIR = { reserves: [usd(200), usd(400)], fall: 3800 };

  globalThis.NightkeelModel = Object.freeze({
    WAD,
    usd,
    money,
    decodeLows,
    recordLows,
    warnings,
    summary,
    weightedAt,
    sizeRescue,
    rescueOf,
    openLoan,
    weightedOf,
    account,
    breakingFall,
    rescue,
    rescueChecked,
    reclaim,
    follow,
    fallOf,
    STORY,
    PAIR,
  });
})();
