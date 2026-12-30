import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { api } from "./api.ts";
import { Icon, Notice, usePageTitle, type Health } from "./ui.tsx";

// Each page is its own module and its own bundle chunk, loaded only when visited.
const Landing = lazy(() => import("./pages/Landing.tsx"));
const Proof = lazy(() => import("./pages/Proof.tsx"));
const AppHome = lazy(() => import("./pages/AppHome.tsx"));
const NewTab = lazy(() => import("./pages/NewTab.tsx"));
const JoinCode = lazy(() => import("./pages/JoinCode.tsx"));
const JoinLink = lazy(() => import("./pages/JoinLink.tsx"));
const TripPage = lazy(() => import("./pages/Trip.tsx"));
const HowItWorks = lazy(() => import("./pages/HowItWorks.tsx"));
const WhyFiber = lazy(() => import("./pages/WhyFiber.tsx"));
const Security = lazy(() => import("./pages/Security.tsx"));
const Network = lazy(() => import("./pages/Network.tsx"));
const Faq = lazy(() => import("./pages/Faq.tsx"));
const WalletPage = lazy(() => import("./pages/Wallet.tsx"));

/** Marketing pages use the wide layout; app pages stay phone-width. */
const WIDE = new Set(["/", "/how-it-works", "/fiber", "/security", "/network", "/faq"]);

const MENU: { to: string; label: string; icon: Parameters<typeof Icon>[0]["name"] }[] = [
  { to: "/how-it-works", label: "How it works", icon: "layers" },
  { to: "/fiber", label: "Why Fiber", icon: "bolt" },
  { to: "/security", label: "Security", icon: "shield" },
  { to: "/network", label: "Network", icon: "chart" },
  { to: "/faq", label: "FAQ", icon: "question" },
];

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [menu, setMenu] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const loc = useLocation();
  const wide = WIDE.has(loc.pathname);
  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth(null));
  }, []);
  // Every page starts at the top, and the menu closes on navigation.
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
    setMenu(false);
  }, [loc.pathname]);
  // A closed menu takes no focus and no clicks (React 18 has no inert prop, so set the attribute).
  useEffect(() => {
    panel.current?.toggleAttribute("inert", !menu);
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    // Focus moves into the menu; Escape closes it and gives focus back to the menu button.
    panel.current?.querySelector<HTMLElement>(".menu-close")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenu(false);
      menuBtn.current?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [menu]);

  return (
    <div className={`shell ${wide ? "wide" : ""}`}>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Evenlane home">
          <span className="brand-mark" aria-hidden>
            <Icon name="split" />
          </span>
          Evenlane
        </Link>
        <nav className="topnav" aria-label="Main">
          {MENU.slice(0, 4).map((m) => (
            <NavLink key={m.to} to={m.to}>{m.label}</NavLink>
          ))}
        </nav>
        <div className="topbar-right">
          <ModeBadge health={health} />
          {loc.pathname.startsWith("/t/") || loc.pathname === "/app" ? null : (
            <Link to="/app" className="btn primary launch">
              Launch app
            </Link>
          )}
          <button type="button" ref={menuBtn} className="menu-btn" aria-label={menu ? "Close menu" : "Open menu"} aria-expanded={menu} aria-controls="site-menu" onClick={() => setMenu(!menu)}>
            <Icon name={menu ? "close" : "menu"} size={22} />
          </button>
        </div>
      </header>

      <div className={`menu-backdrop ${menu ? "on" : ""}`} onClick={() => setMenu(false)} aria-hidden />
      <aside id="site-menu" ref={panel} className={`menu-panel ${menu ? "on" : ""}`} aria-hidden={!menu} aria-label="Site menu">
        <div className="menu-head">
          <span className="eyebrow">Menu</span>
          <button
            type="button"
            className="menu-close"
            aria-label="Close menu"
            tabIndex={menu ? 0 : -1}
            onClick={() => {
              setMenu(false);
              menuBtn.current?.focus({ preventScroll: true });
            }}
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="menu-group">
          <p className="eyebrow">App</p>
          <Link to="/app" className="menu-link strong" tabIndex={menu ? 0 : -1}><Icon name="split" /> Your tabs</Link>
          <Link to="/new" className="menu-link" tabIndex={menu ? 0 : -1}><Icon name="plus" /> Start a tab</Link>
          <Link to="/join" className="menu-link" tabIndex={menu ? 0 : -1}><Icon name="users" /> Join with a code</Link>
          <Link to="/wallet" className="menu-link" tabIndex={menu ? 0 : -1}><Icon name="bolt" /> Your wallet</Link>
        </div>
        <div className="menu-group">
          <p className="eyebrow">Learn</p>
          <Link to="/" className="menu-link" tabIndex={menu ? 0 : -1}><Icon name="globe" /> Home</Link>
          {MENU.map((m) => (
            <Link key={m.to} to={m.to} className="menu-link" tabIndex={menu ? 0 : -1}><Icon name={m.icon} /> {m.label}</Link>
          ))}
        </div>
        <Link to="/app" className="btn primary menu-cta" tabIndex={menu ? 0 : -1}>Launch app <Icon name="arrow" size={18} /></Link>
      </aside>

      <main key={loc.pathname} className="page-enter">
        <Suspense fallback={<p className="muted loading-page">Loading…</p>}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/app" element={<AppHome />} />
            <Route path="/new" element={<NewTab />} />
            <Route path="/join" element={<JoinCode />} />
            <Route path="/j/:code" element={<JoinLink />} />
            <Route path="/t/:tripId" element={<TripPage health={health} />} />
            <Route path="/how-it-works" element={<HowItWorks />} />
            <Route path="/fiber" element={<WhyFiber />} />
            <Route path="/security" element={<Security />} />
            <Route path="/network" element={<Network />} />
            <Route path="/faq" element={<Faq />} />
            <Route path="/proof/:hash" element={<Proof />} />
            <Route path="/wallet" element={<WalletPage />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </main>

      {wide ? (
        <footer className="site-foot">
          <div className="foot-brand">
            <Link to="/" className="brand"><span className="brand-mark" aria-hidden><Icon name="split" /></span>Evenlane</Link>
            <p>Share the trip. Settle every share in seconds, over Fiber Network.</p>
          </div>
          <div className="foot-cols">
            <div>
              <b>App</b>
              <Link to="/app">Launch app</Link>
              <Link to="/new">Start a tab</Link>
              <Link to="/join">Join with a code</Link>
            </div>
            <div>
              <b>Learn</b>
              {MENU.map((m) => <Link key={m.to} to={m.to}>{m.label}</Link>)}
            </div>
            <div>
              <b>Project</b>
              <a href="https://github.com/linoxbt/Evenlane" target="_blank" rel="noreferrer">Source code</a>
              <a href="https://github.com/nervosnetwork/fiber" target="_blank" rel="noreferrer">Fiber Network</a>
              <a href="https://www.nervos.org" target="_blank" rel="noreferrer">Nervos CKB</a>
            </div>
          </div>
          <p className="foot-note">Runs on CKB testnet: real Fiber payments, no real money. Each tab either settles over the hub's two Fiber nodes (no setup) or has everyone pay from their own node, with Evenlane never holding the money.</p>
        </footer>
      ) : (
        <footer className="foot">
          Every share settles as a real Fiber payment on CKB testnet, over the hub's nodes or your own. Testnet CKB only, so no real money.
        </footer>
      )}
    </div>
  );
}

function ModeBadge({ health }: { health: Health | null }) {
  if (!health) return null;
  const net = health.network === "mainnet" ? "mainnet" : "testnet";
  const text = `Live on CKB ${net}`;
  return (
    <span className="mode live" role="status" aria-label={text} title={`Payments go over real Fiber channels on CKB ${net}`}>
      <span className="dot" aria-hidden />
      <span className="mode-text" aria-hidden>LIVE · {net}</span>
    </span>
  );
}

function NotFound() {
  usePageTitle("Page not found");
  return (
    <Notice title="Nothing here">
      That page doesn't exist. <Link to="/app">Open the app</Link>.
    </Notice>
  );
}
