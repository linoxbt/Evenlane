import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { formatMinor } from "@evenlane/ledger";
import { api, ApiError, type PaymentProof } from "../api.ts";
import { PageHero } from "../marketing.tsx";
import { CopyButton, usePageTitle } from "../ui.tsx";

/** sha256 of a 0x-hex preimage, computed in this browser, so the check does not trust the hub. */
async function sha256Hex(preimage: string): Promise<string> {
  const hex = preimage.slice(2);
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "0x" + [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Check = "checking" | "match" | "mismatch" | "none";

// /proof/:hash
export default function Proof() {
  const { hash = "" } = useParams();
  const [proof, setProof] = useState<PaymentProof | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>("checking");
  usePageTitle("Payment proof");

  useEffect(() => {
    let alive = true;
    setProof(null);
    setError(null);
    setCheck("checking");
    api
      .proof(hash)
      .then(async (p) => {
        if (!alive) return;
        setProof(p);
        if (!p.preimage) return setCheck("none");
        const h = await sha256Hex(p.preimage);
        if (alive) setCheck(h === p.paymentHash.toLowerCase() ? "match" : "mismatch");
      })
      .catch((e) => {
        if (!alive) return;
        setError(e instanceof ApiError && e.status === 404 ? "No settled payment with this hash on this hub." : e instanceof ApiError && e.status === 400 ? "That isn't a payment hash." : "The hub didn't answer. Try again in a moment.");
      });
    return () => {
      alive = false;
    };
  }, [hash]);

  return (
    <div className="mk">
      <PageHero icon="shield" eyebrow="Payment proof" title="Check a Fiber payment." lede="Only the payer learns a payment's secret, and only by paying. If the secret below hashes to the payment hash, the payment went through." />
      <section className="mk-section narrow proof">
        {error && <p className="error-line">{error}</p>}
        {!error && !proof && <p className="muted">Loading the proof…</p>}
        {proof && (
          <>
            <div className={`proof-verdict ${check}`}>
              {check === "checking" && "Checking in your browser…"}
              {check === "match" && "Verified in your browser: sha256(secret) equals the payment hash."}
              {check === "match" && proof.proofBy === "payee" && " The secret was handed in by the person who was paid, confirming they received it."}
              {check === "mismatch" && "Does not match: sha256(secret) is not the payment hash."}
              {check === "none" && "This payment settled before Evenlane kept payment secrets, so there is no secret to check."}
            </div>
            <dl className="proof-grid">
              <dt>Amount</dt>
              <dd>
                {formatMinor(proof.amountMinor)} CKB{proof.feeMinor === "0" ? " · no fee" : proof.feeMinor ? ` · fee ${formatMinor(proof.feeMinor)} CKB` : ""}
              </dd>
              <dt>Network</dt>
              <dd>Fiber on CKB {proof.network}</dd>
              {proof.settledAt && (
                <>
                  <dt>Settled</dt>
                  <dd>{new Date(proof.settledAt).toLocaleString()}</dd>
                </>
              )}
              <Field label="Payment hash" value={proof.paymentHash} />
              {proof.preimage && <Field label="Secret (preimage)" value={proof.preimage} />}
              {proof.payeePubkey && <Field label="Payee node" value={proof.payeePubkey} />}
            </dl>
            <h3>What this proves</h3>
            {proof.proofBy === "payee" ? (
              <p>
                The payee's Fiber node created the invoice and its secret; Evenlane never chose it. Here the secret was handed in by the payee, whose
                node made it, so it shows the payee confirmed being paid. It is not, on its own, evidence from the payer's node.
              </p>
            ) : (
              <p>
                The payee's Fiber node created the invoice and its secret; Evenlane never chose it. A payer's node learns the secret only when the
                payment settles, so a matching secret from the payer shows the payment went through. The invoice itself is kept private, because it
                carries a description.
              </p>
            )}
            {proof.custody === "hub" ? (
              <p className="muted">
                On this demo hub both Fiber nodes are run by the Evenlane operator, so this proves the payment moved between those
                nodes. When members connect their own nodes, the same proof shows money moved between people.
              </p>
            ) : (
              <p className="muted">
                Node to node: the payee's own Fiber node signed the invoice and the payer paid it from their own node. Evenlane never held this money;
                it only checked the secret, which was handed in by the {proof.proofBy === "payee" ? "payee" : "payer"}.
              </p>
            )}
          </>
        )}
        <p>
          <Link to="/network">See all recent payments</Link>
        </p>
      </section>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="proof-val">
        <code className="mono">{value}</code>
        <CopyButton text={value} />
      </dd>
    </>
  );
}
