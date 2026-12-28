// Draws the page. All figures come from model.js. Nothing here talks to a network or a wallet.
(() => {
  const m = globalThis.NightkeelModel;
  const prices = globalThis.NightkeelPrices;
  const $ = (id) => document.getElementById(id);
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  // --- Small helpers ---

  function money(wei) {
    const cents = (wei * 100n + m.WAD / 2n) / m.WAD;
    const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+$)/g, ",");
    return "$" + whole + (cents % 100n === 0n ? "" : "." + (cents % 100n).toString().padStart(2, "0"));
  }
  const quote = (price) => "$" + price.toFixed(2);
  const dollars = (wei) => Number(wei) / Number(m.WAD);
  const clock = (second) => new Date((prices.start + second) * 1000).toISOString();
  const time = (second, seconds = true) => clock(second).slice(11, seconds ? 19 : 16);

  function span(seconds) {
    if (seconds < 600) return seconds + " s";
    const minutes = Math.round(seconds / 60);
    return minutes < 120 ? minutes + " min" : Math.floor(minutes / 60) + " h " + (minutes % 60) + " min";
  }

  function add(parent, name, attributes = {}, text) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }
  const line = (parent, x1, y1, x2, y2, style) => add(parent, "line", { x1, y1, x2, y2, class: style });

  // A distance with a stroke at both ends.
  function measure(parent, x1, y1, x2, y2, style) {
    line(parent, x1, y1, x2, y2, style);
    const [dx, dy] = x1 === x2 ? [5, 0] : [0, 5];
    line(parent, x1 - dx, y1 - dy, x1 + dx, y1 + dy, style);
    line(parent, x2 - dx, y2 - dy, x2 + dx, y2 + dy, style);
  }

  function blank(svg) {
    const { width, height } = svg.getBoundingClientRect();
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.replaceChildren();
    return { width, height };
  }

  // One running animation per name. Calls draw(0..1).
  const running = {};
  function animate(name, ms, draw, done) {
    cancelAnimationFrame(running[name]);
    if (ms <= 0) {
      draw(1);
      done?.();
      return;
    }
    const start = performance.now();
    const frame = (now) => {
      const t = Math.min(1, Math.max(0, now - start) / ms);
      draw(t);
      if (t < 1) running[name] = requestAnimationFrame(frame);
      else done?.();
    };
    running[name] = requestAnimationFrame(frame);
  }
  const ease = (t) => t * t * (3 - 2 * t);

  // --- Rescue a loan ---

  let loan = m.openLoan();
  let result = "";
  const view = { weighted: 1250, debt: 1000, keel: 200, drop: 0 };
  const reserve = () => m.usd($("reserve").value);
  const asBorrower = () => document.querySelector('[name="view"]:checked').value === "borrower";

  // The reserve hangs on the loan until it is paid out, reclaimed, or used.
  const keelOf = () => loan.debt === m.usd(1000) && loan.borrower === 0n ? dollars(reserve()) : 0;

  function drawBoat() {
    const svg = $("boat");
    const { width, height } = blank(svg);
    if (width === 0) return;
    const wide = width >= 560;
    const band = 13;
    const [left, right, top, bottom] = [band, width - band, band, height - band];
    const sea = top + (bottom - top) * (wide ? 0.27 : 0.31);
    const perDollar = (bottom - sea) / 1500;
    const y = (value) => sea + value * perDollar;
    const middle = width * (wide ? 0.5 : 0.46);
    const scale = Math.min(1, width / 700);
    const bed = y(view.weighted);
    const keelBottom = y(view.debt);
    const aground = view.debt - view.weighted;
    // While the drawing moves its numbers move with it. At rest they are exact.
    const moving = view.weighted !== dollars(m.weightedOf(loan)) || view.debt !== dollars(loan.debt);
    const show = (value, exact) => money(moving ? m.usd(Math.round(value)) : exact);

    add(svg, "rect", { x: 0, y: 0, width, height, class: "f-paper" });
    add(svg, "rect", { x: left, y: sea, width: right - left, height: bottom - sea, class: "f-sea" });
    line(svg, left, sea, right, sea, "s-thin");

    // Flat under the boat, so the depth can be read off the scale.
    const reach = Math.min(190, width * 0.27);
    const [port, starboard] = [middle - reach, middle + reach];
    const shore = (lift) => {
      const flat = bed - lift;
      const [a, b] = [port - left, right - starboard];
      return `M${left} ${flat - 9}C${left + a * 0.35} ${flat - 15} ${
        port - a * 0.45
      } ${flat} ${port} ${flat}` +
        `L${starboard} ${flat}C${starboard + b * 0.4} ${flat} ${right - b * 0.4} ${flat - 14} ${right} ${
          flat - 6
        }` +
        `L${right} ${bottom}L${left} ${bottom}Z`;
    };
    const defs = add(svg, "defs");
    add(add(defs, "clipPath", { id: "in-water" }), "rect", {
      x: left,
      y: sea,
      width: right - left,
      height: bottom - sea,
    });
    add(add(defs, "clipPath", { id: "in-ground" }), "path", { d: shore(0) });
    add(svg, "path", { d: shore(24), class: "f-shoal", "clip-path": "url(#in-water)" });

    const heel = Math.max(0, Math.min(4.5, aground / 60));
    const tilt = `rotate(${heel} ${middle} ${sea})`;
    const boat = add(svg, "g", { transform: tilt });
    const ground = add(svg, "g");
    add(ground, "path", { d: shore(0), class: "f-land s-coast" });
    const buried = add(add(svg, "g", { "clip-path": "url(#in-ground)" }), "g", { transform: tilt });

    const at = (x, dy) => `${middle + x * scale} ${sea + dy * scale}`;
    const spread = Math.max(0, view.keel);
    const finBottom = keelBottom - spread * perDollar;
    const fin = `M${middle - 34 * scale} ${sea + 26 * scale}L${middle + 30 * scale} ${sea + 26 * scale}` +
      `L${middle + 15 * scale} ${finBottom}L${middle - 15 * scale} ${finBottom}Z`;
    const bulbHeight = spread * perDollar;
    const bulbTop = finBottom + view.drop * 34;
    const [nose, tail] = [(74 + spread / 9) * scale, (92 + spread / 6) * scale];
    const bulb = `M${middle - tail} ${bulbTop + bulbHeight * 0.62}` +
      `C${middle - tail * 0.5} ${bulbTop + bulbHeight * 0.12} ${middle - 30 * scale} ${bulbTop} ${
        middle + nose * 0.2
      } ${bulbTop}C${middle + nose * 0.86} ${bulbTop} ${middle + nose} ${bulbTop + bulbHeight * 0.26} ${
        middle + nose
      } ${bulbTop + bulbHeight * 0.5}C${middle + nose} ${bulbTop + bulbHeight * 0.76} ${
        middle + nose * 0.8
      } ${bulbTop + bulbHeight} ${middle + nose * 0.2} ${bulbTop + bulbHeight}C${middle - 34 * scale} ${
        bulbTop + bulbHeight
      } ${middle - tail * 0.55} ${bulbTop + bulbHeight * 0.96} ${middle - tail} ${
        bulbTop + bulbHeight * 0.62
      }Z`;

    // Sails, rudder and hull.
    const mast = (sea - top - (wide ? 14 : 60)) / scale;
    add(boat, "path", {
      d: `M${at(8, -mast)}C${at(-34, -mast * 0.62)} ${at(-84, -92)} ${at(-128, -56)}L${at(8, -56)}Z`,
      class: "f-sail s-thin",
    });
    add(boat, "path", {
      d: `M${at(20, -mast + 12)}C${at(50, -mast * 0.6)} ${at(104, -88)} ${at(156, -50)}L${at(26, -56)}Z`,
      class: "f-sail s-thin",
    });
    add(boat, "path", { d: `M${at(13, -mast)}L${at(13, -30)}`, class: "f-none s-line" });
    add(boat, "path", {
      d: `M${at(-128, 6)}L${at(-104, 14)}L${at(-112, 78)}L${at(-126, 78)}Z`,
      class: "f-ink",
    });
    add(boat, "path", { d: fin, class: "f-ink" });
    add(boat, "path", {
      d: `M${at(-158, -30)}C${at(-70, -24)} ${at(80, -26)} ${at(190, -44)}C${at(170, -8)} ${at(110, 30)} ${
        at(26, 33)
      }C${at(-60, 34)} ${at(-128, 20)} ${at(-150, 0)}Z`,
      class: "f-ink",
    });
    const known = asBorrower() || loan.box > 0n;
    if (spread > 0) {
      add(boat, "path", { d: bulb, class: known ? "f-magenta" : "f-ink", opacity: 1 - view.drop });
    }
    if (aground > 0) {
      add(buried, "path", { d: fin, class: "f-land s-buried" });
      if (spread > 0) add(buried, "path", { d: bulb, class: (known ? "f-magenta" : "f-land") + " s-buried" });
    }
    if (spread > 0 && known) {
      const label = loan.box > 0n ? "in the box" : "hidden";
      const inside = bulbHeight >= 24;
      const text = add(add(svg, "g", { transform: tilt, opacity: 1 - view.drop }), "text", {
        x: inside ? middle + 2 * scale : middle - tail - 10,
        y: bulbTop + bulbHeight / 2 + 6,
        "text-anchor": inside ? "middle" : "end",
        class: inside ? "on-dark" : "note",
      });
      text.append(...words([["strong", money(reserve())], ["", wide ? " " + label : ""]]));
    }

    // What the drawing says in words.
    const pad = wide ? 20 : 12;
    add(
      svg,
      "text",
      { x: left + pad, y: bed + 28, class: "strong" },
      show(view.weighted, m.weightedOf(loan)),
    );
    add(
      svg,
      "text",
      { x: left + pad, y: bed + 49, class: "small" },
      wide ? "of collateral counted" : "collateral",
    );
    line(svg, middle + (spread > 0 ? nose * 0.2 : 15 * scale), keelBottom, right, keelBottom, "s-limit");
    const under = aground > 0;
    const debtY = under ? keelBottom + 22 : keelBottom - 9;
    add(svg, "text", { x: right - pad, y: debtY, "text-anchor": "end" })
      .append(...words([["strong", show(view.debt, loan.debt)], ["", " of debt"]]));

    const gap = Math.abs(bed - keelBottom);
    if (gap > 3) {
      const x = middle + 116 * scale;
      measure(svg, x, Math.min(bed, keelBottom), x, Math.max(bed, keelBottom), "s-line");
      const { liquidity, shortfall } = m.account(loan);
      const amount = show(Math.abs(aground), shortfall > 0n ? shortfall : liquidity);
      const labelY = gap > 30 ? (bed + keelBottom) / 2 + 6 : Math.max(bed, keelBottom) + (under ? 44 : 22);
      add(svg, "text", { x: x + 12, y: labelY })
        .append(...words([["strong", amount], ["", under ? " short" : " of room"]]));
    }
    const breaks = m.breakingFall(loan.debt - (known ? effective() : 0n)) / 100;
    add(svg, "text", { x: left + pad, y: top + 32, class: "big" }, `Breaks at −${Math.round(breaks)}%`);
    add(
      svg,
      "text",
      { x: left + pad, y: top + 54, class: "small muted" },
      loan.debt < m.usd(1000)
        ? "with less debt"
        : known && keelOf() > 0
        ? loan.box > 0n ? "counting the box" : "counting the reserve"
        : "as far as anyone can see",
    );
    graduate(svg, { left, right, top, bottom, width, height, band, y });
  }

  // The part of the debt the reserve can still remove.
  const effective = () => keelOf() === 0 ? 0n : reserve() < loan.debt ? reserve() : loan.debt;

  function words(parts) {
    return parts.map(([style, text]) => {
      const node = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      if (style) node.setAttribute("class", style);
      node.textContent = text;
      return node;
    });
  }

  // The border of a chart is its scale: one block is $125 of depth.
  function graduate(svg, { left, right, top, bottom, width, height, band, y }) {
    for (let value = 0; value < 1500; value += 250) {
      for (const x of [2.5, width - band + 2.5]) {
        add(svg, "rect", {
          x,
          y: y(value),
          width: band - 5,
          height: Math.min(y(value + 125), bottom) - y(value),
          class: "f-ink",
        });
      }
      if (value > 0) {
        line(svg, right - 7, y(value), right, y(value), "s-thin");
      }
    }
    add(svg, "rect", { x: 1, y: 1, width: width - 2, height: height - 2, class: "f-none s-line" });
    add(svg, "rect", {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      class: "f-none s-thin",
    });
  }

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
    $("pay").textContent = `Pay ${money(reserve())} into the rescue box`;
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
          ? `BNB fell further. The debt is ${money(loan.debt)} and the loan is ${short} short again.`
          : `Rescued. The debt is ${money(loan.debt)}, with ${
            money(m.account(loan).liquidity)
          } of room. The caller earned nothing.`;
      case "refused": {
        const after = m.account(m.rescue(loan).loan);
        return `Refused, and nothing moved: the loan would still be ${money(after.shortfall)} short. The ${
          money(loan.box)
        } stays in the box.`;
      }
      case "reclaimed":
        return `The borrower has the ${money(loan.borrower)} back. ${state}`;
      case "partial":
        return `Repaid anyway. The debt is ${money(loan.debt)}. ${state}`;
    }
    if (loan.box > 0n) {
      return `${money(loan.box)} landed in the box. Everyone can see it now, and anyone can settle.`;
    }
    if (shortfall > 0n) return `Aground: ${short} short. Anyone may liquidate this loan now.`;
    if (health <= 1.1) return `Health ${health.toFixed(2)}. Below 1.10 the watcher orders the payout.`;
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

  function choose(index) {
    chosen = set.list[index];
    rescue = m.rescueOf(chosen, lows, m.usd(200));
    const delay = Number($("delay").value);
    const around = Math.max(75, Math.min(1800, Math.round(chosen.lead * 0.32)));
    const from = Math.max(0, chosen.triggered - around);
    const to = Math.min(lows.length - 1, chosen.liquidated + around);
    const landed = chosen.triggered + delay;
    replay = { from, to, now: to, landed, intime: landed < chosen.liquidated, delay };
    $("loan").value = index;
    $("loan-out").textContent = quote(chosen.price);
    $("time").value = 1000;
    stop();
    showReplay();
    drawAll();
  }

  // Health of the loan with and without the payout at one second of the replay.
  function healthAt(second) {
    const alone = lows[second] / 100 / chosen.price;
    const paid = second >= replay.landed && replay.intime;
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
    for (const label of [replay.intime ? " payout" : " of warning", "", null]) {
      pay.textContent = label === null ? "" : span(first) + label;
      if (pay.scrollWidth <= pay.clientWidth) break;
    }
    rest.textContent = left > 0 ? span(left) + " left" : span(-left) + " too late";
    $("timebar").classList.toggle("late", !replay.intime);
    $("timebar").setAttribute(
      "aria-label",
      `${span(chosen.lead)} of warning, ${span(replay.delay)} for the payout, ${rest.textContent}`,
    );
    $("replay-text").textContent = `A loan that can be liquidated below ${quote(chosen.price)} had ${
      span(chosen.lead)
    } of warning`;
    $("verdict").textContent = replay.intime
      ? `${money(rescue.payout)} lands ${span(left)} before the loan could be liquidated. Its new limit is ${
        quote(rescue.newPrice)
      }. BNB never went below ${quote(records.at(-1)[1])}.`
      : `The payout lands ${span(-left)} too late. This loan could already be liquidated.`;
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
    const { from, to, now, landed, intime } = replay;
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
    const drops = intime && now >= landed;
    const step = drops ? x(landed) : right;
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
    line(svg, left, y(trigger), right, y(trigger), "s-magenta");

    add(
      svg,
      "text",
      { x: right - 8, y: y(trigger) - 8, "text-anchor": "end", class: "note small halo" },
      wide ? `Payout ordered at ${quote(trigger)}` : quote(trigger),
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

    // Time from order to landing to the unassisted threshold.
    const row = 22;
    const marks = [[chosen.triggered, "s-magenta"]];
    if (now >= landed) marks.push([landed, "s-magenta"]);
    if (now >= chosen.liquidated) marks.push([chosen.liquidated, "s-thin"]);
    for (const [second, style] of marks) {
      if (second <= now) line(svg, x(second), row, x(second), y(lows[Math.min(second, to)] / 100), style);
    }
    if (now > chosen.triggered) {
      const end = Math.min(now, landed);
      measure(svg, x(chosen.triggered), row, x(end), row, "s-magenta");
      const inside = x(landed) - x(chosen.triggered) > 96;
      add(svg, "text", {
        x: inside ? (x(chosen.triggered) + x(landed)) / 2 : x(chosen.triggered) - 9,
        y: inside ? row - 8 : row + 5,
        "text-anchor": inside ? "middle" : "end",
        class: "note small",
      }, span(replay.delay) + " payout");
    }
    if (intime && now > landed) {
      const end = Math.min(now, chosen.liquidated);
      measure(svg, x(landed), row, x(end), row, "s-line");
      if (now >= chosen.liquidated) {
        const inside = x(chosen.liquidated) - x(landed) > 84;
        add(svg, "text", {
          x: inside ? (x(landed) + x(chosen.liquidated)) / 2 : x(chosen.liquidated) + 9,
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
    cancelAnimationFrame(running.replay);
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
      $("time").value = Math.round((replay.now - from) / (to - from) * 1000);
      showReplay();
    }, stop);
  }

  // --- Every loan at once ---

  const depths = [[10, "10 s"], [60, "1 min"], [600, "10 min"], [3600, "1 h"], [36_000, "10 h"]];

  function drawAll() {
    const svg = $("all");
    const { width, height } = blank(svg);
    const delay = Number($("delay").value);
    const late = set.late(delay + 1);
    $("all-text").textContent = late === 0
      ? `None of the ${set.cases} loans would have been paid too late`
      : `${late} of ${set.cases} loans would have been paid too late`;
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
      class: "f-wash",
    });
    line(svg, left, y(delay), right, y(delay), "s-magenta");
    add(svg, "path", { d: curve, class: "f-none s-line" });
    add(
      svg,
      "text",
      { x: right - 8, y: y(delay) + 19, "text-anchor": "end", class: "note small" },
      wide ? `Too late below this line: the payout takes ${span(delay)}` : `Too late below ${span(delay)}`,
    );

    const [cx, cy] = [x(chosen.price), y(chosen.lead)];
    add(svg, "circle", { cx, cy, r: 8, class: "f-paper" });
    add(svg, "circle", { cx, cy, r: 6, class: "f-ink" });
    const above = cy > top + 44;
    const flip = cx > (left + right) / 2;
    if (above) line(svg, cx, top + 6, cx, cy - 8, "s-thin");
    add(svg, "text", {
      x: cx + (flip ? -9 : 9),
      y: above ? top + 20 : cy + 28,
      "text-anchor": flip ? "end" : "start",
      class: "strong halo",
    }, `${span(chosen.lead)} of warning`);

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
      const late = s.late(delay + 1);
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

  $("trigger").addEventListener("change", chooseTrigger);
  $("delay").addEventListener("input", () => {
    $("delay-out").textContent = span(Number($("delay").value));
    choose(Number($("loan").value));
    fillTable();
  });
  $("loan").addEventListener("input", () => choose(Number($("loan").value)));
  $("worst").addEventListener("click", () => choose(set.list.findIndex((c) => c.lead === set.shortest)));
  $("play").addEventListener("click", play);
  $("time").addEventListener("input", () => {
    stop();
    replay.now = replay.from + (replay.to - replay.from) * Number($("time").value) / 1000;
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

  // On GitHub Pages the address names the repository. Anywhere else there is nothing to link to.
  const [owner, host] = [location.hostname.split(".")[0], location.hostname.endsWith(".github.io")];
  const repository = location.pathname.split("/")[1];
  if (host && repository) {
    $("source").href = `https://github.com/${owner}/${repository}`;
    $("source").hidden = false;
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
