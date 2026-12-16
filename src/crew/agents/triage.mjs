// Triage agent: keeps only issues that are safe, mechanical, single-line fixes. Everything else is
// skipped with a reason, so the morning report can say why it was left for a human.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.mjs";
import { CrewOutputError, logFallback, modelEnabled, runModelAgent } from "../model.mjs";
import { logEvent } from "../runlog.mjs";

// Rules whose fix is mechanical and cannot change behaviour when applied as the rule describes.
export const SAFE_RULES = Object.freeze({
  "javascript:S1481": "unused local variable",
  "javascript:S1128": "unused import",
  "javascript:S3504": "var instead of let/const",
  "javascript:S1116": "extra semicolon",
  "javascript:S1488": "return the expression directly",
  "javascript:S3863": "duplicate imports",
  "javascript:S4138": "prefer for...of",
  "javascript:S6653": "prefer Object.hasOwn",
  "javascript:S7764": "prefer globalThis",
  "javascript:S7772": "prefer node: protocol import",
  "javascript:S7773": "prefer Number static methods",
  "javascript:S7781": "prefer String#replaceAll"
});

const MAX_ATTEMPTS = 2;

function skipReason(issue, { targetPrefix, journal }) {
  if (issue.type !== "CODE_SMELL") return `type ${issue.type} needs a human`;
  if (["BLOCKER", "CRITICAL"].includes(issue.severity)) return `severity ${issue.severity} needs a human`;
  if (!SAFE_RULES[issue.rule]) return `rule ${issue.rule} is not on the safe list`;
  if (!issue.file.startsWith(targetPrefix)) return `outside target path ${targetPrefix}`;
  if (issue.line === null) return "no line to anchor the fix";
  const past = journal.issues[issue.key];
  if (past?.status === "pushed" || past?.status === "merged") return "already handled";
  if ((past?.attempts ?? 0) >= MAX_ATTEMPTS) return `gave up after ${MAX_ATTEMPTS} attempts`;
  return null;
}

export function triage(issues, { targetPrefix = "src/sample/", journal = { issues: {} }, limit = 2 } = {}) {
  const safe = [];
  const skipped = [];
  for (const issue of issues) {
    const reason = skipReason(issue, { targetPrefix, journal });
    if (reason === null) safe.push({ ...issue, why: SAFE_RULES[issue.rule] });
    else skipped.push({ key: issue.key, rule: issue.rule, file: issue.file, reason });
  }
  return { selected: safe.slice(0, limit), deferred: safe.slice(limit).map((issue) => issue.key), skipped };
}

// ---------------------------------------------------------------------------------------------------
// The model-driven Triage agent. The rule gate above decides what is even allowed; the model then reads
// each allowed issue with its code and may only keep it ("safe") or hold it back ("needs_human"/"skip").
// It can never add an issue the rule gate rejected: that is the downgrade-only guardrail.

export const VERDICT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "verdict", "risk", "reason", "fix_hint"],
        properties: {
          key: { type: "string" },
          verdict: { type: "string", enum: ["safe", "needs_human", "skip"] },
          risk: { type: "string", enum: ["low", "medium", "high"] },
          reason: { type: "string", maxLength: 300 },
          fix_hint: { type: "string", maxLength: 300 }
        }
      }
    }
  }
});

export const TRIAGE_INSTRUCTIONS = [
  "You are the Triage agent of an unattended night crew that fixes SonarQube issues with a coding agent and merges only when the quality gate passes.",
  "For each issue you get the rule, SonarQube's message, the file, the line and a code snippet (the flagged line is marked with >>).",
  "Decide whether a one-line mechanical fix is safe to make with nobody watching.",
  'verdict "safe": the fix cannot change behaviour. "needs_human": the fix could change behaviour, the snippet looks surprising, or you are unsure. "skip": the issue looks like a false positive or not worth a change.',
  'risk: "low", "medium" or "high". reason: one short sentence. fix_hint: one short sentence telling the coding agent exactly what to change (empty string when not safe).',
  "Return one verdict for every issue key you were given and no other keys. When in doubt, do not say safe."
].join("\n");

const VERDICTS = new Set(["safe", "needs_human", "skip"]);
const RISKS = new Set(["low", "medium", "high"]);

const oneLine = (text, max = 300) => String(text).replaceAll(/\s+/g, " ").trim().slice(0, max);

// Checks a JSON Schema cannot express: exactly one verdict per given key, and nothing else.
export function validateVerdicts(value, keys) {
  const wanted = new Set(keys);
  const seen = new Set();
  if (!Array.isArray(value?.verdicts)) throw new CrewOutputError("verdicts missing");
  for (const item of value.verdicts) {
    if (!VERDICTS.has(item?.verdict) || !RISKS.has(item?.risk)) throw new CrewOutputError(`bad verdict for ${item?.key}`);
    if (!wanted.has(item.key)) throw new CrewOutputError(`verdict for unknown issue ${item.key}`);
    if (seen.has(item.key)) throw new CrewOutputError(`two verdicts for ${item.key}`);
    seen.add(item.key);
  }
  const missing = keys.filter((key) => !seen.has(key));
  if (missing.length > 0) throw new CrewOutputError(`no verdict for ${missing.join(", ")}`);
  return value;
}

// Applies the model's verdicts to the rule gate's candidates. Only candidates can stay selected, so a
// "safe" verdict for anything else is ignored; a high-risk "safe" is treated as needs_human.
export function applyVerdicts(candidates, verdicts) {
  const byKey = new Map(verdicts.map((v) => [v.key, v]));
  const kept = [];
  const heldBack = [];
  for (const issue of candidates) {
    const v = byKey.get(issue.key);
    if (v?.verdict === "safe" && v.risk !== "high") kept.push({ ...issue, fixHint: oneLine(v.fix_hint), risk: v.risk });
    else heldBack.push({ key: issue.key, rule: issue.rule, file: issue.file, reason: `triage model: ${v ? v.verdict : "no verdict"} (${v ? oneLine(v.reason, 160) : "missing"})` });
  }
  const ignored = verdicts.filter((v) => !candidates.some((c) => c.key === v.key)).map((v) => v.key);
  return { kept, heldBack, ignored };
}

export function snippetFor(issue, workDir = config.workDir) {
  const file = join(workDir, issue.file);
  if (issue.line === null || !existsSync(file)) return "";
  const lines = readFileSync(file, "utf8").split("\n");
  const from = Math.max(0, issue.line - 3);
  return lines.slice(from, issue.line + 2).map((text, i) => `${from + i + 1 === issue.line ? ">>" : "  "} ${from + i + 1}: ${text.slice(0, 200)}`).join("\n");
}

/**
 * The Triage agent's step: rule gate first, then the model reviews the survivors. Any model failure
 * (bad JSON, schema mismatch, 429, timeout, cooldown, no key) falls back to the rule gate's decision.
 */
export async function triageAgent(issues, { journal, limit = 2, targetPrefix = "src/sample/", provider, stateDir, workDir } = {}) {
  const gate = triage(issues, { journal, targetPrefix, limit: Number.MAX_SAFE_INTEGER });
  const candidates = gate.selected;
  const base = { skipped: gate.skipped, path: "rules", model: null };
  if (candidates.length === 0) return finish(candidates, limit, base);
  if (!provider && !modelEnabled()) {
    logFallback("triage", null, stateDir);
    return finish(candidates, limit, { ...base, path: "fallback" });
  }
  const input = { issues: candidates.map((i) => ({ key: i.key, rule: i.rule, message: i.message, file: i.file, line: i.line, snippet: snippetFor(i, workDir) })) };
  try {
    const keys = candidates.map((i) => i.key);
    const { value, path } = await runModelAgent({ agent: "triage", instructions: TRIAGE_INSTRUCTIONS, input, schema: VERDICT_SCHEMA, validate: (v) => validateVerdicts(v, keys), provider, stateDir });
    const { kept, heldBack, ignored } = applyVerdicts(candidates, value.verdicts);
    if (ignored.length > 0) logEvent("triage", "guardrail.blocked", { ignored, summary: `ignored model verdicts for ${ignored.length} issue(s) outside the rule gate` }, stateDir);
    return finish(kept, limit, { skipped: [...gate.skipped, ...heldBack], path, model: config.crewModel, verdicts: value.verdicts });
  } catch (error) {
    logFallback("triage", error, stateDir);
    return finish(candidates, limit, { ...base, path: "fallback" });
  }
}

function finish(safe, limit, extra) {
  return { selected: safe.slice(0, limit), deferred: safe.slice(limit).map((issue) => issue.key), ...extra };
}
