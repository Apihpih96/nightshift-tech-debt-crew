# Tech Debt Night Crew

A team of five [Omega](https://github.com/future-agi/omega) agents that pays down tech debt while you sleep. Every night they read the repo's open SonarQube Cloud issues, pick the safe ones, hand each one to [Tirion](https://www.tirioncode.com/) to fix on its own branch, and merge a fix **only when the SonarQube quality gate passes**. In the morning you get a short, honest report.

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (Sonar × Future AGI). Build it with Tirion, run it on Omega.

- SonarQube Cloud project: https://sonarcloud.io/project/overview?id=Apihpih96_nightshift-tech-debt-crew
- Run logs: [`runs/`](runs/) · Morning reports: [`reports/`](reports/)

## The crew

| Agent | Job |
| --- | --- |
| **Scout** | Pulls open issues and the main-branch quality gate from the SonarQube Cloud Web API (`api/issues/search`, `api/qualitygates/project_status`). |
| **Triage** | Keeps only safe, mechanical code smells (unused variables and imports, `var`, `Number.parseInt`, `replaceAll`, `node:` imports…) inside the target path. Bugs, vulnerabilities, hotspots, critical issues and anything off the safe list are left for a human, with the reason. |
| **Fixer** | Runs Tirion headless (`tirion --prompt …`) once per issue on branch `fix/<issue-key>`, then checks that the edit touched only the flagged file, stayed under 20 lines and still parses before pushing it. |
| **Gatekeeper** | Opens a pull request per fix branch and polls SonarQube Cloud. It merges only when the PR's quality gate is `OK` and every check is green; a failed gate closes the PR. PRs still being analysed wait for the next cycle. |
| **Reporter** | Writes `reports/<date>.md`: what was merged, what needs you, what went wrong, restarts, and what was left alone. |

```mermaid
flowchart LR
  cron([GitHub Actions<br/>hourly cron]) --> W
  subgraph W[Omega workflow: one cycle, checkpointed after every agent]
    S[Scout] --> T[Triage] --> F[Fixer] --> G[Gatekeeper] --> R[Reporter]
  end
  SQ[(SonarQube Cloud)] -- open issues, gate --> S
  F -- one issue per branch --> TI[[Tirion headless]]
  TI -- fix/&lt;issue-key&gt; --> GH[(GitHub)]
  G -- open PR / merge only on gate OK --> GH
  SQ -- PR quality gate --> G
  W -- checkpoint + journal --> ST[(state branch)]
  W -- timestamped JSON lines --> L[runs/&lt;date&gt;.log]
  R --> MR[reports/&lt;date&gt;.md]
```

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

1. Add the repository secret `OPENROUTER_API_KEY` (Tirion's model, via OpenRouter).
2. In **Settings → Actions → General**, allow GitHub Actions to create pull requests.
3. Import the repo into SonarQube Cloud (automatic analysis covers `main` and PRs).
4. Leave it alone. The hourly schedule gives the 6+ hour unattended run, and `runs/` keeps the timestamps.

### Locally

```bash
npm install                      # Node 22.18+
CREW_DRY_RUN=1 npm run crew      # one cycle without Tirion, pushes or PRs
npm run crew                     # the real thing (needs GITHUB_TOKEN, OPENROUTER_API_KEY, Tirion installed)
npm test
```

Settings live in [`.env.example`](.env.example).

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
