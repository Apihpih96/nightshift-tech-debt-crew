# Tech Debt Night Crew

An overnight team of Omega agents that pays down tech debt while you sleep. Built for the WeMakeDevs Night Shift hackathon with Tirion (Sonar) and Omega (Future AGI).

## How it works
1. Scout pulls open issues from SonarQube Cloud for the target repo.
2. Triage scores each issue: safe (code smells, unused imports, simple bugs) or skip (security hotspots, logic changes).
3. Fixer hands each safe issue to Tirion in headless mode, one issue per branch.
4. Gatekeeper opens a pull request and merges only when the SonarQube quality gate passes; otherwise it closes the PR and logs why.
5. Reporter writes a morning report of what was fixed, skipped and failed.

Every step appends a timestamped JSON line to runs/<date>.log. Runs are durable (Omega FileDurableRunStore), so a stopped job resumes where it left off.

## Setup
1. Fork or clone this repo.
2. Import it into SonarQube Cloud and create a user token.
3. Add repository Actions secrets: OPENROUTER_API_KEY (model access for Omega and Tirion) and SONAR_TOKEN.
4. Requires Node 22.18+. Install: npm install
5. The crew runs on GitHub Actions (hourly schedule plus manual workflow_dispatch). Trigger it from the Actions tab.

## License
MIT










