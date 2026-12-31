// The first picture: one loan at three moments. All figures come from model.js. Nothing here talks to a network or a wallet.
(() => {
  const m = globalThis.NightkeelModel;
  const { animate, stop, ease, boat } = globalThis.NightkeelDraw;
  const { pay } = globalThis.NightkeelRule;
  const $ = (id) => document.getElementById(id);
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const dollars = (wei) => Number(wei) / Number(m.WAD);
  const round = (value) => m.money(m.usd(Math.round(value)));

  // The run as a row of moments. The water falls to a payment, the payment is made, and so on until the last fall.
  const { reserve, payments, debt, left, weighted, liquidity } = m.follow(m.STORY.reserve, m.STORY.fall);
  const calm = m.openLoan();
  const moment = (weighted, debt, left, more) => ({
    weighted: dollars(weighted),
    debt: dollars(debt),
    keel: dollars(left < debt ? left : debt),
    ghost: 0,
    ...more,
  });
  const run = [moment(m.weightedOf(calm), calm.debt, reserve)];
  for (const [i, p] of payments.entries()) {
    const before = i === 0 ? { debt: calm.debt, left: reserve } : payments[i - 1];
    run.push(
      moment(p.weighted, before.debt, before.left),
      moment(p.weighted, p.debt, p.left, { paid: true }),
    );
  }
  const short = m.money(m.account({ ...calm, fallBps: m.STORY.fall }).shortfall);
  run.push(moment(weighted, debt, left, { ghost: dollars(calm.debt) }));

  const [first, second] = payments;
  if (payments.length !== 2) throw Error("The words of this picture are about two payments");
  const health = (value) => "Health " + value.toFixed(2);
  const beats = [
    { at: 0, heading: "Today", below: health(m.account(calm).health), text: $("story-text").textContent },
    {
      at: 2,
      heading: `Price −${m.fallOf(first.weighted) / 100}%`,
      below: "Health now " + (dollars(first.weighted) / dollars(first.debt)).toFixed(2),
      text: `At health ${(pay / 100).toFixed(2)} the reserve pays ${m.money(first.amount)}. The debt is now ${
        m.money(first.debt)
      }. What is left in the reserve is not published.`,
    },
    {
      at: run.length - 1,
      heading: `Price −${m.STORY.fall / 100}%`,
      below: health(dollars(weighted) / dollars(debt)),
      text: `The reserve paid a second time, ${m.money(second.amount)}. Still afloat, with ${
        m.money(liquidity)
      } of room. Without the reserve the loan would be ${short} short.`,
    },
  ];

  const view = { ...run[0], drop: 0 };
  let [shown, here] = [0, 0]; // the beat that the words are about, and the moment that the picture has reached

  function draw() {
    const { heading, below } = beats[shown];
    boat($("story"), {
      ...view,
      known: true,
      heading,
      below,
      labels: {
        weighted: round(view.weighted),
        debt: round(view.debt),
        gap: round(Math.abs(view.weighted - view.debt)),
        keel: round(view.keel),
        keelNote: here === 0 ? "in reserve" : "left",
        ghost: `${short} short without it`,
      },
    });
  }

  // Moves some values of the picture. `then` runs when they have arrived.
  function move(to, ms, then) {
    const from = { ...view };
    animate("story", still.matches ? 0 : ms, (t) => {
      for (const key of Object.keys(to)) view[key] = from[key] + (to[key] - from[key]) * ease(t);
      draw();
    }, then);
  }

  function tell(index) {
    shown = index;
    $("story-text").textContent = beats[index].text;
    for (const button of document.querySelectorAll("[data-beat]")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.beat) === index));
    }
  }

  // Forward, moment by moment: the water falls first, then the payment drops off the keel, and only then the boat rises.
  function show(index, then) {
    const goal = beats[index].at;
    if (here >= goal) {
      const { weighted, debt, keel, ghost } = run[goal];
      here = goal;
      tell(index);
      view.ghost = ghost;
      move({ weighted, debt, keel, drop: 0 }, 700, then);
      return;
    }
    const next = run[here + 1];
    const arrive = () => {
      here++;
      const beat = beats.findIndex(({ at }) => at === here);
      if (beat > shown) tell(beat);
      view.ghost = next.ghost;
      if (here < goal) show(index, then);
      else move({}, 0, then);
    };
    if (!next.paid) {
      if (here > 0 && index > shown) tell(index);
      move({ weighted: next.weighted }, 650, arrive);
      return;
    }
    move({ drop: 1 }, 300, () => {
      Object.assign(view, { drop: 0, debt: next.debt, keel: next.keel });
      arrive();
    });
  }

  let timer;
  for (const button of document.querySelectorAll("[data-beat]")) {
    button.addEventListener("click", () => {
      clearTimeout(timer);
      stop("story");
      // An animation that was cut short continues from its last whole moment.
      Object.assign(view, { ...run[here], drop: 0 });
      show(Number(button.dataset.beat));
    });
  }
  // Told once when the picture comes into view, in about five seconds. Any of the three buttons takes over.
  if (!still.matches) {
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      timer = setTimeout(() => show(1, () => timer = setTimeout(() => show(2), 1300)), 900);
    }, { threshold: 0.6 });
    seen.observe($("story"));
  }

  // --- The real loans in our model, and the reserve that covers their largest shortfall ---

  const { bands } = globalThis.NightkeelDecember;
  const count = (share, group) => bands.filter((b) => b.upTo <= share).reduce((sum, b) => sum + b[group], 0);
  const [loans, usdt] = [count(100, "all"), count(100, "usdt")];
  function flood() {
    const share = Number($("share").value);
    for (const group of document.querySelectorAll("#fleet [data-up-to]")) {
      group.classList.toggle("afloat", Number(group.dataset.upTo) <= share);
    }
    $("flood").setAttribute("width", share * 10);
    for (const end of ["x1", "x2"]) $("shore").setAttribute(end, share * 10);
    $("share-out").textContent = share + "%";
    const [some, few] = [count(share, "all"), count(share, "usdt")];
    $("share-text").textContent = share === 0
      ? `Without a reserve, every one of these ${loans} loans falls short in our model.`
      : some === loans
      ? `A reserve of ${share}% of the debt covers the largest shortfall of all ${loans} loans. Only ${usdt} of them owe USDT and nothing else.`
      : `A reserve of ${share}% of the debt covers the largest shortfall of ${some} of the ${loans} loans, and of ${few} of the ${usdt} that owe USDT only.`;
  }
  for (const control of document.querySelectorAll(".share")) control.hidden = false;
  $("share").addEventListener("input", flood);

  new ResizeObserver(draw).observe(document.body);
  document.fonts?.ready.then(draw);
})();
