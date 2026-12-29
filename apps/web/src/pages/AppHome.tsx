import { Link } from "react-router-dom";
import { savedTrips } from "../api.ts";
import { Icon, tintOf, usePageTitle } from "../ui.tsx";

// /app: the app's home. Your tabs on this device, and the two ways in.
export default function AppHome() {
  usePageTitle("Your tabs");
  const trips = savedTrips();
  return (
    <div className="app-home reveal">
      <p className="eyebrow">Evenlane app</p>
      <h1 className="app-title">Your tabs</h1>
      <div className="app-actions">
        <Link to="/new" className="action-card lime">
          <span className="action-ico"><Icon name="plus" size={22} /></span>
          <b>Start a tab</b>
          <span>Name the trip and invite your group</span>
        </Link>
        <Link to="/join" className="action-card">
          <span className="action-ico"><Icon name="users" size={22} /></span>
          <b>Join with a code</b>
          <span>Got a code from a friend? Enter it here</span>
        </Link>
      </div>
      <section className="card">
        <div className="card-head">
          <h2>On this device</h2>
        </div>
        {trips.length === 0 ? (
          <p className="muted empty">No tabs yet. Start one, or open the invite link a friend sent you.</p>
        ) : (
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
        )}
      </section>
    </div>
  );
}
