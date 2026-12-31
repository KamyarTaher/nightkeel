// Reads a recorded rescue back from its public sources: two BNB Chain nodes, and NEAR's signed log. No key and no wallet.
// It only asks questions. The judges' page runs it in the browser, and it works the same in Node.
(() => {
  const USDT = "0x55d398326f99059ff775485246999027b3197955";
  const VUSDT = "0xfd5840cd36d94d7229439859c0112a4185bc0255";
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  // Rescued(address,address,uint256,uint256), from the box
  const RESCUED = "0x5162553eb146317a3c4d52ee718c9d47981a726a68236aedd81b4a84980e7d5f";
  // RepayBorrow(address,address,uint256,uint256,uint256), from Venus itself
  const REPAY = "0x1a2a22cb034d26d1854bdc6666a5b91fe25efbbb5dcad3b0355478d6f5c362a1";
  const BOX_OF = "0xc02848b5"; // boxOf(address,address)

  // Two operators, no key. Both answer a page in a browser, and both still know a transaction after weeks. Not every free
  // node does: some forget it within a day. If one of the two is silent, the spare node of its line is asked instead.
  const NODES = ["https://bsc-dataseed.bnbchain.org", "https://bsc.rpc.sentio.xyz"];
  const SPARES = ["https://bsc-dataseed1.ninicoin.io", "https://bsc-mainnet.public.blastapi.io"];

  // NEAR's public log of the Agent API, and the key of the witness that signs its state. Both are printed in
  // https://docs.near-intents.org/integration/agent-api/transparency
  const LOG = "api.agentsonintents.com/log";
  const WITNESS = "598165a18b588f504e159c0e2573d73983ae22bf15cf80d36902276d63a11101";
  const NEAR_USDT = `nep141:bnb-${USDT}.omdep.near`;

  const lower = (hex) => String(hex).toLowerCase();
  const pad = (address) => lower(address).slice(2).padStart(64, "0");
  const word = (data, i) => {
    const text = String(data).slice(2 + 64 * i, 66 + 64 * i);
    if (!/^[0-9a-f]{64}$/i.test(text)) throw Error("an event has another shape");
    return text;
  };
  const number = (data, i) => BigInt("0x" + word(data, i)).toString();
  function addressOf(value) {
    if (!/^0x0{24}[0-9a-f]{40}$/.test(lower(value))) throw Error("an address has another shape");
    return "0x" + lower(value).slice(26);
  }

  // A source that is not there or did not answer. It proves nothing, neither for a record nor against it.
  class Silent extends Error {}
  const isSilent = (error) => error instanceof Silent || /^no (receipt|block) for/.test(error.message);

  function connect(url, http = (...request) => fetch(...request)) {
    return async (method, params) => {
      const { result, error } = await http(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(20_000),
      }).then((reply) => reply.json()).catch(() => ({ error: { message: "no answer" } }));
      if (error) throw new Silent(error.message ?? "the node refused");
      return result;
    };
  }

  // A node with a spare one. Once the first is silent, or does not know something, the other one speaks for the rest.
  function either(first, spare) {
    let away = false;
    return async (method, params) => {
      if (!away) {
        const answer = await first(method, params).catch((error) => {
          if (!isSilent(error)) throw error;
          return null;
        });
        if (answer !== null && answer !== undefined) return answer;
        away = true;
      }
      return await spare(method, params);
    };
  }
  // The two voices that the judges' page listens to.
  const voices = (http) => NODES.map((url, i) => either(connect(url, http), connect(SPARES[i], http)));

  // What one node says about the two transactions of a recorded rescue.
  async function read(rpc, record) {
    if (BigInt(await rpc("eth_chainId", [])) !== 56n) throw Error("this node is not on BNB Chain");
    async function receipt(tx) {
      const r = await rpc("eth_getTransactionReceipt", [tx]);
      if (!r || lower(r.transactionHash) !== tx) throw Error("no receipt for " + tx);
      if (r.status !== "0x1") throw Error("this transaction failed: " + tx);
      const block = await rpc("eth_getBlockByNumber", [r.blockNumber, false]);
      if (!block || block.hash !== r.blockHash) throw Error("no block for " + tx);
      return {
        from: lower(r.from),
        logs: r.logs,
        block: Number(r.blockNumber),
        time: Number(block.timestamp),
      };
    }
    const call = { to: record.factory, data: BOX_OF + pad(record.borrower) + pad(record.market) };
    const [paid, settled, named] = await Promise.all([
      receipt(record.payout.tx),
      receipt(record.rescue.tx),
      rpc("eth_call", [call, "latest"]),
    ]);
    const events = (logs, address, topic) =>
      logs.filter((l) => lower(l.address) === address && lower(l.topics[0]) === topic);
    const only = (found, what) => {
      if (found.length !== 1) throw Error(`expected one ${what}, found ${found.length}`);
      return found[0];
    };
    const credit = only(
      events(paid.logs, USDT, TRANSFER).filter((l) => addressOf(l.topics[2]) === record.box),
      "USDT transfer into the box",
    );
    const rescued = only(events(settled.logs, record.box, RESCUED), "Rescued event");
    const repay = only(
      events(settled.logs, VUSDT, REPAY).filter((l) =>
        addressOf("0x" + word(l.data, 1)) === addressOf(rescued.topics[1])
      ),
      "repayment at Venus",
    );
    return {
      box: addressOf(named),
      payout: {
        from: addressOf(credit.topics[1]),
        amount: number(credit.data, 0),
        block: paid.block,
        time: paid.time,
      },
      rescue: {
        borrower: addressOf(rescued.topics[1]),
        market: addressOf(rescued.topics[2]),
        caller: settled.from,
        repaid: number(rescued.data, 0),
        returned: number(rescued.data, 1),
        block: settled.block,
        time: settled.time,
      },
      venus: {
        payer: addressOf("0x" + word(repay.data, 0)),
        repaid: number(repay.data, 2),
        left: number(repay.data, 3),
      },
    };
  }

  // The questions a judge would ask, each answered by every node. "ok" needs two nodes that both agree with the record.
  // A node that did not answer makes a question "open", never "ok" and never "wrong".
  function compare(record, answers) {
    const { payout, rescue } = record;
    const same = (a, b, names) => names.every((name) => a[name] === b[name]);
    const questions = [
      ["box", (a) => a.box === record.box],
      ["payout", (a) => same(a.payout, payout, ["amount", "block", "time"])],
      ["sender", (a) => a.payout.from === payout.from && a.payout.from !== record.borrower],
      [
        "debt",
        (a) =>
          a.venus.payer === record.box && a.venus.repaid === rescue.repaid &&
          a.rescue.borrower === record.borrower && a.rescue.market === record.market &&
          same(a.rescue, rescue, ["repaid", "block", "time"]) &&
          a.venus.left === answers.find((b) => !(b instanceof Error)).venus.left,
      ],
      [
        "rest",
        (a) =>
          same(a.rescue, rescue, ["returned", "caller"]) &&
          BigInt(a.rescue.repaid) + BigInt(a.rescue.returned) >= BigInt(a.payout.amount),
      ],
    ];
    const heard = answers.filter((a) => !(a instanceof Error));
    return questions.map(([name, holds]) => ({
      name,
      state: heard.some((a) => !holds(a)) ? "wrong" : heard.length >= 2 ? "ok" : "open",
    }));
  }

  // Asks every node about one record. A node that fails gives an Error in its place.
  async function ask(record, nodes) {
    if (nodes.length < 2) throw Error("two nodes are needed");
    const answers = await Promise.all(
      nodes.map((rpc) => read(rpc, record).catch((e) => e instanceof Error ? e : Error(String(e)))),
    );
    return { answers, checks: compare(record, answers) };
  }

  // --- NEAR's receipt ---

  const bytes = (text) => new TextEncoder().encode(text);
  const base64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const toHex = (data) => [...data].map((b) => b.toString(16).padStart(2, "0")).join("");
  const fromHex = (text) => Uint8Array.from(text.match(/../g), (b) => parseInt(b, 16));
  async function sha256(...parts) {
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", all));
  }

  // The root of the tree that a leaf and its path lead to, as RFC 9162 verifies an inclusion proof.
  async function rootOf(leaf, index, size, path) {
    if (index < 0n || index >= size) throw Error("the log does not reach this receipt");
    let [at, last, hash] = [index, size - 1n, leaf];
    for (const sibling of path) {
      if (last === 0n) throw Error("the path is too long");
      if ((at & 1n) === 1n || at === last) {
        hash = await sha256(Uint8Array.of(1), sibling, hash);
        while ((at & 1n) === 0n && at !== 0n) [at, last] = [at >> 1n, last >> 1n];
      } else {
        hash = await sha256(Uint8Array.of(1), hash, sibling);
      }
      [at, last] = [at >> 1n, last >> 1n];
    }
    if (last !== 0n) throw Error("the path is too short");
    return hash;
  }

  // Checks what NEAR recorded about a payout, without asking anyone: the terms are what the log's entry commits to, the
  // entry is in the log, and the independent witness signed that state of the log. Returns the terms and the time.
  // `entry` is { receipt, head: { payload, signature }, path }, and names no account.
  async function logged(record, entry, key = WITNESS) {
    const { receipt, head, path } = entry;
    if (receipt.version !== 1 || receipt.origin !== LOG) throw Error("this receipt is for another log");

    const signer = await crypto.subtle.importKey("raw", fromHex(key), "Ed25519", false, ["verify"]);
    const message = bytes("naa-checkpoint-witness/v1/response\n" + head.payload);
    if (!await crypto.subtle.verify("Ed25519", signer, base64(head.signature), message)) {
      throw Error("the witness did not sign this");
    }
    const [origin, size, root, ...more] = JSON.parse(head.payload).checkpoint.split("\n");
    if (origin !== LOG || !/^\d+$/.test(size) || more.join("") !== "") {
      throw Error("the witness signed another log");
    }

    const prefix = "near-intents-agent-api/audit/v1\n";
    if (!receipt.opening.startsWith(prefix)) throw Error("this is not an entry of the log");
    const opened = JSON.parse(receipt.opening.slice(prefix.length));
    const fields = Object.keys(opened).sort().join();
    if (opened.action !== "execute.receipt" || fields !== "action,createdAt,evidenceHash,resourceId,salt") {
      throw Error("this entry is not a receipt");
    }
    if (opened.evidenceHash !== toHex(await sha256(bytes(receipt.terms)))) {
      throw Error("the terms were changed");
    }
    const leaf = await sha256(Uint8Array.of(0), await sha256(bytes(receipt.opening)));
    const found = await rootOf(leaf, BigInt(receipt.leaf_index), BigInt(size), path.map(base64));
    if (toHex(found) !== toHex(base64(root))) throw Error("the log does not hold this receipt");

    const terms = JSON.parse(receipt.terms);
    const wrong = [
      [terms.type === "withdraw" && terms.chain === "bsc", "it is not a payout to BNB Chain"],
      [terms.confidential === true, "the payout was not confidential"],
      [lower(terms.recipient) === record.box, "it paid another address"],
      [terms.asset === NEAR_USDT, "it paid another token"],
      [terms.amount_out === record.payout.amount, "it paid another amount"],
      [
        terms.destination_tx_hash === undefined || lower(terms.destination_tx_hash) === record.payout.tx,
        "it names another transaction",
      ],
    ].filter(([ok]) => !ok);
    if (wrong.length > 0) throw Error(wrong[0][1]);
    return { terms, at: opened.createdAt, names: terms.destination_tx_hash !== undefined };
  }

  // Ties NEAR's receipt to the watcher's own decision, as tools/rescue-record.mjs does: the reference follows from the box and
  // the block of the decision, and the ceiling is the order's. Returns that block, or nothing if the record does not name it.
  async function decided({ box, order }, terms) {
    if (order === undefined) return undefined;
    const key = toHex(await sha256(bytes(JSON.stringify([box, order.block]))));
    if (terms.reference !== "nk-" + key) throw Error("it answers another order");
    if (terms.max_amount_in !== order.ceiling) throw Error("it names another ceiling");
    return order.block;
  }

  // --- One verdict on a record. The browser, the texts and web/test/verdict.test.mjs use it, and the test holds it against
  // what `node tools/rescue-record.mjs check` says about the same record ---

  // What NEAR's receipt adds to a record, without asking anyone. `missing` names what is not there, and as long as anything
  // is, only the repayment is proven: that its money was confidential is our own word. The three levels:
  //   repaid   Venus and BNB Chain show the repayment, and no more is proven
  //   matched  NEAR signed a confidential payout with this box, this amount and the reference of the watcher's order
  //   signed   the receipt names this very transaction too
  // A receipt that contradicts the record is an error.
  async function evidence(record, receipt, key) {
    if (receipt === undefined) return { level: "repaid", missing: ["NEAR's signed receipt"] };
    // By its public name, so that a rehearsal can put in a witness of its own, for this and for the command alike.
    const { at, names, terms } = await globalThis.NightkeelChain.logged(record, receipt, key);
    const block = await decided(record, terms);
    if (block === undefined) {
      return {
        level: "repaid",
        missing: ["the watcher's own order, which NEAR's receipt has to answer"],
        at,
        names,
      };
    }
    return { level: names ? "signed" : "matched", missing: [], at, names, block };
  }

  // The questions about one record, each with its answer: "ok", "open" if a source is missing or silent, or "wrong".
  async function examine(record, receipt, nodes, key) {
    const { problems, short, usdt, utc, BRIDGE } = globalThis.NightkeelReserve;
    const lines = [];
    const say = (name, state, text) => lines.push({ name, state, text });
    const wrong = problems(record);
    if (wrong.length > 0) {
      wrong.forEach((text) => say("record", "wrong", `Our record does not add up: ${text}`));
      return { word: "wrong", lines };
    }
    try {
      const { at, block, names } = await evidence(record, receipt, key);
      if (at === undefined) {
        say(
          "near",
          "open",
          "NEAR's signed receipt is missing. That this money was confidential is only our word",
        );
      } else {
        say(
          "near",
          "ok",
          `NEAR's signed log holds a confidential payout of this amount to this box, settled at ${
            utc(Date.parse(at) / 1000)
          }`,
        );
        say(
          "names",
          "ok",
          names
            ? "It names this very transaction"
            : "It names no transaction. Box, amount and reference match, which is circumstantial",
        );
        if (block === undefined) {
          say(
            "order",
            "open",
            "Our record does not hold the watcher's own order, so NEAR's reference proves nothing",
          );
        } else {
          say(
            "order",
            "ok",
            `Its reference follows from this box and block ${block}, in which the watcher decided`,
          );
        }
      }
    } catch (error) {
      // An old browser cannot verify the signature. That is no contradiction.
      const unable = error.name === "NotSupportedError";
      say(
        "near",
        unable ? "open" : "wrong",
        unable ? "This browser cannot verify NEAR's signature" : `NEAR's receipt: ${error.message}`,
      );
    }

    const { answers, checks } = await ask(record, nodes);
    const heard = answers.find((a) => !(a instanceof Error));
    const { payout, rescue, venus } = heard ?? {};
    const texts = {
      payout: [
        "Did the money reach the rescue box?",
        () => `${usdt(payout.amount)} reached the rescue box at ${utc(payout.time)}`,
      ],
      sender: [
        "Who sent it?",
        () =>
          `It came from ${short(payout.from)}${
            payout.from === BRIDGE ? ", NEAR's Omni Bridge" : ""
          }, not from the borrower`,
      ],
      box: [
        "Does the box belong to this loan?",
        () => "Our factory names this box for this loan, and no other",
      ],
      debt: [
        "Is the debt lower?",
        () =>
          `Venus itself recorded the repayment: ${usdt(venus.repaid)} less debt at ${utc(rescue.time)}, and ${
            usdt(venus.left)
          } still owed`,
      ],
      rest: [
        "Where did the rest go?",
        () => `${usdt(rescue.returned)} went back to the borrower, and nothing anywhere else`,
      ],
    };
    for (const [name, [question, answer]] of Object.entries(texts)) {
      const { state } = checks.find((c) => c.name === name);
      say(name, state, state === "ok" ? answer() : question);
    }
    answers.forEach((a, i) => {
      if (a instanceof Error) say("node", isSilent(a) ? "open" : "wrong", `Node ${i + 1}: ${a.message}`);
    });
    return { word: wordFor(lines), lines };
  }
  const wordFor = (lines) =>
    lines.some(({ state }) => state === "wrong")
      ? "wrong"
      : lines.some(({ state }) => state === "open")
      ? "incomplete"
      : "complete";

  // A payout, a repayment or a receipt that stands in two entries. Each counts once.
  function reused(records, receipts) {
    const id = (record) => {
      const { opening } = receipts[record.payout.tx]?.receipt ?? {};
      return opening && JSON.parse(opening.slice(opening.indexOf("{"))).resourceId;
    };
    const uses = [["payout", (r) => r.payout.tx], ["repayment", (r) => r.rescue.tx], ["receipt of NEAR", id]];
    return uses.flatMap(([what, of]) => {
      const values = records.map(of);
      return values.flatMap((value, i) =>
        value !== undefined && values.indexOf(value) < i
          ? [`The ${what} of entry ${i + 1} counts already`]
          : []
      );
    });
  }

  // Every entry, and one word for all of them.
  async function verdict(records, receipts, nodes, key) {
    const entries = [];
    for (const record of records) {
      entries.push(await examine(record, receipts[record?.payout?.tx], nodes, key));
    }
    const words = entries.map(({ word }) => word);
    const twice = words.includes("wrong") ? [] : reused(records, receipts);
    const word = twice.length > 0 || words.includes("wrong")
      ? "wrong"
      : words.includes("incomplete")
      ? "incomplete"
      : "complete";
    return { word, entries, twice };
  }

  globalThis.NightkeelChain = Object.freeze({
    NODES,
    SPARES,
    either,
    voices,
    Silent,
    connect,
    read,
    compare,
    ask,
    rootOf,
    logged,
    decided,
    evidence,
    examine,
    verdict,
  });
})();
