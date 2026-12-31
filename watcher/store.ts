import { chmodSync, closeSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Saved } from "./health.ts";
import { checkBox } from "./oneclick.ts";

// Amounts are BigInt, which JSON lacks. They are written as "123n", a form no other field here can take.
export function encode(value: unknown): string {
  return JSON.stringify(value, (_, v) => typeof v === "bigint" ? v + "n" : v);
}
export function decode(text: string) {
  return JSON.parse(text, (_, v) => typeof v === "string" && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v);
}

// The watcher's memory: one SQLite file per box. Each write is on disk when its method returns.
// The file names a loan next to its reserve, so only its owner may read it.
export class Store {
  readonly saved: Saved;
  #db: DatabaseSync;

  // A missing or empty file is an error unless `create` is set. A lost state must stop the watcher, because a fresh one
  // could pay a second time for an order that is still on its way.
  // `sync: false` is for tests. It survives the end of the process, not a power cut.
  constructor(
    directory: string,
    box: string,
    route: "warm" | "cold",
    { create = false, sync = true }: { create?: boolean; sync?: boolean } = {},
  ) {
    checkBox(box);
    const path = join(directory, box + ".sqlite");
    if (!create && !existsSync(path)) throw Error("No saved state for this box");
    closeSync(openSync(path, "a", 0o600));
    chmodSync(path, 0o600);
    this.#db = new DatabaseSync(path);
    try {
      // The lock lasts as long as the connection. The system drops it when the process ends, however it ends.
      this.#db.exec(`
        PRAGMA locking_mode = EXCLUSIVE;
        PRAGMA journal_mode = DELETE;
        PRAGMA synchronous = ${sync ? "EXTRA" : "OFF"};
        PRAGMA fullfsync = ${sync ? "ON" : "OFF"};
        BEGIN EXCLUSIVE;
        CREATE TABLE IF NOT EXISTS watcher (
          id INTEGER PRIMARY KEY CHECK (id = 1), box TEXT NOT NULL, route TEXT NOT NULL, saved TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS request (key TEXT PRIMARY KEY, body TEXT NOT NULL, operation TEXT) STRICT;
        CREATE TABLE IF NOT EXISTS deposit (address TEXT PRIMARY KEY) STRICT;
        CREATE TABLE IF NOT EXISTS payout (key TEXT PRIMARY KEY) STRICT;
        CREATE TABLE IF NOT EXISTS allowed (payouts INTEGER NOT NULL) STRICT;`);
      const row = this.#db.prepare("SELECT box, route, saved FROM watcher").get();
      if (row && create) throw Error("This box already has a saved state");
      if (!row && !create) throw Error("No saved state for this box");
      if (row && (row.box !== box || row.route !== route)) throw Error("State of another box or route");
      this.saved = row ? decode(String(row.saved)) : { state: "READY", frozen: false, block: -1 };
      if (!row) {
        this.#db.prepare("INSERT INTO watcher VALUES (1, ?, ?, ?)").run(box, route, encode(this.saved));
      }
      // Tables and first state together: an interrupted first start leaves nothing, and can be repeated.
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.close();
      if (/locked/.test(String(error))) throw Error("Another watcher is running for this box");
      throw error;
    }
  }

  // Pass this to LoanWatcher as `persist`.
  save = (saved: Saved): void => {
    this.#db.prepare("UPDATE watcher SET saved = ? WHERE id = 1").run(encode(saved));
  };

  // The exact body for a key, kept before it is first sent. A second call returns the first body, whatever it is given:
  // NEAR refuses a known key with another body.
  request(key: string, body?: unknown): string | undefined {
    if (body !== undefined) {
      this.#db.prepare("INSERT INTO request (key, body) VALUES (?, ?) ON CONFLICT DO NOTHING")
        .run(key, encode(body));
    }
    return this.#db.prepare("SELECT body FROM request WHERE key = ?").get(key)?.body as string | undefined;
  }

  // The operation NEAR opened for a key. Once it is known, nothing is sent again.
  operation(key: string, id?: string): string | undefined {
    if (id !== undefined) this.#db.prepare("UPDATE request SET operation = ? WHERE key = ?").run(id, key);
    const known = this.#db.prepare("SELECT operation FROM request WHERE key = ?").get(key)?.operation;
    return known as string | undefined ?? undefined;
  }

  // How many payouts this file may ever order, and how many it has. Only a larger number changes the first, and a
  // restart changes neither. A file that was never given a number allows none.
  allowed(payouts = 0): number {
    const known = this.#db.prepare("SELECT max(payouts) AS n FROM allowed").get()?.n as number | null;
    if (payouts <= (known ?? 0)) return known ?? 0;
    this.#db.prepare("INSERT INTO allowed VALUES (?)").run(payouts);
    return payouts;
  }
  ordered(): number {
    return this.#db.prepare("SELECT count(*) AS n FROM payout").get()!.n as number;
  }
  // Takes one place for this payout, just before it is first sent. It keeps the place for ever, also if it is refused.
  claim(key: string): boolean {
    const mine = this.#db.prepare("SELECT 1 FROM payout WHERE key = ?").get(key) !== undefined;
    if (!mine && this.ordered() >= this.allowed()) return false;
    this.#db.prepare("INSERT INTO payout VALUES (?) ON CONFLICT DO NOTHING").run(key);
    return true;
  }

  // The deposits a wallet was asked to pay, for shieldedFunding().
  attempts = {
    has: (address: string): boolean =>
      this.#db.prepare("SELECT 1 FROM deposit WHERE address = ?").get(address) !== undefined,
    add: (address: string): void => {
      this.#db.prepare("INSERT INTO deposit VALUES (?)").run(address);
    },
  };

  close(): void {
    this.#db.close();
  }
}
