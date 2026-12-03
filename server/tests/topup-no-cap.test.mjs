import assert from "node:assert/strict";
import test from "node:test";
import { bonusForTopUp, normalizeMembership } from "../../shared/customer.mjs";
import { planTopUp } from "../../shared/register.mjs";

test("top-up amounts and bonus tiers have no business cap", () => {
  const membership = normalizeMembership({ enabled: true, tiers: [{ thresholdCents: 500_000, bonusCents: 150_000 }, { thresholdCents: 100_000, bonusCents: 20_000 }] });
  assert.equal(bonusForTopUp(membership, 600_000), 150_000, "5000 euros in, 1500 bonus");
  assert.throws(() => normalizeMembership({ enabled: true, tiers: [{ thresholdCents: 0, bonusCents: 1 }] }), /1 cent or more/);
  assert.throws(() => normalizeMembership({ enabled: true, tiers: [{ thresholdCents: 100, bonusCents: -1 }] }), /0 or more/);
  assert.equal(normalizeMembership({ enabled: true, tiers: Array.from({ length: 50 }, (_, i) => ({ thresholdCents: (i + 1) * 100, bonusCents: 0 })) }).tiers.length, 50);
});

test("a top-up above 1000 euros is accepted; zero and absurd amounts still are not", () => {
  const ctx = { member: { id: "m1", name: "A" }, receiptNo: "1", settings: {}, membership: normalizeMembership({ enabled: true, tiers: [] }), role: "staff" };
  const plan = (amount) => planTopUp({ amount, reason: "现金充值", payments: [{ type: "cash", amount }] }, ctx);
  assert.doesNotThrow(() => plan(5000));
  assert.throws(() => plan(0), /more than zero/);
  assert.throws(() => plan(-5), /more than zero/);
  assert.throws(() => plan(1e12), /too large/);
});

test("loyalty settings drop the retired topUpPoints key and top-ups earn no points", async () => {
  const { normalizeLoyalty } = await import("../../shared/customer.mjs");
  const saved = normalizeLoyalty({ enabled: true, topUpPoints: true });
  assert.equal("topUpPoints" in saved, false);
  assert.equal(saved.eurosPerPoint, 10);
  assert.throws(() => normalizeLoyalty({ nonsense: 1 }), /Unknown loyalty setting/);
});
