// Sections shared by the landing page and the info pages. All figures come from the live hub.
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { formatMinor } from "@evenlane/ledger";
import { api, type NetworkStats } from "./api.ts";
import { Icon, type ICONS } from "./ui.tsx";

type IconName = keyof typeof ICONS;

// One poll shared by every component on the page, paused while the browser tab is hidden.
let shared: { stats: NetworkStats | null; error: boolean } = { stats: null, error: false };
const listeners = new Set<(s: typeof shared) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
function loadStats() {
  if (document.visibilityState === "hidden") return;
  api
    .stats()
    .then((s) => (shared = { stats: s, error: false }))
    .catch(() => (shared = { ...shared, error: true }))
    .finally(() => listeners.forEach((l) => l(shared)));
}

export function useNetworkStats(everyMs = 15_000) {
  const [state, setState] = useState(shared);
  useEffect(() => {
    listeners.add(setState);
    if (listeners.size === 1) {
      loadStats();
      timer = setInterval(loadStats, everyMs);
    } else setState(shared);
    return () => {
      listeners.delete(setState);
      if (listeners.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, [everyMs]);
  return state;
}

export function ago(iso: string) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const shortHash = (h: string | null, head = 8, tail = 4) => (h ? `${h.slice(0, head)}…${h.slice(-tail)}` : "payment");

export function PageHero({ eyebrow, title, lede, icon }: { eyebrow: string; title: ReactNode; lede: ReactNode; icon: IconName }) {
  return (
    <header className="page-hero reveal">
      <span className="page-hero-ico"><Icon name={icon} size={22} /></span>
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
    </header>
  );
}

export function SectionHead({ eyebrow, title, lede, center }: { eyebrow: string; title: ReactNode; lede?: ReactNode; center?: boolean }) {
  return (
    <div className={`section-head ${center ? "center" : ""}`}>
      <p className="eyebrow">{eyebrow}</p>
      <h2>{title}</h2>
      {lede && <p className="lede">{lede}</p>}
    </div>
  );
}

export function LaunchButtons({ compact }: { compact?: boolean }) {
  return (
    <div className="cta-row">
      <Link to="/app" className={`btn primary big-cta ${compact ? "" : ""}`}>
        Launch app <Icon name="arrow" size={18} />
      </Link>
      <Link to="/new" className="btn ghost big-cta">
        Start a tab
      </Link>
    </div>
  );
}

// ---------- live stats band ----------
export function StatsBand() {
  const { stats } = useNetworkStats();
  const items: [string, string][] = [
    ["CKB settled over Fiber", stats ? formatMinor(stats.settledMinor) : "…"],
    ["Fiber payments", stats ? String(stats.payments) : "…"],
    ["Tabs opened", stats ? String(stats.tabs) : "…"],
    ["People in tabs", stats ? String(stats.people) : "…"],
  ];
  return (
    <section className="stats-band reveal" aria-label="Live network figures">
      {items.map(([k, v]) => (
        <div key={k}>
          <strong>{v}</strong>
          <span>{k}</span>
        </div>
      ))}
      <p className="stats-note">
        <span className="dot" /> Live from the Evenlane hub on CKB testnet. <Link to="/network">See the latest payments</Link>
      </p>
    </section>
  );
}

// ---------- how it works ----------
export const STEPS: { icon: IconName; tint: string; title: string; body: string; detail: string }[] = [
  {
    icon: "link",
    tint: "butter",
    title: "Start a tab",
    body: "Name the trip and add your name. Evenlane opens a tab and gives you one invite link and a short join code.",
    detail: "You become the tab's organizer. There is no account to create: your phone keeps a secret key for this tab, and the server stores only its fingerprint.",
  },
  {
    icon: "users",
    tint: "sky",
    title: "Friends join from their phones",
    body: "Each friend opens the link or types the code, adds their name and is in. Up to 50 people per tab.",
    detail: "Everyone sees the same tab, refreshed every few seconds. Anyone can leave once their shares are settled.",
  },
  {
    icon: "receipt",
    tint: "mint",
    title: "Add what you paid",
    body: "Enter the amount and pick who shares it: everyone, a few people, or exact amounts per person.",
    detail: "Splits are computed in shannons, the smallest unit of CKB, so 10 CKB between three people splits to the last unit with no rounding drift.",
  },
  {
    icon: "scale",
    tint: "lilac",
    title: "Debts cancel out",
    body: "If Ada owes Bao and Bao owes Ada, Evenlane offsets the two so only the difference is ever paid.",
    detail: "The balance card shows what you owe and what you're owed at a glance, with one Settle up button.",
  },
  {
    icon: "bolt",
    tint: "peach",
    title: "Settle over Fiber",
    body: "Tap Pay. A Fiber invoice is made for your share and paid over a payment channel, from the hub's node or from your own, and the share is marked paid.",
    detail: "Settlement takes about two seconds on testnet, with no routing fee on a direct channel.",
  },
  {
    icon: "check",
    tint: "rose",
    title: "Both sides see the same hash",
    body: "The payer and the payee see the same Fiber payment hash, so both can match the share to the payment their node made.",
    detail: "Every change to a tab is written to an append-only event log that replays to exactly the same balances.",
  },
];

export function HowSteps({ limit }: { limit?: number }) {
  return (
    <div className="steps-grid">
      {STEPS.slice(0, limit ?? STEPS.length).map((s, i) => (
        <article className="step-card reveal" key={s.title} style={{ animationDelay: `${i * 60}ms` }}>
          <div className="step-top">
            <span className={`how-ico ${s.tint}`}><Icon name={s.icon} /></span>
            <span className="step-num">0{i + 1}</span>
          </div>
          <b>{s.title}</b>
          <p>{s.body}</p>
          {limit === undefined && <p className="step-detail">{s.detail}</p>}
        </article>
      ))}
    </div>
  );
}

// ---------- features ----------
const FEATURES: { icon: IconName; title: string; body: string }[] = [
  { icon: "split", title: "Exact splits", body: "Equal, by participant, or exact amounts. Integer maths in shannons: nothing is lost to rounding." },
  { icon: "scale", title: "Automatic offsets", body: "Debts in both directions between two people cancel, so you only pay the difference." },
  { icon: "bolt", title: "Instant settlement", body: "Each share is a Fiber payment over a CKB payment channel. Seconds, not days." },
  { icon: "shield", title: "Never paid twice", body: "One payment in flight per share, checked on the node that sent it before any retry." },
  { icon: "lock", title: "No sign-up", body: "Join with a link. Your phone holds a secret key per tab; no passwords, no email." },
  { icon: "layers", title: "Append-only ledger", body: "Every change is an event. The whole tab can be rebuilt from its history." },
];

export function Features() {
  return (
    <div className="feature-grid">
      {FEATURES.map((f, i) => (
        <article className="feature reveal" key={f.title} style={{ animationDelay: `${i * 50}ms` }}>
          <span className="feature-ico"><Icon name={f.icon} /></span>
          <b>{f.title}</b>
          <p>{f.body}</p>
        </article>
      ))}
    </div>
  );
}

// ---------- payment flow ----------
export function PaymentFlow() {
  const rows: [string, string, string][] = [
    ["new_invoice", "The creditor's node creates an invoice for the exact share", "Fibt"],
    ["parse_invoice", "Evenlane checks amount and currency before anything is sent", "✓"],
    ["send_payment", "The debtor's node pays over the payment channel", "~2 s"],
    ["get_payment", "The result is confirmed on the node that paid", "Success"],
  ];
  return (
    <div className="flow-card reveal">
      <div className="flow-nodes">
        <div className="flow-node">
          <span>Payer</span>
          <b>Your Fiber node</b>
        </div>
        <div className="flow-line" aria-hidden>
          <i />
        </div>
        <div className="flow-node">
          <span>Payee</span>
          <b>Their Fiber node</b>
        </div>
      </div>
      <ol className="flow-steps">
        {rows.map(([m, d, r]) => (
          <li key={m}>
            <code>{m}</code>
            <span>{d}</span>
            <em>{r}</em>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---------- why fiber ----------
export function Comparison() {
  const rows: [string, string, string, string][] = [
    ["Time to settle", "About 2 seconds", "Minutes", "1 to 3 days"],
    ["Cost of a small payment", "No fee on a direct channel", "A network fee per payment", "Often a fee, or a minimum"],
    ["Works for tiny amounts", "Yes, down to one shannon", "Fees make it impractical", "Rarely"],
    ["Proof of payment", "Payment hash shown to both", "Transaction id", "A bank statement line"],
    ["Who holds the money", "Each person's own node, or the hub's nodes in a no-setup tab", "Each person", "The banks"],
  ];
  return (
    <div className="compare reveal" role="table" aria-label="Fiber compared with on-chain and bank transfers">
      <div className="compare-row head" role="row">
        <span role="columnheader" />
        <span role="columnheader" className="hl">Fiber channel</span>
        <span role="columnheader">On-chain transfer</span>
        <span role="columnheader">Bank transfer</span>
      </div>
      {rows.map(([k, a, b, c]) => (
        <div className="compare-row" role="row" key={k}>
          <span role="rowheader">{k}</span>
          <span role="cell" className="hl">{a}</span>
          <span role="cell">{b}</span>
          <span role="cell">{c}</span>
        </div>
      ))}
    </div>
  );
}

// ---------- use cases ----------
const CASES: { tint: string; title: string; body: string }[] = [
  { tint: "butter", title: "Group trips", body: "Flights, the rental, dinners and taxis, settled before the trip is over." },
  { tint: "mint", title: "Flatmates", body: "Rent top-ups, groceries and bills, split by who actually shares them." },
  { tint: "sky", title: "Dinners out", body: "One person pays the bill; everyone else settles their share at the table." },
  { tint: "lilac", title: "Events and clubs", body: "Tickets, kit and pitch hire, with a public receipt for every share." },
];

export function UseCases() {
  return (
    <div className="cases">
      {CASES.map((c, i) => (
        <article className={`case ${c.tint} reveal`} key={c.title} style={{ animationDelay: `${i * 60}ms` }}>
          <b>{c.title}</b>
          <p>{c.body}</p>
        </article>
      ))}
    </div>
  );
}

// ---------- security ----------
export const SAFETY: { icon: IconName; title: string; body: string }[] = [
  { icon: "shield", title: "A share is never paid twice", body: "Only one payment per share can be in flight. A retry is refused until the node that sent the first attempt confirms it never left." },
  { icon: "clock", title: "Unclear means pending", body: "If a connection drops mid-payment, the payment stays pending and is checked again on the same node. It is only marked failed when that node says nothing was sent." },
  { icon: "check", title: "You confirm the exact amount", body: "The pay request carries the amount you saw. The hub refuses to charge anything else, and checks the invoice amount and currency before sending." },
  { icon: "layers", title: "An append-only ledger", body: "Every change is an event in an append-only log. Replaying the log rebuilds the same balances, which the test suite checks." },
  { icon: "lock", title: "Your tab key stays on your phone", body: "Each phone keeps a random 256-bit key per tab. The hub stores only its SHA-256, so a database leak doesn't hand out access." },
  { icon: "globe", title: "Hardened server", body: "Strict content security policy, per-client rate limits, input caps and an unprivileged container user." },
];

export function SafetyGrid({ limit }: { limit?: number }) {
  return (
    <div className="feature-grid">
      {SAFETY.slice(0, limit ?? SAFETY.length).map((f, i) => (
        <article className="feature reveal" key={f.title} style={{ animationDelay: `${i * 50}ms` }}>
          <span className="feature-ico"><Icon name={f.icon} /></span>
          <b>{f.title}</b>
          <p>{f.body}</p>
        </article>
      ))}
    </div>
  );
}

// ---------- FAQ ----------
export const FAQ: [string, string][] = [
  ["Do I need an account?", "No. You join a tab through its link or code. Your phone keeps a secret key for that tab, so there is nothing to sign up for and no password to remember. If you lose the phone, ask someone in the tab for the link and join again."],
  ["Is this real money?", "Evenlane runs on CKB testnet. The payments are real Fiber payments over a real payment channel, but testnet CKB has no market value."],
  ["How does a share get paid?", "It depends on the tab. In a tab on the hub's nodes, tapping Pay makes the payee node issue an invoice for your share and the payer node pay it over their payment channel; the share is marked paid once the paying node confirms success. In a tab where everyone uses their own node, the person you owe posts an invoice from their node, you pay it from yours, and you hand in the payment secret your node learned."],
  ["Can I pay part of a share?", "Yes. Choose how much to pay now; the rest stays open. Large shares on the hosted demo are paid in parts anyway, because the demo caps each payment and the daily total."],
  ["What if the connection drops while paying?", "The payment stays pending and Evenlane keeps checking with the node that sent it. You can't pay the same share again until that node gives an answer, so it is never paid twice."],
  ["Who holds the money?", "You choose when you start a tab. In a tab where everyone uses their own Fiber node, each person is paid straight to their node and Evenlane never holds the money. In a tab on the hub's nodes (no setup), this hosted version pays through two shared testnet nodes the server runs: the organizer is paid on one and guests pay from the other, so the server holds those funds."],
  ["Can guests pay each other?", "In a tab where everyone uses their own node, yes: anyone can owe anyone. In a tab on the hub's nodes, guests all pay from the same node, so a debt between two guests is settled through the organizer: the guest pays the organizer, and the organizer pays the guest who was owed. Everyone's balance comes out the same."],
  ["What does it cost?", "Nothing to use. A direct channel payment has no routing fee."],
  ["Is the code open?", "Yes. The full source, tests and deployment files are on GitHub."],
];

export function FaqList({ limit }: { limit?: number }) {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="faq">
      {FAQ.slice(0, limit ?? FAQ.length).map(([q, a], i) => (
        <div className={`faq-item ${open === i ? "open" : ""}`} key={q}>
          <button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
            <span>{q}</span>
            <span className="faq-sign" aria-hidden>
              <Icon name={open === i ? "close" : "plus"} size={16} />
            </span>
          </button>
          <div className="faq-a" hidden={open !== i}>
            <p>{a}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------- closing CTA ----------
export function CtaBand() {
  return (
    <section className="cta-band reveal">
      <div>
        <h2>Settle the next trip in seconds.</h2>
        <p>Start a tab, send one link, and let Fiber do the paying back.</p>
      </div>
      <div className="cta-row">
        <Link to="/app" className="btn lime big-cta">
          Launch app <Icon name="arrow" size={18} />
        </Link>
        <Link to="/join" className="btn outline-light big-cta">
          Join with a code
        </Link>
      </div>
    </section>
  );
}

// ---------- recent payments list ----------
export function RecentPayments({ limit = 20 }: { limit?: number }) {
  const { stats, error } = useNetworkStats(10_000);
  if (error && !stats) return <p className="muted">The hub didn't answer. Try again in a moment.</p>;
  if (!stats) return <p className="muted">Loading live payments…</p>;
  if (stats.recent.length === 0) return <p className="muted">No payments yet. Start a tab and settle the first share.</p>;
  return (
    <ul className="pay-list">
      {stats.recent.slice(0, limit).map((p, i) => (
        <li key={p.paymentHash ?? i} className="reveal" style={{ animationDelay: `${i * 30}ms` }}>
          <span className="pay-ico"><Icon name="check" size={14} /></span>
          {p.paymentHash ? <Link to={`/proof/${p.paymentHash}`} className="pay-hash-link"><code title={p.paymentHash}>{p.paymentHash}</code></Link> : <code>payment</code>}
          <span className="pay-meta">{ago(p.at)}{p.feeMinor === "0" ? " · no fee" : ""}</span>
          <b>+{formatMinor(p.amountMinor)} {p.unit ?? "CKB"}</b>
        </li>
      ))}
    </ul>
  );
}
