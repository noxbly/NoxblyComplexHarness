#!/usr/bin/env python3
"""
마이그레이션 빌드 확인 (2026-12-26, 마이그레이션 2단계) — 변환한 프로젝트(또는 원본)를 JDK 21 로 빌드·테스트한다.

빌드는 올린 프로젝트의 코드(Maven 플러그인·확장, Lombok 같은 주석 처리기, 테스트)를 실행한다. 그래서
  · container(기본) : docker·podman 컨테이너 — 1) 의존성 받기(네트워크 있음) 2) 빌드·테스트(--network none, -o)
                       둘 다 2GB·CPU 2·권한 제거·no-new-privileges, 프로젝트 폴더와 Maven 캐시만 연결
  · local            : 이 PC 의 JDK 21·Maven — 전체 관리자가 켜고, 실행마다 "신뢰하는 프로젝트"를 확인한 경우만(웹이 확인)
  · auto             : 컨테이너가 있으면 container, 없으면 거부
설정: .viz-harness.json migrateBuild 또는 HARNESS_MIGRATE_BUILD (auto·container·local)

  python migrate-build.py converted.zip --out builddir [--tests] [--mode container|local] [--timeout 900]
  python migrate-build.py --status          # 방식·JDK 21·Maven·컨테이너 확인(JSON 한 줄)

결과: builddir/build.json { ok, mode, tool, root, phase, exitCode, seconds, errors[{file,line,col,msg}], tests{run,failures,errors,skipped}|null, reason },
      builddir/build.log
"""
import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.environ.get("VIZ_DATA_DIR") or ROOT   # 설치 파일은 데이터 폴더를 따로 둠(harness.py DATA_DIR 과 같음)
CONFIG = os.path.join(DATA_DIR, ".viz-harness.json")
MODES = ("auto", "container", "local")
IMAGE_MAVEN = os.environ.get("HARNESS_MIGRATE_IMAGE", "maven:3.9-eclipse-temurin-21")
IMAGE_JDK = os.environ.get("HARNESS_MIGRATE_JDK_IMAGE", "eclipse-temurin:21-jdk")
MAX_LOG = 5 * 1024 * 1024
MAX_EXTRACT = 2 * 1024 * 1024 * 1024


def configured_mode():
    v = os.environ.get("HARNESS_MIGRATE_BUILD")
    if not v:
        try:
            with open(CONFIG, encoding="utf-8") as f:
                v = json.load(f).get("migrateBuild")
        except (OSError, ValueError):
            v = None
    return v if v in MODES else "auto"


def container_cli():
    names = [os.environ["HARNESS_CONTAINER_CLI"]] if os.environ.get("HARNESS_CONTAINER_CLI") else ["docker", "podman"]
    for n in names:
        p = shutil.which(n)
        if not p:
            continue
        try:
            if subprocess.run([p, "info"], capture_output=True, timeout=20).returncode == 0:
                return p
        except (OSError, subprocess.TimeoutExpired):
            pass
    return None


def java_major(java):
    try:
        r = subprocess.run([java, "-version"], capture_output=True, text=True, timeout=30)
        m = re.search(r'version "(\d+)(?:\.(\d+))?', r.stderr + r.stdout)
        if not m:
            return None
        return int(m.group(2)) if m.group(1) == "1" else int(m.group(1))
    except (OSError, subprocess.TimeoutExpired):
        return None


def find_jdk21():
    """JDK 21 의 JAVA_HOME — HARNESS_JDK21_HOME, JAVA_HOME, PATH 의 java, 흔한 설치 폴더 순"""
    cands = []
    if os.environ.get("HARNESS_JDK21_HOME"):
        cands.append(os.environ["HARNESS_JDK21_HOME"])
    if os.environ.get("JAVA_HOME"):
        cands.append(os.environ["JAVA_HOME"])
    j = shutil.which("java")
    if j:
        cands.append(os.path.dirname(os.path.dirname(os.path.realpath(j))))
    pats = ["C:/Program Files/*/jdk-21*", "C:/Program Files/Java/jdk-21*", "/usr/lib/jvm/*21*", "/Library/Java/JavaVirtualMachines/*21*/Contents/Home", "/opt/homebrew/opt/openjdk@21"]
    for p in pats:
        cands += sorted(glob.glob(p), reverse=True)
    for home in cands:
        exe = os.path.join(home, "bin", "java.exe" if os.name == "nt" else "java")
        if os.path.isfile(exe) and java_major(exe) == 21:
            return home
    return None


def status():
    mode = configured_mode()
    cli = container_cli()
    jdk = find_jdk21()
    mvn = shutil.which("mvn")
    kind = "container" if (mode in ("auto", "container") and cli) else ("local" if mode == "local" else "none")
    reason = {"container": "컨테이너에서 빌드합니다", "local": "이 PC 의 JDK 21·Maven 으로 빌드합니다(신뢰하는 프로젝트만)",
              "none": "컨테이너(docker·podman)가 없어 빌드 확인을 할 수 없습니다 — 컨테이너를 설치하거나, 신뢰하는 프로젝트만 이 PC 에서 빌드하도록 바꾸세요"}[kind]
    if kind == "local" and (not jdk or not mvn):
        reason = "이 PC 에 JDK 21·Maven 이 없습니다" if not jdk and not mvn else "이 PC 에 JDK 21 이 없습니다" if not jdk else "이 PC 에 Maven 이 없습니다"
        kind = "none"
    return {"ok": True, "mode": mode, "kind": kind, "reason": reason, "container": cli, "jdk21": jdk, "maven": mvn, "image": IMAGE_MAVEN}


def safe_extract(archive, dest):
    """우리가 만든 converted.zip(또는 원본) 풀기 — 위험한 경로·링크는 건너뜀"""
    if os.path.exists(dest):
        shutil.rmtree(dest)
    os.makedirs(dest)
    total = 0
    dest_abs = os.path.abspath(dest)
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as z:
            for i in z.infolist():
                n = i.filename.replace("\\", "/")
                if i.is_dir() or n.startswith("/") or re.match(r"^[A-Za-z]:", n) or ".." in n.split("/"):
                    continue
                if (i.external_attr >> 16) & 0o170000 == 0o120000:  # 심볼릭 링크
                    continue
                total += i.file_size
                if total > MAX_EXTRACT:
                    raise SystemExit("압축을 푼 크기가 너무 큽니다(2GB 초과).")
                p = os.path.abspath(os.path.join(dest, n))
                if not p.startswith(dest_abs + os.sep):
                    continue
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with z.open(i) as src, open(p, "wb") as out:
                    shutil.copyfileobj(src, out)
    else:
        import tarfile
        with tarfile.open(archive, "r:*") as t:
            for m in t:
                n = m.name.replace("\\", "/")
                if not m.isfile() or n.startswith("/") or ".." in n.split("/"):
                    continue
                total += m.size
                if total > MAX_EXTRACT:
                    raise SystemExit("압축을 푼 크기가 너무 큽니다(2GB 초과).")
                p = os.path.abspath(os.path.join(dest, n))
                if not p.startswith(dest_abs + os.sep):
                    continue
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with t.extractfile(m) as src, open(p, "wb") as out:
                    shutil.copyfileobj(src, out)


def project_root(src):
    """가장 얕은 pom.xml(없으면 gradlew·build.gradle) 이 있는 폴더"""
    best = None
    for dirpath, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules", "target", "build", ".gradle")]
        depth = os.path.relpath(dirpath, src).count(os.sep)
        for name, tool in (("pom.xml", "maven"), ("gradlew", "gradle"), ("build.gradle", "gradle"), ("build.gradle.kts", "gradle")):
            if name in files and (best is None or depth < best[2] or (depth == best[2] and tool == "maven" and best[1] != "maven")):
                best = (dirpath, tool, depth)
    return (best[0], best[1]) if best else (None, None)


def kill_tree(p):
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True, timeout=30)
        else:
            os.killpg(p.pid, 9)
    except Exception:
        p.kill()


def decode_out(b):
    """빌드 출력 — UTF-8 이 아니면 이 PC 의 기본 인코딩(한국어 Windows 는 cp949)으로"""
    try:
        return b.decode("utf-8")
    except UnicodeDecodeError:
        import locale
        return b.decode(locale.getpreferredencoding(False) or "utf-8", "replace")


def run_cmd(cmd, cwd, env, timeout, log):
    log.write(f"\n$ {' '.join(cmd)}\n")
    log.flush()
    kw = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
    p = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **kw)
    out = []
    size = 0
    t0 = time.time()
    try:
        out_b, _ = p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        kill_tree(p)
        out_b, _ = p.communicate()
        text = decode_out(out_b)
        log.write(text[-MAX_LOG:])
        log.write(f"\n[제한 시간 {timeout}초를 넘겨 중단]\n")
        return None, text
    text = decode_out(out_b)
    log.write(text[-MAX_LOG:])
    log.write(f"\n[종료 코드 {p.returncode} · {round(time.time() - t0, 1)}초]\n")
    return p.returncode, text


ERR_RX = re.compile(r"^\[ERROR\]\s+(.+?\.(?:java|kt|groovy)):\[(\d+),(\d+)\]\s+(.*)((?:\r?\n[ \t]+(?:symbol|location|required|found|reason)\s*:.*)*)", re.M)
GRADLE_ERR_RX = re.compile(r"^(.+?\.(?:java|kt)):(\d+):\s+error:\s+(.*)$", re.M)
TESTS_RX = re.compile(r"Tests run:\s*(\d+),\s*Failures:\s*(\d+),\s*Errors:\s*(\d+),\s*Skipped:\s*(\d+)(?!.*Time elapsed)")


def parse(text, src_abs, root_rel, container_root):
    errs = []
    seen = set()
    for rx, has_col in ((ERR_RX, True), (GRADLE_ERR_RX, False)):
        for m in rx.finditer(text):
            f = m.group(1).replace("\\", "/")
            f = re.sub(r"^/(?=[A-Za-z]:/)", "", f)          # Windows Maven: /C:/...
            for pre, add in ((src_abs.replace("\\", "/") + "/", ""), (container_root + "/", root_rel + "/" if root_rel else "")):
                if f.lower().startswith(pre.lower()):
                    f = add + f[len(pre):]   # 보고서와 같은 경로(압축 파일 안 경로)
            line = int(m.group(2))
            col = int(m.group(3)) if has_col else 0
            msg = (m.group(4) if has_col else m.group(3)).strip()
            if has_col and m.group(5):
                msg += " — " + " · ".join(x.strip() for x in m.group(5).strip().splitlines())
            key = (f, line, col)  # Maven 은 같은 오류를 자세히 한 번, 요약에서 한 번 더 찍음 — 먼저 나온(자세한) 것만
            if key in seen:
                continue
            seen.add(key)
            if len(errs) < 300:
                errs.append({"file": f, "line": line, "col": col, "msg": msg[:400]})
    tests = None
    allm = TESTS_RX.findall(text)
    if allm:
        r, fa, e, s = map(int, allm[-1])  # 마지막 요약(Results:)
        tests = {"run": r, "failures": fa, "errors": e, "skipped": s}
    # 실패한 테스트: Surefire 요약 "[ERROR]   AppTest.roundTrip:8 expected:<..> but was:<..>"
    failed = []
    for m in re.finditer(r"^\[ERROR\]\s{2,}([\w$]+(?:\.[\w$]+)+(?::\d+)?)\s+(.*)$", text, re.M):
        if len(failed) < 100:
            failed.append({"test": m.group(1), "msg": m.group(2).strip()[:400]})
    if not failed:  # 옛 Surefire(2.18 등): "Tests in error:" 아래 "  Class.method » Exception 메시지"
        for m in re.finditer(r"^\s{2}([\w$]+\.[\w$]+(?::\d+)?)\s+»\s+(.*)$", text, re.M):
            if len(failed) < 100:
                failed.append({"test": m.group(1), "msg": m.group(2).strip()[:400]})
    hint = None
    if re.search(r"module jdk\.compiler does not \"opens com\.sun\.tools\.javac|lombok.*(IllegalAccessError|NoSuchFieldError|ExceptionInInitializerError)|NoSuchFieldError: .*JCTree", text):
        hint = "Lombok 이 오래돼 JDK 21 컴파일러에 접근하지 못합니다(Lombok 1.18.30 이상으로)"
    elif re.search(r"cglib.*InaccessibleObjectException|does not \"opens java\.lang\" to unnamed module", text, re.S) and re.search(r"spring-(core|context)-[34]\.", text):
        hint = "Spring 4 이하의 CGLIB 가 JDK 17 이상의 모듈 접근 제한에 막혀 기동하지 못합니다(5단계 'Spring 판 올리기'로 Spring 5.3 이상)"
    elif re.search(r"Could not resolve dependencies|Could not transfer artifact|Non-resolvable parent POM|Plugin .* could not be resolved", text):
        hint = "의존성·플러그인을 받지 못했습니다(네트워크·저장소 설정 확인)"
    elif re.search(r"Unsupported class file major version|release version 21 not supported|invalid target release", text):
        hint = "빌드 도구·플러그인이 JDK 21 을 지원하지 않습니다(버전 올리기)"
    gm = re.search(r"^\[ERROR\] Failed to execute goal (.+?)(?: -> \[Help \d+\])?$", text, re.M) or re.search(r"^\* What went wrong:\s*\n(.+)$", text, re.M)
    failure = re.sub(r"\s*->\s*\[Help \d+\]\s*$", "", gm.group(1).strip())[:600] if gm else None
    return errs, tests, hint, failed, failure


# go-offline 은 일부를 빠뜨림(충돌로 고른 판, Surefire 가 실행 때 고르는 JUnit 모듈) — 오프라인 빌드가 없다고 한 것만 골라 받음
MISSING_RX = re.compile(r"the artifact ([\w.\-]+(?::[\w.\-]+){3,4}) has not been downloaded")


def missing_artifacts(text):
    """오프라인 Maven 출력의 g:a:type[:classifier]:v → dependency:get 좌표 g:a:v:type[:classifier]"""
    out = []
    for m in MISSING_RX.finditer(text):
        g, a, typ, *cls, v = m.group(1).split(":")
        c = ":".join([g, a, v, typ] + cls)
        if c not in out:
            out.append(c)
    return out


# Gradle `dependencies` 는 목록만 풀고 jar 는 받지 않음 — 모든 설정의 파일까지 받게 함(못 받는 것은 오프라인 빌드에서 오류로 나옴)
GRADLE_PREFETCH = """allprojects { p ->
    p.tasks.register('nchPrefetch') {
        doLast {
            p.configurations.findAll { it.canBeResolved }.each { c ->
                c.incoming.artifactView { it.lenient(true) }.files.files
            }
        }
    }
}
"""


def gradle_report_dirs(root):
    for dirpath, dirs, _ in os.walk(root):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules", ".gradle")]
        if os.path.basename(dirpath) == "build" and "test-results" in dirs:
            yield os.path.join(dirpath, "test-results")
            dirs[:] = []


def gradle_tests(root):
    """Gradle 은 건수를 출력하지 않으므로 build/test-results 의 XML 에서 (tests, failedTests). 결과가 없으면 (None, [])"""
    import xml.etree.ElementTree as ET
    n = {"run": 0, "failures": 0, "errors": 0, "skipped": 0}
    failed, found = [], False
    for d in gradle_report_dirs(root):
        for f in sorted(glob.glob(os.path.join(glob.escape(d), "**", "TEST-*.xml"), recursive=True)):
            if os.path.islink(f):
                continue
            try:
                suite = ET.parse(f).getroot()
            except (ET.ParseError, OSError):
                continue
            found = True
            for tc in suite.iter("testcase"):
                n["run"] += 1
                if tc.find("skipped") is not None:
                    n["skipped"] += 1
                    continue
                for tag, key in (("failure", "failures"), ("error", "errors")):
                    bad = tc.find(tag)
                    if bad is not None:
                        n[key] += 1
                        if len(failed) < 100:
                            msg = (bad.get("message") or bad.text or "").strip()
                            failed.append({"test": f"{tc.get('classname', '')}.{tc.get('name', '')}", "msg": msg[:400]})
                        break
    return (n if found else None), failed


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")  # Windows 콘솔(cp949)에서도 한국어·기호 출력
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="마이그레이션 JDK 21 빌드 확인")
    ap.add_argument("archive", nargs="?")
    ap.add_argument("--out")
    ap.add_argument("--tests", action="store_true", help="테스트까지 실행 (없으면 컴파일만)")
    ap.add_argument("--mode", choices=MODES, help="설정 대신 이 방식으로")
    ap.add_argument("--timeout", type=int, default=900)
    ap.add_argument("--status", action="store_true")
    a = ap.parse_args()
    if a.status:
        print(json.dumps(status(), ensure_ascii=False))
        return 0
    if not a.archive or not a.out:
        ap.error("압축 파일과 --out 이 필요합니다")
    os.makedirs(a.out, exist_ok=True)
    t0 = time.time()
    st = status()
    mode = a.mode or st["mode"]
    kind = ("container" if container_cli() else None) if mode in ("auto", "container") else "local"
    res = {"ok": False, "mode": mode, "kind": kind, "tool": None, "root": None, "phase": "prepare", "exitCode": None,
           "seconds": 0, "errors": [], "tests": None, "failedTests": [], "reason": None, "hint": None, "withTests": a.tests}

    def done(**kw):
        res.update(kw)
        res["seconds"] = round(time.time() - t0, 1)
        with open(os.path.join(a.out, "build.json.tmp"), "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
        os.replace(os.path.join(a.out, "build.json.tmp"), os.path.join(a.out, "build.json"))
        print(f"MIGRATE_BUILD ok={res['ok']} kind={res['kind']} errors={len(res['errors'])} tests={res['tests']} seconds={res['seconds']}")
        return 0

    if kind is None:
        return done(reason="컨테이너(docker·podman)가 없어 빌드 확인을 할 수 없습니다.")
    src = os.path.join(a.out, "src")
    with open(os.path.join(a.out, "build.log"), "w", encoding="utf-8") as log:
        safe_extract(a.archive, src)
        build_tree(src, res, kind, a.tests, a.timeout, log, st)
    return done()


def build_tree(src, res, kind, tests, timeout, log, st):
    """풀어 둔 프로젝트(src)를 빌드해 res 를 채움 — 3단계(남은 오류 고치기)도 같은 함수로 다시 빌드함"""
    res.update(ok=False, exitCode=None, errors=[], tests=None, failedTests=[], hint=None, reason=None, failure=None, phase="prepare")
    root, tool = project_root(src)
    if not root:
        res["reason"] = "pom.xml·build.gradle 을 찾지 못해 빌드할 수 없습니다(WEB-INF/lib 만 있는 프로젝트는 2단계 빌드 대상이 아님)."
        return res
    rel = os.path.relpath(root, src).replace("\\", "/")
    res.update(tool=tool, root="" if rel == "." else rel)
    if tool == "gradle" and not os.path.exists(os.path.join(root, "gradlew")):
        res["reason"] = "Gradle 래퍼(gradlew)가 없어 빌드할 수 없습니다. gradle wrapper 를 추가해 올리세요."
        return res
    goal = ["test"] if tests else ["-DskipTests", "test-compile"]
    ggoal = ["test"] if tests else ["testClasses"]
    root_abs = os.path.abspath(root)
    if tool == "gradle":
        for d in list(gradle_report_dirs(root)):   # 올린 압축·이전 빌드의 결과가 이번 건수에 섞이지 않게
            shutil.rmtree(d, ignore_errors=True)
    if kind == "local":
        jdk = st["jdk21"]
        if not jdk:
            res["reason"] = "이 PC 에서 JDK 21 을 찾지 못했습니다(HARNESS_JDK21_HOME 으로 지정)."
            return res
        env = {**os.environ, "JAVA_HOME": jdk, "PATH": os.path.join(jdk, "bin") + os.pathsep + os.environ.get("PATH", "")}
        # Windows(한국어)에서 Maven 출력이 cp949 로 나와 한글 테스트 메시지가 깨지고, javac 메시지가 번역되면 오류 분석이 안 됨
        jopts = "-Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -Duser.language=en -Duser.country=US"
        env["MAVEN_OPTS"] = jopts
        env["GRADLE_OPTS"] = jopts
        if tool == "maven":
            mvn = st["maven"]
            if not mvn:
                res["reason"] = "이 PC 에서 Maven(mvn)을 찾지 못했습니다."
                return res
            cmd = [mvn, "-B", "-e", "-Dstyle.color=never", "-Dmaven.test.failure.ignore=false"] + goal
        else:
            gw = os.path.join(root, "gradlew.bat" if os.name == "nt" else "gradlew")
            if os.name != "nt":
                os.chmod(gw, 0o755)
            cmd = [gw, "--no-daemon", "--console=plain"] + ggoal
        res["phase"] = "build"
        code, text = run_cmd(cmd, root, env, timeout, log)
    else:
        cli = container_cli()
        cache = os.path.join(DATA_DIR, "migrations", ".cache", "m2" if tool == "maven" else "gradle")
        os.makedirs(cache, exist_ok=True)
        base = [cli, "run", "--rm", "--memory", "2g", "--cpus", "2", "--pids-limit", "512", "--cap-drop", "ALL",
                "--security-opt", "no-new-privileges", "-v", f"{root_abs}:/w", "-w", "/w"]
        if tool == "maven":
            mnt = ["-v", f"{cache}:/root/.m2"]
            res["phase"] = "deps"
            code, text = run_cmd(base + mnt + [IMAGE_MAVEN, "mvn", "-B", "-q", "dependency:go-offline"], None, None, timeout, log)
            if code == 0:
                res["phase"] = "build"
                code, text = run_cmd(base + ["--network", "none"] + mnt + [IMAGE_MAVEN, "mvn", "-B", "-o", "-e", "-Dstyle.color=never"] + goal, None, None, timeout, log)
                asked = set()
                while code:   # 빠진 것 받기(네트워크 있음, 컴파일·테스트는 안 함) → 다시 오프라인 빌드. 새로 빠진 것이 없으면 끝
                    miss = [x for x in missing_artifacts(text) if x not in asked]
                    if not miss or len(asked) > 200:
                        break
                    asked.update(miss)
                    get = 'for a in "$@"; do mvn -B -q -N dependency:get "-Dartifact=$a" || exit 1; done'
                    if run_cmd(base + mnt + [IMAGE_MAVEN, "sh", "-c", get, "sh"] + miss, None, None, timeout, log)[0] != 0:
                        break
                    code, text = run_cmd(base + ["--network", "none"] + mnt + [IMAGE_MAVEN, "mvn", "-B", "-o", "-e", "-Dstyle.color=never"] + goal, None, None, timeout, log)
        else:
            with open(os.path.join(cache, "nch-prefetch.gradle"), "w", encoding="utf-8") as f:
                f.write(GRADLE_PREFETCH)
            mnt = ["-v", f"{cache}:/root/.gradle"]
            res["phase"] = "deps"
            code, text = run_cmd(base + mnt + [IMAGE_JDK, "sh", "-c", "chmod +x gradlew && ./gradlew --no-daemon --console=plain -I /root/.gradle/nch-prefetch.gradle nchPrefetch"], None, None, timeout, log)
            if code == 0:
                res["phase"] = "build"
                code, text = run_cmd(base + ["--network", "none"] + mnt + [IMAGE_JDK, "sh", "-c", "./gradlew --offline --no-daemon --console=plain " + " ".join(ggoal)], None, None, timeout, log)
    if code not in (0, None) and tool == "maven" and "Fatal error compiling" in text and "-Dmaven.compiler.fork=true" not in " ".join(cmd if kind == "local" else []):
        # 같은 프로세스 안의 javac 가 오류를 알리다가 죽는 경우(Lombok 등과 함께 "this.hashes is null" 같은 NPE) — 따로 띄운 javac 로 다시 해서 진짜 오류를 얻음
        log.write("\n[컴파일러가 프로세스 안에서 죽어 javac 를 따로 띄워 다시 빌드합니다]\n")
        res["forked"] = True
        if kind == "local":
            code, text = run_cmd(cmd + ["-Dmaven.compiler.fork=true"], root, env, timeout, log)
        else:
            code, text = run_cmd(base + ["--network", "none"] + mnt + [IMAGE_MAVEN, "mvn", "-B", "-o", "-e", "-Dstyle.color=never", "-Dmaven.compiler.fork=true"] + goal, None, None, timeout, log)
    errs, tests_r, hint, failed, failure = parse(text, os.path.abspath(src), res["root"], "/w")
    if tool == "gradle" and tests:
        tests_r, failed = gradle_tests(root)
    ok = code == 0
    reason = None
    if code is None:
        reason = f"제한 시간({timeout}초)을 넘겨 중단했습니다."
    elif not ok and res["phase"] == "deps":
        reason = "의존성 받기 단계에서 실패했습니다."
    res.update(ok=ok, exitCode=code, errors=errs, tests=tests_r, failedTests=failed, hint=hint, reason=reason, failure=None if ok else failure)
    return res

if __name__ == "__main__":
    sys.exit(main())
