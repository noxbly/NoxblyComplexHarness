#!/usr/bin/env python3
"""
코드 어시스턴트 ② 고치기의 Node 프로젝트 빌드 확인 (2027-01-01) — assist-edit.py 가 불러 씀.

  root = node_root(base)            # 가장 얕은 package.json 폴더 (node_modules 안은 제외)
  build_node(base, res, mode, tests, timeout, log, state)

확인 순서(프로젝트에 있는 것):
  1. 의존성 — node_modules 가 없거나 package.json·lock 이 바뀌었을 때만:
     package-lock.json·npm-shrinkwrap.json 이 있으면 `npm ci`, 아니면 `npm install` — 둘 다 --ignore-scripts
     (설치 중 패키지의 postinstall 등이 돌지 않게. 컨테이너는 이 단계만 네트워크 허용)
  2. package.json scripts.build 가 있으면 `npm run build`
     없고 tsconfig.json + typescript 가 설치돼 있으면 `tsc --noEmit -p .`
     둘 다 없으면 고친 .js·.mjs·.cjs 파일을 `node --check` (문법만)
  3. (--tests) scripts.test 가 있고 기본 자리표시("no test specified")가 아니면 `npm test` (CI=1)
결과 res: ok·tool('npm')·root·check(쓴 확인 명령)·errors[{file,line,col,msg}]·tests{run,failures,errors,skipped}·reason·hint·failure
build 스크립트는 프로젝트 코드를 실행하므로 Java 와 같이 컨테이너, 또는 이 PC 빌드는 '신뢰하는 프로젝트' 확인 뒤에만(웹이 확인).
"""
import hashlib
import json
import os
import re
import shutil

IMAGE_NODE = os.environ.get("HARNESS_NODE_IMAGE", "node:22-bookworm-slim")
SKIP = {"node_modules", ".git", ".next", "dist", "build", "out", "coverage"}


def node_status():
    node, npm = shutil.which("node"), shutil.which("npm")
    return {"node": node, "npm": npm}


def node_root(base):
    best = None
    for dirpath, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if d not in SKIP]
        if "package.json" in files:
            depth = os.path.relpath(dirpath, base).count(os.sep)
            if best is None or depth < best[1]:
                best = (dirpath, depth)
    return best[0] if best else None


def read_pkg(root):
    try:
        with open(os.path.join(root, "package.json"), encoding="utf-8-sig") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def deps_key(root):
    h = hashlib.sha1()
    for n in ("package.json", "package-lock.json", "npm-shrinkwrap.json"):
        try:
            with open(os.path.join(root, n), "rb") as f:
                h.update(f.read())
        except OSError:
            pass
    return h.hexdigest()


# ── 오류 읽기 ───────────────────────────────────────────────────────────
EXT = r"(?:tsx?|jsx?|mjs|cjs|mts|cts|vue|svelte)"
TSC_PAREN = re.compile(r"^\s*(?:\./)?([^\s:(][^:(]*?\." + EXT + r")\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.*)$", re.M)
TSC_DASH = re.compile(r"^\s*(?:\./)?([^\s:][^:]*?\." + EXT + r"):(\d+):(\d+)\s+-\s+error\s+(TS\d+):\s*(.*)$", re.M)
# Next.js "./src/app/page.tsx:12:4\nType error: …" · esbuild/vite "    src/x.ts:12:4:" 앞 줄 "✘ [ERROR] …" · webpack "ERROR in ./src/x.js 12:4"
LOC_NEXT = re.compile(r"^\.?/?([\w@.\-/\[\]()]+\." + EXT + r"):(\d+):(\d+)\s*\r?\n\s*((?:Type error|Error|SyntaxError)[^\n]*)", re.M)
LOC_ESBUILD = re.compile(r"✘ \[ERROR\]\s*([^\n]+)\r?\n(?:\s*\r?\n)?\s+([\w@.\-/\[\]()]+\." + EXT + r"):(\d+):(\d+):", re.M)
LOC_WEBPACK = re.compile(r"^ERROR in \.?/?([\w@.\-/\[\]()]+\." + EXT + r")\s+(\d+):(\d+)(?:-\d+)?\s*\r?\n([^\n]+)", re.M)
NODE_CHECK = re.compile(r"^(.+?\.(?:m?js|cjs)):(\d+)\r?\n(?:[^\n]*\r?\n){0,8}?((?:SyntaxError|ReferenceError|TypeError)[^\n]*)", re.M)
JEST = re.compile(r"^Tests:\s+(?:(\d+) failed, )?(?:(\d+) skipped, )?(?:(\d+) passed, )?(\d+) total", re.M)
VITEST = re.compile(r"^\s*Tests\s+(?:(\d+) failed \| )?(?:(\d+) passed)?(?: \| (\d+) skipped)?\s*\((\d+)\)", re.M)
# node --test 요약: TAP "# pass 1" · Node 20+ 기본 출력 "ℹ pass 1"
NODE_TEST = re.compile(r"^(?:#|ℹ) (tests|pass|fail|skipped) (\d+)\s*$", re.M)


def rel_to(path, root_abs, root_rel):
    f = path.replace("\\", "/")
    ra = root_abs.replace("\\", "/").rstrip("/") + "/"
    if f.lower().startswith(ra.lower()):
        f = f[len(ra):]
    elif f.startswith("/w/"):
        f = f[3:]
    f = re.sub(r"^\./", "", f)
    return (root_rel + "/" + f) if root_rel else f


def parse_errors(text, root_abs, root_rel):
    errs, seen = [], set()

    def add(f, line, col, msg):
        f = rel_to(f, root_abs, root_rel)
        key = (f, int(line), int(col), msg[:80])
        if key in seen or len(errs) >= 300:
            return
        seen.add(key)
        errs.append({"file": f, "line": int(line), "col": int(col), "msg": msg.strip()[:400]})

    for m in TSC_PAREN.finditer(text):
        add(m.group(1), m.group(2), m.group(3), f"{m.group(4)}: {m.group(5)}")
    for m in TSC_DASH.finditer(text):
        add(m.group(1), m.group(2), m.group(3), f"{m.group(4)}: {m.group(5)}")
    for m in LOC_NEXT.finditer(text):
        add(m.group(1), m.group(2), m.group(3), m.group(4))
    for m in LOC_ESBUILD.finditer(text):
        add(m.group(2), m.group(3), m.group(4), m.group(1))
    for m in LOC_WEBPACK.finditer(text):
        add(m.group(1), m.group(2), m.group(3), m.group(4))
    for m in NODE_CHECK.finditer(text):
        add(m.group(1), m.group(2), 0, m.group(3))
    return errs


def parse_tests(text):
    m = None
    for m in JEST.finditer(text):
        pass
    if m:
        fail, skip, ok, total = (int(x or 0) for x in m.groups())
        return {"run": total, "failures": fail, "errors": 0, "skipped": skip}
    for m in VITEST.finditer(text):
        pass
    if m:
        fail, ok, skip, total = (int(x or 0) for x in m.groups())
        return {"run": total, "failures": fail, "errors": 0, "skipped": skip}
    d = {k: int(v) for k, v in NODE_TEST.findall(text)}
    if "tests" in d:
        return {"run": d["tests"], "failures": d.get("fail", 0), "errors": 0, "skipped": d.get("skipped", 0)}
    return None


def tail(text, n=25):
    lines = [x for x in text.replace("\r\n", "\n").split("\n") if x.strip()]
    return "\n".join(lines[-n:])[-2000:]


# ── 빌드 ────────────────────────────────────────────────────────────────
def build_node(B, base, res, mode, tests, timeout, log, state, check_files=()):
    """B: migrate-build 모듈(run_cmd·container_cli). state: 실행 내내 유지 — 설치한 의존성 지문 등"""
    res.update(ok=False, exitCode=None, errors=[], tests=None, failedTests=[], hint=None, reason=None, failure=None, phase="prepare", tool="npm")
    root = node_root(base)
    if not root:
        res["reason"] = "package.json 을 찾지 못했습니다."
        return res
    rel = os.path.relpath(root, base).replace("\\", "/")
    res["root"] = "" if rel == "." else rel
    pkg = read_pkg(root)
    if pkg is None:
        res["reason"] = "package.json 을 읽지 못했습니다(JSON 오류)."
        return res
    scripts = pkg.get("scripts") or {}
    root_abs = os.path.abspath(root)
    lock = any(os.path.exists(os.path.join(root, n)) for n in ("package-lock.json", "npm-shrinkwrap.json"))
    has_deps = bool(pkg.get("dependencies") or pkg.get("devDependencies"))
    install = ["npm", "ci" if lock else "install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"]
    env = None
    if mode == "local":
        st = node_status()
        if not st["node"] or not st["npm"]:
            res["reason"] = "이 PC 에서 Node.js(node·npm)를 찾지 못했습니다."
            return res
        env = {**os.environ, "CI": "1", "NO_COLOR": "1", "FORCE_COLOR": "0", "NEXT_TELEMETRY_DISABLED": "1", "npm_config_update_notifier": "false"}
        npm = st["npm"]

        def run(cmd, net=True):
            if cmd[0] == "npm":
                cmd = [npm] + cmd[1:]
            return B.run_cmd(cmd, root, env, timeout, log)
    else:
        cli = B.container_cli()
        cache = os.path.join(os.environ.get("VIZ_DATA_DIR") or os.path.dirname(os.path.abspath(__file__)), "migrations", ".cache", "npm")
        os.makedirs(cache, exist_ok=True)
        basecmd = [cli, "run", "--rm", "--memory", "2g", "--cpus", "2", "--pids-limit", "512", "--cap-drop", "ALL",
                   "--security-opt", "no-new-privileges", "-e", "CI=1", "-e", "NO_COLOR=1", "-e", "NEXT_TELEMETRY_DISABLED=1",
                   "-v", f"{root_abs}:/w", "-v", f"{cache}:/root/.npm", "-w", "/w"]

        def run(cmd, net=False):
            return B.run_cmd(basecmd + ([] if net else ["--network", "none"]) + [IMAGE_NODE] + cmd, None, None, timeout, log)

    # 1. 의존성(바뀌었을 때만)
    key = deps_key(root)
    if has_deps and (state.get("deps") != key or not os.path.isdir(os.path.join(root, "node_modules"))):
        res["phase"] = "deps"
        code, text = run(install, net=True)
        if code != 0:
            res.update(exitCode=code, reason="의존성 설치(npm {cmd})에서 실패했습니다.".replace("{cmd}", install[1]),
                       hint="네트워크·레지스트리 설정이나 lock 파일을 확인하세요." if code is not None else None, failure=tail(text, 15))
            return res
        state["deps"] = deps_key(root)   # 설치가 package-lock.json 을 새로 만들면 지문이 바뀌므로 설치 뒤 값으로
    # 2. 확인 명령
    res["phase"] = "build"
    if "build" in scripts:
        res["check"] = "npm run build"
        code, text = run(["npm", "run", "build", "--silent"])
    elif os.path.exists(os.path.join(root, "tsconfig.json")) and os.path.exists(os.path.join(root, "node_modules", "typescript", "bin", "tsc")):
        res["check"] = "tsc --noEmit"
        code, text = run(["node", "node_modules/typescript/bin/tsc", "--noEmit", "-p", ".", "--pretty", "false"])
    else:
        files = [f for f in check_files if re.search(r"\.(m?js|cjs)$", f)]
        res["check"] = "node --check"
        if not files:
            res.update(ok=True, exitCode=0, reason=None)
            res["note"] = "build 스크립트·TypeScript 설정이 없고 고친 JS 파일도 없어 확인할 것이 없습니다."
            return res
        code, text = 0, ""
        for f in files:
            p = os.path.relpath(os.path.join(base, f), root).replace("\\", "/")
            c, t = run(["node", "--check", p])
            text += t
            if c != 0:
                code = c
    errs = parse_errors(text, root_abs, res["root"])
    ok = code == 0
    if code is None:
        res.update(exitCode=None, reason=f"제한 시간({timeout}초)을 넘겨 중단했습니다.")
        return res
    if not ok and not errs:
        # 위치를 읽지 못한 실패 — 다시 고치게 할 때 출력 끝부분을 그대로 넘김
        errs = [{"file": "(빌드 출력)", "line": 0, "col": 0, "msg": tail(text, 20)}]
    res.update(ok=ok, exitCode=code, errors=[] if ok else errs, failure=None if ok else tail(text, 15))
    # 3. 테스트
    if ok and tests:
        t = scripts.get("test", "")
        if not t or "no test specified" in t:
            res["note"] = "package.json 에 test 스크립트가 없어 테스트는 건너뜀."
        else:
            res["phase"] = "tests"
            tc, tt = run(["npm", "test", "--silent"])
            res["tests"] = parse_tests(tt) or {"run": 0, "failures": 0 if tc == 0 else 1, "errors": 0, "skipped": 0}
            if tc != 0:
                res.update(ok=False, exitCode=tc, failure=tail(tt, 15))
                if res["tests"]["failures"] == 0:
                    res["tests"]["failures"] = 1
    return res
