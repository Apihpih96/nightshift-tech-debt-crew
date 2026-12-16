// Durable crew state: the latest Omega workflow checkpoint plus the Fixer's per-issue journal.
// Files are written to a temp file and renamed, so a kill mid-write keeps the previous copy whole.
// When CREW_STATE_PUSH=1 the state directory (a git worktree of the `state` branch) is committed and
// pushed after every checkpoint, so progress survives the GitHub Actions runner itself going away.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.mjs";
import { git } from "./git.mjs";

const checkpointFile = (dir) => join(dir, "checkpoint.json");
const journalFile = (dir) => join(dir, "journal.json");

function writeJsonAtomic(file, value) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

function readJson(file, fallback) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
}

export function persistState(message, dir = config.stateDir) {
  if (process.env.CREW_STATE_PUSH !== "1") return false;
  git(["add", "-A"], { cwd: dir });
  const commit = git(["commit", "-q", "-m", message], { cwd: dir });
  if (!commit.ok) return false;
  return git(["push", "-q", "origin", "HEAD:state"], { cwd: dir }).ok;
}

export function saveCheckpoint({ workflowRunId, checkpoint, cycleId }, dir = config.stateDir) {
  mkdirSync(dir, { recursive: true });
  writeJsonAtomic(checkpointFile(dir), { cycleId, workflowRunId, savedAt: new Date().toISOString(), checkpoint });
  appendFileSync(
    join(dir, "checkpoints.jsonl"),
    `${JSON.stringify({ ts: new Date().toISOString(), cycleId, phase: checkpoint.phase, superstep: checkpoint.superstep, completed: checkpoint.completedNodeIds, next: checkpoint.nextNodeIds })}\n`
  );
  persistState(`checkpoint ${cycleId}: ${checkpoint.phase} after [${checkpoint.completedNodeIds.join(", ")}]`, dir);
}

export const loadCheckpoint = (dir = config.stateDir) => readJson(checkpointFile(dir), null);

export const isResumable = (saved) => saved !== null && saved.checkpoint.phase !== "finished";

export const loadJournal = (dir = config.stateDir) => readJson(journalFile(dir), { issues: {} });

export function recordIssue(issueKey, entry, dir = config.stateDir) {
  mkdirSync(dir, { recursive: true });
  const journal = loadJournal(dir);
  journal.issues[issueKey] = { ...journal.issues[issueKey], ...entry, updatedAt: new Date().toISOString() };
  writeJsonAtomic(journalFile(dir), journal);
  persistState(`journal: ${issueKey} ${entry.status ?? "updated"}`, dir);
  return journal.issues[issueKey];
}
