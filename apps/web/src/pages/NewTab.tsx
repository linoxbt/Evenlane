import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api.ts";
import { ErrorLine, Icon, errMsg } from "../ui.tsx";

// Start a new tab (/new). The person who starts it is its organizer.
export default function NewTab() {
  const nav = useNavigate();
  const [tripName, setTripName] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.createTrip(tripName, name);
      nav(`/t/${r.trip.id}`);
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  return (
    <section className="card invite page-form">
      <span className="invite-ico"><Icon name="receipt" size={22} /></span>
      <p className="eyebrow">New tab</p>
      <h2 className="big">Start a tab</h2>
      <p className="muted">Name the trip, then send the link to your group. You'll be the organizer: friends settle their shares with you.</p>
      <form onSubmit={create} className="form">
        <label>
          What's it for?
          <input value={tripName} onChange={(e) => setTripName(e.target.value)} placeholder="Lisbon weekend" required maxLength={80} autoFocus />
        </label>
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada" required maxLength={40} autoComplete="given-name" />
        </label>
        <button className="btn primary" disabled={busy}>{busy ? "Creating…" : "Create tab"}</button>
      </form>
      <ErrorLine error={error} />
      <p className="small muted">Have a code instead? <Link to="/join">Join a tab</Link>.</p>
    </section>
  );
}
