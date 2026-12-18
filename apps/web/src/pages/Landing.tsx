import { Link } from "react-router-dom";
import { savedTrips } from "../api.ts";
import { Avatar, Icon, tintOf } from "../ui.tsx";

// Landing page: marketing only. Creating and joining a tab live on their own pages.
export default function Landing() {
  const trips = savedTrips();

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
