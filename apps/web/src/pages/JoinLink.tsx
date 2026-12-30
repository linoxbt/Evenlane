import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError, api, getToken, type JoinPreview } from "../api.ts";
import { Avatar, ErrorLine, Icon, Notice, cleanNodeKey, errMsg, isNodeKey, usePageTitle } from "../ui.tsx";

// Join from an invite link (/j/:code).
export default function JoinLink() {
  const { code = "" } = useParams();
  const nav = useNavigate();
  const [preview, setPreview] = useState<JoinPreview | null>(null);
  const [missing, setMissing] = useState(false);
  const [name, setName] = useState("");
  const [nodeKey, setNodeKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  usePageTitle(preview ? `Join ${preview.tripName}` : "Join a tab");

  useEffect(() => {
    api
      .joinPreview(code)
      .then(setPreview)
      .catch((e) => (e instanceof ApiError && e.status === 404 ? setMissing(true) : setError(errMsg(e))));
  }, [code]);

  async function join(e: FormEvent) {
    e.preventDefault();
    if (nodeKey.trim() && !isNodeKey(nodeKey)) return setError("A node key is the 66-character pubkey from node_info (it starts with 02 or 03).");
    setBusy(true);
    setError(null);
    try {
      const r = await api.joinTrip(code, name.trim(), nodeKey.trim() ? cleanNodeKey(nodeKey) : undefined);
      nav(`/t/${r.trip.id}`, { replace: true });
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  if (missing) {
    return (
      <Notice title="This invite link doesn't work">
        No tab uses the code <span className="mono">{code}</span>. Check the link with the person who sent it, or <Link to="/join">type the code</Link>.
      </Notice>
    );
  }

  if (preview && getToken(preview.tripId)) {
    return (
      <Notice title="You're already in this tab">
        This device already has a place in <b>{preview.tripName}</b>. <Link to={`/t/${preview.tripId}`}>Open the tab</Link>.
      </Notice>
    );
  }

  const own = preview?.settlement === "own";
  return (
    <section className="card invite page-form">
      <span className="invite-ico"><Icon name="users" size={22} /></span>
      <p className="eyebrow">You're invited to a tab</p>
      <h1 className="big">{preview?.tripName ?? <span className="skeleton-line" aria-label="Loading" />}</h1>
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
      {own && <p className="small muted">In this tab everyone pays and is paid on their own Fiber node.</p>}
      <form onSubmit={join} className="form">
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Cho" required maxLength={40} autoFocus />
        </label>
        {own && (
          <label>
            <span>Your node key<span className="hint">(optional now, needed to be paid)</span></span>
            <input value={nodeKey} onChange={(e) => setNodeKey(e.target.value)} placeholder="02… or 03… (66 characters)" className="mono" spellCheck={false} autoCapitalize="off" />
            <span className="small muted">No Fiber node? Leave this empty and connect a <Link to="/wallet">browser wallet</Link> in the tab.</span>
          </label>
        )}
        <button className="btn primary" disabled={busy || !preview}>{busy ? "Joining…" : "Join tab"}</button>
      </form>
      <ErrorLine error={error} />
    </section>
  );
}
