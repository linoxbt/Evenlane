// The only Fiber boundary. See docs/SPEC.md §9–§11.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { ulid } from "ulid";
import type { Asset } from "@evenlane/shared";
import { minorToHex, hexToMinor } from "@evenlane/ledger";

export type FiberPayResult = {
  paymentHash: string;
  status: "pending" | "succeeded" | "failed";
  feeMinor: string | null;
  error: string | null;
};

/** Safe, user-facing text per error code. Never contains node URLs or raw node output. */
const PUBLIC_MESSAGES: Record<string, string> = {
  MEMBER_NODE_UNBOUND: "This person has no Fiber node connected to Evenlane yet.",
  SAME_NODE: "In this demo every payment goes between the tab's organizer and a guest, over the two demo Fiber nodes. A guest can't pay another guest yet.",
  CHANNEL_NOT_READY: "There is no open Fiber channel between your node and theirs yet.",
  INSUFFICIENT_BALANCE: "Your Fiber channel does not have enough balance for this payment.",
  PAYMENT_TOO_LARGE: "This payment is above the limit set for this hub.",
  AMOUNT_MISMATCH: "The invoice amount did not match the share. Nothing was sent.",
  CURRENCY_MISMATCH: "The invoice is for a different network. Nothing was sent.",
  PAYMENT_REJECTED: "The Fiber node refused the payment. Nothing was sent.",
  INVOICE_FAILED: "Could not create an invoice on the payee's node. Nothing was sent.",
  UNKNOWN_INVOICE: "Invoice not found. Nothing was sent.",
  NODE_UNREACHABLE: "A Fiber node did not answer. Try again shortly.",
  NODE_BAD_RESPONSE: "A Fiber node returned an unexpected answer.",
  NODE_RPC_ERROR: "A Fiber node returned an error.",
  PAYMENT_NOT_FOUND: "The payer's node has no record of this payment.",
  PAYER_NODE_CHANGED: "The payer's node is not the one that started this payment. It is being checked by hand.",
  PAYMENT_UNVERIFIABLE: "This payment cannot be checked automatically. It is being checked by hand.",
};
export const publicFiberMessage = (code: string) => PUBLIC_MESSAGES[code] ?? "The Fiber payment could not be completed.";

/** Strip URLs and cap length on text that came from a node, before it is stored or shown. */
export function sanitizeNodeText(s: unknown): string {
  return String(s ?? "").replace(/[a-z]+:\/\/\S+/gi, "[node]").replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "[node]").replace(/\s+/g, " ").trim().slice(0, 160);
}

export class FiberError extends Error {
  /** True only when we know no payment left the payer's node. Callers may then mark the attempt failed. */
  readonly notSent: boolean;
  /** Safe to show to users. `message` is for server logs only. */
  readonly publicMessage: string;
  constructor(public code: string, message: string, public httpStatus = 502, opts: { notSent?: boolean; publicMessage?: string } = {}) {
    super(message);
    this.notSent = opts.notSent ?? false;
    this.publicMessage = opts.publicMessage ?? publicFiberMessage(code);
  }
}

export interface FiberPort {
  mode: "mock" | "live";
  /** Throws FiberError (notSent) MEMBER_NODE_UNBOUND / CHANNEL_NOT_READY / INSUFFICIENT_BALANCE / PAYMENT_TOO_LARGE. */
  checkRoute(input: { debtorMemberId: string; creditorMemberId: string; amountMinor: string }): Promise<void>;
  createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }): Promise<{ invoiceAddress: string; paymentHash: string }>;
  /**
   * Throws only when nothing was sent (FiberError with notSent = true). Any outcome that may have
   * moved money comes back as a result, with status "pending" when the node's answer is unknown.
   */
  payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset; payerNode?: string | null }): Promise<FiberPayResult>;
  /**
   * Identity of the node that will send this member's payments ("<role>:<pubkey>" in live mode).
   * Stored on the payment so it is always checked on the node that sent it, whatever the binding says later.
   */
  payerNodeFor?(debtorMemberId: string): Promise<string>;
  /**
   * Throws FiberError PAYMENT_NOT_FOUND only when the node that sent the payment (`payerNode`) is
   * reachable, is still the same node, and has no record of the hash. Any doubt is a different error.
   */
  getPayment(input: { debtorMemberId: string; paymentHash: string; payerNode?: string | null }): Promise<FiberPayResult>;
}

// ---------------- mock (§10) ----------------

export class MockFiberPort implements FiberPort {
  readonly mode = "mock" as const;
  private invoices = new Map<string, { amountMinor: string }>();
  private payments = new Map<string, FiberPayResult>();

  async checkRoute(): Promise<void> {}
  async payerNodeFor(): Promise<string> {
    return "mock";
  }

  async createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }) {
    const id = ulid();
    const paymentHash = `mock_${id}`;
    this.invoices.set(paymentHash, { amountMinor: input.amountMinor });
    return { invoiceAddress: `mockinv_${id}`, paymentHash };
  }

  async payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset }): Promise<FiberPayResult> {
    const paymentHash = input.invoiceAddress.replace(/^mockinv_/, "mock_");
    const inv = this.invoices.get(paymentHash);
    if (!inv) throw new FiberError("UNKNOWN_INVOICE", "Mock invoice not found.", 402, { notSent: true });
    if (inv.amountMinor !== input.amountMinor) throw new FiberError("AMOUNT_MISMATCH", "Invoice amount does not match the obligation.", 422, { notSent: true });
    const r: FiberPayResult = { paymentHash, status: "succeeded", feeMinor: "0", error: null };
    this.payments.set(paymentHash, r);
    return r;
  }

  async getPayment(input: { debtorMemberId: string; paymentHash: string }): Promise<FiberPayResult> {
    const r = this.payments.get(input.paymentHash);
    if (!r) throw new FiberError("PAYMENT_NOT_FOUND", "Mock payment not found (mock state is in memory and resets on restart).", 404);
    return r;
  }
}

// ---------------- JSON-RPC (§11) ----------------

export type NodeConf = { url: string; biscuit?: string };

let rpcId = 0;
export async function rpc<T = any>(node: NodeConf, method: string, params?: Record<string, unknown>, timeoutMs = 30_000): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (node.biscuit) headers.authorization = `Bearer ${node.biscuit}`;
  const body = JSON.stringify({ id: ++rpcId, jsonrpc: "2.0", method, params: params ? [params] : [] });
  let res: Response;
  try {
    res = await fetch(node.url, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new FiberError("NODE_UNREACHABLE", `${method}: Fiber node at ${node.url} did not answer (${(e as Error).message}).`, 502);
  }
  const json = (await res.json().catch(() => null)) as any;
  if (!json) throw new FiberError("NODE_BAD_RESPONSE", `${method}: Fiber node returned HTTP ${res.status} without JSON.`, 502);
  if (json.error) {
    const err = new FiberError("NODE_RPC_ERROR", `${method}: ${json.error.message ?? JSON.stringify(json.error)}`, 502);
    (err as any).rpcError = json.error;
    throw err;
  }
  return json.result as T;
}

/** fnn v0.10.1 answers get_payment for an unknown hash with "...Payment session not found...". */
export function isSessionNotFound(e: unknown): boolean {
  return e instanceof FiberError && e.code === "NODE_RPC_ERROR" && /Payment session not found/i.test(e.message);
}

/** v0.10.1 ChannelState is tagged ({state_name, state_flags}); accept string forms too. */
export function channelStateName(state: unknown): string {
  const raw = typeof state === "string" ? state : (state as any)?.state_name ?? "";
  return String(raw).toLowerCase().replace(/_/g, "");
}
export function isChannelReady(state: unknown): boolean {
  return channelStateName(state) === "channelready";
}

export function mapPaymentStatus(status: unknown): FiberPayResult["status"] {
  const s = String(status ?? "").toLowerCase();
  if (s === "success" || s === "succeeded" || s === "paid") return "succeeded";
  if (s === "failed" || s === "cancelled" || s === "canceled") return "failed";
  return "pending";
}

export function currencyFor(asset: Asset): "Fibt" | "Fibb" {
  // Fibt = testnet, Fibb = mainnet, Fibd = devnet (v0.10.1 RPC README).
  if (asset.kind === "ckb") return asset.network === "mainnet" ? "Fibb" : "Fibt";
  return "Fibt";
}

const FINAL_EXPIRY_DELTA_16H = "0x36ee800"; // 57600000 ms
const INVOICE_EXPIRY_1H = "0xe10"; // 3600 s
const MAX_FEE_1CKB = "0x5f5e100";
const SEND_TIMEOUT_120S = "0x78";

// ---------------- live (§11) ----------------

export type LiveConfig = {
  payer: NodeConf;
  payee: NodeConf;
  /** memberId -> role. Re-read on each call so the demo can bind members without a restart. */
  memberRoles: () => Map<string, "payer" | "payee">;
  /** Fallback for members not in the map (the public demo binds by rule, e.g. organizer = payee). */
  autoRole?: (memberId: string) => "payer" | "payee" | undefined;
  /** Largest single payment this hub will send, in minor units. */
  maxPaymentMinor?: bigint;
  log?: (msg: string) => void;
};

/** Default cap for one live payment: 1000 CKB. */
export const DEFAULT_MAX_PAYMENT_MINOR = 100_000_000_000n;

export function parseMemberNodeMap(s: string | undefined): Map<string, "payer" | "payee"> {
  const out = new Map<string, "payer" | "payee">();
  for (const part of (s ?? "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean)) {
    const [id, role] = part.split(":");
    if (id && (role === "payer" || role === "payee")) out.set(id, role);
  }
  return out;
}

export class LiveFiberPort implements FiberPort {
  readonly mode = "live" as const;
  private pubkeys = new Map<"payer" | "payee", string>();
  private expiryField: "final_expiry_delta" | "final_cltv" = "final_expiry_delta";
  private log: (m: string) => void;

  constructor(private cfg: LiveConfig) {
    this.log = cfg.log ?? ((m) => console.log(`[fiber] ${m}`));
  }

  private nodeFor(memberId: string): { role: "payer" | "payee"; node: NodeConf } {
    const role = this.cfg.memberRoles().get(memberId) ?? this.cfg.autoRole?.(memberId);
    if (!role) throw new FiberError("MEMBER_NODE_UNBOUND", `Member ${memberId} has no Fiber node bound on this hub.`, 409, { notSent: true });
    return { role, node: role === "payer" ? this.cfg.payer : this.cfg.payee };
  }

  /** The node a stored "<role>:<pubkey>" reference points at. */
  private nodeByRef(ref: string): { role: "payer" | "payee"; node: NodeConf; pubkey: string } {
    const [role, pubkey = ""] = ref.split(":");
    if (role !== "payer" && role !== "payee") throw new FiberError("PAYMENT_UNVERIFIABLE", `Unknown payer node reference ${ref}.`, 409);
    return { role, node: role === "payer" ? this.cfg.payer : this.cfg.payee, pubkey };
  }

  async payerNodeFor(debtorMemberId: string): Promise<string> {
    const { role } = this.nodeFor(debtorMemberId);
    return `${role}:${await this.pubkey(role)}`;
  }

  async pubkey(role: "payer" | "payee"): Promise<string> {
    const cached = this.pubkeys.get(role);
    if (cached) return cached;
    const info = await rpc<any>(role === "payer" ? this.cfg.payer : this.cfg.payee, "node_info", undefined, 10_000);
    this.pubkeys.set(role, info.pubkey);
    return info.pubkey;
  }

  async boot(): Promise<void> {
    for (const role of ["payer", "payee"] as const) {
      const info = await rpc<any>(role === "payer" ? this.cfg.payer : this.cfg.payee, "node_info");
      this.pubkeys.set(role, info.pubkey);
      this.log(`${role} node pubkey=${info.pubkey} version=${info.version} chain_hash=${info.chain_hash} channels=${info.channel_count}`);
    }
  }

  async checkRoute(input: { debtorMemberId: string; creditorMemberId: string; amountMinor: string }): Promise<void> {
    const amount = BigInt(input.amountMinor);
    const cap = this.cfg.maxPaymentMinor ?? DEFAULT_MAX_PAYMENT_MINOR;
    if (amount > cap) throw new FiberError("PAYMENT_TOO_LARGE", `Payment ${amount} is above the hub cap ${cap}.`, 422, { notSent: true });
    const debtor = this.nodeFor(input.debtorMemberId);
    const creditor = this.nodeFor(input.creditorMemberId);
    if (debtor.role === creditor.role) throw new FiberError("SAME_NODE", "Debtor and creditor are bound to the same node.", 409, { notSent: true });
    const peer = await this.pubkey(creditor.role);
    // Short timeout: this runs while the person waits for the Pay button to answer.
    const res = await rpc<any>(debtor.node, "list_channels", { pubkey: peer }, 10_000);
    const ready = (res?.channels ?? []).filter((c: any) => isChannelReady(c.state));
    if (!ready.length) throw new FiberError("CHANNEL_NOT_READY", "No ready Fiber channel between these two nodes yet.", 409, { notSent: true });
    // local_balance excludes the channel reserve; subtract what is already offered in flight.
    const spendable = (c: any) => {
      try {
        return BigInt(c.local_balance ?? "0x0") - BigInt(c.offered_tlc_balance ?? "0x0");
      } catch {
        return 0n;
      }
    };
    if (!ready.some((c: any) => spendable(c) >= amount)) {
      throw new FiberError("INSUFFICIENT_BALANCE", `No ready channel has ${amount} spendable.`, 409, { notSent: true });
    }
  }

  async createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }) {
    const { node } = this.nodeFor(input.creditorMemberId);
    const preimage = randomBytes(32);
    // Every failure in here happens before any payment exists, so it is always notSent.
    const paymentHash = "0x" + createHash("sha256").update(preimage).digest("hex");
    const base: Record<string, unknown> = {
      amount: minorToHex(input.amountMinor),
      currency: currencyFor(input.asset),
      description: input.memo.slice(0, 200),
      expiry: INVOICE_EXPIRY_1H,
      payment_preimage: "0x" + preimage.toString("hex"),
      hash_algorithm: "sha256",
    };
    if (input.asset.kind === "udt") {
      base.udt_type_script = { code_hash: input.asset.script.codeHash, hash_type: input.asset.script.hashType, args: input.asset.script.args };
    }
    const call = (field: string) => rpc<any>(node, "new_invoice", { ...base, [field]: FINAL_EXPIRY_DELTA_16H });
    const asInvoiceError = (e: unknown) =>
      new FiberError("INVOICE_FAILED", `new_invoice failed: ${(e as Error).message}`, e instanceof FiberError ? e.httpStatus : 502, { notSent: true });
    let res: any;
    try {
      res = await call(this.expiryField);
    } catch (e) {
      const msg = String((e as Error).message);
      if (this.expiryField === "final_expiry_delta" && /final_expiry_delta|unknown field/i.test(msg)) {
        this.log(`new_invoice rejected final_expiry_delta (${msg}); retrying once with final_cltv`);
        try {
          res = await call("final_cltv");
        } catch (e2) {
          throw asInvoiceError(e2);
        }
        this.expiryField = "final_cltv";
      } else throw asInvoiceError(e);
    }
    if (!res?.invoice_address) throw new FiberError("INVOICE_FAILED", "new_invoice returned no invoice_address.", 502, { notSent: true });
    this.log(`new_invoice ok using ${this.expiryField}`);
    const nodeHash = res?.invoice?.data?.payment_hash;
    if (nodeHash && nodeHash.toLowerCase() !== paymentHash) this.log(`warning: node payment_hash ${nodeHash} != sha256(preimage) ${paymentHash}`);
    return { invoiceAddress: res.invoice_address as string, paymentHash: (nodeHash ?? paymentHash).toLowerCase() };
  }

  async payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset; payerNode?: string | null }): Promise<FiberPayResult> {
    const { node } = input.payerNode ? this.nodeByRef(input.payerNode) : this.nodeFor(input.debtorMemberId);
    // Checks before send_payment: a failure here means nothing was sent.
    let parsed: any;
    try {
      parsed = await rpc<any>(node, "parse_invoice", { invoice: input.invoiceAddress });
    } catch (e) {
      const fe = e as FiberError;
      throw new FiberError(fe.code ?? "NODE_RPC_ERROR", fe.message, fe.httpStatus ?? 502, { notSent: true });
    }
    const inv = parsed?.invoice;
    const amount = inv?.amount ? hexToMinor(inv.amount) : null;
    if (amount !== input.amountMinor) throw new FiberError("AMOUNT_MISMATCH", `Invoice amount ${amount} does not match obligation ${input.amountMinor}.`, 422, { notSent: true });
    if (inv?.currency && inv.currency !== currencyFor(input.asset)) throw new FiberError("CURRENCY_MISMATCH", `Invoice currency ${inv.currency} does not match this trip.`, 422, { notSent: true });
    const hash: string | undefined = inv?.data?.payment_hash?.toLowerCase();

    let res: any;
    try {
      res = await rpc<any>(node, "send_payment", { invoice: input.invoiceAddress, max_fee_amount: MAX_FEE_1CKB, timeout: SEND_TIMEOUT_120S }, 130_000);
    } catch (e) {
      const fe = e instanceof FiberError ? e : new FiberError("NODE_BAD_RESPONSE", String((e as Error).message));
      this.log(`send_payment error (${fe.code}): ${fe.message}; asking the node what it did`);
      if (!hash) return { paymentHash: "", status: "pending", feeMinor: null, error: null };
      // Never assume: ask the payer node whether a payment session exists for this hash.
      try {
        return this.toResult(await rpc<any>(node, "get_payment", { payment_hash: hash }), hash);
      } catch (e2) {
        const notFound = isSessionNotFound(e2);
        // The node answered send_payment with an error AND has no session: it refused before sending.
        if (notFound && fe.code === "NODE_RPC_ERROR") {
          throw new FiberError("PAYMENT_REJECTED", fe.message, 402, { notSent: true, publicMessage: `The Fiber node refused the payment: ${sanitizeNodeText(fe.message.replace(/^send_payment:\s*/, ""))}. Nothing was sent.` });
        }
        // Transport failure or unclear state: report pending; the sweeper settles it from get_payment.
        return { paymentHash: hash, status: "pending", feeMinor: null, error: null };
      }
    }
    return this.toResult(res, hash);
  }

  async getPayment(input: { debtorMemberId: string; paymentHash: string; payerNode?: string | null }): Promise<FiberPayResult> {
    // Always ask the node that sent the payment, never whatever the member is bound to now.
    const ref = input.payerNode ? this.nodeByRef(input.payerNode) : null;
    const node = ref ? ref.node : this.nodeFor(input.debtorMemberId).node;
    let res: any;
    try {
      res = await rpc<any>(node, "get_payment", { payment_hash: input.paymentHash });
    } catch (e) {
      if (!isSessionNotFound(e)) throw e;
      // "Not found" only means "never sent" if this is provably the node that was asked to send it.
      if (!ref || !ref.pubkey) throw new FiberError("PAYMENT_UNVERIFIABLE", `${(e as Error).message} (payment has no recorded payer node)`, 409);
      const info = await rpc<any>(ref.node, "node_info", undefined, 10_000);
      if (info?.pubkey !== ref.pubkey) {
        throw new FiberError("PAYER_NODE_CHANGED", `Payment was sent by ${ref.pubkey}, but the ${ref.role} node is now ${info?.pubkey}.`, 409);
      }
      throw new FiberError("PAYMENT_NOT_FOUND", (e as Error).message, 404);
    }
    return this.toResult(res, input.paymentHash);
  }

  private toResult(res: any, fallbackHash?: string): FiberPayResult {
    const status = mapPaymentStatus(res?.status);
    const fee = res?.fee != null ? (String(res.fee).startsWith("0x") ? hexToMinor(String(res.fee)) : String(res.fee)) : null;
    return {
      paymentHash: String(res?.payment_hash ?? fallbackHash ?? "").toLowerCase(),
      status,
      feeMinor: fee,
      error: status === "failed" ? sanitizeNodeText(res?.failed_error ?? "PAYMENT_FAILED") || "PAYMENT_FAILED" : null,
    };
  }
}

export function fiberPortFromEnv(env = process.env, opts: { autoRole?: (memberId: string) => "payer" | "payee" | undefined } = {}): FiberPort {
  const mode = (env.FIBER_MODE ?? "mock").toLowerCase();
  if (mode !== "live") return new MockFiberPort();
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`FIBER_MODE=live needs ${k}`);
    return v;
  };
  const mapFile = env.EVENLANE_MEMBER_NODE_MAP_FILE;
  const fromEnv = parseMemberNodeMap(env.EVENLANE_MEMBER_NODE_MAP);
  // The map file is re-read only when it changes (mtime), not on every call.
  let cached: { mtimeMs: number; map: Map<string, "payer" | "payee"> } | null = null;
  const fileMap = () => {
    if (!mapFile) return new Map<string, "payer" | "payee">();
    let mtimeMs: number;
    try {
      mtimeMs = statSync(mapFile).mtimeMs;
    } catch {
      return new Map<string, "payer" | "payee">();
    }
    if (!cached || cached.mtimeMs !== mtimeMs) cached = { mtimeMs, map: parseMemberNodeMap(readFileSync(mapFile, "utf8")) };
    return cached.map;
  };
  const max = env.EVENLANE_MAX_PAYMENT_MINOR;
  if (max && !/^[0-9]+$/.test(max)) throw new Error("EVENLANE_MAX_PAYMENT_MINOR must be a whole number of shannons");
  return new LiveFiberPort({
    payer: { url: need("EVENLANE_PAYER_RPC_URL"), biscuit: env.EVENLANE_PAYER_BISCUIT || undefined },
    payee: { url: need("EVENLANE_PAYEE_RPC_URL"), biscuit: env.EVENLANE_PAYEE_BISCUIT || undefined },
    memberRoles: () => new Map([...fromEnv, ...fileMap()]),
    autoRole: opts.autoRole,
    maxPaymentMinor: max ? BigInt(max) : undefined,
  });
}
