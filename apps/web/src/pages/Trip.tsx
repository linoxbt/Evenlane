import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { Obligation, Payment, PublicMember, TripView } from "@evenlane/shared";
import { parseDisplayAmount } from "@evenlane/ledger";
import { api, ApiError, forget, getToken } from "../api.ts";
import { wallet } from "../wallet/wallet.ts";
import { useWallet, useWalletInfo } from "../wallet/useWallet.ts";
import { Amount, Avatar, CopyButton, ErrorLine, Icon, Notice, Sheet, amountWithUnit, decimalsOf, errMsg, friendlyError, fullAmount, plainAmount, short, smallestStep, unitOf, tintOf, usePageTitle, type Health } from "../ui.tsx";

// Kept here (not imported from @evenlane/shared) so this page does not bundle the server's validators.
const settlementOf = (t: TripView["trip"]) => t.settlement ?? "hub";
const leftOf = (o: Obligation) => BigInt(o.amountMinor) - BigInt(o.settledMinor);

// ---------------- trip ----------------

export default function TripPage({ health }: { health: Health | null }) {
  const { tripId = "" } = useParams();
  const [view, setView] = useState<TripView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState<Obligation | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const nav = useNavigate();
  const token = getToken(tripId);
  const formRef = useRef<HTMLElement>(null!);
  usePageTitle(view?.trip.name ?? "Your tab");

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

  if (gone) return <Notice title="You're no longer in this tab">{gone} <Link to="/app">Back to your tabs</Link>.</Notice>;
  if (!token)
    return (
      <Notice title="Not signed in to this tab here">
        Your place in a tab lives on the device you joined from. Ask someone in the group for the join link and join again, or{" "}
        <Link to="/app">see the tabs on this device</Link>.
      </Notice>
    );
  if (!view) return error ? <Notice title="Couldn't load the tab">{error}</Notice> : <p className="muted center loading">Loading…</p>;

  const names = new Map(view.members.map((m) => [m.id, m.displayName] as const));
  const nameOf = (id: string) => (id === view.me.id ? "You" : names.get(id) ?? "Someone");
  const shareUrl = `${location.origin}/j/${view.trip.joinCode}`;
  const own = settlementOf(view.trip) === "own";
  const pendingObs = new Set(view.payments.filter((p) => p.status === "pending").map((p) => p.obligationId));
  // Shares I can pay now, oldest first. Settle up walks through them one after another.
  const myOpen = view.obligations.filter((o) => o.fromMemberId === view.me.id && o.status === "open" && !pendingObs.has(o.id));
  const nextToPay = myOpen[0];
  const active = view.members.filter((m) => !m.leftAt);
  const closePay = () => {
    setPaying(null);
    load();
  };
  // After one share is paid, offer the next one (hub tabs only; own-node shares each need an invoice).
  const nextAfter = (o: Obligation) => (own ? undefined : myOpen.find((x) => x.id !== o.id));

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
        <span className={`tag ${own ? "live" : ""}`} title={own ? "Everyone pays from and is paid on their own Fiber node." : "Payments go over the hub's two testnet Fiber nodes."}>
          {own ? "own nodes" : "hub nodes"}
        </span>
        {active.length > 1 && (
          <div className="trip-actions">
            <button
              type="button"
              className="btn primary small"
              onClick={() => {
                formRef.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
                formRef.current?.querySelector("input")?.focus({ preventScroll: true });
              }}
            >
              <Icon name="plus" size={16} /> Add a receipt
            </button>
          </div>
        )}
      </section>

      <Position view={view} nameOf={nameOf} onSettle={nextToPay ? () => setPaying(nextToPay) : undefined} settleLabel={myOpen.length > 1 && !own ? `Settle up (${myOpen.length})` : "Settle up"} />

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
        <div className="share code-only">
          <span className="share-ico"><Icon name="users" /></span>
          <div>
            <span className="muted small">Or the join code</span>
            <code className="mono code-big">{view.trip.joinCode}</code>
          </div>
          <CopyButton text={view.trip.joinCode} label="Copy code" />
        </div>
      </section>

      {(own || view.me.fiberPubkey) && <NodeCard view={view} tripId={tripId} onChange={load} own={own} />}

      <ReceiptForm view={view} onAdded={load} sectionRef={formRef} organizerOnly={!own && health?.settlement === "organizer"} />

      <Obligations view={view} nameOf={nameOf} onPay={setPaying} />

      <Payments view={view} nameOf={nameOf} />

      <LeaveTab view={view} onLeft={() => nav("/app", { replace: true })} />

      {paying && own && <DirectPanel tripId={tripId} view={view} obligation={paying} nameOf={nameOf} onChange={load} onClose={closePay} />}
      {paying && !own && (
        <PayPanel
          key={paying.id}
          tripId={tripId}
          view={view}
          obligation={paying}
          creditor={names.get(paying.toMemberId) ?? "them"}
          next={nextAfter(paying)}
          nextName={(o) => names.get(o.toMemberId) ?? "them"}
          onNext={(o) => {
            load();
            setPaying(o);
          }}
          onClose={closePay}
        />
      )}
      <ErrorLine error={error} />
    </>
  );
}

function Position({ view, nameOf, onSettle, settleLabel }: { view: TripView; nameOf: (id: string) => string; onSettle?: () => void; settleLabel: string }) {
  const asset = view.trip.asset;
  const unit = unitOf(asset);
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
        <Amount minor={(hero === "owe" ? owe : owed).toString()} asset={asset} className="hero-fig" />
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
              {settleLabel}
            </button>
          )}
        </div>
      </section>

      <div className="tiles">
        <div className={`tile butter ${owe > 0n ? "neg" : ""}`}>
          <span>You owe</span>
          <strong className="num">{amountWithUnit(owe.toString(), asset)}</strong>
        </div>
        <div className={`tile mint ${owed > 0n ? "pos" : ""}`}>
          <span>You're owed</span>
          <strong className="num">{amountWithUnit(owed.toString(), asset)}</strong>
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
                      {amountWithUnit(n.amountMinor, asset)}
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

function ReceiptForm({ view, onAdded, sectionRef, organizerOnly }: { view: TripView; onAdded: () => void; sectionRef: React.RefObject<HTMLElement>; organizerOnly: boolean }) {
  const asset = view.trip.asset;
  const unit = unitOf(asset);
  const [memo, setMemo] = useState("");
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<"equal" | "exact">("equal");
  const [exact, setExact] = useState<Record<string, string>>({});
  /** Equal split: members left out of this receipt (everyone shares by default). */
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // On the hosted demo guests share one node, so the hub settles a debt between two guests through
  // the organizer (the first member): the guest pays the organizer, the organizer pays the other guest.
  const organizer = view.members[0];
  const viaOrganizer = organizerOnly && !!organizer && organizer.id !== view.me.id;
  const people = view.members.filter((m) => !m.leftAt);
  const sharing = people.filter((m) => !excluded.has(m.id));
  const alone = people.length < 2;

  const preview = (() => {
    try {
      const total = BigInt(parseDisplayAmount(amount || "0", decimalsOf(asset)));
      if (mode === "exact") {
        let sum = 0n;
        for (const m of people) sum += BigInt(parseDisplayAmount(exact[m.id] || "0", decimalsOf(asset)));
        const left = total - sum;
        return left === 0n ? "Shares add up." : left > 0n ? `${fullAmount(left.toString(), asset)} ${unit} still to assign.` : `${fullAmount((-left).toString(), asset)} ${unit} too much.`;
      }
      if (total === 0n || sharing.length === 0) return null;
      const n = BigInt(sharing.length);
      return `About ${fullAmount((total / n).toString(), asset)} ${unit} each for ${sharing.length} ${sharing.length === 1 ? "person" : "people"}, exact to the ${smallestStep(asset)}.`;
    } catch {
      return null;
    }
  })();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    let totalMinor: string;
    try {
      totalMinor = parseDisplayAmount(amount, decimalsOf(asset));
    } catch (err) {
      return setError(errMsg(err));
    }
    let shares: { memberId: string; amountMinor: string }[] | undefined;
    let participants: string[] | undefined;
    if (mode === "exact") {
      try {
        shares = people.map((m) => ({ memberId: m.id, amountMinor: parseDisplayAmount(exact[m.id] || "0", decimalsOf(asset)) }));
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
          {viaOrganizer && (
            <p className="muted small">On this hosted demo, money between guests goes through the organizer: whoever owes you pays {organizer.displayName}, and {organizer.displayName} pays you.</p>
          )}
          <div className="row">
            <label className="grow">
              What for
              <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Dinner" required maxLength={120} />
            </label>
            <label className="amount">
              Amount ({unit})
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
  const asset = view.trip.asset;
  const unit = unitOf(asset);
  if (view.receipts.length === 0) return null;
  const pending = new Set(view.payments.filter((p) => p.status === "pending").map((p) => p.obligationId));
  const pendingDirect = new Set(view.payments.filter((p) => p.status === "pending" && p.mode === "direct").map((p) => p.obligationId));
  const paidHash = new Map(view.payments.filter((p) => p.status === "succeeded").map((p) => [p.obligationId, p] as const));
  const own = settlementOf(view.trip) === "own";
  const ownNode = new Set(view.members.filter((m) => m.fiberPubkey).map((m) => m.id));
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
                <span className="num total">{amountWithUnit(r.totalMinor, asset)}</span>
              </div>
              <ul className="obs">
                {obs.length === 0 && <li className="muted small">Nobody owes anything for this one.</li>}
                {obs.map((o) => {
                  const mine = o.fromMemberId === view.me.id;
                  const paid = paidHash.get(o.id);
                  const offset = BigInt(o.offsetMinor ?? "0");
                  const left = leftOf(o);
                  const partPaid = o.status === "open" && BigInt(o.settledMinor) > offset;
                  return (
                    <li key={o.id} className={`ob ${o.status}`}>
                      <span>
                        {nameOf(o.fromMemberId)} → {nameOf(o.toMemberId)}
                        {offset > 0n && (
                          <span className="muted small block">
                            {fullAmount(offset.toString(), asset)} cancelled out against a debt the other way
                            {o.status === "open" ? `, ${fullAmount(left.toString(), asset)} left` : ""}
                          </span>
                        )}
                        {partPaid && offset === 0n && <span className="muted small block">{plainAmount(o.settledMinor, asset)} paid, {plainAmount(left.toString(), asset)} left</span>}
                      </span>
                      <span className="num">{fullAmount(o.amountMinor, asset)}</span>
                      {o.status === "paid" ? (
                        paid ? (
                          <span className="paid-tag" title={paid.paymentHash ?? ""}>Paid</span>
                        ) : (
                          <span className="paid-tag" title="Cancelled out against what they owe you. No payment needed.">Cancelled out</span>
                        )
                      ) : pendingDirect.has(o.id) && (mine || o.toMemberId === view.me.id) ? (
                        <button className="btn small" onClick={() => onPay(o)}>{mine ? "Pay invoice" : "Invoice sent"}</button>
                      ) : pending.has(o.id) ? (
                        <span className="pending-tag">Paying…</span>
                      ) : own && mine ? (
                        <button className="btn small" onClick={() => onPay(o)}>{ownNode.has(o.toMemberId) ? "Waiting for invoice" : "Not payable yet"}</button>
                      ) : mine ? (
                        <button className="btn primary small" onClick={() => onPay(o)}>{partPaid ? "Pay rest" : "Pay"}</button>
                      ) : own && o.toMemberId === view.me.id ? (
                        ownNode.has(view.me.id) ? (
                          <button className="btn primary small" onClick={() => onPay(o)}>Request</button>
                        ) : (
                          <span className="open-tag" title="Connect your Fiber node above to be paid">Connect node</span>
                        )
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
  const asset = view.trip.asset;
  const unit = unitOf(asset);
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
                        <b>{nameOf(o.fromMemberId)}</b> {p.status === "succeeded" ? "paid" : p.status === "pending" ? (o.fromMemberId === me ? "are paying" : "is paying") : "tried to pay"}{" "}
                        <b>{nameOf(o.toMemberId)}</b>
                      </>
                    ) : (
                      "Payment"
                    )}
                  </span>
                  <span className={`status ${p.status}`}>{p.status === "succeeded" ? "Settled" : p.status === "pending" ? "Checking" : "Failed"}</span>
                </span>
                <span className={`num ${p.status === "succeeded" ? (toMe ? "pos" : "") : "muted"}`}>
                  {p.status === "succeeded" && toMe ? "+" : ""}
                  {amountWithUnit(p.amountMinor, asset)}
                </span>
              </div>
              {p.paymentHash && (
                <div className="hash-line">
                  <code className="mono" title={p.paymentHash}>{short(p.paymentHash, 8, 6)}</code>
                  <span className="tag live">{p.mode === "direct" ? "node to node" : "fiber testnet"}</span>
                  <CopyButton text={p.paymentHash} />
                  {p.status === "succeeded" && <Link className="proof-link" to={`/proof/${p.paymentHash}`}>Proof</Link>}
                </div>
              )}
              {p.status === "failed" && p.error && <p className="muted small">{friendlyError(p.error)}</p>}
              {p.status === "succeeded" && p.error && <p className="muted small">{friendlyError(p.error)}</p>}
              {p.status === "pending" &&
                (p.needsOperator ? (
                  <p className="warn small" role="status">
                    <Icon name="clock" size={14} /> This payment is taking much longer than usual. The person running this Evenlane hub has been alerted to check it on
                    the Fiber node. Don't pay this share another way in the meantime: the money may already be on its way.
                  </p>
                ) : p.mode === "direct" ? (
                  <p className="muted small">Waiting for the payment secret from the payer's node.</p>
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

type PayPanelProps = {
  tripId: string;
  view: TripView;
  obligation: Obligation;
  creditor: string;
  next?: Obligation;
  nextName: (o: Obligation) => string;
  onNext: (o: Obligation) => void;
  onClose: () => void;
};

/** Smallest of the amounts, ignoring the ones that are not set. */
const minOf = (...xs: (bigint | null)[]) => xs.filter((x): x is bigint => x !== null).reduce((a, b) => (b < a ? b : a));

function PayPanel({ tripId, view, obligation, creditor, next, nextName, onNext, onClose }: PayPanelProps) {
  const asset = view.trip.asset;
  const unit = unitOf(asset);
  const [stage, setStage] = useState<Stage>("confirm");
  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const left = leftOf(obligation);
  const leftMinor = left.toString();
  // The most the hub's nodes can send for this share right now: the share itself, capped by the
  // per-payment maximum and what the tab and the hub may still send today.
  const lim = view.limits;
  const big = (x: string | null | undefined) => (x == null ? null : BigInt(x));
  const canNow = minOf(left, big(lim?.maxPaymentMinor), big(lim?.tabLeftTodayMinor), big(lim?.hubLeftTodayMinor));
  const [amountText, setAmountText] = useState(plainAmount((canNow > 0n ? canNow : left).toString(), asset));
  let chosen: bigint | null = null;
  let amountError: string | null = null;
  try {
    chosen = BigInt(parseDisplayAmount(amountText || "0", decimalsOf(asset)));
    if (chosen === 0n) amountError = "Enter an amount above zero.";
    else if (chosen > left) amountError = `Only ${plainAmount(leftMinor, asset)} ${unit} is left on this share.`;
    else if (chosen > canNow) amountError = `This hub can send at most ${plainAmount(canNow.toString(), asset)} ${unit} for this share right now.`;
  } catch (e) {
    amountError = errMsg(e);
  }
  const shown = fullAmount((chosen ?? left).toString(), asset);
  const partial = chosen !== null && chosen < left;

  function finish(p: Payment) {
    setPayment(p);
    if (p.status === "succeeded") setStage("done");
    else if (p.status === "failed") {
      setStage("failed");
      setError(p.error ? friendlyError(p.error) : "The payment didn't go through.");
    }
  }

  async function pay() {
    if (amountError || chosen === null) return;
    setStage("paying");
    setError(null);
    setNote(null);
    let p: Payment;
    try {
      p = (await api.pay(tripId, obligation.id, leftMinor, partial ? chosen.toString() : undefined)).data.payment;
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
    { label: "Sending over Fiber", done: succeeded },
    { label: "Settled", done: succeeded },
  ];
  const activeStep = stage === "paying" ? steps.findIndex((x) => !x.done) : -1;
  const restLeft = succeeded && payment ? left - BigInt(payment.amountMinor) : 0n;

  return (
    <Sheet label={`Pay ${creditor}`} onClose={onClose} closeLabel={stage === "paying" ? "Close (keeps going)" : "Close"}>
      <div className={`pay-card ${stage === "done" ? "ok" : ""}`}>
        <span className="pay-to">
          <Avatar name={creditor} id={obligation.toMemberId} size="md" />
          <span>
            {partial ? "Part of your share" : "Your share"} to <b>{creditor}</b>
          </span>
        </span>
        <div className="pay-amount">
          <span className="num">{shown}</span> <span>{unit}</span>
        </div>
        <p className="small">
          {partial ? `${plainAmount(leftMinor, asset)} ${unit} is left on this share; the rest stays open. ` : ""}
          Sent over a Fiber payment channel between the hub's two nodes on CKB testnet.
        </p>
      </div>

      {stage === "confirm" && (
        <>
          <label className="pay-part">
            Amount to pay now ({unit})
            <input value={amountText} onChange={(e) => setAmountText(e.target.value)} inputMode="decimal" className="num" aria-invalid={!!amountError} />
          </label>
          {canNow < left && canNow > 0n && (
            <p className="muted small">This hub sends at most {plainAmount(canNow.toString(), asset)} {unit} for this share right now, so pay it in parts.</p>
          )}
          {canNow === 0n && <p className="error" role="alert">This hub has reached its payment limit for today. Try again tomorrow.</p>}
          {amountError && canNow > 0n && <p className="error small" role="alert">{amountError}</p>}
          <button className="btn primary wide" onClick={pay} disabled={!!amountError || canNow === 0n}>Pay {shown} {unit}</button>
        </>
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

      {payment?.paymentHash && (
        <div className={`hash-hero ${stage === "done" ? "ok" : ""}`}>
          <span className="eyebrow">
            Payment hash <span className="tag live">fiber testnet</span>
          </span>
          <code className="mono">{payment.paymentHash}</code>
          <CopyButton text={payment.paymentHash} label="Copy hash" />
        </div>
      )}

      {stage === "done" && (
        <p className="settled center">
          Paid. {payment?.feeMinor && payment.feeMinor !== "0" ? `Routing fee ${fullAmount(payment.feeMinor, asset)} ${unit}.` : "No routing fee."}{" "}
          {payment?.paymentHash && <Link to={`/proof/${payment.paymentHash}`}>See the payment proof</Link>}
        </p>
      )}
      {stage === "done" && restLeft > 0n && <p className="muted small center">{plainAmount(restLeft.toString(), asset)} {unit} is still left on this share.</p>}
      {stage === "done" && next && (
        <button className="btn primary wide" onClick={() => onNext(next)}>
          Next: pay {nextName(next)} {plainAmount(leftOf(next).toString(), asset)} {unit}
        </button>
      )}
      {stage === "failed" && <ErrorLine error={error ?? "The payment didn't go through."} />}
      {stage === "failed" && (
        <button className="btn wide" onClick={onClose}>Back to the tab</button>
      )}
    </Sheet>
  );
}

// ---------------- your own Fiber node ----------------

/** Starts the browser wallet in this tab if this browser has one (for own-node tabs). */
function useTabWallet(enabled: boolean) {
  const info = useWalletInfo();
  const w = useWallet();
  useEffect(() => {
    if (enabled && info && w.status === "stopped") void wallet.start(info);
  }, [enabled, info, w.status]);
  return { info, w, ready: w.status === "running" && !!w.pubkey };
}

function NodeCard({ view, tripId, onChange, own }: { view: TripView; tripId: string; onChange: () => void; own: boolean }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = view.me.fiberPubkey;
  const { info: walletInfo, w, ready: walletReady } = useTabWallet(own);
  const isWallet = !!mine && !!w.pubkey && mine === w.pubkey.replace(/^0x/i, "").toLowerCase();

  async function save(value: string | null) {
    setBusy(true);
    setError(null);
    try {
      await api.setNode(tripId, value === null ? null : value.trim().replace(/^0x/i, "").toLowerCase());
      setKey("");
      setOpen(false);
      onChange();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card node-card">
      <div className="card-head">
        <h2>Your Fiber node</h2>
        <span className={`tag ${mine ? "live" : ""}`}>{mine ? "connected" : "not connected"}</span>
      </div>
      {!own ? (
        <>
          <p className="muted small">This tab settles through the hub's nodes, so your own node isn't used here. You can disconnect it.</p>
          {mine && <button className="btn ghost small" disabled={busy} onClick={() => save(null)}>Disconnect</button>}
        </>
      ) : mine ? (
        <>
          <p className="muted small">
            You're paid straight to your own node: you post an invoice from it, the other person pays it from theirs, and Evenlane only checks the
            payment secret. Evenlane never holds this money.
          </p>
          {isWallet && <p className="small"><Icon name="bolt" size={14} /> This is your <Link to="/wallet">browser wallet</Link>.</p>}
          <div className="hash-line flush">
            <code className="mono" title={mine}>{short(mine, 10, 8)}</code>
            <CopyButton text={mine} />
            <button className="btn ghost small" disabled={busy} onClick={() => setOpen(true)}>Switch node</button>
            <button className="btn ghost small" disabled={busy} onClick={() => save(null)}>Disconnect</button>
          </div>
          {open && <NodeForm busy={busy} value={key} onValue={setKey} onSave={() => save(key)} onCancel={() => setOpen(false)} />}
        </>
      ) : !open ? (
        <>
          <p className="muted small">
            In this tab everyone is paid on their own Fiber node. Connect yours so the people who owe you can pay you. Paying others works from any
            node you run.
          </p>
          <div className="row-actions">
            {walletInfo && (walletReady ? (
              <button className="btn primary small" disabled={busy} onClick={() => save(w.pubkey!)}>Use my browser wallet</button>
            ) : w.status === "none" ? (
              <Link to="/wallet" className="btn primary small">Make a browser wallet</Link>
            ) : (
              <button className="btn primary small" disabled>Starting your wallet…</button>
            ))}
            <button className={`btn ${walletInfo ? "ghost" : "primary"} small`} onClick={() => setOpen(true)}>Connect my own node</button>
          </div>
        </>
      ) : (
        <NodeForm busy={busy} value={key} onValue={setKey} onSave={() => save(key)} onCancel={() => setOpen(false)} />
      )}
      <ErrorLine error={error} />
    </section>
  );
}

function NodeForm({ busy, value, onValue, onSave, onCancel }: { busy: boolean; value: string; onValue: (v: string) => void; onSave: () => void; onCancel: () => void }) {
  return (
    <form
      className="node-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSave();
      }}
    >
      <label>
        Node public key (the <code>pubkey</code> from <code>node_info</code>)
        <input className="mono" value={value} onChange={(e) => onValue(e.target.value)} placeholder="02… (66 hex characters)" autoComplete="off" spellCheck={false} autoFocus />
      </label>
      <div className="row-actions">
        <button className="btn primary small" disabled={busy || !value.trim()}>{busy ? "Saving…" : "Connect"}</button>
        <button type="button" className="btn ghost small" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

// ---------------- node-to-node payment ----------------

/** JSON-RPC body a person can send to their own fnn node. */
const rpcCall = (method: string, params: Record<string, unknown>) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [params] });

function DirectPanel({ tripId, view, obligation, nameOf, onChange, onClose }: { tripId: string; view: TripView; obligation: Obligation; nameOf: (id: string) => string; onChange: () => void; onClose: () => void }) {
  const asset = view.trip.asset;
  const unit = unitOf(asset);
  const [invoice, setInvoice] = useState("");
  const [partText, setPartText] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const meDebtor = obligation.fromMemberId === view.me.id;
  const meCreditor = obligation.toMemberId === view.me.id;
  const ob = view.obligations.find((o) => o.id === obligation.id) ?? obligation;
  const owed = (BigInt(ob.amountMinor) - BigInt(ob.settledMinor)).toString();
  const payment = [...view.payments].reverse().find((p) => p.obligationId === ob.id && p.mode === "direct" && (p.status === "pending" || p.status === "succeeded"));
  const creditor = nameOf(ob.toMemberId);
  const debtor = nameOf(ob.fromMemberId);
  // The browser wallet can do the node steps here, in CKB tabs (its channel is in CKB).
  const { w, ready: walletReady } = useTabWallet(true);
  const [walletStep, setWalletStep] = useState<string | null>(null);
  const ckbTab = !asset || asset.kind === "ckb";
  const walletKey = w.pubkey?.replace(/^0x/i, "").toLowerCase();
  const myKey = view.me.fiberPubkey;
  const walletIsMyNode = walletReady && !!myKey && myKey === walletKey;
  const walletCanPay = walletReady && !!wallet.hubChannel();

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChange();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  // The creditor may ask for part of what is left (default: all of it).
  let askFor = owed;
  let partError: string | null = null;
  if (partText.trim()) {
    try {
      const v = BigInt(parseDisplayAmount(partText, decimalsOf(asset)));
      if (v === 0n || v > BigInt(owed)) partError = `Ask for between ${fullAmount("1", asset)} and ${fullAmount(owed, asset)} ${unit}.`;
      else askFor = v.toString();
    } catch (e) {
      partError = errMsg(e);
    }
  }
  const creditorHasNode = !!view.members.find((m) => m.id === ob.toMemberId)?.fiberPubkey;
  const newInvoice = rpcCall("new_invoice", { amount: "0x" + BigInt(askFor).toString(16), currency: "Fibt", description: "evenlane share", expiry: "0xe10", hash_algorithm: "sha256" });
  const shownAmount = payment && payment.status !== "failed" ? payment.amountMinor : owed;

  return (
    <Sheet label={meDebtor ? `Pay ${creditor}` : `${debtor} owes you`} onClose={onClose}>
        <div className={`pay-card ${payment?.status === "succeeded" ? "ok" : ""}`}>
          <span className="eyebrow">Node to node · CKB testnet</span>
          <b className="num big">{fullAmount(shownAmount, asset)} {unit}</b>
          <span className="muted small">{shownAmount} shannons. {meCreditor ? "You're paid on your own Fiber node" : `${creditor} is paid on their own Fiber node`}; Evenlane never holds the money.</span>
        </div>

        {payment?.status === "succeeded" ? (
          <p className="settled center">
            Settled. {payment.paymentHash && <Link to={`/proof/${payment.paymentHash}`}>See the payment proof</Link>}
          </p>
        ) : !payment ? (
          meCreditor ? (
            <form className="direct-step" onSubmit={(e: FormEvent) => { e.preventDefault(); run(() => api.postInvoice(tripId, ob.id, invoice.trim())); }}>
              {walletIsMyNode && ckbTab && (
                <div className="wallet-pay">
                  <b>Your browser wallet is your node here.</b>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || !!partError}
                    onClick={() => run(async () => {
                      setWalletStep("Making the invoice in your wallet…");
                      try {
                        const inv = await wallet.invoice(askFor, `Evenlane: ${debtor}'s share`);
                        setWalletStep("Sending it to the tab…");
                        await api.postInvoice(tripId, ob.id, inv);
                      } finally {
                        setWalletStep(null);
                      }
                    })}
                  >
                    {walletStep ?? `Ask ${debtor} for ${plainAmount(askFor, asset)} ${unit} with my wallet`}
                  </button>
                  <span className="muted small">Or make one on another node, below.</span>
                </div>
              )}
              {walletIsMyNode && !ckbTab && <p className="muted small">Your browser wallet holds CKB only, so it can't take {unit} here. Use a node with a {unit} channel.</p>}
              <h3>1. Create an invoice on your node</h3>
              <label>
                <span>Ask for ({unit})<span className="hint">all {plainAmount(owed, asset)} by default, or part of it</span></span>
                <input value={partText} onChange={(e) => setPartText(e.target.value)} placeholder={fullAmount(owed, asset)} inputMode="decimal" className="num" />
              </label>
              {partError && <p className="error small">{partError}</p>}
              <p className="muted small">{askFor} shannons, on testnet (Fibt). For example, send this to your node's RPC:</p>
              <div className="code-block"><code className="mono">{newInvoice}</code><CopyButton text={newInvoice} /></div>
              <h3>2. Paste the invoice_address</h3>
              <label>
                Invoice
                <input className="mono" value={invoice} onChange={(e) => setInvoice(e.target.value)} placeholder="fibt1…" autoComplete="off" spellCheck={false} />
              </label>
              <button className="btn primary wide" disabled={busy || !invoice.trim()}>{busy ? "Checking…" : `Send invoice to ${debtor}`}</button>
              <p className="muted small">Evenlane checks the invoice is signed by your connected node, for no more than what is left, on testnet.</p>
            </form>
          ) : creditorHasNode ? (
            <p className="muted center">Waiting for {creditor} to post an invoice from their node. This updates by itself.</p>
          ) : (
            <p className="muted center">{creditor} hasn't connected a Fiber node yet, so there is nowhere to pay them. Ask them to connect one in this tab.</p>
          )
        ) : (
          <div className="direct-step">
            <h3>{meDebtor ? "1. Pay this invoice from your node" : `Invoice sent to ${debtor}`}</h3>
            <div className="code-block"><code className="mono">{payment.invoiceAddress}</code><CopyButton text={payment.invoiceAddress ?? ""} label="Copy invoice" /></div>
            {payment.expiresAt && <p className="muted small">Payable until {new Date(payment.expiresAt).toLocaleString()}.</p>}
            {meDebtor && ckbTab && w.status !== "none" && (
              <div className="wallet-pay">
                <b>Pay from your browser wallet</b>
                {walletCanPay ? (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy}
                    onClick={() => run(async () => {
                      setWalletStep("Paying over your channel…");
                      try {
                        const r = await wallet.pay(payment.invoiceAddress ?? "", (st) => setWalletStep(`Paying… (${st})`));
                        setWalletStep("Handing in the payment secret…");
                        await api.submitProof(tripId, payment.id, r.preimage);
                      } finally {
                        setWalletStep(null);
                      }
                    })}
                  >
                    {walletStep ?? `Pay ${creditor} ${plainAmount(payment.amountMinor, asset)} ${unit} from my wallet`}
                  </button>
                ) : (
                  <span className="muted small">
                    {walletReady ? <>Your wallet has no ready channel yet. <Link to="/wallet">Open one</Link>, then come back.</> : "Starting your wallet…"}
                  </span>
                )}
                <span className="muted small">It pays, then hands in the secret for you. Or pay from another node, below.</span>
              </div>
            )}
            {meDebtor && w.status === "none" && ckbTab && (
              <p className="muted small">No Fiber node? <Link to="/wallet">Make a browser wallet</Link> and pay from it.</p>
            )}
            {meDebtor && (
              <div className="code-block"><code className="mono">{rpcCall("send_payment", { invoice: payment.invoiceAddress })}</code><CopyButton text={rpcCall("send_payment", { invoice: payment.invoiceAddress })} /></div>
            )}
            <h3>{meDebtor ? "2. Hand in the payment secret" : "Paid already? Hand in the secret"}</h3>
            <p className="muted small">
              {meDebtor
                ? "When it succeeds, get_payment on your node returns payment_preimage. Only a node that paid can know it."
                : `When ${debtor} pays, they hand in the secret. If your node shows the invoice as paid, you can hand it in too.`}
            </p>
            <form onSubmit={(e: FormEvent) => { e.preventDefault(); run(() => api.submitProof(tripId, payment.id, secret.trim())); }}>
              <label>
                payment_preimage
                <input className="mono" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="0x… (64 hex characters)" autoComplete="off" spellCheck={false} />
              </label>
              <button className="btn primary wide" disabled={busy || !secret.trim()}>{busy ? "Checking…" : "Settle with this secret"}</button>
            </form>
            <button className="btn ghost small" disabled={busy} onClick={() => run(() => api.cancelInvoice(tripId, payment.id))}>Withdraw this invoice</button>
          </div>
        )}
        <ErrorLine error={error} />
    </Sheet>
  );
}
