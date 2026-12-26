#!/usr/bin/env python3
"""Local-model ladder for NRMA: does a bigger local model produce a gate-passing app spec?

Runs on a GitHub runner. Pulls each model, asks it for the same archetype spec the
live lane asks for, validates it, renders it, and runs the same browser gate that
production uses. Deletes each model before the next one so the disk is not left full.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

KIT = os.environ.get("KIT_DIR", "agent-engine/vendor/nrma-ui")
OLLAMA = "http://127.0.0.1:11434"
IDEAS = [
    "تطبيق لمصاريفي الشهرية",
    "تطبيق لمواعيد طبيب الأسنان",
    "تطبيق لتدوين ملاحظاتي اليومية",
]
MODELS = [m.strip() for m in os.environ.get("BENCH_MODELS", "qwen3:8b,qwen2.5-coder:14b").split(",") if m.strip()]


def sh(cmd, timeout=3600):
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
    return r.returncode, (r.stdout or "") + (r.stderr or "")


def mem_available_mb():
    try:
        for line in open("/proc/meminfo"):
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) // 1024
    except Exception:
        pass
    return -1


def disk_free_gb():
    st = os.statvfs("/")
    return round(st.f_bavail * st.f_frsize / 1e9, 1)


def ollama_up():
    for _ in range(30):
        try:
            urllib.request.urlopen(OLLAMA + "/api/tags", timeout=3).read()
            return True
        except Exception:
            time.sleep(1)
    return False


def chat(model, system, user):
    body = json.dumps({
        "model": model,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "stream": False,
        "format": "json",
        "options": {"temperature": 0.2, "num_predict": 4000},
    }).encode()
    req = urllib.request.Request(OLLAMA + "/api/chat", data=body, headers={"content-type": "application/json"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=1800) as r:
        j = json.loads(r.read().decode())
    wall = time.time() - t0
    gen = j.get("eval_count", 0) / max(j.get("eval_duration", 1) / 1e9, 1e-9)
    return j.get("message", {}).get("content", ""), wall, gen, j.get("eval_count", 0)


def parse_spec(raw):
    t = (raw or "").strip()
    if t.startswith("```"):
        t = t.split("\n", 1)[1] if "\n" in t else t
        t = t.rsplit("```", 1)[0]
    a, b = t.find("{"), t.rfind("}")
    if a == -1 or b <= a:
        return None
    try:
        return json.loads(t[a:b + 1])
    except Exception:
        return None


def gate_check(spec):
    path = "/tmp/spec-check.json"
    with open(path, "w") as f:
        json.dump(spec, f)
    code, out = sh("KIT_DIR=%s CHROME_BIN=%s node bench/gate.mjs %s" % (
        KIT, os.environ.get("CHROME_BIN", "/usr/bin/google-chrome"), path), timeout=300)
    try:
        return json.loads(out.strip().splitlines()[-1])
    except Exception:
        return {"valid": False, "errors": ["gate-script-failed"], "gateOk": False, "raw": out[-400:]}


def main():
    system = open(os.path.join(KIT, "prompt", "archetype-spec.md"), encoding="utf-8").read()
    if not ollama_up():
        print("ollama is not answering", flush=True)
        return 2
    results = {"host": {"cores": os.cpu_count(), "mem_total_mb": mem_available_mb(), "disk_free_gb": disk_free_gb()},
               "ladder": []}

    for model in MODELS:
        entry = {"model": model, "mem_before_mb": mem_available_mb(), "disk_before_gb": disk_free_gb()}
        print("[ladder] pulling %s" % model, flush=True)
        code, out = sh("ollama pull %s" % model, timeout=3600)
        if code != 0:
            entry["skipped"] = "pull failed: " + out.strip().splitlines()[-1][:200] if out.strip() else "pull failed"
            results["ladder"].append(entry)
            continue
        _, listing = sh("ollama list")
        for line in listing.splitlines():
            if line.startswith(model.split(":")[0]):
                entry["size"] = " ".join(line.split()[2:4])
        entry["mem_after_load_mb"] = mem_available_mb()
        entry["ideas"] = []
        for idea in IDEAS:
            row = {"idea": idea}
            try:
                text, wall, gen, toks = chat(model, system, idea)
                spec = parse_spec(text)
                row.update({"seconds": round(wall, 1), "tokens_per_s": round(gen, 1), "tokens": toks})
                check = gate_check(spec) if spec else {"valid": False, "errors": ["not_json"], "gateOk": False}
                row.update({"valid": check.get("valid"), "errors": check.get("errors"),
                            "gateOk": check.get("gateOk"), "checks": check.get("checks"),
                            "failed": check.get("failedNames")})
                if not check.get("valid"):
                    errs = ", ".join(str(e) for e in (check.get("errors") or [])[:6])
                    text2, wall2, gen2, toks2 = chat(
                        model, system, idea + "\n\nالمواصفة السابقة رُفضت بهذه الأخطاء: " + errs + "\nأعد المواصفة كاملة بصيغة JSON فقط.")
                    spec2 = parse_spec(text2)
                    check2 = gate_check(spec2) if spec2 else {"valid": False, "errors": ["not_json"], "gateOk": False}
                    row.update({"repairs": 1, "seconds": round(wall + wall2, 1),
                                "valid": check2.get("valid"), "errors": check2.get("errors"),
                                "gateOk": check2.get("gateOk"), "checks": check2.get("checks"),
                                "failed": check2.get("failedNames")})
                else:
                    row["repairs"] = 0
            except Exception as e:
                row["error"] = str(e)[:200]
            entry["ideas"].append(row)
            print("[ladder] %s | %s -> %ss valid=%s gate=%s" % (
                model, idea[:24], row.get("seconds"), row.get("valid"), row.get("gateOk")), flush=True)
        sh("ollama rm %s" % model, timeout=300)
        entry["disk_after_gb"] = disk_free_gb()
        results["ladder"].append(entry)

    with open("bench-results.json", "w") as f:
        json.dump(results, f, ensure_ascii=False, indent=1)
    print(json.dumps(results, ensure_ascii=False, indent=1), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
