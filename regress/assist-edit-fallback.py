#!/usr/bin/env python3
"""고치기 보조 모델(assist-edit.py --fallback-model) 분기 시험 — 모델 없이, 정해 둔 답을 쓰는 가짜 aider 로. node 만 필요.
  python regress/assist-edit-fallback.py"""
import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import zipfile

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("assist_edit", os.path.join(ROOT, "assist-edit.py"))
E = importlib.util.module_from_spec(spec)
spec.loader.exec_module(E)

SRC = "// 더하기\nfunction add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n"
GOOD = SRC.replace("a - b", "a + b")
WRONG = SRC.replace("a - b", "a * b")          # 빌드는 되지만 테스트 실패
BROKEN = SRC.replace("a - b;", "a + ;")        # 빌드 실패
PKG = {"name": "t", "version": "1.0.0", "scripts": {"build": "node --check a.js",
       "test": "node -e \"const{add}=require('./a.js');if(add(2,3)!==5){console.error('bad');process.exit(1)}\""}}
A, B = "ollama/first:1b", "ollama/second:2b"
SAME, LATE = None, "late"                      # 바꾸지 않음 / 시간 초과


def run(plan, *extra, fallback=B, mode="local", tests=True):
    """plan = {모델: [회차별 답]} → (결과, 부른 기록[(모델, 시작할 때 파일, 시간 제한)], 바뀐 파일 내용)"""
    seen, left = [], {k: list(v) for k, v in plan.items()}

    def fake(model, cwd, files, message, calls, n, timeout):
        p = os.path.join(cwd, "a.js")
        with open(p, encoding="utf-8") as f:
            seen.append((model, f.read(), timeout, "[빌드 오류" in message))
        ans = left[model].pop(0)
        if ans == LATE:
            return None, timeout
        if ans is not SAME:
            with open(p, "w", encoding="utf-8") as f:
                f.write(ans)
        return 0, 1.0

    E.run_aider = fake
    E.R.H().find_aider = lambda: "fake"
    E.R.H().ollama_unload_others = lambda keep: []
    with tempfile.TemporaryDirectory() as d:
        tree = os.path.join(d, "tree")
        os.makedirs(tree)
        for name, text in (("a.js", SRC), ("package.json", json.dumps(PKG))):
            with open(os.path.join(tree, name), "w", encoding="utf-8") as f:
                f.write(text)
        with zipfile.ZipFile(os.path.join(d, "s.zip"), "w") as z:
            for name in ("a.js", "package.json"):
                z.write(os.path.join(tree, name), name)
        with open(os.path.join(d, "r.txt"), "w", encoding="utf-8") as f:
            f.write("add 를 고쳐")
        out = os.path.join(d, "out")
        sys.argv = ["assist-edit.py", os.path.join(d, "s.zip"), "--tree", tree, "--out", out, "--request-file", os.path.join(d, "r.txt"),
                    "--files", "a.js", "--model", A, "--mode", mode, *(["--tests"] if tests else []),
                    *(["--fallback-model", fallback] if fallback else []), *extra]
        with contextlib.redirect_stdout(io.StringIO()):
            E.main()
        with open(os.path.join(out, "edit.json"), encoding="utf-8") as f:
            res = json.load(f)
        p = os.path.join(out, "changed", "a.js")
        text = None
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                text = f.read()
    return res, seen, text


def main():
    bad = []

    def check(name, ok, res):
        print(("✓ " if ok else "✗ ") + name)
        if not ok:
            bad.append(name)
            print("   ", json.dumps({k: res[k] for k in ("ok", "built", "model", "fallback", "reason", "buildSkipped", "rounds", "final")}, ensure_ascii=False)[:1500])

    r, s, t = run({A: [GOOD]})
    check("첫 모델이 통과하면 보조를 부르지 않음", r["ok"] and r["built"] and r["fallback"] is None and len(s) == 1 and t == GOOD, r)
    r, s, t = run({A: [SAME], B: [GOOD]})
    check("바꾼 것이 없으면 보조로", r["ok"] and r["model"] == B and r["fallback"] == {"model": B, "ok": True, "adopted": True, "why": "failed"} and r["reason"] is None and t == GOOD, r)
    r, s, t = run({A: [BROKEN, BROKEN + "// 2\n", BROKEN + "// 3\n"], B: [GOOD]})
    check("빌드 실패면 처음 파일에서, 앞 오류 없이 다시", r["ok"] and len(s) == 4 and s[3][1] == SRC and not s[3][3] and t == GOOD and [x["n"] for x in r["rounds"]] == [1, 2, 3, 4], r)
    r, s, t = run({A: [WRONG], B: [GOOD]})
    check("테스트 실패면 보조로", r["ok"] and r["fallback"]["why"] == "tests" and s[1][1] == SRC and t == GOOD, r)
    r, s, t = run({A: [WRONG], B: [WRONG + "// 2\n"]})
    check("둘 다 테스트 실패면 앞 결과를 둠", not r["ok"] and r["model"] == A and not r["fallback"]["adopted"] and t == WRONG, r)
    r, s, t = run({A: [SAME], B: [WRONG]})
    check("앞에서 바꾼 것이 없으면 보조 결과를 참고용으로", not r["ok"] and r["model"] == B and r["fallback"]["adopted"] and t == WRONG, r)
    r, s, t = run({A: [SAME], B: [BROKEN, GOOD]}, "--fallback-timeout", "200")
    check("보조도 빌드 오류를 넘겨 한 번 더, 남은 시간만큼만", r["ok"] and s[2][3] and s[1][2] == 200 and s[2][2] == 199 and t == GOOD, r)
    r, s, t = run({A: [LATE], B: [LATE]}, "--fallback-timeout", "60")
    check("보조 시간 초과", not r["ok"] and len(s) == 2 and s[1][2] == 60 and r["reasonVars"] == {"n": 60} and t is None, r)
    r, s, t = run({A: [SAME], B: [GOOD]}, mode="none", tests=False)
    check("빌드 없이도 바꾼 것이 없으면 보조로", r["ok"] and not r["built"] and r["model"] == B and t == GOOD, r)
    r, s, t = run({A: [SAME]}, fallback=None)
    check("보조를 안 켜면 그대로 실패", not r["ok"] and r["fallback"] is None and len(s) == 1, r)
    r, s, t = run({A: [SAME]}, fallback="ollama/x:cloud")
    check("클라우드 모델은 보조로 쓰지 않음", not r["ok"] and r["fallback"] is None and len(s) == 1, r)
    print(f"\n{11 - len(bad)}/11 통과")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
