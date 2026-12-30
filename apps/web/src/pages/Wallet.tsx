import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { CopyButton, ErrorLine, Icon, errMsg, plainCkb, short, usePageTitle } from "../ui.tsx";
import { parseBackup, wallet, type WalletChannel } from "../wallet/wallet.ts";
import { useWallet, useWalletInfo } from "../wallet/useWallet.ts";

const CKB = 100_000_000n;
const OPENING = new Set(["NegotiatingFunding", "CollaboratingFundingTx", "SigningCommitment", "AwaitingTxSignatures", "AwaitingChannelReady"]);

// The browser wallet (/wallet): a Fiber node that runs in this tab, for own-node tabs.
export default function WalletPage() {
  usePageTitle("Your wallet");
  const info = useWalletInfo();
  const w = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [amount, setAmount] = useState("1000");

  // Start the node when the page opens with a wallet in this browser.
  useEffect(() => {
    if (info && w.status === "stopped") void wallet.start(info);
  }, [info, w.status]);

  async function run(label: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(label);
    setError(null);
    setNote(null);
    try {
      await fn();
      if (done) setNote(done);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  if (info === undefined) return <p className="muted loading-page">Loading…</p>;
  if (info === null) {
    return (
      <section className="card page-form">
        <p className="eyebrow">Wallet</p>
        <h1 className="big">No browser wallets here</h1>
        <p className="muted">This Evenlane hub doesn't offer browser wallets. You can still use your own Fiber node in an own-node tab.</p>
      </section>
    );
  }

  if (w.status === "none") {
    return (
      <section className="card page-form">
        <span className="invite-ico"><Icon name="bolt" size={22} /></span>
        <p className="eyebrow">Wallet · CKB testnet</p>
        <h1 className="big">A Fiber node in your browser</h1>
        <p className="muted">
          No app to install and no node to run. This page starts a real Fiber node in this tab, then opens a payment
          channel to Evenlane's node. With it you can pay and be paid in own-node tabs, node to node.
        </p>
        <ul className="wallet-points">
          <li><Icon name="lock" size={16} /> Its keys stay in this browser. Evenlane never sees them or holds your money.</li>
          <li><Icon name="shield" size={16} /> Testnet only: the CKB has no value. Back up the keys and keep the backup private.</li>
          <li><Icon name="clock" size={16} /> It runs while this site is open in one tab.</li>
        </ul>
        <button className="btn primary wide" onClick={() => run("create", async () => wallet.create())}>Create a wallet</button>
        <label className="btn ghost wide file-btn">
          Restore from a backup file
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              const f = e.target.files?.[0];
              if (f) void run("restore", async () => wallet.restore(parseBackup(await f.text())));
            }}
          />
        </label>
        <ErrorLine error={error} />
      </section>
    );
  }

  if (w.status === "busy-elsewhere") {
    return (
      <section className="card page-form">
        <p className="eyebrow">Wallet</p>
        <h1 className="big">Open in another tab</h1>
        <p className="muted">Your wallet is already running in another tab of this browser. Use that tab, or close it and reload this one.</p>
        <button className="btn primary wide" onClick={() => location.reload()}>Reload</button>
      </section>
    );
  }

  if (w.status !== "running") {
    return (
      <section className="card page-form">
        <p className="eyebrow">Wallet</p>
        <h1 className="big">{w.status === "error" ? "The wallet didn't start" : "Starting your wallet…"}</h1>
        {w.status === "error" ? (
          <>
            <p className="error">{w.error}</p>
            <button className="btn primary wide" onClick={() => info && void wallet.start(info)}>Try again</button>
          </>
        ) : (
          <ol className="steps">
            <li className="active"><span className="step-dot" /> Loading the Fiber node (about 16 MB, once)</li>
            <li><span className="step-dot" /> Connecting to Evenlane's node</li>
          </ol>
        )}
      </section>
    );
  }

  const hub = w.channels.filter((c) => !c.token && c.peer.toLowerCase() === info.peerPubkey);
  const ready = hub.find((c) => c.state === "ChannelReady");
  const opening = hub.find((c) => OPENING.has(c.state));
  const closing = hub.find((c) => /Shutdown|Closing/i.test(c.state));
  const onChain = w.onChainMinor ? BigInt(w.onChainMinor) : null;
  const minCkb = BigInt(info.minChannelMinor) / CKB;
  let fundMinor: bigint | null = null;
  try {
    fundMinor = BigInt(Math.round(Number(amount) * 1e8));
  } catch {
    fundMinor = null;
  }
  const canOpen = !!fundMinor && fundMinor >= BigInt(info.minChannelMinor) && onChain !== null && onChain >= fundMinor + 2n * CKB;

  return (
    <div className="page-form wallet">
      <section className="card">
        <p className="eyebrow">Wallet · CKB testnet</p>
        <h1 className="big">Your wallet</h1>
        <div className="kv"><span>Node key</span><code className="mono" title={w.pubkey}>{short(w.pubkey ?? "", 12, 8)}</code><CopyButton text={w.pubkey ?? ""} /></div>
        <div className="kv"><span>Evenlane's node</span><b className={w.peerConnected ? "status succeeded" : "status pending"}>{w.peerConnected ? "Connected" : "Connecting…"}</b><span /></div>
      </section>

      <section className="card">
        <h2><Icon name="globe" /> 1. Testnet CKB</h2>
        <p className="muted small">CKB at this address funds your channel. It has no value; it comes from the testnet faucet.</p>
        <div className="kv"><span>Address</span><code className="mono" title={w.address}>{short(w.address ?? "", 12, 8)}</code><CopyButton text={w.address ?? ""} /></div>
        <div className="kv"><span>On chain</span><b className="num">{onChain === null ? "…" : `${plainCkb(onChain.toString())} CKB`}</b><span /></div>
        {info.faucet && (onChain === null || onChain < 2000n * CKB) && (
          <button
            className="btn primary wide"
            disabled={!!busy}
            onClick={() => run("faucet", () => wallet.claimFaucet(), "Claimed 10,000 testnet CKB. It arrives in a block or two (about a minute); the balance updates by itself.")}
          >
            {busy === "faucet" ? "Asking the faucet…" : "Get 10,000 testnet CKB"}
          </button>
        )}
        <p className="muted small">Or claim it yourself at <a href="https://faucet.nervos.org" target="_blank" rel="noreferrer">faucet.nervos.org</a> with the address above.</p>
      </section>

      <section className="card">
        <h2><Icon name="bolt" /> 2. Channel to Evenlane</h2>
        {ready ? (
          <ChannelCard c={ready} busy={!!busy} onClose={() => run("close", () => wallet.closeChannel(ready.channelId), "Closing. The CKB returns to your address on chain once the closing transaction confirms.")} />
        ) : opening ? (
          <ol className="steps">
            <li className="done"><span className="step-dot" /> Channel proposed to Evenlane's node</li>
            <li className="active"><span className="step-dot" /> Funding transaction confirming on CKB testnet ({opening.state})</li>
            <li><span className="step-dot" /> Ready to pay and be paid</li>
          </ol>
        ) : closing ? (
          <p className="muted">Your channel is closing ({closing.state}). Its CKB returns to your address on chain.</p>
        ) : (
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (fundMinor) void run("open", () => wallet.openChannel(fundMinor!), "Evenlane's node took the channel. It is ready once its funding transaction confirms, usually within a minute or two.");
            }}
          >
            <p className="muted small">
              You put CKB into the channel; Evenlane's node adds some on its side, so you can be paid too. Payments then move
              along it in seconds, with no fee to Evenlane.
            </p>
            <label>
              <span>Your side (CKB)<span className="hint">at least {minCkb.toString()}</span></span>
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="num" />
            </label>
            <button className="btn primary wide" disabled={!!busy || !canOpen}>{busy === "open" ? "Asking Evenlane's node…" : "Open channel"}</button>
            {onChain !== null && fundMinor !== null && onChain < fundMinor + 2n * CKB && <p className="muted small">Your address needs a little more CKB than the channel, for fees. Get testnet CKB first.</p>}
          </form>
        )}
      </section>

      <ErrorLine error={error} />
      {note && <p className="settled center small">{note}</p>}

      <section className="card">
        <h2><Icon name="split" /> 3. Use it in a tab</h2>
        <p className="muted small">
          In an own-node tab, connect this wallet as your node. Then "Ask with my wallet" makes the invoice for what
          you're owed, and "Pay from my wallet" pays a share and hands in the payment secret for you.
        </p>
        <Link to="/new" className="btn ghost wide">Start an own-node tab</Link>
      </section>

      <section className="card">
        <h2><Icon name="lock" /> Backup</h2>
        <p className="muted small">
          The backup holds your keys, so it restores your on-chain CKB in another browser. It does not hold open
          channels: close your channel before moving to another browser, or clearing this site's data.
        </p>
        <button
          className="btn ghost wide"
          onClick={() => {
            const blob = new Blob([wallet.backupText()], { type: "application/json" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = `evenlane-wallet-${(w.pubkey ?? "").slice(0, 8)}.json`;
            a.click();
            URL.revokeObjectURL(a.href);
          }}
        >
          Download backup
        </button>
        <button
          className="btn ghost small"
          disabled={!!busy || hub.some((c) => !/Closed/i.test(c.state))}
          title={hub.some((c) => !/Closed/i.test(c.state)) ? "Close your channel first" : undefined}
          onClick={() => {
            if (confirm("Remove this wallet from this browser? Without a backup, its CKB is gone.")) void run("remove", () => wallet.remove());
          }}
        >
          Remove wallet from this browser
        </button>
      </section>
    </div>
  );
}

function ChannelCard({ c, busy, onClose }: { c: WalletChannel; busy: boolean; onClose: () => void }) {
  return (
    <>
      <div className="wallet-balances">
        <div><span className="eyebrow">You can pay</span><b className="num big">{plainCkb(c.localMinor)}</b><span className="muted small">CKB</span></div>
        <div><span className="eyebrow">You can receive</span><b className="num big">{plainCkb(c.remoteMinor)}</b><span className="muted small">CKB</span></div>
      </div>
      <p className="muted small">Ready. Part of each side is kept back by the channel as a reserve.</p>
      <button className="btn ghost small" disabled={busy} onClick={() => confirm("Close the channel? Its CKB returns to your address on chain.") && onClose()}>Close channel</button>
    </>
  );
}
