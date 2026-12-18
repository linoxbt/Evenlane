import type { Obligation, Payment, PublicMember, Receipt, Trip, TripView } from "@evenlane/shared";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body?: any) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown, token?: string | null): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "NETWORK", "Can't reach Evenlane. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 202) throw new ApiError(res.status, data.error ?? "ERROR", data.message ?? `Request failed (${res.status}).`, data);
  return { status: res.status, data: data as T };
}

// ---- session tokens: one per trip, kept on this device only ----
const TOKEN_KEY = (tripId: string) => `evenlane.token.${tripId}`;
const TRIPS_KEY = "evenlane.trips";
export const getToken = (tripId: string) => localStorage.getItem(TOKEN_KEY(tripId));
export type SavedTrip = { id: string; name: string; me: string };
export function savedTrips(): SavedTrip[] {
  try { return JSON.parse(localStorage.getItem(TRIPS_KEY) ?? "[]"); } catch { return []; }
}
function remember(trip: Trip, member: PublicMember, token: string) {
  localStorage.setItem(TOKEN_KEY(trip.id), token);
  const list = savedTrips().filter((t) => t.id !== trip.id);
  list.unshift({ id: trip.id, name: trip.name, me: member.displayName });
  localStorage.setItem(TRIPS_KEY, JSON.stringify(list.slice(0, 20)));
}

type Joined = { trip: Trip; member: PublicMember; token: string };

export const api = {
  health: () => call<{ ok: boolean; fiberMode: "mock" | "live"; liveProofHash: string | null }>("GET", "/health").then((r) => r.data),
  async createTrip(name: string, displayName: string) {
    const { data } = await call<Joined>("POST", "/trips", { name, displayName, asset: { kind: "ckb", network: "testnet" } });
    remember(data.trip, data.member, data.token);
    return data;
  },
  async joinTrip(joinCode: string, displayName: string) {
    const { data } = await call<Joined>("POST", "/trips/join", { joinCode, displayName });
    remember(data.trip, data.member, data.token);
    return data;
  },
  joinPreview: (code: string) => call<{ tripName: string; members: string[] }>("GET", `/join/${encodeURIComponent(code)}`).then((r) => r.data),
  trip: (tripId: string) => call<TripView>("GET", `/trips/${tripId}`, undefined, getToken(tripId)).then((r) => r.data),
  addReceipt: (tripId: string, body: { totalMinor: string; memo: string; splitMode: "equal" | "exact"; shares?: { memberId: string; amountMinor: string }[] }) =>
    call<{ receipt: Receipt; obligations: Obligation[] }>("POST", `/trips/${tripId}/receipts`, body, getToken(tripId)).then((r) => r.data),
  pay: (tripId: string, obligationId: string) =>
    call<{ payment: Payment }>("POST", `/trips/${tripId}/obligations/${obligationId}/pay`, undefined, getToken(tripId)),
  payment: (tripId: string, paymentId: string) =>
    call<{ payment: Payment }>("GET", `/payments/${paymentId}`, undefined, getToken(tripId)).then((r) => r.data.payment),
};
