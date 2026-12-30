import { z } from "zod";

/** Fiber amounts are u128 on the wire. */
export const U128_MAX = (1n << 128n) - 1n;
export const MinorSchema = z
  .string()
  .max(39, "BAD_MINOR")
  .regex(/^[0-9]+$/, "BAD_MINOR")
  .refine((v) => /^[0-9]+$/.test(v) && BigInt(v) <= U128_MAX, "BAD_MINOR");
export type Minor = string;

export const AssetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ckb"), displayDecimals: z.literal(8).default(8), network: z.enum(["testnet", "mainnet"]) }),
  z.object({
    kind: z.literal("udt"),
    displayDecimals: z.number().int().min(0).max(18),
    name: z.string().min(1).max(16),
    script: z.object({
      codeHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
      hashType: z.enum(["type", "data", "data1"]),
      args: z.string().regex(/^0x[0-9a-fA-F]*$/),
    }),
  }),
]);
export type Asset =
  | { kind: "ckb"; displayDecimals: 8; network: "testnet" | "mainnet" }
  | {
      kind: "udt";
      displayDecimals: number;
      name: string;
      script: { codeHash: string; hashType: "type" | "data" | "data1"; args: string };
    };

/**
 * How a tab's shares are paid.
 * "hub": the hub's own Fiber nodes send every payment (the custodial demo: one click, the hub holds the funds).
 * "own": every member pays and is paid on their own Fiber node; the hub only checks invoices and payment
 * secrets and never holds any money. Fixed when the tab is created. Older tabs have no field and are "hub".
 */
export type Settlement = "hub" | "own";
export type Trip = { id: string; name: string; asset: Asset; joinCode: string; createdAt: string; settlement?: Settlement; archivedAt?: string };
export const settlementOf = (t: Pick<Trip, "settlement">): Settlement => t.settlement ?? "hub";

export type Member = {
  id: string;
  tripId: string;
  displayName: string;
  fiberPubkey: string | null;
  tokenHash: string;
  joinedAt: string;
  /** Set when the member left the tab. They keep their name in history but drop out of new splits. */
  leftAt?: string;
};
/** What the API returns about a member: never the token hash. */
export type PublicMember = Omit<Member, "tokenHash">;

export type SplitMode = "equal" | "exact";
export type Share = { memberId: string; amountMinor: Minor };

export type Receipt = {
  id: string;
  tripId: string;
  paidByMemberId: string;
  totalMinor: Minor;
  memo: string;
  splitMode: SplitMode;
  shares?: Share[];
  /** Equal split: who shared the receipt (everyone in the tab when omitted). */
  participants?: string[];
  createdAt: string;
};

export type Obligation = {
  id: string;
  tripId: string;
  receiptId: string;
  fromMemberId: string;
  toMemberId: string;
  amountMinor: Minor;
  settledMinor: Minor;
  status: "open" | "paid";
  /** Part of settledMinor that was cancelled against a debt the other way (no money moved). */
  offsetMinor?: Minor;
  createdAt: string;
};

export type PaymentStatus = "pending" | "succeeded" | "failed";
export type Payment = {
  id: string;
  tripId: string;
  obligationId: string;
  amountMinor: Minor;
  invoiceAddress: string | null;
  paymentHash: string | null;
  status: PaymentStatus;
  feeMinor: Minor | null;
  error: string | null;
  /**
   * "live": the hub's own Fiber nodes send it (custodial demo).
   * "direct": the creditor's own node issued the invoice and the debtor pays it from their own node;
   * the hub only checks the invoice and the payment secret, and never touches the money.
   */
  mode: "live" | "direct";
  createdAt: string;
  /** Direct payments: when the creditor's invoice stops being payable. */
  expiresAt?: string | null;
  /** Direct payments: who handed in the payment secret. */
  proofBy?: "payer" | "payee";
  /** Node that sends this payment ("<role>:<pubkey>"). Absent on older payments. */
  payerNode?: string | null;
  /** Payment secret learned by the payer's node; sha256(preimage) = paymentHash. Proof the payment completed. */
  preimage?: string | null;
  /** Node that signed the invoice (the one paid), from the invoice itself. */
  payeePubkey?: string | null;
  /** When the node confirmed the payment (absent on older payments). */
  settledAt?: string;
  /** Set when the hub could not resolve the payment on its own for a long time. */
  needsOperator?: boolean;
};

/** `paying`: one share with a payment in flight, shown on its own because it cannot be netted until it resolves. */
export type NetEdgeView = { debtorId: string; creditorId: string; amountMinor: Minor; obligationIds: string[]; paying?: boolean };

/** Spending limits that apply to this tab right now (hub tabs only), in minor units; null = no limit. */
export type PayLimits = { maxPaymentMinor: Minor | null; tabLeftTodayMinor: Minor | null; hubLeftTodayMinor: Minor | null };

export type TripView = {
  trip: Trip;
  limits?: PayLimits;
  me: PublicMember;
  members: PublicMember[];
  receipts: Receipt[];
  obligations: Obligation[];
  nets: NetEdgeView[];
  payments: Payment[];
};

export type LedgerEvent =
  | { type: "TripCreated"; trip: Trip }
  | { type: "MemberJoined"; member: Member }
  | { type: "MemberPubkeySet"; memberId: string; fiberPubkey: string | null }
  | { type: "ReceiptAdded"; receipt: Receipt }
  | { type: "ObligationsIssued"; receiptId: string; obligations: Obligation[] }
  | { type: "PaymentStarted"; payment: Payment }
  | { type: "PaymentInvoiced"; paymentId: string; invoiceAddress: string; paymentHash: string; payeePubkey?: string | null }
  | { type: "PaymentSettled"; paymentId: string; paymentHash: string; feeMinor: Minor | null; at?: string; preimage?: string | null; by?: "payer" | "payee" }
  | { type: "PaymentFailed"; paymentId: string; error: string }
  | { type: "PaymentFlagged"; paymentId: string }
  | { type: "ObligationsOffset"; offsets: { obligationId: string; amountMinor: Minor }[] }
  | { type: "MemberLeft"; memberId: string; at: string }
  | { type: "TripArchived"; tripId: string; at: string };

// ---- limits ----
export const MAX_MEMBERS = 50;
export const MAX_RECEIPTS = 500;

// ---- HTTP request bodies ----

const DisplayName = z.string().trim().min(1, "Enter your name.").max(40);
export const FiberPubkeySchema = z
  .string()
  .regex(/^[0-9a-fA-F]{66}$/, "A node key is the 66-character pubkey from node_info (it starts with 02 or 03), without 0x.");

export const CreateTripBody = z.object({
  name: z.string().trim().min(1, "Give the tab a name.").max(80),
  displayName: DisplayName,
  /** "own": everyone settles on their own Fiber node. Default "hub". */
  settlement: z.enum(["hub", "own"]).default("hub"),
  /** Own-node tabs: the creator's node public key (can be added later). */
  fiberPubkey: FiberPubkeySchema.optional(),
  /** CKB, or a token the hub offers (by name, as /api/health lists it). */
  asset: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("ckb"), network: z.literal("testnet") }),
      z.object({ kind: z.literal("udt"), name: z.string().trim().min(1).max(16) }),
    ])
    .default({ kind: "ckb", network: "testnet" }),
});

/**
 * A token the hub offers for tabs (a stablecoin such as RUSD on mainnet, or the testnet test dollar).
 * Set by the operator in EVENLANE_TOKENS; caps are in the token's base units.
 */
export const TokenConfigSchema = z.object({
  name: z.string().min(1).max(16),
  displayDecimals: z.number().int().min(0).max(18),
  /** Pegged to a currency, e.g. "USD": shown so people know the value holds still. */
  peg: z.string().min(1).max(8).optional(),
  script: z.object({
    codeHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    hashType: z.enum(["type", "data", "data1"]),
    args: z.string().regex(/^0x[0-9a-fA-F]*$/),
  }),
  maxPaymentMinor: z.string().regex(/^[0-9]+$/).optional(),
  dailyMinor: z.string().regex(/^[0-9]+$/).optional(),
  tabDailyMinor: z.string().regex(/^[0-9]+$/).optional(),
});
export type TokenConfig = z.infer<typeof TokenConfigSchema>;

/** What /api/health lists for the "pay in" choice when starting a tab. */
export type AssetOption = { kind: "ckb" | "udt"; name: string; displayDecimals: number; peg?: string };

export const JoinTripBody = z.object({
  joinCode: z.string().trim().min(4).max(32),
  displayName: DisplayName,
  fiberPubkey: FiberPubkeySchema.optional(),
});

export const AddReceiptBody = z.object({
  totalMinor: MinorSchema,
  memo: z.string().trim().min(1).max(120),
  splitMode: z.enum(["equal", "exact"]),
  shares: z.array(z.object({ memberId: z.string().min(1).max(40), amountMinor: MinorSchema })).max(MAX_MEMBERS).optional(),
  /** Equal split only: who shares this receipt. Defaults to everyone in the trip. */
  participants: z.array(z.string().min(1).max(40)).min(1).max(MAX_MEMBERS).optional(),
});

/** Connect (or, with null, disconnect) the member's own Fiber node. */
export const SetFiberNodeBody = z.object({ fiberPubkey: FiberPubkeySchema.nullable() });
/** A Fiber invoice the creditor's own node created for one share. */
export const DirectInvoiceBody = z.object({ invoice: z.string().trim().min(20).max(4000).regex(/^fib[a-z0-9]+$/i, "not a Fiber invoice") });
/** The payment secret (preimage) of a direct payment. */
export const PaymentProofBody = z.object({ preimage: z.string().trim().regex(/^0x[0-9a-fA-F]{64}$/, "preimage must be 0x and 64 hex chars") });

/**
 * expectedAmountMinor: what was left on the share when the person opened it; if it changed, nothing is sent.
 * amountMinor: how much to pay now (part of the share, or all of it). Defaults to everything left.
 */
export const PayBody = z.object({ expectedAmountMinor: MinorSchema, amountMinor: MinorSchema }).partial();

export type ApiError = { error: string; message: string };
