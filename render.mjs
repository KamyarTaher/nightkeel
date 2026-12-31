// Writes everything that can change into the pages and the README: the texts that fit the record and what it proves, every
// figure, the charts and the claims. And it copies the watcher's thresholds into rule.js.
//
//   node web/render.mjs          write
//   node web/render.mjs --check  change nothing, and exit 1 if a file says something else
//
// Run it after every change of the record, of an evidence file or of STANDARD in watcher/health.ts. The words are in
// texts.mjs and claims.mjs, the figures in numbers.mjs, the charts in blocks.mjs. A place in a page is an element with
// data-text or data-block, and in the README a pair of comments such as <!-- claims --> and <!-- /claims -->.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { STANDARD } from "../watcher/health.ts";

export const FILES = ["index.html", "judges.html", "../README.md"];
const at = (name) => new URL(name, import.meta.url);

export const rule = ({ prepare, pay, target }) =>
  `// The watcher's thresholds, health in percent. \`node web/render.mjs\` writes this file from STANDARD in watcher/health.ts,
// and a test compares the two. Never edit it by hand.
globalThis.NightkeelRule = Object.freeze({ prepare: ${prepare}, pay: ${pay}, target: ${target} });
`;

// The other modules compute with rule.js, so it has to be right before they are loaded.
const writing = process.argv[1] === fileURLToPath(import.meta.url);
const check = process.argv.includes("--check");
const stale = [];
function put(name, now) {
  if (existsSync(at(name)) && readFileSync(at(name), "utf8") === now) return;
  stale.push(name);
  if (!check) writeFileSync(at(name), now);
}
if (writing) put("rule.js", rule(STANDARD));

await import("./evidence/loan.js");
await import("./evidence/near.js");
await import("./evidence/observer.js");
await import("./evidence/rescues.js");
await import("./evidence/source.js");
await import("./evidence/trail.js");
await import("./chain.js");
const blocks = await import("./blocks.mjs");
const { claims } = await import("./claims.mjs");
const { figures, numbers } = await import("./numbers.mjs");
const { after, always, before, fill, html, markdown } = await import("./texts.mjs");
const { NightkeelChain: chain, NightkeelReserve: reserve } = globalThis;

// What is published now. `key` is the one of NEAR's witness, unless a test brings a log of its own.
export const published = () => ({
  records: globalThis.NightkeelRescues,
  receipts: globalThis.NightkeelReceipts,
  observer: globalThis.NightkeelObserver,
  trail: globalThis.NightkeelTrail,
  source: globalThis.NightkeelSource,
  loans: globalThis.NightkeelLoan,
});

// Everything that the files show for this record. What they say about the money follows from NEAR's receipts, which are
// verified here. A record that does not add up, or a receipt that contradicts it, is never shown.
export async function contents({ records, receipts = {}, observer, trail, source, loans, key }) {
  if (!Array.isArray(records)) throw Error("The record of live runs could not be read");
  const wrong = records.flatMap((r, i) => reserve.problems(r).map((text) => `Entry ${i + 1}: ${text}`));
  if (wrong.length > 0) throw Error("The record does not add up. " + wrong.join(". "));
  const live = records.length > 0;
  const proofs = await Promise.all(records.map((r) => chain.evidence(r, receipts[r.payout.tx], key)));
  const known = { ...numbers(), ...(live ? figures(records, proofs, observer, trail, source, loans) : {}) };
  const texts = Object.fromEntries(
    Object.entries({ ...always, ...(live ? after : before) }).map(([key, text]) => [key, fill(text, known)]),
  );
  const list = claims(known.level);
  const rows = (group) => blocks.claimRows(list, group, known);
  return {
    live,
    known,
    texts,
    blocks: {
      fleet: blocks.fleet(),
      warnings: blocks.warnings(records),
      measured: blocks.measured(records, proofs, observer?.failed),
      exact: blocks.exact(),
      originality: rows("originality"),
      applicability: rows("applicability"),
      readiness: rows("readiness"),
    },
    lines: {
      "readme-claims": blocks.claimLines(list, known),
      "readme-live": live ? blocks.liveLines(known) : "",
    },
  };
}

// One file with these contents in it. A place without a text stops it, and `used` says which texts had a place.
export async function render(name, source, state) {
  const { live, texts, blocks: parts, lines } = await contents(state);
  const used = new Set();
  const take = (key, content) => {
    if (content === undefined) throw Error(`${name}: nothing for ${key}`);
    used.add(key);
    return content;
  };
  if (name.endsWith(".md")) {
    const page = source.replace(
      /(<!-- ([a-z]+) -->)(\n?)[^]*?(<!-- \/\2 -->)/g,
      (_all, open, key, line, close) => {
        const id = "readme-" + key;
        const text = lines[id] ?? (texts[id] === undefined ? undefined : markdown(texts[id]));
        return open + line + take(id, text) + line + close;
      },
    );
    return { page, used };
  }
  // The content of every element that names its text. No element holds another one of its own kind.
  const place = (page, attribute, contentOf) =>
    page.replace(
      new RegExp(`(<(\\w+)\\b[^>]*\\b${attribute}="([\\w-]+)"[^>]*>)([^]*?)(</\\2>)`, "g"),
      (_all, open, _tag, key, _old, close) => open + take(key, contentOf(key)) + close,
    );
  let page = source.replace(/(<html[^>]*\bdata-live=")(?:yes|no)"/, `$1${live ? "yes" : "no"}"`);
  page = place(page, "data-text", (key) => texts[key] === undefined ? undefined : html(texts[key]));
  page = place(page, "data-block", (key) => parts[key]);
  return { page, used };
}

if (writing) {
  for (const name of FILES) {
    put(name, (await render(name, readFileSync(at(name), "utf8"), published())).page);
  }
  for (const name of stale) console.log(`${name} ${check ? "is out of date" : "written"}`);
  if (check && stale.length > 0) process.exitCode = 1;
}
