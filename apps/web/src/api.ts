import type { Asset, AssetOption, Obligation, Payment, PublicMember, Receipt, Settlement, Trip, TripView } from "@evenlane/shared";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body?: any) {
    super(message);
  }
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  token?: string | null,
  opts: { timeoutMs?: number; etag?: string } = {},
): Promise<{ status: number; data: T; etag: string | null }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  if (opts.etag) headers["if-none-match"] = opts.etag;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
  } catch (e) {
    if ((e as Error)?.name === "TimeoutError") throw new ApiError(0, "TIMEOUT", "Evenlane took too long to answer. Check your connection and try again.");
    throw new ApiError(0, "NETWORK", "Can't reach Evenlane. Check your connection and try again.");
  }
  if (res.status === 304) return { status: 304, data: null as T, etag: opts.etag ?? null };
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 202) throw new ApiError(res.status, data.error ?? "ERROR", data.message ?? `Request failed (${res.status}).`, data);
  return { status: res.status, data: data as T, etag: res.headers.get("etag") };
}

/** Where the hub lives. Empty = same origin; the Netlify build points it at the Railway hub. */
const API_BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/$/, "");

// ---- session tokens: one per trip, kept on this device only ----
const TOKEN_KEY = (tripId: string) => `evenlane.token.${tripId}`;
const TRIPS_KEY = "evenlane.trips";
export const getToken = (tripId: string) => localStorage.getItem(TOKEN_KEY(tripId));
export type SavedTrip = { id: string; name: string; me: string };
export function savedTrips(): SavedTrip[] {
  try {
    return JSON.parse(localStorage.getItem(TRIPS_KEY) ?? "[]");
  } catch {
    return [];
  }
}
function remember(trip: Trip, member: PublicMember, token: string) {
  localStorage.setItem(TOKEN_KEY(trip.id), token);
  const list = savedTrips().filter((t) => t.id !== trip.id);
  list.unshift({ id: trip.id, name: trip.name, me: member.displayName });
  localStorage.setItem(TRIPS_KEY, JSON.stringify(list.slice(0, 20)));
}
/** Drop a tab from this device (after leaving it, or when its token no longer works). */
export function forget(tripId: string) {
  localStorage.removeItem(TOKEN_KEY(tripId));
  localStorage.setItem(TRIPS_KEY, JSON.stringify(savedTrips().filter((t) => t.id !== tripId)));
}

type Joined = { trip: Trip; member: PublicMember; token: string };
export type NetworkStats = { tabs: number; people: number; receipts: number; payments: number; settledMinor: string; recent: { paymentHash: string | null; amountMinor: string; feeMinor: string | null; at: string; proofBy?: "payer" | "payee" | null; unit?: string }[] };
export type PaymentProof = { paymentHash: string; preimage: string | null; payeePubkey: string | null; amountMinor: string; feeMinor: string | null; settledAt: string | null; network: string; custody: "hub" | "member"; proofBy?: "payer" | "payee" | null; asset?: Asset | null };
export type JoinPreview = { tripId: string; tripName: string; settlement?: Settlement; asset?: Asset; members: string[] };
/** Where a browser wallet connects and reads the chain, from the hub's /api/health. */
export type WalletInfo = { peerAddr: string; peerPubkey: string; ckbRpcUrl: string; minChannelMinor: string; faucet: boolean };

/** CKB, or a token the hub offers, by name. */
export type AssetChoice = { kind: "ckb" } | { kind: "udt"; name: string };

// Conditional loads: the hub answers 304 when the tab has not changed since the last load.
const lastView = new Map<string, { etag: string; view: TripView }>();

export const api = {
  health: () => call<{ ok: boolean; fiberMode: "live"; network: string; settlement?: "organizer" | "any"; hubTabs?: boolean; assets?: AssetOption[]; wallet?: WalletInfo | null }>("GET", "/health").then((r) => r.data),
  /** Testnet CKB for a browser wallet's address, claimed by the hub (the faucet takes no browser calls). */
  faucet: (address: string) => call<{ claimed: boolean }>("POST", "/wallet/faucet", { address }).then((r) => r.data),
  stats: () => call<NetworkStats>("GET", "/stats").then((r) => r.data),
  proof: (hash: string) => call<PaymentProof>("GET", `/proof/${encodeURIComponent(hash)}`).then((r) => r.data),
  async createTrip(name: string, displayName: string, settlement: Settlement = "hub", fiberPubkey?: string, asset: AssetChoice = { kind: "ckb" }) {
    const body = asset.kind === "udt" ? { kind: "udt", name: asset.name } : { kind: "ckb", network: "testnet" };
    const { data } = await call<Joined>("POST", "/trips", { name, displayName, asset: body, settlement, ...(fiberPubkey ? { fiberPubkey } : {}) });
    remember(data.trip, data.member, data.token);
    return data;
  },
  async joinTrip(joinCode: string, displayName: string, fiberPubkey?: string) {
    const { data } = await call<Joined>("POST", "/trips/join", { joinCode, displayName, ...(fiberPubkey ? { fiberPubkey } : {}) });
    remember(data.trip, data.member, data.token);
    return data;
  },
  joinPreview: (code: string) => call<JoinPreview>("GET", `/join/${encodeURIComponent(code)}`).then((r) => r.data),
  async trip(tripId: string): Promise<TripView> {
    const prev = lastView.get(tripId);
    const r = await call<TripView>("GET", `/trips/${tripId}`, undefined, getToken(tripId), { etag: prev?.etag });
    if (r.status === 304 && prev) return prev.view;
    if (r.etag) lastView.set(tripId, { etag: r.etag, view: r.data });
    return r.data;
  },
  addReceipt: (
    tripId: string,
    body: { totalMinor: string; memo: string; splitMode: "equal" | "exact"; shares?: { memberId: string; amountMinor: string }[]; participants?: string[] },
  ) => call<{ receipt: Receipt; obligations: Obligation[] }>("POST", `/trips/${tripId}/receipts`, body, getToken(tripId)).then((r) => r.data),
  /**
   * Answers within ~20 s of the route check; a 202 means the payment is still going and should be polled.
   * `expectedAmountMinor` is what was left when the person opened the share (the hub refuses if it
   * changed); `amountMinor` is how much of it to pay now (all of it when left out).
   */
  pay: (tripId: string, obligationId: string, expectedAmountMinor: string, amountMinor?: string) =>
    call<{ payment: Payment }>("POST", `/trips/${tripId}/obligations/${obligationId}/pay`, { expectedAmountMinor, ...(amountMinor ? { amountMinor } : {}) }, getToken(tripId), { timeoutMs: 60_000 }),
  payment: (tripId: string, paymentId: string) =>
    call<{ payment: Payment }>("GET", `/payments/${paymentId}`, undefined, getToken(tripId)).then((r) => r.data.payment),
  /** Connect (or, with null, disconnect) your own Fiber node. */
  setNode: (tripId: string, fiberPubkey: string | null) =>
    call<{ member: PublicMember }>("POST", `/trips/${tripId}/members/me/fiber-node`, { fiberPubkey }, getToken(tripId)).then((r) => r.data.member),
  /** Post an invoice your own node created for a share you're owed. */
  postInvoice: (tripId: string, obligationId: string, invoice: string) =>
    call<{ payment: Payment }>("POST", `/trips/${tripId}/obligations/${obligationId}/invoice`, { invoice }, getToken(tripId)).then((r) => r.data.payment),
  /** Hand in the payment secret of a node-to-node payment. */
  submitProof: (tripId: string, paymentId: string, preimage: string) =>
    call<{ payment: Payment }>("POST", `/trips/${tripId}/payments/${paymentId}/proof`, { preimage }, getToken(tripId)).then((r) => r.data.payment),
  cancelInvoice: (tripId: string, paymentId: string) =>
    call<{ payment: Payment }>("POST", `/trips/${tripId}/payments/${paymentId}/cancel`, {}, getToken(tripId)).then((r) => r.data.payment),
  async leave(tripId: string) {
    await call<{ ok: true }>("POST", `/trips/${tripId}/members/me/leave`, undefined, getToken(tripId));
    forget(tripId);
    lastView.delete(tripId);
  },
};
