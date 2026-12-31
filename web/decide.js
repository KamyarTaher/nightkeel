// "Can you tell what is left?" One public deposit, one public payment, a decision, and two reserves that both fit them. One
// assumption makes the difference, and the visitor can take it away. Every figure comes from follow() in model.js, which
// web/test/model.test.mjs compares with the watcher's own decisions. It is a model.
(() => {
  const m = globalThis.NightkeelModel;
  const { animate, boat } = globalThis.NightkeelDraw;
  const $ = (id) => document.getElementById(id);
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const dollars = (wei) => Number(wei) / Number(m.WAD);
  const { reserves, fall } = m.PAIR;
  const runs = reserves.map((reserve) => m.follow(reserve, fall));
  const [first] = runs[0].payments;
  const fell = (weighted) => `Price −${Math.round(m.fallOf(weighted) / 100)}%`;

  // --- What everyone sees after the first payment ---

  function drawSeen() {
    boat($("seen"), {
      weighted: dollars(first.weighted),
      debt: dollars(first.debt),
      keel: 0,
      drop: 0,
      ghost: 0,
      known: false,
      heading: fell(first.weighted),
      below: "as everyone sees it",
      labels: {
        weighted: m.money(first.weighted),
        debt: m.money(first.debt),
        gap: m.money(first.weighted - first.debt),
      },
    });
  }

  // --- The two loans behind it. One fall of the price for both, and each pays when its own health asks for it ---

  const [top, bottom] = [first.weighted, runs[0].weighted].map(dollars);
  const pictures = runs.map((run) => ({
    run,
    debt: dollars(first.debt),
    keel: dollars(run.payments[0].left),
  }));
  let level = top;

  function drawRuns() {
    const done = level === bottom;
    for (const [i, { run, debt, keel }] of pictures.entries()) {
      const show = (value, exact) => m.money(done ? exact : m.usd(Math.round(value)));
      boat($("run-" + i), {
        weighted: level,
        debt,
        keel: Math.min(keel, debt),
        drop: 0,
        ghost: 0,
        known: true,
        heading: `Price −${Math.round((1 - level / dollars(m.weightedOf(m.openLoan()))) * 100)}%`,
        below: `It held ${m.money(run.reserve)}`,
        labels: {
          weighted: show(level, run.weighted),
          debt: show(debt, run.debt),
          gap: show(Math.abs(level - debt), run.shortfall > 0n ? run.shortfall : run.liquidity),
          keel: show(keel, run.left),
          keelNote: "left",
        },
      });
    }
  }

  function play() {
    let last = 0;
    animate("runs", still.matches ? 0 : 3200, (t) => {
      // The last part is for the last payment to be seen.
      level = t < 0.9 ? top + (bottom - top) * t / 0.9 : bottom;
      const follow = t === 1 ? 1 : Math.min(1, (t - last) * 3200 / 90);
      last = t;
      for (const picture of pictures) {
        const paid = picture.run.payments.filter(({ weighted }) => dollars(weighted) >= level).at(-1);
        picture.debt += (dollars(paid.debt) - picture.debt) * follow;
        picture.keel += (dollars(paid.left) - picture.keel) * follow;
      }
      drawRuns();
    });
  }

  // --- The decision ---

  const [few, many] = reserves.map(m.money);
  const verdicts = {
    floats: `If the reserve held ${many}, yes. If it held ${few}, no.`,
    sinks: `If the reserve held ${few}, yes. If it held ${many}, no.`,
    unknown:
      "Right. An outsider cannot tell from the first payment alone if the reserve may have held funds already.",
  };
  for (const button of document.querySelectorAll("[data-answer]")) {
    button.addEventListener("click", () => {
      for (const other of document.querySelectorAll("[data-answer]")) {
        other.setAttribute("aria-pressed", String(other === button));
      }
      const opened = $("answer").hidden;
      $("answer").hidden = false;
      $("answer-text").textContent = verdicts[button.dataset.answer];
      if (!opened) return;
      play();
      $("answer").scrollIntoView({ block: "nearest", behavior: still.matches ? "auto" : "smooth" });
    });
  }

  // --- And without the assumption that something may have been there before ---

  function assume() {
    const all = document.querySelector('[name="assume"]:checked').value === "all";
    for (const part of document.querySelectorAll("[data-when]")) {
      part.hidden = (part.dataset.when === "all") !== all;
    }
    $("fit-1").hidden = all;
    $("ruled-out").hidden = !all;
    if (!$("answer").hidden) drawRuns();
  }
  for (const input of document.querySelectorAll('[name="assume"]')) input.addEventListener("change", assume);

  function draw() {
    drawSeen();
    if (!$("answer").hidden) drawRuns();
  }
  new ResizeObserver(draw).observe(document.body);
  document.fonts?.ready.then(draw);
})();
