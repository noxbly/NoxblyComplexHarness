#!/usr/bin/env python3
"""
코드 어시스턴트 ② 고치기 (2026-12-31) — 프로젝트 복사본에서 요청대로 고치고, 빌드로 확인한다.

  python assist-edit.py <원본 압축> --tree <풀어 둔 소스 폴더> --out <작업 폴더> --request-file req.txt
         --files a.java,b.java --model ollama/qwen2.5-coder:7b --mode container|local|none [--tests] [--rounds 3]

흐름
  1. 원본 압축을 out/src 에 풀고(빌드에 필요한 jar·리소스 포함), 그 위에 tree(앞서 반영한 수정 포함)를 덮어씀
  2. (빌드 가능하면) 처음 빌드 — 기준 오류 수
  3. aider 에게 고른 파일만 편집하게 함(--file 여러 개, 새 파일 금지) → 파일마다 안전 확인
     (UTF-8 아님·너무 많이 지움·package 바뀜 → 그 파일 되돌림, 모델이 만든 새 파일은 지움)
  4. 다시 빌드 — 처음에 빌드되던 프로젝트면 다시 빌드돼야 통과, 처음부터 안 되던 프로젝트면 오류가 늘지 않아야 통과.
     실패면 오류를 붙여 다시 고치게 함(--rounds 까지). 테스트는 선택(--tests): 마지막에 실행해 결과만 알림(모델로 고치지 않음)
  5. (--fallback-model) 고치지 못했거나(바꾼 것 없음·모두 되돌림·시간 초과·빌드 실패) 테스트가 실패하면, 처음 파일로 되돌려
     보조 모델로 처음부터 한 번 더. 앞 모델의 코드를 이어 고치지 않음. 보조도 실패하면 앞 결과를 그대로 둠(2027-01-01)
  6. 결과 out/edit.json · out/changes.patch(tree 기준 경로) · out/changed/<경로>(바뀐 파일 내용) · out/edit.log · out/calls/
빌드 도구가 없거나 --mode none 이면 빌드 없이 3 까지만 하고 "빌드 확인 없음"으로 알림.
빌드 도구: pom.xml·build.gradle 이 있으면 Java(migrate-build.py), 없고 package.json 이 있으면 Node(assist-node-build.py — 2027-01-01).
"""
import argparse
import difflib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time

sys.dont_write_bytecode = True   # migrate-repair.py·harness.py 를 불러올 때 저장소에 __pycache__/*.pyc 를 남기지 않게
ROOT = os.path.dirname(os.path.abspath(__file__))
VERSION = 1
MAX_FILES = 6
MAX_ERR_LINES = 25
MAX_DIFF = 80_000


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, file))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


R = _load("migrate_repair", "migrate-repair.py")   # read_text·same_newlines·package_of·list_files·H()(aider·Ollama)
B = R.B                                             # migrate-build.py: safe_extract·build_tree·status·kill_tree·project_root
N = _load("assist_node_build", "assist-node-build.py")  # Node 프로젝트 빌드 확인(2027-01-01)


def prompt(request, files, errors=None, round_no=1):
    rules = ("규칙:\n"
             "- 요청에 필요한 곳만 바꾸고, 나머지 코드·주석·들여쓰기·형식은 그대로 둬.\n"
             "- 요청에 없으면 package 선언, public 클래스·메서드 이름과 매개변수를 바꾸지 마.\n"
             "- 새 파일을 만들지 말고 주어진 파일 안에서만 고쳐.\n"
             "- 기존 기능을 지우지 마. 모르는 API 를 지어내지 마.\n")
    msg = f"아래 요청대로 주어진 파일({', '.join(files)})을 고쳐.\n\n[요청]\n{request.strip()}\n\n{rules}"
    if errors:
        lines = [f"- {e['file']}:{e['line']}: {e.get('msg', '')}" for e in errors[:MAX_ERR_LINES]]
        more = f"\n(그 밖에 {len(errors) - MAX_ERR_LINES}개)" if len(errors) > MAX_ERR_LINES else ""
        msg += (f"\n[빌드 오류 — {round_no - 1}회차에 고친 뒤 컴파일하니 아래 오류가 났어. 요청한 변경은 유지하면서 이 오류를 고쳐]\n"
                + "\n".join(lines) + more + "\n")
    return msg


def run_aider(model, cwd, files, message, calls, n, timeout):
    aider = R.H().find_aider()
    msg_path = os.path.join(calls, f"msg-{n}.txt")
    with open(msg_path, "w", encoding="utf-8") as f:
        f.write(message)
    lines = sum(len((R.read_text(os.path.join(cwd, x))[0] or "").splitlines()) for x in files)
    cmd = [*R.H().aider_argv(aider), "--model", model, "--message-file", msg_path, "--yes-always", "--no-auto-commits", "--no-show-model-warnings",
           "--no-suggest-shell-commands", "--no-check-update", "--no-pretty", "--no-stream", "--no-git", "--analytics-disable",
           "--no-show-release-notes", "--no-detect-urls", "--no-fancy-input", "--encoding", "utf-8", "--map-tokens", "0",
           "--max-chat-history-tokens", "1000000",
           # 작은 파일은 통째로 다시 쓰는 형식(작은 모델은 이쪽이 안정적), 크면 고칠 곳만 바꾸는 형식
           "--edit-format", "whole" if lines <= 400 else "diff",
           "--chat-history-file", os.path.join(calls, f"chat-{n}.md"), "--input-history-file", os.path.join(calls, "input.history"),
           "--no-restore-chat-history"] + R.H().no_think_args(model, calls) + [x for f in files for x in ("--file", f)]
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "OLLAMA_API_BASE": os.environ.get("OLLAMA_API_BASE", R.H().OLLAMA_URL)}
    t0 = time.time()
    kw = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
    with open(os.path.join(calls, f"aider-{n}.log"), "w", encoding="utf-8") as lf:
        p = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT, env=env, **kw)
        try:
            rc = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            B.kill_tree(p)
            p.wait()
            return None, round(time.time() - t0, 1)
    return rc, round(time.time() - t0, 1)


def base_of(src):
    """assist-extract.py 처럼 폴더 하나로 감싼 압축이면 그 폴더가 기준"""
    items = [x for x in os.listdir(src)]
    if len(items) == 1 and os.path.isdir(os.path.join(src, items[0])):
        return os.path.join(src, items[0])
    return src


def overlay(tree, base):
    """앞서 '프로젝트에 반영'한 수정이 들어 있는 tree 를 원본 위에 덮어씀(tree 는 글자 파일만 있음)"""
    n = 0
    for dirpath, _, files in os.walk(tree):
        for name in files:
            s = os.path.join(dirpath, name)
            rel = os.path.relpath(s, tree)
            d = os.path.join(base, rel)
            try:
                if os.path.exists(d) and os.path.getsize(d) == os.path.getsize(s):
                    with open(d, "rb") as a, open(s, "rb") as b:
                        if a.read() == b.read():
                            continue
                os.makedirs(os.path.dirname(d), exist_ok=True)
                shutil.copyfile(s, d)
                n += 1
            except OSError:
                pass
    return n


def clean_outputs(base):
    """다시 빌드 전에 빌드 산출물을 지움 — 고친 시각과 앞 컴파일 시각이 같은 초면 Maven 이 'all classes are up to date' 로 건너뜀(12-31 실측).
    pom.xml 옆의 target/, build.gradle 옆의 build/ 만(소스 안 'build' 패키지 폴더는 건드리지 않음)"""
    for dirpath, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules")]
        for marker, out in (("pom.xml", "target"), ("build.gradle", "build"), ("build.gradle.kts", "build")):
            if marker in files and out in dirs:
                shutil.rmtree(os.path.join(dirpath, out), ignore_errors=True)
                dirs.remove(out)


def udiff(old, new, f):
    """git apply 가 받는 unified diff — 끝 줄바꿈이 없는 줄은 '\\ No newline at end of file' 을 붙여 다음 줄과 붙지 않게
    (difflib 은 그런 줄을 줄바꿈 없이 내 '-마지막줄+새줄' 처럼 한 줄로 이어 붙음)"""
    out = []
    for line in difflib.unified_diff(old.splitlines(keepends=True), new.splitlines(keepends=True), f"a/{f}", f"b/{f}", n=3):
        out.append(line if line.endswith("\n") else line + "\n\\ No newline at end of file\n")
    return "".join(out)


def summarize(b):
    if not b:
        return None
    return {k: b.get(k) for k in ("ok", "tool", "root", "exitCode", "tests", "failedTests", "hint", "reason", "seconds", "withTests", "check", "note", "failure")} | {
        "errorCount": len(b.get("errors") or []), "errors": (b.get("errors") or [])[:40]}


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="코드 어시스턴트 ② 고치기 — 복사본에서 고치고 빌드로 확인")
    ap.add_argument("archive")
    ap.add_argument("--tree", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--request-file", required=True)
    ap.add_argument("--files", required=True, help="고칠 파일(tree 기준 경로, 쉼표로)")
    ap.add_argument("--model", required=True)
    ap.add_argument("--mode", choices=("container", "local", "none"), required=True)
    ap.add_argument("--tests", action="store_true")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--build-timeout", type=int, default=900)
    ap.add_argument("--aider-timeout", type=int, default=int(os.environ.get("HARNESS_AIDER_TIMEOUT", 900)))
    ap.add_argument("--budget", type=int, default=2400, help="전체 시간 상한(초) — 넘으면 새 회차를 시작하지 않음")
    ap.add_argument("--fallback-model", help="첫 모델이 실패했을 때만 쓸 보조 모델")
    ap.add_argument("--fallback-timeout", type=int, default=300, help="보조 모델이 쓸 수 있는 시간 합계(초, 빌드 시간 제외)")
    a = ap.parse_args()
    a.rounds = max(1, min(a.rounds, 5))
    with open(a.request_file, encoding="utf-8") as f:
        request = f.read()
    files = [x.strip().replace("\\", "/") for x in a.files.split(",") if x.strip()][:MAX_FILES]
    os.makedirs(a.out, exist_ok=True)
    calls = os.path.join(a.out, "calls")
    os.makedirs(calls, exist_ok=True)
    t0 = time.time()
    res = {"version": VERSION, "ok": False, "built": False, "buildSkipped": None, "mode": a.mode, "model": a.model, "files": [],
           "requested": files, "reverted": [], "removedNew": [], "rounds": [], "before": None, "after": None, "baselineOk": None,
           "final": None, "reason": None, "reasonVars": {}, "seconds": 0, "calls": 0, "fallback": None}
    prog = {"step": "prepare", "round": 0, "rounds": a.rounds}

    def progress(**kw):
        prog.update(kw, at=time.strftime("%Y-%m-%dT%H:%M:%S"), seconds=round(time.time() - t0))
        p = os.path.join(a.out, "progress.json")
        with open(p + ".tmp", "w", encoding="utf-8") as f:
            json.dump(prog, f, ensure_ascii=False)
        os.replace(p + ".tmp", p)

    def finish(reason=None, rv=None):
        res["seconds"] = round(time.time() - t0, 1)
        if reason:
            res["reason"], res["reasonVars"] = reason, rv or {}
        p = os.path.join(a.out, "edit.json")
        with open(p + ".tmp", "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
        os.replace(p + ".tmp", p)
        try:
            os.remove(os.path.join(a.out, "progress.json"))
        except OSError:
            pass
        print(f"ASSIST_EDIT ok={res['ok']} built={res['built']} changed={len(res['files'])} rounds={len(res['rounds'])} seconds={res['seconds']}")
        return 0

    if not files:
        return finish("고칠 파일이 없습니다.")
    if not R.is_local(a.model):
        return finish("클라우드 모델은 쓸 수 없습니다 — 소스가 외부 서버로 나갑니다. 이 PC에서 도는 모델을 고르세요.")
    if a.fallback_model and (a.fallback_model == a.model or not R.is_local(a.fallback_model)):
        a.fallback_model = None
    if not R.H().find_aider():
        return finish("aider 를 찾지 못했습니다 — 설치: python -m pip install aider-install 후 aider-install")
    if a.mode == "container" and not B.container_cli():
        return finish("컨테이너(docker·podman)가 없어 빌드 확인을 할 수 없습니다.")

    src = os.path.join(a.out, "src")
    bst = B.status() if a.mode != "none" else None
    with open(os.path.join(a.out, "edit.log"), "w", encoding="utf-8") as log:
        def note(text):
            log.write(f"\n### {time.strftime('%H:%M:%S')} {text}\n")
            log.flush()

        progress(step="extract")
        try:
            B.safe_extract(a.archive, src)
        except SystemExit as e:
            return finish(str(e))
        base = base_of(src)
        n = overlay(a.tree, base)
        note(f"원본을 풀고 반영해 둔 수정 {n}개 파일을 덮어씀")
        originals = {}
        for f in files:
            text, enc = R.read_text(os.path.join(base, f))
            if text is None:
                return finish("UTF-8 로 읽을 수 없는 파일은 고칠 수 없습니다: {file}", {"file": f})
            originals[f] = (text, enc)

        lang = "java" if B.project_root(base)[0] else "node" if N.node_root(base) else None
        res["lang"] = lang
        can_build = a.mode != "none" and lang is not None
        if a.mode == "none":
            res["buildSkipped"] = "빌드 확인을 쓸 수 없어(컨테이너 없음, 이 PC 빌드도 꺼짐) 빌드 없이 고쳤습니다."
        elif not can_build:
            res["buildSkipped"] = "pom.xml·build.gradle·package.json 이 없어 빌드 없이 고쳤습니다(Java Maven·Gradle 과 Node 프로젝트만 빌드로 확인)."
        nstate = {}

        def build(tests=False):
            r = {"kind": a.mode}
            tb = time.time()
            if lang == "node":
                N.build_node(B, base, r, a.mode, tests, a.build_timeout, log, nstate, files)
            else:
                clean_outputs(base)
                B.build_tree(base, r, a.mode, tests, a.build_timeout, log, bst)
            r["seconds"] = round(time.time() - tb, 1)
            r["withTests"] = tests
            return r

        base_build = None
        if can_build:
            note("처음 빌드(기준)")
            progress(step="build-base")
            base_build = build()
            res["baselineOk"] = bool(base_build["ok"])
            res["before"] = len(base_build["errors"])
            if not base_build["ok"] and not base_build["errors"]:
                res["buildSkipped"] = "처음 빌드가 컴파일 오류가 아닌 이유로 실패해 빌드 확인 없이 고쳤습니다: {why}"
                res["buildSkippedVars"] = {"why": base_build.get("reason") or base_build.get("hint") or "빌드 로그 참고"}
                res["final"] = summarize(base_build)
                can_build = False

        def attempt(model, rounds, limit=None):
            """한 모델로 고치기 — 빌드가 되면 회차마다 확인. limit = 모델이 쓸 시간 합계(초). 결과만 돌려주고 파일은 고친 채로 둠"""
            R.H().ollama_unload_others(model.split("/", 1)[1])
            errors, cur, stop, passed, spent = None, base_build, None, False, 0
            for rnd in range(1, rounds + 1):
                if time.time() - t0 > a.budget:
                    stop = ("시간 상한({n}분)을 넘겨 더 고치지 않았습니다.", {"n": a.budget // 60})
                    break
                call_limit = a.aider_timeout if limit is None else min(a.aider_timeout, round(limit - spent))
                if call_limit < 10:
                    stop = ("보조 모델 시간 제한({n}초)을 넘겨 더 고치지 않았습니다.", {"n": limit})
                    break
                rec = {"n": len(res["rounds"]) + 1, "model": model, "accepted": False, "files": [], "errors": None, "note": None, "vars": {}, "seconds": 0}
                tr = time.time()
                before_files = R.list_files(base)
                saved = {f: R.read_text(os.path.join(base, f)) for f in files}
                res["calls"] += 1
                progress(step="model", round=rnd, rounds=rounds, model=model)
                note(f"{rnd}회차 · {model} · {', '.join(files)}")
                rc, secs = run_aider(model, base, files, prompt(request, files, errors, rnd), calls, res["calls"], call_limit)
                rec["model_seconds"] = secs
                spent += secs
                changed = []
                for f in files:
                    p = os.path.join(base, f)
                    old, enc = saved[f]
                    new, _ = R.read_text(p)
                    first = originals[f][0]
                    fr = {"file": f, "result": None}
                    if new is not None and new != old:
                        fixed = R.same_newlines(new, old)
                        if fixed != new:
                            new = fixed
                            R.write_text(p, new, enc)
                    if rc is None and new == old:
                        fr["result"] = "timeout"
                    elif new is None:
                        fr["result"], fr["note"] = "reverted", "고친 파일을 UTF-8 로 읽을 수 없어 되돌렸습니다."
                    elif new == old:
                        fr["result"] = "unchanged"
                    elif len(first.splitlines()) > 20 and len(new.splitlines()) < len(first.splitlines()) * R.SHRINK_LIMIT:
                        fr["result"], fr["note"] = "reverted", "파일 내용을 너무 많이 지워서 되돌렸습니다({a}줄 → {b}줄)."
                        fr["vars"] = {"a": len(first.splitlines()), "b": len(new.splitlines())}
                    elif f.endswith(".java") and R.package_of(new) != R.package_of(first):
                        fr["result"], fr["note"] = "reverted", "package 선언을 바꿔서 되돌렸습니다."
                    else:
                        fr["result"] = "edited"
                        changed.append(f)
                    if fr["result"] == "reverted":
                        R.write_text(p, old, enc)
                        res["reverted"].append({"file": f, "note": fr["note"], "vars": fr.get("vars", {}), "round": rnd})
                    rec["files"].append(fr)
                for extra in sorted(R.list_files(base) - before_files):
                    try:
                        os.remove(os.path.join(base, extra))
                        res["removedNew"].append(extra)
                        log.write(f"  모델이 만든 새 파일 지움: {extra}\n")
                    except OSError:
                        pass
                if rc is None and not changed:
                    rec["note"] = "모델 응답 시간이 넘었습니다({n}초)."
                    rec["vars"] = {"n": call_limit}
                if not changed:
                    reverted_now = [x for x in rec["files"] if x["result"] == "reverted"]
                    rec["note"] = rec["note"] or ("안전 확인에서 고친 내용을 모두 되돌렸습니다(아래 되돌린 이유 참고)." if reverted_now else "모델이 파일을 바꾸지 않았습니다.")
                    rec["seconds"] = round(time.time() - tr, 1)
                    res["rounds"].append(rec)
                    stop = (rec["note"], rec["vars"]) if rnd == 1 else "다음 회차에서 모델이 더 고치지 못했습니다."
                    break
                if not can_build:
                    rec["accepted"] = passed = True
                    rec["note"] = "빌드 확인 없이 고친 내용을 그대로 둡니다."
                    rec["seconds"] = round(time.time() - tr, 1)
                    res["rounds"].append(rec)
                    break
                note(f"{rnd}회차 다시 빌드")
                progress(step="build", round=rnd)
                nb = build()
                rec["errors"] = len(nb["errors"])
                if nb["ok"]:
                    ok = True
                    rec["note"] = "빌드가 됩니다."
                elif res["baselineOk"]:
                    ok = False
                    rec["note"], rec["vars"] = "고친 뒤 컴파일 오류 {n}개 — 오류를 넘겨 다시 고칩니다.", {"n": len(nb["errors"])}
                else:
                    # 처음부터 빌드가 안 되던 프로젝트: 오류가 늘지 않고, 고친 파일에서 새 오류가 없으면 통과
                    old_keys = {(e["file"], e.get("msg")) for e in cur["errors"]}
                    new_in_edited = [e for e in nb["errors"] if e["file"] in changed and (e["file"], e.get("msg")) not in old_keys]
                    ok = len(nb["errors"]) <= len(cur["errors"]) and not new_in_edited
                    rec["note"], rec["vars"] = ("처음에도 빌드되지 않던 프로젝트 — 오류가 늘지 않았습니다({a} → {b}).", {"a": len(cur["errors"]), "b": len(nb["errors"])}) if ok \
                        else ("고친 파일에서 새 컴파일 오류가 났습니다({n}개) — 다시 고칩니다.", {"n": len(new_in_edited) or len(nb["errors"])})
                rec["accepted"] = passed = ok
                rec["seconds"] = round(time.time() - tr, 1)
                res["rounds"].append(rec)
                cur = nb
                if ok:
                    break
                errors = nb["errors"] if res["baselineOk"] else [e for e in nb["errors"] if e["file"] in changed] or nb["errors"]
                progress(step="judge", round=rnd, errors=len(nb["errors"]))
            else:
                if can_build and not passed:
                    stop = ("반복 횟수 상한({n}회)까지 고쳤지만 빌드 확인을 통과하지 못했습니다.", {"n": rounds})

            out = {"model": model, "ok": passed, "stop": stop, "after": None, "final": None, "testsFailed": False}
            if can_build:
                out["after"] = len(cur["errors"]) if cur else None
                final = cur
                if passed and cur["ok"] and a.tests:
                    note("마지막 확인: 테스트까지 실행")
                    progress(step="tests")
                    R.clear_reports(base)
                    final = build(tests=True)
                    if not final["ok"]:
                        out["ok"], out["testsFailed"] = False, True
                        out["stop"] = "컴파일은 되지만 테스트가 실패합니다 — 테스트 실패는 모델로 고치지 않습니다(바뀐 동작인지 직접 확인하세요)."
                out["final"] = summarize(final)
            return out

        def contents():
            return {f: R.read_text(os.path.join(base, f)) for f in files}

        got = attempt(a.model, a.rounds if can_build else 1)
        if not got["ok"] and a.fallback_model and time.time() - t0 <= a.budget:
            first, n_rev = contents(), len(res["reverted"])
            touched = any(first[f][0] != originals[f][0] for f in files)
            for f in files:
                R.write_text(os.path.join(base, f), *originals[f])
            note(f"{a.model} 이(가) 고치지 못해 처음 파일로 되돌리고 보조 모델 {a.fallback_model} 로 다시")
            fb = attempt(a.fallback_model, min(2, a.rounds) if can_build else 1, a.fallback_timeout)
            # 보조가 통과하면 그 결과. 둘 다 실패면 앞 결과를 그대로(앞에서 바꾼 것이 없으면 보조가 바꾼 것을 참고용으로)
            adopt = fb["ok"] or not touched
            res["fallback"] = {"model": a.fallback_model, "ok": fb["ok"], "adopted": adopt, "why": "tests" if got["testsFailed"] else "failed"}
            if adopt:
                got = fb
                res["reverted"] = res["reverted"][n_rev:]   # 되돌린 이유는 고른 결과의 것만
            else:
                del res["reverted"][n_rev:]
                for f in files:
                    R.write_text(os.path.join(base, f), *first[f])
        res["model"], res["ok"], stop = got["model"], got["ok"], got["stop"]
        if can_build:
            res["built"], res["after"], res["final"] = True, got["after"], got["final"]

        # 바뀐 파일 — diff·patch·내용(처음 요청 받은 파일 기준)
        patch = []
        changed_dir = os.path.join(a.out, "changed")
        for f in files:
            old, enc = originals[f]
            new, _ = R.read_text(os.path.join(base, f))
            if new is None or new == old:
                continue
            d = udiff(old, new, f)
            adds = sum(1 for x in d.splitlines() if x.startswith("+") and not x.startswith("+++"))
            dels = sum(1 for x in d.splitlines() if x.startswith("-") and not x.startswith("---"))
            patch.append(d)
            res["files"].append({"file": f, "diff": d if len(d) <= MAX_DIFF else d[:MAX_DIFF] + "\n… (너무 길어 줄임 — .patch 받기에는 전부 들어 있음)\n", "adds": adds, "dels": dels})
            dst = os.path.join(changed_dir, *f.split("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copyfile(os.path.join(base, f), dst)
        with open(os.path.join(a.out, "changes.patch"), "w", encoding="utf-8", newline="") as fp:
            fp.write("".join(patch))
        if not res["files"] and not stop:
            stop = "바뀐 파일이 없습니다."
        # 빌드에 쓴 복사본은 지움(결과는 changed/·patch 에 있음) — 실패해도 남은 빌드 산출물로 디스크가 차지 않게
        shutil.rmtree(src, ignore_errors=True)
        return finish(*stop) if isinstance(stop, tuple) else finish(stop)


if __name__ == "__main__":
    sys.exit(main())
