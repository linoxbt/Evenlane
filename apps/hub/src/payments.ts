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
// 5. A payment is always checked on the node that sent it (payment.payerNode), never on whatever
//    node the member is bound to now. "Not found" counts only if that same node says so.
// 6. "Never sent" (NOT_SENT) is an inference, so those payments are re-checked for a day. If the
//    node later reports success, the success is recorded (as an overpayment if the share was paid again).
import { ulid } from "ulid";
import type { LedgerEvent, Member, Payment, Trip } from "@evenlane/shared";
import { computeOffsets, remaining } from "@evenlane/ledger";
import { FiberError, hashPreimage, publicFiberMessage, type FiberPayResult, type FiberPort } from "@evenlane/fiber-port";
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
  /** A payment still unresolved this long after it started is flagged for the operator. */
  stuckAfterMs?: number;
  /** How long, and how often, a payment inferred as never sent is re-checked. */
  recheckForMs?: number;
  recheckEveryMs?: number;
  /** Most the whole hub may send (pending + settled) in any 24 hours, in minor units. Off when unset. */
  dailyBudgetMinor?: bigint;
  /** Most one tab may send in any 24 hours, in minor units. Off when unset. */
  tripDailyCapMinor?: bigint;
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
  private stuckAfterMs: number;
  private recheckForMs: number;
  private recheckEveryMs: number;
  private lastRecheck = new Map<string, number>();
  private dailyBudgetMinor?: bigint;
  private tripDailyCapMinor?: bigint;

  constructor(private store: Store, private port: FiberPort, private log: Log, opts: PaymentOptions = {}) {
    this.pollMs = opts.pollMs ?? 2000;
    this.pollTimeoutMs = opts.pollTimeoutMs ?? 90_000;
    this.abandonAfterMs = opts.abandonAfterMs ?? 5 * 60_000;
    this.notFoundAfterMs = opts.notFoundAfterMs ?? 10 * 60_000;
    this.stuckAfterMs = opts.stuckAfterMs ?? 30 * 60_000;
    this.recheckForMs = opts.recheckForMs ?? 24 * 60 * 60_000;
    this.recheckEveryMs = opts.recheckEveryMs ?? 5 * 60_000;
    this.dailyBudgetMinor = opts.dailyBudgetMinor;
    this.tripDailyCapMinor = opts.tripDailyCapMinor;
  }

  /**
   * Start paying an obligation. Resolves once the payment row exists; `done` resolves when the
   * flow has a final answer or hands over to the sweeper. Throws HttpError/FiberError when the
   * payment cannot start (nothing was created).
   */
  async start(trip: Trip, member: Member, obligationId: string, expectedAmountMinor?: string): Promise<{ payment: Payment; done: Promise<{ payment: Payment; failure?: Failure }> }> {
    const ob0 = this.checkPayable(trip, member, obligationId, expectedAmountMinor);
    await this.port.checkRoute({ debtorMemberId: ob0.fromMemberId, creditorMemberId: ob0.toMemberId, amountMinor: remaining(ob0).toString() });
    const payerNode = this.port.payerNodeFor ? await this.port.payerNodeFor(ob0.fromMemberId) : null;

    // No await between this re-check and the insert: the state cannot change underneath us.
    const ob = this.checkPayable(trip, member, obligationId, expectedAmountMinor);
    const payment: Payment = {
      id: ulid(), tripId: trip.id, obligationId: ob.id, amountMinor: remaining(ob).toString(), invoiceAddress: null, paymentHash: null,
      status: "pending", feeMinor: null, error: null, mode: this.port.mode, createdAt: now(), payerNode,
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

  private checkPayable(trip: Trip, member: Member, obligationId: string, expectedAmountMinor?: string) {
    const ob = this.store.obligation(obligationId);
    if (!ob || ob.tripId !== trip.id) throw new HttpError(404, "NOT_FOUND", "Obligation not found.");
    if (ob.fromMemberId !== member.id) throw new HttpError(403, "NOT_DEBTOR", "Only the person who owes this can pay it.");
    if (ob.status === "paid" || remaining(ob) === 0n) throw new HttpError(409, "ALREADY_PAID", "This share is already settled.");
    if (this.store.paymentsForObligation(ob.id).some((p) => p.status === "pending")) {
      throw new HttpError(409, "PAYMENT_PENDING", "A payment for this share is already in flight.");
    }
    // The person confirmed a specific amount; never charge a different one.
    if (expectedAmountMinor !== undefined && remaining(ob).toString() !== expectedAmountMinor) {
      throw new HttpError(409, "AMOUNT_CHANGED", "This share changed since you opened it, so nothing was sent. Close this and check the new amount.");
    }
    // Spending caps: a public demo must not let one visitor empty the shared channel.
    const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const amount = remaining(ob);
    if (this.dailyBudgetMinor !== undefined && this.store.spentSince(since) + amount > this.dailyBudgetMinor) {
      throw new HttpError(429, "DAILY_BUDGET", "The demo has reached its payment budget for today. Nothing was sent. Try again tomorrow.");
    }
    if (this.tripDailyCapMinor !== undefined && this.store.spentSince(since, trip.id) + amount > this.tripDailyCapMinor) {
      throw new HttpError(429, "TAB_BUDGET", "This tab has reached its payment limit for today. Nothing was sent.");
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

    let inv: { invoiceAddress: string; paymentHash: string; payeePubkey?: string | null };
    try {
      const memo = this.store.receipt(receiptId)?.memo ?? "share";
      inv = await this.port.createInvoice({ creditorMemberId: creditorId, amountMinor: started.amountMinor, memo: `evenlane ${memo} ${started.obligationId}`, asset: trip.asset });
    } catch (e) {
      // No payment can exist before the invoice does.
      return fail(e instanceof FiberError ? e : new FiberError("INVOICE_FAILED", String((e as Error).message), 502, { notSent: true }));
    }
    this.store.append(trip.id, [{ type: "PaymentInvoiced", paymentId: started.id, invoiceAddress: inv.invoiceAddress, paymentHash: inv.paymentHash, payeePubkey: inv.payeePubkey ?? null }]);

    // Creating the invoice took time. If the share was settled meanwhile (a late success on an
    // earlier attempt) or this payment was resolved by the operator, do not send.
    const now = this.store.payment(started.id);
    const ob = this.store.obligation(started.obligationId);
    if (!now || now.status !== "pending" || !ob || ob.status !== "open") {
      if (now && now.status !== "pending") return { payment: now };
      return fail(new FiberError("SHARE_CHANGED", "The share changed before sending.", 409, { notSent: true, publicMessage: "This share changed while the payment was being prepared. Nothing was sent." }));
    }

    let payment: Payment;
    try {
      const r = await this.port.payInvoice({ debtorMemberId: debtorId, invoiceAddress: inv.invoiceAddress, amountMinor: started.amountMinor, asset: trip.asset, payerNode: started.payerNode });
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

  /**
   * Write the node's answer. Idempotent: a settled payment, or a failed one the node still calls
   * failed, is returned unchanged. A success always wins: money that moved is recorded.
   */
  record(paymentId: string, r: FiberPayResult): Payment {
    const current = this.store.payment(paymentId)!;
    if (r.status === "pending" || current.status === "succeeded") return current;
    if (current.status === "failed") {
      if (r.status !== "succeeded") return current;
      this.log.warn({ paymentId, previous: current.error }, "LATE SUCCESS: a payment recorded as not sent did complete");
    }
    const hash = r.paymentHash || current.paymentHash!;
    // Keep the secret only if it really is the preimage of this payment's hash.
    const preimage = r.preimage && hashPreimage(r.preimage) === hash.toLowerCase() ? r.preimage : null;
    if (r.preimage && !preimage) this.log.warn({ paymentId }, "node reported a preimage that does not match the payment hash; not stored");
    const ev: LedgerEvent =
      r.status === "succeeded"
        ? { type: "PaymentSettled", paymentId, paymentHash: hash, feeMinor: r.feeMinor ?? "0", at: now(), preimage }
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
      const r = await this.port.getPayment({ debtorMemberId: ob.fromMemberId, paymentHash: p.paymentHash, payerNode: p.payerNode });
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
        // Money may have moved, so the payment stays pending (and the share locked) until resolved.
        this.log.warn({ paymentId: p.id, code: (e as FiberError).code, err: (e as Error).message }, "could not check payment; will retry");
      }
      return this.flagIfStuck(this.store.payment(p.id)!, age);
    }
  }

  /** Long-unresolved payments are flagged (once) so the UI and the operator can see them. */
  private flagIfStuck(p: Payment, age: number): Payment {
    if (p.status !== "pending" || p.needsOperator || age <= this.stuckAfterMs) return p;
    this.log.warn({ paymentId: p.id, tripId: p.tripId, payerNode: p.payerNode }, "NEEDS OPERATOR: payment unresolved; run scripts/resolve-payment.ts after checking the payer node");
    this.store.append(p.tripId, [{ type: "PaymentFlagged", paymentId: p.id }]);
    return this.store.payment(p.id)!;
  }

  /** Re-check payments inferred as never sent (or rejected by the node), in case the node later reports success. */
  private async recheckInferred(): Promise<number> {
    let changed = 0;
    const since = new Date(Date.now() - this.recheckForMs).toISOString();
    for (const p of this.store.failedPaymentsSince(since)) {
      if (!p.paymentHash || !/^(NOT_SENT|PAYMENT_REJECTED)\b/.test(p.error ?? "")) continue;
      const last = this.lastRecheck.get(p.id) ?? 0;
      if (Date.now() - last < this.recheckEveryMs) continue;
      this.lastRecheck.set(p.id, Date.now());
      const ob = this.store.obligation(p.obligationId);
      if (!ob) continue;
      try {
        const r = await this.port.getPayment({ debtorMemberId: ob.fromMemberId, paymentHash: p.paymentHash, payerNode: p.payerNode });
        if (this.record(p.id, r).status === "succeeded") changed++;
      } catch {
        // still unknown to the node: nothing to do
      }
    }
    return changed;
  }

  /** Resolve payments left pending (after a crash or a timeout). Returns how many changed. */
  async sweep(): Promise<number> {
    let changed = 0;
    for (const p of this.store.pendingPayments()) {
      if (this.inFlight.has(p.id)) continue;
      const after = await this.check(p);
      if (after.status !== "pending") changed++;
    }
    return changed + (await this.recheckInferred());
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
