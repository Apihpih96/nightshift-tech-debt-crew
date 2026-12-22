// Thin wrappers around git and other child processes. Commands are run without a shell, with an
// absolute binary path and an argument array, so nothing is interpolated into a command line.
import { spawnSync } from "node:child_process";
import { config } from "./config.mjs";

export function run(bin, args, { cwd = config.workDir, timeoutMs = 120_000, input } = {}) {
  const result = spawnSync(bin, args, { cwd, encoding: "utf8", timeout: timeoutMs, input, maxBuffer: 32 * 1024 * 1024 });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error?.message
  };
}

export function git(args, options = {}) {
  return run(config.gitBin, args, options);
}

export function gitOrThrow(args, options = {}) {
  const result = git(args, options);
  if (!result.ok) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error || "").trim()}`);
  return result.stdout.trim();
}

// Porcelain lines start with a two-letter status that can begin with a space (" M file"), so the
// output must not be trimmed before slicing off the status, or the first path loses a character.
export function changedFiles(options = {}) {
  const result = git(["status", "--porcelain"], options);
  if (!result.ok) throw new Error(`git status failed: ${(result.stderr || result.error || "").trim()}`);
  return result.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => line.slice(3).trim());
}

export function remoteBranchExists(branch, options = {}) {
  return git(["ls-remote", "--exit-code", "--heads", "origin", branch], options).ok;
}
