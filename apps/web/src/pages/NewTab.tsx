import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { AssetOption, Settlement } from "@evenlane/shared";
import { api } from "../api.ts";
import { ErrorLine, Icon, cleanNodeKey, errMsg, isNodeKey, usePageTitle } from "../ui.tsx";

// Start a new tab (/new). The person who starts it is its organizer.
export default function NewTab() {
  usePageTitle("Start a tab");
  const nav = useNavigate();
  const [tripName, setTripName] = useState("");
  const [name, setName] = useState("");
  const [settlement, setSettlement] = useState<Settlement>("hub");
  const [nodeKey, setNodeKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A hub that holds no money (mainnet, or EVENLANE_HUB_TABS=0) offers own-node tabs only.
  const [hubTabs, setHubTabs] = useState(true);
  // What the tab settles in: CKB, or a stablecoin the hub offers (its value doesn't move with CKB's price).
  const [assets, setAssets] = useState<AssetOption[]>([]);
  const [assetName, setAssetName] = useState("CKB");
  useEffect(() => {
    api.health().then((h) => {
      if (h?.hubTabs === false) {
        setHubTabs(false);
        setSettlement("own");
      }
      setAssets(h?.assets ?? []);
    }).catch(() => undefined);
  }, []);
  const chosen = assets.find((a) => a.name === assetName);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (settlement === "own" && nodeKey.trim() && !isNodeKey(nodeKey)) {
      setError("A node key is the 66-character pubkey from node_info (it starts with 02 or 03).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const asset = chosen && chosen.kind === "udt" ? { kind: "udt" as const, name: chosen.name } : { kind: "ckb" as const };
      const r = await api.createTrip(tripName.trim(), name.trim(), settlement, settlement === "own" && nodeKey.trim() ? cleanNodeKey(nodeKey) : undefined, asset);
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
      <h1 className="big">Start a tab</h1>
      <p className="muted">Name the trip, then send the link to your group. You'll be the organizer.</p>
      <form onSubmit={create} className="form">
        <label>
          What's it for?
          <input value={tripName} onChange={(e) => setTripName(e.target.value)} placeholder="Lisbon weekend" required maxLength={80} autoFocus />
        </label>
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada" required maxLength={40} autoComplete="given-name" />
        </label>
        {assets.length > 1 && (
          <fieldset className="choice">
            <legend>Settle in</legend>
            {assets.map((a) => (
              <label key={a.name} className={`choice-opt ${assetName === a.name ? "on" : ""}`}>
                <input type="radio" name="asset" value={a.name} checked={assetName === a.name} onChange={() => setAssetName(a.name)} />
                <span>
                  <b>{a.kind === "ckb" ? "CKB" : `${a.name}${a.peg ? `, a ${a.peg} stablecoin` : ""}`}</b>
                  <span className="small muted">
                    {a.kind === "ckb"
                      ? "Shares are in CKB, whose price moves: a share worth $10 today may be worth more or less when it's paid."
                      : `Shares keep their value${a.peg ? ` in ${a.peg}` : ""} until they're paid. Payments go over a ${a.name} Fiber channel.`}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <fieldset className="choice">
          <legend>How will people pay?</legend>
          {hubTabs && <label className={`choice-opt ${settlement === "hub" ? "on" : ""}`}>
            <input type="radio" name="settlement" value="hub" checked={settlement === "hub"} onChange={() => setSettlement("hub")} />
            <span>
              <b>Try it now, no setup</b>
              <span className="small muted">Payments go over the demo's two testnet Fiber nodes, which the demo holds. Money between guests goes through you, the organizer.</span>
            </span>
          </label>}
          <label className={`choice-opt ${settlement === "own" ? "on" : ""}`}>
            <input type="radio" name="settlement" value="own" checked={settlement === "own"} onChange={() => setSettlement("own")} />
            <span>
              <b>Everyone uses their own Fiber node</b>
              <span className="small muted">Each person is paid on their own node and pays from it. Evenlane never holds the money; it checks invoices and payment secrets. Anyone can owe anyone.</span>
            </span>
          </label>
        </fieldset>
        {settlement === "own" && (
          <label>
            <span>Your node key<span className="hint">(optional now, needed to be paid)</span></span>
            <input value={nodeKey} onChange={(e) => setNodeKey(e.target.value)} placeholder="02… or 03… (66 characters, from node_info)" className="mono" spellCheck={false} autoCapitalize="off" />
            <span className="small muted">No Fiber node? Leave this empty and connect a <Link to="/wallet">browser wallet</Link> in the tab.</span>
          </label>
        )}
        <button className="btn primary" disabled={busy}>{busy ? "Creating…" : "Create tab"}</button>
      </form>
      <ErrorLine error={error} />
      <p className="small muted">Have a code instead? <Link to="/join">Join a tab</Link>.</p>
    </section>
  );
}
