"""How much warning did a BNB-collateral loan get on 4-5 December 2026?

Downloads public 1-second BNBUSDT candles from Binance and answers:
 1. the worst price fall inside 30/60/120/300 s windows (what a slow rescue must survive),
 2. for each trigger level H (health factor at which the rescue starts), the time from first touching H to first
    touching 1.00, taking the worst case over every possible starting price (the loan's liquidation price is the
    unknown, so every second of the two days is tried as the moment the loan reaches 1.00).

Health factor of a BNB-collateral / dollar-debt loan moves one-for-one with the BNB price, so HF = price / P_liq.
Usage: python3 -I leadtime.py OUT_JSON [REPLAY_JSON [PRICES_JS]]
The optional replay stores only the first close and successive record lows.
These observations suffice to reconstruct every first touch in the timing table.
PRICES_JS is web/prices.js: the lowest price of every second, for the replay page.
"""
import bisect
import datetime as dt
import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://data-api.binance.vision/api/v3/klines?symbol=BNBUSDT&interval=1s&limit=1000&startTime="
T0 = int(dt.datetime(2026, 12, 4, 12, tzinfo=dt.timezone.utc).timestamp() * 1000)
T1 = int(dt.datetime(2026, 12, 5, 18, tzinfo=dt.timezone.utc).timestamp() * 1000)


def get(ms):
    for a in range(4):
        try:
            req = urllib.request.Request(BASE + str(ms), headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return [(k[0], float(k[3]), float(k[4])) for k in json.load(r)]
        except Exception:  # noqa: BLE001
            if a == 3:
                raise
            time.sleep(1 + a)


with ThreadPoolExecutor(10) as ex:
    parts = list(ex.map(get, range(T0, T1, 1_000_000)))
rows = sorted({r[0]: r for p in parts for r in p if T0 <= r[0] < T1}.values())
ts = [r[0] // 1000 for r in rows]
low = [r[1] for r in rows]
close = [r[2] for r in rows]
n = len(rows)
print("seconds read:", n, "expected:", (T1 - T0) // 1000)
if n < 0.98 * (T1 - T0) / 1000:
    sys.exit("too many missing candles, not reporting")
hi_i = max(range(n), key=lambda i: close[i])
lo_i = min(range(n), key=lambda i: low[i])
f = lambda s: dt.datetime.fromtimestamp(s, dt.timezone.utc).strftime("%d %b %H:%M:%S")  # noqa: E731
print("highest", close[hi_i], f(ts[hi_i]), "| lowest", low[lo_i], f(ts[lo_i]))

out = {"seconds": n, "high": close[hi_i], "low": low[lo_i], "worst_drop": {}, "lead": {}}
for w in (30, 60, 120, 300, 3600):
    worst, at, j = 0.0, None, 0
    # sliding maximum of close over the last w seconds
    from collections import deque

    dq = deque()
    for i in range(n):
        while dq and close[dq[-1]] <= close[i]:
            dq.pop()
        dq.append(i)
        while ts[dq[0]] < ts[i] - w:
            dq.popleft()
        d = 1 - low[i] / close[dq[0]]
        if d > worst:
            worst, at = d, ts[i]
    out["worst_drop"][w] = [round(100 * worst, 2), f(at)]
    print(f"worst fall within {w:5d} s: {100*worst:5.2f} %  at {f(at)}")

# running minimum = first time any price level is reached
run, level_t = float("inf"), []
for i in range(n):
    if low[i] < run:
        run = low[i]
        level_t.append((run, ts[i]))
levels = [-p for p, _ in level_t]
if len(sys.argv) > 2:
    if n != (T1 - T0) // 1000 or any(t != T0 // 1000 + i for i, t in enumerate(ts)):
        sys.exit("incomplete one-second series")
    with open(sys.argv[2], "w", encoding="utf-8") as replay:
        json.dump({
            "source": BASE,
            "start": ts[0], "seconds": n, "firstClose": close[0],
            "recordLows": [[t - ts[0], price] for price, t in level_t],
        }, replay, separators=(",", ":"))
        replay.write("\n")



def prices_js():
    """One character per second: the change in cents since the second before. web/model.js decodes it."""
    cents = [round(p * 100) for p in low]
    sym = lambda i: chr(35 + i + (i > 56))  # noqa: E731  printable ASCII without quote and backslash
    step = [sym(d + 44) if abs(d) <= 44 else "~" + sym((d + 3960) // 89) + sym((d + 3960) % 89)
            for d in (b - a for a, b in zip(cents, cents[1:]))]
    rows = ["".join(step[i:i + 600]) for i in range(0, len(step), 600)]
    head = json.dumps({"start": ts[0], "seconds": n, "firstClose": close[0], "firstLowCents": cents[0]}, indent=2)
    return ("// Lowest BNBUSDT price of every second, 4 December 2026 12:00 to 5 December 18:00 UTC, ten minutes a line.\n"
            "// Public Binance data, written by tools/leadtime.py.\n"
            "globalThis.NightkeelPrices = " + head[:-2].replace('  "', "  ").replace('":', ":")
            + ",\n  rows: [\n" + "".join("    " + json.dumps(r) + ",\n" for r in rows) + "  ],\n};\n")


if len(sys.argv) > 3:
    with open(sys.argv[3], "w", encoding="utf-8") as web:
        web.write(prices_js())


def first_touch(price):
    k = bisect.bisect_left(levels, -price)
    return level_t[k][1] if k < len(level_t) else None


start = close[0]
for H in (1.03, 1.05, 1.08, 1.10, 1.15, 1.20):
    leads = []
    p = low[lo_i]
    while p * H <= start:  # the loan was above the trigger when the window opened
        a, b = first_touch(p * H), first_touch(p)
        if a is not None and b is not None:
            leads.append(b - a)
        p *= 1.0005
    if not leads:
        continue
    leads.sort()
    q = lambda x: leads[int(x * (len(leads) - 1))]  # noqa: E731
    short = {s: round(100 * sum(1 for v in leads if v < s) / len(leads), 1) for s in (35, 60, 164, 460, 900)}
    out["lead"][H] = {"cases": len(leads), "min_s": leads[0], "p10_s": q(0.1), "median_s": q(0.5), "pct_under": short}
    print(f"trigger {H:.2f}: cases {len(leads):4d} | shortest {leads[0]:6d} s | 10% {q(.1):6d} s | median {q(.5):6d} s | share of cases shorter than N s: {short}")
json.dump(out, open(sys.argv[1], "w"), indent=1)
