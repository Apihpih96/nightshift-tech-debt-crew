# Tech Debt Night Crew

A team of five [Omega](https://github.com/future-agi/omega) agents that pays down tech debt while you sleep. Every night they read the repo's open SonarQube Cloud issues, pick the safe ones, hand each one to [Tirion](https://www.tirioncode.com/) to fix on its own branch, and merge a fix **only when the SonarQube quality gate passes**. In the morning you get a short, honest report.

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (Sonar × Future AGI). Build it with Tirion, run it on Omega.

- SonarQube Cloud project: https://sonarcloud.io/project/overview?id=Apihpih96_nightshift-tech-debt-crew
- Run logs: [`runs/`](runs/) · Morning reports: [`reports/`](reports/)

## The crew

| Agent | Job |
| --- | --- |
| **Scout** | Pulls open issues and the main-branch quality gate from the SonarQube Cloud Web API (`api/issues/search`, `api/qualitygates/project_status`). |
| **Triage** | An Omega agent backed by a model (default `z-ai/glm-5.3:free` on OpenRouter). A rule gate first keeps only mechanical code smells on the allowlist (unused variables and imports, `var`, `Number.parseInt`, `replaceAll`, `node:` imports…) inside the target path. The model then reads each survivor with its code snippet and returns strict JSON per issue: `{key, verdict: safe\|needs_human\|skip, risk, reason, fix_hint}`. It can hold an issue back but never add one. |
| **Fixer** | Runs Tirion headless (`tirion --prompt …`) once per issue, passing Triage's `fix_hint` as a quoted suggestion, on branch `fix/<issue-key>`, then checks that the edit touched only the flagged file, stayed under 20 lines and still parses before pushing it. |
| **Gatekeeper** | Opens a pull request per fix branch and polls SonarQube Cloud. It merges only when the PR's quality gate is `OK` and every check is green; a failed gate closes the PR. PRs still being analysed wait for the next cycle. |
| **Reporter** | An Omega agent that writes `reports/<date>.md` from the run log and journal: what merged, what needs you and why, what failed, restarts and resumes, gate status and model use. Below the model's text, code appends a ledger of the real counts, so the numbers can always be trusted. If the model is unavailable, a fixed template is written instead. |

```mermaid
flowchart LR
  cron([GitHub Actions<br/>hourly cron]) --> W
  subgraph W[Omega workflow: one cycle, checkpointed after every agent]
    S[Scout] --> T[Triage agent] --> F[Fixer] --> G[Gatekeeper] --> R[Reporter agent]
  end
  SQ[(SonarQube Cloud)] -- open issues, gate --> S
  T -- rule gate, then runJson + schema --> M{{Model via OpenRouter<br/>Omega provider + retry}}
  M -. invalid / 429 / timeout .-> FB[deterministic fallback]
  R -- facts JSON, runJson + schema --> M
  F -- one issue per branch + fix_hint --> TI[[Tirion headless]]
  TI -- fix/&lt;issue-key&gt; --> GH[(GitHub)]
  G -- open PR / merge only on gate OK --> GH
  SQ -- PR quality gate --> G
  W -- checkpoint + journal + model memo --> ST[(state branch)]
  W -- timestamped JSON lines --> L[runs/&lt;date&gt;.log]
  R --> MR[reports/&lt;date&gt;.md]
```

## Guardrails

A crew that runs with nobody watching has to fail safe. These are enforced in code and covered by tests in [`test/model-agents.test.mjs`](test/model-agents.test.mjs) (with Omega's `functionModel` as a mock):

- **Downgrade only.** Only issues that pass the deterministic rule gate (type, severity, allowlisted rule, target path, attempt count) are ever shown to the Triage model. A `safe` verdict for any other key is ignored and logged as `guardrail.blocked`; a `safe` verdict with `risk: high` is treated as `needs_human`.
- **Strict output.** Both agents answer through Omega's `app.runJson` with a JSON Schema (one repair turn on a bad reply). Triage replies are also checked for exactly one verdict per issue key.
- **Retry, then fall back.** Omega's `createRetryingModelProvider` retries rate limits (honouring `Retry-After`); the crew adds one more attempt with backoff for timeouts and invalid output. After that, Triage falls back to the rule gate and Reporter to the fixed template. A 429 also starts a 30-minute cooldown, so a free-tier model is not hammered every hour.
- **Every call is logged.** Each model call writes a `model.call` line to `runs/<date>.log` with the agent, model, `path` (`model`, `memo` or `fallback`), latency and token usage, and failures write `model.error` with the reason.
- **No double calls after a restart.** Workflow steps are checkpointed as before, and each model answer is memoised in the state directory by a hash of its exact input. A step re-run after a crash, or an unchanged backlog an hour later, reuses the answer (`path: "memo"`) instead of calling the model again.
- **Model text is never trusted blindly.** The fix hint reaches Tirion as a quoted suggestion; the Fixer still rejects edits that touch other files, exceed 20 lines or stop parsing, and nothing merges unless the SonarQube quality gate passes.

## How it stays durable

The cycle is one Omega workflow (`defineWorkflow` + `AgentWorkflowRunner` from `@future-agi/omega-core`), with each agent as a tool step in its own superstep. After every superstep the runner emits a `workflow.checkpointed` event and awaits our saver, which writes the checkpoint atomically to `checkpoint.json` and pushes it to the `state` branch. So when an agent starts, everything before it is already saved off the machine.

On start, the crew loads the last checkpoint. If it is not `finished`, it calls `runner.resume(workflow, …, { checkpoint })`: finished agents are not run again, and the cycle continues at the checkpoint's next step. Inside the Fixer, a per-issue journal (`journal.json`) records each issue as it is pushed, so a crash halfway through a batch never redoes an issue that was already done.

Every agent appends timestamped JSON lines to `runs/<YYYY-MM-DD>.log` (UTC), for example:

```json
{"ts":"2026-12-17T03:12:04.511Z","agent":"system","event":"plug.pulled","target":"fixer","summary":"process killed (SIGKILL) in the middle of the fixer step"}
{"ts":"2026-12-17T03:12:05.902Z","agent":"crew","event":"cycle.resumed","summary":"picked up cycle … from its last saved step; done [input, scout, triage], next [fixer]"}
```

## Run it

### On GitHub Actions (how the night shift runs)

[`.github/workflows/night-crew.yml`](.github/workflows/night-crew.yml) runs one cycle every hour and on demand. It installs Node 22, Omega and Tirion, restores the `state` branch as a worktree, runs the crew, then saves state and copies the run log and report back to `main`.

1. Add the repository secret `OPENROUTER_API_KEY` (used by Tirion and by the Triage and Reporter agents, via OpenRouter). Without it, both agents run their deterministic fallbacks.
2. In **Settings → Actions → General**, allow GitHub Actions to create pull requests.
3. Import the repo into SonarQube Cloud (automatic analysis covers `main` and PRs).
4. Leave it alone. The hourly schedule gives the 6+ hour unattended run, and `runs/` keeps the timestamps.

### Where the 6-hour run actually executed (Kaggle)

GitHub Actions is locked on this account by an unpaid billing balance, so the workflow above never got a runner. The 6-hour unattended run therefore runs in a private Kaggle CPU notebook ([`kaggle/shift.py`](kaggle/shift.py)) that does the same steps as the workflow: installs Node 22, Omega and Tirion, restores the `state` branch, runs one crew cycle every 30 minutes for 6 h 15 min, and after each cycle pushes the state and copies the run log to `runs/` on `main` (`runs/<day>.log` plus the notebook's own `runs/<day>-kaggle-shift-<id>.log`). The tokens come from Kaggle Secrets and are redacted from every log line. Nobody touches the process once it starts. Each cycle checks out the latest `main`, so when the first cycles showed the default free model (`nvidia/nemotron-3-ultra-550b-a55b:free`) failing upstream ("DEGRADED function cannot be invoked"), the default was switched to `z-ai/glm-5.3:free` on `main` and a later cycle picked it up (each cycle runs the `main` it checked out); the log shows both.


### Results and what a human touched

- **6-hour unattended run:** 13 cycles in 6.30 h (21 Dec 03:32 to 09:50 MYT), every cycle exit 0: [`runs/2026-12-20-kaggle-shift-20261220T193254Z.log`](runs/2026-12-20-kaggle-shift-20261220T193254Z.log).
- **Pull-the-plug test:** SIGKILL in the middle of the Fixer, restart resumed at the Fixer, exit 0: [`runs/2026-12-21-kaggle-pull-the-plug-20261221T024723Z.log`](runs/2026-12-21-kaggle-pull-the-plug-20261221T024723Z.log), script [`kaggle/pull_the_plug.py`](kaggle/pull_the_plug.py).
- **Tirion fixes merged on a green gate:** [PR #1](https://github.com/Apihpih96/nightshift-tech-debt-crew/pull/1) (`Number.parseInt`) and [PR #2](https://github.com/Apihpih96/nightshift-tech-debt-crew/pull/2) (`Number.parseFloat`), both javascript:S7773, merged by the Gatekeeper on 22 Dec after the SonarQube quality gate passed. Logs: `runs/2026-12-22-kaggle-fix-cycle-*.log`.

Being honest about the manual steps:
1. Both issues had used up their two attempts during the free-model outage in the 6-hour run, so their attempt counters were reset by hand on the `state` branch (logged as `journal.reset`).
2. The first fix cycle exposed a path bug in the crew (`src/` became `rc/`); it was fixed by hand in `changedFiles()` with a test (commit 4b5221c).
3. SonarQube Cloud did not analyse the two new PRs, so each was closed and reopened once to trigger analysis. The Gatekeeper does not handle a PR that is never analysed yet; that is the main known gap.

### Locally

```bash
npm install                      # Node 22.18+
CREW_DRY_RUN=1 npm run crew      # one cycle without Tirion, pushes or PRs
npm run crew                     # the real thing (needs GITHUB_TOKEN, OPENROUTER_API_KEY, Tirion installed)
npm test
```

Behind an HTTP proxy, run with `NODE_USE_ENV_PROXY=1` so Omega's model calls use it. Set `CREW_MODEL` to another OpenRouter model id, or `off` to skip the model entirely. Settings live in [`.env.example`](.env.example).

## The pull-the-plug test

Run the workflow manually with **pull_the_plug** ticked (choose the agent in **plug_at**), or locally:

```bash
CREW_DRY_RUN=1 npm run crew:pull-the-plug -- fixer
```

[`src/crew/pull-the-plug.mjs`](src/crew/pull-the-plug.mjs) starts a cycle in a child process, waits until the chosen agent logs `step.start`, kills the process with `SIGKILL`, and starts the crew again. The log then shows the restart picking up at that agent, with the agents before it not run again. Cancelling a real Actions run halfway works the same way: the next hourly run resumes from the checkpoint on the `state` branch.

## The target code

[`src/sample/`](src/sample/) is a small sample app with a few deliberate, harmless code smells, so the crew has real SonarQube issues to work on without risking the crew's own code. Point it elsewhere with `CREW_TARGET_PREFIX`.

## Layout

```
src/crew/          the crew: config, Omega workflow, agents, state, SonarQube and GitHub clients
src/crew/agents/   scout, triage, fixer, gatekeeper, reporter
src/sample/        the code the crew cleans up
test/              node:test tests
runs/              timestamped run logs
reports/           morning reports
```

## Credits

- [Tirion](https://github.com/tirioncode/tirion) by Sonar: the coding agent the Fixer hands every change to.
- [Omega](https://github.com/future-agi/omega) by Future AGI: the workflow runtime, checkpoints and resume.
- [SonarQube Cloud](https://sonarcloud.io): issues and quality gates.
- Hackathon by [WeMakeDevs](https://www.wemakedevs.org/). Other tools used: Hark (an AI assistant) helped write and push the code from a phone.

## License

MIT
