import { useEffect, useState, useSyncExternalStore } from "react";
import { api, type WalletInfo } from "../api.ts";
import { wallet } from "./wallet.ts";

/** The wallet's live state; re-renders when it changes. */
export function useWallet() {
  return useSyncExternalStore(wallet.subscribe, wallet.getState);
}

let infoPromise: Promise<WalletInfo | null> | null = null;

/** Where wallets connect, from the hub (null when this hub offers no browser wallets). */
export function useWalletInfo() {
  const [info, setInfo] = useState<WalletInfo | null | undefined>(undefined);
  useEffect(() => {
    infoPromise ??= api.health().then((h) => h.wallet ?? null, () => {
      infoPromise = null;
      return null;
    });
    let live = true;
    infoPromise.then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, []);
  return info;
}
