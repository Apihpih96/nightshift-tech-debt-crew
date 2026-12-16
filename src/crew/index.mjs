// Entry point: run one crew cycle and exit non-zero if it did not succeed.
import { runCycle } from "./cycle.mjs";

const result = await runCycle();
process.exitCode = result.status === "succeeded" ? 0 : 1;
