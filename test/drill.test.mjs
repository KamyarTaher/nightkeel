// The public drill: the page believes only reports that our watcher signed, repeats what they say, and asks for a payment only
// when somebody presses. It runs here against a small stand-in for the browser, and asks nobody.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "../reserve.js";
import * as letters from "../letter.mjs";

const read = (name) => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const source = read("drill.js").replace('import("./letter.mjs")', "letters");
const [, pinned] = /PUBLIC_KEY = "([0-9a-f]{64})"/.exec(source);
const encode = (data) => btoa(String.fromCharCode(...new Uint8Array(data)));

// As anybody could read it on 31 December 2026, 14:53 UTC. The button was still switched off.
const real = {
  text:
    '{"what":"state","seq":45,"at":1798728828,"button":"off","next":null,"left":60,"run":null,"daily":{"last":null,"next":1798704000},"attempts":0,"protection":"full","attention":false,"taken":null}',
  signature: "t5YnCxw1DCkjDooYWVdg6UF3OBhKJksMj0g9T8Oaz9YzY8JybYHaoLclkteRaiuBsSiFukrAxDPKyYatYFHtBg==",
};

test("the pinned key opens a real report of the watcher, and no other text", async () => {
  const { button, protection, attempts } = await letters.unseal(pinned, real, "state");
  assert.deepEqual([button, protection, attempts], ["off", "full", 0]);
  const forged = { ...real, text: real.text.replace('"off"', '"ready"') };
  await assert.rejects(letters.unseal(pinned, forged, "state"), /did not sign/);
  await assert.rejects(letters.unseal(pinned, real, "record/0"), /Another kind/);
});

const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
const ours = [...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))]
  .map((b) => b.toString(16).padStart(2, "0")).join("");
async function sign(said) {
  const text = JSON.stringify(said);
  const bytes = new TextEncoder().encode("nightkeel-button/v1\n" + text);
  return { text, signature: encode(await crypto.subtle.sign("Ed25519", pair.privateKey, bytes)) };
}

// One visit. `said` is the watcher's report, or what else the mailbox answers.
async function visit(said, { key = ours, origin = "https://kamyartaher.github.io", press = false } = {}) {
  const make = () => ({
    ...{ textContent: "", hidden: false, disabled: false, dataset: {}, children: [], on: {} },
    append(...parts) {
      this.children.push(...parts);
    },
    replaceChildren() {
      this.children = [];
    },
    addEventListener(name, act) {
      this.on[name] = act;
    },
  });
  const places = Object.fromEntries(
    ["drill", "request-run", "refresh-run", "run-progress", "run-status", "run-count", "run-protection"]
      .map((id) => [id, make()]),
  );
  places.drill.hidden = true;
  const asked = [];
  const fetch = async (url, { method }) => {
    asked.push(method + " " + new URL(url).pathname);
    if (said instanceof Error) throw said;
    if (method === "POST") return Response.json({ asked: true, joined: false, wish: "w" }, { status: 202 });
    const letter = said.away ? null : await sign({ what: "state", seq: 7, ...said });
    return Response.json({ now: Date.now(), away: !!said.away, wish: null, letter });
  };
  const document = {
    ...{ documentElement: { dataset: { live: "yes" } }, hidden: false, createElement: make },
    getElementById: (id) => places[id] ?? null,
    addEventListener() {},
  };
  const outside = {
    ...{ document, fetch, letters, location: { origin, pathname: "/nightkeel/", hash: "" } },
    ...{ setTimeout: () => 0, clearTimeout() {}, addEventListener() {}, AbortSignal: { timeout() {} } },
  };
  new Function(...Object.keys(outside), source.replace(pinned, key))(...Object.values(outside));
  // The page is done when "Refresh status" can be used again.
  const settle = async () => {
    do await new Promise((done) => setTimeout(done, 5)); while (places["refresh-run"].disabled);
  };
  await settle();
  if (press) {
    await places["request-run"].on.click();
    await settle();
  }
  const text = (id) => places[id].textContent;
  return {
    ...{ asked, shown: !places.drill.hidden, open: !places["request-run"].disabled },
    ...{ status: text("run-status"), count: text("run-count"), protection: text("run-protection") },
  };
}
const now = () => Math.floor(Date.now() / 1000);
const report = (more = {}) => ({
  ...{ at: now(), button: "ready", next: null, left: 60, run: null, daily: { last: null, next: null } },
  ...{ attempts: 0, protection: "full", ...more },
});

test("the line about real protection says what the report says, with its time, and nothing without a report", async () => {
  const at = now();
  const time = new Date(at * 1000).toISOString().slice(11, 16);
  const words = {
    full: `Real protection at ${time} UTC: the watcher could order a full rescue.`,
    part: `Real protection at ${time} UTC: the watcher could order only part of a rescue.`,
    none: `Real protection at ${time} UTC: the watcher could not promise a rescue.`,
  };
  for (const [protection, line] of Object.entries(words)) {
    assert.equal((await visit(report({ at, protection }))).protection, line);
  }
  for (const protection of [undefined, "all of it"]) {
    assert.equal((await visit(report({ protection }))).protection, "");
  }
  // The loan is still looked after when the button is off, and the page says both.
  const off = await visit(report({ at, button: "off" }));
  assert.deepEqual(
    [off.open, off.status, off.protection],
    [false, "The demonstration is switched off.", words.full],
  );
  for (const silent of [{ away: true }, report({ at: at - 121 }), Error("no answer")]) {
    const { open, status, count, protection } = await visit(silent);
    assert.deepEqual([open, count, protection], [false, "", ""]);
    assert.match(status, /offline|No verified current status/);
  }
});

test("a visit only reads, and one press sends one request", async () => {
  for (const button of ["ready", "busy", "resting", "off", "over"]) {
    const { asked, open } = await visit(report({ button }));
    assert.deepEqual([asked, open], [["GET /state"], button === "ready"]);
  }
  const { asked } = await visit(report(), { press: true });
  assert.deepEqual(asked, ["GET /state", "POST /please", "GET /state"]);
  // Without the watcher's key, or in a copy of the page, there is no panel and nobody is asked.
  for (const where of [{ key: "" }, { origin: "https://example.org" }]) {
    const { shown, asked } = await visit(report(), where);
    assert.deepEqual([shown, asked], [false, []]);
  }
  // A report that somebody else has signed is none.
  const foreign = await visit(report(), { key: pinned });
  assert.deepEqual([foreign.open, foreign.protection], [false, ""]);
});
