import { Comparison, CtaBand, PageHero, PaymentFlow, SectionHead } from "../marketing.tsx";
import { Icon, usePageTitle } from "../ui.tsx";

// /fiber: why each share settles over a Fiber payment channel.
export default function WhyFiber() {
  usePageTitle("Why Fiber");
  const points: [string, string][] = [
    ["Payment channels", "Two parties lock CKB in a channel once, on-chain. After that they can pay each other back and forth instantly, off-chain, as many times as they like."],
    ["Invoices with a hash", "The person being paid creates an invoice for an exact amount. It carries a payment hash, which identifies this one payment on both nodes."],
    ["Settled in seconds", "A payment over a direct channel completes in about two seconds on testnet, with no routing fee."],
    ["Built on CKB", "Fiber is the payment-channel network for Nervos CKB. Channels are backed by CKB on-chain, so balances are real, not IOUs."],
  ];
  return (
    <div className="mk">
      <PageHero icon="bolt" eyebrow="Why Fiber" title={<>Small payments, <em>finally practical.</em></>} lede="Splitting a dinner means many small payments between friends. Fiber Network makes each one instant and close to free." />
      <section className="mk-section">
        <div className="feature-grid two">
          {points.map(([t, b]) => (
            <article className="feature reveal" key={t}>
              <span className="feature-ico"><Icon name="bolt" /></span>
              <b>{t}</b>
              <p>{b}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="mk-section">
        <SectionHead eyebrow="Compared" title="Fiber against the alternatives" />
        <Comparison />
      </section>
      <section className="mk-section split-section">
        <div>
          <SectionHead eyebrow="In Evenlane" title="The exact calls Evenlane makes" lede="Evenlane talks to Fiber nodes (fnn v0.10.1) over JSON-RPC. The invoice is parsed and checked before any payment is sent." />
        </div>
        <PaymentFlow />
      </section>
      <CtaBand />
    </div>
  );
}
