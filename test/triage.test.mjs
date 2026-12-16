import { strict as assert } from "node:assert";
import { test } from "node:test";
import { triage } from "../src/crew/agents/triage.mjs";
import { buildReport } from "../src/crew/agents/reporter.mjs";

const issue = (overrides) => ({
  key: "K1", rule: "javascript:S1481", severity: "MINOR", type: "CODE_SMELL",
  message: "Remove the declaration of the unused 'x' variable.", file: "src/sample/a.mjs", line: 3, ...overrides
});

test("triage keeps safe smells and skips the rest with a reason", () => {
  const result = triage([
    issue({}),
    issue({ key: "K2", type: "BUG" }),
    issue({ key: "K3", rule: "javascript:S3776" }),
    issue({ key: "K4", file: "src/crew/x.mjs" }),
    issue({ key: "K5", severity: "CRITICAL" })
  ]);
  assert.deepEqual(result.selected.map((i) => i.key), ["K1"]);
  assert.equal(result.skipped.length, 4);
});

test("triage never redoes an issue the journal says is done", () => {
  const journal = { issues: { K1: { status: "merged" }, K2: { status: "failed", attempts: 2 } } };
  const result = triage([issue({}), issue({ key: "K2" }), issue({ key: "K3" })], { journal, limit: 5 });
  assert.deepEqual(result.selected.map((i) => i.key), ["K3"]);
});

test("triage respects the per-cycle limit", () => {
  const result = triage([issue({}), issue({ key: "K2" }), issue({ key: "K3" })], { limit: 2 });
  assert.equal(result.selected.length, 2);
  assert.deepEqual(result.deferred, ["K3"]);
});

test("the morning report admits failures and restarts", () => {
  const markdown = buildReport({
    day: "2026-12-17",
    events: [
      { ts: "2026-12-17T01:00:00.000Z", agent: "crew", event: "cycle.start" },
      { ts: "2026-12-17T01:05:00.000Z", agent: "system", event: "plug.pulled", summary: "process killed" }
    ],
    journal: { issues: { K9: { status: "failed", rule: "javascript:S1481", file: "src/sample/a.mjs", line: 3, reason: "Tirion made no change" } } },
    cycle: { mainGate: "OK", skippedByReason: { "type BUG needs a human": 1 } }
  });
  assert.match(markdown, /Tirion made no change/);
  assert.match(markdown, /01:05 UTC: process killed/);
  assert.match(markdown, /Main branch quality gate: \*\*OK\*\*/);
});
