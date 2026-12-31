// Every figure that the pages, the README and the prepared texts may name, as text. Nothing is typed here that another file
// decides: the threshold and the cap come from the watcher, the loan of the drawings from model.js, the losses from
// evidence/december.js, and a live run from evidence/rescues.js and evidence/trail.js.
import "./rule.js";
import "./prices.js";
import "./model.js";
import "./reserve.js";
import "./evidence/december.js";
import { readdirSync } from "node:fs";
import { DRILL } from "../watcher/owner.ts";

const { NightkeelDecember: december, NightkeelModel: m, NightkeelReserve: reserve, NightkeelRule: rule } =
  globalThis;

const percent = (bps) => Number((bps / 100).toFixed(1)) + "%";
const whole = (value) => value.toLocaleString("en-US");
const million = (usd) => (usd / 1e6).toFixed(2) + " million USD";
const minutes = (seconds) => Math.floor(seconds / 60) + " minutes";
const clock = (time) => new Date(Math.round(Date.parse(time) / 60_000) * 60_000).toISOString().slice(11, 16);
const list = (items) =>
  items.length < 2 ? items.join("") : items.slice(0, -1).join(", ") + " and " + items.at(-1);
const words = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

// How many of the modeled loans a reserve of this percent of the debt covers: `all` of them, or those in `usdt` only.
export const covered = (share, group = "all") =>
  december.bands.filter(({ upTo }) => upTo <= share).reduce((sum, band) => sum + band[group], 0);

export function numbers() {
  const { gap, quiet, repaid, warnings } = december;
  const [modeled, usdtOnly] = [covered(100), covered(100, "usdt")];
  const [early, now] = [warnings[110], warnings[rule.pay]];
  if (!now) throw Error(`evidence/december.js says nothing about orders at health ${rule.pay / 100}`);
  const silence = (Date.parse(gap.to) - Date.parse(gap.from)) / 1000;
  const reached = (n) => n === warnings.loans ? "all " + n : String(n);

  const story = m.follow(m.STORY.reserve, m.STORY.fall);
  const alone = m.account({ ...m.openLoan(), fallBps: m.STORY.fall });
  const [small, large] = m.PAIR.reserves.map((r) => m.follow(r, m.PAIR.fall));
  const [first, second] = small.payments;

  // The newest transcript of the tests. Its name holds its day.
  const tested = readdirSync(new URL("evidence/", import.meta.url)).sort()
    .findLast((name) => /^verification-\d{4}-\d\d-\d\d\.txt$/.test(name));

  const prices = globalThis.NightkeelPrices;
  const lows = m.recordLows(m.decodeLows(prices));
  const replay = (trigger) => m.summary(m.warnings(lows, prices.firstClose, trigger / 100));
  const shares = [5, 10, 15, 20];

  return {
    // the watcher's rule, and the cap that NEAR gets for the drill
    pay: (rule.pay / 100).toFixed(2),
    target: (rule.target / 100).toFixed(2),
    cap: reserve.usdt(DRILL),
    capNeed: whole(Math.round(Number(first.amount * 10n / m.WAD))) + " USDT",
    // 4 and 5 December 2026
    borrowers: whole(december.borrowers),
    floor: whole(december.floor) + " USD",
    floorSpoken: whole(december.floor) + " dollars",
    lost: million(december.lost),
    hours: String(december.hours),
    quiet: whole(quiet.borrowers),
    quietHours: words[quiet.hours],
    repaidBy: whole(repaid.borrowers),
    repaidLost: words[repaid.lost],
    modeled: whole(modeled),
    leftOut: whole(december.borrowers - modeled),
    usdtOnly: whole(usdtOnly),
    usdtLost: million(december.usdtLost),
    ...Object.fromEntries(shares.flatMap((share) => [
      ["all" + share, whole(covered(share))],
      ["usdt" + share, whole(covered(share, "usdt"))],
    ])),
    gap: minutes(silence),
    gapFrom: clock(gap.from),
    gapTo: clock(gap.to),
    warned: whole(warnings.loans),
    earlyReached: reached(early.reached),
    payReached: reached(now.reached),
    earlyWarning: early.minutes + " minutes",
    payWarning: now.minutes + " minutes",
    testedFile: tested,
    testedDay: day(Date.parse(tested.slice(13, 23)) / 1000),
    // the loan of the first screen
    debt: m.money(m.openLoan().debt),
    breaks: percent(m.breakingFall(m.openLoan().debt)),
    storyReserve: m.money(story.reserve),
    storyFall: percent(m.STORY.fall),
    storyRoom: m.money(story.liquidity),
    storyShort: m.money(alone.shortfall),
    // one deposit and one first payment, two reserves
    firstFall: percent(m.fallOf(first.weighted)),
    firstCollateral: m.money(first.weighted),
    firstPayment: m.money(first.amount),
    firstDebt: m.money(first.debt),
    smallReserve: m.money(small.reserve),
    largeReserve: m.money(large.reserve),
    before: m.money(large.reserve - small.reserve),
    smallLeft: m.money(small.payments[0].left),
    largeLeft: m.money(large.payments[0].left),
    secondDue: m.money(second.due),
    secondPayment: m.money(second.amount),
    secondRest: m.money(second.left),
    laterPayments: list(large.payments.slice(1).map((p) => m.money(p.amount))),
    fall: percent(m.PAIR.fall),
    smallShort: m.money(small.shortfall),
    largeRoom: m.money(large.liquidity),
    largeRest: m.money(large.left),
    smallBreaks: percent(Math.round(m.breakingFall(m.follow(small.reserve).debt) / 100) * 100),
    largeBreaks: percent(Math.round(m.breakingFall(m.follow(large.reserve).debt) / 100) * 100),
    // the replay with modeled loans
    modelEarly: `${replay(110).missed(600)} of ${replay(110).cases}`,
    modelNow: `${replay(rule.pay).missed(600) || "none"} of ${replay(rule.pay).cases}`,
  };
}

const day = (unix) =>
  new Date(unix * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

const spokenDay = (unix) =>
  new Date(unix * 1000).toLocaleDateString("en-US", { day: "numeric", month: "long", timeZone: "UTC" });

// What may be said about a live run, by what its record proves. See evidence() in chain.js for the three levels. As long as
// anything is missing, no text may say more than that Venus was repaid.
const said = {
  repaid: {
    from: "with USDT from NEAR's bridge",
    state: "{Proof incomplete}",
    proven:
      "**Proven: the repayment. Missing: {{missing}}.** Until then, that the money was confidential is only our word.",
    alert: " Missing: {{missing}}.",
    gapNote: ". Its confidential origin is not proven yet",
    titleNote: " (proof not complete)",
    postFrom: "through NEAR's bridge",
    postNote: " Proof not complete.",
    spokenFrom: "through NEAR's bridge",
    spokenProof: "Still missing: {{missing}}. So the confidential origin is not proven yet",
  },
  matched: {
    from: "from a confidential NEAR Intents balance",
    state: "Live, matched",
    proven:
      "Venus, BNB Chain and NEAR's signed log agree. The log names no transaction. Box, amount and reference tie it to this one, which is circumstantial.",
    alert: "",
    gapNote: "",
    titleNote: ", from a confidential balance",
    postFrom: "from a confidential NEAR Intents balance",
    postNote: "",
    spokenFrom: "from a NEAR balance that is not published",
    spokenProof: "NEAR's own signed log holds a confidential payout with the same box, amount and reference",
  },
  signed: {
    from: "from a confidential NEAR Intents balance",
    state: "Live",
    proven: "Venus, BNB Chain and NEAR's signed log agree.",
    alert: "",
    gapNote: "",
    titleNote: ", from a confidential balance",
    postFrom: "from a confidential NEAR Intents balance",
    postNote: "",
    spokenFrom: "from a NEAR balance that is not published",
    spokenProof: "NEAR's own signed log says that this payout was confidential",
  },
};
export const LEVELS = Object.keys(said);

// What tools/rescue-record.mjs says about these entries when both nodes answer.
const command = (proofs) =>
  proofs.map(({ missing, at }, i) =>
    `Entry ${i + 1}: ` + (missing.length === 0 ? "complete" : "INCOMPLETE\n  OPEN  " +
      (at === undefined
        ? "NEAR's receipt is missing"
        : "without the watcher's decision, NEAR's reference proves nothing"))
  ).join("\n");

// The figures of the recorded runs. `proofs` says how much of each is proven, `observer` holds our own words on what the run
// gave away, `trail` the transfers at both ends of it, `source` the contracts whose source is verified in public, and `loans`
// the loan before and after each repayment. Where one of them is missing, the texts say so or say nothing.
export function figures(
  records,
  proofs,
  observer = {},
  trail = { wallet: "", transfers: [] },
  source = {},
  loans = {},
) {
  const { page, seconds, short, usdt } = reserve;
  const [last, proof] = [records.at(-1), proofs.at(-1)];
  const { payout, rescue } = last;
  const words = Object.fromEntries(
    Object.entries(said[proof.level]).map(([key, text]) => [
      key,
      text.replace("{{missing}}", proof.missing.join(" and ")),
    ]),
  );
  const { total } = seconds(last);
  // Health with two decimals, rounded down. A loan without debt has none.
  const { before, after } = loans[rescue.tx] ?? {};
  const health = (part) =>
    part.health === undefined ? "no debt" : (Math.floor(part.health / 10) / 100).toFixed(2);
  const pace = reserve.pace(records);
  const one = records.length === 1;
  // As long as the source is not verified there, no text says so, and the link leads to the plain address.
  const same = (name) => source[name]?.toLowerCase() === last[name];
  const verified = same("factory") && same("box");
  // The archive's pages know an address only in its mixed case, as it stands in evidence/source.js.
  const [sourceOfFactory, sourceOfBox] = [source.factory, source.box].map((address) =>
    "https://repo.sourcify.dev/56/" + address
  );
  return {
    ...words,
    // The post on X is about the first run, whatever came after it.
    firstRepaid: usdt(records[0].rescue.repaid),
    firstElapsed: seconds(records[0]).total === undefined
      ? ""
      : " in " + seconds(records[0]).total + " s from order to block",
    firstNote: records[0].note,
    firstDay: spokenDay(records[0].rescue.time),
    postFrom: said[proofs[0].level].postFrom,
    postNote: said[proofs[0].level].postNote,
    plain: words.proven.replaceAll("**", ""), // for the form, which knows no bold
    level: proof.level,
    missing: proof.missing.join(" and "),
    checked: command(proofs),
    answers: command(proofs).split("\n").filter((line) => line.startsWith("Entry")).map((line) => `“${line}”`)
      .join(", "),
    count: String(records.length),
    runs: one ? "One live repayment" : records.length + " live repayments",
    last: one ? "" : ` It is the last of ${records.length}.`,
    were: one
      ? "This small repayment on a loan of our own does not establish performance in a crash. " + last.note
      : `The ${records.length} live repayments were small and all on a loan of our own. The first drill used a raised trigger. Later runs have their own labels. These results do not establish performance in a crash.`,
    day: day(rescue.time),
    spokenDay: spokenDay(rescue.time),
    repaid: usdt(rescue.repaid),
    health: before ? `${health(before)} → ${health(after)}` : "Not recorded",
    change: before
      ? ` The debt fell from ${usdt(before.debt)} to ${
        usdt(after.debt)
      }, and the health of the loan rose from ${health(before)} to ${health(after)}.`
      : "",
    time: total === undefined ? "Not recorded" : total + " s",
    timed: total === undefined
      ? "We did not record the time of the order."
      : `From our order to the lower debt: ${total} s.`,
    spokenTime: total === undefined
      ? "The order was not timed."
      : `From order to lower debt, ${total} seconds.`,
    pace: pace.measured
      ? `The ${pace.seconds} seconds that a rescue takes here are our ${
        one ? "one" : "slowest"
      } run, plus 3 seconds between two looks at the loan, rounded up.`
      : `The ${pace.seconds} seconds that a rescue takes here are {assumed}.`,
    note: last.note,
    payout: page("tx", payout.tx),
    rescue: page("tx", rescue.tx),
    factory: page("address", last.factory),
    box: page("address", last.box),
    contract: verified
      ? `[contract](${page("address", last.factory)}) with [its verified source](${sourceOfFactory})`
      : `[contract](${page("address", last.factory)})`,
    sourced: verified
      ? `Sourcify calls the source of the [factory](${sourceOfFactory}) and of [our rescue box](${sourceOfBox}) an exact match with BNB Chain.`
      : "",
    sourcedPlain: verified ? `Verified source: ${sourceOfFactory} and ${sourceOfBox}` : "",
    ...steps(records, observer, trail, { page, short, usdt }, proof.level),
  };
}

// What an outsider can add up from the public ends of the run. `left` is the most that can be in the reserve if nobody ever
// put in anything else.
function steps(records, observer, { wallet, transfers }, { page, short, usdt }, level) {
  const sum = (items) => items.reduce((total, amount) => total + BigInt(amount), 0n);
  const start = records[0].payout.time;
  const way = (kind, from = 0, to = Infinity) =>
    transfers.filter((t) => t.way === kind && t.time >= from && t.time < to);
  // A link says what it leads to, as long as there are only a few of them.
  const links = (items) => {
    const few = items.length < 4;
    const name = (i) => [few ? "transaction" : "", items.length > 1 ? i + 1 : ""].join(" ").trim();
    return items.map(({ tx }, i) => `[${name(i)}](${page("tx", tx)})`).join(few ? ", " : " ");
  };
  // What NEAR's receipt adds to the trail. It is in our record, and NEAR publishes only its hash.
  const receipt = {
    repaid: "",
    matched: " NEAR's signed receipt fits it. It names no account, and no transaction.",
    signed: " NEAR's signed receipt names it, and no account.",
  }[level];
  const [filled, tried, home] = [way("in"), way("out", 0, start), way("out", start)];
  const paid = sum(records.map((r) => r.payout.amount));
  const left = sum(filled.map((t) => t.amount)) - sum(tried.map((t) => t.amount));
  const rest = left - paid;
  const again = rest < BigInt(records.at(-1).payout.amount)
    ? "Too little to pay the same once more."
    : "That ceiling alone does not establish whether another payment would fit.";
  const gone = "{Not written down yet}";
  const own = (text) => text || "{We have not written down yet what this showed.}";
  // A displayed upper bound has to round up, even when the transaction amounts round down.
  const unit = 10n ** 14n;
  const ceiling = (n) => usdt((n + unit - 1n) / unit * unit);
  const depositsKnown = filled.length > 0 && left >= 0n;
  const known = depositsKnown && rest >= 0n;
  const finalRest = rest - sum(home.map((t) => t.amount));
  // Later refills and repayments must not change the answer to the question in the film.
  const initial = sum(way("in", 0, start + 1).map((t) => t.amount)) -
    sum(tried.map((t) => t.amount)) - BigInt(records[0].payout.amount);
  const firstTrail = initial < 0n
    ? "We cannot reconstruct the initial funding from this archive."
    : "After the first payout, the recorded deposits allowed at most " + ceiling(initial) +
      " before fees." + (initial < BigInt(records[0].payout.amount)
        ? " That rules out another payment of the same size without more funding."
        : " That ceiling alone does not establish what was left.");
  const [test] = tried;
  const wayHome = test && page("tx", test.tx);
  return {
    filled: filled.length > 0
      ? `${usdt(sum(filled.map((t) => t.amount)))} from [${short(wallet)}](${page("address", wallet)}): ${
        links(filled)
      }.` +
        (tried.length > 0
          ? ` ${usdt(sum(tried.map((t) => t.amount)))} came back before the run: ${links(tried)}.`
          : "")
      : gone,
    paid: `${usdt(paid)}: ${links(records.map((r) => r.payout))}. Sender: ${
      short(records.at(-1).payout.from)
    }.${receipt}`,
    lower: `${usdt(sum(records.map((r) => r.rescue.repaid)))}: ${links(records.map((r) => r.rescue))}.`,
    // As long as a part is still in use there is no way home to show.
    home: home.length > 0
      ? `${usdt(sum(home.map((t) => t.amount)))}: ${links(home)}.`
      : filled.length > 0
      ? "Nothing since the run."
      : gone,
    firstTrail,
    left1: depositsKnown ? "At most " + ceiling(left) : gone,
    left2: known ? `At most ${ceiling(rest)}. ${again}` : gone,
    left4: !known || finalRest < 0n
      ? gone
      : home.length > 0
      ? "At most " + ceiling(finalRest)
      : "Nothing new",
    publicLeft: known ? "Here we can calculate only a ceiling, ignoring fees." : "",
    leftNow: known ? `at most ${ceiling(rest)} was left after the payment` : "{not written down yet}",
    funding: own(observer.funding),
    recovery: own(observer.recovery),
    status: own(observer.status),
    learned: own(observer.learned),
    // Only the way home can be looked up. The other steps are ours to tell.
    tried: own(observer.tried) +
      (test ? ` [The way home](${wayHome}) is on BNB Chain. The rest is our own word.` : ""),
    triedPlain: own(observer.tried) +
      (test ? ` Only the way home can be looked up, the rest is our own word: ${wayHome}` : ""),
  };
}
