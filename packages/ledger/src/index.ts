// The money rules. Pure functions, no I/O. See docs/SPEC.md §7 and §12.
import type { Obligation, Share } from "@evenlane/shared";

export class LedgerError extends Error {
  constructor(public code: string, message?: string) {
    super(message ?? code);
  }
}

// ---------- amounts (§12) ----------

export function parseMinor(minor: string): bigint {
  if (typeof minor !== "string" || !/^[0-9]+$/.test(minor)) throw new LedgerError("BAD_MINOR", "Amount must be a whole number of minor units.");
  return BigInt(minor);
}

export function minorToHex(minor: string): string {
  return "0x" + parseMinor(minor).toString(16);
}

export function hexToMinor(hex: string): string {
  if (typeof hex !== "string" || !/^0x[0-9a-fA-F]+$/.test(hex)) throw new LedgerError("BAD_HEX");
  return BigInt(hex).toString(10);
}

/** "1000000000" with 8 decimals -> "10.00000000". */
export function formatMinor(minor: string, decimals = 8): string {
  const v = parseMinor(minor).toString().padStart(decimals + 1, "0");
  if (decimals === 0) return v;
  return `${v.slice(0, -decimals)}.${v.slice(-decimals)}`;
}

/** "10" / "10.5" / "0.00000001" -> minor units string. String arithmetic only. */
export function parseDisplayAmount(input: string, decimals = 8): string {
  const s = input.trim();
  const m = /^([0-9]+)(?:\.([0-9]*))?$/.exec(s) ?? /^()\.([0-9]+)$/.exec(s);
  if (!m) throw new LedgerError("BAD_AMOUNT", "Enter an amount like 10 or 3.5.");
  const whole = m[1] || "0";
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new LedgerError("BAD_AMOUNT", `At most ${decimals} decimal places.`);
  return BigInt(whole + frac.padEnd(decimals, "0")).toString();
}

// ---------- splits (§7.1, §7.5) ----------

/** Byte-order sort. Ids are ASCII ulids, so default sort equals byte order. */
function sortIds(ids: string[]): string[] {
  return [...new Set(ids)].sort();
}

export function splitEqual(total: bigint, memberIds: string[]): Map<string, bigint> {
  if (memberIds.length === 0) throw new LedgerError("NO_MEMBERS");
  if (total < 0n) throw new LedgerError("NEGATIVE_TOTAL");
  const ids = sortIds(memberIds);
  const n = BigInt(ids.length);
  const base = total / n;
  let rem = total % n;
  const out = new Map<string, bigint>();
  for (const id of ids) {
    const share = base + (rem > 0n ? 1n : 0n);
    if (rem > 0n) rem -= 1n;
    out.set(id, share);
  }
  let sum = 0n;
  for (const v of out.values()) sum += v;
  if (sum !== total) throw new LedgerError("SPLIT_INVARIANT");
  return out;
}

export function splitExact(total: bigint, shares: Share[], tripMemberIds: string[], payerId: string): Map<string, bigint> {
  const members = new Set(tripMemberIds);
  const out = new Map<string, bigint>();
  let sum = 0n;
  for (const s of shares) {
    if (!members.has(s.memberId)) throw new LedgerError("NOT_A_MEMBER", `Member ${s.memberId} is not in this trip.`);
    if (out.has(s.memberId)) throw new LedgerError("DUPLICATE_SHARE", `Member ${s.memberId} appears twice.`);
    const v = parseMinor(s.amountMinor);
    out.set(s.memberId, v);
    sum += v;
  }
  if (!out.has(payerId)) throw new LedgerError("PAYER_NOT_IN_SHARES", "The payer must be in the share list (their share may be 0).");
  if (sum !== total) throw new LedgerError("SHARES_DO_NOT_SUM", "Shares must add up to the receipt total.");
  return out;
}

/**
 * Turn shares into obligations toward the payer. The payer's own share is dropped;
 * zero shares issue nothing. Ordered by debtor id so output is deterministic.
 */
export function issueObligations(args: {
  tripId: string;
  receiptId: string;
  payerId: string;
  shares: Map<string, bigint>;
  createdAt: string;
  newId: () => string;
}): Obligation[] {
  const out: Obligation[] = [];
  for (const debtor of sortIds([...args.shares.keys()])) {
    const amount = args.shares.get(debtor)!;
    if (debtor === args.payerId || amount === 0n) continue;
    out.push({
      id: args.newId(),
      tripId: args.tripId,
      receiptId: args.receiptId,
      fromMemberId: debtor,
      toMemberId: args.payerId,
      amountMinor: amount.toString(),
      settledMinor: "0",
      status: "open",
      createdAt: args.createdAt,
    });
  }
  return out;
}

/**
 * Route every debt between two members who are not the hub through the hub member (the organizer of
 * a tab paid through the hub's nodes, where guests share one node and cannot pay each other).
 * "Cho owes Bao 2" becomes "Cho owes Ada 2" and "Ada owes Bao 2". Obligations of one receipt that end
 * up with the same debtor and creditor are merged, so a guest's receipt shared by three guests issues
 * one debt from the organizer to that guest. Every member's balance is unchanged.
 */
export function routeThroughHub(obligations: Obligation[], hubId: string, newId: () => string): Obligation[] {
  const merged = new Map<string, Obligation>();
  const add = (from: string, to: string, amount: bigint, like: Obligation, keepId: boolean) => {
    if (from === to || amount === 0n) return;
    const key = `${like.receiptId}\u0000${from}\u0000${to}`;
    const have = merged.get(key);
    if (have) {
      have.amountMinor = (parseMinor(have.amountMinor) + amount).toString();
      return;
    }
    merged.set(key, { ...like, id: keepId ? like.id : newId(), fromMemberId: from, toMemberId: to, amountMinor: amount.toString(), settledMinor: "0", status: "open" });
  };
  for (const o of obligations) {
    const amount = parseMinor(o.amountMinor);
    if (o.fromMemberId === hubId || o.toMemberId === hubId) add(o.fromMemberId, o.toMemberId, amount, o, true);
    else {
      add(o.fromMemberId, hubId, amount, o, false);
      add(hubId, o.toMemberId, amount, o, false);
    }
  }
  return [...merged.values()];
}

// ---------- netting (§7.3) ----------

export type NetEdge = { debtorId: string; creditorId: string; amountMinor: bigint; obligationIds: string[] };

export function remaining(o: Pick<Obligation, "amountMinor" | "settledMinor">): bigint {
  return parseMinor(o.amountMinor) - parseMinor(o.settledMinor);
}

function byAge(a: Obligation, b: Obligation): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Pairwise netting. A view only: never mutates or deletes obligations. */
export function netEdges(obligations: Obligation[]): NetEdge[] {
  const dir = new Map<string, Obligation[]>(); // "from\u0000to" -> open obligations
  for (const o of obligations) {
    if (o.status !== "open" || remaining(o) <= 0n) continue;
    const k = `${o.fromMemberId}\u0000${o.toMemberId}`;
    (dir.get(k) ?? dir.set(k, []).get(k)!).push(o);
  }
  const sumOf = (list: Obligation[] | undefined) => (list ?? []).reduce((s, o) => s + remaining(o), 0n);
  const pairs = new Set<string>();
  for (const k of dir.keys()) {
    const [a, b] = k.split("\u0000");
    pairs.add(a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
  }
  const edges: NetEdge[] = [];
  for (const p of [...pairs].sort()) {
    const [a, b] = p.split("\u0000");
    const ab = dir.get(`${a}\u0000${b}`);
    const ba = dir.get(`${b}\u0000${a}`);
    const diff = sumOf(ab) - sumOf(ba);
    if (diff === 0n) continue;
    const [debtorId, creditorId, list, amount] = diff > 0n ? [a, b, ab!, diff] : [b, a, ba!, -diff];
    const ids: string[] = [];
    let covered = 0n;
    for (const o of [...list].sort(byAge)) {
      if (covered >= amount) break;
      ids.push(o.id);
      covered += remaining(o);
    }
    edges.push({ debtorId, creditorId, amountMinor: amount, obligationIds: ids });
  }
  return edges;
}

// ---------- offsets ----------

export type Offset = { obligationId: string; amountMinor: string };

/**
 * Cancel debts that run both ways between two people, so what is left to pay equals the
 * netted view. For each pair with open debt in both directions, min(a->b, b->a) is applied
 * to each side, oldest obligation first. No money moves; this is bookkeeping.
 * Obligations in `locked` (a payment is in flight for them) are left alone.
 */
export function computeOffsets(obligations: Obligation[], locked: Set<string> = new Set()): Offset[] {
  const dir = new Map<string, Obligation[]>();
  for (const o of obligations) {
    if (o.status !== "open" || locked.has(o.id) || remaining(o) <= 0n) continue;
    const k = `${o.fromMemberId}\u0000${o.toMemberId}`;
    (dir.get(k) ?? dir.set(k, []).get(k)!).push(o);
  }
  const out: Offset[] = [];
  const take = (list: Obligation[], amount: bigint) => {
    let left = amount;
    for (const o of [...list].sort(byAge)) {
      if (left === 0n) break;
      const x = remaining(o) < left ? remaining(o) : left;
      out.push({ obligationId: o.id, amountMinor: x.toString() });
      left -= x;
    }
  };
  const seen = new Set<string>();
  for (const k of [...dir.keys()].sort()) {
    const [a, b] = k.split("\u0000");
    const pair = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    if (seen.has(pair)) continue;
    seen.add(pair);
    const ab = dir.get(`${a}\u0000${b}`) ?? [];
    const ba = dir.get(`${b}\u0000${a}`) ?? [];
    if (!ab.length || !ba.length) continue;
    const sum = (l: Obligation[]) => l.reduce((s, o) => s + remaining(o), 0n);
    const x = sum(ab) < sum(ba) ? sum(ab) : sum(ba);
    if (x === 0n) continue;
    take(ab, x);
    take(ba, x);
  }
  return out;
}

/** Apply a bookkeeping offset to one obligation. */
export function applyOffset(o: Obligation, amountMinor: string): Obligation {
  const amt = parseMinor(amountMinor);
  if (amt <= 0n || amt > remaining(o)) throw new LedgerError("BAD_OFFSET");
  const settled = parseMinor(o.settledMinor) + amt;
  const offset = parseMinor(o.offsetMinor ?? "0") + amt;
  return { ...o, settledMinor: settled.toString(), offsetMinor: offset.toString(), status: settled === parseMinor(o.amountMinor) ? "paid" : "open" };
}

// ---------- settlement (§7.4) ----------

/** Apply a successful payment of `amount` to an obligation: all of what is left, or part of it. */
export function settle(o: Obligation, amountMinor: string): Obligation {
  const amt = parseMinor(amountMinor);
  const rem = remaining(o);
  if (o.status === "paid" || rem === 0n) throw new LedgerError("ALREADY_PAID");
  if (amt === 0n) throw new LedgerError("AMOUNT_MISMATCH", "A payment must be more than zero.");
  if (amt > rem) throw new LedgerError("AMOUNT_MISMATCH", "A payment cannot be more than what is left on the share.");
  const settled = parseMinor(o.settledMinor) + amt;
  return { ...o, settledMinor: settled.toString(), status: settled === parseMinor(o.amountMinor) ? "paid" : "open" };
}
