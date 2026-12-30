// Append-only event log + projection tables in one SQLite file (docs/SPEC.md §8, §18).
// Uses node:sqlite (built into Node 22) instead of better-sqlite3: no native build step.
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { LedgerEvent, Member, Obligation, Payment, Receipt, Trip } from "@evenlane/shared";
import { applyOffset, remaining, settle } from "@evenlane/ledger";

const PROJECTION_TABLES = ["payments", "obligations", "receipts", "members", "trips"] as const;

export class Store {
  readonly db: DatabaseSync;
  private stmts = new Map<string, StatementSync>();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_trip ON events(trip_id, id);
      CREATE TABLE IF NOT EXISTS trips (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        join_code TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS members (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id), token_hash TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS obligations (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id), receipt_id TEXT NOT NULL REFERENCES receipts(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS payments (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id), obligation_id TEXT NOT NULL REFERENCES obligations(id),
        status TEXT NOT NULL, data TEXT NOT NULL);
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
      CREATE TABLE IF NOT EXISTS alerts_sent (key TEXT PRIMARY KEY, at INTEGER NOT NULL);
    `);
  }

  /** When the alert with this key last went out (ms), if ever. */
  alertSentAt(key: string): number | undefined {
    const row = this.q("SELECT at FROM alerts_sent WHERE key = ?").get(key) as { at: number } | undefined;
    return row?.at;
  }

  markAlertSent(key: string, at: number): void {
    this.q("INSERT INTO alerts_sent (key, at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at").run(key, at);
    this.q("DELETE FROM alerts_sent WHERE at < ?").run(at - 7 * 24 * 60 * 60_000);
  }

  /** Prepared statements are compiled once and reused. */
  private q(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) this.stmts.set(sql, (s = this.db.prepare(sql)));
    return s;
  }

  close(): void {
    this.db.close();
  }

  /** Insert events and update the projection in one transaction. */
  append(tripId: string, events: LedgerEvent[]): void {
    this.tx(() => {
      for (const e of events) {
        this.q("INSERT INTO events (trip_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)").run(tripId, e.type, JSON.stringify(e), new Date().toISOString());
        this.project(e);
      }
    });
  }

  private tx(fn: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /**
   * Apply one event to the projection. Payment events are idempotent: a late or repeated answer
   * from the node never throws and never settles an obligation twice. Decisions depend only on
   * the projection state at that point in the log, so replay reproduces them exactly.
   */
  private project(e: LedgerEvent): void {
    switch (e.type) {
      case "TripCreated":
        this.q("INSERT INTO trips (id, join_code, data) VALUES (?, ?, ?)").run(e.trip.id, e.trip.joinCode, JSON.stringify(e.trip));
        return;
      case "MemberJoined":
        this.q("INSERT INTO members (id, trip_id, token_hash, data) VALUES (?, ?, ?, ?)").run(e.member.id, e.member.tripId, e.member.tokenHash, JSON.stringify(e.member));
        return;
      case "MemberPubkeySet": {
        const m = this.mustMember(e.memberId);
        this.putMember({ ...m, fiberPubkey: e.fiberPubkey });
        return;
      }
      case "TripArchived": {
        const t = this.trip(e.tripId);
        if (t && !t.archivedAt) this.q("UPDATE trips SET data = ? WHERE id = ?").run(JSON.stringify({ ...t, archivedAt: e.at }), t.id);
        return;
      }
      case "MemberLeft": {
        const m = this.mustMember(e.memberId);
        if (!m.leftAt) this.putMember({ ...m, leftAt: e.at });
        return;
      }
      case "ReceiptAdded":
        this.q("INSERT INTO receipts (id, trip_id, data) VALUES (?, ?, ?)").run(e.receipt.id, e.receipt.tripId, JSON.stringify(e.receipt));
        return;
      case "ObligationsIssued":
        for (const o of e.obligations) {
          this.q("INSERT INTO obligations (id, trip_id, receipt_id, data) VALUES (?, ?, ?, ?)").run(o.id, o.tripId, o.receiptId, JSON.stringify(o));
        }
        return;
      case "ObligationsOffset":
        for (const x of e.offsets) this.putObligation(applyOffset(this.mustObligation(x.obligationId), x.amountMinor));
        return;
      case "PaymentStarted":
        this.q("INSERT INTO payments (id, trip_id, obligation_id, status, data) VALUES (?, ?, ?, ?, ?)").run(
          e.payment.id, e.payment.tripId, e.payment.obligationId, e.payment.status, JSON.stringify(e.payment));
        return;
      case "PaymentInvoiced": {
        const p = this.mustPayment(e.paymentId);
        if (p.status === "pending") this.putPayment({ ...p, invoiceAddress: e.invoiceAddress, paymentHash: e.paymentHash, ...(e.payeePubkey ? { payeePubkey: e.payeePubkey } : {}) });
        return;
      }
      case "PaymentSettled": {
        const p = this.mustPayment(e.paymentId);
        if (p.status === "succeeded") return; // repeated answer: nothing to do
        const o = this.mustObligation(p.obligationId);
        // A payment that really happened is always recorded as succeeded. It settles as much of the
        // share as is still owed (all of a partial payment, usually); anything beyond that is kept as an
        // overpayment for the two people to settle by hand.
        const paid = BigInt(p.amountMinor);
        const left = o.status === "open" ? remaining(o) : 0n;
        const applied = paid < left ? paid : left;
        const excess = paid - applied;
        this.putPayment({
          ...p, status: "succeeded", paymentHash: e.paymentHash, feeMinor: e.feeMinor, needsOperator: false, ...(e.at ? { settledAt: e.at } : {}), ...(e.preimage ? { preimage: e.preimage } : {}), ...(e.by ? { proofBy: e.by } : {}),
          error: excess > 0n ? `OVERPAID: ${excess} shannons more than was left on this share; settle the difference by hand.` : null,
        });
        if (applied > 0n) this.putObligation(settle(o, applied.toString()));
        return;
      }
      case "PaymentFailed": {
        const p = this.mustPayment(e.paymentId);
        if (p.status === "pending") this.putPayment({ ...p, status: "failed", error: e.error, needsOperator: false });
        return;
      }
      case "PaymentFlagged": {
        const p = this.mustPayment(e.paymentId);
        if (p.status === "pending") this.putPayment({ ...p, needsOperator: true });
        return;
      }
    }
  }

  private mustMember(id: string): Member {
    const m = this.member(id);
    if (!m) throw new Error(`projection: member ${id} missing`);
    return m;
  }
  private mustObligation(id: string): Obligation {
    const o = this.obligation(id);
    if (!o) throw new Error(`projection: obligation ${id} missing`);
    return o;
  }
  private mustPayment(id: string): Payment {
    const p = this.payment(id);
    if (!p) throw new Error(`projection: payment ${id} missing`);
    return p;
  }
  private putMember(m: Member) {
    this.q("UPDATE members SET data = ? WHERE id = ?").run(JSON.stringify(m), m.id);
  }
  private putObligation(o: Obligation) {
    this.q("UPDATE obligations SET data = ? WHERE id = ?").run(JSON.stringify(o), o.id);
  }
  private putPayment(p: Payment) {
    this.q("UPDATE payments SET status = ?, data = ? WHERE id = ?").run(p.status, JSON.stringify(p), p.id);
  }

  // ---------- reads ----------

  private one<T>(sql: string, ...args: (string | number)[]): T | null {
    const row = this.q(sql).get(...args) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : null;
  }
  private many<T>(sql: string, ...args: (string | number)[]): T[] {
    return (this.q(sql).all(...args) as { data: string }[]).map((r) => JSON.parse(r.data) as T);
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
  receiptCount(tripId: string): number {
    return Number((this.q("SELECT COUNT(*) AS n FROM receipts WHERE trip_id = ?").get(tripId) as { n: number }).n);
  }
  obligations(tripId: string) { return this.many<Obligation>("SELECT data FROM obligations WHERE trip_id = ? ORDER BY seq", tripId); }
  obligation(id: string) { return this.one<Obligation>("SELECT data FROM obligations WHERE id = ?", id); }
  payments(tripId: string) { return this.many<Payment>("SELECT data FROM payments WHERE trip_id = ? ORDER BY seq", tripId); }
  payment(id: string) { return this.one<Payment>("SELECT data FROM payments WHERE id = ?", id); }
  paymentsForObligation(id: string) { return this.many<Payment>("SELECT data FROM payments WHERE obligation_id = ? ORDER BY seq", id); }
  /** Every payment, oldest first (operator evidence). */
  allPayments() { return this.many<Payment>("SELECT data FROM payments ORDER BY seq"); }
  pendingPayments() { return this.many<Payment>("SELECT data FROM payments WHERE status = 'pending' ORDER BY seq"); }
  failedPaymentsSince(iso: string) {
    return this.many<Payment>("SELECT data FROM payments WHERE status = 'failed' AND json_extract(data, '$.createdAt') >= ? ORDER BY seq", iso);
  }
  /** Total the hub's own nodes may have sent since `iso` (pending or settled), optionally for one trip. Direct payments are not the hub's money. */
  spentSince(iso: string, tripId?: string): bigint {
    const rows = (tripId
      ? this.q("SELECT data FROM payments WHERE status IN ('pending','succeeded') AND trip_id = ? AND json_extract(data, '$.createdAt') >= ? AND COALESCE(json_extract(data, '$.mode'), 'live') = 'live'").all(tripId, iso)
      : this.q("SELECT data FROM payments WHERE status IN ('pending','succeeded') AND json_extract(data, '$.createdAt') >= ? AND COALESCE(json_extract(data, '$.mode'), 'live') = 'live'").all(iso)) as { data: string }[];
    return rows.reduce((a, r) => a + BigInt((JSON.parse(r.data) as Payment).amountMinor), 0n);
  }
  pendingPaymentsForTrip(tripId: string) { return this.many<Payment>("SELECT data FROM payments WHERE trip_id = ? AND status = 'pending' ORDER BY seq", tripId); }

  /**
   * Public network figures for the landing page: counts and the latest settled payments, no names.
   * Archived tabs (test tabs the operator removed) are left out of the counts; their payments, which
   * really moved money, still count.
   */
  stats(recent = 20) {
    const n = (sql: string) => Number((this.q(sql).get() as { n: number }).n);
    const live = "trip_id IN (SELECT id FROM trips WHERE json_extract(data, '$.archivedAt') IS NULL)";
    const done = this.many<Payment>("SELECT data FROM payments WHERE status = 'succeeded' ORDER BY seq DESC");
    const settled = done.reduce((a, p) => a + BigInt(p.amountMinor), 0n);
    return {
      tabs: n("SELECT COUNT(*) AS n FROM trips WHERE json_extract(data, '$.archivedAt') IS NULL"),
      people: n(`SELECT COUNT(*) AS n FROM members WHERE json_extract(data, '$.leftAt') IS NULL AND ${live}`),
      receipts: n(`SELECT COUNT(*) AS n FROM receipts WHERE ${live}`),
      payments: done.length,
      settledMinor: settled.toString(),
      recent: done.slice(0, recent).map((p) => ({ paymentHash: p.paymentHash, amountMinor: p.amountMinor, feeMinor: p.feeMinor, at: p.settledAt ?? p.createdAt, proofBy: p.proofBy ?? null })),
    };
  }

  /** What an operator should look at: payments flagged as stuck, and payments that overpaid a share. */
  attention() {
    return {
      stuck: this.many<Payment>("SELECT data FROM payments WHERE status = 'pending' AND json_extract(data, '$.needsOperator') = 1 ORDER BY seq"),
      overpaid: this.many<Payment>("SELECT data FROM payments WHERE status = 'succeeded' AND json_extract(data, '$.error') LIKE 'OVERPAID%' ORDER BY seq"),
    };
  }

  /** Any payment (whatever its status) for this hash: an invoice must not be posted twice. */
  paymentByHashAny(hash: string) { return this.one<Payment>("SELECT data FROM payments WHERE json_extract(data, '$.paymentHash') = ?", hash); }
  paymentByHash(hash: string) { return this.one<Payment>("SELECT data FROM payments WHERE json_extract(data, '$.paymentHash') = ? AND status = 'succeeded'", hash); }

  /** Id of the newest event for a trip. Every change to a trip is an event, so this versions the trip view. */
  tripVersion(tripId: string): number {
    const row = this.q("SELECT MAX(id) AS v FROM events WHERE trip_id = ?").get(tripId) as { v: number | null };
    return Number(row.v ?? 0);
  }

  // ---------- replay (§18) ----------

  /** Full projection contents, for the replay test. */
  snapshot(): Record<string, unknown[]> {
    const out: Record<string, unknown[]> = {};
    for (const t of PROJECTION_TABLES) out[t] = this.many(`SELECT data FROM ${t} ORDER BY seq`);
    return out;
  }

  rebuildProjection(): void {
    const events = this.q("SELECT payload_json FROM events ORDER BY id").all() as { payload_json: string }[];
    this.tx(() => {
      for (const t of PROJECTION_TABLES) this.db.exec(`DELETE FROM ${t}`);
      for (const r of events) this.project(JSON.parse(r.payload_json) as LedgerEvent);
    });
  }
}
