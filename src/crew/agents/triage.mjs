// Triage agent: keeps only issues that are safe, mechanical, single-line fixes. Everything else is
// skipped with a reason, so the morning report can say why it was left for a human.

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
