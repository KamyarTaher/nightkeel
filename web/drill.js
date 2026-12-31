// The only input a visitor can send is one explicit, empty POST. Reading, joining,
// retrying a read and checking a receipt must never send another request to pay.
(() => {
  const MAILBOX = "https://nightkeel-button.nightkeel.workers.dev";
  // The public half of the key that signs the watcher's reports. Nothing else counts as one.
  const PUBLIC_KEY = "5b5bd453ac199970bf44649bd07f5897435c741f1313238487b6cf616ced6e35";
  const $ = (id) => document.getElementById(id);
  const panel = $("drill");
  const request = $("request-run");
  const refresh = $("refresh-run");
  const progress = $("run-progress");
  const prove = $("prove-run");
  const status = $("run-status");
  const { utc, usdt, page } = globalThis.NightkeelReserve;
  const title = { press: "Visitor drill", daily: "Daily drill", real: "Real price drop" };
  const reason = {
    near: "The NEAR step did not complete.",
    chain: "The chain check did not complete.",
    refused: "NEAR turned the order down.",
    unpaid: "Repayment has not been confirmed.",
    real: "A real price change took priority.",
    off: "The demonstration was switched off.",
    stopped: "The watcher stopped.",
  };
  // What the standard rule could do for this loan if BNB really fell. The watcher says no reason and no amount.
  const protection = {
    full: "the watcher could order a full rescue.",
    part: "the watcher could order only part of a rescue.",
    none: "the watcher could not promise a rescue.",
  };
  const availability = (button, next) =>
    ({
      ready: "Ready. One drill at a time.",
      busy: "A run is in progress. Follow it here.",
      resting: next ? "Paused. Next opportunity at " + utc(next) + "." : "Paused. No restart time yet.",
      off: "The demonstration is switched off.",
      over: "Public requests have ended.",
    })[button];
  const message = (text) => {
    if (status.textContent !== text) status.textContent = text;
  };
  const el = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  function transactions(target, run) {
    for (const [label, tx] of [["Payout", run.payout], ["Repayment", run.rescue]]) {
      if (!/^0x[0-9a-f]{64}$/i.test(tx)) continue;
      const link = el("a", label);
      link.href = page("tx", tx);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      target.append(" ", link);
    }
  }
  const result = (run) => {
    if (run.result === "failed") return "Failed. " + (reason[run.why] ?? "No confirmed outcome.");
    if (run.result === "repaid") return "Repayment reported.";
    return "In progress.";
  };
  const history = $("run-history");
  if (history) {
    const rows = globalThis.NightkeelAttempts ?? [];
    for (const r of [...rows].reverse()) {
      const item = el("li", "#" + r.n + " · " + title[r.kind] + " · " + utc(r.begun) + " · " + result(r));
      transactions(item, r);
      history.append(item);
    }
    if (!rows.length) history.append(el("li", "No service attempts archived yet."));
    const openHistory = () => {
      if (location.hash === "#attempts") $("attempts").open = true;
    };
    openHistory();
    addEventListener("hashchange", openHistory);
  }

  // Keep copies opened from disk or used for rehearsals entirely local.
  const publicSite = location.origin === "https://kamyartaher.github.io" &&
    location.pathname.startsWith("/nightkeel/");
  if (document.documentElement.dataset.live !== "yes") return;
  if (!publicSite) return;
  // Without the watcher's key there is no service to ask: the whole panel stays hidden.
  if (!/^[a-f0-9]{64}$/.test(PUBLIC_KEY)) return;
  panel.hidden = false;
  if ($("drill-link")) $("drill-link").hidden = false;

  const nowSeconds = () => Math.floor(Date.now() / 1000);
  const highest = new Map();
  let active = false;
  let polling = false;
  let timer, expiry, pending, shown, lastRun, checking = false;
  let limitedUntil = 0;
  const get = (path, method = "GET") =>
    fetch(MAILBOX + "/" + path, {
      method,
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });

  // State times and run times are seconds. The mailbox clock and wish age are milliseconds.
  async function read(place) {
    const response = await get(place);
    if (!response.ok) throw Error("No record");
    const data = await response.json();
    if (place === "state" && data.away) return { away: true };
    const { unseal } = await import("./letter.mjs");
    const signed = await unseal(PUBLIC_KEY, data.letter, place);
    if (signed.seq < (highest.get(place) ?? -1)) throw Error("Older update");
    if (place === "state") {
      const age = Math.max(Date.now(), data.now) - signed.at * 1000;
      if (!Number.isFinite(age) || age > 120000 || !availability(signed.button, signed.next)) {
        throw Error("No current state");
      }
    }
    highest.set(place, signed.seq);
    return { signed, wish: data.wish };
  }

  function display(run) {
    const token = JSON.stringify(run);
    if (shown === token) return;
    shown = token;
    lastRun = run;
    if (prove) {
      prove.hidden = !(run?.result === "repaid" && run.payout && run.rescue);
      $("proof-status").textContent = "";
    }
    progress.hidden = !run;
    progress.replaceChildren();
    if (!run) return;
    const name = title[run.kind] + " #" + run.n;
    const what = run.simulated
      ? "Simulated BNB drop" + (Number.isFinite(run.fall) ? " of " + run.fall + "%" : "")
      : "Actual price movement. No simulation";
    progress.append(el("h3", name), el("p", what + "."));
    const steps = el("ol", "");
    for (
      const [label, time] of [
        [run.kind === "press" ? "Requested" : "Started", run.asked ?? run.begun],
        ["Order sent", run.ordered],
        ["USDT arrived", run.landed],
        ["Debt reduced", run.repaid],
      ]
    ) {
      const step = el("li", label);
      step.append(
        el(
          "span",
          time ? utc(time).slice(11, 19) + " UTC" : run.result === "open" ? "Waiting" : "Unconfirmed",
        ),
      );
      step.dataset.done = time ? "yes" : "no";
      steps.append(step);
    }
    const meta = el("p", "Watcher report · " + utc(run.begun ?? run.asked).slice(0, 10));
    transactions(meta, run);
    progress.append(steps);
    if (run.amount != null) {
      progress.append(el("p", (run.landed ? "Received " : "Ordered ") + usdt(run.amount)));
    }
    if (run.result === "repaid" && run.before != null && run.after != null) {
      progress.append(el("p", "Estimated debt " + usdt(run.before) + " → " + usdt(run.after)));
    }
    progress.append(meta);
    if (!prove && run.result === "repaid") {
      const link = el("a", "Check the latest run on the judges’ page");
      link.href = "judges.html#drill";
      progress.append(link);
    }
  }
  function stop(text) {
    clearTimeout(timer);
    clearTimeout(expiry);
    polling = false;
    request.disabled = true;
    refresh.hidden = false;
    $("run-count").textContent = "";
    $("run-protection").textContent = "";
    display(null);
    message(text);
  }
  function schedule() {
    clearTimeout(timer);
    if (polling && !document.hidden) timer = setTimeout(update, 2000);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else if (polling && !active) update();
  });
  const offline = "The watcher is offline. Check an archived repayment or refresh status.";
  async function update() {
    if (active) return;
    active = true;
    request.disabled = true;
    refresh.disabled = true;
    clearTimeout(timer);
    clearTimeout(expiry);
    try {
      const { signed, wish, away } = await read("state");
      if (away) return stop(offline);
      const { run, button, next, daily, left } = signed;
      const current = run?.result === "open";
      const limited = Date.now() < limitedUntil && button === "ready";
      const other = pending?.id && current && run.wish !== pending.id;
      // A queued press may coexist with the previous completed run. Never present that run as its result.
      if (!pending && wish?.id && !current && wish.age < 60000) {
        pending = { id: wish.id, until: Date.now() + 60000 - wish.age, joined: true };
      }
      if (pending) {
        const matches = run && (pending.id ? run.wish === pending.id : current || run.n > pending.after);
        if (!matches && Date.now() >= pending.until) {
          pending = undefined;
          return stop("No matching run was confirmed. Refresh status to check the latest report.");
        }
        if (!matches && !current && !["over", "off"].includes(button)) {
          display(null);
          message(
            pending.joined
              ? "Joined a pending request. Waiting for the watcher."
              : "Request received. Waiting for the watcher to start.",
          );
          polling = true;
          return;
        }
        pending = undefined;
      }
      polling = button === "busy" || (current && !["off", "resting", "over"].includes(button));
      display(run);
      const latest = daily?.last ? " · Last daily repayment " + utc(daily.last) : "";
      const nextDaily = daily?.next && daily.next > nowSeconds()
        ? " · Next daily attempt " + utc(daily.next)
        : "";
      $("run-count").textContent = left + " public requests left" + latest + (prove ? nextDaily : "") + ".";
      // With its time, because an idle page does not ask again.
      const promise = protection[signed.protection];
      $("run-protection").textContent = promise
        ? "Real protection at " + utc(signed.at).slice(11, 16) + " UTC: " + promise
        : "";
      message(
        (run && !current ? "Latest run #" + run.n + " · " + result(run) + " " : "") +
          (other ? "Another run is in progress. Follow it here." : availability(button, next)),
      );
      if (limited) message("Daily visitor limit reached. You can still check archived repayments.");
      request.disabled = button !== "ready" || !!current || limited;
      refresh.hidden = polling;
      // Do not poll idle pages. Expire the control locally until the visitor refreshes.
      if (!request.disabled) {
        expiry = setTimeout(
          () => stop("Refresh status before requesting a drill."),
          Math.max(0, signed.at * 1000 + 120000 - Date.now()),
        );
      }
    } catch (error) {
      stop(
        error.name === "NotSupportedError"
          ? "Not verified. This browser cannot check the watcher’s signature. Live requests are disabled."
          : "No verified current status. Refresh status or check an archived repayment.",
      );
    } finally {
      active = false;
      refresh.disabled = false;
      schedule();
    }
  }
  refresh.addEventListener("click", update);
  request.addEventListener("click", async () => {
    if (request.disabled || active) return;
    active = true;
    clearTimeout(expiry);
    request.disabled = true;
    refresh.hidden = true;
    const after = lastRun?.n ?? 0;
    display(null);
    message("Sending one request…");
    try {
      const response = await get("please", "POST");
      if (response.status === 429) {
        limitedUntil = (Math.floor(Date.now() / 86400000) + 1) * 86400000;
        return stop("Daily visitor limit reached. Check an archived repayment.");
      }
      if (response.status === 503) return stop(offline);
      const data = await response.json();
      if (response.status === 409) return stop(availability(data.why, data.next) ?? "Requests are paused.");
      if (response.status !== 202 && !(response.status === 200 && data.joined)) throw Error("Unknown result");
      pending = { id: data.wish, after, joined: !!data.joined, until: Date.now() + 60000 };
      message(data.joined ? "Joined an existing run." : "Request received. Waiting for the watcher.");
    } catch {
      return stop("Request outcome unknown. Refresh status to check it. No automatic retry.");
    } finally {
      active = false;
    }
    await update();
  });

  // The signed watcher report is separate from the archived proof and the independent node check.
  prove?.addEventListener("click", async () => {
    const run = lastRun;
    if (checking || !run || run.result !== "repaid") return;
    checking = true;
    prove.disabled = true;
    const say = (text) => {
      if (lastRun === run) $("proof-status").textContent = text;
    };
    say("Checking the archived record…");
    try {
      const { signed } = await read("record/" + Math.floor((run.n - 1) / 10));
      const receipt = signed.rescues.find((r) => r.payout.tx === run.payout && r.rescue.tx === run.rescue);
      if (!receipt) return say("No matching repayment in the archive yet. Check again later.");
      const { verdict, voices } = globalThis.NightkeelChain;
      const answer = await verdict([receipt], signed.receipts, voices());
      const words = {
        complete: "Complete. Both nodes, Venus and the NEAR receipt agree.",
        incomplete: "Incomplete. A node response or NEAR evidence is missing. Check again later.",
        wrong: "The evidence does not match. This repayment is unverified.",
      };
      say(words[answer.word]);
    } catch {
      say("No verified record available for this run. Check again later.");
    } finally {
      prove.disabled = false;
      checking = false;
    }
  });
  update();
})();
