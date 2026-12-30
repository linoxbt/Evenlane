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
import { settlementOf, type LedgerEvent, type Member, type PayLimits, type Payment, type Trip } from "@evenlane/shared";
import { computeOffsets, remaining } from "@evenlane/ledger";
import { currencyFor, FiberError, hashPreimage, publicFiberMessage, type FiberPayResult, type FiberPort } from "@evenlane/fiber-port";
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
  /** Largest single payment the hub's nodes send, in minor units (shown to people so they can pay in parts). */
  maxPaymentMinor?: bigint;
  /** Told about anything a person running the hub must look at. Never throws. */
  alert?: Alert;
};

export type AlertKind = "payment_stuck" | "overpaid" | "late_success" | "rebalance_failed" | "node_error" | "deploy_failed" | "alerts_down";
export type Alert = (kind: AlertKind, info: Record<string, unknown>) => void;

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
  private maxPaymentMinor?: bigint;
  private alert: Alert;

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
    this.maxPaymentMinor = opts.maxPaymentMinor;
    this.alert = opts.alert ?? (() => {});
  }

  /** What the hub's nodes may still send for this tab now. Own-node tabs have no hub limits. */
  limits(trip: Trip): PayLimits | undefined {
    if (settlementOf(trip) === "own") return undefined;
    const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const left = (cap: bigint | undefined, spent: () => bigint) => (cap === undefined ? null : (cap > spent() ? cap - spent() : 0n).toString());
    return {
      maxPaymentMinor: this.maxPaymentMinor?.toString() ?? null,
      tabLeftTodayMinor: left(this.tripDailyCapMinor, () => this.store.spentSince(since, trip.id)),
      hubLeftTodayMinor: left(this.dailyBudgetMinor, () => this.store.spentSince(since)),
    };
  }

  /**
   * Start paying an obligation. Resolves once the payment row exists; `done` resolves when the
   * flow has a final answer or hands over to the sweeper. Throws HttpError/FiberError when the
   * payment cannot start (nothing was created).
   */
  async start(trip: Trip, member: Member, obligationId: string, expectedAmountMinor?: string, amountMinor?: string): Promise<{ payment: Payment; done: Promise<{ payment: Payment; failure?: Failure }> }> {
    // In an own-node tab every share is paid node to node; the hub's nodes never send for it.
    if (settlementOf(trip) === "own") {
      throw new HttpError(409, "OWN_NODES", "Everyone in this tab pays from their own Fiber node. Open the share to see the invoice and pay it from your node.");
    }
    const first = this.checkPayable(trip, member, obligationId, expectedAmountMinor, amountMinor);
    await this.port.checkRoute({ debtorMemberId: first.ob.fromMemberId, creditorMemberId: first.ob.toMemberId, amountMinor: first.amount.toString() });
    const payerNode = this.port.payerNodeFor ? await this.port.payerNodeFor(first.ob.fromMemberId) : null;

    // No await between this re-check and the insert: the state cannot change underneath us.
    const { ob, amount } = this.checkPayable(trip, member, obligationId, expectedAmountMinor, amountMinor);
    const payment: Payment = {
      id: ulid(), tripId: trip.id, obligationId: ob.id, amountMinor: amount.toString(), invoiceAddress: null, paymentHash: null,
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
    const run = this.drive(trip, payment, ob.toMemberId, ob.fromMemberId)
      .then(finish)
      .catch((e) => {
        this.log.warn(e, "pay flow crashed; the sweeper will resolve the payment");
        finish({ payment: this.store.payment(payment.id)! });
      })
      .finally(() => this.inFlight.delete(payment.id));
    this.inFlight.set(payment.id, run);
    return { payment, done };
  }

  // ---------------- direct (non-custodial) payments ----------------
  //
  // The creditor's own Fiber node creates the invoice and its secret. The debtor pays it from their
  // own node and learns the secret. Either side hands the secret in; the hub only checks that
  // sha256(secret) is the invoice's payment hash. The hub never holds a key or the money.

  /**
   * The creditor posts an invoice their own node created for one share: for all of what is left, or
   * for part of it. Only in own-node tabs.
   */
  async startDirect(trip: Trip, creditor: Member, obligationId: string, invoice: string): Promise<Payment> {
    if (settlementOf(trip) !== "own") throw new HttpError(409, "HUB_TAB", "This tab settles through the hub's Fiber nodes. Shares here are paid with the Pay button.");
    // Re-read the creditor each time: their connected node may change while the invoice is checked.
    const check = () => {
      const ob = this.store.obligation(obligationId);
      if (!ob || ob.tripId !== trip.id) throw new HttpError(404, "NOT_FOUND", "Obligation not found.");
      if (ob.toMemberId !== creditor.id) throw new HttpError(403, "NOT_CREDITOR", "Only the person who is owed this share can post an invoice for it.");
      const me = this.store.member(creditor.id)!;
      if (!me.fiberPubkey) throw new HttpError(409, "NO_NODE", "Connect your own Fiber node first.");
      if (ob.status === "paid" || remaining(ob) === 0n) throw new HttpError(409, "ALREADY_PAID", "This share is already settled.");
      if (this.store.paymentsForObligation(ob.id).some((p) => p.status === "pending")) throw new HttpError(409, "PAYMENT_PENDING", "There is already an open payment for this share.");
      return { ob, node: me.fiberPubkey };
    };
    const first = check();
    if (!this.port.parseInvoice) throw new HttpError(501, "NO_PARSER", "This hub cannot read Fiber invoices.");
    // parse_invoice refuses unsigned invoices; the payee key in it is the node that signed it.
    const inv = await this.port.parseInvoice(invoice);
    const left = remaining(first.ob);
    const amt = inv.amountMinor && /^[0-9]+$/.test(inv.amountMinor) ? BigInt(inv.amountMinor) : 0n;
    if (amt === 0n || amt > left) throw new HttpError(422, "AMOUNT_MISMATCH", `The invoice is for ${inv.amountMinor ?? "no fixed amount"} shannons, but ${left} are left on this share. Create an invoice for ${left} shannons, or for part of it.`);
    if (inv.currency !== currencyFor(trip.asset)) throw new HttpError(422, "CURRENCY_MISMATCH", `The invoice is for ${inv.currency}; this tab settles in ${currencyFor(trip.asset)}.`);
    if (inv.payeePubkey !== first.node) throw new HttpError(422, "NOT_YOUR_NODE", "That invoice was signed by a different node from the one you connected.");
    if (inv.expiresAt && Date.parse(inv.expiresAt) < Date.now() + 10 * 60_000) throw new HttpError(422, "INVOICE_EXPIRING", "That invoice expires in under 10 minutes. Create one that lasts longer (for example an hour).");
    if (this.store.paymentByHashAny(inv.paymentHash)) throw new HttpError(409, "INVOICE_USED", "That invoice was already posted. Create a new one.");

    // No await between this re-check and the insert.
    const { ob, node } = check();
    if (node !== inv.payeePubkey) throw new HttpError(409, "NODE_CHANGED", "Your connected node changed while the invoice was checked. Post an invoice from the node you have connected now.");
    if (amt > remaining(ob)) throw new HttpError(409, "AMOUNT_CHANGED", "The share changed while the invoice was checked. Post a new invoice for what is left.");
    const payment: Payment = {
      id: ulid(), tripId: trip.id, obligationId: ob.id, amountMinor: amt.toString(), invoiceAddress: invoice, paymentHash: inv.paymentHash,
      status: "pending", feeMinor: null, error: null, mode: "direct", createdAt: now(), payerNode: null, payeePubkey: inv.payeePubkey, expiresAt: inv.expiresAt,
    };
    try {
      this.store.append(trip.id, [{ type: "PaymentStarted", payment }]);
    } catch (e) {
      if (/UNIQUE|constraint/i.test(String((e as Error).message))) throw new HttpError(409, "PAYMENT_PENDING", "There is already an open payment for this share.");
      throw e;
    }
    return this.store.payment(payment.id)!;
  }

  /**
   * Hand in the secret of a direct payment. The debtor learns it by paying; the creditor's node has
   * it too. A valid secret settles the share, even after the payment was cancelled or expired:
   * money that moved is always recorded.
   */
  submitProof(trip: Trip, member: Member, paymentId: string, preimage: string): Payment {
    const { p, ob } = this.directPayment(trip, member, paymentId);
    if (hashPreimage(preimage) !== p.paymentHash!.toLowerCase()) throw new HttpError(422, "BAD_PREIMAGE", "That secret does not match this payment. Copy payment_preimage from get_payment on the node that paid.");
    return this.record(p.id, { paymentHash: p.paymentHash!, status: "succeeded", feeMinor: null, error: null, preimage: preimage.toLowerCase() }, member.id === ob.fromMemberId ? "payer" : "payee");
  }

  /** Withdraw an unpaid direct invoice (for example to post a new one). */
  cancelDirect(trip: Trip, member: Member, paymentId: string): Payment {
    const { p } = this.directPayment(trip, member, paymentId);
    if (p.status !== "pending") throw new HttpError(409, "NOT_PENDING", "This payment is no longer open.");
    this.store.append(trip.id, [{ type: "PaymentFailed", paymentId: p.id, error: "CANCELLED: The invoice was withdrawn. If it was already paid, hand in the payment secret and it still counts." }]);
    this.autoNet(trip.id);
    return this.store.payment(p.id)!;
  }

  private directPayment(trip: Trip, member: Member, paymentId: string) {
    const p = this.store.payment(paymentId);
    if (!p || p.tripId !== trip.id) throw new HttpError(404, "NOT_FOUND", "Payment not found.");
    if (p.mode !== "direct") throw new HttpError(409, "NOT_DIRECT", "Only payments between members' own nodes take a secret by hand.");
    const ob = this.store.obligation(p.obligationId)!;
    if (member.id !== ob.fromMemberId && member.id !== ob.toMemberId) throw new HttpError(403, "FORBIDDEN", "Only the two people in this share can do that.");
    return { p, ob };
  }

  private checkPayable(trip: Trip, member: Member, obligationId: string, expectedAmountMinor?: string, amountMinor?: string) {
    const ob = this.store.obligation(obligationId);
    if (!ob || ob.tripId !== trip.id) throw new HttpError(404, "NOT_FOUND", "Obligation not found.");
    if (ob.fromMemberId !== member.id) throw new HttpError(403, "NOT_DEBTOR", "Only the person who owes this can pay it.");
    const left = remaining(ob);
    if (ob.status === "paid" || left === 0n) throw new HttpError(409, "ALREADY_PAID", "This share is already settled.");
    if (this.store.paymentsForObligation(ob.id).some((p) => p.status === "pending")) {
      throw new HttpError(409, "PAYMENT_PENDING", "A payment for this share is already in flight.");
    }
    // The person confirmed what was left when they opened the share; if that changed, send nothing.
    if (expectedAmountMinor !== undefined && left.toString() !== expectedAmountMinor) {
      throw new HttpError(409, "AMOUNT_CHANGED", "This share changed since you opened it, so nothing was sent. Close this and check the new amount.");
    }
    const amount = amountMinor === undefined ? left : BigInt(amountMinor);
    if (amount === 0n) throw new HttpError(400, "BAD_AMOUNT", "Enter an amount above zero.");
    if (amount > left) throw new HttpError(422, "AMOUNT_TOO_HIGH", `Only ${ckbText(left)} CKB is left on this share. Nothing was sent.`);
    // Spending caps: a public demo must not let one visitor empty the shared channel. Each message
    // says how much can still be paid now, so a large share can be paid in parts.
    if (this.maxPaymentMinor !== undefined && amount > this.maxPaymentMinor) {
      throw new HttpError(422, "PAYMENT_TOO_LARGE", `One payment on this hub is at most ${ckbText(this.maxPaymentMinor)} CKB. Pay this share in parts. Nothing was sent.`);
    }
    const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    if (this.dailyBudgetMinor !== undefined) {
      const room = this.dailyBudgetMinor - this.store.spentSince(since);
      if (amount > room) throw new HttpError(429, "DAILY_BUDGET", room > 0n ? `The demo can send ${ckbText(room)} CKB more today. Pay part now, or the rest tomorrow. Nothing was sent.` : "The demo has reached its payment budget for today. Nothing was sent. Try again tomorrow.");
    }
    if (this.tripDailyCapMinor !== undefined) {
      const room = this.tripDailyCapMinor - this.store.spentSince(since, trip.id);
      if (amount > room) throw new HttpError(429, "TAB_BUDGET", room > 0n ? `This tab can send ${ckbText(room)} CKB more today. Pay part now and the rest tomorrow. Nothing was sent.` : "This tab has reached its payment limit for today. Nothing was sent. Try again tomorrow.");
    }
    return { ob, amount };
  }

  private async drive(trip: Trip, started: Payment, creditorId: string, debtorId: string): Promise<{ payment: Payment; failure?: Failure }> {
    const fail = (e: FiberError): { payment: Payment; failure: Failure } => {
      this.log.warn({ code: e.code, detail: e.message, paymentId: started.id }, "payment not sent");
      this.store.append(trip.id, [{ type: "PaymentFailed", paymentId: started.id, error: `${e.code}: ${e.publicMessage}` }]);
      this.autoNet(trip.id);
      return { payment: this.store.payment(started.id)!, failure: { code: e.code, status: e.httpStatus, message: e.publicMessage } };
    };

    let inv: { invoiceAddress: string; paymentHash: string; payeePubkey?: string | null };
    try {
      // The invoice is public (anyone holding it can decode it), so it names no receipt or person.
      inv = await this.port.createInvoice({ creditorMemberId: creditorId, amountMinor: started.amountMinor, memo: `evenlane share ${started.obligationId}`, asset: trip.asset });
    } catch (e) {
      // No payment can exist before the invoice does.
      return fail(e instanceof FiberError ? e : new FiberError("INVOICE_FAILED", String((e as Error).message), 502, { notSent: true }));
    }
    this.store.append(trip.id, [{ type: "PaymentInvoiced", paymentId: started.id, invoiceAddress: inv.invoiceAddress, paymentHash: inv.paymentHash, payeePubkey: inv.payeePubkey ?? null }]);

    // Creating the invoice took time. If the share was settled meanwhile (a late success on an
    // earlier attempt) or this payment was resolved by the operator, do not send.
    const now = this.store.payment(started.id);
    const ob = this.store.obligation(started.obligationId);
    if (!now || now.status !== "pending" || !ob || ob.status !== "open" || remaining(ob) < BigInt(started.amountMinor)) {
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
  record(paymentId: string, r: FiberPayResult, by?: "payer" | "payee"): Payment {
    const current = this.store.payment(paymentId)!;
    if (r.status === "pending" || current.status === "succeeded") return current;
    if (current.status === "failed") {
      if (r.status !== "succeeded") return current;
      this.log.warn({ paymentId, previous: current.error }, "LATE SUCCESS: a payment recorded as not sent did complete");
      this.alert("late_success", { paymentId, tripId: current.tripId, previous: current.error });
    }
    const hash = r.paymentHash || current.paymentHash!;
    // Keep the secret only if it really is the preimage of this payment's hash.
    const preimage = r.preimage && hashPreimage(r.preimage) === hash.toLowerCase() ? r.preimage : null;
    if (r.preimage && !preimage) this.log.warn({ paymentId }, "node reported a preimage that does not match the payment hash; not stored");
    const ev: LedgerEvent =
      r.status === "succeeded"
        ? { type: "PaymentSettled", paymentId, paymentHash: hash, feeMinor: current.mode === "direct" ? r.feeMinor : r.feeMinor ?? "0", at: now(), preimage, ...(by ? { by } : {}) }
        : { type: "PaymentFailed", paymentId, error: `PAYMENT_FAILED: ${r.error ?? "The Fiber payment failed."}` };
    this.store.append(current.tripId, [ev]);
    const after = this.store.payment(paymentId)!;
    if (after.status === "succeeded" && after.error?.startsWith("OVERPAID")) this.alert("overpaid", { paymentId, tripId: after.tripId, amountMinor: after.amountMinor, detail: after.error });
    return after;
  }

  /** Ask the payer node about one pending payment and record the answer. Never throws. */
  async check(p: Payment): Promise<Payment> {
    if (p.status !== "pending") return p;
    if (p.mode === "direct") return this.expireDirect(p);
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
      // The node still reports it in flight (for example the payee went offline mid-payment).
      return out.status === "pending" ? this.flagIfStuck(out, age) : out;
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

  /**
   * The hub cannot ask other people's nodes, so an unpaid direct invoice is closed an hour after it
   * expires (it can no longer be paid by then). A secret handed in later still settles the share.
   */
  private expireDirect(p: Payment): Payment {
    const end = p.expiresAt ? Date.parse(p.expiresAt) : Date.parse(p.createdAt) + 24 * 60 * 60_000;
    if (Date.now() > end + 60 * 60_000) {
      this.store.append(p.tripId, [{ type: "PaymentFailed", paymentId: p.id, error: "EXPIRED: The invoice expired with no payment secret handed in. If it was paid, hand in the secret and it still counts." }]);
      this.autoNet(p.tripId);
    }
    return this.store.payment(p.id)!;
  }

  /** Long-unresolved payments are flagged (once) so the UI and the operator can see them, and an alert goes out. */
  private flagIfStuck(p: Payment, age: number): Payment {
    if (p.status !== "pending" || p.needsOperator || age <= this.stuckAfterMs) return p;
    this.log.warn({ paymentId: p.id, tripId: p.tripId, payerNode: p.payerNode }, "NEEDS OPERATOR: payment unresolved; check it on the payer node, then run scripts/resolve-payment.ts");
    this.store.append(p.tripId, [{ type: "PaymentFlagged", paymentId: p.id }]);
    this.alert("payment_stuck", { paymentId: p.id, tripId: p.tripId, amountMinor: p.amountMinor, paymentHash: p.paymentHash, payerNode: p.payerNode, minutes: Math.round(age / 60_000) });
    return this.store.payment(p.id)!;
  }

  /** Re-check payments inferred as never sent (or rejected by the node), in case the node later reports success. */
  private async recheckInferred(): Promise<number> {
    let changed = 0;
    const cutoff = Date.now() - this.recheckForMs;
    const since = new Date(cutoff).toISOString();
    // Forget re-check times of payments that have aged out of the window.
    for (const [id, t] of this.lastRecheck) if (t < cutoff) this.lastRecheck.delete(id);
    for (const p of this.store.failedPaymentsSince(since)) {
      if (p.mode === "direct" || !p.paymentHash || !/^(NOT_SENT|PAYMENT_REJECTED)\b/.test(p.error ?? "")) continue;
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

  private sweeping = false;
  /** Resolve payments left pending (after a crash or a timeout). Returns how many changed. One at a time. */
  async sweep(): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try {
      return await this.sweepOnce();
    } finally {
      this.sweeping = false;
    }
  }

  private async sweepOnce(): Promise<number> {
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

/** 150000000 -> "1.5", for messages. */
function ckbText(minor: bigint): string {
  const s = minor.toString().padStart(9, "0");
  const frac = s.slice(-8).replace(/0+$/, "");
  return `${s.slice(0, -8)}${frac ? "." + frac : ""}`;
}
