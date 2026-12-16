// Minimal GitHub REST client for the Gatekeeper. Uses the job's GITHUB_TOKEN (contents and
// pull-requests write) and never logs it.
import { config } from "./config.mjs";

const API = "https://api.github.com";

export async function gh(method, path, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${process.env.GITHUB_TOKEN ?? ""}`,
      "x-github-api-version": "2022-11-28",
      ...(body === undefined ? {} : { "content-type": "application/json" })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  const data = text === "" ? null : JSON.parse(text);
  return { ok: response.ok, status: response.status, data };
}

const repoPath = (suffix) => `/repos/${config.repo}${suffix}`;

export async function listCrewPullRequests() {
  const result = await gh("GET", repoPath("/pulls?state=open&per_page=50"));
  if (!result.ok) throw new Error(`listing pull requests failed: ${result.status}`);
  return result.data.filter((pr) => pr.head.ref.startsWith("fix/"));
}

export async function findPullRequestForBranch(branch) {
  const owner = config.repo.split("/")[0];
  const result = await gh("GET", repoPath(`/pulls?state=all&head=${owner}:${encodeURIComponent(branch)}`));
  return result.ok ? (result.data[0] ?? null) : null;
}

export async function openPullRequest({ branch, title, body }) {
  const result = await gh("POST", repoPath("/pulls"), { head: branch, base: config.baseBranch, title, body });
  if (!result.ok) throw new Error(`opening a pull request for ${branch} failed: ${result.status} ${result.data?.message ?? ""}`);
  return result.data;
}

// Every finished check run on the commit must be green; "pending" while any is still running.
export async function checksStatus(sha) {
  const result = await gh("GET", repoPath(`/commits/${sha}/check-runs?per_page=50`));
  if (!result.ok) return "pending";
  const runs = result.data.check_runs ?? [];
  if (runs.some((run) => run.status !== "completed")) return "pending";
  const bad = runs.filter((run) => !["success", "neutral", "skipped"].includes(run.conclusion));
  return bad.length === 0 ? "passed" : "failed";
}

export async function mergePullRequest(number, title) {
  const result = await gh("PUT", repoPath(`/pulls/${number}/merge`), { merge_method: "squash", commit_title: title });
  return result.ok;
}

export async function closePullRequest(number, comment) {
  await gh("POST", repoPath(`/issues/${number}/comments`), { body: comment });
  const result = await gh("PATCH", repoPath(`/pulls/${number}`), { state: "closed" });
  return result.ok;
}

export async function deleteBranch(branch) {
  const result = await gh("DELETE", repoPath(`/git/refs/heads/${branch}`));
  return result.ok;
}
