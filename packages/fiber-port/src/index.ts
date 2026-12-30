// The only Fiber boundary. See docs/SPEC.md §9–§11.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { ulid } from "ulid";
import type { Asset } from "@evenlane/shared";
import { minorToHex, hexToMinor } from "@evenlane/ledger";

export type FiberPayResult = {
  paymentHash: string;
  status: "pending" | "succeeded" | "failed";
  feeMinor: string | null;
  error: string | null;
  /**
   * The payment secret the payer's node learned when the payment completed (get_payment's
   * payment_preimage). sha256(preimage) = payment hash. The payee's node generates it, so it can only
   * be known by paying (or by whoever runs the payee's node).
   */
  preimage?: string | null;
};

/** What a Fiber invoice says, from parse_invoice. */
export type ParsedInvoice = {
  amountMinor: string | null;
  currency: string | null;
  paymentHash: string;
  /** Node that signed the invoice and will be paid (compressed secp256k1 hex, no 0x). */
  payeePubkey: string | null;
  /** When the invoice stops being payable (ISO), if it says. */
  expiresAt: string | null;
  /** The token the invoice is for; null for CKB. */
  udtScript: UdtScript | null;
};

export type UdtScript = { codeHash: string; hashType: "type" | "data" | "data1" | "data2"; args: string };

/** Two token scripts are the same token (null = CKB). */
export function sameScript(a: { codeHash: string; hashType: string; args: string } | null | undefined, b: { codeHash: string; hashType: string; args: string } | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.codeHash.toLowerCase() === b.codeHash.toLowerCase() && a.hashType === b.hashType && a.args.toLowerCase() === b.args.toLowerCase();
}

/** A script as the node's RPC takes it. */
export function toRpcScript(s: { codeHash: string; hashType: string; args: string }) {
  return { code_hash: s.codeHash, hash_type: s.hashType, args: s.args };
}

/** The token a channel (from list_channels) holds; null for CKB. */
function channelUdt(c: any): UdtScript | null {
  const s = c?.funding_udt_type_script;
  if (!s || typeof s !== "object" || typeof s.code_hash !== "string") return null;
  return { codeHash: s.code_hash, hashType: s.hash_type, args: s.args ?? "0x" };
}

/** Decode a molecule-serialized CKB Script (as in an invoice's udt_script attribute). Null if malformed. */
export function decodeMoleculeScript(hex: string): UdtScript | null {
  const b = Buffer.from(hex.replace(/^0x/, ""), "hex");
  if (b.length < 16) return null;
  const total = b.readUInt32LE(0);
  if (total !== b.length) return null;
  const [o0, o1, o2] = [b.readUInt32LE(4), b.readUInt32LE(8), b.readUInt32LE(12)];
  if (o0 !== 16 || o1 - o0 !== 32 || o2 - o1 !== 1 || o2 + 4 > total) return null;
  const hashTypes: Record<number, UdtScript["hashType"]> = { 0: "data", 1: "type", 2: "data1", 4: "data2" };
  const hashType = hashTypes[b[o1]];
  const argsLen = b.readUInt32LE(o2);
  if (!hashType || o2 + 4 + argsLen !== total) return null;
  return { codeHash: "0x" + b.subarray(o0, o1).toString("hex"), hashType, args: "0x" + b.subarray(o2 + 4).toString("hex") };
}

/** sha256 of a 0x-hex secret, as 0x-hex. */
export function hashPreimage(preimage: string): string {
  return "0x" + createHash("sha256").update(Buffer.from(preimage.replace(/^0x/, ""), "hex")).digest("hex");
}
export const PREIMAGE_RE = /^0x[0-9a-f]{64}$/;

/** Invoice attributes come as a list of single-key objects, e.g. [{"payee_public_key": "02.."}]. */
function invoiceAttr(inv: any, key: string): any {
  for (const a of inv?.data?.attrs ?? []) if (a && typeof a === "object" && key in a) return a[key];
  return undefined;
}
function toParsed(inv: any): ParsedInvoice {
  const hash = String(inv?.data?.payment_hash ?? "").toLowerCase();
  const ts = inv?.data?.timestamp != null ? Number(BigInt(inv.data.timestamp)) : null; // ms since epoch
  const exp = invoiceAttr(inv, "expiry_time");
  const expSecs = exp == null ? null : typeof exp === "object" ? Number(exp.secs ?? NaN) : Number(BigInt(exp));
  return {
    amountMinor: inv?.amount != null ? hexToMinor(String(inv.amount)) : null,
    currency: inv?.currency ?? null,
    paymentHash: hash,
    payeePubkey: (invoiceAttr(inv, "payee_public_key") ?? null)?.toString().toLowerCase().replace(/^0x/, "") ?? null,
    expiresAt: ts != null && expSecs != null && Number.isFinite(expSecs) ? new Date(ts + expSecs * 1000).toISOString() : null,
    udtScript: invoiceAttr(inv, "udt_script") ? decodeMoleculeScript(String(invoiceAttr(inv, "udt_script"))) : null,
  };
}

/** Safe, user-facing text per error code. Never contains node URLs or raw node output. */
const PUBLIC_MESSAGES: Record<string, string> = {
  MEMBER_NODE_UNBOUND: "This person has no Fiber node connected to Evenlane yet.",
  SAME_NODE: "In this demo every payment goes between the tab's organizer and a guest, over the two demo Fiber nodes. A guest can't pay another guest yet.",
  CHANNEL_NOT_READY: "There is no open Fiber channel between your node and theirs yet.",
  INSUFFICIENT_BALANCE: "The sending Fiber node doesn't have enough balance in its channel for this payment right now. Nothing was sent.",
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
  BAD_INVOICE: "That isn't a Fiber invoice this hub can read.",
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
  mode: "live";
  /** Throws FiberError (notSent) MEMBER_NODE_UNBOUND / CHANNEL_NOT_READY / INSUFFICIENT_BALANCE / PAYMENT_TOO_LARGE. */
  checkRoute(input: { debtorMemberId: string; creditorMemberId: string; amountMinor: string; asset?: Asset }): Promise<void>;
  createInvoice(input: { creditorMemberId: string; amountMinor: string; memo: string; asset: Asset }): Promise<{ invoiceAddress: string; paymentHash: string; payeePubkey?: string | null }>;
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
  /** Decode an invoice without paying it (stateless parse_invoice). Throws FiberError BAD_INVOICE. */
  parseInvoice?(invoiceAddress: string): Promise<ParsedInvoice>;
  /** What the hub's own nodes report about themselves and their channels (operator evidence). */
  report?(): Promise<NodeReport[]>;
  /** Operator step: open a token channel between the hub's nodes (see LiveFiberPort). */
  openTokenChannel?(input: { script: UdtScript; fundingMinor: string }): Promise<{ action: "opening" | "exists"; channelId: string; state?: string }>;
}

export type ChannelReport = {
  channelId: string;
  peerPubkey: string | null;
  state: string;
  localMinor: string;
  remoteMinor: string;
  /** Funding transaction on CKB (the first 32 bytes of channel_outpoint). */
  fundingTxHash: string | null;
  createdAt: string | null;
  /** The token the channel holds; null for CKB. */
  udtScript?: UdtScript | null;
};
export type NodeReport = { role: "payer" | "payee"; pubkey: string; version: string | null; chainHash: string | null; channels: ChannelReport[] };

const stateName = (st: unknown): string =>
  typeof st === "string" ? st : st && typeof st === "object" && "state_name" in st ? String((st as any).state_name) : "unknown";
const hexTime = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^0x[0-9a-f]+$/i.test(v)) return null;
  const n = Number(BigInt(v));
  const ms = n > 1e14 ? n / 1000 : n; // fnn reports milliseconds; tolerate microseconds
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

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

/**
 * fnn v0.10.1 answers get_payment for an unknown hash with "...Payment session not found...".
 * This text match is pinned to v0.10.1 (the Dockerfile ships exactly that binary); re-check it on any upgrade.
 */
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

export type RebalanceResult = {
  action: "none" | "moved" | "failed" | "pending";
  reason?: string;
  /** Which node was topped up: the payer node (guests pay from it) or the payee node (the organizer pays from it). */
  direction?: "toPayer" | "toPayee";
  amountMinor?: string;
  paymentHash?: string;
  /** Balances before the run, from the payer node's side. */
  payerMinor?: string;
  payeeMinor?: string;
};

export type LiveConfig = {
  payer: NodeConf;
  payee: NodeConf;
  /** memberId -> role. Re-read on each call so the demo can bind members without a restart. */
  memberRoles: () => Map<string, "payer" | "payee">;
  /** Fallback for members not in the map (the public demo binds by rule, e.g. organizer = payee). */
  autoRole?: (memberId: string) => "payer" | "payee" | undefined | Promise<"payer" | "payee" | undefined>;
  /** Largest single payment this hub will send, in minor units. */
  maxPaymentMinor?: bigint;
  /**
   * A token for the paying node that may also open channels (write("channels")). The hub's usual
   * token can't; an operator sets this only while opening a token channel.
   */
  payerChannelBiscuit?: string;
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

  /** Largest single payment this hub sends. */
  get maxPaymentMinor(): bigint {
    return this.cfg.maxPaymentMinor ?? DEFAULT_MAX_PAYMENT_MINOR;
  }

  private async nodeFor(memberId: string): Promise<{ role: "payer" | "payee"; node: NodeConf }> {
    const role = this.cfg.memberRoles().get(memberId) ?? (await this.cfg.autoRole?.(memberId));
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
    const { role } = await this.nodeFor(debtorMemberId);
    return `${role}:${await this.pubkey(role)}`;
  }

  async pubkey(role: "payer" | "payee"): Promise<string> {
    const cached = this.pubkeys.get(role);
    if (cached) return cached;
    const info = await rpc<any>(role === "payer" ? this.cfg.payer : this.cfg.payee, "node_info", undefined, 10_000);
    this.pubkeys.set(role, info.pubkey);
    return info.pubkey;
  }

  async report(): Promise<NodeReport[]> {
    const out: NodeReport[] = [];
    for (const role of ["payer", "payee"] as const) {
      const node = role === "payer" ? this.cfg.payer : this.cfg.payee;
      const info = await rpc<any>(node, "node_info", undefined, 10_000);
      const list = await rpc<any>(node, "list_channels", {}, 10_000);
      out.push({
        role,
        pubkey: String(info?.pubkey ?? ""),
        version: info?.version ?? null,
        chainHash: info?.chain_hash ?? null,
        channels: (list?.channels ?? []).map((c: any) => ({
          channelId: String(c.channel_id ?? ""),
          peerPubkey: c.pubkey ?? c.peer_pubkey ?? null,
          state: stateName(c.state),
          localMinor: BigInt(c.local_balance ?? "0x0").toString(),
          remoteMinor: BigInt(c.remote_balance ?? "0x0").toString(),
          fundingTxHash: typeof c.channel_outpoint === "string" && c.channel_outpoint.length >= 66 ? c.channel_outpoint.slice(0, 66) : null,
          createdAt: hexTime(c.created_at),
          udtScript: channelUdt(c),
        })),
      });
    }
    return out;
  }

  async boot(): Promise<void> {
    for (const role of ["payer", "payee"] as const) {
      const info = await rpc<any>(role === "payer" ? this.cfg.payer : this.cfg.payee, "node_info");
      this.pubkeys.set(role, info.pubkey);
      this.log(`${role} node pubkey=${info.pubkey} version=${info.version} chain_hash=${info.chain_hash} channels=${info.channel_count}`);
    }
  }

  /**
   * Channel rebalancing. Guests always pay payer -> payee, so the payer side drains over time.
   * When the payer node's share of the channel falls below `lowPct` of capacity, the payee node
   * pays an invoice created by the payer node, moving funds back toward half. Both nodes belong to
   * the hub, so this is a transfer between its own nodes, not a member payment.
   */
  /**
   * Keep both sides of the hub's channel usable. Guests pay from the payer node to the payee node, and
   * the organizer pays guests the other way, so when either side falls below lowPct of the channel the
   * other side pays it back toward half (at most maxMoveMinor per run, keeping 1 CKB margin).
   */
  async rebalance(
    opts: {
      lowPct?: number;
      maxMoveMinor?: bigint;
      network?: "testnet" | "mainnet";
      /** Rebalance the channel in this token instead of the CKB channel; amounts are then in its units. */
      udt?: UdtScript | null;
      /** One whole unit of the currency (1 CKB = 10^8 shannons; a token: 10^decimals). Margin and least move. */
      unitMinor?: bigint;
    } = {},
  ): Promise<RebalanceResult> {
    const lowPct = BigInt(opts.lowPct ?? 40);
    const udt = opts.udt ?? null;
    const unit = opts.unitMinor ?? 100_000_000n;
    const maxMove = opts.maxMoveMinor ?? (udt ? null : 50_000_000_000n); // CKB: 500 CKB per run
    const payeeKey = await this.pubkey("payee");
    const payerKey = await this.pubkey("payer");
    const fromPayer = await rpc<any>(this.cfg.payer, "list_channels", { pubkey: payeeKey }, 10_000);
    // Only the channel in this currency: a token channel's balance is in token units, a CKB one's in shannons.
    const mine = (c: any) => isChannelReady(c.state) && sameScript(channelUdt(c), udt);
    const ch = (fromPayer?.channels ?? []).find(mine);
    if (!ch) return { action: "none", reason: "no ready channel" };
    const local = BigInt(ch.local_balance ?? "0x0");
    const remote = BigInt(ch.remote_balance ?? "0x0");
    const total = local + remote;
    const base = { payerMinor: local.toString(), payeeMinor: remote.toString() };
    if (total === 0n) return { action: "none", reason: "balanced", ...base };
    let direction: "toPayer" | "toPayee";
    if (local * 100n < total * lowPct) direction = "toPayer";
    else if (remote * 100n < total * lowPct) direction = "toPayee";
    else return { action: "none", reason: "balanced", ...base };
    // The sender's own view of what it can send (excludes its reserve and in-flight TLCs).
    const [sender, receiver, receiverKey] = direction === "toPayer" ? [this.cfg.payee, this.cfg.payer, payerKey] : [this.cfg.payer, this.cfg.payee, payeeKey];
    const fromSender = direction === "toPayer" ? await rpc<any>(sender, "list_channels", { pubkey: receiverKey }, 10_000) : fromPayer;
    const sch = (fromSender?.channels ?? []).find((c: any) => c.channel_id === ch.channel_id) ?? (fromSender?.channels ?? []).find(mine);
    const spendable = sch ? BigInt(sch.local_balance ?? "0x0") - BigInt(sch.offered_tlc_balance ?? "0x0") : 0n;
    let amount = total / 2n - (direction === "toPayer" ? local : remote);
    if (maxMove !== null && amount > maxMove) amount = maxMove;
    if (amount > spendable - unit) amount = spendable - unit; // keep one whole unit as margin
    if (amount < unit) return { action: "none", reason: "too little to move", direction, ...base };
    const invoice: Record<string, unknown> = {
      amount: minorToHex(amount.toString()),
      currency: opts.network === "mainnet" ? "Fibb" : "Fibt",
      description: "evenlane rebalance",
      expiry: INVOICE_EXPIRY_1H,
      hash_algorithm: "sha256",
      [this.expiryField]: FINAL_EXPIRY_DELTA_16H,
    };
    if (udt) invoice.udt_type_script = toRpcScript(udt);
    const inv = await rpc<any>(receiver, "new_invoice", invoice);
    const hash: string = inv?.invoice?.data?.payment_hash;
    const sent = await rpc<any>(sender, "send_payment", { invoice: inv.invoice_address, max_fee_amount: MAX_FEE_1CKB, timeout: SEND_TIMEOUT_120S }, 130_000);
    let status: string = sent?.status ?? "Created";
    for (let i = 0; i < 60 && status !== "Success" && status !== "Failed"; i++) {
      await new Promise((ok) => setTimeout(ok, 1000));
      status = (await rpc<any>(sender, "get_payment", { payment_hash: hash }, 10_000))?.status ?? status;
    }
    this.log(`rebalance moved ${amount}${udt ? ` of token ${udt.args.slice(0, 10)}…` : ""} ${direction === "toPayer" ? "payee->payer" : "payer->payee"}: ${status} ${hash}`);
    return { action: status === "Success" ? "moved" : status === "Failed" ? "failed" : "pending", direction, amountMinor: amount.toString(), paymentHash: hash, ...base };
  }

  /**
   * Operator step: open a channel in a token (stablecoin) from the paying node to the receiving node,
   * funded with `fundingMinor` of the token from the paying node's own token cells. Both nodes must list
   * the token on their udt_whitelist. Does nothing if such a channel is already open or opening.
   */
  async openTokenChannel(input: { script: UdtScript; fundingMinor: string }): Promise<{ action: "opening" | "exists"; channelId: string; state?: string }> {
    const peer = await this.pubkey("payee");
    const list = await rpc<any>(this.cfg.payer, "list_channels", { pubkey: peer, include_closed: false }, 10_000);
    const open = (list?.channels ?? []).find((c: any) => sameScript(channelUdt(c), input.script) && !/closed/i.test(stateName(c.state)));
    if (open) return { action: "exists", channelId: String(open.channel_id), state: stateName(open.state) };
    if (!this.cfg.payerChannelBiscuit && this.cfg.payer.biscuit) {
      throw new FiberError("NOT_ALLOWED", "Opening a channel needs EVENLANE_PAYER_CHANNEL_BISCUIT (a node token with write(\"channels\")) on the hub.", 403, { notSent: true });
    }
    const r = await rpc<any>(
      { url: this.cfg.payer.url, biscuit: this.cfg.payerChannelBiscuit ?? this.cfg.payer.biscuit },
      "open_channel",
      { pubkey: peer, funding_amount: minorToHex(input.fundingMinor), public: true, funding_udt_type_script: toRpcScript(input.script) },
      60_000,
    );
    const id = String(r?.temporary_channel_id ?? "");
    if (!id) throw new FiberError("NODE_BAD_RESPONSE", "open_channel returned no channel id.");
    this.log(`open_channel in token ${input.script.args.slice(0, 10)}… funding ${input.fundingMinor}: ${id}`);
    return { action: "opening", channelId: id };
  }

  async checkRoute(input: { debtorMemberId: string; creditorMemberId: string; amountMinor: string; asset?: Asset }): Promise<void> {
    const amount = BigInt(input.amountMinor);
    const udt = input.asset?.kind === "udt" ? input.asset : null;
    // The hub's CKB cap is in shannons; a token tab's cap is set per token and checked by the hub.
    const cap = this.maxPaymentMinor;
    if (!udt && amount > cap) throw new FiberError("PAYMENT_TOO_LARGE", `Payment ${amount} is above the hub cap ${cap}.`, 422, { notSent: true });
    const debtor = await this.nodeFor(input.debtorMemberId);
    const creditor = await this.nodeFor(input.creditorMemberId);
    if (debtor.role === creditor.role) throw new FiberError("SAME_NODE", "Debtor and creditor are bound to the same node.", 409, { notSent: true });
    const peer = await this.pubkey(creditor.role);
    // Short timeout: this runs while the person waits for the Pay button to answer.
    const res = await rpc<any>(debtor.node, "list_channels", { pubkey: peer }, 10_000);
    // Only channels that hold this tab's asset can carry its payments (CKB channels have no token).
    const ready = (res?.channels ?? []).filter((c: any) => isChannelReady(c.state) && sameScript(channelUdt(c), udt?.script ?? null));
    if (!ready.length) {
      throw new FiberError("CHANNEL_NOT_READY", udt ? `No ready ${udt.name} channel between these two nodes yet.` : "No ready Fiber channel between these two nodes yet.", 409, { notSent: true });
    }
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
    const { node } = await this.nodeFor(input.creditorMemberId);
    // The payee's node generates the payment secret itself (no payment_preimage sent), so the hub
    // never chooses it. Every failure in here happens before any payment exists: always notSent.
    const base: Record<string, unknown> = {
      amount: minorToHex(input.amountMinor),
      currency: currencyFor(input.asset),
      description: input.memo.slice(0, 200),
      expiry: INVOICE_EXPIRY_1H,
      hash_algorithm: "sha256",
    };
    // A token invoice names the token's type script; the payer's node can only pay it over a channel
    // that holds that token.
    if (input.asset.kind === "udt") base.udt_type_script = toRpcScript(input.asset.script);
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
    const nodeHash: string | undefined = res?.invoice?.data?.payment_hash;
    if (!nodeHash) throw new FiberError("INVOICE_FAILED", "new_invoice returned no payment_hash.", 502, { notSent: true });
    const payeePubkey = toParsed(res.invoice).payeePubkey;
    return { invoiceAddress: res.invoice_address as string, paymentHash: nodeHash.toLowerCase(), payeePubkey };
  }

  async payInvoice(input: { debtorMemberId: string; invoiceAddress: string; amountMinor: string; asset: Asset; payerNode?: string | null }): Promise<FiberPayResult> {
    const { node } = input.payerNode ? this.nodeByRef(input.payerNode) : await this.nodeFor(input.debtorMemberId);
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
    if (!sameScript(toParsed(inv).udtScript, input.asset.kind === "udt" ? input.asset.script : null)) {
      throw new FiberError("ASSET_MISMATCH", "The invoice is for a different token than this tab.", 422, { notSent: true });
    }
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
    const node = ref ? ref.node : (await this.nodeFor(input.debtorMemberId)).node;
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

  async parseInvoice(invoiceAddress: string): Promise<ParsedInvoice> {
    let res: any;
    try {
      res = await rpc<any>(this.cfg.payer, "parse_invoice", { invoice: invoiceAddress }, 10_000);
    } catch (e) {
      if (e instanceof FiberError && e.code === "NODE_RPC_ERROR") throw new FiberError("BAD_INVOICE", e.message, 422, { notSent: true });
      throw e;
    }
    const p = toParsed(res?.invoice);
    if (!p.paymentHash) throw new FiberError("BAD_INVOICE", "Invoice has no payment hash.", 422, { notSent: true });
    return p;
  }

  private toResult(res: any, fallbackHash?: string): FiberPayResult {
    const status = mapPaymentStatus(res?.status);
    const pre = typeof res?.payment_preimage === "string" ? res.payment_preimage.toLowerCase() : null;
    const fee = res?.fee != null ? (String(res.fee).startsWith("0x") ? hexToMinor(String(res.fee)) : String(res.fee)) : null;
    return {
      paymentHash: String(res?.payment_hash ?? fallbackHash ?? "").toLowerCase(),
      status,
      feeMinor: fee,
      error: status === "failed" ? sanitizeNodeText(res?.failed_error ?? "PAYMENT_FAILED") || "PAYMENT_FAILED" : null,
      preimage: status === "succeeded" && pre && PREIMAGE_RE.test(pre) ? pre : null,
    };
  }
}

export function fiberPortFromEnv(env = process.env, opts: { autoRole?: LiveConfig["autoRole"] } = {}): FiberPort {
  // Evenlane always settles over real Fiber nodes; there is no simulated mode.
  if (env.FIBER_MODE && env.FIBER_MODE.toLowerCase() !== "live") throw new Error(`FIBER_MODE=${env.FIBER_MODE} is not supported: Evenlane only runs against real Fiber nodes`);
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`Evenlane needs ${k} (the Fiber node RPC address)`);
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
  // Blank or "0" keep the default cap; a live hub always has one.
  const max = env.EVENLANE_MAX_PAYMENT_MINOR?.trim();
  if (max && !/^[0-9]+$/.test(max)) throw new Error("EVENLANE_MAX_PAYMENT_MINOR must be a whole number of shannons");
  return new LiveFiberPort({
    payer: { url: need("EVENLANE_PAYER_RPC_URL"), biscuit: env.EVENLANE_PAYER_BISCUIT || undefined },
    payee: { url: need("EVENLANE_PAYEE_RPC_URL"), biscuit: env.EVENLANE_PAYEE_BISCUIT || undefined },
    memberRoles: () => new Map([...fromEnv, ...fileMap()]),
    autoRole: opts.autoRole,
    maxPaymentMinor: max && BigInt(max) > 0n ? BigInt(max) : undefined,
    payerChannelBiscuit: env.EVENLANE_PAYER_CHANNEL_BISCUIT?.trim() || undefined,
  });
}
