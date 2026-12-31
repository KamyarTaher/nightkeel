// The ten claims, for the judges' page and for the README. Each one names the file that shows it, the command that checks it,
// and how much of the claim that command covers. web/test/claims.test.mjs fails if there are more than ten, or if a file or
// a command is missing. Fewer and literally true is better than more.

// `level` says how much of the last live run is proven: undefined without a run, or one of the levels in numbers.mjs.
export function claims(level) {
  const record = "node tools/rescue-record.mjs check";
  const origin = {
    repaid:
      "The live repayment was paid through NEAR's bridge. That the money came from a confidential balance is not proven: {{missing}} is missing",
    matched:
      "The money for the live repayment came from a confidential NEAR Intents balance. NEAR's signed log holds a payout with the same box, amount and reference, and names no transaction",
    signed:
      "The money for the live repayment came from a confidential NEAR Intents balance. NEAR's signed log says so for this very transaction, and names no account",
  };
  return [
    {
      group: "originality",
      ...(level
        ? {
          claim: origin[level],
          state: level === "repaid" ? "{Not proven}" : "{{state}}",
          file: "web/evidence/near.js",
          command: record,
          covers: "NEAR's receipt, both nodes and Venus",
        }
        : {
          claim:
            "The watcher's order asks NEAR for a confidential payout, signed the way NEAR documents it. So far the order has met stand-ins only",
          state: "{Simulated}",
          file: "watcher/near.ts",
          command: "node --test watcher/test/near.test.ts",
          covers: "the request, not NEAR's answer",
        }),
    },
    {
      group: "originality",
      claim:
        "After the same public deposit and the same first payment, one loan can survive the next fall and another cannot, if one reserve held {{before}} more from before. Without that assumption the trail gives the reserve away",
      state: "{Modeled}",
      file: "web/model.js",
      command: "node --test web/test/model.test.mjs",
      covers: "the model, against the watcher's own decisions",
    },
    {
      group: "originality",
      claim:
        "USDT in the rescue box can reach only this loan or its borrower. Whoever triggers the repayment gets no fee",
      state: "Tested",
      file: "spike/src/RescueBox.sol",
      command: "bash verify.sh",
      covers: "the contracts on fixtures",
    },
    {
      group: "applicability",
      claim:
        "On 4 and 5 December 2026, {{borrowers}} borrowers on Venus lost {{floor}} or more each in liquidations, {{lost}} together",
      state: "Counted",
      file: "web/recount.mjs",
      command: "node web/recount.mjs",
      covers: "both figures, from Venus's API",
    },
    {
      group: "applicability",
      claim:
        "In our model of {{modeled}} of these loans, a reserve of 5, 10, 15 or 20% of the debt covers the largest shortfall of {{all5}}, {{all10}}, {{all15}} or {{all20}}. {{usdtOnly}} of them owed USDT only",
      state: "{Modeled}",
      file: "web/model-loans.mjs",
      command: "node web/model-loans.mjs",
      covers: "the whole model, built again from public sources in one to two minutes",
    },
    {
      group: "applicability",
      claim:
        "The order goes out at health {{pay}}. On the night of 4 December, NEAR's bridge on BNB Chain made no payout in USDT or USDC for {{gap}}",
      state: "Counted",
      file: "watcher/health.ts",
      command: "node web/recount.mjs",
      covers: "the gap, not the choice of {{pay}}",
    },
    {
      group: "readiness",
      ...(level
        ? {
          claim:
            "Nightkeel repaid part of a real loan on Venus: {{repaid}} on {{day}}. It was a drill on a healthy loan of our own, with a raised trigger",
          state: "Live",
          covers: "both nodes and Venus's own event",
        }
        : {
          claim: "No live run has taken place yet, and the record of them is empty",
          state: "{Not yet}",
          covers: "that the record is empty",
        }),
      file: "web/evidence/rescues.js",
      command: record,
    },
    {
      group: "readiness",
      claim:
        "Before its first start the watcher checks the contract, the loan, NEAR's rules for the account and a dry payout. If one of them fails, it orders nothing",
      state: "Tested, with stand-ins",
      file: "watcher/live.ts",
      command: "node --test watcher/test/live.test.ts",
      covers: "each refusal, offline",
    },
    {
      group: "readiness",
      claim:
        "Interrupted at each write and at each request in our tests, the watcher still orders one payout and makes one repayment",
      state: "Tested, with stand-ins",
      file: "watcher/test/resume.test.ts",
      command: "node --test watcher/test/resume.test.ts",
      covers: "these interruptions, offline",
    },
    {
      group: "readiness",
      claim:
        "If Venus pauses repayments, the borrower can take the money out of the box, as long as nobody has repaid the loan with it",
      state: "Tested on a copy of BNB Chain",
      file: "spike/test/RescueFork.t.sol",
      command: "bash verify.sh --fork",
      covers: "the contracts on the real Venus, read-only",
    },
  ];
}
