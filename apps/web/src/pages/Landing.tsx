import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { formatMinor } from "@evenlane/ledger";
import { api, savedTrips, type NetworkStats } from "../api.ts";
import { Icon, tintOf } from "../ui.tsx";

// Landing page: marketing only. Creating and joining a tab live on their own pages.
export default function Landing() {
  const trips = savedTrips();
  const [stats, setStats] = useState<NetworkStats | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => api.stats().then((s) => live && setStats(s)).catch(() => {});
    load();
    const t = setInterval(load, 15_000);
    return () => { live = false; clearInterval(t); };
  }, []);
  const latest = stats?.recent[0];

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

          <div className="cta-row">
            <Link to="/new" className="btn primary big-cta">
              Start a tab <Icon name="arrow" size={18} />
            </Link>
            <Link to="/join" className="btn ghost big-cta">
              Join with a code
            </Link>
          </div>
          <p className="no-login">No sign-up, no password. Your place in a tab is a private key kept on your phone.</p>

          <div className="trust">
            <span className="trust-ico"><Icon name="check" size={16} /></span>
            Exact splits, no rounding drift. The payment hash is the receipt.
          </div>
        </div>

        <div className="landing-art">
          <div className="shape mint" aria-hidden />
          <div className="shape butter" aria-hidden />
          <div className="phone">
            <div className="phone-notch" aria-hidden />
            <div className="phone-body">
              <div className="ph-hello">
                <span className="brand-mark" aria-hidden><Icon name="bolt" size={16} /></span>
                <div>
                  <b>Evenlane network</b>
                  <span>Live on CKB testnet</span>
                </div>
              </div>
              <div className="ph-owed">
                <span>Settled over Fiber so far</span>
                <strong>{stats ? formatMinor(stats.settledMinor) : "…"} <small>CKB</small></strong>
                <div className="ph-owed-foot">
                  <span>{stats ? `${stats.payments} ${stats.payments === 1 ? "payment" : "payments"}` : "Loading…"}</span>
                </div>
              </div>
              <div className="ph-tiles">
                <div className="butter">
                  <span>Tabs</span>
                  <b>{stats?.tabs ?? "…"}</b>
                </div>
                <div className="mint">
                  <span>People</span>
                  <b>{stats?.people ?? "…"}</b>
                </div>
              </div>
              <div className="ph-list-head">Latest payments</div>
              {stats && stats.recent.length === 0 && <div className="ph-empty">No payments yet. Start a tab and settle the first share.</div>}
              {stats?.recent.slice(0, 4).map((p, i) => (
                <div className="ph-row" key={p.paymentHash ?? i}>
                  <span className={`ph-ico ${["butter", "sky", "lilac", "peach"][i % 4]}`}>
                    <Icon name="check" size={14} />
                  </span>
                  <div>
                    <b className="mono">{p.paymentHash ? `${p.paymentHash.slice(0, 8)}…${p.paymentHash.slice(-4)}` : "payment"}</b>
                    <span>{ago(p.at)}{p.feeMinor === "0" ? " · no fee" : ""}</span>
                  </div>
                  <em className="pos">+{formatMinor(p.amountMinor)}</em>
                </div>
              ))}
            </div>
          </div>
          {latest?.paymentHash && (
            <div className="float hash">
              <span>latest payment hash</span>
              <code>{latest.paymentHash.slice(0, 6)}…{latest.paymentHash.slice(-4)}</code>
              <i>testnet ✓</i>
            </div>
          )}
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

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
