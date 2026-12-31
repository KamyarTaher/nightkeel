// The texts of the pages and the README that name a figure or depend on what is recorded. Words in {{double braces}} are
// figures from numbers.mjs. `before` is the version without a live run, `after` the one with at least one. What `after` may
// say about the origin of the money comes from numbers.mjs too: it depends on what the record proves, and not on the fact
// that there is a record. `node web/render.mjs` writes the right version into the files.
//
// The little markup: [label](address), [[file in the repository]], **strong**, `code`, and {magenta} for what is not real
// or not there.

const always = {
  // The first screen
  "start-loss":
    "On 4 and 5 December 2026, **{{borrowers}} borrowers** on Venus, a lending market on BNB Chain, lost {{floor}} or more each in liquidations. {{quiet}} of these accounts had no recorded repayment or top-up in the {{quietHours}} hours before.",
  "start-answer":
    "Nightkeel watches a loan while its owner is away. When the loan nears its limit, it orders a repayment from a confidential NEAR Intents balance. The repayment is public. The balance that is left is not.",
  "beat-1": "Price −{{firstFall}}",
  "beat-2": "Price −{{storyFall}}",
  "story-first":
    "A {{debt}} loan against bitcoin or BNB. If the price falls more than {{breaks}}, it runs aground and can be liquidated. Anyone can work that out.",

  // The real losses, and our model of them
  "losses-title": "{{borrowers}} borrowers lost {{lost}} in {{hours}} hours",
  "losses-lead":
    "That is the collateral that was taken from them, less the debt that was repaid for it. **In our model of these loans, a reserve of 20% of the debt covers the largest shortfall of all {{modeled}} that we could model. Only {{usdtOnly}} of them owed USDT and nothing else,** and only such a loan can be handled by Nightkeel today.",
  "losses-chart": "{{modeled}} real loans in our model, by the reserve they needed",
  "marks-all": "Covered, of all {{modeled}} loans",
  "marks-usdt": "Covered, of the {{usdtOnly}} that owe USDT only",
  "all-5": "{{all5}}",
  "all-10": "{{all10}}",
  "all-15": "{{all15}}",
  "all-20": "{{all20}}",
  "usdt-5": "{{usdt5}}",
  "usdt-10": "{{usdt10}}",
  "usdt-15": "{{usdt15}}",
  "usdt-20": "{{usdt20}}",
  "share-text":
    "A reserve of 10% of the debt covers the largest shortfall of {{all10}} of the {{modeled}} loans, and of {{usdt10}} of the {{usdtOnly}} that owe USDT only.",
  "losses-left":
    "It shows what a reserve could have covered. It does not show that anybody would have been saved. {{leftOut}} of the {{borrowers}} loans are left out: there the model is more than 3% off at the first liquidation.",
  "losses-awake":
    "In the {{quietHours}} hours before their first liquidation, {{quiet}} of the {{borrowers}} accounts had no recorded repayment or top-up. During the {{hours}} hours, {{repaidBy}} accounts had 10,000 USD or more repaid before any liquidation, and {{repaidLost}} of these still lost 100 USD or more. That does not show who acted, or why.",
  "losses-hide":
    "This is our judgment and not research: it matters to teams and large borrowers, and changes little for a small loan. NEAR writes that [“large positions get copied or targeted for liquidation”](https://www.near.org/blog/announcing-general-availability-of-confidential-intents). We have no evidence of that on Venus.",
  "limit-debts":
    "The loan may owe USDT and nothing else. {{usdtOnly}} of the {{modeled}} loans in the chart did. They lost {{usdtLost}} together.",
  "count-check":
    "Three commands build these figures again from public sources, without a key: `node web/recount.mjs` the losses and the gap below, `node web/model-loans.mjs` the model, and `node web/activity.mjs` the {{quiet}} accounts without a repayment or top-up. The {{repaidBy}} with a repayment are our own count from Venus's event logs. [Where every figure comes from](evidence/december-2026.txt)",

  // How it works
  "how-watch":
    "A program that you run reads the loan from two BNB Chain nodes. It orders at health {{pay}}. Below 1.00 a loan can be liquidated.",

  // Can you tell what is left? The model
  "game-lead":
    "Yesterday {{smallReserve}} went into the reserve of this loan, for everyone to see. Today the price is down {{firstFall}}, and the reserve has just paid.",
  "game-deposit": "{{smallReserve}}, yesterday",
  "game-before": "{{debt}}",
  "game-paid": "{{firstPayment}}",
  "game-after": "{{firstDebt}}",
  "game-collateral": "{{firstCollateral}}",
  "game-hint":
    "The deposit less the payment is {{smallLeft}}. That is all that is left, unless something was in the reserve before.",
  "game-question": "The price is now down {{fall}}. Does the loan survive?",
  "game-fit":
    "Two reserves fit what you saw: the same deposit, and the same payment to the last unit. One of them already held another {{before}}, which had come in by a confidential transfer inside NEAR Intents.",
  "game-small":
    "**The deposit was all.** It pays {{secondPayment}} more. About {{secondRest}} remains, too little for another payment. The loan ends {{smallShort}} short and can be liquidated.",
  "game-large":
    "**Another {{before}} was there before.** It pays {{laterPayments}} more and has {{largeRest}} left. The loan ends with {{largeRoom}} of room.",
  "game-more":
    "Then you cannot tell. The loan breaks at a fall of about {{smallBreaks}} or {{largeBreaks}}, and this payment does not say which.",
  "game-all":
    "Then you can tell. {{smallReserve}} went in and {{firstPayment}} came out, so at most {{smallLeft}} is left, and the loan breaks at a fall of about {{smallBreaks}}. The confidential balance has not helped.",
  "game-end":
    "The second payment says more. The published rule asks for {{secondDue}}. A payment of {{secondPayment}} says that the reserve could not pay more.",
  "game-left-more": "Not published",
  "game-left-all": "At most {{smallLeft}}",
  "game-left-public-more": "{{smallLeft}} or {{largeLeft}}, one look at the wallet",
  "game-left-public-all": "{{smallLeft}}, one look at the wallet",
  "game-breaks-more": "At a fall of about {{smallBreaks}} or {{largeBreaks}}. The payment does not say which",
  "game-breaks-all": "At a fall of about {{smallBreaks}}. Anyone can work it out",
  "game-breaks-public-more":
    "At a fall of about {{smallBreaks}} or {{largeBreaks}}. Anyone can work out which",
  "game-breaks-public-all": "At a fall of about {{smallBreaks}}. Anyone can work it out",
  "game-rule":
    "By the rule of [[watcher/health.ts]]: at health {{pay}}, pay what brings the loan to {{target}} after a further fall of 5.6%, and at most the reserve divided by 1.01. No payment below 1% of the debt. No fees, no interest, and each payment settles before the price falls on. In units of 0.000000000000000001 USD.",

  // Time
  "time-title": "Why the order goes out at health {{pay}}",
  "time-gap":
    "On the night of the crash, NEAR's bridge on BNB Chain made no payout in USDT or USDC for {{gap}}, from {{gapFrom}} to {{gapTo}} UTC. That was the largest gap between two such payouts in our sample of 30 hours. It is public chain data. It does not say why, and it is no judgment of the service.",
  "time-early":
    "An order has to leave early enough to wait out such a gap. **For the same {{warned}} real loans, we saw a payout of the bridge before the liquidation in {{earlyReached}} cases for orders at 1.10, and in {{payReached}} for orders at {{pay}}. None of these payouts was ours.** That speaks for an earlier order. It does not prove the best one.",
  "time-chart": "The gap, and the shortest warning of these {{warned}} loans",
  "replay-lead":
    "Recorded BNB prices of 4 and 5 December, and {modeled loans} of $1,000 with $200 set aside: one for each liquidation price on the way down, 0.05% apart. In a gap of ten minutes, orders at 1.10 come too late for {{modelEarly}}, and orders at {{pay}} for {{modelNow}}.",

  // For judges
  "judge-first":
    "[Open the first screen](index.html) and select “Price −{{firstFall}}”. You see a public loan, one payment, and what the public does not see.",
  "judge-second":
    "[Move the reserve under the {{modeled}} loans.](index.html#fleet-title) You see how many shortfalls it covers in our model, and for how many of these loans Nightkeel could work today.",
  "tests-recorded":
    "[The recorded run of {{testedDay}}](evidence/{{testedFile}}), with the real Venus on a read-only copy of BNB Chain.",
  "ready-debts":
    "The watcher handles a loan only if USDT is its one debt. Of the {{modeled}} loans in the chart, {{usdtOnly}} were like that.",

  // The README. These have the place README.md#name, between two comments
  "readme-loss":
    "On 4 and 5 December 2026, **{{borrowers}} borrowers on Venus lost {{floor}} or more each in liquidations, {{lost}} together.** {{quiet}} of these accounts had no recorded repayment or top-up in the {{quietHours}} hours before. In our model of these loans, a reserve of 20% of the debt covers the largest shortfall of all {{modeled}} that we could model. Only {{usdtOnly}} of them owed USDT and nothing else, and only such a loan can be handled by Nightkeel today.",
  "readme-select": "“Price −{{firstFall}}”",
  "readme-story": "The reserve pays {{firstPayment}} of a {{debt}} loan, and the boat rises",
  "readme-fleet":
    "With 10% of the debt, the model covers {{all10}} of {{modeled}} loans, and {{usdt10}} of the {{usdtOnly}} that owe USDT only. With 20%, all of them",
  "readme-game":
    "Two reserves fit the same public deposit and the same payment. One loan survives the next fall, the other does not. Then assume that the deposit was all, and you can tell",
  "readme-recount":
    "The {{borrowers}} borrowers, the {{lost}} and a gap of {{gap}} between two payouts of NEAR's bridge, counted again from public data",
  "readme-model":
    "Our model of the real loans, built again from Venus's API and from what BNB Chain held at noon that day",
  "readme-activity":
    "The {{quiet}} accounts without a repayment or top-up in the {{quietHours}} hours before, counted again from what BNB Chain held every five minutes",
  "readme-watch":
    "A program that you run reads the loan from two BNB Chain nodes. It orders at health {{pay}}. Below 1.00 a loan can be liquidated.",
};

// Version 1: no live run is recorded.
const before = {
  banner:
    "No live run yet. NEAR Intents and the payouts on this page are simulated, and the loans in the drawings are models.",
  "proof-text":
    "**No live run yet.** This place stays empty until Nightkeel has repaid part of a real loan and we have checked the record of it.",
  "proof-note": "",
  "proof-state": "",
  "proof-repaid": "Not yet",
  "proof-health": "Not yet",
  "proof-time": "Not measured",
  "proof-links": "None",
  "proof-check": "",
  "tag-aside": "{Simulated}",
  "tag-watch": "Tested offline",
  "tag-pay": "{Simulated}",
  "tag-repay": "Tested on a copy of BNB Chain",
  "way-nightkeel":
    "{Simulated so far.} It depends on a NEAR service that is still experimental, and on a machine of yours that stays on",
  "trail-lead":
    "A rescue leaves four public traces. Our own run will stand beside them. **Both wallets, the borrower's and the reserve's, get their money from one wallet of ours, so anyone can link them.** The dashed places stay empty until the run.",
  "trail-filled": "{Empty until the run}",
  "trail-paid": "{Empty until the run}",
  "trail-lower": "{Empty until the run}",
  "trail-home": "{Empty until the run}",
  "trail-funding": "",
  "trail-recovery": "",
  "trail-left-1": "{Empty until the run}",
  "trail-left-2": "{Empty until the run}",
  "trail-left-3": "{Empty until the run}",
  "trail-left-4": "{Empty until the run}",
  "replay-pace": "The 60 seconds that a rescue takes here are {assumed}.",
  "trail-public":
    "Had a public wallet paid instead, one look at it would show the exact rest after every step.",
  "trail-end":
    "If one deposit is all there ever was, this trail gives the reserve away. Our own run will be like that: one deposit, one payment, and the rest back to where it came from. The trail fails only if part of the reserve came earlier or from elsewhere, by a confidential transfer inside NEAR Intents. That is the model below.",
  "real-live": "Nothing yet. Nightkeel has ordered no payout and repaid no loan.",
  "real-simulated": "NEAR Intents, and every payout.",
  "limit-live": "No live run has taken place, and the contracts are not audited.",
  "limit-cap":
    "In the first live run it may order one payment, and NEAR lets at most {{cap}} a day through. A loan of 10,000 USD would need about {{capNeed}} at the first payment.",
  "judge-lead":
    "No live run has taken place yet. The claims about it say so. The rest can be checked today, without a key.",
  "check-text": "No live run is recorded, so there is nothing to check yet.",
  "check-result": "No live rescue is recorded, so there is nothing to check.",
  "ready-title": "Built and tested, not yet run live",
  "ready-live": "Nightkeel has repaid nothing on BNB Chain yet.",
  "ready-source": "",
  "ready-tried": "",
  "ready-learned": "",
  "sees-status":
    "NEAR's documentation says that 1Click's public status can tie a deposit address to the account it filled. We have not measured it.",
  "readme-proof":
    "**No live run yet.** NEAR Intents is simulated, Nightkeel has repaid nothing on BNB Chain, and the contracts are not audited.",
  "readme-check": "“No live rescue is recorded, so there is nothing to check”",
  "readme-limit": "No live run has taken place, and the contracts are not audited.",
  "readme-debts":
    "The watcher handles a loan only if USDT is its one debt. In the first live run it may order one payment, and NEAR lets at most {{cap}} a day through.",
  "readme-own": "",
};

// Version 2: at least one live run is recorded.
const after = {
  banner: "{{runs}} on BNB Chain, on a loan of our own.{{alert}} The loans in the drawings are models.",
  "proof-text": "**On {{day}}, Nightkeel repaid part of a real loan of ours on Venus, {{from}}.**{{last}}",
  "proof-note": "{{note}}",
  "proof-state": "{{proven}}",
  "proof-repaid": "{{repaid}}",
  "proof-health": "{{health}}",
  "proof-time": "{{time}}",
  "proof-links": "[Payout]({{payout}}) [Repayment]({{rescue}})",
  "proof-check": "[Check it in your browser](judges.html#check)",
  "tag-aside": "{{state}}",
  "tag-watch": "Live, in a drill",
  "tag-pay": "{{state}}",
  "tag-repay": "Live",
  "way-nightkeel":
    "Only in our own drill so far, on a healthy loan. It depends on a NEAR service that is still experimental, and on a machine of yours that stays on",
  "trail-lead":
    "A rescue leaves four public traces. Beside them stands our own run of {{day}}. **Both wallets, the borrower's and the reserve's, got their money from one wallet of ours, so anyone can link them.**",
  "trail-filled": "{{filled}}",
  "trail-paid": "{{paid}}",
  "trail-lower": "{{lower}}{{change}}",
  "trail-home": "{{home}}",
  "trail-funding": "{{funding}}",
  "trail-recovery": "{{recovery}}",
  "trail-left-1": "{{left1}}",
  "trail-left-2": "{{left2}}",
  "trail-left-3": "Nothing new",
  "trail-left-4": "{{left4}}",
  "replay-pace": "{{pace}}",
  "trail-public":
    "Had a public wallet paid instead, one look at it would show the exact rest after every step. {{publicLeft}}",
  "trail-end":
    "If the deposits that everyone sees are all there ever were, this trail gives the reserve away. **Our own run is like that.** The trail fails only if part of the reserve came earlier or from elsewhere, by a confidential transfer inside NEAR Intents. That is the model below.",
  "real-live":
    "{{runs}} of a loan of our own on Venus: [payout]({{payout}}), [repayment]({{rescue}}), {{contract}}. {{proven}}",
  "real-simulated": "Every payout in the drawings and in the simulator.",
  "limit-live": "{{were}} The contracts are not audited.",
  "limit-cap":
    "It orders as many payments as its owner has allowed: one in the first live run. NEAR let at most {{cap}} a day through. A loan of 10,000 USD would need about {{capNeed}} at the first payment.",
  "judge-lead":
    "The live repayment can be checked in this browser or with one command, without a key. {{proven}}",
  "check-text":
    "This asks two public BNB Chain nodes about both transactions, looks for NEAR's signed receipt, and compares all of it with our record. A part that is missing is shown as missing.",
  "check-result": "{{checked}}",
  "ready-title": "Built, tested and run live in a drill",
  "ready-live": "{{were}}",
  "ready-source": "{{sourced}}",
  "ready-tried": "{{tried}}",
  "ready-learned": "**What the live service taught us:** {{learned}}",
  "sees-status":
    "NEAR's documentation says that 1Click's public status can tie a deposit address to the account it filled. {{status}}",
  "readme-proof":
    "**On {{day}}, Nightkeel repaid {{repaid}} of a real loan of ours on Venus, {{from}}:** [payout]({{payout}}), [repayment]({{rescue}}). {{note}}{{change}} The standard rule orders at health {{pay}}. {{proven}} {{timed}} The contracts are not audited.",
  "readme-check": "{{answers}}, from two BNB Chain nodes, Venus's own event and NEAR's signed log",
  "readme-limit": "{{were}} The contracts are not audited.",
  "readme-debts":
    "The watcher handles a loan only if USDT is its one debt. It orders as many payments as its owner has allowed: one in the first live run. NEAR let at most {{cap}} a day through.",
  "readme-own":
    " **In our own run every deposit is known, so the trail gives the reserve away:** {{leftNow}}.",
};

export { after, always, before };

// The words with their figures in them. A figure that nobody knows stops everything.
export const fill = (text, figures) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (figures[name] === undefined) throw Error(`There is no figure for {{${name}}}`);
    return String(figures[name]);
  });

const LINK = /\[([^\]]+)\]\((https:\/\/[^)\s]+|#[\w-]+|[\w./-]+(?:#[\w-]+)?)\)/g;
const escape = (text) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// For the pages. site.js turns data-repo into a link once it knows where the repository is.
export const html = (text) =>
  escape(text)
    .replace(LINK, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[\[([^\]]+)\]\]/g, '<a data-repo="$1"><code>$1</code></a>')
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\{([^}]+)\}/g, '<span class="simulated">$1</span>');

// For the README, which lies one folder above the pages. Its texts hold no html, so a sign that starts one is only a sign.
export const markdown = (text) =>
  text
    .replace(/[<>|]/g, "\\$&")
    .replace(LINK, (_, label, to) => `[${label}](${to.startsWith("https:") ? to : "web/" + to})`)
    .replace(/\[\[([^\]]+)\]\]/g, "[$1]($1)")
    .replace(/\{([^}]+)\}/g, "$1");
