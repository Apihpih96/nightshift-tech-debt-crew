// Triage and Reporter with a mocked model (Omega's functionModel): schema validation, the
// downgrade-only guardrail, fallback on bad output / rate limits, and no repeat call after a restart.
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { functionModel } from "@future-agi/omega-core/testing";
import { applyVerdicts, triageAgent, validateVerdicts } from "../src/crew/agents/triage.mjs";
import { report } from "../src/crew/agents/reporter.mjs";
import { readRunLog } from "../src/crew/runlog.mjs";

const issue = (key, overrides = {}) => ({
  key, rule: "javascript:S7773", severity: "MINOR", type: "CODE_SMELL",
  message: "Prefer `Number.parseInt` over `parseInt`.", file: "src/sample/orders.mjs", line: 5, ...overrides
});
const freshDir = () => mkdtempSync(join(tmpdir(), "crew-test-"));
const verdict = (key, v = "safe", risk = "low") => ({ key, verdict: v, risk, reason: "mechanical rename", fix_hint: "Replace parseInt( with Number.parseInt(" });
const model = (respond) => functionModel({ id: "mock", respond: (req, ctx) => respond(req, ctx) });
const usage = { inputTokens: 100, outputTokens: 20 };
const modelCalls = (dir, agent) => readRunLog(undefined, dir).filter((e) => e.agent === agent && e.event === "model.call");

test("verdict validation rejects missing, unknown and duplicate keys", () => {
  assert.doesNotThrow(() => validateVerdicts({ verdicts: [verdict("A")] }, ["A"]));
  assert.throws(() => validateVerdicts({ verdicts: [] }, ["A"]), /no verdict for A/);
  assert.throws(() => validateVerdicts({ verdicts: [verdict("A"), verdict("Z")] }, ["A"]), /unknown issue Z/);
  assert.throws(() => validateVerdicts({ verdicts: [verdict("A"), verdict("A")] }, ["A"]), /two verdicts/);
  assert.throws(() => validateVerdicts({ verdicts: [{ ...verdict("A"), verdict: "yolo" }] }, ["A"]), /bad verdict/);
});

test("guardrail: the model can only downgrade, never promote", () => {
  const { kept, heldBack, ignored } = applyVerdicts([issue("A"), issue("B"), issue("C")], [verdict("A"), verdict("B", "needs_human"), verdict("C", "safe", "high"), verdict("X")]);
  assert.deepEqual(kept.map((i) => i.key), ["A"]);
  assert.equal(kept[0].fixHint, "Replace parseInt( with Number.parseInt(");
  assert.deepEqual(heldBack.map((i) => i.key), ["B", "C"]);
  assert.deepEqual(ignored, ["X"]);
});

test("triage agent: a 'safe' verdict for an off-allowlist rule is never selected", async () => {
  const dir = freshDir();
  const issues = [issue("A"), issue("BUG1", { type: "BUG" }), issue("R1", { rule: "javascript:S3776" })];
  const provider = model(() => ({ content: JSON.stringify({ verdicts: [verdict("A")] }), usage }));
  const result = await triageAgent(issues, { provider, stateDir: dir, limit: 5 });
  assert.equal(result.path, "model");
  assert.deepEqual(result.selected.map((i) => i.key), ["A"]);
  assert.ok(result.skipped.some((s) => s.key === "BUG1") && result.skipped.some((s) => s.key === "R1"));
  const sent = JSON.stringify(provider.requests[0].messages);
  assert.ok(sent.includes("src/sample/orders.mjs") && !sent.includes("BUG1") && !sent.includes("R1"), "only rule-gate candidates reach the model");
  assert.equal(modelCalls(dir, "triage")[0].path, "model");
});

test("triage agent: invalid model output falls back to the rule gate and logs it", async () => {
  const dir = freshDir();
  const provider = model(() => ({ content: "sure! A looks fine", usage }));
  const result = await triageAgent([issue("A"), issue("B")], { provider, stateDir: dir, limit: 5 });
  assert.equal(result.path, "fallback");
  assert.deepEqual(result.selected.map((i) => i.key), ["A", "B"]);
  const fallback = modelCalls(dir, "triage").at(-1);
  assert.equal(fallback.path, "fallback");
  assert.equal(fallback.reason, "invalid_output");
});

test("triage agent: a 429 falls back at once and starts a cooldown", async () => {
  const dir = freshDir();
  let calls = 0;
  const provider = model(() => { calls++; return Object.assign(new Error("429 Too Many Requests"), { status: 429 }); });
  const first = await triageAgent([issue("A")], { provider, stateDir: dir });
  assert.equal(first.path, "fallback");
  const before = calls;
  const second = await triageAgent([issue("B")], { provider, stateDir: dir });
  assert.equal(second.path, "fallback");
  assert.equal(calls, before, "no model call during the cooldown");
  assert.equal(modelCalls(dir, "triage").at(-1).reason, "cooldown");
});

test("a finished model step is not called again after a restart", async () => {
  const dir = freshDir();
  let calls = 0;
  const provider = model(() => { calls++; return { content: JSON.stringify({ verdicts: [verdict("A")] }), usage }; });
  await triageAgent([issue("A")], { provider, stateDir: dir });
  const again = await triageAgent([issue("A")], { provider, stateDir: dir });
  assert.equal(calls, 1);
  assert.equal(again.path, "memo");
  assert.deepEqual(again.selected.map((i) => i.key), ["A"]);
});

test("reporter: model body plus a ledger written by code", async () => {
  const dir = freshDir();
  const body = "## Summary\nQuiet night. One fix waits for you.\n\n## Needs you\n- K1 waits for review.";
  const provider = model(() => ({ content: JSON.stringify({ markdown: body }), usage }));
  const out = await report({ mainGate: "OK", skippedByReason: {}, triagePath: "model" }, { provider, stateDir: dir });
  assert.equal(out.path, "model");
  const markdown = readFileSync(join(dir, out.file), "utf8");
  assert.match(markdown, /One fix waits for you/);
  assert.match(markdown, /## Ledger \(from the run log, not the model\)/);
  assert.match(markdown, /main quality gate: \*\*OK\*\*/);
});

test("reporter: falls back to the template when the model fails", async () => {
  const dir = freshDir();
  const provider = model(() => new Error("request timed out"));
  const out = await report({ mainGate: "ERROR", skippedByReason: {} }, { provider, stateDir: dir });
  assert.equal(out.path, "fallback");
  assert.match(readFileSync(join(dir, out.file), "utf8"), /Main branch quality gate: \*\*ERROR\*\*/);
  assert.equal(modelCalls(dir, "reporter").at(-1).reason, "timeout");
});
