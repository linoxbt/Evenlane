// HTTP API (docs/SPEC.md §13). All routes live under /api.
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ulid } from "ulid";
import { ZodError, type ZodType } from "zod";
import {
  AddReceiptBody, CreateTripBody, JoinTripBody, SetPubkeyBody,
  type Asset, type LedgerEvent, type Member, type Payment, type PublicMember, type Receipt, type Trip, type TripView,
} from "@evenlane/shared";
import { LedgerError, issueObligations, netEdges, parseMinor, remaining, splitEqual, splitExact } from "@evenlane/ledger";
import { FiberError, type FiberPort, type FiberPayResult } from "@evenlane/fiber-port";
import { Store } from "./store.ts";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export type AppOptions = {
  store: Store;
  port: FiberPort;
  liveProofHash?: string | null;
  webDist?: string | null;
  pollMs?: number;
  pollTimeoutMs?: number;
  logger?: boolean;
};

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function newJoinCode(): string {
  const bytes = randomBytes(10);
  let out = "";
  for (let i = 0; i < 10; i++) out += CROCKFORD[bytes[i] & 31];
  return out;
}
export function normalizeJoinCode(s: string): string {
  return s.trim().toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}
const publicMember = ({ tokenHash: _t, ...m }: Member): PublicMember => m;
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const LEDGER_STATUS: Record<string, number> = { ALREADY_PAID: 409, AMOUNT_MISMATCH: 422 };

export function buildApp(opts: AppOptions): FastifyInstance {
  const { store, port } = opts;
  const pollMs = opts.pollMs ?? 2000;
  const pollTimeoutMs = opts.pollTimeoutMs ?? 90_000;
  const app = Fastify({ logger: opts.logger ?? false });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof LedgerError) return reply.status(LEDGER_STATUS[err.code] ?? 400).send({ error: err.code, message: err.message });
    if (err instanceof FiberError) return reply.status(err.httpStatus).send({ error: err.code, message: err.message });
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      const code = issue?.message === "BAD_MINOR" ? "BAD_MINOR" : "BAD_REQUEST";
      return reply.status(400).send({ error: code, message: `${issue?.path.join(".") || "body"}: ${issue?.message}` });
    }
    if (err?.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: "BAD_REQUEST", message: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: "INTERNAL", message: "Something went wrong on the hub." });
  });

  const parse = <T>(schema: ZodType<T>, body: unknown): T => schema.parse(body ?? {});

  function authMember(req: FastifyRequest): Member {
    const h = req.headers.authorization ?? "";
    const m = /^Bearer\s+(\S+)$/.exec(h);
    if (!m) throw new HttpError(401, "UNAUTHORIZED", "Missing member token.");
    const member = store.memberByTokenHash(sha256(m[1]));
    if (!member) throw new HttpError(401, "UNAUTHORIZED", "Unknown member token. Rejoin with the trip link.");
    return member;
  }
  function authTrip(req: FastifyRequest, tripId: string): { member: Member; trip: Trip } {
    const member = authMember(req);
    if (member.tripId !== tripId) throw new HttpError(403, "FORBIDDEN", "You are not a member of this trip.");
    const trip = store.trip(tripId);
    if (!trip) throw new HttpError(404, "NOT_FOUND", "Trip not found.");
    return { member, trip };
  }

  function tripView(trip: Trip, me: Member): TripView {
    const obligations = store.obligations(trip.id);
    return {
      trip,
      me: publicMember(me),
      members: store.members(trip.id).map(publicMember),
      receipts: store.receipts(trip.id),
      obligations,
      nets: netEdges(obligations).map((e) => ({ ...e, amountMinor: e.amountMinor.toString() })),
      payments: store.payments(trip.id),
    };
  }

  function newMember(tripId: string, displayName: string, fiberPubkey: string | null) {
    const token = randomBytes(32).toString("base64url");
    const member: Member = { id: ulid(), tripId, displayName, fiberPubkey, tokenHash: sha256(token), joinedAt: now() };
    return { member, token };
  }

  // ---------- routes ----------

  app.get("/api/health", async () => ({ ok: true, fiberMode: port.mode, liveProofHash: opts.liveProofHash || null }));

  app.post("/api/trips", async (req, reply) => {
    const body = parse(CreateTripBody, req.body);
    const asset: Asset = { kind: "ckb", displayDecimals: 8, network: body.asset?.network ?? "testnet" };
    let joinCode = newJoinCode();
    while (store.tripByJoinCode(joinCode)) joinCode = newJoinCode();
    const trip: Trip = { id: ulid(), name: body.name, asset, joinCode, createdAt: now() };
    const { member, token } = newMember(trip.id, body.displayName, null);
    store.append(trip.id, [{ type: "TripCreated", trip }, { type: "MemberJoined", member }]);
    return reply.status(201).send({ trip, member: publicMember(member), token });
  });

  app.post("/api/trips/join", async (req, reply) => {
    const body = parse(JoinTripBody, req.body);
    const trip = store.tripByJoinCode(normalizeJoinCode(body.joinCode));
    if (!trip) throw new HttpError(404, "JOIN_CODE", "No trip with that join code.");
    const { member, token } = newMember(trip.id, body.displayName, body.fiberPubkey?.toLowerCase() ?? null);
    store.append(trip.id, [{ type: "MemberJoined", member }]);
    return reply.status(201).send({ trip, member: publicMember(member), token });
  });

  /** Public preview for the share link: trip name and member names only. */
  app.get<{ Params: { joinCode: string } }>("/api/join/:joinCode", async (req) => {
    const trip = store.tripByJoinCode(normalizeJoinCode(req.params.joinCode));
    if (!trip) throw new HttpError(404, "JOIN_CODE", "No trip with that join code.");
    return { tripName: trip.name, members: store.members(trip.id).map((m) => m.displayName) };
  });

  app.get<{ Params: { tripId: string } }>("/api/trips/:tripId", async (req) => {
    const { member, trip } = authTrip(req, req.params.tripId);
    return tripView(trip, member);
  });

  app.post<{ Params: { tripId: string } }>("/api/trips/:tripId/receipts", async (req, reply) => {
    const { member, trip } = authTrip(req, req.params.tripId);
    const body = parse(AddReceiptBody, req.body);
    const total = parseMinor(body.totalMinor);
    if (total === 0n) throw new HttpError(400, "BAD_MINOR", "The receipt total must be more than zero.");
    const memberIds = store.members(trip.id).map((m) => m.id);
    if (memberIds.length < 2) throw new HttpError(400, "EMPTY_TRIP", "Invite at least one more person before adding a receipt.");
    let shares: Map<string, bigint>;
    if (body.splitMode === "equal") shares = splitEqual(total, memberIds);
    else {
      if (!body.shares?.length) throw new HttpError(400, "SHARES_DO_NOT_SUM", "Exact split needs a share for each person.");
      shares = splitExact(total, body.shares, memberIds, member.id);
    }
    const receipt: Receipt = {
      id: ulid(), tripId: trip.id, paidByMemberId: member.id, totalMinor: total.toString(), memo: body.memo,
      splitMode: body.splitMode, ...(body.splitMode === "exact" ? { shares: body.shares } : {}), createdAt: now(),
    };
    const obligations = issueObligations({ tripId: trip.id, receiptId: receipt.id, payerId: member.id, shares, createdAt: receipt.createdAt, newId: ulid });
    store.append(trip.id, [{ type: "ReceiptAdded", receipt }, { type: "ObligationsIssued", receiptId: receipt.id, obligations }]);
    return reply.status(201).send({ receipt, obligations });
  });

  /** Write the node's answer into the ledger. Returns the updated payment. */
  function record(payment: Payment, r: FiberPayResult): Payment {
    const ev: LedgerEvent | null =
      r.status === "succeeded" ? { type: "PaymentSettled", paymentId: payment.id, paymentHash: r.paymentHash || payment.paymentHash!, feeMinor: r.feeMinor ?? "0" }
      : r.status === "failed" ? { type: "PaymentFailed", paymentId: payment.id, error: r.error ?? "PAYMENT_FAILED" }
      : null;
    if (ev) store.append(payment.tripId, [ev]);
    return store.payment(payment.id)!;
  }

  app.post<{ Params: { tripId: string; obligationId: string } }>("/api/trips/:tripId/obligations/:obligationId/pay", async (req, reply) => {
    const { member, trip } = authTrip(req, req.params.tripId);
    const ob = store.obligation(req.params.obligationId);
    if (!ob || ob.tripId !== trip.id) throw new HttpError(404, "NOT_FOUND", "Obligation not found.");
    if (ob.fromMemberId !== member.id) throw new HttpError(403, "NOT_DEBTOR", "Only the person who owes this can pay it.");
    if (ob.status === "paid" || remaining(ob) === 0n) throw new HttpError(409, "ALREADY_PAID", "This share is already paid.");
    if (store.paymentsForObligation(ob.id).some((p) => p.status === "pending")) throw new HttpError(409, "PAYMENT_PENDING", "A payment for this share is already in flight.");

    await port.checkRoute({ debtorMemberId: ob.fromMemberId, creditorMemberId: ob.toMemberId });
    // re-check after the await: another request may have started a payment meanwhile
    if (store.paymentsForObligation(ob.id).some((p) => p.status === "pending")) throw new HttpError(409, "PAYMENT_PENDING", "A payment for this share is already in flight.");

    const amountMinor = remaining(ob).toString();
    let payment: Payment = {
      id: ulid(), tripId: trip.id, obligationId: ob.id, amountMinor, invoiceAddress: null, paymentHash: null,
      status: "pending", feeMinor: null, error: null, mode: port.mode, createdAt: now(),
    };
    store.append(trip.id, [{ type: "PaymentStarted", payment }]);

    const fail = (code: string, msg: string, status: number) => {
      store.append(trip.id, [{ type: "PaymentFailed", paymentId: payment.id, error: `${code}: ${msg}` }]);
      return reply.status(status).send({ error: code, message: msg, payment: store.payment(payment.id) });
    };

    let inv: { invoiceAddress: string; paymentHash: string };
    try {
      const receipt = store.receipts(trip.id).find((r) => r.id === ob.receiptId);
      inv = await port.createInvoice({ creditorMemberId: ob.toMemberId, amountMinor, memo: `evenlane ${receipt?.memo ?? "share"} ${ob.id}`, asset: trip.asset });
    } catch (e) {
      const fe = e instanceof FiberError ? e : new FiberError("INVOICE_FAILED", String((e as Error).message));
      return fail(fe.code, fe.message, fe.httpStatus);
    }
    store.append(trip.id, [{ type: "PaymentInvoiced", paymentId: payment.id, invoiceAddress: inv.invoiceAddress, paymentHash: inv.paymentHash }]);
    payment = store.payment(payment.id)!;

    let result: FiberPayResult;
    try {
      result = await port.payInvoice({ debtorMemberId: ob.fromMemberId, invoiceAddress: inv.invoiceAddress, amountMinor, asset: trip.asset });
    } catch (e) {
      const fe = e instanceof FiberError ? e : new FiberError("PAYMENT_REJECTED", String((e as Error).message), 402);
      return fail(fe.code, fe.message, fe.httpStatus);
    }
    payment = record(payment, result);

    const deadline = Date.now() + pollTimeoutMs;
    while (payment.status === "pending" && Date.now() < deadline) {
      await sleep(pollMs);
      try {
        payment = record(payment, await port.getPayment({ debtorMemberId: ob.fromMemberId, paymentHash: payment.paymentHash! }));
      } catch (e) {
        app.log.warn(e);
      }
    }
    if (payment.status === "succeeded") return reply.status(200).send({ payment });
    if (payment.status === "pending") return reply.status(202).send({ payment });
    return reply.status(402).send({ error: "PAYMENT_FAILED", message: payment.error ?? "The node rejected the payment.", payment });
  });

  app.get<{ Params: { paymentId: string } }>("/api/payments/:paymentId", async (req) => {
    const member = authMember(req);
    const p = store.payment(req.params.paymentId);
    if (!p || p.tripId !== member.tripId) throw new HttpError(404, "NOT_FOUND", "Payment not found.");
    if (p.status === "pending" && p.paymentHash) {
      const ob = store.obligation(p.obligationId)!;
      try {
        return { payment: record(p, await port.getPayment({ debtorMemberId: ob.fromMemberId, paymentHash: p.paymentHash })) };
      } catch (e) {
        app.log.warn(e);
      }
    }
    return { payment: p };
  });

  app.post<{ Params: { tripId: string } }>("/api/trips/:tripId/members/me/fiber-pubkey", async (req) => {
    const { member, trip } = authTrip(req, req.params.tripId);
    const body = parse(SetPubkeyBody, req.body);
    store.append(trip.id, [{ type: "MemberPubkeySet", memberId: member.id, fiberPubkey: body.fiberPubkey.toLowerCase() }]);
    return { member: publicMember(store.member(member.id)!) };
  });

  // ---------- web app (production) ----------
  const dist = opts.webDist ? resolve(opts.webDist) : null;
  if (dist && existsSync(resolve(dist, "index.html"))) {
    app.register(fastifyStatic, { root: dist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.status(404).send({ error: "NOT_FOUND", message: "No such route." });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: "NOT_FOUND", message: "No such route." }));
  }

  return app;
}

/** §8: settle or fail payments left pending (e.g. after a crash). */
export async function sweepPending(store: Store, port: FiberPort, maxAgeNoHashMs = 5 * 60_000): Promise<number> {
  let changed = 0;
  for (const p of store.pendingPayments()) {
    if (!p.paymentHash) {
      if (Date.now() - Date.parse(p.createdAt) > maxAgeNoHashMs) {
        store.append(p.tripId, [{ type: "PaymentFailed", paymentId: p.id, error: "ABANDONED" }]);
        changed++;
      }
      continue;
    }
    const ob = store.obligation(p.obligationId);
    if (!ob) continue;
    try {
      const r = await port.getPayment({ debtorMemberId: ob.fromMemberId, paymentHash: p.paymentHash });
      if (r.status === "succeeded") store.append(p.tripId, [{ type: "PaymentSettled", paymentId: p.id, paymentHash: p.paymentHash, feeMinor: r.feeMinor ?? "0" }]);
      else if (r.status === "failed") store.append(p.tripId, [{ type: "PaymentFailed", paymentId: p.id, error: r.error ?? "PAYMENT_FAILED" }]);
      if (r.status !== "pending") changed++;
    } catch {
      /* node unreachable; try again next sweep */
    }
  }
  return changed;
}
