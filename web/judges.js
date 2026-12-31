// The check in the browser. It asks two public nodes about every recorded rescue, and only after a click. What it finds is
// decided in chain.js, the same way for the page, the texts and the command. This file only shows it.
(() => {
  const { verdict, voices } = globalThis.NightkeelChain;
  const { problems, utc } = globalThis.NightkeelReserve;
  const records = globalThis.NightkeelRescues;
  const receipts = globalThis.NightkeelReceipts ?? {};
  const $ = (id) => document.getElementById(id);
  if (!Array.isArray(records) || records.length === 0 || records.some((r) => problems(r).length > 0)) return;

  const words = {
    complete: "Complete: NEAR's signed log, both nodes and Venus agree with our record.",
    incomplete: "Incomplete. Nothing contradicts our record, but a part of the proof is missing.",
    wrong: "Something does not match our record.",
  };
  // Five questions go to both nodes. The others are about NEAR's receipt and our own record.
  const twice = ["payout", "sender", "box", "debt", "rest"];
  const marks = (name) =>
    twice.includes(name)
      ? { ok: "Both nodes", open: "Not answered twice", wrong: "Does not match" }
      : { ok: "NEAR's receipt", open: name === "node" ? "No answer" : "Missing", wrong: "Does not match" };

  const element = (tag, style, text) => {
    const node = document.createElement(tag);
    if (style) node.className = style;
    node.textContent = text;
    return node;
  };
  const lineFor = ({ name, state, text }) => {
    const item = element("li", state, "");
    item.append(element("strong", "", marks(name)[state]), " " + text);
    return item;
  };

  const button = $("ask");
  button.disabled = false;
  button.addEventListener("click", async () => {
    button.disabled = true;
    $("answers").textContent = "Asking…";
    const found = await verdict(records, receipts, voices());
    const asked = utc(Math.floor(Date.now() / 1000));
    const parts = found.entries.flatMap(({ lines }, i) => {
      const list = element("ul", "answers", "");
      list.append(...lines.map(lineFor));
      return [element("h4", "", `Repayment of ${utc(records[i].rescue.time)}`), list];
    });
    const result = element("p", "outcome", `${words[found.word]} Asked at ${asked}.`);
    result.dataset.word = found.word;
    $("answers").replaceChildren(
      result,
      ...found.twice.map((text) => element("p", "", text + ".")),
      ...parts,
    );
    button.disabled = false;
    button.textContent = "Ask again";
  });
})();
