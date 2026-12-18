import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, getToken, type JoinPreview } from "../api.ts";
import { Avatar, ErrorLine, Icon, Notice, errMsg } from "../ui.tsx";

// Join from an invite link (/j/:code).
export default function JoinLink() {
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
