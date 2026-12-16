// Append-only, timestamped JSON-lines log: one file per UTC day under <stateDir>/runs/.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.mjs";

export const utcDay = (date = new Date()) => date.toISOString().slice(0, 10);

export function runLogPath(day = utcDay(), stateDir = config.stateDir) {
  return join(stateDir, "runs", `${day}.log`);
}

export function logEvent(agent, event, details = {}, stateDir = config.stateDir) {
  const entry = { ts: new Date().toISOString(), agent, event, ...details };
  const file = runLogPath(utcDay(), stateDir);
  mkdirSync(join(stateDir, "runs"), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
  const summary = details.summary ? ": " + details.summary : "";
  console.log(`[${entry.ts}] ${agent} ${event}${summary}`);
  return entry;
}

export function readRunLog(day = utcDay(), stateDir = config.stateDir) {
  const file = runLogPath(day, stateDir);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}
