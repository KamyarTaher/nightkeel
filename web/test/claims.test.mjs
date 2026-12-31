import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { claims } from "../claims.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const levels = [undefined, "repaid", "matched", "signed"];
const versions = levels.map((level) => claims(level));

test("there are ten claims at most, each with a file and a command that exist", () => {
  const help = read("verify.sh");
  for (const list of versions) {
    assert.ok(list.length <= 10, `${list.length} claims`);
    assert.equal(new Set(list.map((c) => c.claim)).size, list.length);
    for (const { claim, state, file, command, covers, group } of list) {
      assert.ok(
        claim && state && covers && ["originality", "applicability", "readiness"].includes(group),
        claim,
      );
      assert.ok(existsSync(new URL(file, root)), `${file} is missing`);
      const [, script] = command.match(/^node (?:--test )?([\w./-]+)(?: check)?$/) ?? [];
      if (script) assert.ok(existsSync(new URL(script, root)), `${script} is missing`);
      else assert.match(command, /^bash verify\.sh( --fork)?$/);
    }
  }
  assert.match(help, /--fork/);
});

test("what is not real, or not proven, says so in the state of its claim", () => {
  const unreal = (list) =>
    list.filter((c) => c.state.startsWith("{") && !c.state.startsWith("{{")).map((c) => c.state);
  const [none, repaid, matched, signed] = versions;
  assert.deepEqual(unreal(none), ["{Simulated}", "{Modeled}", "{Modeled}", "{Not yet}"]);
  assert.deepEqual(unreal(repaid), ["{Not proven}", "{Modeled}", "{Modeled}"]);
  for (const list of [matched, signed]) assert.deepEqual(unreal(list), ["{Modeled}", "{Modeled}"]);
  assert.ok(none.every((c) => c.state !== "Live"));
  // Without NEAR's receipt the money is not called confidential, and what is missing has a name.
  assert.match(repaid[0].claim, /is not proven: \{\{missing\}\} is missing/);
  assert.match(matched[0].claim, /same box, amount and reference, and names no transaction/);
});

test("the README has ninety lines at most, one sentence at the top, and the same claims as the judges' page", () => {
  const readme = read("README.md");
  const lines = readme.trimEnd().split("\n");
  assert.ok(lines.length <= 90, `${lines.length} lines`);
  const [title, , sentence] = lines;
  assert.equal(title, "# Nightkeel");
  assert.match(sentence, /^\*\*[^.]+\.\*\*$/);
  const rows = lines.filter((line) => /^\| \d+ \|/.test(line));
  const judges = read("web/judges.html").replaceAll("<wbr>", "");
  const shown = [
    ...judges.matchAll(
      /<tr><th scope="row">([^]*?)<\/th><td>[^]*?<code>([^<]+)<\/code><\/a><\/td><td><code>([^<]+)<\/code><span>([^<]+)</g,
    ),
  ];
  assert.equal(rows.length, shown.length);
  assert.ok(rows.length <= 10 && rows.length > 0);
  const plain = (text) => text.replace(/<[^>]+>|\\/g, "");
  rows.forEach((row, i) => {
    const [, number, claim, , file, command] = row.split(/ ?\| ?/);
    assert.equal(Number(number), i + 1);
    assert.equal(plain(claim), plain(shown[i][1]));
    assert.ok(file.endsWith(`](${shown[i][2]})`), file);
    assert.equal(plain(command), "`" + shown[i][3] + "`: " + shown[i][4]);
  });
  // Every link of the README that stays in the repository leads somewhere. Two files exist only in the public copy.
  for (const [, to] of readme.matchAll(/\]\((?!https:)([^)#]+)(?:#[^)]*)?\)/g)) {
    if (["LICENSE", "PRIOR-ART.md"].includes(to)) continue;
    assert.ok(existsSync(new URL(to, root)), to);
  }
  assert.match(readme, /ZEC is not used/);
});
