import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, getToken } from "../api.ts";
import { ErrorLine, Icon, errMsg } from "../ui.tsx";

// Join with a typed code (/join). Invite links go to /j/:code instead.
export default function JoinCode() {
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
      // Already in this tab on this device? Open it instead of joining twice.
      const preview = await api.joinPreview(code);
      if (getToken(preview.tripId)) return nav(`/t/${preview.tripId}`);
      const r = await api.joinTrip(code, name);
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
      <h2 className="big">Join with a code</h2>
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
