// The crew's model layer. Triage and Reporter are Omega agents that answer through `app.runJson`, so
// every reply is parsed and checked against a JSON Schema before the crew uses it. Around each call:
// - a memo keyed by the exact input, so a step re-run after a restart (or an unchanged backlog next
//   hour) reuses the earlier answer instead of calling the model again;
// - retries with backoff (Omega's retrying provider for 429s, plus our own attempts for timeouts and
//   invalid output), then a cooldown after rate limits so a free-tier model is not hammered;
// - one timestamped `model.call` line in runs/<date>.log per call: agent, model, path, latency, tokens.
// Callers fall back to their deterministic logic whenever this throws.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createOmega, createProviderFromModel, createRetryingModelProvider } from "@future-agi/omega-core";
import { config } from "./config.mjs";
import { logEvent } from "./runlog.mjs";

const memoFile = (dir) => join(dir, "model-memo.json");

function readMemo(dir) {
  return existsSync(memoFile(dir)) ? JSON.parse(readFileSync(memoFile(dir), "utf8")) : { entries: {} };
}

function writeMemo(memo, dir) {
  mkdirSync(dir, { recursive: true });
  const file = memoFile(dir);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(memo, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export const modelEnabled = (env = process.env) => config.crewModel !== "off" && Boolean(env.OPENROUTER_API_KEY);

// The live provider: OpenRouter through Omega, with Omega's own retry for rate limits (Retry-After aware).
export function openRouterProvider(model = config.crewModel) {
  // Free OpenRouter endpoints reject response_format with a 404 ("no endpoints"), which Omega does not
  // treat as a format error, so the schema goes in the instructions and runJson still validates the reply.
  const base = createProviderFromModel(`openrouter:${model}`, { timeoutMs: config.modelTimeoutMs, nativeStructuredOutput: false });
  return createRetryingModelProvider(base, { maxRetries: 1, baseDelayMs: 2_000, maxDelayMs: 15_000 });
}

export function classifyError(error) {
  const text = `${error?.name ?? ""} ${error?.message ?? ""} ${error?.status ?? ""}`;
  if (error?.name === "OmegaStructuredOutputError" || error?.name === "CrewOutputError") return "invalid_output";
  if (/\b429\b|rate.?limit|too many requests/i.test(text)) return "rate_limited";
  if (/timeout|timed out|deadline|abort/i.test(text)) return "timeout";
  return "error";
}

export class CrewOutputError extends Error {
  constructor(message) {
    super(message);
    this.name = "CrewOutputError";
  }
}

const inputKey = (agent, model, input) => createHash("sha256").update(JSON.stringify({ agent, model, input })).digest("hex").slice(0, 24);

/**
 * Runs one Omega agent and returns its schema-checked JSON.
 * `validate(value)` adds the checks a JSON Schema cannot express and throws CrewOutputError on a bad reply.
 * Returns { value, path: "model" | "memo", usage }.
 */
function recallMemo(agent, model, key, stateDir) {
  const memo = readMemo(stateDir);
  const hit = memo.entries[key];
  if (hit && Date.now() - Date.parse(hit.savedAt) < config.modelMemoHours * 3_600_000) {
    logEvent(agent, "model.call", { model, path: "memo", latencyMs: 0, summary: `${agent} reused its answer for the same input (no model call)` }, stateDir);
    return hit;
  }
  if (memo.cooldownUntil && Date.now() < Date.parse(memo.cooldownUntil)) {
    throw Object.assign(new Error(`model cooling down after a rate limit until ${memo.cooldownUntil}`), { crewReason: "cooldown" });
  }
  return null;
}

function remember(key, value, stateDir) {
  const memo = readMemo(stateDir);
  memo.entries[key] = { savedAt: new Date().toISOString(), value };
  delete memo.cooldownUntil;
  writeMemo(memo, stateDir);
}

function startCooldown(stateDir) {
  const memo = readMemo(stateDir);
  memo.cooldownUntil = new Date(Date.now() + config.modelCooldownMinutes * 60_000).toISOString();
  writeMemo(memo, stateDir);
}

/**
 * Runs one Omega agent and returns its schema-checked JSON.
 * `validate(value)` adds the checks a JSON Schema cannot express and throws CrewOutputError on a bad reply.
 * Returns { value, path: "model" | "memo", usage }.
 */
export async function runModelAgent({ agent, instructions, input, schema, validate = (v) => v, provider, model = config.crewModel, stateDir = config.stateDir, attempts = config.modelAttempts, backoffMs = 3_000 }) {
  const key = inputKey(agent, model, input);
  const hit = recallMemo(agent, model, key, stateDir);
  if (hit) return { value: hit.value, path: "memo", usage: null };
  const modelId = provider?.id ?? `openrouter:${model}`;
  const app = createOmega({ providers: [provider ?? openRouterProvider(model)], agents: [{ id: agent, name: agent, instructions, model: modelId }] });
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now();
    try {
      const result = await app.runJson(agent, JSON.stringify(input), { output: schema, maxRepairs: 1, signal: AbortSignal.timeout(config.modelTimeoutMs * 2) });
      const value = validate(result.value);
      const usage = result.run.usage ?? null;
      const latencyMs = Date.now() - started;
      logEvent(agent, "model.call", { model, path: "model", attempt, latencyMs, tokens: usage, summary: `${agent} answered by ${model} in ${latencyMs} ms` }, stateDir);
      remember(key, value, stateDir);
      return { value, path: "model", usage };
    } catch (error) {
      lastError = error;
      const reason = classifyError(error);
      logEvent(agent, "model.error", { model, attempt, reason, error: String(error?.message ?? error).slice(0, 600), latencyMs: Date.now() - started, summary: `${agent} model attempt ${attempt} failed: ${reason}` }, stateDir);
      if (reason === "rate_limited") {
        startCooldown(stateDir);
        break;
      }
      if (attempt < attempts) await sleep(backoffMs * 2 ** (attempt - 1));
    }
  }
  lastError.crewReason = classifyError(lastError);
  throw lastError;
}

export function logFallback(agent, error, stateDir = config.stateDir) {
  const reason = error?.crewReason ?? (error ? classifyError(error) : "model_off");
  logEvent(agent, "model.call", { model: config.crewModel, path: "fallback", reason, summary: `${agent} used its deterministic fallback (${reason})` }, stateDir);
  return reason;
}
