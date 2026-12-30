import { createHash, randomBytes } from "node:crypto";
import { ulid } from "ulid";
import type { Asset } from "@evenlane/shared";
import { FiberError, type FiberPayResult, type FiberPort, type ParsedInvoice } from "../src/index.ts";

// Test double for the hub tests: an in-memory Fiber with real-looking 0x hashes. Not part of the app.

export class FakeFiberPort implements FiberPort {
  readonly mode = "live" as const;
  private invoices = new Map<string, { amountMinor: string; preimage: string; payeePubkey: string; asset?: Asset }>();
  private payments = new Map<string, FiberPayResult>();
  private byInvoice = new Map<string, string>();

  async checkRoute(_input?: { debtorMemberId: string; creditorMemberId: string; amountMinor: string; asset?: Asset }): Promise<void> {}
  async payerNodeFor(): Promise<string> {
    return "payer:fake";
  }

  async createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }) {
    return this.issue(input.amountMinor, "02" + "fa".repeat(32), input.asset);
  }

  /** An invoice "signed" by any node: the payee's secret stays here, as on a real node. */
  issue(amountMinor: string, payeePubkey: string, asset?: Asset) {
    const id = ulid();
    const preimage = "0x" + randomBytes(32).toString("hex");
    const paymentHash = "0x" + createHash("sha256").update(Buffer.from(preimage.slice(2), "hex")).digest("hex");
    this.invoices.set(paymentHash, { amountMinor, preimage, payeePubkey, asset });
    this.byInvoice.set(`fibt1${id.toLowerCase()}`, paymentHash);
    return { invoiceAddress: `fibt1${id.toLowerCase()}`, paymentHash, payeePubkey, preimage };
  }

  async parseInvoice(invoiceAddress: string): Promise<ParsedInvoice> {
    const paymentHash = this.byInvoice.get(invoiceAddress);
    const inv = paymentHash ? this.invoices.get(paymentHash) : undefined;
    if (!paymentHash || !inv) throw new FiberError("BAD_INVOICE", "Unknown invoice.", 422, { notSent: true });
    const udtScript = inv.asset?.kind === "udt" ? { ...inv.asset.script } : null;
    return { amountMinor: inv.amountMinor, currency: "Fibt", paymentHash, payeePubkey: inv.payeePubkey, expiresAt: new Date(Date.now() + 3600_000).toISOString(), udtScript };
  }

  async payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset }): Promise<FiberPayResult> {
    const paymentHash = this.byInvoice.get(input.invoiceAddress) ?? "";
    const inv = this.invoices.get(paymentHash);
    if (!inv) throw new FiberError("UNKNOWN_INVOICE", "Invoice not found.", 402, { notSent: true });
    if (inv.amountMinor !== input.amountMinor) throw new FiberError("AMOUNT_MISMATCH", "Invoice amount does not match the obligation.", 422, { notSent: true });
    const r: FiberPayResult = { paymentHash, status: "succeeded", feeMinor: "0", error: null, preimage: inv.preimage };
    this.payments.set(paymentHash, r);
    return r;
  }

  async getPayment(input: { debtorMemberId: string; paymentHash: string }): Promise<FiberPayResult> {
    const r = this.payments.get(input.paymentHash);
    if (!r) throw new FiberError("PAYMENT_NOT_FOUND", "Payment not found.", 404);
    return r;
  }
}
