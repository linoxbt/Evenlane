import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Route, Routes, useNavigate, useParams } from "react-router-dom";
import type { Obligation, Payment, PublicMember, TripView } from "@evenlane/shared";
import { formatMinor, parseDisplayAmount } from "@evenlane/ledger";
import { api, ApiError, forget, getToken, savedTrips, type JoinPreview } from "./api.ts";

type Health = { fiberMode: "mock" | "live"; liveProofHash: string | null };
/** Where the real testnet payment is written up (fnn version, channel, hashes, get_payment output). */
const PROOF_URL = "https://github.com/linoxbt/Evenlane/blob/main/docs/demo-notes.md";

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
        {health?.fiberMode === "live" ? (
          <>Each share is a Fiber payment from the debtor's node to the payer's node on CKB testnet. Evenlane keeps the tab and never pools money. In this demo the hub drives both demo nodes.</>
        ) : (
          <>This deployment simulates payments (mock mode), so no money moves here. The real Fiber testnet payment is shown in the video and written up in the demo notes.</>
        )}
        {health?.fiberMode === "mock" && health.liveProofHash && (
          <div className="proof">
            Live testnet proof: <a href={PROOF_URL} target="_blank" rel="noreferrer"><code>{health.liveProofHash}</code></a>
          </div>
        )}
      </footer>
    </div>
  );
}

function ModeBadge({ health }: { health: Health | null }) {
  if (!health) return null;
  const live = health.fiberMode === "live";
  const badge = (
    <span className={`mode ${live ? "live" : "mock"}`} title={live ? "Payments go over real Fiber testnet channels" : "Payments are simulated on this deployment. Tap for the live testnet proof."}>
      <span className="dot" />
      {live ? "LIVE · testnet" : "MOCK"}
    </span>
  );
  if (!live && health.liveProofHash) {
    return (
      <a href={PROOF_URL} target="_blank" rel="noreferrer" className="mode-link" aria-label="Mock mode. Open the live testnet proof">
        {badge}
      </a>
    );
  }
  return badge;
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
/** Stored payment errors look like "CODE: sentence"; show the sentence. */
const friendlyError = (s: string) => s.replace(/^[A-Z_]+:\s*/, "");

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
      // Already in this tab on this device? Open it instead of joining twice.
      const preview = await api.joinPreview(code);
      if (getToken(preview.tripId)) return nav(`/t/${preview.tripId}`);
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
  const [preview, setPreview] = useState<JoinPreview | null>(null);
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

  if (preview && getToken(preview.tripId)) {
    return (
      <Notice title="You're already in this tab">
        This device already has a place in <b>{preview.tripName}</b>. <Link to={`/t/${preview.tripId}`}>Open the tab</Link>.
      </Notice>
    );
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
  const [gone, setGone] = useState<string | null>(null);
  const nav = useNavigate();
  const token = getToken(tripId);

  const load = useCallback(async () => {
    try {
      setView(await api.trip(tripId));
      setError(null);
    } catch (e) {
      // The token no longer works (left the tab, or the hub was reset): stop polling and say so.
      if (e instanceof ApiError && e.status === 401) {
        forget(tripId);
        setGone(e.message);
        return;
      }
      setError(errMsg(e));
    }
  }, [tripId]);

  useEffect(() => {
    if (!token || gone) return;
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 4000);
    return () => clearInterval(t);
  }, [load, token, gone]);

  if (gone) return <Notice title="You're no longer in this tab">{gone} <Link to="/">Back to your tabs</Link>.</Notice>;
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
          {view.members.filter((m) => !m.leftAt).map((m) => (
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

      <LeaveTab
        view={view}
        onLeft={() => nav("/", { replace: true })}
      />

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
                <li key={`${n.debtorId}-${n.creditorId}-${n.obligationIds.join(",")}`}>
                  <span>
                    <b>{nameOf(n.debtorId)}</b> {n.debtorId === me ? "owe" : "owes"} <b>{nameOf(n.creditorId)}</b>
                    {n.paying && <span className="muted"> · payment in progress</span>}
                  </span>
                  <span className="num">{ckb(n.amountMinor)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">Debts in both directions between two people cancel out automatically, so what is left to pay matches this summary. A share with a payment in progress is listed on its own until the payment finishes. Each remaining share is paid below.</p>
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
  /** Equal split: members left out of this receipt (everyone shares by default). */
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = view.members.filter((m) => !m.leftAt);
  const sharing = people.filter((m) => !excluded.has(m.id));
  const alone = people.length < 2;

  const preview = useMemo(() => {
    try {
      const total = BigInt(parseDisplayAmount(amount || "0"));
      if (mode === "exact") {
        let sum = 0n;
        for (const m of people) sum += BigInt(parseDisplayAmount(exact[m.id] || "0"));
        const left = total - sum;
        return left === 0n ? "Shares add up." : left > 0n ? `${formatMinor(left.toString())} CKB still to assign.` : `${formatMinor((-left).toString())} CKB too much.`;
      }
      if (total === 0n || sharing.length === 0) return null;
      const n = BigInt(sharing.length);
      return `About ${formatMinor((total / n).toString())} CKB each for ${sharing.length} ${sharing.length === 1 ? "person" : "people"}, exact to the shannon.`;
    } catch {
      return null;
    }
  }, [amount, mode, exact, people, sharing]);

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
    let participants: string[] | undefined;
    if (mode === "exact") {
      try {
        shares = people.map((m) => ({ memberId: m.id, amountMinor: parseDisplayAmount(exact[m.id] || "0") }));
      } catch (err) {
        return setError(errMsg(err));
      }
    } else {
      if (sharing.length === 0) return setError("Pick at least one person to share this receipt.");
      if (excluded.size > 0) participants = sharing.map((m) => m.id);
    }
    setBusy(true);
    try {
      await api.addReceipt(view.trip.id, { totalMinor, memo, splitMode: mode, shares, participants });
      setMemo("");
      setAmount("");
      setExact({});
      setExcluded(new Set());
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
          {mode === "equal" && (
            <fieldset className="who">
              <legend className="muted small">Who shares this?</legend>
              {people.map((m: PublicMember) => (
                <label key={m.id} className="who-row">
                  <input
                    type="checkbox"
                    checked={!excluded.has(m.id)}
                    onChange={(e) => {
                      const next = new Set(excluded);
                      if (e.target.checked) next.delete(m.id);
                      else next.add(m.id);
                      setExcluded(next);
                    }}
                  />
                  <span>{m.id === view.me.id ? `${m.displayName} (you)` : m.displayName}</span>
                </label>
              ))}
            </fieldset>
          )}
          {mode === "exact" && (
            <div className="exact">
              {people.map((m: PublicMember) => (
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
                  const offset = BigInt(o.offsetMinor ?? "0");
                  const left = BigInt(o.amountMinor) - BigInt(o.settledMinor);
                  return (
                    <li key={o.id} className={`ob ${o.status}`}>
                      <span>
                        {nameOf(o.fromMemberId)} → {nameOf(o.toMemberId)}
                        {offset > 0n && (
                          <span className="muted small block">
                            {formatMinor(offset.toString())} cancelled out against a debt the other way
                            {o.status === "open" ? `, ${formatMinor(left.toString())} left` : ""}
                          </span>
                        )}
                      </span>
                      <span className="num">{formatMinor(o.amountMinor)}</span>
                      {o.status === "paid" ? (
                        paid ? (
                          <span className="paid-tag" title={paid.paymentHash ?? ""}>Paid{paid.mode === "mock" ? " (mock)" : ""}</span>
                        ) : (
                          <span className="paid-tag" title="Cancelled out against what they owe you. No payment needed.">Cancelled out</span>
                        )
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
  const done = view.payments;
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
                <span className={`status ${p.status}`}>{p.status === "succeeded" ? "Settled" : p.status === "pending" ? "Checking" : "Failed"}</span>
              </div>
              {p.paymentHash && (
                <div className="hash-line">
                  <code className="mono">{short(p.paymentHash, 14, 10)}</code>
                  {p.mode === "mock" ? <span className="tag mock">mock</span> : <span className="tag live">fiber testnet</span>}
                  <CopyButton text={p.paymentHash} />
                </div>
              )}
              {p.status === "failed" && p.error && <p className="muted small">{friendlyError(p.error)}</p>}
              {p.status === "succeeded" && p.error && <p className="muted small">{friendlyError(p.error)}</p>}
              {p.status === "pending" &&
                (p.needsOperator ? (
                  <p className="muted small">This payment is taking much longer than usual. Whoever runs this Evenlane hub has been alerted to check it on the Fiber node. Don't pay this share again in the meantime.</p>
                ) : (
                  <p className="muted small">Waiting for the Fiber node to confirm. This updates by itself.</p>
                ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function LeaveTab({ view, onLeft }: { view: TripView; onLeft: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const me = view.me.id;
  const open = view.obligations.some((o) => o.status === "open" && (o.fromMemberId === me || o.toMemberId === me));
  return (
    <section className="leave">
      {!confirm ? (
        <button type="button" className="btn ghost small" onClick={() => setConfirm(true)}>Leave this tab</button>
      ) : open ? (
        <p className="muted small">You can leave once everything you owe and are owed here is settled.</p>
      ) : (
        <div className="leave-confirm">
          <span className="small">Leave {view.trip.name}? Your name stays on past receipts.</span>
          <button
            type="button"
            className="btn small"
            onClick={async () => {
              try {
                await api.leave(view.trip.id);
                onLeft();
              } catch (e) {
                setError(errMsg(e));
              }
            }}
          >
            Leave
          </button>
          <button type="button" className="btn ghost small" onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      )}
      <ErrorLine error={error} />
    </section>
  );
}

// ---------------- pay panel ----------------

type Stage = "confirm" | "paying" | "done" | "failed" | "waiting";
const POLL_GIVE_UP_MS = 10 * 60_000;

function PayPanel({ tripId, obligation, creditor, mode, onClose }: { tripId: string; obligation: Obligation; creditor: string; mode: "mock" | "live"; onClose: () => void }) {
  const [stage, setStage] = useState<Stage>("confirm");
  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const amountMinor = (BigInt(obligation.amountMinor) - BigInt(obligation.settledMinor)).toString();
  const amount = formatMinor(amountMinor);

  function finish(p: Payment) {
    setPayment(p);
    if (p.status === "succeeded") setStage("done");
    else if (p.status === "failed") {
      setStage("failed");
      setError(p.error ? friendlyError(p.error) : "The payment didn't go through.");
    }
  }

  async function pay() {
    setStage("paying");
    setError(null);
    setNote(null);
    let p: Payment;
    try {
      p = (await api.pay(tripId, obligation.id, amountMinor)).data.payment;
    } catch (e) {
      const err = e as ApiError;
      if (err.body?.payment) setPayment(err.body.payment);
      setStage("failed");
      setError(
        err.code === "NETWORK" || err.code === "TIMEOUT"
          ? "The connection dropped while starting the payment. Close this and check the tab: it shows whether a payment is in flight. Paying again is safe; Evenlane never sends the same share twice."
          : errMsg(e),
      );
      return;
    }
    finish(p);
    // Still going: poll the hub (which asks the node) until there is a final answer.
    const startedAt = Date.now();
    let delay = 2000;
    while (p.status === "pending" && alive.current) {
      if (Date.now() - startedAt > POLL_GIVE_UP_MS) {
        setStage("waiting");
        return;
      }
      await new Promise((res) => setTimeout(res, delay));
      if (!alive.current) return;
      try {
        p = await api.payment(tripId, p.id);
        setNote(null);
        delay = 2000;
        finish(p);
      } catch {
        // A network blip is not a failed payment. Keep checking, more slowly.
        setNote("Connection hiccup. Still checking…");
        delay = Math.min(delay * 2, 15_000);
      }
    }
  }

  const succeeded = payment?.status === "succeeded";
  const steps = [
    { label: `Invoice from ${creditor}'s node`, done: !!payment?.invoiceAddress || succeeded },
    { label: mode === "live" ? "Sending over Fiber" : "Sending (simulated)", done: succeeded },
    { label: "Settled", done: succeeded },
  ];
  const activeStep = stage === "paying" ? steps.findIndex((x) => !x.done) : -1;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Pay your share" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>Pay {creditor}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="Close">
            {stage === "paying" ? "Close (keeps going)" : "Close"}
          </button>
        </div>
        <div className="pay-amount">
          <span className="num">{amount}</span> <span>CKB</span>
        </div>
        <p className="muted small center">{mode === "live" ? "Sent from your Fiber node to theirs on CKB testnet." : "Simulated payment. This deployment runs in mock mode."}</p>

        {stage === "confirm" && (
          <button className="btn primary wide" onClick={pay}>Pay {amount} CKB</button>
        )}

        {stage !== "confirm" && (
          <ol className="steps" aria-live="polite">
            {steps.map((x, i) => (
              <li key={x.label} className={x.done ? "done" : i === activeStep ? "active" : ""}>
                <span className="step-dot" />
                {x.label}
              </li>
            ))}
          </ol>
        )}
        {note && <p className="muted small center">{note}</p>}
        {stage === "waiting" && (
          <p className="muted small center">The node hasn't confirmed yet. It's safe to close this; the tab updates by itself when it does.</p>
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
