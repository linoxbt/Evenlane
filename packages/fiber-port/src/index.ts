// The only Fiber boundary. See docs/SPEC.md §9–§11.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { ulid } from "ulid";
import type { Asset } from "@evenlane/shared";
import { minorToHex, hexToMinor } from "@evenlane/ledger";

export type FiberPayResult = {
  paymentHash: string;
  status: "pending" | "succeeded" | "failed";
  feeMinor: string | null;
  error: string | null;
};

export class FiberError extends Error {
  constructor(public code: string, message: string, public httpStatus = 502) {
    super(message);
  }
}

export interface FiberPort {
  mode: "mock" | "live";
  /** Throws FiberError MEMBER_NODE_UNBOUND / CHANNEL_NOT_READY if this pair cannot pay. */
  checkRoute(input: { debtorMemberId: string; creditorMemberId: string }): Promise<void>;
  createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }): Promise<{ invoiceAddress: string; paymentHash: string }>;
  payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset }): Promise<FiberPayResult>;
  getPayment(input: { debtorMemberId: string; paymentHash: string }): Promise<FiberPayResult>;
}

// ---------------- mock (§10) ----------------

export class MockFiberPort implements FiberPort {
  readonly mode = "mock" as const;
  private invoices = new Map<string, { amountMinor: string }>();
  private payments = new Map<string, FiberPayResult>();

  async checkRoute(): Promise<void> {}

  async createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }) {
    const id = ulid();
    const paymentHash = `mock_${id}`;
    this.invoices.set(paymentHash, { amountMinor: input.amountMinor });
    return { invoiceAddress: `mockinv_${id}`, paymentHash };
  }

  async payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset }): Promise<FiberPayResult> {
    const paymentHash = input.invoiceAddress.replace(/^mockinv_/, "mock_");
    const inv = this.invoices.get(paymentHash);
    if (!inv) throw new FiberError("UNKNOWN_INVOICE", "Mock invoice not found.", 402);
    if (inv.amountMinor !== input.amountMinor) throw new FiberError("AMOUNT_MISMATCH", "Invoice amount does not match the obligation.", 422);
    const r: FiberPayResult = { paymentHash, status: "succeeded", feeMinor: "0", error: null };
    this.payments.set(paymentHash, r);
    return r;
  }

  async getPayment(input: { debtorMemberId: string; paymentHash: string }): Promise<FiberPayResult> {
    return this.payments.get(input.paymentHash) ?? { paymentHash: input.paymentHash, status: "failed", feeMinor: null, error: "UNKNOWN_PAYMENT" };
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
    throw new FiberError("NODE_UNREACHABLE", `Fiber node at ${node.url} did not answer (${(e as Error).message}).`, 502);
  }
  const json = (await res.json().catch(() => null)) as any;
  if (!json) throw new FiberError("NODE_BAD_RESPONSE", `Fiber node returned HTTP ${res.status} without JSON.`, 502);
  if (json.error) {
    const err = new FiberError("NODE_RPC_ERROR", `${method}: ${json.error.message ?? JSON.stringify(json.error)}`, 502);
    (err as any).rpcError = json.error;
    throw err;
  }
  return json.result as T;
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
  log?: (msg: string) => void;
};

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
    const role = this.cfg.memberRoles().get(memberId);
    if (!role) throw new FiberError("MEMBER_NODE_UNBOUND", "This member has no Fiber node bound on this hub.", 409);
    return { role, node: role === "payer" ? this.cfg.payer : this.cfg.payee };
  }

  async pubkey(role: "payer" | "payee"): Promise<string> {
    const cached = this.pubkeys.get(role);
    if (cached) return cached;
    const info = await rpc<any>(role === "payer" ? this.cfg.payer : this.cfg.payee, "node_info");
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

  async checkRoute(input: { debtorMemberId: string; creditorMemberId: string }): Promise<void> {
    const debtor = this.nodeFor(input.debtorMemberId);
    const creditor = this.nodeFor(input.creditorMemberId);
    if (debtor.role === creditor.role) throw new FiberError("MEMBER_NODE_UNBOUND", "Debtor and creditor are bound to the same node.", 409);
    const peer = await this.pubkey(creditor.role);
    const res = await rpc<any>(debtor.node, "list_channels", { pubkey: peer });
    const ready = (res?.channels ?? []).some((c: any) => isChannelReady(c.state));
    if (!ready) throw new FiberError("CHANNEL_NOT_READY", "No ready Fiber channel between these two nodes yet.", 409);
  }

  async createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }) {
    const { node } = this.nodeFor(input.creditorMemberId);
    const preimage = randomBytes(32);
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
    let res: any;
    try {
      res = await call(this.expiryField);
    } catch (e) {
      const msg = String((e as Error).message);
      if (this.expiryField === "final_expiry_delta" && /final_expiry_delta|unknown field/i.test(msg)) {
        this.log(`new_invoice rejected final_expiry_delta (${msg}); retrying once with final_cltv`);
        res = await call("final_cltv");
        this.expiryField = "final_cltv";
      } else throw e;
    }
    this.log(`new_invoice ok using ${this.expiryField}`);
    const nodeHash = res?.invoice?.data?.payment_hash;
    if (nodeHash && nodeHash.toLowerCase() !== paymentHash) this.log(`warning: node payment_hash ${nodeHash} != sha256(preimage) ${paymentHash}`);
    return { invoiceAddress: res.invoice_address as string, paymentHash: (nodeHash ?? paymentHash).toLowerCase() };
  }

  async payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset }): Promise<FiberPayResult> {
    const { node } = this.nodeFor(input.debtorMemberId);
    const parsed = await rpc<any>(node, "parse_invoice", { invoice: input.invoiceAddress });
    const inv = parsed?.invoice;
    const amount = inv?.amount ? hexToMinor(inv.amount) : null;
    if (amount !== input.amountMinor) throw new FiberError("AMOUNT_MISMATCH", `Invoice amount ${amount} does not match obligation ${input.amountMinor}.`, 422);
    if (inv?.currency && inv.currency !== currencyFor(input.asset)) throw new FiberError("CURRENCY_MISMATCH", `Invoice currency ${inv.currency} does not match this trip.`, 422);
    let res: any;
    try {
      res = await rpc<any>(node, "send_payment", { invoice: input.invoiceAddress, max_fee_amount: MAX_FEE_1CKB, timeout: SEND_TIMEOUT_120S }, 130_000);
    } catch (e) {
      if (e instanceof FiberError && e.code === "NODE_RPC_ERROR") throw new FiberError("PAYMENT_REJECTED", e.message, 402);
      throw e;
    }
    return this.toResult(res, inv?.data?.payment_hash);
  }

  async getPayment(input: { debtorMemberId: string; paymentHash: string }): Promise<FiberPayResult> {
    const { node } = this.nodeFor(input.debtorMemberId);
    const res = await rpc<any>(node, "get_payment", { payment_hash: input.paymentHash });
    return this.toResult(res, input.paymentHash);
  }

  private toResult(res: any, fallbackHash?: string): FiberPayResult {
    const status = mapPaymentStatus(res?.status);
    const fee = res?.fee != null ? (String(res.fee).startsWith("0x") ? hexToMinor(String(res.fee)) : String(res.fee)) : null;
    return {
      paymentHash: String(res?.payment_hash ?? fallbackHash ?? "").toLowerCase(),
      status,
      feeMinor: fee,
      error: status === "failed" ? String(res?.failed_error ?? "PAYMENT_FAILED") : null,
    };
  }
}

export function fiberPortFromEnv(env = process.env): FiberPort {
  const mode = (env.FIBER_MODE ?? "mock").toLowerCase();
  if (mode !== "live") return new MockFiberPort();
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`FIBER_MODE=live needs ${k}`);
    return v;
  };
  const mapFile = env.EVENLANE_MEMBER_NODE_MAP_FILE;
  return new LiveFiberPort({
    payer: { url: need("EVENLANE_PAYER_RPC_URL"), biscuit: env.EVENLANE_PAYER_BISCUIT || undefined },
    payee: { url: need("EVENLANE_PAYEE_RPC_URL"), biscuit: env.EVENLANE_PAYEE_BISCUIT || undefined },
    memberRoles: () => {
      const m = parseMemberNodeMap(env.EVENLANE_MEMBER_NODE_MAP);
      if (mapFile && existsSync(mapFile)) for (const [k, v] of parseMemberNodeMap(readFileSync(mapFile, "utf8"))) m.set(k, v);
      return m;
    },
  });
}
