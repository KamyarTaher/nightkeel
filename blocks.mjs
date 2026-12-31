// The charts and tables that `node web/render.mjs` writes into the pages, so that they are there without JavaScript.
import "./rule.js";
import "./evidence/december.js";
import "./model.js";
import "./reserve.js";
import { fill, html, markdown } from "./texts.mjs";

const { NightkeelDecember: december, NightkeelModel: model, NightkeelReserve: reserve, NightkeelRule: rule } =
  globalThis;
const share = (part, whole) => (part / whole * 100).toFixed(2) + "%";
const plot = (content) => `<td class="scale" aria-hidden="true"><svg class="bars">${content}</svg></td>`;

// --- 99 loans as boats at anchor, seen from above, in the four groups of evidence/december.js. Solid boats owe USDT only ---

const [WIDTH, ABREAST, ROW] = [200, 5, 7.4]; // the drawing's own units: 10 for each percent of the debt
// The groups left of the shore float. page.js moves the shore. `at` is the reserve in percent of the debt.
export function fleet(at = 10) {
  const { bands } = december;
  const height = Math.max(...bands.map(({ all }) => Math.ceil(all / ABREAST))) * ROW + 4;
  const groups = bands.map(({ upTo, all, usdt }) => {
    const boats = Array.from({ length: all }, (_, i) => {
      const x = (upTo - 5 + i % ABREAST + 0.5) * 10;
      const y = height - 5.5 - Math.floor(i / ABREAST) * ROW;
      return `<use href="#loan"${i < usdt ? ' class="solid"' : ""} x="${x}" y="${y.toFixed(1)}"/>`;
    });
    return `<g data-up-to="${upTo}"${upTo <= at ? ' class="afloat"' : ""}>${boats.join("")}</g>`;
  });
  const tall = height.toFixed(1);
  const line = (percent, more) =>
    `<line ${more} x1="${percent * 10}" x2="${percent * 10}" y1="0" y2="${tall}"/>`;
  return `<rect class="f-land" width="${WIDTH}" height="${tall}"/>` +
    `<rect id="flood" class="f-sea" width="${at * 10}" height="${tall}"/>` +
    [5, 10, 15].map((percent) => line(percent, 'class="s-grid"')).join("") +
    `${line(at, 'id="shore" class="s-coast"')}${groups.join("")}`;
}

// --- How early an order has to leave: the shortest warning of the same loans under both thresholds, beside the gap ---

export function warnings(records) {
  const { gap, warnings } = december;
  const silence = (Date.parse(gap.to) - Date.parse(gap.from)) / 60_000;
  const [early, now] = [warnings[110], warnings[rule.pay]];
  const own = reserve.slowest(records);
  // Our runs are of another day than the rest of this table, so the row says which.
  const day = (r) =>
    new Date(r.rescue.time * 1000).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    });
  const when = own === undefined ? "" : day(records.find((r) => reserve.seconds(r).total === own));
  const scale = now.minutes * 1.06;
  const line = `<line x1="${share(silence, scale)}" x2="${share(silence, scale)}" y1="0" y2="100%"/>`;
  const bar = (minutes, style) =>
    `<rect class="${style}" width="${share(minutes, scale)}" y="6" height="16" rx="2"/>`;
  const row = (name, value, content) =>
    `<tr><th scope="row">${name}</th><td>${value}</td>${plot(content + line)}</tr>`;
  const at = (health) => `Shortest warning, order at ${(health / 100).toFixed(2)}`;
  return [
    row("Largest gap between payouts", `${Math.floor(silence)} min`, bar(silence, "gap")),
    row(at(110), `${early.minutes} min`, bar(early.minutes, "arrive")),
    row(at(rule.pay), `over ${now.minutes} min`, bar(now.minutes, "arrive")),
    own !== undefined
      ? row(`Our own ${records.length > 1 ? "slowest " : ""}run, ${when}`, `${own} s`, bar(own / 60, "own"))
      : row("Our own run", '<span class="simulated">Not measured yet</span>', ""),
  ].join("");
}

// --- Our own runs. Each bar goes from the order on the left to the lower debt ---

// `failed` tells of the runs that repaid nothing. They have no entry in the record, and the page does not keep them quiet.
export function measured(records, proofs, failed = "") {
  if (records.length === 0) return "";
  const { seconds, usdt, utc } = reserve;
  const totals = records.map((r) => seconds(r).total).filter((s) => s !== undefined);
  const scale = Math.max(1, ...totals) * 1.02;
  const time = (value) => value === undefined ? "Not recorded" : value + " s";
  const proven = {
    repaid: '<span class="simulated">Repayment only</span>',
    matched: "NEAR's log, by box, amount and reference",
    signed: "NEAR's signed log",
  };
  const rows = records.map((r, i) => {
    const { arrive, settle, total } = seconds(r);
    const bars = total === undefined
      ? ""
      : `<rect class="arrive" width="${share(arrive, scale)}" y="4" height="20"/>` +
        `<rect class="settle" x="${share(arrive, scale)}" width="${
          share(settle, scale)
        }" y="4" height="20"/>`;
    const cells = [proven[proofs[i].level], ...[arrive, settle, total].map(time)].map((text) =>
      `<td>${text}</td>`
    )
      .join("");
    const name = `${utc(r.rescue.time)}, ${usdt(r.rescue.repaid)}`;
    return `<tr><th scope="row">${name}</th>${cells}${plot(bars)}</tr>`;
  });
  const steps = reserve.steps(records.at(-1)).map(([what, after]) => `${what} after ${after} s`);
  return `<h3>Our own runs, from the order to the lower debt</h3>
<div class="scroll" tabindex="0" role="region" aria-label="Our own runs">
<table id="measured">
<thead><tr><th scope="col">Repayment</th><th scope="col">Proven by</th><th scope="col" class="key-arrive">Order to box</th><th scope="col" class="key-settle">Box to lower debt</th><th scope="col">In&nbsp;all</th><td class="scale"></td></tr></thead>
<tbody>${rows.join("")}</tbody>
</table>
</div>
<p class="quiet">The order is timed by our own clock, arrival and repayment by the blocks of BNB Chain.${
    steps.length > 0
      ? ` ${records.length > 1 ? "The last one step by step" : "Step by step"}, after the order: ${
        steps.join(", ")
      }.`
      : ""
  } No run of ours has met a crash, so this does not show how long one takes in a crash. ${
    failed
      ? `These runs repaid nothing: ${html(failed)}`
      : `Every run that we have started is in this table: ${
        records.length === 1 ? "one" : records.length
      } so far.`
  }</p>`;
}

// --- The two loans of the game, to the last unit ---

export function exact() {
  const runs = model.PAIR.reserves.map((r) => model.follow(r, model.PAIR.fall));
  const names = ["First payment", "Second payment", "Third payment", "Fourth payment"];
  const most = Math.max(...runs.map((run) => run.payments.length));
  const rows = names.slice(0, most).map((
    name,
    i,
  ) => [name, ...runs.map((run) => run.payments[i]?.amount ?? "None")]);
  rows.push(["Debt at the end", ...runs.map((run) => run.debt)]);
  rows.push([
    "Collateral minus debt",
    ...runs.map((run) => (run.shortfall > 0n ? "−" + run.shortfall : run.liquidity)),
  ]);
  return rows.map(([name, ...cells]) =>
    `<tr><th scope="row">${name}</th>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`
  ).join("");
}

// --- The claims, as rows of a table. Long paths may break after a slash ---

const path = (text) => html(text).replaceAll("/", "/<wbr>");
export const claimRows = (list, group, figures) =>
  list.filter((c) => c.group === group).map(({ claim, state, file, command, covers }) =>
    `<tr><th scope="row">${html(fill(claim, figures))}</th><td>${html(fill(state, figures))}</td>` +
    `<td><a data-repo="${file}"><code>${path(file)}</code></a></td><td><code>${path(command)}</code><span>${
      html(fill(covers, figures))
    }</span></td></tr>`
  ).join("\n");

// What the live run showed, for the README. Without a run this part is empty.
export const liveLines = (figures) =>
  [
    "## What the live run showed",
    "",
    ...["{{tried}}", "**What the live service taught us:** {{learned}}"].map((text) =>
      "- " + markdown(fill(text, figures))
    ),
  ].join("\n");

export const claimLines = (list, figures) =>
  [
    "| # | Claim | State | File | Command, and what it covers |",
    "|---|---|---|---|---|",
    ...list.map(({ claim, state, file, command, covers }, i) => {
      const [said, how, what] = [claim, state, covers].map((text) => markdown(fill(text, figures)));
      return `| ${i + 1} | ${said} | ${how} | [${
        file.split("/").at(-1)
      }](${file}) | \`${command}\`: ${what} |`;
    }),
  ].join("\n");
