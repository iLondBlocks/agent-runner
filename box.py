#!/usr/bin/env python3
"""Two-lane box: runs the Lond Studio engine on a GitHub runner, hands off to the peer lane."""
import base64, json, os, re, shutil, signal, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request

BASE = "/data/engine"
DATA = os.path.join(BASE, "data")
OPS = os.path.join(DATA, "ops")
STATE_REPO = os.environ["STATE_REPO"]
ENGINE_REPO = os.environ["ENGINE_REPO"]
LANE_IN = (os.environ.get("LANE") or "auto").strip().lower()
RUN_ID = os.environ.get("RUN_ID", "0")
REPO = os.environ.get("REPO", "iLondBlocks/agent-runner")
SLOT_MIN = int(os.environ.get("SLOT_MIN", "290"))      # hand off at 4h50m
PEER_WAIT_MIN = int(os.environ.get("PEER_WAIT_MIN", "25"))
STALE_SEC = int(os.environ.get("STALE_SEC", "900"))

def log(*a):
    print(time.strftime("[%H:%M:%SZ]", time.gmtime()), *a, flush=True)

def sh(cmd, check=False, env=None, cwd=None, quiet=True):
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True, env=env, cwd=cwd)
    if not quiet:
        if r.stdout.strip(): print(r.stdout.strip()[-2000:], flush=True)
        if r.stderr.strip(): print(r.stderr.strip()[-2000:], flush=True)
    if check and r.returncode != 0:
        raise SystemExit(f"failed ({r.returncode}): {cmd}\n{r.stderr[-1500:]}")
    return r

GIT_HELPER = "credential.helper=!gh auth git-credential"

def git(*args, check=False):
    return sh("git -c '" + GIT_HELPER + "' -C %s -c user.email=box@lond.local -c user.name=box %s" % (DATA, " ".join(args)), check=check)

def clone_repo(url, dest, branch=None):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.hostname != "github.com":
        raise ValueError("expected an HTTPS GitHub repo")
    clean = urllib.parse.urlunsplit((parts.scheme, parts.hostname, parts.path, "", ""))
    args = ["git", "-c", GIT_HELPER, "clone", "-q"]
    if branch:
        args += ["--branch", branch, "--single-branch"]
    subprocess.run(args + [clean, dest], check=True)

def read_json(path, default=None):
    try:
        with open(path) as f: return json.load(f)
    except Exception:
        return default if default is not None else {}

def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f: json.dump(obj, f)
    os.replace(tmp, path)

STATE_LOCK = threading.RLock()

def sync(msg, tries=6):
    with STATE_LOCK:
        return _sync(msg, tries)

def _sync(msg, tries):
    """commit everything in the state repo and push, rebasing if the peer pushed."""
    git("add -A")
    git("commit -q -m", '"%s"' % msg.replace('"', "'"))
    for i in range(tries):
        git("pull -q --rebase --autostash origin main")
        r = git("push -q origin main")
        if r.returncode == 0:
            return True
        time.sleep(2 + i * 2)
    log("sync push failed:", msg)
    return False

def hb_path(lane): return os.path.join(OPS, "hb-%s.json" % lane)
def box_path(lane): return os.path.join(OPS, "box-%s.json" % lane)
def lease_path(): return os.path.join(OPS, "lease.json")

def lane_alive(lane, now=None):
    now = now or int(time.time())
    hb = read_json(hb_path(lane), {})
    return bool(hb) and (now - int(hb.get("epoch", 0)) < STALE_SEC) and hb.get("phase") in ("boot", "serving", "handing_off")

# ---------------------------------------------------------------- prepare
def prepare(isolated=False, state_branch=None):
    sh("sudo mkdir -p /data && sudo chown -R %s /data" % os.environ.get("USER", "runner"), check=True)
    if os.path.isdir(os.path.join(BASE, ".git")):
        git_engine("fetch -q origin main"); git_engine("reset -q --hard origin/main")
    else:
        shutil.rmtree(BASE, ignore_errors=True)
        clone_repo(ENGINE_REPO, BASE)
    log("engine source ready:", sh("ls %s" % BASE).stdout.replace("\n", " "))
    os.makedirs(os.path.join(BASE, "keys"), exist_ok=True)
    os.makedirs(os.path.join(BASE, "logs"), exist_ok=True)
    # node deps
    r = sh("cd %s && npm ci --omit=dev --no-audit --no-fund" % BASE)
    if r.returncode != 0:
        log("npm ci failed, falling back to npm install")
        sh("cd %s && npm install --omit=dev --no-audit --no-fund" % BASE, check=True)
    # brand
    if os.path.exists(os.path.join(BASE, "brand.json")):
        shutil.copy(os.path.join(BASE, "brand.json"), "/data/brand.json")
    # keys
    for name, var in (("gemini-key", "GEMINI_API_KEY"), ("groq-key", "GROQ_API_KEY"), ("stitch-key", "STITCH_API_KEY")):
        v = os.environ.get(var, "").strip()
        if v:
            p = os.path.join(BASE, "keys", name)
            with open(p, "w") as f: f.write(v + "\n")
            os.chmod(p, 0o600)
    log("keys:", sh("ls %s/keys" % BASE).stdout.split())
    # Smoke tests must never read or change production engine data.
    if isolated:
        os.makedirs(OPS, exist_ok=True)
        return
    # state repo
    if os.path.isdir(os.path.join(DATA, ".git")):
        git("pull -q --rebase --autostash origin main")
    else:
        shutil.rmtree(DATA, ignore_errors=True)
        clone_repo(STATE_REPO, DATA, state_branch)
    os.makedirs(OPS, exist_ok=True)
    log("state ready:", sh("du -sh %s | cut -f1" % DATA).stdout.strip())

def git_engine(args):
    return sh("git -c '" + GIT_HELPER + "' -C %s -c user.email=box@lond.local -c user.name=box %s" % (BASE, args))

# ---------------------------------------------------------------- lease
def choose_lane():
    if LANE_IN in ("a", "b"):
        return LANE_IN
    lease = read_json(lease_path(), {})
    held = lease.get("lane", "")
    if held in ("a", "b") and lane_alive(held):
        return "b" if held == "a" else "a"
    return "a"

def acquire(lane):
    """Take the lease if the other lane is not alive; otherwise wait for it to hand off."""
    deadline = time.time() + PEER_WAIT_MIN * 60
    while time.time() < deadline:
        lease = read_json(lease_path(), {})
        held = lease.get("lane", "")
        if held == lane and str(lease.get("run_id")) == str(RUN_ID):
            log("lease is mine")
            return True
        peer_hb = read_json(hb_path(held), {}) if held in ("a", "b") else {}
        if held in ("a", "b") and held != lane and peer_hb.get("phase") == "handing_off":
            log("peer %s is handing off; taking the lease" % held)
        elif held in ("a", "b") and held != lane and lane_alive(held):
            log("lane %s holds the lease (run %s); waiting for handoff" % (held, lease.get("run_id")))
            time.sleep(20)
            git("pull -q --rebase --autostash origin main")
            continue
        write_json(lease_path(), {"lane": lane, "run_id": RUN_ID, "epoch": int(time.time())})
        sync("lease -> %s run %s" % (lane, RUN_ID))
        git("pull -q --rebase --autostash origin main")
        lease = read_json(lease_path(), {})
        if lease.get("lane") == lane and str(lease.get("run_id")) == str(RUN_ID):
            log("lease acquired")
            return True
        log("lease race lost, retrying")
        time.sleep(15)
    log("could not acquire lease in time")
    return False

# ---------------------------------------------------------------- network
def tailscale_up(lane):
    if not sh("which tailscale").stdout.strip():
        sh("curl -fsSL https://tailscale.com/install.sh | sh", check=True)
    sh("sudo tailscale up --authkey=%s --hostname=nrma-%s --accept-routes --reset"
       % (os.environ["TAILSCALE_AUTHKEY"], lane))
    ip = sh("tailscale ip -4").stdout.strip().splitlines()
    ip = ip[0] if ip else ""
    log("tailnet ip:", ip)
    return ip

# ---------------------------------------------------------------- opencode
def opencode_setup(lane, ip):
    if not sh("which opencode").stdout.strip():
        sh("npm i -g opencode-ai --no-audit --no-fund", check=True)
    ver = sh("opencode --version").stdout.strip()
    log("opencode", ver)
    home = os.path.expanduser("~")
    os.makedirs(os.path.join(home, ".config", "opencode"), exist_ok=True)
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    cfg = {
        "$schema": "https://opencode.ai/config.json",
        "model": "google/gemini-2.5-flash",
        "provider": {"google": {"options": {"apiKey": key}}},
    }
    with open(os.path.join(home, ".config", "opencode", "opencode.json"), "w") as f:
        json.dump(cfg, f, indent=2)
    os.chmod(os.path.join(home, ".config", "opencode", "opencode.json"), 0o600)
    # background server so other agents can drive it over the tailnet
    logf = open("/data/engine/logs/opencode.log", "a")
    subprocess.Popen("opencode serve --port 4096 --hostname 0.0.0.0", shell=True,
                     stdout=logf, stderr=logf, start_new_session=True)
    return ver

# ---------------------------------------------------------------- engine
def wire_build_browser(env):
    chrome = next((candidate for name in ("chromium", "google-chrome", "chrome")
                   if (candidate := shutil.which(name))), None)
    if not chrome:
        log("Chrome not present; visual build gate cannot run")
        return False
    env["CHROME_BIN"] = chrome
    if not os.path.exists("/usr/bin/chromium"):
        subprocess.run(["sudo", "ln", "-s", chrome, "/usr/bin/chromium"], check=True)
    return True


def start_engine(lane, ip):
    env = os.environ.copy()
    env["AB_BASE"] = BASE
    env["AB_DATA"] = DATA
    env["AB_PUBLIC_APPS_URL"] = "http://%s:8080" % ip if ip else ""
    env["AB_BRAND"] = "/data/brand.json"
    # .env from the secret wins for everything except the paths we own
    envfile = os.environ.get("ENGINE_ENV", "")
    if envfile:
        for line in envfile.splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line: continue
            k, v = line.split("=", 1)
            if k in ("AB_BASE", "AB_DATA", "AB_PUBLIC_APPS_URL", "AB_BRAND"): continue
            env[k] = v
    env["AB_BASE"] = BASE; env["AB_DATA"] = DATA; env["AB_BRAND"] = "/data/brand.json"
    env["CREDENTIALS_DIRECTORY"] = os.path.join(BASE, "keys")
    env["AB_GEMINI_KEY_FILE"] = os.path.join(BASE, "keys", "gemini-key")
    if ip: env["AB_PUBLIC_APPS_URL"] = "http://%s:8080" % ip
    if not wire_build_browser(env):
        raise RuntimeError("missing runner browser")
    with open("/data/engine/logs/engine.log", "a") as logf:
        p = subprocess.Popen(["node", "src/server.js"], cwd=BASE, env=env,
                             stdout=logf, stderr=logf, start_new_session=True)
    for _ in range(60):
        time.sleep(2)
        code, _ = read_engine_status(env, 3)
        if code == 200:
            log("engine is answering on :3000")
            return p, env
        if p.poll() is not None:
            log("engine exited early; exit code", p.returncode)
            raise SystemExit(3)
    log("engine did not answer in 120s")
    return p, env

def read_engine_status(env, timeout):
    request = urllib.request.Request("http://127.0.0.1:3000/v1/status", headers={"x-engine-token": env.get("AB_ENGINE_TOKEN", "")})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read(4096).decode(errors="replace")
    except urllib.error.HTTPError as exc:
        return exc.code, ""
    except (OSError, TimeoutError):
        return 0, ""


def engine_probe(env):
    _, result = read_engine_status(env, 5)
    return result[:300]


# ---------------------------------------------------------------- telegram
TG_LOG = "/data/nrma-bot/logs/telegram.log"
TG_STATUS = "/data/nrma-bot/logs/telegram-status.json"

def prepare_apk(bot):
    os.makedirs("/data/apk", exist_ok=True)
    shutil.copyfile(os.path.join(bot, "template.apk"), "/data/apk/template.apk")
    repack = "/data/apk/repack.sh"
    shutil.copyfile(os.path.join(bot, "repack.sh"), repack)
    os.chmod(repack, 0o755)
    install = subprocess.run(["bash", os.path.join(bot, "install-apk-toolchain.sh")], capture_output=True, timeout=240)
    if install.returncode:
        log("APK toolchain installer failed with exit code", install.returncode)
    return install.returncode == 0

def start_telegram(lane, env, arm_file=""):
    """ناقل تلغرام كان على Instabox؛ الآن يعيش على الصندوق مع المحرك نفسه."""
    tok = (os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()
    if not tok:
        log("telegram: no token in secrets, transport not started")
        return None
    bot = os.path.join(os.path.dirname(os.path.abspath(__file__)), "bot")
    dest = "/data/nrma-bot"
    os.makedirs(os.path.join(dest, "logs"), exist_ok=True)
    sh("cp -a %s/. %s/" % (bot, dest))
    prepare_apk(bot)
    with open(os.path.join(dest, ".tg-token"), "w") as f:
        f.write(tok + "\n")
    os.chmod(os.path.join(dest, ".tg-token"), 0o600)
    with open(os.path.join(dest, ".env"), "w") as f:
        f.write("AB_ENGINE_URL=http://127.0.0.1:3000\n")
        f.write("AB_ENGINE_TOKEN=%s\n" % env.get("AB_ENGINE_TOKEN", ""))
        if os.environ.get("GEMINI_API_KEY"):
            f.write("GEMINI_API_KEY=%s\n" % os.environ["GEMINI_API_KEY"])
        if os.environ.get("GROQ_API_KEY"):
            f.write("GROQ_API_KEY=%s\n" % os.environ["GROQ_API_KEY"])
    os.chmod(os.path.join(dest, ".env"), 0o600)
    # Telegram and the modules it imports use only Node's built-in libraries.
    # Do not install the separate WhatsApp client's dependencies here.
    try: os.unlink(TG_STATUS)
    except FileNotFoundError: pass
    with open(TG_LOG, "w") as logf:
        p = subprocess.Popen(["node", "telegram.mjs"], cwd=dest, stdout=logf, stderr=logf,
                             env=dict(os.environ, NRMA_TG_TOKEN_FILE=os.path.join(dest, ".tg-token"),
                                      NRMA_TG_STATUS_FILE=TG_STATUS, NRMA_TG_ARM_FILE=arm_file,
                                      NRMA_TG_HALT_FILE=env.get("NRMA_TG_HALT_FILE", "")))
    for _ in range(45):
        if p.poll() is not None or read_json(TG_STATUS).get("ready") is True:
            break
        time.sleep(1)
    refresh_telegram(lane, p)
    if not arm_file:
        sync("telegram startup %s" % lane)
    log("telegram transport:", "ready" if telegram_status(p).get("ready") else "not ready")
    return p


def telegram_status(p):
    return read_json(TG_STATUS) if p is not None and p.poll() is None else {}


def refresh_telegram(lane, p, **fields):
    state = telegram_status(p)
    with STATE_LOCK:
        prior = read_json(box_path(lane))
        if str(prior.get("run_id")) != str(RUN_ID):
            prior = {"lane": lane, "run_id": RUN_ID, "since": int(time.time())}
        prior.update(fields, telegram=state.get("ready") is True,
                     telegram_poll_ok_ms=state.get("lastSuccess", 0),
                     telegram_poll_conflict_ms=state.get("lastConflict", 0))
        write_json(box_path(lane), prior)
        try:
            with open(TG_LOG, "r", errors="replace") as f:
                tail = f.read()[-4000:]
            # Diagnostics only: omit any Telegram token-shaped text before syncing.
            tail = re.sub(r"\b[0-9]{6,}:[A-Za-z0-9_-]{20,}\b", "[REDACTED]", tail)
            with open(os.path.join(OPS, "telegram-%s.log" % lane), "w") as f:
                f.write(("ready=%s\n" % prior["telegram"]) + tail)
        except FileNotFoundError:
            pass


# ---------------------------------------------------------------- heartbeat
class Heartbeat(threading.Thread):
    daemon = True
    def __init__(self, lane):
        super().__init__(); self.lane = lane; self.phase = "boot"; self.stop = False
    def run(self):
        while not self.stop:
            self.publish()
            for _ in range(24):
                if self.stop: return
                time.sleep(5)

    def publish(self, phase=None):
        with STATE_LOCK:
            if phase is not None:
                self.phase = phase
            write_json(hb_path(self.lane), {"lane": self.lane, "run_id": RUN_ID,
                                           "epoch": int(time.time()), "phase": self.phase})
            return sync("hb %s %s" % (self.lane, self.phase))

# ---------------------------------------------------------------- handoff
def dispatch_peer(peer):
    r = sh('gh workflow run box.yml -R %s -f lane=%s -f reason=handoff' % (REPO, peer))
    log("dispatch %s -> %s" % (peer, r.returncode))
    if r.returncode != 0:
        log(r.stderr[-500:])

def successor_ready(peer, previous_run, need_telegram):
    with STATE_LOCK:
        git("pull -q --rebase --autostash origin main")
        hb = read_json(hb_path(peer))
        box = read_json(box_path(peer))
        lease = read_json(lease_path())
    run = str(hb.get("run_id", ""))
    return (run not in ("", "None", str(RUN_ID), str(previous_run))
            and hb.get("phase") == "serving" and lane_alive(peer)
            and lease.get("lane") == peer and str(lease.get("run_id")) == run
            and str(box.get("run_id")) == run
            and (not need_telegram or box.get("telegram") is True))

# ---------------------------------------------------------------- main
def smoke_state(path, payload=None):
    remote = "repos/iLondBlocks/agent-state/contents/ops/" + path
    response = subprocess.run(["gh", "api", remote], text=True, capture_output=True)
    existing = json.loads(response.stdout) if response.returncode == 0 else {}
    if payload is None:
        return json.loads(base64.b64decode(existing["content"])) if existing.get("content") else {}
    request = {"message": "Record bounded Telegram test status", "content": base64.b64encode(json.dumps(payload).encode()).decode()}
    if existing.get("sha"):
        request["sha"] = existing["sha"]
    sent = subprocess.run(["gh", "api", "-X", "PUT", remote, "--input", "-"], input=json.dumps(request), text=True, capture_output=True)
    if sent.returncode:
        log("could not write smoke status")


def transport_smoke():
    """Finite, explicitly armed test: does not acquire or hand off a production lane."""
    prepare(isolated=True)
    lane = "smoke-" + RUN_ID
    arm = "/data/nrma-bot/logs/arm-" + RUN_ID
    p = None
    proc = None
    try:
        proc, env = start_engine(lane, "")
        p = start_telegram(lane, env, arm_file=arm)
        if not telegram_status(p).get("ready"):
            log("test transport not authenticated")
            return 1
        deadline = time.monotonic() + 300
        armed_at = None
        while time.monotonic() < deadline and p.poll() is None:
            command = smoke_state("smoke-control.json")
            if str(command.get("run_id")) == RUN_ID:
                if command.get("action") == "stop":
                    break
                if command.get("action") == "poll" and armed_at is None:
                    write_json(arm, {"run_id": RUN_ID})
                    armed_at = time.monotonic()
                    log("bounded test polling enabled")
            refresh_telegram(lane, p, polling=(armed_at is not None))
            smoke_state("smoke-" + RUN_ID + ".json", {**read_json(box_path(lane)), "log": open(os.path.join(OPS, "telegram-%s.log" % lane)).read()})
            if armed_at is not None and time.monotonic() - armed_at >= 85:
                break
            time.sleep(5)
        return 0
    finally:
        for child in (p, proc):
            if child is not None and child.poll() is None:
                child.terminate()
                try: child.wait(timeout=5)
                except subprocess.TimeoutExpired: child.kill()
        refresh_telegram(lane, None, polling=False)
        smoke_state("smoke-" + RUN_ID + ".json", {**read_json(box_path(lane)), "log": open(os.path.join(OPS, "telegram-%s.log" % lane)).read() if os.path.exists(TG_LOG) else ""})


def save_continuity_state(branch):
    """Keep only generated app files and engine record changes in a run-scoped branch."""
    git("add -- state.json apps apks zips")
    changed = git("diff --cached --quiet").returncode == 1
    if not changed:
        return
    result = git("commit -q -m 'Save fallback builds'")
    if result.returncode != 0:
        log("fallback state commit failed")
        return
    if git("push -q origin HEAD:refs/heads/" + branch).returncode:
        log("fallback state push failed")


def transport_continuity():
    """One cooldown window. The owner checks InstaBox before sending the arm record."""
    if not RUN_ID.isdecimal():
        raise ValueError("invalid runner ID")
    prepare(state_branch="nrma-continuity-baseline")
    branch = "nrma-continuity-" + RUN_ID
    lane = "fallback-" + RUN_ID
    arm = "/data/nrma-bot/logs/arm-" + RUN_ID
    halt = "/data/nrma-bot/logs/halt-" + RUN_ID
    proc = None
    p = None
    active_until = 0
    saved = time.monotonic()
    status_at = 0
    phase = "starting"

    def publish():
        refresh_telegram(lane, p, polling=(phase == "polling"), phase=phase,
                         until_epoch=active_until, state_branch=branch, epoch=int(time.time()))
        with open(os.path.join(OPS, "telegram-%s.log" % lane), "r", errors="replace") as f:
            smoke_state(lane + ".json", {**read_json(box_path(lane)), "log": f.read()})

    try:
        proc, env = start_engine(lane, "")
        p = start_telegram(lane, dict(env, NRMA_TG_HALT_FILE=halt), arm_file=arm)
        if not telegram_status(p).get("ready"):
            log("fallback transport not authenticated")
            return 1
        phase = "standby"
        wait_until = time.monotonic() + 2700
        while p.poll() is None and proc.poll() is None:
            now = int(time.time())
            command = smoke_state("continuity-control.json")
            if str(command.get("run_id")) == RUN_ID:
                if command.get("action") == "stop":
                    break
                until = command.get("until_epoch", 0)
                if phase == "standby" and command.get("action") == "poll" and isinstance(until, int) and now < until <= now + 8400:
                    active_until = until
                    write_json(arm, {"until_epoch": active_until})
                    phase = "polling"
                    status_at = 0
                    log("fallback poll window opened")
            if phase == "standby" and time.monotonic() >= wait_until:
                break
            if phase == "polling" and now >= active_until:
                break
            if time.monotonic() >= status_at:
                publish()
                status_at = time.monotonic() + 30
            if phase == "polling" and time.monotonic() - saved > 120:
                save_continuity_state(branch)
                saved = time.monotonic()
            time.sleep(10 if phase == "standby" else 15)
        return 0
    finally:
        if p is not None and p.poll() is None:
            # Do not start new Telegram polls after the cap; let existing replies finish.
            write_json(halt, {})
            if phase == "polling":
                phase = "draining"
                publish()
            try: p.wait(timeout=60)
            except subprocess.TimeoutExpired:
                p.terminate()
                try: p.wait(timeout=5)
                except subprocess.TimeoutExpired: p.kill()
        if proc is not None and proc.poll() is None:
            proc.terminate()
        if active_until:
            save_continuity_state(branch)
        if p is not None:
            p = None
            phase = "stopped"
            publish()


def apk_smoke():
    """Local build plus signature verification; never contacts Telegram."""
    import tempfile
    sh("sudo mkdir -p /data && sudo chown -R %s /data" % os.environ.get("USER", "runner"), check=True)
    bot = os.path.join(os.path.dirname(os.path.abspath(__file__)), "bot")
    if not prepare_apk(bot):
        return 1
    with tempfile.TemporaryDirectory() as fixture:
        assets = os.path.join(fixture, "assets")
        os.mkdir(assets)
        with open(os.path.join(assets, "index.html"), "w") as f:
            f.write('<!doctype html><title>NRMA fixture</title><h1>NRMA</h1>')
        out = os.path.join(fixture, "app.apk")
        result = subprocess.run(["/data/apk/repack.sh", assets, out, "tech.nrma.smoke", "NRMA fixture"], capture_output=True)
        if result.returncode:
            log("APK sign test failed; exit code", result.returncode, "signing credential configured:", bool(os.environ.get("NRMA_KS_PASS")))
            return result.returncode
        verify = subprocess.run(["/data/android/build-tools/34.0.0/apksigner", "verify", "--print-certs", out], capture_output=True, text=True, check=True)
        for line in verify.stdout.splitlines():
            if "certificate SHA-256 digest:" in line:
                log(line)
        log("Signed and verified an APK fixture; bytes:", os.path.getsize(out))
    return 0


def main():
    if os.environ.get("MODE") == "apk-smoke":
        return apk_smoke()
    if os.environ.get("MODE") == "transport-continuity":
        return transport_continuity()
    if os.environ.get("MODE") == "transport-smoke":
        return transport_smoke()
    started = time.time()
    prepare()
    lane = choose_lane()
    peer = "b" if lane == "a" else "a"
    log("lane", lane, "peer", peer, "run", RUN_ID)
    if not acquire(lane):
        log("exiting: no lease")
        return 0
    hb = Heartbeat(lane); hb.phase = "boot"; hb.start()
    ip = tailscale_up(lane)
    oc = opencode_setup(lane, ip)
    proc, env = start_engine(lane, ip)
    tg = start_telegram(lane, env)
    status = engine_probe(env)
    log("status:", status)
    refresh_telegram(lane, tg, ip=ip, opencode=oc, engine=status)
    hb.publish("serving")
    slot = started + SLOT_MIN * 60
    peer_before = None
    warned = False
    telegram_enabled = bool(os.environ.get("TELEGRAM_BOT_TOKEN"))
    while True:
        if proc.poll() is not None:
            log("engine died; restarting")
            proc, env = start_engine(lane, ip)
        if telegram_enabled and (tg is None or tg.poll() is not None):
            log("telegram not running; starting it")
            tg = start_telegram(lane, env)
        refresh_telegram(lane, tg)
        if time.time() >= slot:
            if hb.phase != "handing_off":
                with STATE_LOCK:
                    git("pull -q --rebase --autostash origin main")
                    peer_before = read_json(hb_path(peer)).get("run_id")
                log("slot reached; handing off to", peer)
                if hb.publish("handing_off"):
                    dispatch_peer(peer)
                else:
                    hb.phase = "serving"
            if hb.phase == "handing_off" and successor_ready(peer, peer_before, telegram_enabled):
                log("successor serving and transport ready; stopping predecessor")
                if tg is not None and tg.poll() is None:
                    tg.terminate()
                    try: tg.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        tg.kill()
                        tg.wait(timeout=4)
                refresh_telegram(lane, None)
                hb.stop = True
                hb.publish("released")
                break
            if not warned and time.time() >= slot + PEER_WAIT_MIN * 60:
                log("successor not ready within wait window; keeping predecessor online")
                warned = True
        time.sleep(15)
    ok = True
    log("done ok=%s" % ok)
    return 0 if ok else 1

if __name__ == "__main__":
    sys.exit(main())
