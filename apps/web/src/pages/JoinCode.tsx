import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, getToken } from "../api.ts";
import { ErrorLine, Icon, errMsg, usePageTitle } from "../ui.tsx";

// Join with a typed code (/join). Invite links go to /j/:code instead.
export default function JoinCode() {
  usePageTitle("Join with a code");
  const nav = useNavigate();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Already in this tab on this device? Open it instead of joining twice. An own-node tab asks
      // for the node key on its invite page.
      const preview = await api.joinPreview(code.trim());
      if (getToken(preview.tripId)) return nav(`/t/${preview.tripId}`);
      if (preview.settlement === "own") return nav(`/j/${encodeURIComponent(code.trim().toUpperCase())}`);
      const r = await api.joinTrip(code.trim(), name.trim());
      nav(`/t/${r.trip.id}`);
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  return (
    <section className="card invite page-form">
      <span className="invite-ico"><Icon name="users" size={22} /></span>
      <p className="eyebrow">Join a tab</p>
      <h1 className="big">Join with a code</h1>
      <p className="muted">Ask the organizer for the tab's code, or just open the link they sent.</p>
      <form onSubmit={join} className="form">
        <label>
          Join code
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="7KQ2M9XH4D" required className="mono" autoCapitalize="characters" autoFocus />
        </label>
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Bao" required maxLength={40} />
        </label>
        <button className="btn primary" disabled={busy}>{busy ? "Joining…" : "Join tab"}</button>
      </form>
      <ErrorLine error={error} />
      <p className="small muted">Organizing instead? <Link to="/new">Start a tab</Link>.</p>
    </section>
  );
}
