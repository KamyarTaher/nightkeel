// SVG helpers, and the boat that both pictures of the page use. No state, no network.
(() => {
  const NS = "http://www.w3.org/2000/svg";

  function add(parent, name, attributes = {}, text) {
    const node = document.createElementNS(NS, name);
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

  // Parts of one line of text, each with its own style.
  function words(parts) {
    return parts.map(([style, text]) => {
      const node = document.createElementNS(NS, "tspan");
      if (style) node.setAttribute("class", style);
      node.textContent = text;
      return node;
    });
  }

  // One running animation per name. Calls draw(0..1).
  const running = {};
  const stop = (name) => cancelAnimationFrame(running[name]);
  function animate(name, ms, draw, done) {
    stop(name);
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
      if (value > 0) line(svg, right - 7, y(value), right, y(value), "s-thin");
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

  // The boat is as deep as the debt, the water as deep as the collateral. `s` holds
  //   weighted, debt     dollars, as they are drawn now
  //   keel, drop         the part of the debt that the reserve can still remove, and how far it has fallen off, 0 to 1
  //   ghost              the depth of the same loan without the payment, or nothing
  //   known              whether this viewer knows the reserve
  //   heading, below     two lines in the sky
  //   labels             { weighted, debt, gap, keel, keelNote, ghost } as text, with the exact amounts
  function boat(svg, s) {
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
    const bed = y(s.weighted);
    const keelBottom = y(s.debt);
    const aground = s.debt - s.weighted;
    const { labels } = s;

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
    const [water, soil] = [svg.id + "-water", svg.id + "-soil"];
    const defs = add(svg, "defs");
    add(add(defs, "clipPath", { id: water }), "rect", {
      x: left,
      y: sea,
      width: right - left,
      height: bottom - sea,
    });
    add(add(defs, "clipPath", { id: soil }), "path", { d: shore(0) });
    add(svg, "path", { d: shore(24), class: "f-shoal", "clip-path": `url(#${water})` });

    // A boat that touches the ground leans over, a little at first.
    const heel = aground > 0 ? Math.min(4.5, aground / 60 + Math.min(2.5, aground / 8)) : 0;
    const tilt = `rotate(${heel} ${middle} ${sea})`;
    const hull = add(svg, "g", { transform: tilt });
    const ground = add(svg, "g");
    add(ground, "path", { d: shore(0), class: "f-land s-coast" });
    const buried = add(add(svg, "g", { "clip-path": `url(#${soil})` }), "g", { transform: tilt });

    const at = (x, dy) => `${middle + x * scale} ${sea + dy * scale}`;
    const spread = s.keel * perDollar < 2 ? 0 : s.keel; // too thin to be drawn
    const finTo = (depth) =>
      `M${middle - 34 * scale} ${sea + 26 * scale}L${middle + 30 * scale} ${sea + 26 * scale}` +
      `L${middle + 15 * scale} ${depth}L${middle - 15 * scale} ${depth}Z`;
    const fin = finTo(keelBottom - spread * perDollar);
    const bulbHeight = spread * perDollar;
    const bulbTop = keelBottom - bulbHeight + s.drop * 34;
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
    add(hull, "path", {
      d: `M${at(8, -mast)}C${at(-34, -mast * 0.62)} ${at(-84, -92)} ${at(-128, -56)}L${at(8, -56)}Z`,
      class: "f-sail s-thin",
    });
    add(hull, "path", {
      d: `M${at(20, -mast + 12)}C${at(50, -mast * 0.6)} ${at(104, -88)} ${at(156, -50)}L${at(26, -56)}Z`,
      class: "f-sail s-thin",
    });
    add(hull, "path", { d: `M${at(13, -mast)}L${at(13, -30)}`, class: "f-none s-line" });
    add(hull, "path", {
      d: `M${at(-128, 6)}L${at(-104, 14)}L${at(-112, 78)}L${at(-126, 78)}Z`,
      class: "f-ink",
    });
    add(hull, "path", { d: fin, class: "f-ink" });
    add(hull, "path", {
      d: `M${at(-158, -30)}C${at(-70, -24)} ${at(80, -26)} ${at(190, -44)}C${at(170, -8)} ${at(110, 30)} ${
        at(26, 33)
      }C${at(-60, 34)} ${at(-128, 20)} ${at(-150, 0)}Z`,
      class: "f-ink",
    });
    if (spread > 0) {
      add(hull, "path", { d: bulb, class: s.known ? "f-magenta" : "f-ink", opacity: 1 - s.drop });
    }
    if (aground > 0) {
      add(buried, "path", { d: fin, class: "f-land s-buried" });
      if (spread > 0) {
        add(buried, "path", { d: bulb, class: (s.known ? "f-magenta" : "f-land") + " s-buried" });
      }
    }
    // The same loan without the payment, drawn over the ground it would have hit.
    if (s.ghost) add(svg, "path", { d: finTo(y(s.ghost)), class: "f-none s-buried" });
    if (spread > 0 && s.known) {
      const inside = bulbHeight >= 24;
      const text = add(add(svg, "g", { transform: tilt, opacity: 1 - s.drop }), "text", {
        x: inside ? middle + 2 * scale : middle - tail - 10,
        y: bulbTop + bulbHeight / 2 + 6,
        "text-anchor": inside ? "middle" : "end",
        class: inside ? "on-dark" : "note",
      });
      text.append(...words([["strong", labels.keel], ["", wide ? " " + labels.keelNote : ""]]));
    }

    // What the drawing says in words. On the narrowest screens an amount that would run into the keel stands alone. The line
    // under the picture says what it is.
    const pad = wide ? 20 : 12;
    const [amount, meaning] = [["strong", labels.weighted], [
      "",
      wide ? "of collateral counted" : "collateral",
    ]];
    if (wide && bottom - bed >= 58) {
      add(svg, "text", { x: left + pad, y: bed + 28 }).append(...words([amount]));
      add(svg, "text", { x: left + pad, y: bed + 49, class: "small" }).append(...words([meaning]));
    } else {
      // On a phone, and where the ground is too shallow for two lines.
      const label = add(svg, "text", { x: left + pad, y: bed + 28 });
      label.append(...words([amount, ["", " "], meaning]));
      const free = middle - 34 * scale - 12;
      if (aground > 0 && left + pad + label.getComputedTextLength() > free) label.lastChild.remove();
    }
    line(svg, middle + (spread > 0 ? nose * 0.2 : 15 * scale), keelBottom, right, keelBottom, "s-limit");
    const under = aground > 0;
    const debt = add(svg, "text", {
      x: right - pad,
      y: under ? keelBottom + 22 : keelBottom - 9,
      "text-anchor": "end",
    });
    debt.append(...words([["strong", labels.debt], ["", " of debt"]]));
    const begins = right - pad - debt.getComputedTextLength();
    if (!under && spread > 0 && begins < middle + nose + 6) debt.lastChild.remove();

    const gap = Math.abs(bed - keelBottom);
    if (gap > 3) {
      const x = middle + 116 * scale;
      measure(svg, x, Math.min(bed, keelBottom), x, Math.max(bed, keelBottom), "s-line");
      const labelY = gap > 30 ? (bed + keelBottom) / 2 + 6 : Math.max(bed, keelBottom) + (under ? 44 : 22);
      const label = add(svg, "text", { x: x + 12, y: labelY });
      label.append(...words([["strong", labels.gap], ["", under ? " short" : " of room"]]));
      if (x + 12 + label.getComputedTextLength() > right - 4) label.lastChild.remove();
    }
    // On a phone the line under the picture says it, and there is no room for it here.
    if (s.ghost && wide) {
      const at = { x: middle + 26 * scale, y: y(s.ghost) + 17, class: "small strong" };
      add(svg, "text", at, labels.ghost);
    }
    add(svg, "text", { x: left + pad, y: top + 32, class: "big" }, s.heading);
    add(svg, "text", { x: left + pad, y: top + 54, class: "small muted" }, s.below);
    graduate(svg, { left, right, top, bottom, width, height, band, y });
  }

  globalThis.NightkeelDraw = Object.freeze({ add, line, measure, blank, words, animate, stop, ease, boat });
})();
