// CKB full-format addresses (RFC 0021): bech32m over 0x00 | code_hash | hash_type | args.
// Small enough to keep here rather than pull a CKB SDK into the web app.

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M = 0x2bc830a3;

function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!;
  }
  return chk >>> 0;
}

const hrpExpand = (hrp: string) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];

function toWords(bytes: Uint8Array): number[] {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) out.push((acc << (5 - bits)) & 31);
  return out;
}

function fromWords(words: number[]): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const w of words) {
    acc = (acc << 5) | w;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

const hexBytes = (h: string) => Uint8Array.from((h.replace(/^0x/, "").match(/../g) ?? []).map((b) => parseInt(b, 16)));
const bytesHex = (b: Uint8Array) => "0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const HASH_TYPES: Record<string, number> = { data: 0, type: 1, data1: 2, data2: 4 };

export type LockScript = { code_hash: string; hash_type: string; args: string };

/** The address of a lock script; `ckt` on testnet, `ckb` on mainnet. */
export function encodeAddress(lock: LockScript, network: "testnet" | "mainnet" = "testnet"): string {
  const hrp = network === "mainnet" ? "ckb" : "ckt";
  const ht = HASH_TYPES[lock.hash_type];
  if (ht === undefined) throw new Error(`unknown hash_type ${lock.hash_type}`);
  const payload = Uint8Array.from([0x00, ...hexBytes(lock.code_hash), ht, ...hexBytes(lock.args)]);
  const words = toWords(payload);
  const mod = polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ BECH32M;
  const check = [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31);
  return hrp + "1" + [...words, ...check].map((w) => CHARSET[w]).join("");
}

/** The lock script of a full-format address, after checking its checksum. */
export function decodeAddress(address: string): LockScript {
  const a = address.toLowerCase();
  const sep = a.lastIndexOf("1");
  const hrp = a.slice(0, sep);
  const data = [...a.slice(sep + 1)].map((c) => CHARSET.indexOf(c));
  if (sep < 1 || data.some((d) => d < 0) || data.length < 7) throw new Error("not a CKB address");
  if (polymod([...hrpExpand(hrp), ...data]) !== BECH32M) throw new Error("bad address checksum");
  const payload = fromWords(data.slice(0, -6));
  if (payload[0] !== 0x00) throw new Error("only full-format addresses are supported");
  const ht = Object.entries(HASH_TYPES).find(([, v]) => v === payload[33])?.[0];
  if (!ht) throw new Error("unknown hash_type");
  return { code_hash: bytesHex(payload.slice(1, 33)), hash_type: ht, args: bytesHex(payload.slice(34)) };
}
