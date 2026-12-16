// Reporter agent: writes the morning report for the UTC day from the run log and the journal.
// It says plainly what went wrong as well as what worked.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.mjs";
import { CrewOutputError, logFallback, modelEnabled, runModelAgent } from "../model.mjs";
import { logEvent, readRunLog, utcDay } from "../runlog.mjs";
import { loadJournal } from "../state.mjs";

const hhmm = (ts) => `${ts.slice(11, 16)} UTC`;

function bullet(lines, empty) {
  return lines.length === 0 ? [`- ${empty}`] : lines.map((line) => `- ${line}`);
}

function issueLines(journal, statuses) {
  return Object.entries(journal.issues)
    .filter(([, entry]) => statuses.includes(entry.status))
    .map(([key, entry]) => {
      const line = entry.line ? ":" + entry.line : "";
      const link = entry.prUrl ? " ([PR #" + entry.pr + "](" + entry.prUrl + "))" : "";
      const reason = entry.reason ? ": " + entry.reason : "";
      return `${entry.rule} in \`${entry.file}${line}\`${link}${reason} [${key}]`;
    });
}

export function buildReport({ day, events, journal, cycle }) {
  const cycles = events.filter((e) => e.agent === "crew" && e.event === "cycle.start").length;
  const restarts = events.filter((e) => e.event === "plug.pulled" || e.event === "cycle.resumed").map((e) => `${hhmm(e.ts)}: ${e.summary}`);
  const skipped = Object.entries(cycle.skippedByReason ?? {}).map(([reason, count]) => `${count} × ${reason}`);
  return [
    `# Morning report: ${day}`,
    "",
    `Good morning. The night crew ran ${cycles} cycle(s) today (UTC). Main branch quality gate: **${cycle.mainGate ?? "unknown"}**.`,
    "",
    "## Fixed and merged (quality gate passed)",
    ...bullet(issueLines(journal, ["merged"]), "Nothing merged yet."),
    "",
    "## Needs you",
    ...bullet(issueLines(journal, ["pr_open", "pushed"]), "No pull requests waiting."),
    "",
    "## What went wrong",
    ...bullet(issueLines(journal, ["failed", "gate_failed"]), "Nothing failed. Suspicious, but true."),
    "",
    "## Restarts",
    ...bullet(restarts, "No crashes or restarts."),
    "",
    "## Left alone this cycle (not safe for a robot)",
    ...bullet(skipped, "Nothing skipped."),
    "",
    `_Written by the Reporter agent at ${new Date().toISOString()}. Full log: \`runs/${day}.log\`._`,
    ""
  ].join("\n");
}

// What the night actually did, as plain data. The Reporter model writes from this and nothing else.
export function reportFacts({ events, journal, cycle }) {
  const entries = (statuses) => Object.entries(journal.issues)
    .filter(([, e]) => statuses.includes(e.status))
    .map(([key, e]) => ({ key, rule: e.rule, file: e.file, line: e.line ?? null, pr: e.prUrl ?? null, reason: e.reason ?? null }));
  const calls = events.filter((e) => e.event === "model.call");
  const live = calls.filter((e) => e.path === "model");
  const sum = (field) => live.reduce((total, e) => total + (e.tokens?.[field] ?? 0), 0);
  return {
    mainGate: cycle.mainGate ?? "unknown",
    merged: entries(["merged"]),
    needsHuman: entries(["pr_open", "pushed"]),
    failed: entries(["failed", "gate_failed"]),
    restarts: events.filter((e) => e.event === "plug.pulled" || e.event === "cycle.resumed").map((e) => `${hhmm(e.ts)}: ${e.summary}`),
    leftAlone: cycle.skippedByReason ?? {},
    triagePath: cycle.triagePath ?? "unknown",
    model: { liveCalls: live.length, fallbacks: calls.filter((e) => e.path === "fallback").length, reused: calls.filter((e) => e.path === "memo").length, inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens") }
  };
}

export const REPORT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["markdown"],
  properties: { markdown: { type: "string", minLength: 40, maxLength: 5000 } }
});

export const REPORTER_INSTRUCTIONS = [
  "You are the Reporter agent of an unattended night crew that fixes SonarQube issues with Tirion and merges only when the quality gate passes.",
  "Write the body of the morning report for the developer who owns the repo, in Markdown, from the JSON facts you are given and nothing else.",
  "Use these level-2 sections in order: ## Summary (two sentences), ## Merged, ## Needs you, ## What went wrong, ## Restarts, ## Model use.",
  "Under Needs you, say why each item needs a human. Name every issue key, file and PR link you mention exactly as given. Never invent an issue, number or link.",
  "Be plain and brief; an empty section gets one line saying so. Do not add a title; it is added for you."
].join("\n");

function validateReport(value) {
  const markdown = String(value?.markdown ?? "").trim();
  if (!markdown.includes("## ")) throw new CrewOutputError("report has no sections");
  if (/<script|<iframe/i.test(markdown)) throw new CrewOutputError("report contains HTML");
  return { markdown };
}

// Written by code, never by the model, so the numbers in every report can be trusted.
function ledger(facts, cycles) {
  const m = facts.model;
  return [
    "## Ledger (from the run log, not the model)",
    `- Cycles today: ${cycles} · main quality gate: **${facts.mainGate}** · merged: ${facts.merged.length} · needs you: ${facts.needsHuman.length} · failed: ${facts.failed.length} · restarts/resumes: ${facts.restarts.length}`,
    `- Model calls: ${m.liveCalls} live, ${m.reused} reused, ${m.fallbacks} fallback · tokens in/out: ${m.inputTokens}/${m.outputTokens} · triage path this cycle: ${facts.triagePath}`
  ].join("\n");
}

async function writeBody({ day, events, journal, cycle, provider, stateDir }) {
  const deterministic = () => buildReport({ day, events, journal, cycle });
  if (!provider && !modelEnabled()) {
    logFallback("reporter", null, stateDir);
    return { markdown: deterministic(), path: "fallback" };
  }
  const facts = reportFacts({ events, journal, cycle });
  try {
    const { value, path } = await runModelAgent({ agent: "reporter", instructions: REPORTER_INSTRUCTIONS, input: { day, facts }, schema: REPORT_SCHEMA, validate: validateReport, provider, stateDir });
    const cycles = events.filter((e) => e.agent === "crew" && e.event === "cycle.start").length;
    const markdown = [`# Morning report: ${day}`, "", value.markdown.trim(), "", ledger(facts, cycles), "", `_Written by the Reporter agent (${config.crewModel}) at ${new Date().toISOString()}. Full log: \`runs/${day}.log\`._`, ""].join("\n");
    return { markdown, path };
  } catch (error) {
    logFallback("reporter", error, stateDir);
    return { markdown: deterministic(), path: "fallback" };
  }
}

export async function report(cycle, { provider, stateDir = config.stateDir } = {}) {
  const day = utcDay();
  const { markdown, path } = await writeBody({ day, events: readRunLog(day, stateDir), journal: loadJournal(stateDir), cycle, provider, stateDir });
  const dir = join(stateDir, "reports");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${day}.md`), markdown);
  logEvent("reporter", "report.written", { file: `reports/${day}.md`, path, summary: `morning report reports/${day}.md (${path})` }, stateDir);
  return { file: `reports/${day}.md`, path };
}
