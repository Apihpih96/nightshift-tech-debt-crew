// The crew as one Omega workflow: Scout -> Triage -> Fixer -> Gatekeeper -> Reporter, one agent per
// superstep. The runner checkpoints after every superstep and awaits our saver, so each finished
// agent's output is on disk (and pushed to the `state` branch) before the next agent starts.
import { setTimeout as sleep } from "node:timers/promises";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { fixIssues } from "./agents/fixer.mjs";
import { gatekeep } from "./agents/gatekeeper.mjs";
import { report } from "./agents/reporter.mjs";
import { scout } from "./agents/scout.mjs";
import { triage } from "./agents/triage.mjs";
import { config } from "./config.mjs";
import { logEvent } from "./runlog.mjs";
import { loadJournal, saveCheckpoint } from "./state.mjs";

export const AGENTS = ["scout", "triage", "fixer", "gatekeeper", "reporter"];

function countBy(items, field) {
  const counts = {};
  for (const item of items) counts[item[field]] = (counts[item[field]] ?? 0) + 1;
  return counts;
}

// Wraps an agent's work so every step logs its start and finish with a timestamp.
function crewTool(name, description, inputSchema, work) {
  return tool({
    name,
    description,
    inputSchema,
    execute: async (input) => {
      logEvent(name, "step.start", { summary: `${name} started` });
      if (config.stepDelayMs > 0) await sleep(config.stepDelayMs);
      const output = await work(input);
      logEvent(name, "step.done", { summary: `${name} finished` });
      return output;
    }
  });
}

export function crewTools() {
  return [
    crewTool("scout", "Read open SonarQube Cloud issues and the main quality gate.", {}, () => scout()),
    crewTool("triage", "Keep only safe, mechanical fixes.", { issues: { type: "array" } }, ({ issues }) => {
      const result = triage(issues, { journal: loadJournal(), limit: config.maxFixesPerCycle, targetPrefix: process.env.CREW_TARGET_PREFIX ?? "src/sample/" });
      const skippedByReason = countBy(result.skipped, "reason");
      logEvent("triage", "issues.sorted", { selected: result.selected.map((i) => i.key), summary: `${result.selected.length} safe for Tirion, ${result.deferred.length} deferred, ${result.skipped.length} left for humans` });
      return { ...result, skippedByReason };
    }),
    crewTool("fixer", "Hand each safe issue to Tirion on its own branch.", { selected: { type: "array" } }, ({ selected }) => ({ results: fixIssues(selected) })),
    crewTool("gatekeeper", "Open PRs and merge only when the SonarQube quality gate passes.", {}, () => gatekeep()),
    crewTool("reporter", "Write the morning report.", { mainGate: "string", skippedByReason: { type: "object" } }, (cycle) => report(cycle))
  ];
}

export function crewWorkflow() {
  return defineWorkflow({
    id: "tech-debt-night-crew",
    name: "Tech Debt Night Crew",
    steps: [
      inputStep(),
      toolStep("scout", "scout", { retry: { maxAttempts: 3, backoffMs: 5_000 } }),
      toolStep("triage", "triage", { arguments: { issues: "{{nodes.scout.content.issues}}" } }),
      toolStep("fixer", "fixer", { arguments: { selected: "{{nodes.triage.content.selected}}" } }),
      toolStep("gatekeeper", "gatekeeper", { retry: { maxAttempts: 2, backoffMs: 10_000 } }),
      toolStep("reporter", "reporter", { arguments: { mainGate: "{{nodes.scout.content.mainGate}}", skippedByReason: "{{nodes.triage.content.skippedByReason}}" } }),
      outputStep("final", { inputFrom: "nodes.reporter.content" })
    ]
  }).workflow;
}

export function crewRunner(cycleId) {
  const tools = new ToolRegistry();
  for (const definition of crewTools()) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry() });
  const onEvent = (event) => {
    if (event.kind === "workflow.checkpointed") saveCheckpoint({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint, cycleId });
  };
  return new AgentWorkflowRunner({ runtime, agents: [], onEvent });
}
