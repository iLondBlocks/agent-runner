#!/usr/bin/env python3
"""Two-lane box: runs the Lond Studio engine on a GitHub runner, hands off to the peer lane."""
import json, os, shutil, signal, subprocess, sys, threading, time, urllib.request

BASE = "/data/engine"
DATA = os.path.join(BASE, "data")
OPS = os.path.join(DATA, "ops")
STATE_REPO = os.environ["STATE_REPO"]
ENGINE_REPO = os.environ["ENGINE_REPO"]
LANE_IN = (os.environ.get("LANE") or "auto").strip().lower()
MODE = (os.environ.get("MODE") or "serve").strip().lower()
EVENT = os.environ.get("EVENT_NAME", "")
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

def git(*args, check=False):
    return sh("git -C %s -c user.email=box@lond.local -c user.name=box %s" % (DATA, " ".join(args)), check=check)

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

def sync(msg, tries=6):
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
def lease_path(): return os.path.join(OPS, "lease.json")

def lane_alive(lane, now=None):
    now = now or int(time.time())
    hb = read_json(hb_path(lane), {})
    return bool(hb) and (now - int(hb.get("epoch", 0)) < STALE_SEC) and hb.get("phase") in ("boot", "serving", "handing_off")

# ---------------------------------------------------------------- prepare
def prepare():
    sh("sudo mkdir -p /data && sudo chown -R %s /data" % os.environ.get("USER", "runner"), check=True)
    if os.path.isdir(os.path.join(BASE, ".git")):
        git_engine("fetch -q origin main"); git_engine("reset -q --hard origin/main")
    else:
        shutil.rmtree(BASE, ignore_errors=True)
        sh("git clone -q %s %s" % (ENGINE_REPO, BASE), check=True)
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
    # state repo
    if os.path.isdir(os.path.join(DATA, ".git")):
        git("pull -q --rebase --autostash origin main")
    else:
        shutil.rmtree(DATA, ignore_errors=True)
        sh("git clone -q %s %s" % (STATE_REPO, DATA), check=True)
    os.makedirs(OPS, exist_ok=True)
    log("state ready:", sh("du -sh %s | cut -f1" % DATA).stdout.strip())

def git_engine(args):
    return sh("git -C %s -c user.email=box@lond.local -c user.name=box %s" % (BASE, args))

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

# ---------------------------------------------------------------- toolchain
def ensure_toolchain():
    """Android SDK + Gradle + apk shell template, cached between runs."""
    tc = "/home/runner/tc"
    sdk, gradle, ghome = (os.path.join(tc, x) for x in ("android", "gradle", "gradle-home"))
    java_home = os.environ.get("JAVA_HOME", "")
    for path, target in (("/data/android", sdk), ("/data/gradle", gradle), ("gradle-home", ghome)):
        real = "/data/" + os.path.basename(path) if not path.startswith("/") else path
        if not os.path.islink(real) and not os.path.isdir(real):
            os.makedirs(os.path.dirname(real), exist_ok=True)
            sh("sudo ln -sfn %s %s" % (target, real))
    os.makedirs(ghome, exist_ok=True)
    if not os.path.isdir(os.path.join(sdk, "build-tools")):
        cmd = os.path.join(sdk, "cmdline-tools", "latest", "bin", "sdkmanager")
        if not os.path.exists(cmd):
            log("installing android cmdline-tools")
            os.makedirs(sdk, exist_ok=True)
            sh("curl -fsSL -o /tmp/cmdline.zip https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip", check=True)
            sh("rm -rf /tmp/cmdl && mkdir -p /tmp/cmdl && cd /tmp/cmdl && unzip -q /tmp/cmdline.zip && mkdir -p %s/cmdline-tools && rm -rf %s/cmdline-tools/latest && mv cmdline-tools %s/cmdline-tools/latest" % (sdk, sdk, sdk), check=True)
        log("installing platform-tools, platform 34, build-tools 34")
        sh("export ANDROID_HOME=%s ANDROID_SDK_ROOT=%s JAVA_HOME=%s; yes | %s --licenses >/dev/null 2>&1; %s --install 'platform-tools' 'platforms;android-34' 'build-tools;34.0.0' >/tmp/sdk.log 2>&1"
           % (sdk, sdk, java_home, cmd, cmd), check=True)
    gbin = os.path.join(gradle, "gradle-8.7", "bin", "gradle")
    if not os.path.exists(gbin):
        log("installing gradle 8.7")
        sh("mkdir -p %s && curl -fsSL -o /tmp/g.zip https://services.gradle.org/distributions/gradle-8.7-bin.zip && unzip -q -o /tmp/g.zip -d %s" % (gradle, gradle), check=True)
    ks = os.environ.get("KEYSTORE_B64", "").strip()
    if ks:
        import base64 as _b64
        os.makedirs("/data/keystore", exist_ok=True)
        with open("/data/keystore/londstudio.jks", "wb") as f:
            f.write(_b64.b64decode(ks))
        os.chmod("/data/keystore/londstudio.jks", 0o600)
        log("keystore written:", sh("ls -l /data/keystore/londstudio.jks").stdout.strip())
    if not os.path.isdir("/data/apk-shell") and os.path.isdir(os.path.join(BASE, "apk-shell")):
        shutil.copytree(os.path.join(BASE, "apk-shell"), "/data/apk-shell")
    have_bt = os.path.isdir(os.path.join(sdk, "build-tools"))
    have_plat = os.path.isdir(os.path.join(sdk, "platforms"))
    log("toolchain ready: build-tools=%s platforms=%s gradle=%s java=%s" % (have_bt, have_plat, os.path.exists(gbin), java_home))
    if not (have_bt and have_plat):
        log("sdk incomplete; sdkmanager log tail:"); log(sh("tail -20 /tmp/sdk.log").stdout)
    return {"AB_ANDROID_SDK": "/data/android", "AB_GRADLE_BIN": "/data/gradle/gradle-8.7/bin/gradle",
            "AB_GRADLE_HOME": "/data/gradle-home", "AB_SHELL_DIR": "/data/apk-shell",
            "AB_JAVA_HOME": java_home}

def smoke_apk():
    """Build the shell template exactly the way the engine does."""
    work = "/tmp/apk-smoke"
    shutil.rmtree(work, ignore_errors=True)
    shutil.copytree("/data/apk-shell", work)
    with open(os.path.join(work, "local.properties"), "w") as f:
        f.write("sdk.dir=/data/android\n")
    env = os.environ.copy()
    env.update({"JAVA_HOME": os.environ.get("JAVA_HOME", ""), "ANDROID_HOME": "/data/android",
                "ANDROID_SDK_ROOT": "/data/android", "GRADLE_USER_HOME": "/data/gradle-home"})
    r = subprocess.run("/data/gradle/gradle-8.7/bin/gradle assembleDebug --no-daemon --console=plain -q",
                       shell=True, cwd=work, env=env, capture_output=True, text=True)
    apk = sh("find %s -name '*.apk' | head -3" % work).stdout.strip()
    log("apk smoke rc=%s apk=%s" % (r.returncode, apk))
    if r.returncode != 0:
        log(r.stdout[-1500:]); log(r.stderr[-1500:])
    return r.returncode == 0 and bool(apk)

def maybe_squash(limit=500):
    """Keep the state repo's history small: squash to one commit once it gets long.
    Only called when no other lane is alive, so no live commit can be lost."""
    n = sh("git -C %s rev-list --count HEAD" % DATA).stdout.strip()
    try: n = int(n)
    except Exception: return
    if n < limit: return
    log("compacting state history (%d commits)" % n)
    r = sh("cd %s && git checkout -q --orphan squash-tmp && git add -A && "
           "git -c user.email=box@lond.local -c user.name=box commit -q -m 'state compacted (%d commits)' && "
           "git branch -M squash-tmp main && git push -q -f origin main" % (DATA, n))
    log("squash rc=%s" % r.returncode)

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
    env.update(TC)
    env["AB_BASE"] = BASE; env["AB_DATA"] = DATA; env["AB_BRAND"] = "/data/brand.json"
    env["CREDENTIALS_DIRECTORY"] = os.path.join(BASE, "keys")
    env["AB_GEMINI_KEY_FILE"] = os.path.join(BASE, "keys", "gemini-key")
    if ip: env["AB_PUBLIC_APPS_URL"] = "http://%s:8080" % ip
    logf = open("/data/engine/logs/engine.log", "a")
    p = subprocess.Popen("node src/server.js", shell=True, cwd=BASE, env=env,
                         stdout=logf, stderr=logf, start_new_session=True)
    for _ in range(60):
        time.sleep(2)
        r = sh("curl -s -m 3 -o /dev/null -w '%%{http_code}' http://127.0.0.1:3000/v1/status -H 'x-engine-token: %s'"
               % env.get("AB_ENGINE_TOKEN", ""))
        if r.stdout.strip() in ("200", "401", "403"):
            log("engine is answering on :3000 (", r.stdout.strip(), ")")
            return p, env
        if p.poll() is not None:
            log("engine exited early:", open("/data/engine/logs/engine.log").read()[-1500:])
            raise SystemExit(3)
    log("engine did not answer in 120s")
    return p, env

def engine_probe(env):
    tok = env.get("AB_ENGINE_TOKEN", "")
    r = sh("curl -s -m 5 http://127.0.0.1:3000/v1/status -H 'x-engine-token: %s'" % tok)
    return r.stdout.strip()[:300]

# ---------------------------------------------------------------- heartbeat
class Heartbeat(threading.Thread):
    daemon = True
    def __init__(self, lane):
        super().__init__(); self.lane = lane; self.phase = "boot"; self.stop = False
    def run(self):
        while not self.stop:
            write_json(hb_path(self.lane), {"lane": self.lane, "run_id": RUN_ID,
                                           "epoch": int(time.time()), "phase": self.phase})
            sync("hb %s %s" % (self.lane, self.phase))
            for _ in range(24):
                if self.stop: return
                time.sleep(5)

# ---------------------------------------------------------------- handoff
def dispatch_peer(peer):
    r = sh('gh workflow run box.yml -R %s -f lane=%s -f reason=handoff' % (REPO, peer))
    log("dispatch %s -> %s" % (peer, r.returncode))
    if r.returncode != 0:
        log(r.stderr[-500:])

def wait_peer_serving(peer, minutes):
    deadline = time.time() + minutes * 60
    while time.time() < deadline:
        time.sleep(20)
        git("pull -q --rebase --autostash origin main")
        hb = read_json(hb_path(peer), {})
        if hb.get("phase") == "serving":
            log("peer %s is serving (run %s)" % (peer, hb.get("run_id")))
            return True
    log("peer did not report serving in %d min" % minutes)
    return False

# ---------------------------------------------------------------- main
def main():
    started = time.time()
    prepare()
    global TC
    TC = ensure_toolchain()
    if MODE == "toolchain":
        ok = smoke_apk()
        log("toolchain mode done ok=%s" % ok)
        return 0 if ok else 4
    if LANE_IN == "auto" and EVENT == "schedule" and any(lane_alive(l) for l in ("a", "b")):
        log("watchdog: a lane is alive, nothing to do")
        return 0
    lane = choose_lane()
    peer = "b" if lane == "a" else "a"
    log("lane", lane, "peer", peer, "run", RUN_ID)
    if not acquire(lane):
        log("exiting: no lease")
        return 0
    if not lane_alive(peer):
        maybe_squash()
    hb = Heartbeat(lane); hb.phase = "boot"; hb.start()
    ip = tailscale_up(lane)
    oc = opencode_setup(lane, ip)
    proc, env = start_engine(lane, ip)
    status = engine_probe(env)
    log("status:", status)
    hb.phase = "serving"
    write_json(os.path.join(OPS, "box-%s.json" % lane),
               {"lane": lane, "run_id": RUN_ID, "ip": ip, "opencode": oc,
                "engine": status, "since": int(time.time())})
    sync("serving %s" % lane)
    # hold until the slot, then hand off
    slot = started + SLOT_MIN * 60
    while time.time() < slot:
        time.sleep(30)
        if proc.poll() is not None:
            log("engine died; restarting")
            proc, env = start_engine(lane, ip)
            hb.phase = "serving"
    log("slot reached; handing off to", peer)
    hb.phase = "handing_off"
    sync("handing off %s -> %s" % (lane, peer))
    dispatch_peer(peer)
    ok = wait_peer_serving(peer, PEER_WAIT_MIN)
    hb.phase = "released" if ok else "serving"
    sync("handoff %s done ok=%s" % (lane, ok))
    hb.stop = True
    log("done ok=%s" % ok)
    return 0 if ok else 1

if __name__ == "__main__":
    sys.exit(main())
