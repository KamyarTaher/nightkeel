// The simulator and the replay. All figures come from model.js. Nothing here talks to a network or a wallet.
(() => {
  const m = globalThis.NightkeelModel;
  const { money } = m;
  const { add, line, measure, blank, animate, stop: halt, ease, boat } = globalThis.NightkeelDraw;
  const prices = globalThis.NightkeelPrices;
  const orderAt = globalThis.NightkeelRule.pay / 100;
  const $ = (id) => document.getElementById(id);
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  // --- Small helpers ---

  const quote = (price) => "$" + price.toFixed(2);
  const dollars = (wei) => Number(wei) / Number(m.WAD);
  const clock = (second) => new Date((prices.start + second) * 1000).toISOString();
  const time = (second, seconds = true) => clock(second).slice(11, seconds ? 19 : 16);

  function span(seconds) {
    if (seconds < 600) return seconds + " s";
    const minutes = Math.round(seconds / 60);
    return minutes < 120 ? minutes + " min" : Math.floor(minutes / 60) + " h " + (minutes % 60) + " min";
  }

  // --- Rescue a loan ---

  let loan = m.openLoan();
  let result = "";
  const view = { weighted: 1250, debt: 1000, keel: 200, drop: 0 };
  const reserve = () => m.usd($("reserve").value);
  const asBorrower = () => document.querySelector('[name="view"]:checked').value === "borrower";

  // The reserve hangs on the loan until it is paid out, reclaimed, or used.
  const keelOf = () => loan.debt === m.usd(1000) && loan.borrower === 0n ? dollars(reserve()) : 0;

  function drawBoat() {
    const known = asBorrower() || loan.box > 0n;
    // While the drawing moves its numbers move with it. At rest they are exact.
    const moving = view.weighted !== dollars(m.weightedOf(loan)) || view.debt !== dollars(loan.debt);
    const show = (value, exact) => money(moving ? m.usd(Math.round(value)) : exact);
    const { liquidity, shortfall } = m.account(loan);
    const breaks = m.breakingFall(loan.debt - (known ? effective() : 0n)) / 100;
    boat($("boat"), {
      ...view,
      known,
      heading: `Breaks past −${Math.round(breaks)}%`,
      below: loan.debt < m.usd(1000)
        ? "with less debt"
        : known && keelOf() > 0
        ? loan.box > 0n ? "counting the box" : "counting the reserve"
        : "as far as anyone can see",
      labels: {
        weighted: show(view.weighted, m.weightedOf(loan)),
        debt: show(view.debt, loan.debt),
        gap: show(Math.abs(view.debt - view.weighted), shortfall > 0n ? shortfall : liquidity),
        keel: money(reserve()),
        keelNote: loan.box > 0n ? "in the box" : "set aside",
      },
    });
  }

  // The part of the debt the reserve can still remove.
  const effective = () => keelOf() === 0 ? 0n : reserve() < loan.debt ? reserve() : loan.debt;

  function showLoan(ms = 0) {
    const { weighted, liquidity, shortfall, health } = m.account(loan);
    $("fall-out").textContent = $("fall").value + "%";
    $("reserve-out").textContent = money(reserve());
    $("l-debt").textContent = money(loan.debt);
    $("l-weighted").textContent = money(weighted);
    $("l-room-name").textContent = shortfall > 0n ? "Short by" : "Room";
    $("l-room").textContent = money(shortfall > 0n ? shortfall : liquidity);
    $("l-box").textContent = money(loan.box);
    $("l-borrower").textContent = money(loan.borrower);

    const refused = result === "refused";
    const open = loan.debt === m.usd(1000) && loan.borrower === 0n;
    const market = !asBorrower();
    $("reserve-field").hidden = market;
    $("reserve-unknown").hidden = !market;
    $("pay").textContent = market
      ? "Let the reserve pay into the rescue box"
      : `Pay ${money(reserve())} into the rescue box`;
    $("pay").disabled = !open || loan.box > 0n || reserve() === 0n;
    $("checked").disabled = loan.box === 0n || refused;
    $("reserve").disabled = !open || loan.box > 0n;
    $("refused").hidden = !refused;
    $("pay").classList.toggle("next", !$("pay").disabled && shortfall > 0n);
    $("checked").classList.toggle("next", !$("checked").disabled);
    $("reclaim").classList.toggle("next", refused);

    $("outcome").textContent = outcome(health, shortfall);
    const to = { weighted: dollars(weighted), debt: dollars(loan.debt), keel: keelOf(), drop: 0 };
    const from = { ...view };
    animate("boat", still.matches ? 0 : ms, (t) => {
      for (const key of Object.keys(to)) view[key] = from[key] + (to[key] - from[key]) * ease(t);
      drawBoat();
    });
  }

  function outcome(health, shortfall) {
    const short = money(shortfall);
    const state = shortfall > 0n
      ? `The loan is ${short} short and can be liquidated.`
      : `The loan has ${money(m.account(loan).liquidity)} of room.`;
    switch (result) {
      case "rescued":
        return shortfall > 0n
          ? `The price fell further. The debt is ${money(loan.debt)} and the loan is ${short} short again.`
          : `Rescued. The debt is ${money(loan.debt)}, with ${
            money(m.account(loan).liquidity)
          } of room. The caller earned nothing.`;
      case "refused": {
        const after = m.account(m.rescue(loan).loan);
        return `Refused, and nothing changed: the loan would still be ${money(after.shortfall)} short. The ${
          money(loan.box)
        } stays in the box until the borrower takes it back, or anyone repays the loan with it.`;
      }
      case "reclaimed":
        return `The borrower has the ${money(loan.borrower)} back. ${state}`;
      case "partial":
        return `Repaid anyway. The debt is ${money(loan.debt)}. ${state}`;
    }
    if (loan.box > 0n) {
      return `${money(loan.box)} landed in the box. Everyone can see it now, and the debt is still the same.`;
    }
    if (shortfall > 0n) return `Aground: ${short} short. Anyone may liquidate this loan now.`;
    if (health <= orderAt) {
      return `Health ${health.toFixed(2)}. At ${orderAt.toFixed(2)} the watcher orders the payout.`;
    }
    return `Afloat. Health ${health.toFixed(2)}, and a loan can be liquidated below 1.00.`;
  }

  function act(change, ms) {
    change();
    showLoan(ms);
  }

  $("fall").addEventListener("input", () => {
    if (result === "refused") result = "";
    loan = { ...loan, fallBps: Number($("fall").value) * 100 };
    showLoan();
  });
  $("reserve").addEventListener("input", () => showLoan());
  for (const input of document.querySelectorAll('[name="view"]')) {
    input.addEventListener("change", () => showLoan());
  }
  for (const button of document.querySelectorAll("[data-fall]")) {
    button.addEventListener("click", () =>
      act(() => {
        $("fall").value = button.dataset.fall;
        loan = { ...m.openLoan(), fallBps: Number(button.dataset.fall) * 100 };
        result = "";
      }, 1100));
  }
  $("pay").addEventListener("click", () => act(() => loan = { ...loan, box: reserve() }, 0));
  $("checked").addEventListener("click", () => {
    const done = m.rescueChecked(loan, loan.box < loan.debt ? loan.box : loan.debt, 0n);
    if (done.reverted) {
      act(() => result = "refused", 0);
      return;
    }
    settle(done.loan, "rescued");
  });
  $("best-effort").addEventListener("click", () => settle(m.rescue(loan).loan, "partial"));
  $("reclaim").addEventListener("click", () => {
    act(() => {
      loan = m.reclaim(loan, "borrower").loan;
      result = "reclaimed";
    }, 700);
  });
  $("reset").addEventListener("click", () =>
    act(() => {
      loan = m.openLoan();
      result = "";
      $("fall").value = 0;
      $("reserve").value = 200;
    }, 700));

  // The keel drops first, then the loan shows its new depth.
  function settle(next, name) {
    if (still.matches) {
      act(() => {
        loan = next;
        result = name;
      }, 0);
      return;
    }
    for (const id of ["pay", "checked", "reclaim", "best-effort"]) $(id).disabled = true;
    animate("boat", 650, (t) => {
      view.drop = ease(t);
      drawBoat();
    }, () => {
      const bottom = view.debt - view.keel;
      loan = next;
      result = name;
      for (const id of ["reclaim", "best-effort"]) $(id).disabled = false;
      Object.assign(view, { debt: bottom, keel: 0, drop: 0 });
      showLoan();
    });
  }

  // --- Replay the crash ---

  const lows = m.decodeLows(prices);
  const records = m.recordLows(lows);
  const cache = {};
  function setOf(trigger) {
    if (!cache[trigger]) {
      const list = m.warnings(records, prices.firstClose, Number(trigger));
      cache[trigger] = { list, ...m.summary(list) };
    }
    return cache[trigger];
  }
  let set, chosen, rescue, replay;

  // Without a measurement the replay assumes a time, and draws it in magenta. With one it takes our slowest rescue.
  const { pace: paceOf, problems } = globalThis.NightkeelReserve;
  const pace = paceOf(globalThis.NightkeelRescues.filter((r) => problems(r).length === 0));
  $("delay").max = Math.max(1800, pace.seconds);
  $("delay").value = pace.seconds;
  $("delay-out").textContent = span(pace.seconds);
  const isMeasured = () => pace.measured && Number($("delay").value) === pace.seconds;

  function choose(index) {
    chosen = set.list[index];
    rescue = m.rescueOf(chosen, lows, m.usd(200));
    const delay = Number($("delay").value);
    const around = Math.max(75, Math.min(1800, Math.round(chosen.lead * 0.32)));
    const from = Math.max(0, chosen.triggered - around);
    const to = Math.min(lows.length - 1, chosen.liquidated + around);
    // The debt falls at the end of this time. A fall in the very second of the threshold comes too late.
    const lower = chosen.triggered + delay;
    replay = { from, to, now: to, lower, intime: lower < chosen.liquidated, delay };
    $("loan").value = index;
    $("loan-out").textContent = quote(chosen.price);
    $("time-slider").value = 1000;
    $("time").classList.toggle("real-pace", isMeasured());
    stop();
    showReplay();
    drawAll();
  }

  // Health of the loan with and without the rescue at one second of the replay.
  function healthAt(second) {
    const alone = lows[second] / 100 / chosen.price;
    const paid = second >= replay.lower && replay.intime;
    return { alone, helped: paid ? alone * 1000 / dollars(rescue.remaining) : alone, paid };
  }

  function showReplay() {
    const now = Math.round(replay.now);
    const { alone, helped } = healthAt(now);
    const gone = !replay.intime && now >= chosen.liquidated;
    $("r-time").textContent = time(now);
    $("r-price").textContent = quote(lows[now] / 100);
    $("r-alone").textContent = now >= chosen.liquidated ? "hit 1.00" : alone.toFixed(2);
    $("r-helped").textContent = gone ? "hit 1.00" : helped.toFixed(2);

    const left = chosen.lead - replay.delay;
    const [pay, rest] = [$("bar-pay"), $("bar-left")];
    pay.style.flexGrow = Math.min(replay.delay, chosen.lead);
    rest.style.flexGrow = Math.abs(left) || 0.001;
    pay.style.flexBasis = rest.style.flexBasis = 0;
    // The longest label that fits its part of the bar.
    const first = replay.intime ? replay.delay : chosen.lead;
    for (const label of [replay.intime ? " rescue" : " of warning", "", null]) {
      pay.textContent = label === null ? "" : span(first) + label;
      if (pay.scrollWidth <= pay.clientWidth) break;
    }
    rest.textContent = left > 0 ? span(left) + " left" : span(-left) + " too late";
    $("timebar").classList.toggle("late", !replay.intime);
    $("timebar").setAttribute(
      "aria-label",
      `${span(chosen.lead)} of warning, ${span(replay.delay)} for the rescue, ${rest.textContent}`,
    );
    $("replay-text").textContent = `A loan that can be liquidated below ${quote(chosen.price)} had ${
      span(chosen.lead)
    } of warning`;
    $("verdict").textContent = replay.intime
      ? `${money(rescue.payout)} of the debt is gone ${
        span(left)
      } before the loan could be liquidated. Its new limit is ${
        quote(rescue.newPrice)
      }. BNB never went below ${quote(records.at(-1)[1])}.`
      : left === 0
      ? "The debt falls in the same second as the price. That is too late."
      : `The debt falls ${span(-left)} too late. This loan could already be liquidated.`;
    drawReplay();
  }

  // The lowest and highest price of every pixel column, so no touch is lost on long loans.
  function pricePath(x, y, from, to, width) {
    const step = Math.max(1, Math.floor((to - from) / width));
    let path = "";
    for (let s = from; s <= to; s += step) {
      let [low, high] = [Infinity, 0];
      for (let i = s; i < Math.min(s + step, to + 1); i++) {
        low = Math.min(low, lows[i]);
        high = Math.max(high, lows[i]);
      }
      path += `${path ? "L" : "M"}${x(s).toFixed(1)} ${y(high / 100).toFixed(1)}`;
      if (low !== high) path += `L${x(s).toFixed(1)} ${y(low / 100).toFixed(1)}`;
    }
    return path;
  }

  function drawReplay() {
    const svg = $("replay");
    const { width, height } = blank(svg);
    if (width === 0) return;
    const { from, to, now, lower, intime } = replay;
    const [stroke, note] = isMeasured() ? ["s-line", "small strong"] : ["s-magenta", "note small"];
    const wide = width >= 620;
    const [left, right, top, bottom] = [wide ? 58 : 46, width - 13, 40, height - 38];
    const trigger = chosen.price * Number($("trigger").value);
    let [low, high] = [intime ? rescue.newPrice : chosen.price, trigger];
    for (let s = from; s <= to; s++) {
      low = Math.min(low, lows[s] / 100);
      high = Math.max(high, lows[s] / 100);
    }
    const room = (high - low) * 0.07;
    low -= room * 1.6;
    high += room;
    const x = (second) => left + (second - from) / (to - from) * (right - left);
    const y = (price) => bottom - (price - low) / (high - low) * (bottom - top);
    replay.x = { left, right };

    add(svg, "rect", { x: left, y: top, width: right - left, height: bottom - top, class: "f-sea" });
    const drops = intime && now >= lower;
    const step = drops ? x(lower) : right;
    add(svg, "rect", {
      x: left,
      y: y(trigger),
      width: step - left,
      height: y(chosen.price) - y(trigger),
      class: "f-shoal",
    });
    const ground = drops
      ? `M${left} ${y(chosen.price)}L${step} ${y(chosen.price)}L${step} ${y(rescue.newPrice)}L${right} ${
        y(rescue.newPrice)
      }`
      : `M${left} ${y(chosen.price)}L${right} ${y(chosen.price)}`;
    add(svg, "path", { d: `${ground}L${right} ${bottom}L${left} ${bottom}Z`, class: "f-land" });
    add(svg, "path", { d: ground, class: "f-none s-coast" });
    if (drops) line(svg, step, y(chosen.price), right, y(chosen.price), "s-limit");
    line(svg, left, y(trigger), right, y(trigger), "s-thin");

    add(
      svg,
      "text",
      { x: right - 8, y: y(trigger) - 8, "text-anchor": "end", class: "strong small halo" },
      wide ? `Ordered at ${quote(trigger)}` : quote(trigger),
    );
    add(
      svg,
      "text",
      { x: left + 10, y: y(chosen.price) + 20, class: "small" },
      wide ? `Liquidation below ${quote(chosen.price)}` : `Below ${quote(chosen.price)}`,
    );
    if (drops) {
      const label = wide ? `Now below ${quote(rescue.newPrice)}` : quote(rescue.newPrice);
      add(
        svg,
        "text",
        { x: right - 8, y: y(rescue.newPrice) + 20, "text-anchor": "end", class: "small strong" },
        label,
      );
    }

    // Time from the order to the lower debt, and on to the threshold of the loan without help.
    const row = 22;
    const marks = [[chosen.triggered, stroke]];
    if (now >= lower) marks.push([lower, stroke]);
    if (now >= chosen.liquidated) marks.push([chosen.liquidated, "s-thin"]);
    for (const [second, style] of marks) {
      if (second <= now) line(svg, x(second), row, x(second), y(lows[Math.min(second, to)] / 100), style);
    }
    if (now > chosen.triggered) {
      const end = Math.min(now, lower);
      measure(svg, x(chosen.triggered), row, x(end), row, stroke);
      const inside = x(end) - x(chosen.triggered) > 96;
      const label = add(svg, "text", {
        x: inside ? (x(chosen.triggered) + x(end)) / 2 : x(chosen.triggered) - 9,
        y: inside ? row - 8 : row + 5,
        "text-anchor": inside ? "middle" : "end",
        class: note,
      }, span(replay.delay) + " rescue");
      // On a phone the time alone has to do.
      if (!inside && x(chosen.triggered) - 9 < label.getComputedTextLength()) {
        label.textContent = span(replay.delay);
      }
    }
    if (intime && now > lower) {
      const end = Math.min(now, chosen.liquidated);
      measure(svg, x(lower), row, x(end), row, "s-line");
      if (now >= chosen.liquidated) {
        const inside = x(chosen.liquidated) - x(lower) > 84;
        add(svg, "text", {
          x: inside ? (x(lower) + x(chosen.liquidated)) / 2 : x(chosen.liquidated) + 9,
          y: inside ? row - 8 : row + 5,
          "text-anchor": inside ? "middle" : "start",
          class: "small strong",
        }, span(chosen.lead - replay.delay) + " left");
      }
    }

    add(svg, "path", { d: pricePath(x, y, from, Math.round(now), right - left), class: "f-none s-line" });
    const here = lows[Math.round(now)] / 100;
    add(svg, "circle", { cx: x(now), cy: y(here), r: 7, class: "f-paper" });
    add(svg, "circle", { cx: x(now), cy: y(here), r: 5, class: "f-ink" });

    // Scales in the border.
    const every =
      [30, 60, 120, 300, 600, 1200, 1800, 3600, 7200].find((s) =>
        (to - from) / s <= (right - left) / (wide ? 92 : 78)
      ) ?? 14400;
    let dark = Math.floor((prices.start + from) / every) % 2 === 0;
    for (let s = from; s < to; dark = !dark) {
      const next = Math.min(to, s + every - (prices.start + s) % every);
      if (dark) {
        add(svg, "rect", { x: x(s), y: bottom + 2, width: x(next) - x(s), height: 7, class: "f-ink" });
      }
      if (next < to && x(next) > left + 26 && x(next) < right - 26) {
        add(
          svg,
          "text",
          { x: x(next), y: bottom + 28, "text-anchor": "middle", class: "small muted" },
          time(next, every < 60),
        );
      }
      s = next;
    }
    const unit = [2, 5, 10, 20, 25, 50].find((p) => (high - low) / p <= (bottom - top) / 44) ?? 100;
    for (let p = Math.ceil(low / unit) * unit; p < high; p += unit) {
      add(svg, "text", { x: left - 14, y: y(p) + 5, "text-anchor": "end", class: "small muted" }, "$" + p);
      if ((p / unit) % 2 === 0) {
        const end = Math.max(top, y(p + unit));
        add(svg, "rect", { x: left - 9, y: end, width: 7, height: y(p) - end, class: "f-ink" });
      }
    }
    add(svg, "rect", {
      x: left - 10,
      y: top,
      width: right - left + 10,
      height: bottom - top + 10,
      class: "f-none s-thin",
    });
    add(svg, "rect", { x: left, y: top, width: right - left, height: bottom - top, class: "f-none s-thin" });
  }

  function stop() {
    halt("replay");
    $("play").textContent = "Replay";
    replay.playing = false;
  }

  // The whole window takes 14 seconds, whatever the loan.
  function play() {
    if (replay.playing) {
      stop();
      return;
    }
    const { from, to } = replay;
    const begin = replay.now >= to ? from : replay.now;
    replay.playing = true;
    $("play").textContent = "Pause";
    animate("replay", 14_000 * (to - begin) / (to - from), (t) => {
      replay.now = begin + (to - begin) * t;
      $("time-slider").value = Math.round((replay.now - from) / (to - from) * 1000);
      showReplay();
    }, stop);
  }

  // --- Every loan at once ---

  const depths = [[10, "10 s"], [60, "1 min"], [600, "10 min"], [3600, "1 h"], [36_000, "10 h"]];

  function drawAll() {
    const svg = $("all");
    const { width, height } = blank(svg);
    const delay = Number($("delay").value);
    const late = set.missed(delay);
    $("all-text").textContent = late === 0
      ? `None of the ${set.cases} loans would have been repaid too late`
      : `${late} of ${set.cases} loans would have been repaid too late`;
    if (width === 0) return;
    const wide = width >= 620;
    const [left, right, top, bottom] = [wide ? 58 : 50, width - 13, 12, height - 38];
    const list = set.list;
    const [first, last] = [list[0].price, list.at(-1).price];
    const x = (price) => left + (price - first) / (last - first) * (right - left);
    const y = (seconds) =>
      bottom - (Math.log10(seconds) - 0.85) / (Math.log10(43_200) - 0.85) * (bottom - top);
    set.x = { left, right, first, last };

    add(svg, "rect", { x: left, y: top, width: right - left, height: bottom - top, class: "f-paper" });
    let curve = "";
    for (const c of list) curve += `${curve ? "L" : "M"}${x(c.price).toFixed(1)} ${y(c.lead).toFixed(1)}`;
    add(svg, "path", { d: `${curve}L${right} ${bottom}L${left} ${bottom}Z`, class: "f-sea" });
    for (const [seconds, label] of depths) {
      line(svg, left, y(seconds), right, y(seconds), "s-grid");
      add(svg, "text", { x: left - 9, y: y(seconds) + 5, "text-anchor": "end", class: "small muted" }, label);
    }
    add(svg, "rect", {
      x: left,
      y: y(delay),
      width: right - left,
      height: bottom - y(delay),
      class: isMeasured() ? "f-shade" : "f-wash",
    });
    line(svg, left, y(delay), right, y(delay), isMeasured() ? "s-line" : "s-magenta");
    add(svg, "path", { d: curve, class: "f-none s-line" });
    add(
      svg,
      "text",
      {
        x: right - 8,
        y: y(delay) + 19,
        "text-anchor": "end",
        class: isMeasured() ? "small strong" : "note small",
      },
      wide ? `Too late below this line: the rescue takes ${span(delay)}` : `Too late below ${span(delay)}`,
    );

    const [cx, cy] = [x(chosen.price), y(chosen.lead)];
    add(svg, "circle", { cx, cy, r: 8, class: "f-paper" });
    add(svg, "circle", { cx, cy, r: 6, class: "f-ink" });
    const above = cy > top + 44;
    const flip = cx > (left + right) / 2;
    if (above) line(svg, cx, top + 6, cx, cy - 8, "s-thin");
    const warning = add(svg, "text", {
      x: cx + (flip ? -9 : 9),
      y: above ? top + 20 : cy + 28,
      "text-anchor": flip ? "end" : "start",
      class: "strong halo",
    }, `${span(chosen.lead)} of warning`);
    if (flip && cx - 9 - warning.getComputedTextLength() < left + 4) {
      warning.setAttribute("text-anchor", "start");
      warning.setAttribute("x", left + 6);
    }

    for (let p = Math.ceil(first / 10) * 10; p < last; p += 10) {
      if (x(p) < left + 20 || x(p) > right - 20) continue;
      line(svg, x(p), bottom, x(p), bottom + 6, "s-thin");
      if (wide || p % 20 === 0) {
        add(svg, "text", { x: x(p), y: bottom + 25, "text-anchor": "middle", class: "small muted" }, "$" + p);
      }
    }
    line(svg, left, bottom, right, bottom, "s-thin");
  }

  function fillTable() {
    const delay = Number($("delay").value);
    $("late-head").textContent = span(delay);
    const rows = [...$("trigger").options].map(({ value }) => {
      const s = setOf(value);
      const row = document.createElement("tr");
      if (value === $("trigger").value) row.setAttribute("aria-current", "true");
      const late = s.missed(delay);
      const cells = [
        Number(value).toFixed(2),
        s.cases,
        span(s.shortest),
        span(s.tenth),
        span(s.median),
        late,
      ];
      cells.forEach((text, i) => {
        const cell = document.createElement(i ? "td" : "th");
        if (!i) cell.scope = "row";
        cell.textContent = text;
        row.append(cell);
      });
      return row;
    });
    $("summary").tBodies[0].replaceChildren(...rows);
  }

  function chooseTrigger() {
    set = setOf($("trigger").value);
    $("loan").max = set.list.length - 1;
    choose(set.list.findIndex((c) => c.lead === set.shortest));
    fillTable();
  }

  $("trigger").value = String(orderAt);
  $("trigger").addEventListener("change", chooseTrigger);
  function setDelay() {
    $("delay-out").textContent = span(Number($("delay").value));
    choose(Number($("loan").value));
    fillTable();
  }
  $("delay").addEventListener("input", setDelay);
  for (const button of document.querySelectorAll("[data-delay]")) {
    button.addEventListener("click", () => {
      $("delay").value = button.dataset.delay;
      setDelay();
    });
  }
  $("loan").addEventListener("input", () => choose(Number($("loan").value)));
  $("worst").addEventListener("click", () => choose(set.list.findIndex((c) => c.lead === set.shortest)));
  $("play").addEventListener("click", play);
  $("time-slider").addEventListener("input", () => {
    stop();
    replay.now = replay.from + (replay.to - replay.from) * Number($("time-slider").value) / 1000;
    showReplay();
  });

  // --- Pointing at a chart ---

  function tip(node, plot, px, py, lines) {
    node.replaceChildren(...lines.map((text, i) => {
      const part = document.createElement(i ? "div" : "strong");
      part.textContent = text;
      return part;
    }));
    node.hidden = false;
    const box = plot.getBoundingClientRect();
    const x = px + 14 + node.offsetWidth > box.width ? px - 14 - node.offsetWidth : px + 14;
    node.style.transform = `translate(${Math.max(0, x)}px, ${Math.max(0, py - node.offsetHeight - 10)}px)`;
  }
  const inside = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };

  $("replay").addEventListener("pointermove", (event) => {
    if (replay.playing) return;
    const [px, py] = inside(event);
    const { left, right } = replay.x;
    if (px < left || px > right) {
      $("replay-tip").hidden = true;
      return;
    }
    const second = Math.round(replay.from + (px - left) / (right - left) * (replay.to - replay.from));
    const { alone, helped, paid } = healthAt(second);
    const lines = [quote(lows[second] / 100), time(second) + " UTC", `Health alone ${alone.toFixed(2)}`];
    if (paid) lines.push(`With the reserve ${helped.toFixed(2)}`);
    tip($("replay-tip"), $("replay"), px, py, lines);
  });
  const nearest = (event) => {
    const [px, py] = inside(event);
    const { left, right, first, last } = set.x;
    const price = first + Math.min(1, Math.max(0, (px - left) / (right - left))) * (last - first);
    let best = 0;
    for (const [i, c] of set.list.entries()) {
      if (Math.abs(c.price - price) < Math.abs(set.list[best].price - price)) best = i;
    }
    return [best, px, py];
  };
  $("all").addEventListener("pointermove", (event) => {
    const [index, px, py] = nearest(event);
    const c = set.list[index];
    tip($("all-tip"), $("all"), px, py, [
      span(c.lead) + " of warning",
      `Liquidated below ${quote(c.price)}`,
      `Ordered ${time(c.triggered)} UTC`,
    ]);
  });
  $("all").addEventListener("click", (event) => {
    choose(nearest(event)[0]);
    document.querySelector(".replay-figure").scrollIntoView({
      block: "start",
      behavior: still.matches ? "auto" : "smooth",
    });
  });
  for (const id of ["replay", "all"]) {
    $(id).addEventListener("pointerleave", () => $(id + "-tip").hidden = true);
  }

  chooseTrigger();
  showLoan();
  new ResizeObserver(() => {
    drawBoat();
    drawReplay();
    drawAll();
  }).observe(document.body);
  document.fonts?.ready.then(() => {
    drawBoat();
    drawReplay();
    drawAll();
  });
})();
