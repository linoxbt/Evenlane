// Landing page: marketing only. The app itself starts at /app.
import { Link } from "react-router-dom";
import { formatMinor } from "@evenlane/ledger";
import { Icon, usePageTitle } from "../ui.tsx";
import { Comparison, CtaBand, FaqList, Features, HowSteps, LaunchButtons, PaymentFlow, SafetyGrid, SectionHead, StatsBand, UseCases, ago, shortHash, useNetworkStats } from "../marketing.tsx";

export default function Landing() {
  usePageTitle(null);
  const { stats } = useNetworkStats();
  const latest = stats?.recent[0];
  return (
    <div className="mk">
      <section className="landing">
        <div className="landing-copy reveal">
          <span className="pill-note">
            <Icon name="bolt" size={14} /> Built on Fiber Network · live on CKB testnet
          </span>
          <h1>
            Share the trip. <em>Settle every share in seconds.</em>
          </h1>
          <p className="lede">
            One person pays. Evenlane splits it to the last shannon, cancels out debts that run both ways, and each friend settles their share with a real Fiber payment over a CKB payment channel. No IOUs, no sign-up.
          </p>
          <LaunchButtons />
          <p className="no-login">
            Or <Link to="/join">join a tab with a code</Link>. No account, no password.
          </p>
          <ul className="hero-points">
            <li><Icon name="check" size={16} /> Exact splits in shannons</li>
            <li><Icon name="check" size={16} /> About 2 s per payment</li>
            <li><Icon name="check" size={16} /> No routing fee on a direct channel</li>
          </ul>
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
              {stats?.recent.slice(0, 3).map((p, i) => (
                <div className="ph-row" key={p.paymentHash ?? i}>
                  <span className={`ph-ico ${["butter", "sky", "lilac", "peach"][i % 4]}`}>
                    <Icon name="check" size={14} />
                  </span>
                  <div>
                    <b className="mono">{shortHash(p.paymentHash)}</b>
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
              <code>{shortHash(latest.paymentHash, 6, 4)}</code>
              <i>testnet ✓</i>
            </div>
          )}
        </div>
      </section>

      <StatsBand />

      <section className="mk-section" id="how">
        <SectionHead eyebrow="How it works" title={<>From receipt to settled, <em>in three taps.</em></>} lede="Evenlane keeps the tab. Fiber moves the money. Nobody has to chase anyone." />
        <HowSteps limit={3} />
        <p className="section-more"><Link to="/how-it-works">The full walkthrough <Icon name="arrow" size={16} /></Link></p>
      </section>

      <section className="mk-section">
        <SectionHead eyebrow="Features" title="Everything a shared tab needs. Nothing it doesn't." />
        <Features />
      </section>

      <section className="mk-section split-section">
        <div>
          <SectionHead eyebrow="Under the hood" title={<>Every share is a <em>real Fiber payment.</em></>} lede="When you tap Pay, the payee's Fiber node issues an invoice for your share, it is paid over a payment channel, and the result is confirmed on the node that paid. Bring your own nodes and Evenlane never touches the money." />
          <p className="section-more"><Link to="/fiber">Why Fiber <Icon name="arrow" size={16} /></Link></p>
        </div>
        <PaymentFlow />
      </section>

      <section className="mk-section">
        <SectionHead eyebrow="Why Fiber" title="Built for small payments between friends." lede="Payment channels make paying back 3.33 CKB as quick and cheap as it should be." />
        <Comparison />
      </section>

      <section className="mk-section">
        <SectionHead eyebrow="Made for" title="Any group that shares costs." />
        <UseCases />
      </section>

      <section className="mk-section">
        <SectionHead eyebrow="Safety" title={<>Money should be <em>boringly safe.</em></>} lede="Payment safety rules that hold up when connections drop." />
        <SafetyGrid limit={3} />
        <p className="section-more"><Link to="/security">How Evenlane keeps payments safe <Icon name="arrow" size={16} /></Link></p>
      </section>

      <section className="mk-section narrow">
        <SectionHead eyebrow="FAQ" title="Questions, answered." center />
        <FaqList limit={4} />
        <p className="section-more center"><Link to="/faq">All questions <Icon name="arrow" size={16} /></Link></p>
      </section>

      <CtaBand />
    </div>
  );
}
