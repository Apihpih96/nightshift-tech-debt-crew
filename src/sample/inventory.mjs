// Sample app for the night crew to clean up: a tiny inventory and pricing module.
// It carries a few deliberate, harmless code smells that SonarQube reports and Tirion can fix.
import { readFileSync } from "fs";
import { join } from "node:path";

export function parseQuantity(text) {
  var quantity = Number.parseInt(text, 10);
  return Number.isNaN(quantity) ? 0 : quantity;
}

export function totalPrice(items) {
  let total = 0;
  const currency = "USD";
  for (const item of items) {
    total += item.price * item.quantity;
  }
  return Math.round(total * 100) / 100;
}

export function slugify(name) {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
}

export function loadCatalog(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
