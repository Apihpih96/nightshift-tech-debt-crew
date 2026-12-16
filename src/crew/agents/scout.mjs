// Scout agent: reads open issues and the main-branch quality gate from SonarQube Cloud.
import { config } from "../config.mjs";
import { logEvent } from "../runlog.mjs";
import { fetchOpenIssues, qualityGateStatus } from "../sonar.mjs";

export async function scout() {
  const issues = await fetchOpenIssues();
  const mainGate = await qualityGateStatus({ branch: config.baseBranch });
  logEvent("scout", "issues.found", { count: issues.length, mainGate, summary: `${issues.length} open issues, main quality gate ${mainGate}` });
  return { issues, mainGate };
}
