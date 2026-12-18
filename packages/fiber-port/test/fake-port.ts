import { createHash } from "node:crypto";
import { ulid } from "ulid";
import type { Asset } from "@evenlane/shared";
import { FiberError, type FiberPayResult, type FiberPort } from "../src/index.ts";

// Test double for the hub tests: an in-memory Fiber with real-looking 0x hashes. Not part of the app.

export class FakeFiberPort implements FiberPort {
  readonly mode = "live" as const;
  private invoices = new Map<string, { amountMinor: string }>();
  private payments = new Map<string, FiberPayResult>();
  private byInvoice = new Map<string, string>();

  async checkRoute(): Promise<void> {}
  async payerNodeFor(): Promise<string> {
    return "payer:fake";
  }

  async createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }) {
    const id = ulid();
    const paymentHash = "0x" + createHash("sha256").update(id).digest("hex");
    this.invoices.set(paymentHash, { amountMinor: input.amountMinor });
    this.byInvoice.set(`fibt_${id}`, paymentHash);
    return { invoiceAddress: `fibt_${id}`, paymentHash };
  }

  async payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset }): Promise<FiberPayResult> {
    const paymentHash = this.byInvoice.get(input.invoiceAddress) ?? "";
    const inv = this.invoices.get(paymentHash);
    if (!inv) throw new FiberError("UNKNOWN_INVOICE", "Invoice not found.", 402, { notSent: true });
    if (inv.amountMinor !== input.amountMinor) throw new FiberError("AMOUNT_MISMATCH", "Invoice amount does not match the obligation.", 422, { notSent: true });
    const r: FiberPayResult = { paymentHash, status: "succeeded", feeMinor: "0", error: null };
    this.payments.set(paymentHash, r);
    return r;
  }

  async getPayment(input: { debtorMemberId: string; paymentHash: string }): Promise<FiberPayResult> {
    const r = this.payments.get(input.paymentHash);
    if (!r) throw new FiberError("PAYMENT_NOT_FOUND", "Payment not found.", 404);
    return r;
  }
}
