import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import "../chain.js";
import { figures, LEVELS, numbers } from "../numbers.mjs";
import { contents, FILES, published, render, rule } from "../render.mjs";
import { after, always, before, html, markdown } from "../texts.mjs";
import { STANDARD } from "../../watcher/health.ts";
import { verdict as command } from "../../tools/rescue-record.mjs";
import { address, change, full, nearEntry, node, sample, WITNESS } from "./doubles.mjs";

const { NightkeelChain: chain } = globalThis;
const now = published();
const file = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const sources = Object.fromEntries(FILES.map((name) => [name, file(name)]));
const [index, judges, readme] = FILES.map((name) => sources[name]);

const own = {
  funding: "From a public wallet.",
  recovery: "Back to it.",
  status: "It knew nothing.",
  tried: "Tried the stop.",
  learned: "A new form.",
};
const nothing = { records: [] };
// The states that a record can be in, from the least to the most that is proven. The last one lacks nothing.
const { order: _order, seen: _seen, ...undecided } = full;
const proofs = {
  repaid: undefined,
  matched: nearEntry(full, { destination_tx_hash: undefined }),
  signed: nearEntry(full),
};
const state = (level, record = full) => ({
  records: [record],
  receipts: proofs[level] ? { [record.payout.tx]: proofs[level] } : {},
  observer: own,
  key: WITNESS,
});
const show = async (name, what) => (await render(name, sources[name], what)).page;
const visible = (page) =>
  page.replace(/<head>[^]*?<\/head>/, "").replace(/<!--[^]*?-->/g, "").replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

test("both pages and the README say what fits the record, its proof, the watcher and the evidence", async () => {
  assert.equal(file("rule.js") === rule(STANDARD), true, "run node web/render.mjs");
  for (const name of FILES) {
    assert.equal(await show(name, now) === sources[name], true, `${name}: run node web/render.mjs`);
  }
  assert.equal(now.records.length > 0, /data-live="yes"/.test(index));
  assert.doesNotMatch(JSON.stringify([now.records, now.receipts]), /test data/i);
  for (const tx of Object.keys(now.receipts)) assert.ok(now.records.some((r) => r.payout.tx === tx), tx);
});

test("the judges' page links the newest transcript of the tests, by its day", () => {
  const { testedDay, testedFile } = numbers();
  assert.match(file("evidence/" + testedFile), /^Nightkeel verification, [^]*\nexit 0\n$/);
  const [day] = file("evidence/" + testedFile).match(/\d+ \w+ \d{4}/);
  assert.equal(day, testedDay);
  assert.ok(judges.includes(`<a href="evidence/${testedFile}">The recorded run of ${testedDay}</a>`));
});

test("another threshold in the watcher or another figure in the evidence makes the files outdated", () => {
  assert.notEqual(file("rule.js"), rule({ ...STANDARD, pay: 110n }));
  // Every figure in the words comes from a place that is generated: none of them is typed beside it.
  // The replay offers a list of thresholds, which model.test.mjs compares with the watcher's.
  const typed = (name) => {
    const generated = name.endsWith(".md")
      ? /<!-- ([a-z]+) -->[^]*?<!-- \/\1 -->/g
      : /<(\w+)\b[^>]*\bdata-(?:text|block)="[^"]+"[^>]*>[^]*?<\/\1>|<select[^]*?<\/select>/g;
    return visible(sources[name].replace(generated, ""));
  };
  const known = numbers();
  const keys = [
    "pay",
    "borrowers",
    "lost",
    "modeled",
    "usdtOnly",
    "cap",
    "firstPayment",
    "smallShort",
    "largeRoom",
  ];
  for (const name of FILES) {
    for (const key of keys) {
      const found = new RegExp(`(?<![\\d.,])${known[key].replace(/[$.]/g, "\\$&")}(?![\\d%])`).test(
        typed(name),
      );
      assert.equal(found, false, `${name} has ${key} (${known[key]}) typed by hand`);
    }
  }
});

test("once a run is recorded, we have said in our own words what no record holds", async () => {
  const { failed, ...needed } = now.observer;
  assert.deepEqual(Object.keys(needed), Object.keys(own));
  assert.equal(typeof failed, "string");
  for (const text of Object.values(needed)) {
    assert.equal(text.length > 0, now.records.length > 0, "web/evidence/observer.js");
    // An operation, a NEAR account or a key of 64 hex characters has no place in public.
    assert.doesNotMatch(text, /\bop_|(^|[^x0-9a-f])[0-9a-f]{64}\b/);
  }
  // What is still in use has no figure of our own. The trail says what an outsider can work out.
  assert.doesNotMatch(now.observer.recovery, /\d/);
  // Every sentence has its place, and what is not written yet says so there.
  const said = [
    visible(await show("index.html", state("signed"))),
    visible(await show("judges.html", state("signed"))),
  ];
  for (const text of Object.values(own)) assert.ok(said.some((words) => words.includes(text)), text);
  const silent = visible(await show("judges.html", { ...state("signed"), observer: {} }));
  assert.equal(silent.match(/We have not written down yet what this showed\./g).length, 3);
});

test("a run that repaid nothing is told of, and without one the page says how many there were", async () => {
  const page = async (failed, records = [full]) =>
    visible(await show("index.html", { ...state("repaid"), records, observer: { ...own, failed } }));
  assert.match(await page(""), /Archived repayments in this table: one so far\./);
  assert.match(await page("", [full, full]), /Archived repayments in this table: 2 so far\./);
  const words = await page("2 January 2027, NEAR refused the order.");
  assert.match(words, /These runs repaid nothing: 2 January 2027, NEAR refused the order\./);
  assert.doesNotMatch(words, /Archived repayments in this table/);
});

test("on every surface the live loan is called our own", async () => {
  for (const name of FILES) {
    for (const level of LEVELS) {
      assert.match(visible(await show(name, state(level))), /loan of (ours|our own)/, `${name}, ${level}`);
    }
  }
});

test("both versions have the same texts, and every text has its place", async () => {
  assert.deepEqual(Object.keys(after).toSorted(), Object.keys(before).toSorted());
  const { blocks, lines, texts } = await contents(nothing);
  const used = new Set();
  for (const name of FILES) (await render(name, sources[name], nothing)).used.forEach((key) => used.add(key));
  const known = [...Object.keys(texts), ...Object.keys(blocks), ...Object.keys(lines)];
  assert.deepEqual([...used].toSorted(), known.toSorted());
});

test("before a live run nothing sounds like one, and after it nothing says that there was none", async () => {
  for (const name of FILES) {
    const none = await show(name, nothing);
    assert.match(visible(none), /No live run yet/);
    assert.doesNotMatch(none, /bscscan\.com/);
    for (const level of LEVELS) {
      const one = await show(name, state(level));
      const flag = (page) => page.match(/<html[^>]*\bdata-live="(\w+)"/)?.[1];
      assert.deepEqual(
        [flag(none), flag(one)],
        name.endsWith(".md") ? [undefined, undefined] : ["no", "yes"],
      );
      assert.match(
        visible(one),
        name.endsWith(".md")
          ? /Nightkeel repaid 3\.05 USDT/
          : /One live repayment on BNB Chain, on a loan of our own/,
      );
      assert.doesNotMatch(
        visible(one),
        /No live (run|rescue)|Not yet|Not measured|not measured it|Nothing yet|Empty until|no payment was made|stand-ins only|it may order/,
      );
      // Writing one version over the other, and back, loses nothing.
      assert.equal((await render(name, one, nothing)).page, none);
    }
  }
});

test("the places of the trail stay visibly empty until the run, and until somebody has filled them", async () => {
  const places = (
    page,
  ) => [...page.matchAll(/data-text="trail-(?:filled|paid|lower|home|left-\d)">([^]*?)<\/p>/g)];
  const empty = places(await show("index.html", nothing));
  assert.equal(empty.length, 8);
  for (const [, text] of empty) assert.equal(text, '<span class="simulated">Empty until the run</span>');
  const open = places(await show("index.html", state("signed"))).map(([, text]) => text);
  assert.equal(open.filter((text) => /Not written down yet/.test(text)).length, 5);
  // Both wallets get their money from one of ours, and the page says so before and after.
  for (const what of [nothing, state("signed")]) {
    assert.match(
      visible(await show("index.html", what)),
      /Both wallets, .* money from one wallet of ours, so anyone can link them/,
    );
  }
});

// --- What is missing is shown as missing, on every surface ---

test("without NEAR's receipt nothing says that the money was confidential, or that the proof is complete", async () => {
  for (
    const [what, missing] of [
      [state("repaid"), "NEAR's signed receipt"],
      [
        { ...state("signed", undecided), receipts: { [full.payout.tx]: proofs.signed } },
        "the watcher's own order",
      ],
    ]
  ) {
    for (const name of FILES) {
      const words = visible(await show(name, what));
      assert.match(words, new RegExp(`Missing: ${missing}`), name);
      assert.doesNotMatch(
        words,
        /signed log agree|Entry 1: complete|repaid[^.]{0,60}from a confidential NEAR Intents balance/i,
      );
      if (name !== "index.html") assert.match(words, /Entry 1: INCOMPLETE/, name);
      // On both pages it is in the very first line.
      if (name.endsWith(".html")) {
        const [, line] = (await show(name, what)).match(/data-text="banner">([^<]*)</);
        assert.match(line, new RegExp(`Missing: ${missing}`), name);
      }
    }
    const page = visible(await show("judges.html", what));
    assert.match(
      page,
      /That the money came from a confidential balance is not proven: .* is missing Not proven/,
    );
  }
  // The steps in which the money is confidential do not call themselves live either.
  const tags = [...(await show("index.html", state("repaid"))).matchAll(/data-text="tag-\w+">([^]*?)<\/p>/g)];
  assert.deepEqual(tags.map(([, text]) => text.replace(/<[^>]+>/g, "")), [
    "Proof incomplete",
    "Live, in a drill",
    "Proof incomplete",
    "Live",
  ]);
});

test("with NEAR's receipt every surface says so, and whether it names the transaction", async () => {
  for (const name of FILES) {
    const [matched, signed] = [await show(name, state("matched")), await show(name, state("signed"))].map(
      visible,
    );
    for (const words of [matched, signed]) {
      assert.match(words, /Venus, BNB Chain and NEAR's signed log agree\./);
      assert.doesNotMatch(words, /Missing:|Entry 1: INCOMPLETE|not proven:/);
    }
    assert.match(
      matched,
      /names no transaction\. Box, amount and reference tie it to this one, which is circumstantial/,
    );
    assert.doesNotMatch(signed, /circumstantial/);
  }
});

test("the answer that the pages show is the one that the command gives", async () => {
  const good = () => [node([full]), node([full])];
  for (
    const [record, level] of [[full, "repaid"], [full, "matched"], [full, "signed"], [undecided, "signed"]]
  ) {
    const what = state(level, record);
    const { text } = await command([record], what.receipts, good(), WITNESS);
    const said = text.split("\n").filter((line) => /^Entry|^ {2}(OPEN|WRONG)/.test(line)).join("\n");
    assert.equal((await contents(what)).texts["check-result"], said);
    assert.ok(
      visible(await show("../README.md", what)).includes(
        `“${said.split("\n")[0]}”, from two BNB Chain nodes`,
      ),
    );
  }
});

test("the pages call the source verified only for the contracts that the archive has", async () => {
  const { factory, box } = full;
  const shown = async (source) =>
    visible(await show("index.html", { ...state("signed"), source })) +
    visible(await show("judges.html", { ...state("signed"), source }));
  for (
    const source of [undefined, { factory: "", box: "" }, { factory, box: "" }, {
      factory: address("9"),
      box,
    }]
  ) {
    assert.doesNotMatch(await shown(source), /[Ss]ourcify|verified source/);
  }
  // The archive writes an address in mixed case, and its pages know no other form of it.
  const source = { factory: "0x" + "C".repeat(40), box: "0x" + "B".repeat(40) };
  const words = await shown(source);
  assert.match(words, /contract with its verified source/);
  assert.match(words, /Sourcify calls the source of the factory and of our rescue box an exact match/);
  const page = await show("judges.html", { ...state("signed"), source });
  for (const at of Object.values(source)) {
    assert.ok(page.includes(`href="https://repo.sourcify.dev/56/${at}"`), at);
  }
});

test("a receipt that contradicts the record stops the writing", async () => {
  const wrong = {
    ...state("signed"),
    receipts: { [full.payout.tx]: nearEntry(full, { confidential: false }) },
  };
  await assert.rejects(show("index.html", wrong), /not confidential/);
  // And an invented one never passes for one of NEAR's.
  await assert.rejects(show("index.html", { ...state("signed"), key: undefined }), /did not sign/);
});

test("the figures of a run reach the files from the record alone", async () => {
  const later = { ...full, orderedAt: full.orderedAt - 9 };
  const page = await show("index.html", state("signed"));
  assert.match(page, /data-text="proof-repaid">3\.05 USDT</);
  assert.match(page, /data-text="proof-time">37 s</);
  assert.ok(page.includes(`<a href="https://bscscan.com/tx/${full.payout.tx}">Payout</a>`));
  assert.ok(page.includes(`<a href="https://bscscan.com/tx/${full.rescue.tx}">Repayment</a>`));
  assert.match(
    page,
    /On 1 January 2027, Nightkeel repaid part of a real loan of ours on Venus, from a confidential NEAR/,
  );
  assert.match(page, /<td>NEAR's signed log<\/td><td>31 s<\/td><td>6 s<\/td><td>37 s<\/td>/);
  assert.match(page, /Our own run, 1 January<\/th><td>37 s<\/td>/);
  assert.match(page, /The 40 seconds that a rescue takes here are our one run, plus 3 seconds/);
  assert.match(page, /Step by step, after the order: accepted by NEAR after 2 s,/);
  // Several runs: the card is about the last one, its time included, and the chart about the slowest.
  const several = await show("index.html", { ...state("repaid"), records: [later, full] });
  assert.match(several, /data-text="proof-time">37 s</);
  assert.match(several, /It is the last of 2\./);
  assert.match(several, /Our own slowest run, 1 January<\/th><td>46 s<\/td>/);
  assert.match(several, /The last one step by step, after the order/);
  for (const shown of [page, several]) {
    assert.match(shown, /This sample does not establish how fast a rescue would be during a crash/);
  }
  // The replay says what its time is: our slowest run and a margin, or an assumption.
  assert.match(several, /The 50 seconds that a rescue takes here are our slowest run, plus 3 seconds/);
  assert.match(several, /The 2 live repayments were small/);
  // Without the time of the order there is no duration, on no surface.
  const { orderedAt: _, ...untimed } = undecided;
  const partly = await show("index.html", state("repaid", untimed));
  assert.match(partly, /data-text="proof-time">Not recorded</);
  assert.match(partly, /The 60 seconds that a rescue takes here are <span class="simulated">assumed</);
  assert.match(partly, /<td>Not recorded<\/td><td>6 s<\/td><td>Not recorded<\/td>/);
  assert.match(partly, /Our own run<\/th><td><span class="simulated">Not measured yet/);
  assert.match(
    await show("../README.md", state("repaid", untimed)),
    /We did not record the time of the order\./,
  );
});

test("a note is text, whatever it holds, and a record that does not add up is never written", async () => {
  const note = 'A <img src=x onerror="alert(1)"> & more';
  const noted = state("signed", { ...full, note });
  assert.match(
    await show("index.html", noted),
    /A &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; more/,
  );
  assert.match(await show("../README.md", noted), /A \\<img src=x onerror="alert\(1\)"\\> & more/);
  const wrong = change("payout", { from: sample.borrower });
  await assert.rejects(show("index.html", { records: [wrong] }), /Entry 1: the borrower paid/);
  await assert.rejects(show("index.html", { records: undefined }), /could not be read/);
  await assert.rejects(
    render("x.html", '<p data-text="nothing"></p>', nothing),
    /x\.html: nothing for nothing/,
  );
  assert.equal(
    html("[a](https://x.example/b) {c} **d** `e` [[f/g.ts]]"),
    [
      '<a href="https://x.example/b">a</a>',
      '<span class="simulated">c</span>',
      "<strong>d</strong>",
      "<code>e</code>",
      '<a data-repo="f/g.ts"><code>f/g.ts</code></a>',
    ].join(" "),
  );
  assert.equal(html("[a](javascript:alert)"), "[a](javascript:alert)");
  assert.equal(
    markdown("[a](https://x.example/b) [b](judges.html#c) {c} **d** `e` [[f/g.ts]] x|y"),
    "[a](https://x.example/b) [b](web/judges.html#c) c **d** `e` [f/g.ts](f/g.ts) x\\|y",
  );
});

test("the bars of our runs are as long as the measured seconds", async () => {
  const slow = { ...sample, orderedAt: sample.rescue.time - 310 };
  const bars = async (records, style) => {
    const [table] = (await show("index.html", { records })).match(/<table id="measured">[^]*?<\/table>/);
    return [...table.matchAll(new RegExp(`class="${style}"[^>]*? width="([\\d.]+)%`, "g"))].map((m) =>
      Number(m[1])
    );
  };
  const share = (seconds, all) => Number((seconds / (all * 1.02) * 100).toFixed(2));
  assert.deepEqual([await bars([sample], "arrive"), await bars([sample], "settle")], [[share(31, 37)], [
    share(6, 37),
  ]]);
  // The slowest run sets the scale for all.
  assert.deepEqual(await bars([sample, slow], "arrive"), [share(31, 310), share(304, 310)]);
  const { orderedAt: _, ...unknown } = sample;
  assert.deepEqual(await bars([unknown], "arrive"), []);
});

test("the chart of the warnings is drawn to scale, with the end of the gap as a line through every row", () => {
  const [table] = index.match(/<table id="warnings">[^]*?<\/table>/);
  const widths = [...table.matchAll(/<rect class="(\w+)" width="([\d.]+)%"/g)].map((
    m,
  ) => [m[1], Number(m[2])]);
  const { gap, warnings } = globalThis.NightkeelDecember;
  const minutes = [
    (Date.parse(gap.to) - Date.parse(gap.from)) / 60_000,
    warnings[110].minutes,
    warnings[115].minutes,
  ];
  widths.slice(0, 3).forEach(([, width], i) => {
    assert.ok(Math.abs(width / widths[2][1] - minutes[i] / minutes[2]) < 0.001);
  });
  assert.deepEqual(widths.slice(0, 3).map(([style]) => style), ["gap", "arrive", "arrive"]);
  const lines = [...table.matchAll(/<line x1="([\d.]+)%"/g)].map((m) => Number(m[1]));
  assert.deepEqual(lines, Array(4).fill(widths[0][1]));
});

test("both thresholds are compared on the same loans, and none of the payouts is called ours", () => {
  const words = visible(index);
  assert.match(
    words,
    /We modeled two warning thresholds for the same 20 loans\. .* the bridge paid someone in 17 cases at 1\.10 and all 20 at 1\.15\. None of these payouts was ours\./,
  );
  assert.match(
    words,
    /at least 60 seconds after the start of the warning and at least 10 seconds before the liquidation/,
  );
});

test("the crowd around a payment is the one that we counted", () => {
  const counted = file("evidence/bridge-2026-12-31.txt");
  const hours = counted.match(/\(([\d.]+) hours\)/)[1];
  const [, paid] = counted.match(/paid out by the bridge\s+[\d,]+\s+([\d,]+)/);
  assert.ok(index.includes(`id="crowd-hours">${hours}<`) && index.includes(`id="crowd-paid">${paid}<`));
});

test("the 80% in the drawings is what both nodes said about bitcoin and BNB", () => {
  const read = file("evidence/venus-2026-12-31.txt");
  const counted = [...read.matchAll(/fourth word (\d+) +-> +(\d+)% of it counts/g)];
  assert.deepEqual(
    counted.map(([, raw, share]) => [raw, share]),
    Array(4).fill(["8" + "0".repeat(17), "80"]),
  );
  for (const page of [index, readme]) assert.match(page, /Of bitcoin and BNB, Venus .{0,60}counts 80%/);
});

test("no figure is borrowed, no loan is said to be hunted, and what was too strong is gone", async () => {
  const all = [];
  for (const name of FILES) {
    for (const what of [nothing, ...LEVELS.map((level) => state(level))]) {
      all.push(visible(await show(name, what)));
    }
  }
  const words = all.join("\n");
  // The invented run of the tests has a step after 35 seconds of its own. The files without a run have no such figure.
  for (const name of FILES) {
    assert.doesNotMatch(visible(await show(name, nothing)), /\b35([ -]| seconds)|bluetail/i);
  }
  assert.doesNotMatch(words, /155 (s|seconds)\b|234,532/);
  // NEAR's sentence about large positions stands there as a quote, and right after it that we have no evidence of it.
  assert.doesNotMatch(words, /\bhunt(s|ed|ers?|ing)?\b|\bpredator|\battack(s|ed|ers?)?\b/i);
  const quoted = words.match(/targeted for liquidation”[^.]*\. We have no evidence of that on Venus\./g) ??
    [];
  assert.equal(quoted.length, words.match(/targeted/g).length);
  // The invented loans of the replay are counted in one place, and it says what they are.
  assert.equal(words.match(/\bof 263\b/g).length, 1 + LEVELS.length);
  assert.match(words, /modeled loans[^\n]{0,260}82 of 263/);
  // Absolute claims that a reader could disprove.
  assert.doesNotMatch(
    words,
    /everything matches|nobody can read|makes no network requests|proves nothing on this page/i,
  );
  assert.doesNotMatch(words, /stays awake|longest pause|never late|cannot come late/i);
  // What a person needs first is to be there, and the pages say so in this order.
  assert.ok(index.indexOf("somebody has to be there") < index.indexOf("Hiding what is left comes second"));
  assert.match(visible(index), /It does not say why, and it is no judgment of the service\./);
  assert.match(visible(index), /This is our judgment and not research/);
});

test("the main page tells its story in the agreed order", () => {
  const sections = [...index.matchAll(/^<section id="([\w-]+)"/gm)].map(([, id]) => id);
  assert.deepEqual(sections, ["start", "losses", "how", "find", "time", "judges"]);
  assert.ok(index.indexOf('class="proof"') < index.indexOf('id="losses"'));
});

test("the two pages name the public mailbox and only the judges page can also ask the named nodes", () => {
  const policy = (source) => source.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  const mailbox = "https://nightkeel-button.nightkeel.workers.dev";
  assert.equal(policy(index).match(/connect-src ([^;]+)/)[1], mailbox);
  assert.ok(file("drill.js").includes(mailbox));
  const reachable = [...chain.NODES, ...chain.SPARES];
  assert.equal(policy(judges).match(/connect-src ([^;]+)/)[1], [...reachable, mailbox].join(" "));
  for (const [name, source] of [["index.html", index], ["judges.html", judges]]) {
    assert.match(policy(source), /^default-src 'none'/);
    assert.doesNotMatch(source, /<script(?![^>]*\bsrc=)|\sstyle=|\son\w+=|<style/, name);
    for (const [, path] of source.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+)"/g)) {
      assert.doesNotMatch(path, /^(https?:)?\/\//);
      assert.ok(existsSync(new URL("../" + path, import.meta.url)), path);
    }
    // Every link inside the two pages has a target.
    for (const [, page, id] of source.matchAll(/href="((?:index|judges)\.html)?#([\w-]+)"/g)) {
      const target = page ? sources[page] : source;
      assert.ok(target.includes(`id="${id}"`), `${name}: ${page ?? ""}#${id}`);
    }
  }
  for (const host of reachable) assert.ok(judges.includes(new URL(host).host + "</code>"), host);
  assert.ok(readme.length > 0);
});

test("a figure that nobody knows stops the writing", () => {
  const named = (texts) =>
    Object.values(texts).flatMap((text) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]));
  for (const level of LEVELS) {
    const known = {
      ...numbers(),
      ...figures([full], [{ level, missing: level === "repaid" ? ["it"] : [] }]),
    };
    for (const name of named({ ...always, ...after })) assert.notEqual(known[name], undefined, name);
    assert.doesNotMatch(Object.values(known).join(), /\{\{|undefined|NaN/);
  }
  for (const name of named({ ...always, ...before })) assert.notEqual(numbers()[name], undefined, name);
});
