"""assist-edit.py (코드 어시스턴트 ② 고치기, 2026-12-31) 시험 — python -m unittest tests/test_assist_edit.py

가짜 aider(HARNESS_AIDER)로 모델 대신 정해진 대로 파일을 바꿔, 안전 확인·빌드 판정·다시 고치기 흐름을 확인한다.
빌드 시나리오는 이 PC 에 JDK 21·Maven 이 있을 때만(없으면 건너뜀). 모델·네트워크는 쓰지 않음(Maven 저장소 캐시는 씀).
"""
import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EDIT = os.path.join(ROOT, "assist-edit.py")
EXTRACT = os.path.join(ROOT, "assist-extract.py")
CALC = "src/main/java/com/ex/Calc.java"

FAKE = r'''
import os, re, sys
args = sys.argv[1:]
msg = args[args.index("--message-file") + 1]
n = int(re.search(r"msg-(\d+)", msg).group(1))
files = [args[i + 1] for i, x in enumerate(args) if x == "--file"]
mode = os.environ["FAKE_MODE"]
calc = [f for f in files if f.endswith(("Calc.java", "calc.js"))][0]
t = open(calc, encoding="utf-8").read()
if mode == "js-break-then-fix":
    if n == 1:
        t = t.replace("module.exports", "function mul(a, b) {\n  return (a * b;\n}\nmodule.exports").replace("{ add }", "{ add, mul }")
    else:
        if "빌드 오류" not in open(msg, encoding="utf-8").read() or "SyntaxError" not in open(msg, encoding="utf-8").read():
            sys.exit(3)
        t = t.replace("return (a * b;", "return a * b;")
elif mode == "ok":
    t = t.rstrip()[:-1] + "\n    public int mul(int a, int b) {\n        return a * b;\n    }\n}\n"
elif mode == "break-then-fix":
    if n == 1:
        t = t.rstrip()[:-1] + "\n    public int mul(int a, int b) {\n        return a * b\n    }\n}\n"
    else:
        if "빌드 오류" not in open(msg, encoding="utf-8").read():
            sys.exit(3)
        t = t.replace("return a * b\n", "return a * b;\n")
elif mode == "package":
    t = t.replace("package com.ex;", "package com.other;")
elif mode == "newfile":
    t = t.rstrip()[:-1] + "\n    public int mul(int a, int b) { return a * b; }\n}\n"
    open(os.path.join(os.path.dirname(calc), "Extra.java"), "w").write("package com.ex; class Extra {}")
elif mode == "never":
    t = t.replace("return a - b;", "return a - b")
elif mode == "js-never":
    t = t.replace("return a + b;", "return (a + b;")
open(calc, "w", encoding="utf-8").write(t)
'''

POM = """<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>
<groupId>com.ex</groupId><artifactId>calc</artifactId><version>1.0</version>
<properties><maven.compiler.release>21</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties></project>
"""
CALC_SRC = textwrap.dedent("""\
    package com.ex;

    /** 간단한 계산기 */
    public class Calc {
        public int add(int a, int b) {
            return a + b;
        }

        public int sub(int a, int b) {
            return a - b;
        }
    }
    """)


JS_PKG = json.dumps({"name": "calc", "version": "1.0.0", "private": True,
                     "scripts": {"build": "node --check calc.js && node main.js", "test": "node --test"}})
JS_CALC = "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n"
JS_MAIN = "const { add } = require('./calc');\nconsole.log(add(2, 3));\n"
JS_TEST = "const test = require('node:test');\nconst assert = require('node:assert');\nconst { add } = require('./calc');\ntest('add', () => assert.strictEqual(add(2, 3), 5));\n"


def node_ok():
    import shutil
    return bool(shutil.which("node") and shutil.which("npm"))


def build_ok():
    try:
        st = json.loads(subprocess.run([sys.executable, os.path.join(ROOT, "migrate-build.py"), "--status"], capture_output=True, text=True, encoding="utf-8", timeout=90).stdout.strip().splitlines()[-1])
        return bool(st.get("jdk21") and st.get("maven"))
    except Exception:
        return False


class AssistEditTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        d = cls.tmp.name
        cls.zip = os.path.join(d, "calc.zip")
        with zipfile.ZipFile(cls.zip, "w") as z:
            z.writestr("calc/pom.xml", POM)
            z.writestr("calc/" + CALC, CALC_SRC)
        subprocess.run([sys.executable, EXTRACT, cls.zip, os.path.join(d, "x")], check=True, capture_output=True)
        cls.tree = os.path.join(d, "x", "tree")
        cls.jszip = os.path.join(d, "js.zip")
        with zipfile.ZipFile(cls.jszip, "w") as z:
            for name, text in (("package.json", JS_PKG), ("calc.js", JS_CALC), ("main.js", JS_MAIN), ("calc.test.js", JS_TEST)):
                z.writestr("js/" + name, text)
        subprocess.run([sys.executable, EXTRACT, cls.jszip, os.path.join(d, "jx")], check=True, capture_output=True)
        cls.jstree = os.path.join(d, "jx", "tree")
        py = os.path.join(d, "fake_aider.py")
        with open(py, "w", encoding="utf-8") as f:
            f.write(FAKE)
        if os.name == "nt":
            cls.aider = os.path.join(d, "fake_aider.cmd")
            with open(cls.aider, "w") as f:
                f.write(f'@echo off\r\n"{sys.executable}" "{py}" %*\r\n')
        else:
            cls.aider = os.path.join(d, "fake_aider")
            with open(cls.aider, "w") as f:
                f.write(f'#!/bin/sh\nexec "{sys.executable}" "{py}" "$@"\n')
            os.chmod(cls.aider, 0o755)
        cls.req = os.path.join(d, "req.txt")
        with open(cls.req, "w", encoding="utf-8") as f:
            f.write("Calc 에 mul 메서드를 추가해 줘")

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def run_edit(self, mode, build_mode, rounds=2, js=False, tests=False):
        out = os.path.join(self.tmp.name, f"o-{mode}-{build_mode}")
        env = {**os.environ, "FAKE_MODE": mode, "HARNESS_AIDER": self.aider, "PYTHONIOENCODING": "utf-8"}
        r = subprocess.run([sys.executable, EDIT, self.jszip if js else self.zip, "--tree", self.jstree if js else self.tree, "--out", out,
                            "--request-file", self.req, "--files", "calc.js" if js else CALC,
                            "--model", "ollama/fake", "--mode", build_mode, "--rounds", str(rounds)] + (["--tests"] if tests else []),
                           capture_output=True, text=True, encoding="utf-8", env=env, timeout=600)
        self.assertEqual(r.returncode, 0, r.stderr)
        with open(os.path.join(out, "edit.json"), encoding="utf-8") as f:
            return json.load(f), out

    def test_no_build_edit(self):
        res, out = self.run_edit("ok", "none")
        self.assertTrue(res["ok"])
        self.assertFalse(res["built"])
        self.assertIn("빌드 없이", res["buildSkipped"])
        self.assertEqual([f["file"] for f in res["files"]], [CALC])
        with open(os.path.join(out, "changes.patch"), encoding="utf-8") as f:
            p = f.read()
        self.assertIn("+    public int mul(int a, int b) {", p)
        self.assertTrue(os.path.isfile(os.path.join(out, "changed", *CALC.split("/"))))
        self.assertFalse(os.path.exists(os.path.join(out, "src")))  # 빌드용 복사본은 지움

    def test_package_change_reverted(self):
        res, _ = self.run_edit("package", "none")
        self.assertFalse(res["ok"])
        self.assertEqual(res["files"], [])
        self.assertEqual(len(res["reverted"]), 1)
        self.assertIn("되돌렸습니다", res["reason"])

    def test_new_file_removed(self):
        res, _ = self.run_edit("newfile", "none")
        self.assertTrue(res["ok"])
        self.assertEqual(res["removedNew"], ["src/main/java/com/ex/Extra.java"])

    @unittest.skipUnless(build_ok(), "JDK 21·Maven 없음")
    def test_build_retry_then_pass(self):
        res, _ = self.run_edit("break-then-fix", "local")
        self.assertTrue(res["ok"], res)
        self.assertEqual([(x["accepted"], x["errors"]) for x in res["rounds"]], [(False, 1), (True, 0)])
        self.assertTrue(res["baselineOk"])

    @unittest.skipUnless(build_ok(), "JDK 21·Maven 없음")
    def test_build_never_passes(self):
        res, _ = self.run_edit("never", "local")
        self.assertFalse(res["ok"])
        self.assertEqual(res["after"], 1)
        self.assertTrue(res["reason"])


    @unittest.skipUnless(node_ok(), "node·npm 없음")
    def test_node_retry_then_pass_with_tests(self):
        res, out = self.run_edit("js-break-then-fix", "local", js=True, tests=True)
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["lang"], "node")
        self.assertEqual([(x["accepted"], x["errors"]) for x in res["rounds"]], [(False, 1), (True, 0)])
        self.assertEqual(res["final"]["check"], "npm run build")
        self.assertEqual(res["final"]["tests"]["run"], 1)
        with open(os.path.join(out, "calls", "msg-2.txt"), encoding="utf-8") as f:
            m2 = f.read()
        self.assertIn("calc.js:", m2)  # 오류 위치(파일:줄)를 읽어 넘김

    @unittest.skipUnless(node_ok(), "node·npm 없음")
    def test_node_never_passes(self):
        res, _ = self.run_edit("js-never", "local", js=True)
        self.assertFalse(res["ok"])


if __name__ == "__main__":
    unittest.main()
