// Append-only event log + projection tables (docs/SPEC.md §8, §18), on SQLite or Postgres.
//
// SQLite (node:sqlite, built into Node 22) is for development, tests and a single-instance hub.
// Postgres is for production: several hub instances can share it. Both run the same SQL and the same
// projection code; only the schema, placeholders and JSON access differ (see the backends below).
//
// Writes are serialized: SQLite takes its write lock (BEGIN IMMEDIATE) and Postgres a transaction-level
// advisory lock, so two writers never interleave, on one instance or many. A projection step reads the
// state it changes inside the same transaction, so a repeated or late event never settles anything twice.
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { LedgerEvent, Member, Obligation, Payment, Receipt, Trip } from "@evenlane/shared";
import { applyOffset, remaining, settle } from "@evenlane/ledger";

const PROJECTION_TABLES = ["payments", "obligations", "receipts", "members", "trips"] as const;
type Arg = string | number | null;

/** The SQL a store runs, with `?` placeholders. */
export interface Exec {
  run(sql: string, ...args: Arg[]): Promise<void>;
  get<T>(sql: string, ...args: Arg[]): Promise<T | undefined>;
  all<T>(sql: string, ...args: Arg[]): Promise<T[]>;
}

export interface Backend extends Exec {
  readonly dialect: "sqlite" | "pg";
  /** Run `fn` in one write transaction; writers never interleave. */
  tx<R>(fn: (x: Exec) => Promise<R>): Promise<R>;
  /** Whether this instance runs the background jobs (sweeper, rebalancer). One instance at a time. */
  isLeader(): Promise<boolean>;
  close(): Promise<void>;
}

function schema(dialect: "sqlite" | "pg"): string {
  const id = dialect === "pg" ? "BIGSERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT";
  const big = dialect === "pg" ? "BIGINT" : "INTEGER";
  return `
    CREATE TABLE IF NOT EXISTS events (
      id ${id}, trip_id TEXT NOT NULL, type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_trip ON events(trip_id, id);
    CREATE TABLE IF NOT EXISTS trips (
      seq ${id}, id TEXT UNIQUE NOT NULL, join_code TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members (
      seq ${id}, id TEXT UNIQUE NOT NULL,
      trip_id TEXT NOT NULL REFERENCES trips(id), token_hash TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts (
      seq ${id}, id TEXT UNIQUE NOT NULL, trip_id TEXT NOT NULL REFERENCES trips(id), data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS obligations (
      seq ${id}, id TEXT UNIQUE NOT NULL, trip_id TEXT NOT NULL REFERENCES trips(id),
      receipt_id TEXT NOT NULL REFERENCES receipts(id), data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS payments (
      seq ${id}, id TEXT UNIQUE NOT NULL, trip_id TEXT NOT NULL REFERENCES trips(id),
      obligation_id TEXT NOT NULL REFERENCES obligations(id), status TEXT NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS payments_status ON payments(status);
    CREATE INDEX IF NOT EXISTS members_trip ON members(trip_id);
    CREATE INDEX IF NOT EXISTS receipts_trip ON receipts(trip_id);
    CREATE INDEX IF NOT EXISTS obligations_trip ON obligations(trip_id);
    CREATE INDEX IF NOT EXISTS payments_trip ON payments(trip_id);
    CREATE INDEX IF NOT EXISTS payments_obligation ON payments(obligation_id);
    -- At most one payment in flight per obligation, enforced by the database itself.
    CREATE UNIQUE INDEX IF NOT EXISTS payments_one_pending ON payments(obligation_id) WHERE status = 'pending';
    -- When each operator alert last went out, so its hourly limit survives a restart. Not an event:
    -- it is bookkeeping for the alerter, not part of any tab.
    CREATE TABLE IF NOT EXISTS alerts_sent (key TEXT PRIMARY KEY, at ${big} NOT NULL)
  `;
}

// ---------- SQLite backend ----------

export class SqliteBackend implements Backend {
  readonly dialect = "sqlite" as const;
  private readonly db: DatabaseSync;
  private stmts = new Map<string, StatementSync>();
  /** One transaction at a time on the single connection; reads wait for an open one to finish. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(`PRAGMA foreign_keys = ON;${schema("sqlite")};`);
  }

  private q(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) this.stmts.set(sql, (s = this.db.prepare(sql)));
    return s;
  }
  private raw: Exec = {
    run: async (sql, ...args) => void this.q(sql).run(...args),
    get: async <T>(sql: string, ...args: Arg[]) => this.q(sql).get(...args) as T | undefined,
    all: async <T>(sql: string, ...args: Arg[]) => this.q(sql).all(...args) as T[],
  };
  private exclusive<R>(fn: () => Promise<R>): Promise<R> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }
  run(sql: string, ...args: Arg[]) { return this.exclusive(() => this.raw.run(sql, ...args)); }
  get<T>(sql: string, ...args: Arg[]) { return this.exclusive(() => this.raw.get<T>(sql, ...args)); }
  all<T>(sql: string, ...args: Arg[]) { return this.exclusive(() => this.raw.all<T>(sql, ...args)); }
  tx<R>(fn: (x: Exec) => Promise<R>): Promise<R> {
    return this.exclusive(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const r = await fn(this.raw);
        this.db.exec("COMMIT");
        return r;
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    });
  }
  async isLeader() { return true; }
  async close() { await this.queue; this.db.close(); }
}

// ---------- Postgres backend ----------

/** Lock keys every instance agrees on; the numbers mean nothing else. */
const WRITE_LOCK = 72_771_001;
const LEADER_LOCK = 72_771_002;

type PgQuery = (text: string, values?: unknown[]) => Promise<{ rows: any[] }>;
type PgClient = { query: PgQuery; release: (destroy?: boolean) => void };
type PgPool = { query: PgQuery; connect: () => Promise<PgClient>; end: () => Promise<void> };

const toPg = (sql: string) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };

export class PgBackend implements Backend {
  readonly dialect = "pg" as const;
  private leaderClient?: PgClient;
  private leader = false;

  private constructor(private readonly pool: PgPool, private readonly schemaName?: string) {}

  /** Connect and create the tables if needed. `schema` isolates a test's tables in their own schema. */
  static async connect(url: string, opts: { schema?: string; max?: number; exitOnIdle?: boolean } = {}): Promise<PgBackend> {
    const { default: pg } = await import("pg");
    const ssl = /sslmode=(require|verify)/.test(url) ? { rejectUnauthorized: false } : undefined;
    if (opts.schema && !/^[a-z_][a-z0-9_]*$/.test(opts.schema)) throw new Error("bad schema name");
    if (opts.schema) {
      const admin = new pg.Client({ connectionString: url, ssl });
      await admin.connect();
      await admin.query(`CREATE SCHEMA IF NOT EXISTS ${opts.schema}`);
      await admin.end();
    }
    const pool = new pg.Pool({
      connectionString: url, ssl, max: opts.max ?? 10,
      // Tests never close their stores; let the process exit once the pool is idle.
      ...(opts.exitOnIdle ? { allowExitOnIdle: true, idleTimeoutMillis: 1000 } : {}),
      ...(opts.schema ? { options: `-c search_path=${opts.schema}` } : {}),
    }) as unknown as PgPool;
    const b = new PgBackend(pool, opts.schema);
    // Creating the tables takes the write lock, so two instances starting together don't race.
    await b.tx(async (x) => { for (const stmt of schema("pg").split(";").map((s) => s.trim()).filter(Boolean)) await x.run(stmt); });
    return b;
  }

  private exec(query: PgQuery): Exec {
    return {
      run: async (sql, ...args) => void (await query(toPg(sql), args)),
      get: async <T>(sql: string, ...args: Arg[]) => (await query(toPg(sql), args)).rows[0] as T | undefined,
      all: async <T>(sql: string, ...args: Arg[]) => (await query(toPg(sql), args)).rows as T[],
    };
  }
  private get poolExec() { return this.exec((t, v) => this.pool.query(t, v)); }
  run(sql: string, ...args: Arg[]) { return this.poolExec.run(sql, ...args); }
  get<T>(sql: string, ...args: Arg[]) { return this.poolExec.get<T>(sql, ...args); }
  all<T>(sql: string, ...args: Arg[]) { return this.poolExec.all<T>(sql, ...args); }

  async tx<R>(fn: (x: Exec) => Promise<R>): Promise<R> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock($1)", [WRITE_LOCK]);
      const r = await fn(this.exec((t, v) => c.query(t, v)));
      await c.query("COMMIT");
      return r;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  /**
   * A session-level advisory lock on a connection of its own: held while that connection lives, so an
   * instance that dies gives it up and another takes over at its next check.
   */
  async isLeader(): Promise<boolean> {
    try {
      if (!this.leaderClient) this.leaderClient = await this.pool.connect();
      if (this.leader) {
        await this.leaderClient.query("SELECT 1"); // still connected, so still holding the lock
        return true;
      }
      const r = await this.leaderClient.query("SELECT pg_try_advisory_lock($1) AS ok", [LEADER_LOCK]);
      this.leader = r.rows[0]?.ok === true;
      return this.leader;
    } catch {
      this.leader = false;
      this.leaderClient?.release(true);
      this.leaderClient = undefined;
      return false;
    }
  }

  async close() {
    this.leaderClient?.release(true);
    this.leaderClient = undefined;
    if (this.schemaName?.startsWith("t_")) await this.pool.query(`DROP SCHEMA IF EXISTS ${this.schemaName} CASCADE`).catch(() => undefined);
    await this.pool.end();
  }
}

/** A backend that is still connecting: every call waits for it. Lets a test build its store synchronously. */
export function lazyBackend(dialect: Backend["dialect"], ready: Promise<Backend>): Backend {
  ready.catch(() => undefined); // reported by the first call instead
  return {
    dialect,
    run: async (sql, ...a) => (await ready).run(sql, ...a),
    get: async (sql, ...a) => (await ready).get(sql, ...a),
    all: async (sql, ...a) => (await ready).all(sql, ...a),
    tx: async (fn) => (await ready).tx(fn),
    isLeader: async () => (await ready).isLeader(),
    close: async () => (await ready).close(),
  };
}

// ---------- the store ----------

export class Store {
  readonly backend: Backend;

  /** `new Store(path)` opens SQLite (":memory:" for tests); `Store.open` also does Postgres. */
  constructor(pathOrBackend: string | Backend) {
    this.backend = typeof pathOrBackend === "string" ? new SqliteBackend(pathOrBackend) : pathOrBackend;
  }

  /** Postgres when `databaseUrl` is set, else SQLite at `databasePath`. */
  /**
   * Postgres when `databaseUrl` is set, else the SQLite file. With `migrateFrom` (a SQLite file) and an
   * empty Postgres, every event is copied over first and the copy checked; a non-empty Postgres is
   * left alone, so the step is safe to leave on.
   */
  static async open(opts: { databaseUrl?: string; databasePath?: string; migrateFrom?: string; log?: (m: string) => void }): Promise<Store> {
    if (!opts.databaseUrl) return new Store(opts.databasePath ?? "./data/evenlane.sqlite");
    const store = new Store(await PgBackend.connect(opts.databaseUrl));
    if (opts.migrateFrom) {
      const log = opts.log ?? ((m) => console.log(m));
      const { existsSync } = await import("node:fs");
      if (!existsSync(opts.migrateFrom)) {
        log(`[store] migrate: no SQLite file at ${opts.migrateFrom}; nothing to copy`);
      } else {
        const source = new Store(opts.migrateFrom);
        try {
          const r = await store.copyFrom(source);
          if (r.skipped === "target_not_empty") log(`[store] migrate: Postgres already holds data (${await store.eventCount()} events); the SQLite file (${await source.eventCount()} events) was not copied`);
          else if (r.skipped === "source_empty") log("[store] migrate: the SQLite file is empty; nothing to copy");
          else log(`[store] migrate: copied ${r.copied} events from SQLite to Postgres and checked the result`);
        } finally {
          await source.close();
        }
      }
    }
    return store;
  }

  get dialect() { return this.backend.dialect; }
  isLeader() { return this.backend.isLeader(); }
  close() { return this.backend.close(); }

  /** A JSON field of `data`, as text. */
  private j(field: string): string {
    return this.dialect === "pg" ? `(data::jsonb->>'${field}')` : `json_extract(data, '$.${field}')`;
  }
  private jTrue(field: string): string {
    return this.dialect === "pg" ? `(data::jsonb->>'${field}') = 'true'` : `json_extract(data, '$.${field}') = 1`;
  }

  /** When the alert with this key last went out (ms), if ever. */
  async alertSentAt(key: string): Promise<number | undefined> {
    const row = await this.backend.get<{ at: number | string }>("SELECT at FROM alerts_sent WHERE key = ?", key);
    return row ? Number(row.at) : undefined;
  }

  /**
   * Record that the alert with this key goes out now, unless it went out in the last `windowMs`.
   * True when this caller should send it. One write transaction, so two instances never both send.
   */
  claimAlert(key: string, at: number, windowMs: number): Promise<boolean> {
    return this.backend.tx(async (x) => {
      const row = await x.get<{ at: number | string }>("SELECT at FROM alerts_sent WHERE key = ?", key);
      if (row && at - Number(row.at) < windowMs) return false;
      await x.run("INSERT INTO alerts_sent (key, at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at", key, at);
      await x.run("DELETE FROM alerts_sent WHERE at < ?", at - 7 * 24 * 60 * 60_000);
      return true;
    });
  }

  /**
   * Claim every key at once, or none: false (and nothing written) if any of them was claimed in the
   * last `windowMs`. Used for limits such as one faucet claim a day per connection and per address.
   */
  claimAll(keys: string[], at: number, windowMs: number): Promise<boolean> {
    return this.backend.tx(async (x) => {
      for (const key of keys) {
        const row = await x.get<{ at: number | string }>("SELECT at FROM alerts_sent WHERE key = ?", key);
        if (row && at - Number(row.at) < windowMs) return false;
      }
      for (const key of keys) await x.run("INSERT INTO alerts_sent (key, at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at", key, at);
      return true;
    });
  }

  /** Give back a claim made at `at` (it didn't go through), leaving any later claim alone. */
  async releaseClaim(keys: string[], at: number): Promise<void> {
    await this.backend.tx(async (x) => {
      for (const key of keys) await x.run("DELETE FROM alerts_sent WHERE key = ? AND at = ?", key, at);
    });
  }

  /** Insert events and update the projection in one transaction. */
  async append(tripId: string, events: LedgerEvent[]): Promise<void> {
    await this.backend.tx(async (x) => {
      for (const e of events) {
        await x.run("INSERT INTO events (trip_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)", tripId, e.type, JSON.stringify(e), new Date().toISOString());
        await this.project(x, e);
      }
    });
  }

  /**
   * Apply one event to the projection. Payment events are idempotent: a late or repeated answer
   * from the node never throws and never settles an obligation twice. Decisions depend only on
   * the projection state at that point in the log, so replay reproduces them exactly.
   */
  private async project(x: Exec, e: LedgerEvent): Promise<void> {
    const one = async <T>(table: string, id: string): Promise<T> => {
      const row = await x.get<{ data: string }>(`SELECT data FROM ${table} WHERE id = ?`, id);
      if (!row) throw new Error(`projection: ${table} ${id} missing`);
      return JSON.parse(row.data) as T;
    };
    const putMember = (m: Member) => x.run("UPDATE members SET data = ? WHERE id = ?", JSON.stringify(m), m.id);
    const putObligation = (o: Obligation) => x.run("UPDATE obligations SET data = ? WHERE id = ?", JSON.stringify(o), o.id);
    const putPayment = (p: Payment) => x.run("UPDATE payments SET status = ?, data = ? WHERE id = ?", p.status, JSON.stringify(p), p.id);

    switch (e.type) {
      case "TripCreated":
        return x.run("INSERT INTO trips (id, join_code, data) VALUES (?, ?, ?)", e.trip.id, e.trip.joinCode, JSON.stringify(e.trip));
      case "MemberJoined":
        return x.run("INSERT INTO members (id, trip_id, token_hash, data) VALUES (?, ?, ?, ?)", e.member.id, e.member.tripId, e.member.tokenHash, JSON.stringify(e.member));
      case "MemberPubkeySet":
        return putMember({ ...(await one<Member>("members", e.memberId)), fiberPubkey: e.fiberPubkey });
      case "TripArchived": {
        const row = await x.get<{ data: string }>("SELECT data FROM trips WHERE id = ?", e.tripId);
        const t = row ? (JSON.parse(row.data) as Trip) : null;
        if (t && !t.archivedAt) await x.run("UPDATE trips SET data = ? WHERE id = ?", JSON.stringify({ ...t, archivedAt: e.at }), t.id);
        return;
      }
      case "MemberLeft": {
        const m = await one<Member>("members", e.memberId);
        if (!m.leftAt) await putMember({ ...m, leftAt: e.at });
        return;
      }
      case "ReceiptAdded":
        return x.run("INSERT INTO receipts (id, trip_id, data) VALUES (?, ?, ?)", e.receipt.id, e.receipt.tripId, JSON.stringify(e.receipt));
      case "ObligationsIssued":
        for (const o of e.obligations) await x.run("INSERT INTO obligations (id, trip_id, receipt_id, data) VALUES (?, ?, ?, ?)", o.id, o.tripId, o.receiptId, JSON.stringify(o));
        return;
      case "ObligationsOffset":
        for (const o of e.offsets) await putObligation(applyOffset(await one<Obligation>("obligations", o.obligationId), o.amountMinor));
        return;
      case "PaymentStarted":
        return x.run("INSERT INTO payments (id, trip_id, obligation_id, status, data) VALUES (?, ?, ?, ?, ?)",
          e.payment.id, e.payment.tripId, e.payment.obligationId, e.payment.status, JSON.stringify(e.payment));
      case "PaymentInvoiced": {
        const p = await one<Payment>("payments", e.paymentId);
        if (p.status === "pending") await putPayment({ ...p, invoiceAddress: e.invoiceAddress, paymentHash: e.paymentHash, ...(e.payeePubkey ? { payeePubkey: e.payeePubkey } : {}) });
        return;
      }
      case "PaymentSettled": {
        const p = await one<Payment>("payments", e.paymentId);
        if (p.status === "succeeded") return; // repeated answer: nothing to do
        const o = await one<Obligation>("obligations", p.obligationId);
        const t = await one<Trip>("trips", p.tripId);
        // A payment that really happened is always recorded as succeeded. It settles as much of the
        // share as is still owed (all of a partial payment, usually); anything beyond that is kept as an
        // overpayment for the two people to settle by hand.
        const paid = BigInt(p.amountMinor);
        const left = o.status === "open" ? remaining(o) : 0n;
        const applied = paid < left ? paid : left;
        const excess = paid - applied;
        const unit = t.asset?.kind === "udt" ? `base units of ${t.asset.name}` : "shannons";
        await putPayment({
          ...p, status: "succeeded", paymentHash: e.paymentHash, feeMinor: e.feeMinor, needsOperator: false, ...(e.at ? { settledAt: e.at } : {}), ...(e.preimage ? { preimage: e.preimage } : {}), ...(e.by ? { proofBy: e.by } : {}),
          error: excess > 0n ? `OVERPAID: ${excess} ${unit} more than was left on this share; settle the difference by hand.` : null,
        });
        if (applied > 0n) await putObligation(settle(o, applied.toString()));
        return;
      }
      case "PaymentFailed": {
        const p = await one<Payment>("payments", e.paymentId);
        if (p.status === "pending") await putPayment({ ...p, status: "failed", error: e.error, needsOperator: false });
        return;
      }
      case "PaymentFlagged": {
        const p = await one<Payment>("payments", e.paymentId);
        if (p.status === "pending") await putPayment({ ...p, needsOperator: true });
        return;
      }
    }
  }

  // ---------- reads ----------

  private async one<T>(sql: string, ...args: Arg[]): Promise<T | null> {
    const row = await this.backend.get<{ data: string }>(sql, ...args);
    return row ? (JSON.parse(row.data) as T) : null;
  }
  private async many<T>(sql: string, ...args: Arg[]): Promise<T[]> {
    return (await this.backend.all<{ data: string }>(sql, ...args)).map((r) => JSON.parse(r.data) as T);
  }
  private async count(sql: string, ...args: Arg[]): Promise<number> {
    return Number((await this.backend.get<{ n: number | string }>(sql, ...args))?.n ?? 0);
  }

  trip(id: string) { return this.one<Trip>("SELECT data FROM trips WHERE id = ?", id); }
  /** Every tab, newest first (operator view). */
  allTrips(limit = 500) { return this.many<Trip>("SELECT data FROM trips ORDER BY seq DESC LIMIT ?", limit); }
  tripByJoinCode(code: string) { return this.one<Trip>("SELECT data FROM trips WHERE join_code = ?", code); }
  member(id: string) { return this.one<Member>("SELECT data FROM members WHERE id = ?", id); }
  memberByTokenHash(h: string) { return this.one<Member>("SELECT data FROM members WHERE token_hash = ?", h); }
  members(tripId: string) { return this.many<Member>("SELECT data FROM members WHERE trip_id = ? ORDER BY seq", tripId); }
  receipt(id: string) { return this.one<Receipt>("SELECT data FROM receipts WHERE id = ?", id); }
  receipts(tripId: string) { return this.many<Receipt>("SELECT data FROM receipts WHERE trip_id = ? ORDER BY seq", tripId); }
  receiptCount(tripId: string) { return this.count("SELECT COUNT(*) AS n FROM receipts WHERE trip_id = ?", tripId); }
  obligations(tripId: string) { return this.many<Obligation>("SELECT data FROM obligations WHERE trip_id = ? ORDER BY seq", tripId); }
  obligation(id: string) { return this.one<Obligation>("SELECT data FROM obligations WHERE id = ?", id); }
  payments(tripId: string) { return this.many<Payment>("SELECT data FROM payments WHERE trip_id = ? ORDER BY seq", tripId); }
  payment(id: string) { return this.one<Payment>("SELECT data FROM payments WHERE id = ?", id); }
  paymentsForObligation(id: string) { return this.many<Payment>("SELECT data FROM payments WHERE obligation_id = ? ORDER BY seq", id); }
  /** Every payment, oldest first (operator evidence). */
  allPayments() { return this.many<Payment>("SELECT data FROM payments ORDER BY seq"); }
  pendingPayments() { return this.many<Payment>("SELECT data FROM payments WHERE status = 'pending' ORDER BY seq"); }
  failedPaymentsSince(iso: string) {
    return this.many<Payment>(`SELECT data FROM payments WHERE status = 'failed' AND ${this.j("createdAt")} >= ? ORDER BY seq`, iso);
  }
  /**
   * Total the hub's own nodes may have sent since `iso` (pending or settled), optionally for one trip, in
   * one asset: a CKB limit is not used up by stablecoin payments. Direct payments are not the hub's money.
   */
  async spentSince(iso: string, tripId?: string, assetKey = "ckb"): Promise<bigint> {
    const base = `SELECT data FROM payments WHERE status IN ('pending','succeeded') AND ${this.j("createdAt")} >= ? AND COALESCE(${this.j("mode")}, 'live') = 'live'`;
    const rows = tripId ? await this.many<Payment>(`${base} AND trip_id = ?`, iso, tripId) : await this.many<Payment>(base, iso);
    const keys = new Map<string, string>();
    let total = 0n;
    for (const p of rows) {
      if (!keys.has(p.tripId)) keys.set(p.tripId, assetKeyOf((await this.trip(p.tripId))?.asset));
      if (keys.get(p.tripId) === assetKey) total += BigInt(p.amountMinor);
    }
    return total;
  }
  pendingPaymentsForTrip(tripId: string) { return this.many<Payment>("SELECT data FROM payments WHERE trip_id = ? AND status = 'pending' ORDER BY seq", tripId); }

  /**
   * Public network figures for the landing page: counts and the latest settled payments, no names.
   * Archived tabs (test tabs the operator removed) are left out of the counts; their payments, which
   * really moved money, still count. Amounts are kept per asset: CKB and a stablecoin never add up.
   */
  async stats(recent = 20) {
    const live = `trip_id IN (SELECT id FROM trips WHERE ${this.j("archivedAt")} IS NULL)`;
    const done = await this.many<Payment>("SELECT data FROM payments WHERE status = 'succeeded' ORDER BY seq DESC");
    const keys = new Map<string, string>();
    const units = new Map<string, string>();
    for (const t of await this.many<Trip>("SELECT data FROM trips")) {
      keys.set(t.id, assetKeyOf(t.asset));
      units.set(t.id, t.asset?.kind === "udt" ? t.asset.name : "CKB");
    }
    const settled: Record<string, bigint> = {};
    for (const p of done) { const k = keys.get(p.tripId) ?? "ckb"; settled[k] = (settled[k] ?? 0n) + BigInt(p.amountMinor); }
    return {
      tabs: await this.count(`SELECT COUNT(*) AS n FROM trips WHERE ${this.j("archivedAt")} IS NULL`),
      people: await this.count(`SELECT COUNT(*) AS n FROM members WHERE ${this.j("leftAt")} IS NULL AND ${live}`),
      receipts: await this.count(`SELECT COUNT(*) AS n FROM receipts WHERE ${live}`),
      payments: done.length,
      settledMinor: (settled.ckb ?? 0n).toString(),
      settledByAsset: Object.fromEntries(Object.entries(settled).map(([k, v]) => [k, v.toString()])),
      recent: done.slice(0, recent).map((p) => ({ paymentHash: p.paymentHash, amountMinor: p.amountMinor, feeMinor: p.feeMinor, asset: keys.get(p.tripId) ?? "ckb", unit: units.get(p.tripId) ?? "CKB", at: p.settledAt ?? p.createdAt, proofBy: p.proofBy ?? null })),
    };
  }

  /** What an operator should look at: payments flagged as stuck, and payments that overpaid a share. */
  async attention() {
    return {
      stuck: await this.many<Payment>(`SELECT data FROM payments WHERE status = 'pending' AND ${this.jTrue("needsOperator")} ORDER BY seq`),
      overpaid: await this.many<Payment>(`SELECT data FROM payments WHERE status = 'succeeded' AND ${this.j("error")} LIKE 'OVERPAID%' ORDER BY seq`),
    };
  }

  /** Any payment (whatever its status) for this hash: an invoice must not be posted twice. */
  paymentByHashAny(hash: string) { return this.one<Payment>(`SELECT data FROM payments WHERE ${this.j("paymentHash")} = ?`, hash); }
  paymentByHash(hash: string) { return this.one<Payment>(`SELECT data FROM payments WHERE ${this.j("paymentHash")} = ? AND status = 'succeeded'`, hash); }

  /** Id of the newest event for a trip. Every change to a trip is an event, so this versions the trip view. */
  async tripVersion(tripId: string): Promise<number> {
    const row = await this.backend.get<{ v: number | string | null }>("SELECT MAX(id) AS v FROM events WHERE trip_id = ?", tripId);
    return Number(row?.v ?? 0);
  }

  // ---------- replay (§18) and copying ----------

  /** Full projection contents, for the replay test. */
  async snapshot(): Promise<Record<string, unknown[]>> {
    const out: Record<string, unknown[]> = {};
    for (const t of PROJECTION_TABLES) out[t] = await this.many(`SELECT data FROM ${t} ORDER BY seq`);
    return out;
  }

  /** Every event, oldest first: what a copy to another database replays. */
  async events(): Promise<{ tripId: string; event: LedgerEvent; createdAt: string }[]> {
    const rows = await this.backend.all<{ trip_id: string; payload_json: string; created_at: string }>("SELECT trip_id, payload_json, created_at FROM events ORDER BY id");
    return rows.map((r) => ({ tripId: r.trip_id, event: JSON.parse(r.payload_json) as LedgerEvent, createdAt: r.created_at }));
  }

  /**
   * Copy every event from another store (an old SQLite file) into this one, which must be empty, then
   * check the copy rebuilt the same state. Run once, while nothing writes to the source. Several
   * instances may start at once: the copy is one transaction and the emptiness check is inside it.
   */
  async copyFrom(source: Store): Promise<{ copied: number; skipped?: "target_not_empty" | "source_empty" }> {
    const rows = await source.events();
    if (rows.length === 0) return { copied: 0, skipped: "source_empty" };
    const copied = await this.backend.tx(async (x) => {
      const n = await x.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM events");
      if (Number(n?.n ?? 0) > 0) return -1;
      for (const r of rows) {
        await x.run("INSERT INTO events (trip_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)", r.tripId, r.event.type, JSON.stringify(r.event), r.createdAt);
        await this.project(x, r.event);
      }
      return rows.length;
    });
    if (copied < 0) return { copied: 0, skipped: "target_not_empty" };
    const [a, b] = [JSON.stringify(await source.snapshot()), JSON.stringify(await this.snapshot())];
    if (a !== b) throw new Error("copy check failed: the copied database does not rebuild the same tabs, shares and payments");
    return { copied };
  }

  /** Append events exactly as they were recorded elsewhere, keeping their times: copying a database. */
  async importEvents(rows: { tripId: string; event: LedgerEvent; createdAt: string }[]): Promise<void> {
    await this.backend.tx(async (x) => {
      for (const r of rows) {
        await x.run("INSERT INTO events (trip_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)", r.tripId, r.event.type, JSON.stringify(r.event), r.createdAt);
        await this.project(x, r.event);
      }
    });
  }

  eventCount() { return this.count("SELECT COUNT(*) AS n FROM events"); }

  async rebuildProjection(): Promise<void> {
    const events = await this.backend.all<{ payload_json: string }>("SELECT payload_json FROM events ORDER BY id");
    await this.backend.tx(async (x) => {
      for (const t of PROJECTION_TABLES) await x.run(`DELETE FROM ${t}`);
      for (const r of events) await this.project(x, JSON.parse(r.payload_json) as LedgerEvent);
    });
  }
}

/** A short key for a tab's asset: "ckb", or the UDT's name in lower case. */
export function assetKeyOf(asset: Trip["asset"] | undefined): string {
  return !asset || asset.kind === "ckb" ? "ckb" : asset.name.toLowerCase();
}
