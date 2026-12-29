import { usePageTitle } from "../ui.tsx";
import { CtaBand, PageHero, RecentPayments, SectionHead, StatsBand } from "../marketing.tsx";

// /network: live figures and the latest Fiber payments settled through Evenlane.
export default function Network() {
  usePageTitle("Network");
  return (
    <div className="mk">
      <PageHero icon="chart" eyebrow="Network" title={<>Live on <em>CKB testnet.</em></>} lede="Every figure on this page comes straight from the Evenlane hub and refreshes on its own. Names and tabs stay private; only amounts and payment hashes are shown." />
      <StatsBand />
      <section className="mk-section narrow">
        <SectionHead eyebrow="Latest payments" title="Settled over Fiber" lede="Each row is a share paid over a Fiber channel and confirmed on the node that sent it." />
        <RecentPayments />
      </section>
      <CtaBand />
    </div>
  );
}
