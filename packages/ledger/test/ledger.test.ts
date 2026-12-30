import { test } from "node:test";
import assert from "node:assert/strict";
import type { Obligation } from "@evenlane/shared";
import {
  splitEqual, splitExact, issueObligations, netEdges, settle, minorToHex, hexToMinor,
  formatMinor, parseDisplayAmount, LedgerError, computeOffsets, applyOffset, routeThroughHub,
} from "../src/index.ts";

const ADA = "m_ada", BAO = "m_bao", CHO = "m_cho";

test("splitEqual 10 CKB across ada/bao/cho matches spec §7.2", () => {
  const s = splitEqual(1000000000n, [CHO, ADA, BAO]);
  assert.deepEqual([...s.entries()], [[ADA, 333333334n], [BAO, 333333333n], [CHO, 333333333n]]);
});

test("splitEqual sum equals total", () => {
  for (const t of [0n, 1n, 2n, 10n, 1000000000n]) {
    const s = splitEqual(t, [ADA, BAO, CHO]);
    assert.equal([...s.values()].reduce((a, b) => a + b, 0n), t);
  }
  assert.throws(() => splitEqual(1n, []), { code: "NO_MEMBERS" });
  assert.throws(() => splitEqual(-1n, [ADA]), { code: "NEGATIVE_TOTAL" });
});

let seq = 0;
const id = () => `ob_${String(++seq).padStart(4, "0")}`;

function twoReceipts(): Obligation[] {
  const r1 = issueObligations({ tripId: "t", receiptId: "r1", payerId: ADA, shares: splitEqual(1000000000n, [ADA, BAO, CHO]), createdAt: "2026-12-18T10:00:00.000Z", newId: id });
  const r2 = issueObligations({ tripId: "t", receiptId: "r2", payerId: BAO, shares: splitEqual(300000000n, [ADA, BAO, CHO]), createdAt: "2026-12-18T11:00:00.000Z", newId: id });
  return [...r1, ...r2];
}

test("obligations drop the payer's own share (§7.2)", () => {
  const obs = twoReceipts();
  const view = obs.map((o) => `${o.fromMemberId}->${o.toMemberId} ${o.amountMinor}`);
  assert.deepEqual(view, [
    "m_bao->m_ada 333333333", "m_cho->m_ada 333333333",
    "m_ada->m_bao 100000000", "m_cho->m_bao 100000000",
  ]);
});

test("netting matches spec §7.3", () => {
  const obs = twoReceipts();
  const edges = netEdges(obs).map((e) => `${e.debtorId} owes ${e.creditorId} ${e.amountMinor}`);
  assert.deepEqual(edges.sort(), [
    "m_bao owes m_ada 233333333",
    "m_cho owes m_ada 333333333",
    "m_cho owes m_bao 100000000",
  ]);
  assert.ok(!edges.some((e) => e.startsWith("m_ada owes m_bao")));
  // netting is a view: obligations untouched
  assert.equal(obs.length, 4);
});

test("netting ties emit nothing and paid obligations are ignored", () => {
  const a = issueObligations({ tripId: "t", receiptId: "r1", payerId: ADA, shares: new Map([[ADA, 0n], [BAO, 5n]]), createdAt: "a", newId: id });
  const b = issueObligations({ tripId: "t", receiptId: "r2", payerId: BAO, shares: new Map([[BAO, 0n], [ADA, 5n]]), createdAt: "b", newId: id });
  assert.deepEqual(netEdges([...a, ...b]), []);
  const paid = settle(a[0], "5");
  assert.equal(paid.status, "paid");
  assert.equal(netEdges([paid, ...b])[0].debtorId, ADA);
});

test("exact split validation (§7.5)", () => {
  const members = [ADA, BAO, CHO];
  const ok = splitExact(10n, [{ memberId: ADA, amountMinor: "0" }, { memberId: BAO, amountMinor: "7" }, { memberId: CHO, amountMinor: "3" }], members, ADA);
  assert.equal(ok.get(BAO), 7n);
  const code = (fn: () => unknown) => { try { fn(); return "none"; } catch (e) { return (e as LedgerError).code; } };
  assert.equal(code(() => splitExact(10n, [{ memberId: ADA, amountMinor: "1" }, { memberId: BAO, amountMinor: "7" }], members, ADA)), "SHARES_DO_NOT_SUM");
  assert.equal(code(() => splitExact(10n, [{ memberId: BAO, amountMinor: "10" }], members, ADA)), "PAYER_NOT_IN_SHARES");
  assert.equal(code(() => splitExact(10n, [{ memberId: ADA, amountMinor: "0" }, { memberId: "m_x", amountMinor: "10" }], members, ADA)), "NOT_A_MEMBER");
  assert.equal(code(() => splitExact(10n, [{ memberId: ADA, amountMinor: "5" }, { memberId: ADA, amountMinor: "5" }], members, ADA)), "DUPLICATE_SHARE");
  assert.equal(code(() => splitExact(10n, [{ memberId: ADA, amountMinor: "-1" }], members, ADA)), "BAD_MINOR");
});

test("settle takes part or all of what is left, never more and never zero", () => {
  const [o] = twoReceipts();
  assert.throws(() => settle(o, "0"), { code: "AMOUNT_MISMATCH" });
  assert.throws(() => settle(o, (BigInt(o.amountMinor) + 1n).toString()), { code: "AMOUNT_MISMATCH" });
  const part = settle(o, "1");
  assert.equal(part.status, "open");
  assert.equal(part.settledMinor, "1");
  const p = settle(part, (BigInt(o.amountMinor) - 1n).toString());
  assert.equal(p.status, "paid");
  assert.equal(p.settledMinor, o.amountMinor);
  assert.throws(() => settle(p, "0"), { code: "ALREADY_PAID" });
});

test("hex conversions (§12)", () => {
  assert.equal(minorToHex("100000000000"), "0x174876e800");
  assert.equal(minorToHex("100000000"), "0x5f5e100");
  assert.equal(minorToHex("333333333"), "0x13de4355");
  assert.equal(minorToHex("20000000000"), "0x4a817c800");
  assert.equal(minorToHex("57600000"), "0x36ee800");
  assert.equal(hexToMinor("0x2e90edd000"), "200000000000");
  assert.throws(() => minorToHex("1.0"), { code: "BAD_MINOR" });
});

test("display formatting and parsing never use floats", () => {
  assert.equal(formatMinor("1000000000"), "10.00000000");
  assert.equal(formatMinor("1"), "0.00000001");
  assert.equal(parseDisplayAmount("10"), "1000000000");
  assert.equal(parseDisplayAmount("3.33333333"), "333333333");
  assert.equal(parseDisplayAmount(".5"), "50000000");
  assert.throws(() => parseDisplayAmount("0.000000001"), { code: "BAD_AMOUNT" });
  assert.throws(() => parseDisplayAmount("1e3"), { code: "BAD_AMOUNT" });
});

test("offsets cancel two-way debt so what is left to pay equals the net view", () => {
  const obs = twoReceipts();
  const offs = computeOffsets(obs);
  // ada->bao 100000000 (taxi) cancels against bao->ada 333333333 (dinner)
  assert.deepEqual(offs.map((o) => o.amountMinor), ["100000000", "100000000"]);
  const after = obs.map((o) => {
    const x = offs.find((f) => f.obligationId === o.id);
    return x ? applyOffset(o, x.amountMinor) : o;
  });
  const adaToBao = after.find((o) => o.fromMemberId === ADA && o.toMemberId === BAO)!;
  assert.equal(adaToBao.status, "paid");
  assert.equal(adaToBao.offsetMinor, "100000000");
  const baoToAda = after.find((o) => o.fromMemberId === BAO && o.toMemberId === ADA)!;
  assert.equal(BigInt(baoToAda.amountMinor) - BigInt(baoToAda.settledMinor), 233333333n);
  // remaining per direction now equals the netted view, and no further offsets apply
  assert.deepEqual(computeOffsets(after), []);
  const net = netEdges(obs).find((e) => e.debtorId === BAO && e.creditorId === ADA)!;
  assert.equal(net.amountMinor, 233333333n);
});

test("offsets skip locked obligations and a reversing receipt cancels fully", () => {
  const a = issueObligations({ tripId: "t", receiptId: "r1", payerId: ADA, shares: new Map([[ADA, 0n], [BAO, 5n]]), createdAt: "a", newId: id });
  const b = issueObligations({ tripId: "t", receiptId: "r2", payerId: BAO, shares: new Map([[BAO, 0n], [ADA, 5n]]), createdAt: "b", newId: id });
  assert.deepEqual(computeOffsets([...a, ...b], new Set([a[0].id])), []);
  const offs = computeOffsets([...a, ...b]);
  assert.equal(offs.length, 2);
  for (const o of [...a, ...b]) assert.equal(applyOffset(o, "5").status, "paid");
  assert.throws(() => applyOffset(a[0], "6"), { code: "BAD_OFFSET" });
  // a paid obligation cannot then be settled by a payment
  assert.throws(() => settle(applyOffset(a[0], "5"), "5"), { code: "ALREADY_PAID" });
});

test("routing through the organizer keeps every balance and leaves no guest-to-guest debt", () => {
  let n = 0;
  const id = () => `o${++n}`;
  // Bao (a guest) pays 9 CKB for Ada (organizer), Bao and Cho: Ada owes 3, Cho owes 3.
  const obs = issueObligations({ tripId: "t", receiptId: "r", payerId: BAO, shares: splitEqual(900_000_000n, [ADA, BAO, CHO]), createdAt: "x", newId: id });
  const routed = routeThroughHub(obs, ADA, id);
  assert.ok(routed.every((o) => o.fromMemberId === ADA || o.toMemberId === ADA), "every debt involves the organizer");
  const bal = (list: typeof obs) => {
    const b = new Map<string, bigint>();
    for (const o of list) {
      b.set(o.fromMemberId, (b.get(o.fromMemberId) ?? 0n) - BigInt(o.amountMinor));
      b.set(o.toMemberId, (b.get(o.toMemberId) ?? 0n) + BigInt(o.amountMinor));
    }
    return [...b].filter(([, v]) => v !== 0n).sort();
  };
  assert.deepEqual(bal(routed), bal(obs));
  // Cho owes Ada 3; Ada owes Bao 6 (her own 3 plus Cho's 3), merged into one debt.
  assert.deepEqual(routed.map((o) => [o.fromMemberId, o.toMemberId, o.amountMinor]).sort(), [[ADA, BAO, "600000000"], [CHO, ADA, "300000000"]].sort());
  // A debt that already involves the organizer keeps its id; obligations from the organizer's own receipts pass unchanged.
  const own = issueObligations({ tripId: "t", receiptId: "r2", payerId: ADA, shares: splitEqual(600_000_000n, [ADA, BAO, CHO]), createdAt: "x", newId: id });
  assert.deepEqual(routeThroughHub(own, ADA, id), own);
});
