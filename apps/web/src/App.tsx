import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Route, Routes } from "react-router-dom";
import { api } from "./api.ts";
import { Icon, Notice, PROOF_URL, type Health } from "./ui.tsx";

// Each page is its own module and its own bundle chunk, loaded only when visited.
const Landing = lazy(() => import("./pages/Landing.tsx"));
const NewTab = lazy(() => import("./pages/NewTab.tsx"));
const JoinCode = lazy(() => import("./pages/JoinCode.tsx"));
const JoinLink = lazy(() => import("./pages/JoinLink.tsx"));
const TripPage = lazy(() => import("./pages/Trip.tsx"));

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth(null));
  }, []);
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Evenlane home">
          <span className="brand-mark" aria-hidden>
            <Icon name="split" />
          </span>
          Evenlane
        </Link>
        <div className="topbar-right">
          <ModeBadge health={health} />
        </div>
      </header>
      <main>
        <Suspense fallback={<p className="muted loading-page">Loading…</p>}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/new" element={<NewTab />} />
          <Route path="/join" element={<JoinCode />} />
          <Route path="/j/:code" element={<JoinLink />} />
          <Route path="/t/:tripId" element={<TripPage health={health} />} />
          <Route path="*" element={<Notice title="Nothing here">That page doesn't exist. <Link to="/">Start or join a tab</Link>.</Notice>} />
        </Routes>
        </Suspense>
      </main>
      <footer className="foot">
        {health?.fiberMode === "live" ? (
          <>Every share settles as a real Fiber payment over a CKB testnet channel. In this hosted demo the tab's organizer is paid on one demo Fiber node and guests pay from the other, and the server drives both nodes for you, so guests pay the organizer (not each other). Testnet CKB only: no real money.</>
        ) : (
          <>This deployment simulates payments (mock mode), so no money moves here. The real Fiber testnet payment is shown in the video and written up in the demo notes.</>
        )}
        {health?.fiberMode === "mock" && health.liveProofHash && (
          <div className="proof">
            Live testnet proof: <a href={PROOF_URL} target="_blank" rel="noreferrer"><code>{health.liveProofHash}</code></a>
          </div>
        )}
      </footer>
    </div>
  );
}

function ModeBadge({ health }: { health: Health | null }) {
  if (!health) return null;
  const live = health.fiberMode === "live";
  const badge = (
    <span className={`mode ${live ? "live" : "mock"}`} title={live ? "Payments go over real Fiber testnet channels" : "Payments are simulated on this deployment. Tap for the live testnet proof."}>
      <span className="dot" />
      {live ? "LIVE · testnet" : "MOCK"}
    </span>
  );
  if (!live && health.liveProofHash) {
    return (
      <a href={PROOF_URL} target="_blank" rel="noreferrer" className="mode-link" aria-label="Mock mode. Open the live testnet proof">
        {badge}
      </a>
    );
  }
  return badge;
}
