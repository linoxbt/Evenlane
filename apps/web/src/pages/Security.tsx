import { CtaBand, PageHero, SafetyGrid, SectionHead } from "../marketing.tsx";

// /security: payment safety rules and what the hosted version simplifies.
export default function Security() {
  const limits: [string, string][] = [
    ["Testnet only", "Evenlane runs on CKB testnet. Payments are real Fiber payments, but testnet CKB has no market value."],
    ["Two shared nodes", "In this hosted version the server drives two Fiber nodes: the organizer is paid on one and guests pay from the other. In a full deployment each person would bring their own node or wallet."],
    ["Payment cap", "Each payment is capped at 20 CKB on the hosted version."],
    ["Lost phone, lost key", "Your access to a tab is a key on your phone. If you lose it, ask someone in the tab for the link and join again."],
  ];
  return (
    <div className="mk">
      <PageHero icon="shield" eyebrow="Security" title={<>Money should be <em>boringly safe.</em></>} lede="Evenlane is built so that a dropped connection, a retry or a confused tap can never pay the same share twice." />
      <section className="mk-section"><SafetyGrid /></section>
      <section className="mk-section narrow">
        <SectionHead eyebrow="Stated plainly" title="What this version simplifies" />
        <div className="plain-list">
          {limits.map(([t, b]) => (
            <div key={t} className="reveal">
              <b>{t}</b>
              <p>{b}</p>
            </div>
          ))}
        </div>
      </section>
      <CtaBand />
    </div>
  );
}
