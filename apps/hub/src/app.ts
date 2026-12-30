// HTTP API (docs/SPEC.md §13). All routes live under /api.
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyHelmet from "@fastify/helmet";
import fastifyRateLimit from "@fastify/rate-limit";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ulid } from "ulid";
import { z, ZodError, type ZodType } from "zod";
import {
  AddReceiptBody, CreateTripBody, DirectInvoiceBody, JoinTripBody, MAX_MEMBERS, MAX_RECEIPTS, PayBody, PaymentProofBody, SetFiberNodeBody,
  settlementOf, type Asset, type AssetOption, type Member, type TokenConfig, type PublicMember, type Receipt, type Trip, type TripView,
} from "@evenlane/shared";
import { LedgerError, issueObligations, routeThroughHub, netEdges, parseMinor, remaining, splitEqual, splitExact } from "@evenlane/ledger";
import { FiberError, sameScript, type FiberPort } from "@evenlane/fiber-port";
import { Store } from "./store.ts";
import { HttpError, PaymentEngine, type PaymentOptions } from "./payments.ts";

export { HttpError } from "./payments.ts";

export type AppOptions = PaymentOptions & {
  store: Store;
  port: FiberPort;
  /** Browser origins allowed to call the API from another host (the Netlify frontend). */
  corsOrigins?: string[];
  webDist?: string | null;
  logger?: boolean;
  /**
   * Number of reverse proxies in front of the hub (Railway: 1). The client address is taken that many
   * hops from the right of X-Forwarded-For, so a forged left-hand entry is ignored. 0 = no proxy.
   * Only set it when the hub is reachable solely through those proxies.
   */
  trustProxy?: number;
  /**
   * Header a trusted proxy sets to the client's address, overwriting anything the client sent
   * (Railway: x-real-ip). When set, rate limits are counted per that address.
   */
  clientIpHeader?: string;
  /** Requests per minute per client. Lower for the routes that create rows. Off when 0. */
  rateLimitPerMin?: number;
  /**
   * "organizer": every debt must run to or from the tab's organizer (the first member). The hosted demo
   * uses this because guests share one Fiber node and cannot pay each other. "any": no restriction.
   */
  settlement?: "organizer" | "any";
  /** Payments one client may start per hour. Off when 0 or unset. */
  payLimitPerHour?: number;
  /** Operator switch: refuse new payments (503) while nodes are restored or the channel is checked. */
  paymentsFrozen?: boolean;
  /** Network reported by /api/health. */
  network?: string;
  /**
   * Hub-node tabs, where the hub's own two nodes send and receive every payment, are custodial: the
   * hub could pay itself. false refuses new ones and their payments; own-node tabs keep working.
   * main.ts turns them off on mainnet. Default true (the testnet demo).
   */
  hubTabs?: boolean;
  /** Tokens (stablecoins) tabs may settle in, besides CKB. */
  tokens?: TokenConfig[];
  /** The pay route answers within this long; the flow continues and the client polls. */
  payRespondWithinMs?: number;
  /** Bearer token for the operator routes under /api/ops (at least 32 characters). Off when unset. */
  opsToken?: string;
  /** Sends a test message to the alert channel (POST /api/ops/alert-test). */
  alertTest?: () => Promise<{ configured: boolean; delivered: boolean; via?: string; status?: number; error?: string }>;
  /** Secret path segment for Railway's deploy webhook (POST /api/ops/railway/:token), 32+ characters. Off when unset. */
  railwayWebhookToken?: string;
  /**
   * Browser wallets: the node they open a channel to, where they read the chain, and (testnet) a faucet
   * the hub calls for them, since the faucet doesn't take requests from browsers.
   */
  wallet?: {
    peerAddr: string;
    peerPubkey: string;
    ckbRpcUrl: string;
    minChannelMinor: string;
    faucet?: (address: string) => Promise<{ ok: boolean; status: number; detail?: string }>;
    faucetPerHour?: number;
  };
};

/** A CKB testnet address (ckt1…, bech32m), the only kind the faucet pays. */
const TESTNET_ADDRESS = /^ckt1[02-9ac-hj-np-z]{40,200}$/;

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
const active = (m: Member) => !m.leftAt;
const now = () => new Date().toISOString();

const LEDGER_STATUS: Record<string, number> = { ALREADY_PAID: 409, AMOUNT_MISMATCH: 422 };

// Trust exactly `hops` proxies, counted from the socket, whatever their address (Railway's edge uses
// public addresses). The client is the address `hops` entries from the right of X-Forwarded-For, the
// one the proxy itself appended, so entries a client forges further left are ignored. Only set this
// when the hub cannot be reached except through those proxies.
function proxyTrust(hops: number): false | ((addr: string, i: number) => boolean) {
  if (!(hops > 0)) return false;
  return (_addr, i) => i < hops;
}

export function buildApp(opts: AppOptions): FastifyInstance & { payments: PaymentEngine } {
  const { store, port } = opts;
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: proxyTrust(opts.trustProxy ?? 0), bodyLimit: 64 * 1024 });
  const payments = new PaymentEngine(store, port, app.log, { udtCaps: tokenCaps(opts.tokens ?? []), ...opts });
  const payRespondWithinMs = opts.payRespondWithinMs ?? 20_000;
  const rate = opts.rateLimitPerMin ?? 0;

  app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        // HTTPS is enforced by HSTS on the hosted site; upgrading here would break plain-HTTP local runs.
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  const ipHeader = opts.clientIpHeader?.trim().toLowerCase() || null;
  const clientKey = (req: FastifyRequest): string => {
    const v = ipHeader ? req.headers[ipHeader] : undefined;
    const first = (Array.isArray(v) ? v[0] : v)?.split(",")[0]?.trim();
    return first || req.ip;
  };
  if (rate > 0) app.register(fastifyRateLimit, { global: true, max: rate, timeWindow: "1 minute", keyGenerator: clientKey });
  /** Tighter limit for routes that create rows or spend. */
  const strict = rate > 0 ? { config: { rateLimit: { max: Math.max(5, Math.floor(rate / 10)), timeWindow: "1 minute" } } } : {};
  const payPerHour = opts.payLimitPerHour ?? 0;
  const payLimit = rate > 0 && payPerHour > 0 ? { config: { rateLimit: { max: payPerHour, timeWindow: "1 hour" } } } : strict;
  const settlement = opts.settlement ?? "any";
  const hubTabs = opts.hubTabs ?? true;
  const tokens = opts.tokens ?? [];
  const tokenByName = new Map(tokens.map((t) => [t.name.toLowerCase(), t]));
  const assetOptions: AssetOption[] = [
    { kind: "ckb", name: "CKB", displayDecimals: 8 },
    ...tokens.map((t) => ({ kind: "udt" as const, name: t.name, displayDecimals: t.displayDecimals, ...(t.peg ? { peg: t.peg } : {}) })),
  ];

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof LedgerError) return reply.status(LEDGER_STATUS[err.code] ?? 400).send({ error: err.code, message: err.message });
    if (err instanceof FiberError) {
      // Details (node URLs, raw node output) go to the server log only.
      req.log.warn({ code: err.code, detail: err.message }, "fiber error");
      return reply.status(err.httpStatus).send({ error: err.code, message: err.publicMessage });
    }
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      const code = issue?.message === "BAD_MINOR" ? "BAD_MINOR" : "BAD_REQUEST";
      // Messages written for people are sent as they are; generic ones name the field.
      const custom = issue && issue.message !== "BAD_MINOR" && !/expected|invalid|too (small|big)/i.test(issue.message);
      const message = issue?.message === "BAD_MINOR" ? "Enter an amount like 10 or 3.5." : custom ? issue!.message : `${issue?.path.join(".") || "body"}: ${issue?.message}`;
      return reply.status(400).send({ error: code, message });
    }
    if (err?.statusCode === 429) {
      const hourly = /\/pay$/.test(req.routeOptions?.url ?? "") && payPerHour > 0;
      return reply.status(429).send({ error: "RATE_LIMITED", message: hourly ? `At most ${payPerHour} payments an hour from one place. Nothing was sent. Try again later.` : "Too many requests. Wait a minute and try again." });
    }
    if (err?.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: "BAD_REQUEST", message: err.message });
    req.log.error(err);
    return reply.status(500).send({ error: "INTERNAL", message: "Something went wrong on the hub." });
  });

  // CORS for the separately hosted frontend: only the listed origins, API routes only.
  const corsOrigins = new Set((opts.corsOrigins ?? []).map((o) => o.trim().replace(/\/$/, "")).filter(Boolean));
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (!origin || !req.url.startsWith("/api/") || !corsOrigins.has(origin)) return;
    reply.header("access-control-allow-origin", origin);
    reply.header("vary", "origin");
    reply.header("access-control-expose-headers", "etag");
    if (req.method === "OPTIONS") {
      reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
      reply.header("access-control-allow-headers", "authorization, content-type, if-none-match");
      reply.header("access-control-max-age", "600");
      return reply.status(204).send();
    }
  });

  app.addHook("onSend", async (req, reply, payload) => {
    if (req.url.startsWith("/api/")) reply.header("cache-control", "no-store");
    return payload;
  });

  const parse = <T>(schema: ZodType<T>, body: unknown): T => schema.parse(body ?? {});

  async function authMember(req: FastifyRequest): Promise<Member> {
    const h = req.headers.authorization ?? "";
    const m = /^Bearer\s+(\S+)$/.exec(h);
    if (!m) throw new HttpError(401, "UNAUTHORIZED", "Missing member token.");
    const member = await store.memberByTokenHash(sha256(m[1]));
    if (!member) throw new HttpError(401, "UNAUTHORIZED", "Unknown member token. Rejoin with the trip link.");
    if (member.leftAt) throw new HttpError(401, "LEFT", "You left this tab. Rejoin with the trip link.");
    return member;
  }
  async function authTrip(req: FastifyRequest, tripId: string): Promise<{ member: Member; trip: Trip }> {
    const member = await authMember(req);
    if (member.tripId !== tripId) throw new HttpError(403, "FORBIDDEN", "You are not a member of this trip.");
    const trip = await store.trip(tripId);
    if (!trip) throw new HttpError(404, "NOT_FOUND", "Trip not found.");
    return { member, trip };
  }

  async function tripView(trip: Trip, me: Member): Promise<TripView> {
    const obligations = await store.obligations(trip.id);
    // A share being paid cannot be netted (offsets skip it), so show it as its own line rather than
    // folding it into a net figure nobody will actually be charged.
    const locked = new Set((await store.pendingPaymentsForTrip(trip.id)).map((p) => p.obligationId));
    const paying = obligations
      .filter((o) => locked.has(o.id) && o.status === "open")
      .map((o) => ({ debtorId: o.fromMemberId, creditorId: o.toMemberId, amountMinor: remaining(o).toString(), obligationIds: [o.id], paying: true }));
    const limits = await payments.limits(trip);
    return {
      trip,
      ...(limits ? { limits } : {}),
      me: publicMember(me),
      members: (await store.members(trip.id)).map(publicMember),
      receipts: await store.receipts(trip.id),
      obligations,
      nets: [...netEdges(obligations.filter((o) => !locked.has(o.id))).map((e) => ({ ...e, amountMinor: e.amountMinor.toString() })), ...paying],
      payments: await store.payments(trip.id),
    };
  }

  function newMember(tripId: string, displayName: string, fiberPubkey: string | null) {
    const token = randomBytes(32).toString("base64url");
    const member: Member = { id: ulid(), tripId, displayName, fiberPubkey, tokenHash: sha256(token), joinedAt: now() };
    return { member, token };
  }

  // ---------- routes ----------
  // Registered as a plugin so helmet and the rate limiter (registered above) wrap every route.
  app.register(async (api) => {

    const walletInfo = opts.wallet
      ? { peerAddr: opts.wallet.peerAddr, peerPubkey: opts.wallet.peerPubkey, ckbRpcUrl: opts.wallet.ckbRpcUrl, minChannelMinor: opts.wallet.minChannelMinor, faucet: !!opts.wallet.faucet }
      : null;
    api.get("/api/health", async () => ({ ok: true, fiberMode: port.mode, network: opts.network ?? "testnet", settlement, hubTabs, assets: assetOptions, wallet: walletInfo }));

    /**
     * Testnet CKB for a browser wallet. One claim a day per connection and per address, and a cap per
     * hour across the hub, so the faucet isn't drained through Evenlane.
     */
    const faucetHour: number[] = [];
    const FaucetBody = z.object({ address: z.string().trim().regex(TESTNET_ADDRESS, "That isn't a CKB testnet address (ckt1…).") });
    api.post("/api/wallet/faucet", strict, async (req, reply) => {
      const faucet = opts.wallet?.faucet;
      if (!faucet || (opts.network ?? "testnet") !== "testnet") throw new HttpError(404, "NOT_FOUND", "This hub has no faucet.");
      const { address } = parse(FaucetBody, req.body);
      const now = Date.now();
      while (faucetHour.length && faucetHour[0]! < now - 3_600_000) faucetHour.shift();
      if (faucetHour.length >= (opts.wallet?.faucetPerHour ?? 30)) throw new HttpError(429, "FAUCET_BUSY", "The faucet has been used a lot this hour. Try again later, or use faucet.nervos.org.");
      // Both limits are claimed together, so a refused claim uses up neither, and one that the faucet
      // turns down is given back.
      const keys = [`faucet:ip:${clientKey(req)}`, `faucet:addr:${address}`];
      if (!(await store.claimAll(keys, now, 86_400_000))) throw new HttpError(429, "FAUCET_LIMIT", "One faucet claim a day for each connection and each address. Try faucet.nervos.org.");
      faucetHour.push(now);
      let r: { ok: boolean; status: number };
      try {
        r = await faucet(address);
      } catch {
        r = { ok: false, status: 0 };
      }
      if (!r.ok) {
        await store.releaseClaim(keys, now);
        throw new HttpError(502, "FAUCET_FAILED", `The testnet faucet didn't take the claim${r.status ? ` (HTTP ${r.status})` : ""}. Try again, or use faucet.nervos.org.`);
      }
      reply.code(202);
      return { claimed: true };
    });

    // Public figures for the landing page. Cached briefly: every visitor polls it.
    let statsCache: { at: number; body: Promise<Awaited<ReturnType<Store["stats"]>>> } | null = null;
    api.get("/api/stats", async () => {
      if (!statsCache || Date.now() - statsCache.at > 10_000) {
        const body = store.stats();
        statsCache = { at: Date.now(), body };
        body.catch(() => { statsCache = null; });
      }
      return statsCache.body;
    });

    api.post("/api/trips", strict, async (req, reply) => {
      const body = parse(CreateTripBody, req.body);
      if (body.settlement === "hub" && !hubTabs) {
        throw new HttpError(403, "HUB_TABS_OFF", "This hub only runs tabs where everyone uses their own Fiber node, so it never holds anyone's money. Start the tab with your own node.");
      }
      let asset: Asset;
      if (body.asset.kind === "udt") {
        const t = tokenByName.get(body.asset.name.toLowerCase());
        if (!t) throw new HttpError(400, "UNKNOWN_ASSET", `This hub doesn't offer ${body.asset.name}. It offers ${assetOptions.map((a) => a.name).join(", ")}.`);
        asset = { kind: "udt", name: t.name, displayDecimals: t.displayDecimals, script: t.script };
      } else {
        asset = { kind: "ckb", displayDecimals: 8, network: body.asset.network };
      }
      let joinCode = newJoinCode();
      while (await store.tripByJoinCode(joinCode)) joinCode = newJoinCode();
      const trip: Trip = { id: ulid(), name: body.name, asset, joinCode, createdAt: now(), settlement: body.settlement };
      const { member, token } = newMember(trip.id, body.displayName, body.settlement === "own" ? body.fiberPubkey?.toLowerCase() ?? null : null);
      await store.append(trip.id, [{ type: "TripCreated", trip }, { type: "MemberJoined", member }]);
      return reply.status(201).send({ trip, member: publicMember(member), token });
    });

    api.post("/api/trips/join", strict, async (req, reply) => {
      const body = parse(JoinTripBody, req.body);
      const trip = await store.tripByJoinCode(normalizeJoinCode(body.joinCode));
      if (!trip || trip.archivedAt) throw new HttpError(404, "JOIN_CODE", "No tab with that join code.");
      if ((await store.members(trip.id)).filter(active).length >= MAX_MEMBERS) throw new HttpError(409, "TRIP_FULL", `A tab holds at most ${MAX_MEMBERS} people.`);
      // A member's own node is only used in own-node tabs.
      const { member, token } = newMember(trip.id, body.displayName, settlementOf(trip) === "own" ? body.fiberPubkey?.toLowerCase() ?? null : null);
      await store.append(trip.id, [{ type: "MemberJoined", member }]);
      return reply.status(201).send({ trip, member: publicMember(member), token });
    });

    /**
     * Public proof of one settled payment: the payment hash and the secret that unlocks it. Anyone can
     * check sha256(preimage) = paymentHash. The invoice itself is not published: it carries a
     * description, and a tab's details stay private.
     */
    api.get<{ Params: { paymentHash: string } }>("/api/proof/:paymentHash", async (req) => {
      const h = req.params.paymentHash.toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(h)) throw new HttpError(400, "BAD_REQUEST", "Not a payment hash.");
      const p = await store.paymentByHash(h);
      if (!p) throw new HttpError(404, "NOT_FOUND", "No settled payment with that hash.");
      return {
        paymentHash: p.paymentHash, preimage: p.preimage ?? null, payeePubkey: p.payeePubkey ?? null,
        amountMinor: p.amountMinor, feeMinor: p.feeMinor, settledAt: p.settledAt ?? null, network: opts.network ?? "testnet",
        asset: (await store.trip(p.tripId))?.asset ?? null,
        custody: p.mode === "direct" ? "member" : "hub",
        proofBy: p.proofBy ?? null,
      };
    });

    /** Public preview for the share link: tab name, how it settles, and member names only. */
    api.get<{ Params: { joinCode: string } }>("/api/join/:joinCode", async (req) => {
      const trip = await store.tripByJoinCode(normalizeJoinCode(req.params.joinCode));
      if (!trip || trip.archivedAt) throw new HttpError(404, "JOIN_CODE", "No tab with that join code.");
      return { tripId: trip.id, tripName: trip.name, settlement: settlementOf(trip), asset: trip.asset, members: (await store.members(trip.id)).filter(active).map((m) => m.displayName) };
    });

    api.get<{ Params: { tripId: string } }>("/api/trips/:tripId", async (req, reply) => {
      const { member, trip } = await authTrip(req, req.params.tripId);
      // Every change to a trip is an event, so the newest event id versions the view.
      const etag = `W/"${await store.tripVersion(trip.id)}-${member.id}"`;
      reply.header("etag", etag);
      if (req.headers["if-none-match"] === etag) return reply.status(304).send();
      return tripView(trip, member);
    });

    api.post<{ Params: { tripId: string } }>("/api/trips/:tripId/receipts", strict, async (req, reply) => {
      const { member, trip } = await authTrip(req, req.params.tripId);
      const body = parse(AddReceiptBody, req.body);
      const total = parseMinor(body.totalMinor);
      if (total === 0n) throw new HttpError(400, "BAD_MINOR", "The receipt total must be more than zero.");
      if ((await store.receiptCount(trip.id)) >= MAX_RECEIPTS) throw new HttpError(409, "TRIP_FULL", `A tab holds at most ${MAX_RECEIPTS} receipts.`);
      const memberIds = (await store.members(trip.id)).filter(active).map((m) => m.id);
      if (memberIds.length < 2) throw new HttpError(400, "EMPTY_TRIP", "Invite at least one more person before adding a receipt.");
      let shares: Map<string, bigint>;
      let participants: string[] | undefined;
      if (body.splitMode === "equal") {
        if (body.shares?.length) throw new HttpError(400, "BAD_REQUEST", "shares are only for the exact split.");
        participants = body.participants ? [...new Set(body.participants)] : undefined;
        for (const id of participants ?? []) if (!memberIds.includes(id)) throw new LedgerError("NOT_A_MEMBER", `Member ${id} is not in this trip.`);
        shares = splitEqual(total, participants ?? memberIds);
      } else {
        if (body.participants) throw new HttpError(400, "BAD_REQUEST", "participants are only for the equal split.");
        if (!body.shares?.length) throw new HttpError(400, "SHARES_DO_NOT_SUM", "Exact split needs a share for each person.");
        shares = splitExact(total, body.shares, memberIds, member.id);
      }
      const receipt: Receipt = {
        id: ulid(), tripId: trip.id, paidByMemberId: member.id, totalMinor: total.toString(), memo: body.memo, splitMode: body.splitMode,
        ...(body.splitMode === "exact" ? { shares: body.shares } : {}), ...(participants ? { participants } : {}), createdAt: now(),
      };
      let obligations = issueObligations({ tripId: trip.id, receiptId: receipt.id, payerId: member.id, shares, createdAt: receipt.createdAt, newId: ulid });
      // Hub tabs on the hosted demo: guests share one Fiber node and cannot pay each other, so a debt
      // between two guests is settled through the organizer (the guest pays the organizer, the
      // organizer pays the guest who was owed). Balances are unchanged. Own-node tabs pay directly.
      if (settlement === "organizer" && settlementOf(trip) === "hub") {
        const organizerId = (await store.members(trip.id))[0]?.id;
        if (organizerId) obligations = routeThroughHub(obligations, organizerId, ulid);
      }
      await store.append(trip.id, [{ type: "ReceiptAdded", receipt }, { type: "ObligationsIssued", receiptId: receipt.id, obligations }]);
      await payments.autoNet(trip.id);
      const fresh = await Promise.all(obligations.map((o) => store.obligation(o.id)));
      return reply.status(201).send({ receipt, obligations: fresh.filter((o) => o !== null) });
    });

    api.post<{ Params: { tripId: string; obligationId: string } }>("/api/trips/:tripId/obligations/:obligationId/pay", payLimit, async (req, reply) => {
      const { member, trip } = await authTrip(req, req.params.tripId);
      if (opts.paymentsFrozen) throw new HttpError(503, "PAYMENTS_PAUSED", "Payments are paused for node maintenance. Nothing was sent. Try again later.");
      if (!hubTabs && settlementOf(trip) === "hub") throw new HttpError(403, "HUB_TABS_OFF", "This hub no longer sends payments through its own nodes. Nothing was sent.");
      const body = parse(PayBody, req.body ?? {});
      const { payment, done } = await payments.start(trip, member, req.params.obligationId, body.expectedAmountMinor, body.amountMinor);
      // Answer within a bounded time. The flow keeps going; the client polls GET /payments/:id.
      let timer: NodeJS.Timeout | undefined;
      const out = await Promise.race([done, new Promise<null>((r) => (timer = setTimeout(() => r(null), payRespondWithinMs)))]);
      clearTimeout(timer);
      if (!out) return reply.status(202).send({ payment: await store.payment(payment.id) });
      if (out.payment.status === "succeeded") return reply.status(200).send({ payment: out.payment });
      if (out.payment.status === "pending") return reply.status(202).send({ payment: out.payment });
      const f = out.failure ?? { code: "PAYMENT_FAILED", status: 402, message: "The payment did not go through." };
      return reply.status(f.status).send({ error: f.code, message: f.message, payment: out.payment });
    });

    api.get<{ Params: { paymentId: string } }>("/api/payments/:paymentId", async (req) => {
      const member = await authMember(req);
      const p = await store.payment(req.params.paymentId);
      if (!p || p.tripId !== member.tripId) throw new HttpError(404, "NOT_FOUND", "Payment not found.");
      // While this process is driving the payment, the flow itself polls the node.
      if (p.status === "pending" && !payments.inFlight.has(p.id)) return { payment: await payments.check(p) };
      return { payment: p };
    });

    // ---- members' own Fiber nodes (non-custodial) ----

    /** Connect your own Fiber node (its node_info pubkey), or disconnect it with null. */
    api.post<{ Params: { tripId: string } }>("/api/trips/:tripId/members/me/fiber-node", strict, async (req) => {
      const { member, trip } = await authTrip(req, req.params.tripId);
      const body = parse(SetFiberNodeBody, req.body);
      const key = body.fiberPubkey?.toLowerCase() ?? null;
      // Hub tabs pay everyone through the hub's nodes; a member node there would strand the shares owed
      // to them. Disconnecting a node left over from before is still allowed.
      if (settlementOf(trip) !== "own" && key !== null) {
        throw new HttpError(409, "HUB_TAB", "This tab settles through the hub's Fiber nodes. To use your own node, start a tab where everyone uses their own node.");
      }
      const obligations = await store.obligations(trip.id);
      const owedTo = new Map(obligations.map((o) => [o.id, o.toMemberId]));
      const owedOpenDirect = (await store.pendingPaymentsForTrip(trip.id)).some((p) => p.mode === "direct" && owedTo.get(p.obligationId) === member.id);
      if (owedOpenDirect && key !== member.fiberPubkey) throw new HttpError(409, "OPEN_INVOICE", "You have an open invoice from your current node. Cancel it or wait for it to be paid first.");
      // In an own-node tab, the people who owe you can only pay you on a connected node.
      if (settlementOf(trip) === "own" && key === null && obligations.some((o) => o.status === "open" && o.toMemberId === member.id)) {
        throw new HttpError(409, "OWED_SHARES", "People still owe you in this tab, and they can only pay you on a connected node. Switch to another node instead, or disconnect once you're paid.");
      }
      if (key !== member.fiberPubkey) await store.append(trip.id, [{ type: "MemberPubkeySet", memberId: member.id, fiberPubkey: key }]);
      return { member: publicMember((await store.member(member.id))!) };
    });

    /** The creditor posts an invoice their own node created for one share. */
    api.post<{ Params: { tripId: string; obligationId: string } }>("/api/trips/:tripId/obligations/:obligationId/invoice", strict, async (req, reply) => {
      const { member, trip } = await authTrip(req, req.params.tripId);
      const body = parse(DirectInvoiceBody, req.body);
      return reply.status(201).send({ payment: await payments.startDirect(trip, member, req.params.obligationId, body.invoice) });
    });

    /** Either side hands in the payment secret of a direct payment. */
    api.post<{ Params: { tripId: string; paymentId: string } }>("/api/trips/:tripId/payments/:paymentId/proof", strict, async (req) => {
      const { member, trip } = await authTrip(req, req.params.tripId);
      const body = parse(PaymentProofBody, req.body);
      return { payment: await payments.submitProof(trip, member, req.params.paymentId, body.preimage) };
    });

    /** Withdraw an unpaid direct invoice. */
    api.post<{ Params: { tripId: string; paymentId: string } }>("/api/trips/:tripId/payments/:paymentId/cancel", strict, async (req) => {
      const { member, trip } = await authTrip(req, req.params.tripId);
      return { payment: await payments.cancelDirect(trip, member, req.params.paymentId) };
    });

    // ---- operator routes (bearer token) ----

    const opsKey = opts.opsToken && opts.opsToken.length >= 32 ? Buffer.from(sha256(opts.opsToken)) : null;
    const authOps = (req: FastifyRequest) => {
      const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization ?? "");
      if (!opsKey || !m || !timingSafeEqual(Buffer.from(sha256(m[1])), opsKey)) throw new HttpError(401, "UNAUTHORIZED", "Operator token required.");
    };

    /** Payments flagged as stuck and payments that overpaid a share: what the operator must look at. */
    api.get("/api/ops/attention", async (req) => {
      authOps(req);
      return store.attention();
    });

    /** Every tab with its size, so an operator can find test tabs to archive. Names only, no tokens. */
    api.get("/api/ops/trips", async (req) => {
      authOps(req);
      const trips = [];
      for (const t of await store.allTrips()) {
        trips.push({
          id: t.id, name: t.name, createdAt: t.createdAt, settlement: settlementOf(t), archivedAt: t.archivedAt ?? null,
          members: (await store.members(t.id)).filter(active).length, receipts: await store.receiptCount(t.id), payments: (await store.payments(t.id)).length,
        });
      }
      return { trips };
    });

    /**
     * Evidence: what the hub's nodes report (pubkeys, channels, funding transactions) and every
     * payment with its hash, amount, fee and payment secret. No tab names, member names or tokens.
     */
    api.get("/api/ops/evidence", async (req) => {
      authOps(req);
      let nodes: unknown = null;
      let nodesError: string | null = null;
      try {
        nodes = opts.port.report ? await opts.port.report() : null;
      } catch (e) {
        nodesError = (e as Error).message;
      }
      const all = await store.allPayments();
      return {
        generatedAt: now(),
        network: opts.network ?? "testnet",
        nodes,
        nodesError,
        counts: {
          succeeded: all.filter((p) => p.status === "succeeded").length,
          failed: all.filter((p) => p.status === "failed").length,
          pending: all.filter((p) => p.status === "pending").length,
        },
        payments: all.map((p) => ({
          paymentHash: p.paymentHash,
          status: p.status,
          mode: p.mode,
          amountMinor: p.amountMinor,
          feeMinor: p.feeMinor,
          preimage: p.status === "succeeded" ? p.preimage ?? null : null,
          proofBy: p.proofBy ?? null,
          payerNode: p.payerNode ?? null,
          payeePubkey: p.payeePubkey ?? null,
          createdAt: p.createdAt,
          settledAt: p.settledAt ?? null,
          error: p.status === "failed" ? p.error : null,
        })),
      };
    });

    /**
     * Open a channel in a token the hub offers, from the paying node to the receiving node, so tabs in
     * that token can be paid. Funded from the paying node's own token balance. Safe to repeat.
     */
    const TokenChannel = z.object({ name: z.string().min(1).max(16), fundingMinor: z.string().regex(/^[1-9][0-9]{0,30}$/) });
    api.post("/api/ops/token-channel", async (req) => {
      authOps(req);
      const b = parse(TokenChannel, req.body);
      const t = tokenByName.get(b.name.toLowerCase());
      if (!t) throw new HttpError(400, "UNKNOWN_ASSET", `This hub doesn't offer ${b.name}.`);
      if (!port.openTokenChannel) throw new HttpError(501, "NOT_SUPPORTED", "These Fiber nodes can't open token channels.");
      return { token: t.name, ...(await port.openTokenChannel({ script: t.script, fundingMinor: b.fundingMinor })) };
    });

    /** Sends one test message to the alert channel and says whether it arrived. */
    api.post("/api/ops/alert-test", async (req) => {
      authOps(req);
      return opts.alertTest ? await opts.alertTest() : { configured: false, delivered: false };
    });

    /** An error line from a Fiber node (sent by the nodes service): raised as a "node_error" alert. */
    const NodeAlert = z.object({
      node: z.enum(["a", "b"]),
      module: z.string().min(1).max(120),
      message: z.string().min(1).max(1000),
    });
    api.post("/api/ops/node-alert", async (req) => {
      authOps(req);
      const b = parse(NodeAlert, req.body);
      opts.alert?.("node_error", { key: `${b.node}:${b.module}`, node: b.node, module: b.module, message: b.message });
      return { ok: true };
    });

    /**
     * Railway's project webhook for failed, crashed and out-of-memory deployments. Railway can't send a
     * header, so the secret is in the path; this route is never logged, to keep the secret out of logs.
     */
    const railwayKey = opts.railwayWebhookToken && opts.railwayWebhookToken.length >= 32 ? Buffer.from(sha256(opts.railwayWebhookToken)) : null;
    const RAILWAY_FAILURES = new Set(["Deployment.failed", "Deployment.crashed", "Deployment.oom_killed"]);
    api.post<{ Params: { token: string } }>("/api/ops/railway/:token", { logLevel: "silent" }, async (req) => {
      if (!railwayKey || !timingSafeEqual(Buffer.from(sha256(req.params.token)), railwayKey)) throw new HttpError(404, "NOT_FOUND", "Not found.");
      const b = (req.body ?? {}) as Record<string, any>;
      const type = String(b.type ?? "");
      if (!RAILWAY_FAILURES.has(type)) return { ok: true, ignored: true };
      const res = (b.resource ?? {}) as Record<string, any>;
      const str = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 200) : undefined);
      const service = str(res.service?.name) ?? "a service (not named in the event)";
      const deployment = str(res.deployment?.id) ?? str(b.details?.id);
      opts.alert?.("deploy_failed", {
        key: `${service}:${deployment ?? type}`,
        event: type,
        service,
        environment: str(res.environment?.name),
        deployment,
        commit: str(b.details?.commitHash)?.slice(0, 7),
        message: str(b.details?.commitMessage)?.split("\n")[0],
      });
      return { ok: true };
    });

    /** Archive a tab (for example a test tab): it can no longer be joined and leaves the public counts. */
    api.post<{ Params: { tripId: string } }>("/api/ops/trips/:tripId/archive", async (req) => {
      authOps(req);
      const trip = await store.trip(req.params.tripId);
      if (!trip) throw new HttpError(404, "NOT_FOUND", "Trip not found.");
      if (!trip.archivedAt) await store.append(trip.id, [{ type: "TripArchived", tripId: trip.id, at: now() }]);
      return { trip: await store.trip(trip.id) };
    });

    /** Leave a tab. Only allowed when nothing is open to or from you, so no debt is orphaned. */
    api.post<{ Params: { tripId: string } }>("/api/trips/:tripId/members/me/leave", async (req) => {
      const { member, trip } = await authTrip(req, req.params.tripId);
      const open = (await store.obligations(trip.id)).some((o) => o.status === "open" && (o.fromMemberId === member.id || o.toMemberId === member.id));
      if (open) throw new HttpError(409, "OPEN_SHARES", "Settle what you owe and what you are owed before leaving.");
      await store.append(trip.id, [{ type: "MemberLeft", memberId: member.id, at: now() }]);
      return { ok: true };
    });
  });

  // ---------- web app (production) ----------
  const dist = opts.webDist ? resolve(opts.webDist) : null;
  if (dist && existsSync(resolve(dist, "index.html"))) {
    app.register(fastifyStatic, {
      root: dist,
      wildcard: false,
      setHeaders: (res, path) => {
        // Vite fingerprints everything under assets/, so it can be cached forever.
        res.header("cache-control", path.includes(`${"/"}assets${"/"}`) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/") && req.url !== "/api") return reply.header("cache-control", "no-cache").sendFile("index.html");
      return reply.status(404).send({ error: "NOT_FOUND", message: "No such route." });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: "NOT_FOUND", message: "No such route." }));
  }

  return Object.assign(app, { payments });
}

/** Per-token caps for hub-node tabs, from the operator's token list (base units; unset = no cap). */
function tokenCaps(tokens: TokenConfig[]): NonNullable<PaymentOptions["udtCaps"]> {
  const big = (v?: string) => (v && v !== "0" ? BigInt(v) : undefined);
  return (asset) => {
    const t = tokens.find((x) => sameScript(x.script, asset.script));
    return t ? { maxPayment: big(t.maxPaymentMinor), daily: big(t.dailyMinor), tripDaily: big(t.tabDailyMinor) } : undefined;
  };
}

/** §8: settle or fail payments left pending (e.g. after a crash), outside a running hub (tests). */
export function sweepPending(store: Store, port: FiberPort, opts: PaymentOptions = {}): Promise<number> {
  const quiet = { warn: () => {}, info: () => {} };
  return new PaymentEngine(store, port, quiet, opts).sweep();
}
