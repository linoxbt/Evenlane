import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Route, Routes, useNavigate, useParams } from "react-router-dom";
import type { Obligation, Payment, PublicMember, TripView } from "@evenlane/shared";
import { formatMinor, parseDisplayAmount } from "@evenlane/ledger";
import { api, ApiError, getToken, savedTrips } from "./api.ts";

type Health = { fiberMode: "mock" | "live"; liveProofHash: string | null };

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth(null));
  }, []);
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Evenlane home">
          <span className="brand-mark" aria-hidden>
            <i /><i /><i />
          </span>
          Evenlane
        </Link>
        <ModeBadge health={health} />
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/j/:code" element={<JoinLink />} />
          <Route path="/t/:tripId" element={<TripPage health={health} />} />
          <Route path="*" element={<Notice title="Nothing here">That page doesn't exist. <Link to="/">Start or join a tab</Link>.</Notice>} />
        </Routes>
      </main>
      <footer className="foot">
        Shares settle peer to peer over the Fiber Network on CKB testnet. Evenlane never holds your money.
        {health?.fiberMode === "mock" && health.liveProofHash && (
          <div className="proof">
            Live testnet proof: <code>{health.liveProofHash}</code>
          </div>
        )}
      </footer>
    </div>
  );
}

function ModeBadge({ health }: { health: Health | null }) {
  if (!health) return null;
  const live = health.fiberMode === "live";
  return (
    <span className={`mode ${live ? "live" : "mock"}`} title={live ? "Payments go over real Fiber testnet channels" : "Payments are simulated on this deployment"}>
      <span className="dot" />
      {live ? "LIVE · testnet" : "MOCK"}
    </span>
  );
}

// ---------------- helpers ----------------

const ckb = (minor: string) => `${formatMinor(minor)} CKB`;
const short = (s: string, head = 10, tail = 8) => (s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s);

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn ghost small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = document.createElement("textarea");
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="error" role="alert">{error}</p> : null;
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card notice">
      <h2>{title}</h2>
      <p>{children}</p>
    </section>
  );
}

const errMsg = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : "Something went wrong.");

// ---------------- home ----------------

function Home() {
  const nav = useNavigate();
  const [tripName, setTripName] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [joinName, setJoinName] = useState("");
  const [busy, setBusy] = useState<"create" | "join" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trips = savedTrips();

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy("create");
    setError(null);
    try {
      const r = await api.createTrip(tripName, name);
      nav(`/t/${r.trip.id}`);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(null);
    }
  }
  async function join(e: FormEvent) {
    e.preventDefault();
    setBusy("join");
    setError(null);
    try {
      const r = await api.joinTrip(code, joinName);
      nav(`/t/${r.trip.id}`);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <section className="hero">
        <h1>Split the bill. Settle each share over Fiber.</h1>
        <p>One person pays. Evenlane works out exactly who owes what, to the last shannon, and each person pays their share straight to the payer.</p>
      </section>

      {trips.length > 0 && (
        <section className="card">
          <h2>Your tabs</h2>
          <ul className="triplist">
            {trips.map((t) => (
              <li key={t.id}>
                <Link to={`/t/${t.id}`}>
                  <strong>{t.name}</strong>
                  <span>as {t.me}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h2>Start a tab</h2>
        <form onSubmit={create} className="form">
          <label>
            What's it for?
            <input value={tripName} onChange={(e) => setTripName(e.target.value)} placeholder="Lisbon weekend" required maxLength={80} />
          </label>
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada" required maxLength={40} autoComplete="given-name" />
          </label>
          <button className="btn primary" disabled={busy !== null}>{busy === "create" ? "Creating…" : "Create tab"}</button>
        </form>
      </section>

      <section className="card">
        <h2>Join with a code</h2>
        <form onSubmit={join} className="form">
          <label>
            Join code
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="7KQ2M9XH4D" required className="mono" autoCapitalize="characters" />
          </label>
          <label>
            Your name
            <input value={joinName} onChange={(e) => setJoinName(e.target.value)} placeholder="Bao" required maxLength={40} />
          </label>
          <button className="btn" disabled={busy !== null}>{busy === "join" ? "Joining…" : "Join tab"}</button>
        </form>
      </section>
      <ErrorLine error={error} />

      <section className="how">
        <div><b>1</b>Start a tab and send the link to your group.</div>
        <div><b>2</b>Whoever pays adds the receipt. Shares are split exactly, with no rounding drift.</div>
        <div><b>3</b>Each person pays their share over Fiber. The payment hash is the receipt.</div>
      </section>
    </>
  );
}

// ---------------- join link ----------------

function JoinLink() {
  const { code = "" } = useParams();
  const nav = useNavigate();
  const [preview, setPreview] = useState<{ tripName: string; members: string[] } | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.joinPreview(code).then(setPreview).catch((e) => setError(errMsg(e)));
  }, [code]);

  async function join(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.joinTrip(code, name);
      nav(`/t/${r.trip.id}`, { replace: true });
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <p className="eyebrow">You're invited to a tab</p>
      <h2 className="big">{preview?.tripName ?? "…"}</h2>
      {preview && <p className="muted">{preview.members.join(", ")} {preview.members.length === 1 ? "is" : "are"} already in.</p>}
      <form onSubmit={join} className="form">
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Cho" required maxLength={40} autoFocus />
        </label>
        <button className="btn primary" disabled={busy || !preview}>{busy ? "Joining…" : "Join tab"}</button>
      </form>
      <ErrorLine error={error} />
    </section>
  );
}

// ---------------- trip ----------------

function TripPage({ health }: { health: Health | null }) {
  const { tripId = "" } = useParams();
  const [view, setView] = useState<TripView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState<Obligation | null>(null);
  const token = getToken(tripId);

  const load = useCallback(async () => {
    try {
      setView(await api.trip(tripId));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [tripId]);

  useEffect(() => {
    if (!token) return;
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 4000);
    return () => clearInterval(t);
  }, [load, token]);

  if (!token)
    return (
      <Notice title="Not signed in to this tab here">
        Your place in a tab lives on the device you joined from. Ask someone in the group for the join link and join again.
      </Notice>
    );
  if (!view) return error ? <Notice title="Couldn't load the tab">{error}</Notice> : <p className="muted center">Loading…</p>;

  const names = new Map(view.members.map((m) => [m.id, m.displayName] as const));
  const nameOf = (id: string) => (id === view.me.id ? "You" : names.get(id) ?? "Someone");
  const shareUrl = `${location.origin}/j/${view.trip.joinCode}`;

  return (
    <>
      <section className="trip-head">
        <p className="eyebrow">Tab · testnet CKB</p>
        <h1>{view.trip.name}</h1>
        <div className="chips">
          {view.members.map((m) => (
            <span key={m.id} className={`chip ${m.id === view.me.id ? "me" : ""}`}>{m.displayName}{m.id === view.me.id ? " (you)" : ""}</span>
          ))}
        </div>
        <div className="share">
          <div>
            <span className="muted small">Invite link</span>
            <code className="mono">{shareUrl.replace(/^https?:\/\//, "")}</code>
          </div>
          <CopyButton text={shareUrl} label="Copy link" />
        </div>
      </section>

      <Position view={view} nameOf={nameOf} />

      <ReceiptForm view={view} onAdded={load} />

      <Obligations view={view} nameOf={nameOf} onPay={setPaying} />

      <Payments view={view} nameOf={nameOf} />

      {paying && (
        <PayPanel
          tripId={tripId}
          obligation={paying}
          creditor={names.get(paying.toMemberId) ?? "them"}
          mode={health?.fiberMode ?? "mock"}
          onClose={() => {
            setPaying(null);
            load();
          }}
        />
      )}
      <ErrorLine error={error} />
    </>
  );
}

function Position({ view, nameOf }: { view: TripView; nameOf: (id: string) => string }) {
  const me = view.me.id;
  let owe = 0n,
    owed = 0n;
  for (const n of view.nets) {
    if (n.debtorId === me) owe += BigInt(n.amountMinor);
    if (n.creditorId === me) owed += BigInt(n.amountMinor);
  }
  return (
    <section className="card">
      <h2>Where things stand</h2>
      {view.receipts.length === 0 ? (
        <p className="muted">No receipts yet. When someone pays for the group, they add it below.</p>
      ) : (
        <>
          <div className="totals">
            <div className={owe > 0n ? "neg" : ""}>
              <span>You owe</span>
              <strong className="num">{ckb(owe.toString())}</strong>
            </div>
            <div className={owed > 0n ? "pos" : ""}>
              <span>You're owed</span>
              <strong className="num">{ckb(owed.toString())}</strong>
            </div>
          </div>
          {view.nets.length === 0 ? (
            <p className="settled">Everyone is even.</p>
          ) : (
            <ul className="nets">
              {view.nets.map((n) => (
                <li key={`${n.debtorId}-${n.creditorId}`}>
                  <span>
                    <b>{nameOf(n.debtorId)}</b> {n.debtorId === me ? "owe" : "owes"} <b>{nameOf(n.creditorId)}</b>
                  </span>
                  <span className="num">{ckb(n.amountMinor)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">Netted view: debts in both directions between two people cancel out. Shares are paid one receipt at a time below.</p>
        </>
      )}
    </section>
  );
}

function ReceiptForm({ view, onAdded }: { view: TripView; onAdded: () => void }) {
  const [memo, setMemo] = useState("");
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<"equal" | "exact">("equal");
  const [exact, setExact] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alone = view.members.length < 2;

  const preview = useMemo(() => {
    try {
      const total = BigInt(parseDisplayAmount(amount || "0"));
      if (mode === "exact") {
        let sum = 0n;
        for (const m of view.members) sum += BigInt(parseDisplayAmount(exact[m.id] || "0"));
        const left = total - sum;
        return left === 0n ? "Shares add up." : left > 0n ? `${formatMinor(left.toString())} CKB still to assign.` : `${formatMinor((-left).toString())} CKB too much.`;
      }
      if (total === 0n) return null;
      const n = BigInt(view.members.length);
      return `About ${formatMinor((total / n).toString())} CKB each, exact to the shannon.`;
    } catch {
      return null;
    }
  }, [amount, mode, exact, view.members]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    let totalMinor: string;
    try {
      totalMinor = parseDisplayAmount(amount);
    } catch (err) {
      return setError(errMsg(err));
    }
    let shares: { memberId: string; amountMinor: string }[] | undefined;
    if (mode === "exact") {
      try {
        shares = view.members.map((m) => ({ memberId: m.id, amountMinor: parseDisplayAmount(exact[m.id] || "0") }));
      } catch (err) {
        return setError(errMsg(err));
      }
    }
    setBusy(true);
    try {
      await api.addReceipt(view.trip.id, { totalMinor, memo, splitMode: mode, shares });
      setMemo("");
      setAmount("");
      setExact({});
      onAdded();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>I paid for something</h2>
      {alone ? (
        <p className="muted">Send the invite link first. You need at least one other person to split with.</p>
      ) : (
        <form onSubmit={submit} className="form">
          <div className="row">
            <label className="grow">
              What for
              <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Dinner" required maxLength={120} />
            </label>
            <label className="amount">
              Amount (CKB)
              <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="10" inputMode="decimal" required className="num" />
            </label>
          </div>
          <div className="seg" role="radiogroup" aria-label="Split">
            <button type="button" role="radio" aria-checked={mode === "equal"} className={mode === "equal" ? "on" : ""} onClick={() => setMode("equal")}>Split equally</button>
            <button type="button" role="radio" aria-checked={mode === "exact"} className={mode === "exact" ? "on" : ""} onClick={() => setMode("exact")}>Exact amounts</button>
          </div>
          {mode === "exact" && (
            <div className="exact">
              {view.members.map((m: PublicMember) => (
                <label key={m.id} className="exact-row">
                  <span>{m.id === view.me.id ? `${m.displayName} (you)` : m.displayName}</span>
                  <input value={exact[m.id] ?? ""} onChange={(e) => setExact({ ...exact, [m.id]: e.target.value })} placeholder="0" inputMode="decimal" className="num" />
                </label>
              ))}
            </div>
          )}
          {preview && <p className="muted small">{preview}</p>}
          <button className="btn primary" disabled={busy}>{busy ? "Adding…" : "Add receipt"}</button>
          <ErrorLine error={error} />
        </form>
      )}
    </section>
  );
}

function Obligations({ view, nameOf, onPay }: { view: TripView; nameOf: (id: string) => string; onPay: (o: Obligation) => void }) {
  if (view.receipts.length === 0) return null;
  const pending = new Set(view.payments.filter((p) => p.status === "pending").map((p) => p.obligationId));
  const paidHash = new Map(view.payments.filter((p) => p.status === "succeeded").map((p) => [p.obligationId, p] as const));
  return (
    <section className="card">
      <h2>Receipts</h2>
      <ul className="receipts">
        {[...view.receipts].reverse().map((r) => {
          const obs = view.obligations.filter((o) => o.receiptId === r.id);
          return (
            <li key={r.id} className="receipt">
              <div className="receipt-head">
                <div>
                  <strong>{r.memo}</strong>
                  <span className="muted small">
                    paid by {nameOf(r.paidByMemberId)} · {r.splitMode === "equal" ? "split equally" : "exact amounts"}
                  </span>
                </div>
                <span className="num">{ckb(r.totalMinor)}</span>
              </div>
              <ul className="obs">
                {obs.length === 0 && <li className="muted small">Nobody owes anything for this one.</li>}
                {obs.map((o) => {
                  const mine = o.fromMemberId === view.me.id;
                  const paid = paidHash.get(o.id);
                  return (
                    <li key={o.id} className={`ob ${o.status}`}>
                      <span>
                        {nameOf(o.fromMemberId)} → {nameOf(o.toMemberId)}
                      </span>
                      <span className="num">{formatMinor(o.amountMinor)}</span>
                      {o.status === "paid" ? (
                        <span className="paid-tag" title={paid?.paymentHash ?? ""}>Paid{paid?.mode === "mock" ? " (mock)" : ""}</span>
                      ) : pending.has(o.id) ? (
                        <span className="pending-tag">Paying…</span>
                      ) : mine ? (
                        <button className="btn primary small" onClick={() => onPay(o)}>Pay</button>
                      ) : (
                        <span className="open-tag">Open</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Payments({ view, nameOf }: { view: TripView; nameOf: (id: string) => string }) {
  const done = view.payments.filter((p) => p.status !== "pending");
  if (done.length === 0) return null;
  const obs = new Map(view.obligations.map((o) => [o.id, o] as const));
  return (
    <section className="card">
      <h2>Payments</h2>
      <ul className="payments">
        {[...done].reverse().map((p) => {
          const o = obs.get(p.obligationId);
          return (
            <li key={p.id}>
              <div className="pay-line">
                <span>
                  {o ? `${nameOf(o.fromMemberId)} → ${nameOf(o.toMemberId)}` : "Payment"} · <span className="num">{ckb(p.amountMinor)}</span>
                </span>
                <span className={`status ${p.status}`}>{p.status === "succeeded" ? "Settled" : "Failed"}</span>
              </div>
              {p.paymentHash && (
                <div className="hash-line">
                  <code className="mono">{short(p.paymentHash, 14, 10)}</code>
                  {p.mode === "mock" ? <span className="tag mock">mock</span> : <span className="tag live">fiber testnet</span>}
                  <CopyButton text={p.paymentHash} />
                </div>
              )}
              {p.status === "failed" && p.error && <p className="muted small">{p.error}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------- pay panel ----------------

type Stage = "confirm" | "paying" | "done" | "failed";

function PayPanel({ tripId, obligation, creditor, mode, onClose }: { tripId: string; obligation: Obligation; creditor: string; mode: "mock" | "live"; onClose: () => void }) {
  const [stage, setStage] = useState<Stage>("confirm");
  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const amount = formatMinor((BigInt(obligation.amountMinor) - BigInt(obligation.settledMinor)).toString());

  useEffect(() => {
    if (stage !== "paying") return;
    const t = setInterval(() => setTick((x) => x + 1), 700);
    return () => clearInterval(t);
  }, [stage]);

  async function pay() {
    setStage("paying");
    setError(null);
    try {
      const r = await api.pay(tripId, obligation.id);
      let p = r.data.payment;
      setPayment(p);
      while (p.status === "pending" && alive.current) {
        await new Promise((res) => setTimeout(res, 2000));
        p = await api.payment(tripId, p.id);
        setPayment(p);
      }
      setStage(p.status === "succeeded" ? "done" : "failed");
      if (p.status === "failed") setError(p.error);
    } catch (e) {
      const body = (e as ApiError).body;
      if (body?.payment) setPayment(body.payment);
      setError(errMsg(e));
      setStage("failed");
    }
  }

  const steps = [
    { label: `Invoice from ${creditor}'s node`, done: !!payment?.invoiceAddress || stage === "done" },
    { label: "Payment sent over Fiber", done: !!payment?.paymentHash && (stage === "done" || payment?.status !== "pending") },
    { label: "Settled", done: stage === "done" },
  ];
  const activeStep = stage === "paying" ? Math.min(Math.floor(tick / 3), 2) : -1;

  return (
    <div className="sheet-backdrop" onClick={stage === "paying" ? undefined : onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Pay your share" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>Pay {creditor}</h2>
          {stage !== "paying" && (
            <button className="btn ghost small" onClick={onClose} aria-label="Close">Close</button>
          )}
        </div>
        <div className="pay-amount">
          <span className="num">{amount}</span> <span>CKB</span>
        </div>
        <p className="muted small center">{mode === "live" ? "Sent from your Fiber node to theirs on CKB testnet." : "Simulated payment. This deployment runs in mock mode."}</p>

        {stage === "confirm" && (
          <button className="btn primary wide" onClick={pay}>Pay {amount} CKB</button>
        )}

        {stage !== "confirm" && (
          <ol className="steps">
            {steps.map((s, i) => (
              <li key={s.label} className={s.done ? "done" : stage === "paying" && i === activeStep ? "active" : ""}>
                <span className="step-dot" />
                {s.label}
              </li>
            ))}
          </ol>
        )}

        {payment?.invoiceAddress && (
          <div className="kv">
            <span>Invoice</span>
            <code className="mono">{short(payment.invoiceAddress, 16, 10)}</code>
            <CopyButton text={payment.invoiceAddress} />
          </div>
        )}

        {payment?.paymentHash && (
          <div className={`hash-hero ${stage === "done" ? "ok" : ""}`}>
            <span className="eyebrow">
              Payment hash {payment.mode === "mock" ? <span className="tag mock">mock</span> : <span className="tag live">fiber testnet</span>}
            </span>
            <code className="mono">{payment.paymentHash}</code>
            <CopyButton text={payment.paymentHash} label="Copy hash" />
          </div>
        )}

        {stage === "done" && (
          <p className="settled center">
            Paid. {payment?.feeMinor && payment.feeMinor !== "0" ? `Routing fee ${formatMinor(payment.feeMinor)} CKB.` : "No routing fee."}
          </p>
        )}
        {stage === "failed" && <ErrorLine error={error ?? "The payment didn't go through."} />}
        {stage === "failed" && (
          <button className="btn wide" onClick={onClose}>Back to the tab</button>
        )}
      </div>
    </div>
  );
}
