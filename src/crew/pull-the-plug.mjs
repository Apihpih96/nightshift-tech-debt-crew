// Pull-the-plug test: start a crew cycle in a child process, SIGKILL it while a chosen agent is in
// the middle of its step, then start the crew again. The new process resumes from the last saved
// Omega checkpoint instead of starting over. Usage: node src/crew/pull-the-plug.mjs [agent]
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { AGENTS } from "./workflow.mjs";
import { logEvent, readRunLog } from "./runlog.mjs";

const target = process.argv[2] ?? process.env.CREW_PLUG_AT ?? "fixer";
if (!AGENTS.includes(target)) throw new Error(`unknown agent "${target}"; pick one of ${AGENTS.join(", ")}`);

const entry = fileURLToPath(new URL("./index.mjs", import.meta.url));
const childEnv = { ...process.env, CREW_STEP_DELAY_MS: process.env.CREW_STEP_DELAY_MS ?? "15000" };

function startCrew() {
  const child = spawn(process.execPath, [entry], { stdio: "inherit", env: childEnv });
  const exited = new Promise((resolveExit) => child.once("exit", (code, signal) => resolveExit({ code, signal })));
  return { child, exited };
}

const startedAt = new Date().toISOString();
const reached = () => readRunLog().some((e) => e.ts >= startedAt && e.agent === target && e.event === "step.start");

const first = startCrew();
let finishedEarly = false;
first.exited.then(() => { finishedEarly = true; });
while (!reached()) {
  if (finishedEarly) throw new Error(`the crew finished before reaching ${target}`);
  await sleep(200);
}
first.child.kill("SIGKILL");
await first.exited;
logEvent("system", "plug.pulled", { target, summary: `process killed (SIGKILL) in the middle of the ${target} step` });

const second = startCrew();
const { code } = await second.exited;
logEvent("system", "plug.recovered", { target, exitCode: code, summary: `restarted process finished with exit code ${code}` });
process.exitCode = code ?? 1;
