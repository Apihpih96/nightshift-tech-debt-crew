// Sample app: order helpers that build on the inventory module.
import { parseQuantity, totalPrice } from "./inventory.mjs";

export function orderLine(name, price, rawQuantity) {
  var quantity = parseQuantity(rawQuantity);
  return { name, price, quantity };
}

export function orderTotal(lines) {
  const subtotal = totalPrice(lines);
  return subtotal;
}

export function discountPercent(code) {
  const percent = Number.parseFloat(code.replace(/[^0-9.]/g, ""));
  return Number.isNaN(percent) ? 0 : Math.min(percent, 50);
}

export function describeOrder(lines) {
  const count = lines.length;
  const unused = lines.map((line) => line.name);
  return `${count} line(s), total ${orderTotal(lines)}`;
}
