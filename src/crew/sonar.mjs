// SonarQube Cloud Web API: open issues and quality gate status. The project is public, so reads need
// no token; SONAR_TOKEN is sent when present (private projects, higher rate limits).
import { config } from "./config.mjs";

async function sonarGet(path, params) {
  const url = new URL(path, config.sonarHost);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const headers = { accept: "application/json" };
  if (process.env.SONAR_TOKEN) headers.authorization = `Bearer ${process.env.SONAR_TOKEN}`;
  const response = await fetch(url, { headers });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`SonarQube Cloud ${path} answered ${response.status}`);
  return response.json();
}

export async function fetchOpenIssues({ branch = config.baseBranch, pageSize = 100 } = {}) {
  const body = await sonarGet("/api/issues/search", {
    componentKeys: config.sonarProjectKey,
    branch,
    resolved: "false",
    ps: pageSize
  });
  return (body?.issues ?? []).map((issue) => ({
    key: issue.key,
    rule: issue.rule,
    severity: issue.severity,
    type: issue.type,
    message: issue.message,
    file: issue.component.split(":").slice(1).join(":"),
    line: issue.line ?? null,
    effort: issue.effort ?? issue.debt ?? null,
    tags: issue.tags ?? []
  }));
}

// Returns "OK", "ERROR", "WARN", "NONE", or "PENDING" when SonarQube Cloud has no analysis yet.
export async function qualityGateStatus({ pullRequest, branch } = {}) {
  const params = { projectKey: config.sonarProjectKey };
  if (pullRequest !== undefined) params.pullRequest = pullRequest;
  else if (branch !== undefined) params.branch = branch;
  const body = await sonarGet("/api/qualitygates/project_status", params);
  return body?.projectStatus?.status ?? "PENDING";
}
