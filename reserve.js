// The record of live rescues: what makes an entry acceptable, and how its values read. No DOM, no network.
// It shows what evidence/rescues.js holds and nothing else. tools/rescue-record.mjs applies the same checks first.
(() => {
  const VUSDT = "0xfd5840cd36d94d7229439859c0112a4185bc0255";
  // NEAR's Omni Bridge on BNB Chain, as named in https://github.com/Near-One/omni-bridge
  const BRIDGE = "0x073c8a225c8cf9d3f9157f5c1a1dbe02407f5720";
  const isAddress = (v) => typeof v === "string" && /^0x[0-9a-f]{40}$/.test(v) && !/^0x0+$/.test(v);
  const isHash = (v) => typeof v === "string" && /^0x[0-9a-f]{64}$/.test(v);
  const isAmount = (v) => typeof v === "string" && /^(0|[1-9]\d{0,40})$/.test(v);
  const isWhole = (v) => Number.isSafeInteger(v) && v > 0;

  // Why an entry cannot be shown. An empty list means that it adds up. It does not mean that it is on the chain:
  // `node tools/rescue-record.mjs check` compares it with the receipts, and so does the judges' page.
  function problems(r) {
    const { payout: p, rescue: s } = r ?? {};
    if (
      !p || !s || ![r.borrower, r.market, r.box, r.factory, p.from, s.caller].every(isAddress) ||
      ![p.tx, s.tx].every(isHash) || ![p.amount, s.repaid, s.returned].every(isAmount) ||
      ![p.block, p.time, s.block, s.time].every(isWhole) || typeof r.note !== "string" || !r.note.trim() ||
      !(r.orderedAt === undefined || isWhole(r.orderedAt))
    ) return ["a field is missing or malformed"];
    const found = [];
    const check = (ok, text) => ok || found.push(text);
    check(r.market === VUSDT, "the market is not Venus USDT");
    check(p.from !== r.borrower, "the borrower paid the box, which proves nothing about a reserve");
    check(![r.borrower, r.market, r.factory, p.from].includes(r.box), "the box is also another party");
    check(p.tx !== s.tx, "the payout and the repayment are the same transaction");
    check(p.block <= s.block && p.time <= s.time, "the repayment comes before the payout");
    check(BigInt(s.repaid) > 0n, "nothing was repaid");
    check(BigInt(s.repaid) + BigInt(s.returned) >= BigInt(p.amount), "part of the payout is unaccounted for");
    check(
      r.orderedAt === undefined || (r.orderedAt <= p.time && p.time - r.orderedAt < 86_400),
      "the order and the payout do not fit together",
    );
    return found.length > 0 ? found : disorder(r);
  }
  // The watcher's own part: the block of its decision, the ceiling of its order, and when it saw each step. An entry has all
  // of it or nothing. The same checks as in tools/rescue-record.mjs.
  function disorder({ orderedAt, order, seen, payout, rescue }) {
    if (order === undefined && seen === undefined) return [];
    const { accepted = orderedAt, credit, called = credit, settled } = seen ?? {};
    if (
      !isWhole(order?.block) || !isAmount(order.ceiling) || order.ceiling === "0" ||
      ![orderedAt, accepted, credit, called, settled].every(isWhole)
    ) return ["the watcher's part is incomplete"];
    const found = [];
    if (order.block >= payout.block) found.push("the payout is older than the decision");
    if (BigInt(order.ceiling) < BigInt(payout.amount)) found.push("the payout is above its ceiling");
    // Two clocks are at work here, and a few seconds between them are normal.
    const steps = [orderedAt, accepted, payout.time, credit, called, rescue.time, settled];
    if (steps.some((at, i) => i > 0 && at < steps[i - 1] - 10)) found.push("the times are out of order");
    return found;
  }

  // Four decimals at most, rounded down, so no figure is ever larger than the real one.
  function usdt(atomic) {
    const units = BigInt(atomic) / 10n ** 14n;
    const rest = (units % 10_000n).toString().padStart(4, "0").replace(/0{1,2}$/, "");
    return (units / 10_000n).toString().replace(/\B(?=(\d{3})+$)/g, ",") + "." + rest + " USDT";
  }
  const utc = (seconds) => new Date(seconds * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const short = (hex) => hex.slice(0, 8) + "…" + hex.slice(-6);
  const page = (kind, id) => `https://bscscan.com/${kind}/${id}`;

  // Seconds from our order to the money in the box, and from there to the lower debt. Money that waits in the box helps
  // no loan, so `total` runs to the repayment. Without the time of the order there is no total.
  function seconds(r) {
    const settle = r.rescue.time - r.payout.time;
    if (r.orderedAt === undefined) return { settle };
    return { arrive: r.payout.time - r.orderedAt, settle, total: r.rescue.time - r.orderedAt };
  }

  // Every step after the order that somebody saw, in seconds. The chain dates the two blocks, the watcher's own clock the
  // rest. An entry without the watcher's part has no steps.
  function steps({ orderedAt, seen, payout, rescue }) {
    if (orderedAt === undefined || seen === undefined) return [];
    return [
      ["accepted by NEAR", seen.accepted],
      ["payout in a block", payout.time],
      ["payout final", seen.credit],
      ["box called", seen.called], // missing if somebody else made the box repay
      ["repayment in a block", rescue.time],
      ["repayment final", seen.settled],
    ].filter(([, at]) => at !== undefined).map(([what, at]) => [what, at - orderedAt]);
  }

  // Our slowest rescue in seconds, among the entries that have the time of their order.
  function slowest(records) {
    const totals = records.map((r) => seconds(r).total).filter((s) => s !== undefined);
    return totals.length === 0 ? undefined : Math.max(...totals);
  }

  // How long a rescue takes in the replay. Without a measurement it is a round number of our own. With one it is our
  // slowest rescue, plus the 3 seconds that pass between two looks at the loan, on the 5-second steps of the slider.
  function pace(records) {
    const slow = slowest(records);
    return slow === undefined
      ? { seconds: 60, measured: false }
      : { seconds: Math.ceil((slow + 3) / 5) * 5, measured: true };
  }

  globalThis.NightkeelReserve = Object.freeze({
    BRIDGE,
    problems,
    usdt,
    utc,
    short,
    page,
    seconds,
    steps,
    slowest,
    pace,
  });
})();
