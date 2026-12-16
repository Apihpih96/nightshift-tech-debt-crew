// Gatekeeper agent: opens a pull request for every pushed fix branch, then waits for SonarQube Cloud.
// A PR is merged only when its SonarQube quality gate is OK and every check on its head commit is
// green; a failed gate closes it. PRs still being analysed stay open for the next cycle.
import { setTimeout as sleep } from "node:timers/promises";
import { config } from "../config.mjs";
import {
  checksStatus,
  closePullRequest,
  deleteBranch,
  findPullRequestForBranch,
  listCrewPullRequests,
  mergePullRequest,
  openPullRequest
} from "../github.mjs";
import { logEvent } from "../runlog.mjs";
import { qualityGateStatus } from "../sonar.mjs";
import { loadJournal, recordIssue } from "../state.mjs";

const POLL_MS = 30_000;
const keyOf = (branch) => branch.slice("fix/".length);

function prBody(key, entry) {
  return [
    `Automated fix for SonarQube issue \`${key}\` (${entry.rule}) in \`${entry.file}\`${entry.line ? " line " + entry.line : ""}.`,
    "",
    "- Picked by the **Triage** agent as a safe, mechanical fix.",
    "- Edited by **Tirion** (headless), dispatched by the **Fixer** agent.",
    "- The **Gatekeeper** merges this only when the SonarQube Cloud quality gate passes.",
    "",
    "_Opened by Tech Debt Night Crew._"
  ].join("\n");
}

async function openMissingPullRequests() {
  const opened = [];
  for (const [key, entry] of Object.entries(loadJournal().issues)) {
    if (entry.status !== "pushed") continue;
    const branch = `fix/${key}`;
    let pr;
    try {
      pr = (await findPullRequestForBranch(branch)) ?? (await openPullRequest({ branch, title: `fix(sonar): ${entry.rule} in ${entry.file}`, body: prBody(key, entry) }));
    } catch (error) {
      logEvent("gatekeeper", "pr.blocked", { issue: key, summary: error.message });
      continue;
    }
    recordIssue(key, { status: "pr_open", pr: pr.number, prUrl: pr.html_url });
    logEvent("gatekeeper", "pr.opened", { issue: key, pr: pr.number, summary: `PR #${pr.number} for ${branch}` });
    opened.push({ key, pr: pr.number, url: pr.html_url });
  }
  return opened;
}

async function decide(pr) {
  const gate = await qualityGateStatus({ pullRequest: pr.number });
  const checks = await checksStatus(pr.head.sha);
  if (gate === "ERROR" || checks === "failed") return { verdict: "reject", gate, checks };
  if (gate === "OK" && checks === "passed") return { verdict: "merge", gate, checks };
  return { verdict: "wait", gate, checks };
}

async function settle(pr, verdict) {
  const key = keyOf(pr.head.ref);
  const record = { key, pr: pr.number, url: pr.html_url, gate: verdict.gate, checks: verdict.checks };
  if (verdict.verdict === "merge") {
    const merged = await mergePullRequest(pr.number, `${pr.title} (#${pr.number})`);
    if (!merged) return { ...record, outcome: "merge_failed" };
    await deleteBranch(pr.head.ref);
    recordIssue(key, { status: "merged", pr: pr.number });
    logEvent("gatekeeper", "pr.merged", { issue: key, pr: pr.number, summary: `quality gate ${verdict.gate}, merged PR #${pr.number}` });
    return { ...record, outcome: "merged" };
  }
  await closePullRequest(pr.number, `Closed by the Gatekeeper: SonarQube quality gate ${verdict.gate}, checks ${verdict.checks}. Left for a human.`);
  await deleteBranch(pr.head.ref);
  recordIssue(key, { status: "gate_failed", pr: pr.number });
  logEvent("gatekeeper", "pr.closed", { issue: key, pr: pr.number, summary: `quality gate ${verdict.gate}, closed PR #${pr.number}` });
  return { ...record, outcome: "closed" };
}

export async function gatekeep() {
  if (config.dryRun) return { opened: [], settled: [], waiting: [], dryRun: true };
  const opened = await openMissingPullRequests();
  const settled = [];
  let waiting = await listCrewPullRequests();
  const deadline = Date.now() + config.gateWaitMinutes * 60_000;
  while (waiting.length > 0) {
    const stillWaiting = [];
    for (const pr of waiting) {
      const verdict = await decide(pr);
      if (verdict.verdict === "wait") stillWaiting.push({ ...pr, lastVerdict: verdict });
      else settled.push(await settle(pr, verdict));
    }
    waiting = stillWaiting;
    if (waiting.length === 0 || Date.now() > deadline) break;
    await sleep(POLL_MS);
  }
  const pending = waiting.map((pr) => ({ key: keyOf(pr.head.ref), pr: pr.number, url: pr.html_url, gate: pr.lastVerdict.gate, checks: pr.lastVerdict.checks }));
  for (const item of pending) logEvent("gatekeeper", "pr.waiting", { issue: item.key, pr: item.pr, summary: `PR #${item.pr} still waiting (gate ${item.gate}, checks ${item.checks})` });
  return { opened, settled, waiting: pending };
}
