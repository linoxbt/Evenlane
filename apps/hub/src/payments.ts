// Paying one obligation over Fiber, and keeping the ledger in step with what the node did.
//
// Rules that keep money safe:
// 1. Starting a payment re-reads the obligation and checks for an in-flight payment with no
//    await in between, and the database allows only one pending payment per obligation.
// 2. An attempt is marked failed only when the node said so, or when the adapter knows nothing
//    was sent (FiberError.notSent). Any unclear outcome stays pending and is resolved later from
//    get_payment, so a retry can never pay twice.
// 3. Writing the node's answer is idempotent: a payment that is no longer pending is left as is.
// 4. The sweeper never touches a payment this process is still driving.
import { ulid } from "ulid";
import type { LedgerEvent, Member, Payment, Trip } from "@evenlane/shared";
import { computeOffsets, remaining } from "@evenlane/ledger";
import { FiberError, publicFiberMessage, type FiberPayResult, type FiberPort } from "@evenlane/fiber-port";
import type { Store } from "./store.ts";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export type PaymentOptions = {
  /** How often the pay flow asks the node for news. */
  pollMs?: number;
  /** How long the pay flow keeps asking before leaving the payment to the sweeper. */
  pollTimeoutMs?: number;
  /** A pending payment with no hash this old was never sent (crash before the invoice). */
  abandonAfterMs?: number;
  /** A hashed payment the payer node has never heard of, this long after it started, was never sent. */
  notFoundAfterMs?: number;
};

export type Failure = { code: string; status: number; message: string };
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Log = { warn: (o: unknown, msg?: string) => void; info: (o: unknown, msg?: string) => void };

export class PaymentEngine {
  /** Payments this process is driving right now. The sweeper leaves them alone. */
  readonly inFlight = new Map<string, Promise<void>>();
  private pollMs: number;
  private pollTimeoutMs: number;
  private abandonAfterMs: number;
  private notFoundAfterMs: number;

  constructor(private store: Store, private port: FiberPort, private log: Log, opts: PaymentOptions = {}) {
    this.pollMs = opts.pollMs ?? 2000;
    this.pollTimeoutMs = opts.pollTimeoutMs ?? 90_000;
    this.abandonAfterMs = opts.abandonAfterMs ?? 5 * 60_000;
    this.notFoundAfterMs = opts.notFoundAfterMs ?? 10 * 60_000;
  }

  /**
   * Start paying an obligation. Resolves once the payment row exists; `done` resolves when the
   * flow has a final answer or hands over to the sweeper. Throws HttpError/FiberError when the
   * payment cannot start (nothing was created).
   */
  async start(trip: Trip, member: Member, obligationId: string): Promise<{ payment: Payment; done: Promise<{ payment: Payment; failure?: Failure }> }> {
    const ob0 = this.checkPayable(trip, member, obligationId);
    await this.port.checkRoute({ debtorMemberId: ob0.fromMemberId, creditorMemberId: ob0.toMemberId, amountMinor: remaining(ob0).toString() });

    // No await between this re-check and the insert: the state cannot change underneath us.
    const ob = this.checkPayable(trip, member, obligationId);
    const payment: Payment = {
      id: ulid(), tripId: trip.id, obligationId: ob.id, amountMinor: remaining(ob).toString(), invoiceAddress: null, paymentHash: null,
      status: "pending", feeMinor: null, error: null, mode: this.port.mode, createdAt: now(),
    };
    try {
      this.store.append(trip.id, [{ type: "PaymentStarted", payment }]);
    } catch (e) {
      if (/UNIQUE|constraint/i.test(String((e as Error).message))) throw new HttpError(409, "PAYMENT_PENDING", "A payment for this share is already in flight.");
      throw e;
    }

    let finish!: (v: { payment: Payment; failure?: Failure }) => void;
    const done = new Promise<{ payment: Payment; failure?: Failure }>((r) => (finish = r));
    const run = this.drive(trip, payment, ob.toMemberId, ob.fromMemberId, ob.receiptId)
      .then(finish)
      .catch((e) => {
        this.log.warn(e, "pay flow crashed; the sweeper will resolve the payment");
        finish({ payment: this.store.payment(payment.id)! });
      })
      .finally(() => this.inFlight.delete(payment.id));
    this.inFlight.set(payment.id, run);
    return { payment, done };
  }

  private checkPayable(trip: Trip, member: Member, obligationId: string) {
    const ob = this.store.obligation(obligationId);
    if (!ob || ob.tripId !== trip.id) throw new HttpError(404, "NOT_FOUND", "Obligation not found.");
    if (ob.fromMemberId !== member.id) throw new HttpError(403, "NOT_DEBTOR", "Only the person who owes this can pay it.");
    if (ob.status === "paid" || remaining(ob) === 0n) throw new HttpError(409, "ALREADY_PAID", "This share is already settled.");
    if (this.store.paymentsForObligation(ob.id).some((p) => p.status === "pending")) {
      throw new HttpError(409, "PAYMENT_PENDING", "A payment for this share is already in flight.");
    }
    return ob;
  }

  private async drive(trip: Trip, started: Payment, creditorId: string, debtorId: string, receiptId: string): Promise<{ payment: Payment; failure?: Failure }> {
    const fail = (e: FiberError): { payment: Payment; failure: Failure } => {
      this.log.warn({ code: e.code, detail: e.message, paymentId: started.id }, "payment not sent");
      this.store.append(trip.id, [{ type: "PaymentFailed", paymentId: started.id, error: `${e.code}: ${e.publicMessage}` }]);
      this.autoNet(trip.id);
      return { payment: this.store.payment(started.id)!, failure: { code: e.code, status: e.httpStatus, message: e.publicMessage } };
    };

    let inv: { invoiceAddress: string; paymentHash: string };
    try {
      const memo = this.store.receipt(receiptId)?.memo ?? "share";
      inv = await this.port.createInvoice({ creditorMemberId: creditorId, amountMinor: started.amountMinor, memo: `evenlane ${memo} ${started.obligationId}`, asset: trip.asset });
    } catch (e) {
      // No payment can exist before the invoice does.
      return fail(e instanceof FiberError ? e : new FiberError("INVOICE_FAILED", String((e as Error).message), 502, { notSent: true }));
    }
    this.store.append(trip.id, [{ type: "PaymentInvoiced", paymentId: started.id, invoiceAddress: inv.invoiceAddress, paymentHash: inv.paymentHash }]);

    let payment: Payment;
    try {
      const r = await this.port.payInvoice({ debtorMemberId: debtorId, invoiceAddress: inv.invoiceAddress, amountMinor: started.amountMinor, asset: trip.asset });
      payment = this.record(started.id, r);
    } catch (e) {
      if (e instanceof FiberError && e.notSent) return fail(e);
      // Unknown outcome: money may have moved. Keep it pending; get_payment decides.
      this.log.warn(e, "send_payment outcome unknown; keeping the payment pending");
      payment = this.store.payment(started.id)!;
    }

    const deadline = Date.now() + this.pollTimeoutMs;
    while (payment.status === "pending" && Date.now() < deadline) {
      await sleep(this.pollMs);
      payment = await this.check(payment);
    }
    if (payment.status === "failed") {
      this.autoNet(trip.id);
      return { payment, failure: { code: "PAYMENT_FAILED", status: 402, message: payment.error ?? publicFiberMessage("PAYMENT_FAILED") } };
    }
    return { payment };
  }

  /** Write the node's answer. Idempotent: a payment that is no longer pending is returned unchanged. */
  record(paymentId: string, r: FiberPayResult): Payment {
    const current = this.store.payment(paymentId)!;
    if (current.status !== "pending" || r.status === "pending") return current;
    const ev: LedgerEvent =
      r.status === "succeeded"
        ? { type: "PaymentSettled", paymentId, paymentHash: r.paymentHash || current.paymentHash!, feeMinor: r.feeMinor ?? "0" }
        : { type: "PaymentFailed", paymentId, error: `PAYMENT_FAILED: ${r.error ?? "The Fiber payment failed."}` };
    this.store.append(current.tripId, [ev]);
    return this.store.payment(paymentId)!;
  }

  /** Ask the payer node about one pending payment and record the answer. Never throws. */
  async check(p: Payment): Promise<Payment> {
    if (p.status !== "pending") return p;
    const age = Date.now() - Date.parse(p.createdAt);
    if (!p.paymentHash) {
      if (age > this.abandonAfterMs && !this.inFlight.has(p.id)) {
        this.store.append(p.tripId, [{ type: "PaymentFailed", paymentId: p.id, error: "ABANDONED: The payment never got an invoice. Nothing was sent." }]);
        this.autoNet(p.tripId);
      }
      return this.store.payment(p.id)!;
    }
    const ob = this.store.obligation(p.obligationId);
    if (!ob) return p;
    try {
      const r = await this.port.getPayment({ debtorMemberId: ob.fromMemberId, paymentHash: p.paymentHash });
      const out = this.record(p.id, r);
      if (out.status === "failed") this.autoNet(p.tripId);
      return out;
    } catch (e) {
      if (e instanceof FiberError && e.code === "PAYMENT_NOT_FOUND") {
        // The payer node never started this payment. Only conclude that once well past the send window.
        if (age > this.notFoundAfterMs && !this.inFlight.has(p.id)) {
          this.store.append(p.tripId, [{ type: "PaymentFailed", paymentId: p.id, error: "NOT_SENT: The payer's node has no record of this payment. Nothing was sent." }]);
          this.autoNet(p.tripId);
        }
      } else {
        this.log.warn({ paymentId: p.id, err: (e as Error).message }, "could not check payment; will retry");
      }
      return this.store.payment(p.id)!;
    }
  }

  /** Resolve payments left pending (after a crash or a timeout). Returns how many changed. */
  async sweep(): Promise<number> {
    let changed = 0;
    for (const p of this.store.pendingPayments()) {
      if (this.inFlight.has(p.id)) continue;
      const after = await this.check(p);
      if (after.status !== "pending") changed++;
    }
    return changed;
  }

  /** Cancel debts that run both ways (bookkeeping only). Skips obligations with a payment in flight. */
  autoNet(tripId: string): void {
    const locked = new Set(this.store.pendingPaymentsForTrip(tripId).map((p) => p.obligationId));
    const offsets = computeOffsets(this.store.obligations(tripId), locked);
    if (offsets.length) this.store.append(tripId, [{ type: "ObligationsOffset", offsets }]);
  }

  /** Wait (bounded) for flows this process is driving, e.g. before shutdown. */
  async drain(timeoutMs: number): Promise<void> {
    await Promise.race([Promise.allSettled([...this.inFlight.values()]), sleep(timeoutMs)]);
  }
}
