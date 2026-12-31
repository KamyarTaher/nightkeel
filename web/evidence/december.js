// What the crash of 4 and 5 December 2026 did to borrowers on Venus. Counts and sums in a few broad groups, and no line for
// a single loan. december-2026.txt says where each figure comes from, what it assumes, and what a command counts again.
globalThis.NightkeelDecember = Object.freeze({
  // Liquidations on the Venus Core Pool within these hours. `node web/recount.mjs` counts them again.
  from: "2026-12-04T12:00:00Z",
  hours: 30,
  floor: 1000, // USD lost in liquidations, at least
  borrowers: 114,
  lost: 1_290_000, // USD, all of them together, rounded down to 10,000
  // How many of them had no recorded repayment and no recorded supply in the hours before their first liquidation.
  // `node web/activity.mjs` counts them again.
  quiet: { hours: 6, borrowers: 90 },
  // Accounts with 10,000 USD or more repaid in these 30 hours and before any liquidation, and how many of them lost 100 USD
  // or more all the same. It says nothing about who repaid, or why.
  repaid: { borrowers: 139, lost: 5 },
  // Our model of these loans, as far as it comes within 3% of the limit at their first liquidation. By the reserve that
  // covers the largest shortfall of a loan, up to this percent of its debt at noon. `usdt` counts the loans among them that
  // owed USDT and nothing else. Only these can be handled by Nightkeel today. `node web/model-loans.mjs` builds all of it again.
  bands: [
    { upTo: 5, all: 10, usdt: 4 },
    { upTo: 10, all: 29, usdt: 12 },
    { upTo: 15, all: 34, usdt: 14 },
    { upTo: 20, all: 26, usdt: 16 },
  ],
  usdtLost: 600_000, // USD, lost by those that owed USDT and nothing else, rounded down to 10,000
  // The largest gap in these hours between two payouts in USDT or USDC from NEAR's bridge on BNB Chain, and their blocks.
  gap: { from: "2026-12-04T23:19:56Z", to: "2026-12-04T23:30:18Z", blocks: [137465928, 137467307] },
  // The 20 modeled loans that stood above both thresholds at noon. By the health at which an order would go out: for how
  // many the bridge paid somebody in time, and the shortest warning in minutes, rounded down.
  warnings: { loans: 20, 110: { reached: 17, minutes: 2 }, 115: { reached: 20, minutes: 30 } },
});
