import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatMinor } from "@evenlane/ledger";
import { ApiError } from "./api.ts";

export type Health = { fiberMode: "live"; network: string; settlement?: "organizer" | "any" };

// ---------------- helpers ----------------

export const ckb = (minor: string) => `${formatMinor(minor)} CKB`;
/** 2000000000 -> "20", 550000000 -> "5.5": for amounts people type or read in a sentence. */
export const plainCkb = (minor: string) => formatMinor(minor).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

// A tab settles in CKB or in a token (a stablecoin). These name and format amounts in the tab's own unit.
type AssetLike = { kind: "ckb" } | { kind: "udt"; name: string; displayDecimals: number } | null | undefined;
/** "CKB", or the token's name. */
export const unitOf = (asset: AssetLike) => (asset && asset.kind === "udt" ? asset.name : "CKB");
export const decimalsOf = (asset: AssetLike) => (asset && asset.kind === "udt" ? asset.displayDecimals : 8);
/** Every decimal place, e.g. "1.50000000". */
export const fullAmount = (minor: string, asset: AssetLike) => formatMinor(minor, decimalsOf(asset));
/** Trailing zeros dropped, e.g. "1.5". */
export const plainAmount = (minor: string, asset: AssetLike) =>
  fullAmount(minor, asset).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
/** Every decimal place and the unit: "1.50000000 tUSD". */
export const amountWithUnit = (minor: string, asset: AssetLike) => `${fullAmount(minor, asset)} ${unitOf(asset)}`;
/** "1.5 tUSD", "2.33333333 CKB". */
export const money = (minor: string, asset: AssetLike) => `${plainAmount(minor, asset)} ${unitOf(asset)}`;
/** The smallest step, as words: "shannon" for CKB, "0.00000001 tUSD" for a token. */
export const smallestStep = (asset: AssetLike) =>
  asset && asset.kind === "udt" ? `${(1 / 10 ** asset.displayDecimals).toFixed(asset.displayDecimals)} ${asset.name}` : "shannon";
export const short = (s: string, head = 10, tail = 8) => (s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s);

export const ICONS: Record<string, ReactNode> = {
  split: <path d="M12 21v-7m0 0L6 8m6 6 6-6M6 8V4m0 4H2m4 0h0m12 0V4m0 4h4" />,
  users: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
      <path d="M16 5.2a3 3 0 0 1 0 5.6M18 14c2 .8 3 2.7 3 6" />
    </>
  ),
  receipt: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
      <path d="M9 8h6M9 12h6" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  arrow: <path d="M5 12h14m-6-6 6 6-6 6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  shield: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9.5" rx="2.5" />
      <path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3 9 5-9 5-9-5z" />
      <path d="m3 13 9 5 9-5" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.5 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.5-3.5-8.5s1-5.9 3.5-8.5z" />
    </>
  ),
  chart: <path d="M4 20V10m6 10V4m6 16v-7m4 7H3" />,
  scale: (
    <>
      <path d="M12 4v16M6 20h12M5 8h14" />
      <path d="m5 8-3 6a3 3 0 0 0 6 0zM19 8l-3 6a3 3 0 0 0 6 0z" />
    </>
  ),
  question: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01" />
    </>
  ),
};

export function Icon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICONS[name]}
    </svg>
  );
}

export const TINTS = ["peach", "butter", "sky", "lilac", "mint", "rose"] as const;
export const tintOf = (key: string) => {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
};
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join("") || "?";

export function Avatar({ name, id, size = "md" }: { name: string; id?: string; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={`avatar ${size} ${tintOf(id ?? name)}`} aria-hidden>
      {initials(name)}
    </span>
  );
}

/** Big balance figure: whole units large, the smaller digits smaller. */
export function Amount({ minor, asset, className = "" }: { minor: string; asset?: AssetLike; className?: string }) {
  const [whole, frac] = fullAmount(minor, asset).split(".");
  return (
    <span className={`amount-fig ${className}`}>
      <span className="whole">{whole}</span>
      {frac && <span className="frac">.{frac}</span>}
      <span className="unit">{unitOf(asset)}</span>
    </span>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn ghost small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = document.createElement("textarea");
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="error" role="alert">{error}</p> : null;
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card notice">
      <h2>{title}</h2>
      <p>{children}</p>
    </section>
  );
}

/** Sets the browser tab title for a page. */
export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    document.title = title ? `${title} · Evenlane` : "Evenlane: split group costs, settle over Fiber";
  }, [title]);
}

/** A Fiber node key: 66 hex characters starting 02 or 03, without 0x (spaces and 0x are tolerated). */
export const cleanNodeKey = (s: string) => s.trim().replace(/^0x/i, "").toLowerCase();
export const isNodeKey = (s: string) => /^0[23][0-9a-f]{64}$/.test(cleanNodeKey(s));

export const errMsg = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : "Something went wrong.");
/** Stored payment errors look like "CODE: sentence"; show the sentence. */
export const friendlyError = (s: string) => s.replace(/^[A-Z_]+:\s*/, "");

/**
 * A bottom sheet dialog: focus moves into it and stays there, Escape or the backdrop closes it, and
 * focus goes back to what opened it.
 */
export function Sheet({ label, onClose, closeLabel = "Close", children }: { label: string; onClose: () => void; closeLabel?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const box = ref.current!;
    const focusables = () => [...box.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])')];
    (box.querySelector<HTMLElement>("[autofocus]") ?? box.querySelector<HTMLElement>("h2") ?? box).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close.current();
      } else if (e.key === "Tab") {
        const f = focusables();
        if (!f.length) return;
        const first = f[0]!, last = f[f.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label} ref={ref} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" aria-hidden />
        <div className="sheet-head">
          <h2 tabIndex={-1}>{label}</h2>
          <button type="button" className="btn ghost small" onClick={onClose}>
            {closeLabel}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
