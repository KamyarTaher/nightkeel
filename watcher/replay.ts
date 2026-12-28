import data from "./fixtures/bnbusdt.json" with { type: "json" };
import saved from "./fixtures/leadtime.json" with { type: "json" };
import { WAD } from "./health.ts";

export const historyStart = data.start * 1000;
const lows = data.recordLows;
if (
  data.seconds !== saved.seconds || lows.length === 0 || lows[0][0] !== 0 || lows.at(-1)?.[1] !== saved.low ||
  lows.some(([s, p], i) =>
    !Number.isInteger(s) || s >= data.seconds || p <= 0 ||
    (i > 0 && (s <= lows[i - 1][0] || p >= lows[i - 1][1]))
  )
) throw Error("Bad first-touch series");

// Iterate observations forward. These are record lows, not every trade or BNB block.
export function* observations(liquidationPrice: number) {
  for (const [at, price] of lows) yield snapshot(at, price, liquidationPrice);
}

export function firstTouch(price: number) {
  if (!Number.isFinite(price)) throw Error("Price outside sample");
  const hit = lows.find((low) => low[1] <= price);
  if (!hit) throw Error("Price outside sample");
  return hit[0];
}

export function lowThrough(second: number) {
  const hit = lows.findLast(([s]) => s <= second);
  if (!hit || second >= data.seconds) throw Error("Time outside sample");
  return hit[1];
}

// Mirror tools/leadtime.py's 5 bp grid. Floating point is used only for the historical price sweep.
export function timing(trigger: keyof typeof saved.lead) {
  const cases: { liquidationPrice: number; touch: number; liquidation: number; lead: number }[] = [];
  for (let p = lows[lows.length - 1][1]; p * Number(trigger) <= data.firstClose; p *= 1.0005) {
    const touch = firstTouch(p * Number(trigger));
    const liquidation = firstTouch(p);
    cases.push({ liquidationPrice: p, touch, liquidation, lead: liquidation - touch });
  }
  cases.sort((a, b) => a.lead - b.lead); // stable, so equal leads stay in price order
  const expected = saved.lead[trigger];
  const quantile = (q: number) => cases[Math.floor(q * (cases.length - 1))].lead;
  if (
    cases.length !== expected.cases || cases[0].lead !== expected.min_s ||
    quantile(0.1) !== expected.p10_s || quantile(0.5) !== expected.median_s ||
    Object.entries(expected.pct_under).some(([seconds, percent]) =>
      Math.round(cases.filter((c) => c.lead < Number(seconds)).length * 1000 / cases.length) / 10 !== percent
    )
  ) {
    throw Error("Historical timing diverged for " + trigger);
  }
  return { cases: cases.length, worst: cases[0] };
}

export const initialDebt = 1000n * WAD;
export function snapshot(at: number, price: number, liquidationPrice: number) {
  if (
    !Number.isSafeInteger(at) || at < 0 || !Number.isFinite(price) || !Number.isFinite(liquidationPrice) ||
    price <= 0 || liquidationPrice <= 0
  ) throw Error("Invalid replay snapshot");
  const weighted = initialDebt * BigInt(Math.round(price * 1e8)) / BigInt(Math.round(liquidationPrice * 1e8));
  return { observedAt: historyStart + at * 1000, block: at, debt: initialDebt, weighted };
}
