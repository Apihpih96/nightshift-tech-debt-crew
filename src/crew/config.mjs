// Runtime settings for one crew cycle, read once from the environment.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const env = process.env;

function intFrom(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export const config = Object.freeze({
  repo: env.CREW_REPO ?? "Apihpih96/nightshift-tech-debt-crew",
  baseBranch: env.CREW_BASE_BRANCH ?? "main",
  sonarHost: env.SONAR_HOST ?? "https://sonarcloud.io",
  sonarProjectKey: env.SONAR_PROJECT_KEY ?? "Apihpih96_nightshift-tech-debt-crew",
  stateDir: resolve(env.CREW_STATE_DIR ?? ".crew-state"),
  workDir: resolve(env.CREW_WORK_DIR ?? "."),
  maxFixesPerCycle: intFrom(env.CREW_MAX_FIXES, 2),
  gateWaitMinutes: intFrom(env.CREW_GATE_WAIT_MINUTES, 6),
  tirionBin: env.TIRION_BIN ?? join(homedir(), ".local", "bin", "tirion"),
  tirionModel: env.TIRION_MODEL ?? "nvidia/nemotron-3-ultra-550b-a55b:free",
  tirionProfile: env.TIRION_PROFILE ?? "openrouter",
  tirionTimeoutMinutes: intFrom(env.TIRION_TIMEOUT_MINUTES, 12),
  gitBin: env.GIT_BIN ?? "/usr/bin/git",
  dryRun: env.CREW_DRY_RUN === "1",
  stepDelayMs: intFrom(env.CREW_STEP_DELAY_MS, 0),
  // Model behind the Triage and Reporter agents (OpenRouter id). "off" forces the deterministic path.
  crewModel: env.CREW_MODEL ?? "nvidia/nemotron-3-ultra-550b-a55b:free",
  modelTimeoutMs: intFrom(env.CREW_MODEL_TIMEOUT_MS, 90_000),
  modelAttempts: intFrom(env.CREW_MODEL_ATTEMPTS, 2),
  modelMemoHours: intFrom(env.CREW_MODEL_MEMO_HOURS, 12),
  modelCooldownMinutes: intFrom(env.CREW_MODEL_COOLDOWN_MINUTES, 30)
});
