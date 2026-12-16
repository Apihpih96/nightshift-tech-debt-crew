import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseQuantity, slugify, totalPrice } from "../src/sample/inventory.mjs";
import { describeOrder, discountPercent, orderLine } from "../src/sample/orders.mjs";

test("sample inventory helpers", () => {
  assert.equal(parseQuantity("3"), 3);
  assert.equal(parseQuantity("x"), 0);
  assert.equal(totalPrice([{ price: 1.25, quantity: 2 }]), 2.5);
  assert.equal(slugify("  Night Shift Crew "), "night-shift-crew");
});

test("sample order helpers", () => {
  const line = orderLine("tea", 2, "4");
  assert.deepEqual(line, { name: "tea", price: 2, quantity: 4 });
  assert.equal(describeOrder([line]), "1 line(s), total 8");
  assert.equal(discountPercent("SAVE20"), 20);
  assert.equal(discountPercent("SAVE90"), 50);
});
