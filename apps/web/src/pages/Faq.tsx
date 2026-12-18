import { CtaBand, FaqList, PageHero } from "../marketing.tsx";

// /faq
export default function Faq() {
  return (
    <div className="mk">
      <PageHero icon="question" eyebrow="FAQ" title="Questions, answered." lede="How tabs, keys and Fiber payments work in Evenlane." />
      <section className="mk-section narrow"><FaqList /></section>
      <CtaBand />
    </div>
  );
}
