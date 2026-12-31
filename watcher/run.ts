import process from "node:process";
import { WAD } from "./health.ts";
import { timing } from "./replay.ts";
import { simulateCold, simulateWarm } from "./simulation.ts";

function usdt(atomic: string) {
  const cents = (BigInt(atomic) * 100n + WAD / 2n) / WAD;
  return (cents / 100n).toString() + "." + (cents % 100n).toString().padStart(2, "0");
}

if (process.argv.includes("--vector")) {
  // For the Solidity test: a harder case than the watcher's own, ordered at 1.10 and settled 35 seconds later.
  console.log(JSON.stringify((await simulateWarm(35, "1.1")).vector, null, 2));
} else {
  console.log("OFFLINE SIMULATION | 4–5 Dec 2026 BNBUSDT first touches | mock wallet, bridge and settlement");
  for (const h of ["1.03", "1.05", "1.08", "1.1", "1.15", "1.2"] as const) {
    const result = timing(h);
    console.log(
      "HF",
      Number(h).toFixed(2),
      "|",
      result.cases,
      "cases | shortest warning",
      result.worst.lead,
      "s",
    );
  }
  const runs = [
    ["Prefunded USDT", await simulateWarm(60)],
    ["Direct ZEC", await simulateCold()],
  ] as const;
  for (const [route, r] of runs) {
    console.log(route, "|", r.triggerUTC, "to", r.unassistedThresholdUTC);
    console.log(
      r.warningSeconds,
      "s warning -",
      r.settlementSeconds,
      "s assumed payout =",
      r.marginSeconds,
      "s left",
    );
    console.log("Mock USDT repaid", usdt(r.vector.payout), "| debt remaining", usdt(r.vector.remaining));
  }
  console.log(
    "Both payout times are assumed. The live ones are in web/evidence. Past prices cannot guarantee a rescue.",
  );
}
