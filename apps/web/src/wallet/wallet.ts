// A Fiber node that runs in this browser tab (fiber-js: the fnn node compiled to WebAssembly).
// Its keys stay in this browser; its channel state lives in this browser's IndexedDB. Evenlane's hub
// never sees either: it only tells the wallet which node to open a channel to (the hub's receiving
// node, over a public WebSocket address) and claims testnet CKB from the faucet for it.
//
// Testnet only. The keys are kept in localStorage, unencrypted, like a browser extension's would be
// without a password: anyone who can run code on this site in this browser could read them.
import type { WalletInfo } from "../api.ts";
import { api } from "../api.ts";
import { encodeAddress, type LockScript } from "./address.ts";

const KEYS = "evenlane.wallet.v1";
const DB_PREFIX = "/evenlane-wallet";
const LOCK = "evenlane-wallet";

export type WalletKeys = { version: 1; fiberKey: string; ckbKey: string; createdAt: string };
export type WalletChannel = {
  channelId: string;
  peer: string;
  state: string;
  localMinor: string;
  remoteMinor: string;
  /** The channel is in a token, not CKB. */
  token: boolean;
};
export type WalletState = {
  status: "none" | "stopped" | "starting" | "running" | "busy-elsewhere" | "error";
  error?: string;
  pubkey?: string;
  address?: string;
  onChainMinor?: string;
  peerConnected?: boolean;
  channels: WalletChannel[];
};

// Fiber's own types are loose (JSON from the node); only the fields used here are named.
type FiberNode = {
  start: (config: string, fiberKey: Uint8Array, ckbKey?: Uint8Array, chainSpec?: string, logLevel?: "trace" | "debug" | "info" | "error", prefix?: string) => Promise<void>;
  getDefaultConfig: (network: "mainnet" | "testnet", ckbRpcUrl: string) => string;
  invokeCommand: (name: string, args?: unknown[]) => Promise<any>;
  stop: () => Promise<void>;
};

const hex = (h: string) => Uint8Array.from((h.replace(/^0x/, "").match(/../g) ?? []).map((b) => parseInt(b, 16)));
const randomHex = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
const isKey = (k: unknown) => typeof k === "string" && /^[0-9a-f]{64}$/.test(k);
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const stateName = (s: any): string => (typeof s === "string" ? s : s?.state_name ?? "Unknown");

export function readKeys(): WalletKeys | null {
  try {
    const k = JSON.parse(localStorage.getItem(KEYS) ?? "null");
    return k && k.version === 1 && isKey(k.fiberKey) && isKey(k.ckbKey) ? k : null;
  } catch {
    return null;
  }
}

/** Parse a backup file's text; throws a message a person can act on. */
export function parseBackup(text: string): WalletKeys {
  let k: any;
  try {
    k = JSON.parse(text);
  } catch {
    throw new Error("That file isn't an Evenlane wallet backup.");
  }
  if (!k || k.version !== 1 || !isKey(k.fiberKey) || !isKey(k.ckbKey)) throw new Error("That file isn't an Evenlane wallet backup.");
  return { version: 1, fiberKey: k.fiberKey, ckbKey: k.ckbKey, createdAt: typeof k.createdAt === "string" ? k.createdAt : new Date().toISOString() };
}

class Wallet {
  private node: FiberNode | null = null;
  private info: WalletInfo | null = null;
  private releaseLock: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private poll: ReturnType<typeof setInterval> | null = null;
  state: WalletState = { status: readKeys() ? "stopped" : "none", channels: [] };

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.state;
  private set(patch: Partial<WalletState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  hasKeys() {
    return !!readKeys();
  }

  /** New keys, made in this browser. */
  create() {
    if (readKeys()) throw new Error("This browser already has a wallet.");
    const keys: WalletKeys = { version: 1, fiberKey: randomHex(), ckbKey: randomHex(), createdAt: new Date().toISOString() };
    localStorage.setItem(KEYS, JSON.stringify(keys));
    this.set({ status: "stopped" });
  }

  /** Keys from a backup file. Channels opened elsewhere are not in it, only the keys. */
  restore(keys: WalletKeys) {
    if (readKeys()) throw new Error("This browser already has a wallet. Remove it first.");
    localStorage.setItem(KEYS, JSON.stringify(keys));
    this.set({ status: "stopped" });
  }

  backupText() {
    const k = readKeys();
    if (!k) throw new Error("No wallet in this browser.");
    return JSON.stringify({ ...k, note: "Evenlane browser wallet (CKB testnet). Anyone with this file can spend its CKB. It restores the keys, not open channels." }, null, 2);
  }

  /** Start the node in this tab and connect it to the hub's node. Idempotent. */
  async start(info: WalletInfo) {
    if (this.node || this.state.status === "starting") return;
    const keys = readKeys();
    if (!keys) throw new Error("No wallet in this browser.");
    if (!self.crossOriginIsolated) {
      this.set({ status: "error", error: "This page isn't cross-origin isolated, which the wallet needs. Reload the page." });
      return;
    }
    this.info = info;
    this.set({ status: "starting", error: undefined });
    // One tab at a time: two nodes on one IndexedDB store would corrupt the channel state.
    const got = await new Promise<boolean>((ok) => {
      if (!navigator.locks) return ok(true);
      navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
        if (!lock) return ok(false);
        ok(true);
        return new Promise<void>((release) => (this.releaseLock = release));
      });
    });
    if (!got) {
      this.set({ status: "busy-elsewhere" });
      return;
    }
    try {
      const { Fiber } = await import("@nervosnetwork/fiber-js");
      const node = new Fiber() as unknown as FiberNode;
      let cfg = node.getDefaultConfig("testnet", info.ckbRpcUrl);
      // A browser can't listen for peers; it only dials out, to the hub's node.
      cfg = cfg
        .replace(/^  listening_addr: .*$/m, '  listening_addr: "/ip4/127.0.0.1/tcp/8228"')
        .replace(/^  bootnode_addrs:\n(    - .*\n)+/m, "  bootnode_addrs: []\n")
        .replace(/^  announce_listening_addr: .*$/m, "  announce_listening_addr: false");
      await node.start(cfg, hex(keys.fiberKey), hex(keys.ckbKey), undefined, "error", DB_PREFIX);
      this.node = node;
      const ni = await node.invokeCommand("node_info", []);
      const lock: LockScript | undefined = ni?.default_funding_lock_script;
      this.set({ status: "running", pubkey: String(ni?.pubkey ?? ""), address: lock ? encodeAddress(lock, "testnet") : undefined });
      await this.connect();
      await this.refresh();
      this.poll = setInterval(() => void this.refresh().catch(() => {}), 10_000);
    } catch (e) {
      this.releaseLock?.();
      this.releaseLock = null;
      this.node = null;
      this.set({ status: "error", error: `The wallet didn't start: ${(e as Error).message}` });
    }
  }

  async stop() {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    const n = this.node;
    this.node = null;
    if (n) await n.stop().catch(() => {});
    this.releaseLock?.();
    this.releaseLock = null;
    this.set({ status: readKeys() ? "stopped" : "none", peerConnected: undefined });
  }

  /** Forget the keys. The caller has confirmed, and the wallet has no open channel. */
  async remove() {
    await this.stop();
    localStorage.removeItem(KEYS);
    this.set({ status: "none", pubkey: undefined, address: undefined, onChainMinor: undefined, channels: [] });
  }

  private cmd(name: string, params?: Record<string, unknown>) {
    if (!this.node) throw new Error("Start the wallet first.");
    return this.node.invokeCommand(name, params === undefined ? [] : [params]);
  }

  private async connect() {
    if (!this.info) return;
    await this.cmd("connect_peer", { address: this.info.peerAddr }).catch(() => {});
  }

  /** Read the channels, whether the hub's node is connected, and the on-chain balance. */
  async refresh() {
    if (!this.node || !this.info) return;
    const peers = (await this.cmd("list_peers").catch(() => null))?.peers ?? [];
    const peerConnected = peers.some((p: any) => String(p.pubkey).toLowerCase() === this.info!.peerPubkey);
    if (!peerConnected) await this.connect();
    const list = (await this.cmd("list_channels", {}).catch(() => null))?.channels ?? [];
    const channels: WalletChannel[] = list.map((c: any) => ({
      channelId: String(c.channel_id),
      peer: String(c.pubkey ?? c.peer_pubkey ?? ""),
      state: stateName(c.state),
      localMinor: BigInt(c.local_balance ?? "0x0").toString(),
      remoteMinor: BigInt(c.remote_balance ?? "0x0").toString(),
      token: !!c.funding_udt_type_script,
    }));
    this.set({ peerConnected, channels, onChainMinor: await this.onChain().catch(() => this.state.onChainMinor) });
  }

  /** CKB at the wallet's funding address, read from the CKB node the hub named. */
  private async onChain(): Promise<string | undefined> {
    const ni = await this.cmd("node_info");
    const lock = ni?.default_funding_lock_script;
    if (!lock || !this.info) return undefined;
    const r = await fetch(this.info.ckbRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "get_cells_capacity", params: [{ script: lock, script_type: "lock" }] }),
    });
    const j = await r.json();
    return j?.result?.capacity ? BigInt(j.result.capacity).toString() : "0";
  }

  /** The CKB channel to the hub's node that can pay and be paid, if there is one. */
  hubChannel(): WalletChannel | undefined {
    const peer = this.info?.peerPubkey;
    return this.state.channels.find((c) => !c.token && c.state === "ChannelReady" && (!peer || !c.peer || c.peer.toLowerCase() === peer));
  }

  async claimFaucet() {
    if (!this.state.address) throw new Error("Start the wallet first.");
    await api.faucet(this.state.address);
  }

  /** Open a CKB channel to the hub's node, funded from this wallet's on-chain CKB. */
  async openChannel(fundingMinor: bigint) {
    if (!this.info) throw new Error("Start the wallet first.");
    if (fundingMinor < BigInt(this.info.minChannelMinor)) throw new Error(`The hub's node takes channels of at least ${Number(BigInt(this.info.minChannelMinor) / 100_000_000n)} CKB.`);
    await this.waitForPeer();
    // The hub's node funds its side of each wallet channel from its own CKB, one channel at a time:
    // while it is funding another wallet's channel it can drop a new proposal without a word. So
    // each proposal is followed until the hub's node takes it (the channel leaves negotiation), and
    // made again, up to three times, if it vanishes.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const before = new Set(((await this.cmd("list_channels", {}).catch(() => null))?.channels ?? []).map((c: any) => String(c.channel_id)));
      const r = await this.cmd("open_channel", { pubkey: this.info.peerPubkey, funding_amount: "0x" + fundingMinor.toString(16), public: true });
      for (let i = 0; i < 30; i++) {
        await sleep(1000);
        const list = (await this.cmd("list_channels", {}).catch(() => null))?.channels ?? [];
        const taken = list.find(
          (c: any) => !before.has(String(c.channel_id)) && String(c.pubkey ?? c.peer_pubkey ?? "").toLowerCase() === this.info!.peerPubkey && stateName(c.state) !== "NegotiatingFunding",
        );
        if (taken) {
          await this.refresh();
          return String(taken.channel_id ?? r?.temporary_channel_id ?? "");
        }
      }
      if (attempt < 3) await sleep(15_000 * attempt);
    }
    await this.refresh();
    throw new Error("Evenlane's node didn't take the channel just now; it may be opening another wallet's. Try again in a minute.");
  }

  /** Connects to the hub's node and waits (up to 20 s) until it is a peer: channels need it. */
  private async waitForPeer() {
    for (let i = 0; i < 20; i++) {
      const peers = (await this.cmd("list_peers"))?.peers ?? [];
      if (peers.some((p: any) => String(p.pubkey).toLowerCase() === this.info!.peerPubkey)) return;
      if (i % 5 === 0) await this.connect();
      await sleep(1000);
    }
    throw new Error("Couldn't reach Evenlane's node. Check your connection and try again.");
  }

  /** Close the channel cooperatively; its CKB returns to the wallet's address on chain. */
  async closeChannel(channelId: string) {
    if (!this.info) throw new Error("Start the wallet first.");
    // A cooperative close is signed by both nodes, so the hub's node has to be connected.
    await this.waitForPeer();
    const ni = await this.cmd("node_info");
    await this.cmd("shutdown_channel", { channel_id: channelId, close_script: ni.default_funding_lock_script, fee_rate: "0x3FC" });
    await this.refresh();
  }

  /** An invoice for `amountMinor` shannons, payable to this wallet. */
  async invoice(amountMinor: string, description: string): Promise<string> {
    const r = await this.cmd("new_invoice", {
      amount: "0x" + BigInt(amountMinor).toString(16),
      currency: "Fibt",
      description: description.slice(0, 80),
      expiry: "0xe10",
      hash_algorithm: "sha256",
      final_expiry_delta: "0x36ee800",
    });
    const addr = r?.invoice_address;
    if (!addr) throw new Error("The wallet didn't return an invoice.");
    return String(addr);
  }

  /** Pay an invoice; resolves with the payment secret once the payment succeeds. */
  async pay(invoice: string, onProgress?: (s: string) => void): Promise<{ preimage: string; paymentHash: string }> {
    const parsed = await this.cmd("parse_invoice", { invoice });
    const hash = String(parsed?.invoice?.data?.payment_hash ?? "");
    let p = await this.cmd("send_payment", { invoice, max_fee_amount: "0x5f5e100", timeout: "0x78" });
    const paymentHash = String(p?.payment_hash ?? hash);
    for (let i = 0; i < 90 && p?.status !== "Success" && p?.status !== "Failed"; i++) {
      onProgress?.(String(p?.status ?? "Created"));
      await sleep(1000);
      p = await this.cmd("get_payment", { payment_hash: paymentHash });
    }
    await this.refresh().catch(() => {});
    if (p?.status === "Success" && p.payment_preimage) return { preimage: String(p.payment_preimage), paymentHash };
    if (p?.status === "Failed") throw new Error(`The payment failed: ${p.failed_error ?? "no route"}.`);
    throw new Error("The payment hasn't finished yet. It may still succeed; check again in a minute.");
  }
}

export const wallet = new Wallet();
