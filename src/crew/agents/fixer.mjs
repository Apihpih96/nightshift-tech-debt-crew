// Fixer agent: hands each selected issue to Tirion (headless) on its own branch fix/<issue-key>,
// checks the edit stayed small and inside the flagged file, then pushes the branch. Progress is
// journaled per issue, so a crash mid-step never redoes an issue that was already pushed.
import { config } from "../config.mjs";
import { changedFiles, git, gitOrThrow, remoteBranchExists, run } from "../git.mjs";
import { logEvent } from "../runlog.mjs";
import { loadJournal, recordIssue } from "../state.mjs";

const MAX_CHANGED_LINES = 20;

export const branchFor = (issue) => `fix/${issue.key}`;

export function tirionPrompt(issue) {
  // The Triage agent's fix hint is model text, so it goes in as a quoted, one-line suggestion; the
  // rules after it still win, and checkEdit() verifies the result whatever the hint said.
  const hint = issue.fixHint ? [`Suggestion from the Triage agent: "${issue.fixHint.replaceAll('"', "'")}"`] : [];
  return [
    `Fix exactly one SonarQube issue (rule ${issue.rule}, ${issue.why}).`,
    `File: ${issue.file}, line ${issue.line}. SonarQube says: "${issue.message}".`,
    ...hint,
    "Make the smallest edit that resolves this issue. Edit only that file and do not change behaviour.",
    "Do not touch any other file, do not add dependencies, and do not run git."
  ].join("\n");
}

function runTirion(issue) {
  const args = [
    "--prompt", tirionPrompt(issue),
    "--build-provider-profile", config.tirionProfile,
    "--build-base-model", config.tirionModel,
    "--mode", "build",
    "--access", "workspace",
    "--in-process",
    "--no-subagents",
    "--max-model-requests", "12"
  ];
  return run(config.tirionBin, args, { timeoutMs: config.tirionTimeoutMinutes * 60_000 });
}

function diffSize() {
  const stat = gitOrThrow(["diff", "--numstat"]);
  return stat.split("\n").filter(Boolean).reduce((sum, line) => {
    const [added, removed] = line.split("\t");
    return sum + Number(added) + Number(removed);
  }, 0);
}

function resetTo(branch) {
  git(["fetch", "-q", "origin", config.baseBranch]);
  git(["reset", "-q", "--hard"]);
  git(["clean", "-qfd"]);
  gitOrThrow(["checkout", "-q", "-B", branch, `origin/${config.baseBranch}`]);
}

function checkEdit(issue) {
  const touched = changedFiles().filter((file) => !file.startsWith(".tirion"));
  if (touched.length === 0) return "Tirion made no change";
  if (touched.some((file) => file !== issue.file)) return `Tirion touched other files: ${touched.join(", ")}`;
  if (diffSize() > MAX_CHANGED_LINES) return `diff larger than ${MAX_CHANGED_LINES} lines`;
  const syntax = run(process.execPath, ["--check", issue.file]);
  return syntax.ok ? null : "edited file no longer parses";
}

function fixOne(issue) {
  const branch = branchFor(issue);
  const past = loadJournal().issues[issue.key];
  if (past?.status === "pushed" || past?.status === "merged") {
    logEvent("fixer", "skip", { issue: issue.key, summary: `${issue.key} already ${past.status} before a restart, not redone` });
    return { key: issue.key, status: past.status, branch, resumed: true };
  }
  if (!config.dryRun && remoteBranchExists(branch)) {
    recordIssue(issue.key, { status: "pushed", branch, rule: issue.rule, file: issue.file });
    return { key: issue.key, status: "pushed", branch, resumed: true };
  }
  const attempts = (past?.attempts ?? 0) + 1;
  recordIssue(issue.key, { status: "fixing", attempts, branch, rule: issue.rule, file: issue.file, line: issue.line });
  logEvent("fixer", "tirion.start", { issue: issue.key, rule: issue.rule, file: issue.file, line: issue.line, summary: `Tirion fixing ${issue.rule} at ${issue.file}:${issue.line}` });
  if (config.dryRun) {
    recordIssue(issue.key, { status: "dry_run" });
    return { key: issue.key, status: "dry_run", branch };
  }
  resetTo(branch);
  const tirion = runTirion(issue);
  const problem = tirion.ok ? checkEdit(issue) : `Tirion exited with ${tirion.status ?? tirion.error}`;
  if (problem !== null) {
    resetTo(config.baseBranch);
    recordIssue(issue.key, { status: "failed", reason: problem });
    const detail = tirion.ok ? undefined : `${tirion.stderr || tirion.stdout || ""}`.trim().slice(-800);
    logEvent("fixer", "tirion.rejected", { issue: issue.key, detail, summary: problem });
    return { key: issue.key, status: "failed", reason: problem, branch };
  }
  gitOrThrow(["add", issue.file]);
  gitOrThrow(["commit", "-q", "-m", `fix(sonar): ${issue.rule} in ${issue.file}:${issue.line}`, "-m", `SonarQube issue ${issue.key}: ${issue.message}\nFixed by Tirion, dispatched by the Night Crew Fixer agent.`]);
  gitOrThrow(["push", "-q", "-f", "origin", `HEAD:refs/heads/${branch}`]);
  recordIssue(issue.key, { status: "pushed" });
  logEvent("fixer", "tirion.pushed", { issue: issue.key, branch, summary: `pushed ${branch}` });
  resetTo(config.baseBranch);
  return { key: issue.key, status: "pushed", branch, rule: issue.rule, file: issue.file, line: issue.line, message: issue.message };
}

export function fixIssues(selected) {
  const results = [];
  for (const issue of selected) {
    try {
      results.push(fixOne(issue));
    } catch (error) {
      recordIssue(issue.key, { status: "failed", reason: error.message });
      logEvent("fixer", "error", { issue: issue.key, summary: error.message });
      results.push({ key: issue.key, status: "failed", reason: error.message });
    }
  }
  return results;
}
