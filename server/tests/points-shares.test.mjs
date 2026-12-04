import assert from "node:assert/strict";
import test from "node:test";
import { earnPointsStatements, pointsShares } from "../../shared/customer.mjs";

const item = (orderItemId, totalCents) => ({ kind: "item", orderItemId, totalCents });
const owner = (map) => (id) => map[id] ?? null;

test("a comp or a discount on one dish comes off that guest's share only", () => {
  const lines = [item("a1", 1000), item("b1", 2000), { kind: "comp", orderItemId: "b1", totalCents: -2000 }, { kind: "discount", orderItemId: "a1", totalCents: -250 }];
  const shares = pointsShares(lines, owner({ a1: "anna", b1: "ben" }));
  assert.deepEqual([...shares], [["anna", 750]], "ben's dish was free, anna's is 25% off; ben earns nothing");
});

test("a cut on the whole bill is spread over every dish by the same proportion", () => {
  const lines = [item("a1", 1000), item("b1", 3000), { kind: "discount", totalCents: -1000 }];
  const shares = pointsShares(lines, owner({ a1: "anna", b1: "ben" }));
  assert.deepEqual([...shares].sort(), [["anna", 750], ["ben", 2250]]);
});

test("a changed price counts, tips and sold vouchers never do, and guests without an account are skipped", () => {
  const lines = [item("a1", 500), item("x1", 4000), { kind: "voucher", totalCents: 5000 }, { kind: "tip", totalCents: 200 }];
  const shares = pointsShares(lines, owner({ a1: "anna" }));
  assert.deepEqual([...shares], [["anna", 500]], "the dish was re-priced to 5 euros; the voucher and the tip add nothing");
  assert.equal(pointsShares([item("a1", 1000), { kind: "comp", orderItemId: "a1", totalCents: -1000 }], owner({ a1: "anna" })).size, 0, "nothing paid, no points");
  assert.equal(pointsShares([item("a1", 1000), { kind: "discount", totalCents: -5000 }], owner({ a1: "anna" })).size, 0, "a cut over the whole bill never goes negative");
});

test("each guest's points are floored from their own share at the programme's rate", () => {
  const loyalty = { enabled: true, pointsPerEuro: 1, eurosPerPoint: 10 };
  const statements = earnPointsStatements("t", "r1", loyalty, "now", new Map([["anna", 1999], ["ben", 999]]));
  const inserts = statements.filter(([sql]) => sql.startsWith("INSERT"));
  assert.deepEqual(inserts.map(([, params]) => [params[2], params[3]]), [["anna", 1]], "19.99 euros is 1 point, 9.99 is none");
  assert.deepEqual(earnPointsStatements("t", "r1", { ...loyalty, enabled: false }, "now", new Map([["anna", 5000]])), []);
});

test("the kept share is exact whole-number maths: never a cent short, never over, for many random bills", () => {
  let seed = 12345;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 2000; round += 1) {
    const dish = 1 + random(500000);
    const cut = random(dish + 1);
    const shares = pointsShares([item("a", dish), { kind: "discount", totalCents: -cut }], owner({ a: "anna" }));
    const expected = dish - cut;
    assert.equal(shares.get("anna") ?? 0, expected, `dish ${dish} cut ${cut}`);
  }
  // 30% off 1 euro dish prices etc.: the old float ratio lost a cent here
  for (const [dish, cut] of [[100, 30], [1000, 70], [2900, 290], [333, 33], [4999, 1], [10, 7]]) {
    assert.equal(pointsShares([item("a", dish), { kind: "discount", totalCents: -cut }], owner({ a: "anna" })).get("anna"), dish - cut);
  }
  assert.equal(pointsShares([item("a", 10_000_000_000), { kind: "discount", totalCents: -3 }], owner({ a: "anna" })).get("anna"), 9_999_999_997, "no overflow at 100 million euros");
});
