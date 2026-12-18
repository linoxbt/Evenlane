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
            <Icon name="split" />
          </span>
          Evenlane
        </Link>
        <div className="topbar-right">
          <ModeBadge health={health} />
        </div>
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
          <>Every share settles as a real Fiber payment over a CKB testnet channel. In this hosted demo the tab's organizer is paid on one demo Fiber node and guests pay from the other, and the server drives both nodes for you, so guests pay the organizer (not each other). Testnet CKB only: no real money.</>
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

const ICONS: Record<string, ReactNode> = {
  split: <path d="M12 21v-7m0 0L6 8m6 6 6-6M6 8V4m0 4H2m4 0h0m12 0V4m0 4h4" />,
  users: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
      <path d="M16 5.2a3 3 0 0 1 0 5.6M18 14c2 .8 3 2.7 3 6" />
    </>
  ),
  receipt: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
      <path d="M9 8h6M9 12h6" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  arrow: <path d="M5 12h14m-6-6 6 6-6 6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
};

function Icon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICONS[name]}
    </svg>
  );
}

const TINTS = ["peach", "butter", "sky", "lilac", "mint", "rose"] as const;
const tintOf = (key: string) => {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
};
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join("") || "?";

function Avatar({ name, id, size = "md" }: { name: string; id?: string; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={`avatar ${size} ${tintOf(id ?? name)}`} aria-hidden>
      {initials(name)}
    </span>
  );
}

/** Big balance figure: whole CKB large, the shannon digits smaller. */
function Amount({ minor, className = "" }: { minor: string; className?: string }) {
  const [whole, frac] = formatMinor(minor).split(".");
  return (
    <span className={`amount-fig ${className}`}>
      <span className="whole">{whole}</span>
      {frac && <span className="frac">.{frac}</span>}
      <span className="unit">CKB</span>
    </span>
  );
}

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
  const [tab, setTab] = useState<"create" | "join">("create");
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
      <section className="landing">
        <div className="landing-copy">
          <span className="pill-note">
            <Icon name="bolt" size={14} /> Shares settle over Fiber Network · CKB testnet
          </span>
          <h1>
            Share the trip. <em>Settle every share in seconds.</em>
          </h1>
          <p className="lede">
            One person pays. Evenlane splits it to the last shannon, and each friend pays their share straight to whoever paid, over a Fiber payment channel. No pooled wallet, no IOUs.
          </p>

          <div className="start card">
            <div className="seg" role="tablist" aria-label="Start or join">
              <button type="button" role="tab" aria-selected={tab === "create"} className={tab === "create" ? "on" : ""} onClick={() => setTab("create")}>Start a tab</button>
              <button type="button" role="tab" aria-selected={tab === "join"} className={tab === "join" ? "on" : ""} onClick={() => setTab("join")}>Join with a code</button>
            </div>
            {tab === "create" ? (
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
            ) : (
              <form onSubmit={join} className="form">
                <label>
                  Join code
                  <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="7KQ2M9XH4D" required className="mono" autoCapitalize="characters" />
                </label>
                <label>
                  Your name
                  <input value={joinName} onChange={(e) => setJoinName(e.target.value)} placeholder="Bao" required maxLength={40} />
                </label>
                <button className="btn primary" disabled={busy !== null}>{busy === "join" ? "Joining…" : "Join tab"}</button>
              </form>
            )}
            <ErrorLine error={error} />
          </div>

          <div className="trust">
            <span className="avatar-stack">
              <Avatar name="Ada" id="a" size="sm" />
              <Avatar name="Bao" id="b" size="sm" />
              <Avatar name="Cho" id="c" size="sm" />
            </span>
            Exact splits, no rounding drift. The payment hash is the receipt.
          </div>
        </div>

        <div className="landing-art" aria-hidden>
          <div className="shape mint" />
          <div className="shape butter" />
          <div className="phone">
            <div className="phone-notch" />
            <div className="phone-body">
              <div className="ph-hello">
                <Avatar name="Ada" id="a" size="sm" />
                <div>
                  <b>Hi, Ada</b>
                  <span>Lisbon weekend</span>
                </div>
              </div>
              <div className="ph-owed">
                <span>You're owed in total</span>
                <strong>6.66666666 <small>CKB</small></strong>
                <div className="ph-owed-foot">
                  <span className="avatar-stack">
                    <Avatar name="Bao" id="b" size="sm" />
                    <Avatar name="Cho" id="c" size="sm" />
                  </span>
                  <span>from 2 friends</span>
                  <span className="ph-btn">Settle up</span>
                </div>
              </div>
              <div className="ph-tiles">
                <div className="butter">
                  <span>You owe</span>
                  <b>0 CKB</b>
                </div>
                <div className="mint">
                  <span>Settled</span>
                  <b>3 shares</b>
                </div>
              </div>
              <div className="ph-list-head">Receipts</div>
              {[
                ["Dinner at Taberna", "3 people · split equally", "+6.67", "pos", "butter"],
                ["Taxi to Belém", "2 people · Bao paid", "−1.50", "neg", "sky"],
                ["Tram day passes", "3 people · exact", "+4.20", "pos", "lilac"],
                ["Pastéis", "3 people", "Settled", "", "peach"],
              ].map(([t, s, a, c, tint]) => (
                <div className="ph-row" key={t}>
                  <span className={`ph-ico ${tint}`}>
                    <Icon name="receipt" size={14} />
                  </span>
                  <div>
                    <b>{t}</b>
                    <span>{s}</span>
                  </div>
                  <em className={c}>{a}</em>
                </div>
              ))}
            </div>
          </div>
          <div className="float toast">
            <span className="tick">
              <Icon name="check" size={16} />
            </span>
            <div>
              <span>Bao paid you</span>
              <b>+3.33333333 CKB</b>
            </div>
          </div>
          <div className="float pill">
            <Icon name="split" size={16} /> Split 3 ways
          </div>
          <div className="float hash">
            <span>payment hash</span>
            <code>0xe91e…a912</code>
            <i>testnet ✓</i>
          </div>
        </div>
      </section>

      {trips.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2>Your tabs</h2>
          </div>
          <ul className="rows">
            {trips.map((t) => (
              <li key={t.id}>
                <Link to={`/t/${t.id}`} className="row-link">
                  <span className={`row-ico ${tintOf(t.id)}`}>
                    <Icon name="users" />
                  </span>
                  <span className="row-main">
                    <b>{t.name}</b>
                    <span>as {t.me}</span>
                  </span>
                  <Icon name="arrow" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="how">
        <div className="how-step">
          <span className="how-ico butter"><Icon name="link" /></span>
          <b>Start a tab</b>
          <p>Name the trip and send the link to your group. Everyone joins from their own phone.</p>
        </div>
        <div className="how-step">
          <span className="how-ico mint"><Icon name="receipt" /></span>
          <b>Add what you paid</b>
          <p>Split equally or by exact amounts. Debts that run both ways cancel out automatically.</p>
        </div>
        <div className="how-step">
          <span className="how-ico sky"><Icon name="bolt" /></span>
          <b>Settle over Fiber</b>
          <p>Each person pays their share in one tap. The Fiber payment hash is shown to both of you.</p>
        </div>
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
    <section className="card invite">
      <span className="invite-ico"><Icon name="users" size={22} /></span>
      <p className="eyebrow">You're invited to a tab</p>
      <h2 className="big">{preview?.tripName ?? "…"}</h2>
      {preview && (
        <div className="invite-who">
          <span className="avatar-stack">
            {preview.members.slice(0, 5).map((m, i) => (
              <Avatar key={`${m}-${i}`} name={m} id={`${m}-${i}`} size="sm" />
            ))}
          </span>
          <span className="muted">
            {preview.members.join(", ")} {preview.members.length === 1 ? "is" : "are"} already in.
          </span>
        </div>
      )}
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
  const formRef = useRef<HTMLElement>(null!);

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
  if (!view) return error ? <Notice title="Couldn't load the tab">{error}</Notice> : <p className="muted center loading">Loading…</p>;

  const names = new Map(view.members.map((m) => [m.id, m.displayName] as const));
  const nameOf = (id: string) => (id === view.me.id ? "You" : names.get(id) ?? "Someone");
  const shareUrl = `${location.origin}/j/${view.trip.joinCode}`;
  const pendingObs = new Set(view.payments.filter((p) => p.status === "pending").map((p) => p.obligationId));
  const nextToPay = view.obligations.find((o) => o.fromMemberId === view.me.id && o.status === "open" && !pendingObs.has(o.id));
  const active = view.members.filter((m) => !m.leftAt);

  return (
    <>
      <section className="trip-head">
        <div className="hello">
          <Avatar name={view.me.displayName} id={view.me.id} size="lg" />
          <div>
            <span className="muted small">Hi, {view.me.displayName}</span>
            <h1>{view.trip.name}</h1>
          </div>
        </div>
      </section>

      <Position view={view} nameOf={nameOf} onSettle={nextToPay ? () => setPaying(nextToPay) : undefined} />

      <section className="card people">
        <div className="card-head">
          <h2>People</h2>
          <span className="muted small">{active.length} in this tab</span>
        </div>
        <div className="chips">
          {active.map((m) => (
            <span key={m.id} className={`chip ${m.id === view.me.id ? "me" : ""}`}>
              <Avatar name={m.displayName} id={m.id} size="sm" />
              {m.displayName}
              {m.id === view.me.id ? " (you)" : ""}
            </span>
          ))}
        </div>
        <div className="share">
          <span className="share-ico"><Icon name="link" /></span>
          <div>
            <span className="muted small">Invite link</span>
            <code className="mono">{shareUrl.replace(/^https?:\/\//, "")}</code>
          </div>
          <CopyButton text={shareUrl} label="Copy link" />
        </div>
      </section>

      <ReceiptForm view={view} onAdded={load} sectionRef={formRef} />

      <Obligations view={view} nameOf={nameOf} onPay={setPaying} />

      <Payments view={view} nameOf={nameOf} />

      <LeaveTab view={view} onLeft={() => nav("/", { replace: true })} />

      {active.length > 1 && (
        <button type="button" className="fab" aria-label="Add a receipt" onClick={() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
          <Icon name="plus" size={22} />
        </button>
      )}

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

function Position({ view, nameOf, onSettle }: { view: TripView; nameOf: (id: string) => string; onSettle?: () => void }) {
  const me = view.me.id;
  let owe = 0n,
    owed = 0n;
  const counterparties = new Set<string>();
  for (const n of view.nets) {
    if (n.debtorId === me) {
      owe += BigInt(n.amountMinor);
      counterparties.add(n.creditorId);
    }
    if (n.creditorId === me) {
      owed += BigInt(n.amountMinor);
      counterparties.add(n.debtorId);
    }
  }
  const settled = view.obligations.filter((o) => o.status === "paid").length;
  const names = new Map(view.members.map((m) => [m.id, m.displayName] as const));
  const hero = owed > 0n ? "owed" : owe > 0n ? "owe" : "even";
  const others = [...counterparties];

  return (
    <>
      <section className={`balance ${hero}`}>
        <span className="balance-label">
          {view.receipts.length === 0 ? "Nothing on the tab yet" : hero === "owed" ? "You're owed in total" : hero === "owe" ? "You owe in total" : "You're all square"}
        </span>
        <Amount minor={(hero === "owe" ? owe : owed).toString()} className="hero-fig" />
        <div className="balance-foot">
          {others.length > 0 ? (
            <>
              <span className="avatar-stack">
                {others.slice(0, 4).map((id) => (
                  <Avatar key={id} name={names.get(id) ?? "?"} id={id} size="sm" />
                ))}
              </span>
              <span className="small">
                {hero === "owed" ? "from" : "to"} {others.length} {others.length === 1 ? "friend" : "friends"}
              </span>
            </>
          ) : (
            <span className="small">{view.receipts.length === 0 ? "Add the first receipt below." : "Nothing left to pay."}</span>
          )}
          {onSettle && (
            <button type="button" className="btn dark small" onClick={onSettle}>
              Settle up
            </button>
          )}
        </div>
      </section>

      <div className="tiles">
        <div className={`tile butter ${owe > 0n ? "neg" : ""}`}>
          <span>You owe</span>
          <strong className="num">{ckb(owe.toString())}</strong>
        </div>
        <div className={`tile mint ${owed > 0n ? "pos" : ""}`}>
          <span>You're owed</span>
          <strong className="num">{ckb(owed.toString())}</strong>
        </div>
      </div>

      {view.receipts.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2>Balances</h2>
            <span className="muted small">{settled} {settled === 1 ? "share" : "shares"} settled</span>
          </div>
          {view.nets.length === 0 ? (
            <p className="settled">
              <Icon name="check" size={16} /> Everyone is even.
            </p>
          ) : (
            <ul className="nets">
              {view.nets.map((n) => {
                const sign = n.creditorId === me ? "pos" : n.debtorId === me ? "neg" : "";
                return (
                  <li key={`${n.debtorId}-${n.creditorId}-${n.obligationIds.join(",")}`}>
                    <span className="pair" aria-hidden>
                      <Avatar name={names.get(n.debtorId) ?? "?"} id={n.debtorId} size="sm" />
                      <Avatar name={names.get(n.creditorId) ?? "?"} id={n.creditorId} size="sm" />
                    </span>
                    <span className="net-text">
                      <b>{nameOf(n.debtorId)}</b> {n.debtorId === me ? "owe" : "owes"} <b>{nameOf(n.creditorId)}</b>
                      {n.paying && <span className="muted small block">payment in progress</span>}
                    </span>
                    <span className={`num ${sign}`}>
                      {sign === "pos" ? "+" : sign === "neg" ? "−" : ""}
                      {ckb(n.amountMinor)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted small">Debts in both directions between two people cancel out automatically, so what is left to pay matches this summary. A share with a payment in progress is listed on its own until the payment finishes.</p>
        </section>
      )}
    </>
  );
}

function ReceiptForm({ view, onAdded, sectionRef }: { view: TripView; onAdded: () => void; sectionRef: React.RefObject<HTMLElement> }) {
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
    <section className="card add" ref={sectionRef}>
      <div className="card-head">
        <h2>
          <span className="h-ico"><Icon name="plus" size={16} /></span> I paid for something
        </h2>
      </div>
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
                  <Avatar name={m.displayName} id={m.id} size="sm" />
                  <span>{m.id === view.me.id ? `${m.displayName} (you)` : m.displayName}</span>
                </label>
              ))}
            </fieldset>
          )}
          {mode === "exact" && (
            <div className="exact">
              {people.map((m: PublicMember) => (
                <label key={m.id} className="exact-row">
                  <span className="exact-name">
                    <Avatar name={m.displayName} id={m.id} size="sm" />
                    {m.id === view.me.id ? `${m.displayName} (you)` : m.displayName}
                  </span>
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
      <div className="card-head">
        <h2>Receipts</h2>
        <span className="muted small">{view.receipts.length}</span>
      </div>
      <ul className="receipts">
        {[...view.receipts].reverse().map((r) => {
          const obs = view.obligations.filter((o) => o.receiptId === r.id);
          // Equal splits name their participants when not everyone shares; otherwise everyone in the tab when it was added shares.
          const people = r.participants?.length ?? obs.length + (obs.some((o) => o.fromMemberId === r.paidByMemberId) ? 0 : 1);
          return (
            <li key={r.id} className="receipt">
              <div className="receipt-head">
                <span className={`row-ico ${tintOf(r.id)}`}>
                  <Icon name="receipt" />
                </span>
                <div className="row-main">
                  <b>{r.memo}</b>
                  <span>
                    paid by {nameOf(r.paidByMemberId)} · {r.splitMode === "equal" ? `split ${people} ways` : "exact amounts"}
                  </span>
                </div>
                <span className="num total">{ckb(r.totalMinor)}</span>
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
  const me = view.me.id;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Payments</h2>
        <span className="muted small">over Fiber</span>
      </div>
      <ul className="payments">
        {[...done].reverse().map((p) => {
          const o = obs.get(p.obligationId);
          const toMe = o?.toMemberId === me;
          return (
            <li key={p.id} className={`pay-item ${p.status}`}>
              <div className="pay-line">
                <span className={`pay-ico ${p.status}`}>
                  <Icon name={p.status === "succeeded" ? "check" : p.status === "pending" ? "clock" : "bolt"} size={16} />
                </span>
                <span className="pay-who">
                  <span>
                    {o ? (
                      <>
                        <b>{nameOf(o.fromMemberId)}</b> paid <b>{nameOf(o.toMemberId)}</b>
                      </>
                    ) : (
                      "Payment"
                    )}
                  </span>
                  <span className={`status ${p.status}`}>{p.status === "succeeded" ? "Settled" : p.status === "pending" ? "Checking" : "Failed"}</span>
                </span>
                <span className={`num ${p.status === "succeeded" ? (toMe ? "pos" : "") : "muted"}`}>
                  {p.status === "succeeded" && toMe ? "+" : ""}
                  {ckb(p.amountMinor)}
                </span>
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
        <div className="sheet-grip" aria-hidden />
        <div className="sheet-head">
          <h2>Pay {creditor}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="Close">
            {stage === "paying" ? "Close (keeps going)" : "Close"}
          </button>
        </div>
        <div className={`pay-card ${stage === "done" ? "ok" : ""}`}>
          <span className="pay-to">
            <Avatar name={creditor} size="md" />
            <span>
              Your share to <b>{creditor}</b>
            </span>
          </span>
          <div className="pay-amount">
            <span className="num">{amount}</span> <span>CKB</span>
          </div>
          <p className="small">{mode === "live" ? "Sent from your Fiber node to theirs on CKB testnet." : "Simulated payment. This deployment runs in mock mode."}</p>
        </div>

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
