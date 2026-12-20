# Night Shift: 6-hour unattended run of the Omega tech-debt night crew on a Kaggle CPU session.
# Why Kaggle: GitHub Actions is locked on this account by a billing issue, so the crew cannot run there.
# Secrets come only from Kaggle Secrets (OPENROUTER_API_KEY, GH_PAT); they are never printed:
# every line written to stdout or to the shift log passes through redact().
# Note: the copy that ran the Dec 20-21 shift (Kaggle version 2) used /tmp/nightshift and a credential.helper
# one-liner; those two lines were changed here afterwards to clear SonarQube findings S5443/S2068. Same behaviour.
import datetime, os, subprocess, sys, threading, time, urllib.request, re, shutil

REPO = "Apihpih96/nightshift-tech-debt-crew"
SHIFT_SECONDS = int(os.environ.get("SHIFT_SECONDS", str(6 * 3600 + 15 * 60)))  # 6 h 15 min
CYCLE_EVERY = int(os.environ.get("CYCLE_EVERY", str(30 * 60)))                   # a cycle starts every 30 min
CYCLE_TIMEOUT = 50 * 60                                                           # same cap as the Actions job
WORK = os.path.join(os.path.expanduser("~"), "nightshift")  # private to the notebook user
APP = f"{WORK}/repo"
STATE = f"{WORK}/crew-state"
T0 = datetime.datetime.now(datetime.timezone.utc)
SHIFT_ID = T0.strftime("%Y%m%dT%H%M%SZ")
SHIFT_LOG_LOCAL = f"/kaggle/working/shift-{SHIFT_ID}.log"
SHIFT_LOG_REPO = f"runs/{T0.strftime('%Y-%m-%d')}-kaggle-shift-{SHIFT_ID}.log"

SECRETS = []
def redact(text):
    for s in SECRETS:
        if s:
            text = text.replace(s, "***")
    return re.sub(r"(ghp_|github_pat_|sk-or-)[A-Za-z0-9_\-]+", "***", text)

def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")

def log(msg):
    for line in redact(str(msg)).splitlines() or [""]:
        out = f"[{now()}] shift {line}"
        print(out, flush=True)
        with open(SHIFT_LOG_LOCAL, "a") as f:
            f.write(out + "\n")

def raw(line):
    line = redact(line.rstrip("\n"))
    if not line.startswith("["):
        line = f"[{now()}]   {line}"
    print(line, flush=True)
    with open(SHIFT_LOG_LOCAL, "a") as f:
        f.write(line + "\n")

def sh(args, cwd=None, check=True, quiet=False, timeout=900):
    r = subprocess.run(args, cwd=cwd, env=ENV, capture_output=True, text=True, timeout=timeout, shell=isinstance(args, str))
    if not quiet or r.returncode != 0:
        for l in (r.stdout + r.stderr).strip().splitlines()[-25:]:
            raw("    " + l)
    if check and r.returncode != 0:
        raise RuntimeError(f"command failed ({r.returncode}): {redact(str(args))[:200]}")
    return r

# ---- secrets -------------------------------------------------------------------------------------
try:
    from kaggle_secrets import UserSecretsClient
    sc = UserSecretsClient()
    OR_KEY = sc.get_secret("OPENROUTER_API_KEY")
    GH_PAT = sc.get_secret("GH_PAT")
except Exception as e:
    print(f"[{now()}] shift secrets OPENROUTER_API_KEY / GH_PAT not attached to this notebook ({type(e).__name__}); exiting.")
    sys.exit(0)
SECRETS = [OR_KEY, GH_PAT]

HOME = os.path.expanduser("~")
ENV = dict(os.environ)
ENV.update({
    "GH_PAT": GH_PAT, "GITHUB_TOKEN": GH_PAT, "OPENROUTER_API_KEY": OR_KEY,
    "CREW_STATE_DIR": STATE, "CREW_STATE_PUSH": "1", "CREW_DRY_RUN": "0", "NODE_NO_WARNINGS": "1",
    "GIT_TERMINAL_PROMPT": "0", "CI": "1",
})

log(f"Night Shift crew run on Kaggle (CPU session) starting. Shift id {SHIFT_ID}; planned length {SHIFT_SECONDS//60} min; a crew cycle every {CYCLE_EVERY//60} min.")
log("Runs here because GitHub Actions is billing-locked on this account. No human input after start.")
os.makedirs(WORK, exist_ok=True)

# ---- Node 22 ---------------------------------------------------------------------------------------
sums = urllib.request.urlopen("https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt", timeout=60).read().decode()
tar = [l.split()[1] for l in sums.splitlines() if l.endswith("-linux-x64.tar.xz")][0]
sh(f"curl -fsSL https://nodejs.org/dist/latest-v22.x/{tar} -o {WORK}/node.tar.xz && tar -xJf {WORK}/node.tar.xz -C {WORK}", quiet=True)
NODE_DIR = f"{WORK}/{tar[:-len('.tar.xz')]}/bin"
ENV["PATH"] = f"{NODE_DIR}:{HOME}/.local/bin:" + ENV["PATH"]
log("node " + sh(["node", "--version"], quiet=True).stdout.strip())

# ---- git auth (token read from env by a credential helper; never in a URL or on disk) ---------------
sh(["git", "config", "--global", "user.name", "night-crew[bot]"])
sh(["git", "config", "--global", "user.email", "night-crew-bot@users.noreply.github.com"])
# GIT_ASKPASS answers git's prompt with the token from the environment (nothing hard-coded or stored).
ASKPASS = os.path.join(WORK, "askpass.sh")
with open(ASKPASS, "w") as f:
    f.write('#!/bin/sh\nprintf "%s" "$GH_PAT"\n')
os.chmod(ASKPASS, 0o700)
ENV["GIT_ASKPASS"] = ASKPASS
sh(["git", "clone", "-q", f"https://x-access-token@github.com/{REPO}.git", APP])
log("cloned main at " + sh(["git", "rev-parse", "--short", "HEAD"], cwd=APP, quiet=True).stdout.strip())
sh(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=APP, quiet=True, timeout=900)

# ---- Tirion -----------------------------------------------------------------------------------------
sh(f"curl --proto '=https' --tlsv1.2 -fsSL -o {WORK}/tirion-install.sh https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh && sh {WORK}/tirion-install.sh", quiet=True, timeout=900)
os.makedirs(f"{HOME}/.tirion/config", exist_ok=True)
shutil.copy(f"{APP}/.github/tirion-user-settings.toml", f"{HOME}/.tirion/config/user-settings.toml")
log("tirion " + sh([f"{HOME}/.local/bin/tirion", "--version"], quiet=True).stdout.strip())

# ---- crew state (state branch) -----------------------------------------------------------------------
if sh(["git", "fetch", "-q", "origin", "state"], cwd=APP, check=False, quiet=True).returncode == 0:
    sh(["git", "worktree", "add", "-q", "-B", "state", STATE, "origin/state"], cwd=APP)
    log("restored crew state from the state branch")
else:
    sh(["git", "worktree", "add", "-q", "--orphan", "-b", "state", STATE], cwd=APP)
    log("no state branch yet; starting with empty crew state")

def push_with_retry(cwd, refspec, tries=4):
    for i in range(tries):
        if sh(["git", "push", "-q", "origin", refspec], cwd=cwd, check=False).returncode == 0:
            return True
        time.sleep(10 * (i + 1))
    return False

def publish(label):
    # 1) crew state -> state branch
    sh(["git", "add", "-A"], cwd=STATE)
    sh(["git", "commit", "-q", "-m", f"state: kaggle shift {SHIFT_ID} {label}"], cwd=STATE, check=False, quiet=True)
    push_with_retry(STATE, "HEAD:state")
    # 2) run logs -> runs/ on main
    for attempt in range(4):
        sh(["git", "fetch", "-q", "origin", "main"], cwd=APP, check=False)
        sh(["git", "reset", "-q", "--hard"], cwd=APP, check=False)
        sh(["git", "checkout", "-q", "-B", "main", "origin/main"], cwd=APP)
        os.makedirs(f"{APP}/runs", exist_ok=True)
        if os.path.isdir(f"{STATE}/runs"):
            sh(f"cp -r {STATE}/runs/. runs/", cwd=APP)
        if os.path.isdir(f"{STATE}/reports"):
            os.makedirs(f"{APP}/reports", exist_ok=True)
            sh(f"cp -r {STATE}/reports/. reports/", cwd=APP)
        shutil.copy(SHIFT_LOG_LOCAL, f"{APP}/{SHIFT_LOG_REPO}")
        sh(["git", "add", "-f", "runs"] + (["reports"] if os.path.isdir(f"{APP}/reports") else []), cwd=APP)
        if sh(["git", "diff", "--cached", "--quiet"], cwd=APP, check=False, quiet=True).returncode == 0:
            return
        sh(["git", "commit", "-q", "-m", f"chore(runs): kaggle shift {SHIFT_ID} log ({label})"], cwd=APP)
        if sh(["git", "push", "-q", "origin", "HEAD:main"], cwd=APP, check=False).returncode == 0:
            log(f"published run log to main ({label})")
            return
        time.sleep(15)
    log(f"WARNING: could not publish the run log ({label}); will retry after the next cycle")

def run_cycle(n):
    log(f"cycle {n}: npm run crew")
    sh(["git", "checkout", "-q", "-B", "main", "origin/main"], cwd=APP, check=False, quiet=True)
    p = subprocess.Popen(["npm", "run", "-s", "crew"], cwd=APP, env=ENV, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    timer = threading.Timer(CYCLE_TIMEOUT, p.kill)
    timer.start()
    for line in p.stdout:
        raw("  " + line if not line.startswith("[") else line)
    code = p.wait()
    timer.cancel()
    log(f"cycle {n}: exit code {code}")
    return code

publish("start")
end_at = time.time() + SHIFT_SECONDS
n = 0
while time.time() < end_at:
    n += 1
    started = time.time()
    try:
        run_cycle(n)
    except Exception as e:
        log(f"cycle {n}: crashed: {type(e).__name__}: {e}")
    try:
        publish(f"cycle {n}")
    except Exception as e:
        log(f"cycle {n}: publish failed: {type(e).__name__}: {e}")
    next_at = min(started + CYCLE_EVERY, end_at)
    wait = next_at - time.time()
    if wait > 0:
        log(f"idle {int(wait)}s until the next cycle; shift ends in {int((end_at - time.time())//60)} min")
        while time.time() < next_at:
            time.sleep(min(60, max(1, next_at - time.time())))

elapsed = (time.time() - T0.timestamp()) / 3600
log(f"shift complete: {n} cycles in {elapsed:.2f} h, unattended")
publish("end")
