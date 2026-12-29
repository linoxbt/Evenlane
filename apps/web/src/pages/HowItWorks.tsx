import { usePageTitle } from "../ui.tsx";
import { CtaBand, HowSteps, PageHero, PaymentFlow, SectionHead } from "../marketing.tsx";

// /how-it-works: the full walkthrough of a tab, from first receipt to the last settled share.
export default function HowItWorks() {
  usePageTitle("How it works");
  return (
    <div className="mk">
      <PageHero icon="layers" eyebrow="How it works" title={<>One tab. Every share <em>settled.</em></>} lede="A tab is a shared list of what each person paid. Evenlane works out who owes whom, and each share is paid back as its own Fiber payment." />
      <section className="mk-section"><HowSteps /></section>
      <section className="mk-section split-section">
        <div>
          <SectionHead eyebrow="Paying a share" title="What happens when you tap Pay" lede="Four calls to the Fiber nodes, all checked before and after. If anything is unclear, the payment waits instead of guessing." />
        </div>
        <PaymentFlow />
      </section>
      <CtaBand />
    </div>
  );
}
