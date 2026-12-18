// Append-only event log + projection tables in one SQLite file (docs/SPEC.md §8, §18).
// Uses node:sqlite (built into Node 22) instead of better-sqlite3: no native build step.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { LedgerEvent, Member, Obligation, Payment, Receipt, Trip } from "@evenlane/shared";
import { settle } from "@evenlane/ledger";

const PROJECTION_TABLES = ["payments", "obligations", "receipts", "members", "trips"] as const;

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_trip ON events(trip_id);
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
    `);
  }

  /** Insert events and update the projection in one transaction. */
  append(tripId: string, events: LedgerEvent[]): void {
    const insert = this.db.prepare("INSERT INTO events (trip_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)");
    this.tx(() => {
      for (const e of events) {
        insert.run(tripId, e.type, JSON.stringify(e), new Date().toISOString());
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

  private project(e: LedgerEvent): void {
    const db = this.db;
    switch (e.type) {
      case "TripCreated":
        db.prepare("INSERT INTO trips (id, join_code, data) VALUES (?, ?, ?)").run(e.trip.id, e.trip.joinCode, JSON.stringify(e.trip));
        return;
      case "MemberJoined":
        db.prepare("INSERT INTO members (id, trip_id, token_hash, data) VALUES (?, ?, ?, ?)").run(e.member.id, e.member.tripId, e.member.tokenHash, JSON.stringify(e.member));
        return;
      case "MemberPubkeySet": {
        const m = this.member(e.memberId);
        if (!m) throw new Error(`projection: member ${e.memberId} missing`);
        db.prepare("UPDATE members SET data = ? WHERE id = ?").run(JSON.stringify({ ...m, fiberPubkey: e.fiberPubkey }), m.id);
        return;
      }
      case "ReceiptAdded":
        db.prepare("INSERT INTO receipts (id, trip_id, data) VALUES (?, ?, ?)").run(e.receipt.id, e.receipt.tripId, JSON.stringify(e.receipt));
        return;
      case "ObligationsIssued":
        for (const o of e.obligations) {
          db.prepare("INSERT INTO obligations (id, trip_id, receipt_id, data) VALUES (?, ?, ?, ?)").run(o.id, o.tripId, o.receiptId, JSON.stringify(o));
        }
        return;
      case "PaymentStarted":
        db.prepare("INSERT INTO payments (id, trip_id, obligation_id, status, data) VALUES (?, ?, ?, ?, ?)").run(
          e.payment.id, e.payment.tripId, e.payment.obligationId, e.payment.status, JSON.stringify(e.payment));
        return;
      case "PaymentInvoiced": {
        const p = this.payment(e.paymentId)!;
        this.putPayment({ ...p, invoiceAddress: e.invoiceAddress, paymentHash: e.paymentHash });
        return;
      }
      case "PaymentSettled": {
        const p = this.payment(e.paymentId)!;
        this.putPayment({ ...p, status: "succeeded", paymentHash: e.paymentHash, feeMinor: e.feeMinor, error: null });
        const o = this.obligation(p.obligationId)!;
        const next = settle(o, p.amountMinor);
        db.prepare("UPDATE obligations SET data = ? WHERE id = ?").run(JSON.stringify(next), o.id);
        return;
      }
      case "PaymentFailed": {
        const p = this.payment(e.paymentId)!;
        this.putPayment({ ...p, status: "failed", error: e.error });
        return;
      }
    }
  }

  private putPayment(p: Payment) {
    this.db.prepare("UPDATE payments SET status = ?, data = ? WHERE id = ?").run(p.status, JSON.stringify(p), p.id);
  }

  // ---------- reads ----------

  private one<T>(sql: string, ...args: (string | number)[]): T | null {
    const row = this.db.prepare(sql).get(...args) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : null;
  }
  private many<T>(sql: string, ...args: (string | number)[]): T[] {
    return (this.db.prepare(sql).all(...args) as { data: string }[]).map((r) => JSON.parse(r.data) as T);
  }

  trip(id: string) { return this.one<Trip>("SELECT data FROM trips WHERE id = ?", id); }
  tripByJoinCode(code: string) { return this.one<Trip>("SELECT data FROM trips WHERE join_code = ?", code); }
  member(id: string) { return this.one<Member>("SELECT data FROM members WHERE id = ?", id); }
  memberByTokenHash(h: string) { return this.one<Member>("SELECT data FROM members WHERE token_hash = ?", h); }
  members(tripId: string) { return this.many<Member>("SELECT data FROM members WHERE trip_id = ? ORDER BY seq", tripId); }
  receipts(tripId: string) { return this.many<Receipt>("SELECT data FROM receipts WHERE trip_id = ? ORDER BY seq", tripId); }
  obligations(tripId: string) { return this.many<Obligation>("SELECT data FROM obligations WHERE trip_id = ? ORDER BY seq", tripId); }
  obligation(id: string) { return this.one<Obligation>("SELECT data FROM obligations WHERE id = ?", id); }
  payments(tripId: string) { return this.many<Payment>("SELECT data FROM payments WHERE trip_id = ? ORDER BY seq", tripId); }
  payment(id: string) { return this.one<Payment>("SELECT data FROM payments WHERE id = ?", id); }
  paymentsForObligation(id: string) { return this.many<Payment>("SELECT data FROM payments WHERE obligation_id = ? ORDER BY seq", id); }
  pendingPayments() { return this.many<Payment>("SELECT data FROM payments WHERE status = 'pending' ORDER BY seq"); }

  // ---------- replay (§18) ----------

  /** Full projection contents, for the replay test. */
  snapshot(): Record<string, unknown[]> {
    const out: Record<string, unknown[]> = {};
    for (const t of PROJECTION_TABLES) out[t] = this.many(`SELECT data FROM ${t} ORDER BY seq`);
    return out;
  }

  rebuildProjection(): void {
    const events = this.db.prepare("SELECT payload_json FROM events ORDER BY id").all() as { payload_json: string }[];
    this.tx(() => {
      for (const t of PROJECTION_TABLES) this.db.exec(`DELETE FROM ${t}`);
      for (const r of events) this.project(JSON.parse(r.payload_json) as LedgerEvent);
    });
  }
}
