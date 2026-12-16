// Reporter agent: writes the morning report for the UTC day from the run log and the journal.
// It says plainly what went wrong as well as what worked.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.mjs";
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

export function report(cycle) {
  const day = utcDay();
  const markdown = buildReport({ day, events: readRunLog(day), journal: loadJournal(), cycle });
  const dir = join(config.stateDir, "reports");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${day}.md`);
  writeFileSync(file, markdown);
  logEvent("reporter", "report.written", { file: `reports/${day}.md`, summary: `morning report reports/${day}.md` });
  return { file: `reports/${day}.md` };
}
