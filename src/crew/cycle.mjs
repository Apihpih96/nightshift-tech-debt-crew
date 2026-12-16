// One crew cycle. If the last cycle was cut off, resume it from its last saved Omega checkpoint
// (finished agents are not run again); otherwise start a new cycle.
import { crewRunner, crewWorkflow } from "./workflow.mjs";
import { logEvent } from "./runlog.mjs";
import { isResumable, loadCheckpoint } from "./state.mjs";

export async function runCycle() {
  const saved = loadCheckpoint();
  const workflow = crewWorkflow();
  let result;
  let cycleId;
  if (isResumable(saved)) {
    cycleId = saved.cycleId;
    const { checkpoint } = saved;
    logEvent("crew", "cycle.resumed", {
      cycle: cycleId,
      completed: checkpoint.completedNodeIds,
      next: checkpoint.nextNodeIds,
      summary: `picked up cycle ${cycleId} from its last saved step; done [${checkpoint.completedNodeIds.join(", ")}], next [${checkpoint.nextNodeIds.join(", ")}]`
    });
    result = await crewRunner(cycleId).resume(workflow, { input: checkpoint.state.input }, { checkpoint });
  } else {
    cycleId = new Date().toISOString().replaceAll(/[-:]/g, "").slice(0, 15);
    logEvent("crew", "cycle.start", { cycle: cycleId, summary: `cycle ${cycleId} started` });
    result = await crewRunner(cycleId).run(workflow, { input: { cycleId, startedAt: new Date().toISOString() } });
  }
  const failedStep = result.steps?.find((step) => step.status === "failed");
  const where = failedStep ? " at " + failedStep.nodeId + ": " + (failedStep.error ?? "") : "";
  logEvent("crew", "cycle.end", { cycle: cycleId, status: result.status, summary: `cycle ${cycleId} ${result.status}${where}` });
  return result;
}
