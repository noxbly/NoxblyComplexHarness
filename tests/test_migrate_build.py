"""migrate-build.py 빠진 의존성·Gradle 테스트 결과 읽기 시험 (2027-01-01) — python -m unittest tests/test_migrate_build.py"""
import importlib.util
import os
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("migrate_build", os.path.join(ROOT, "migrate-build.py"))
B = importlib.util.module_from_spec(spec)
spec.loader.exec_module(B)


class MissingTest(unittest.TestCase):
    def test_coordinates(self):
        line = "offline mode and the artifact %s has not been downloaded from it before.\n"
        text = line % "org.slf4j:slf4j-api:jar:1.7.36" * 2 + line % "io.netty:netty-x:jar:linux-aarch_64:4.1.1"
        self.assertEqual(B.missing_artifacts(text), ["org.slf4j:slf4j-api:1.7.36:jar", "io.netty:netty-x:4.1.1:jar:linux-aarch_64"])
        self.assertEqual(B.missing_artifacts("[ERROR] cannot find symbol"), [])


class GradleTests(unittest.TestCase):
    def test_counts_all_modules(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(B.gradle_tests(d), (None, []))
            for mod, body in (("a", '<testcase classname="x.A" name="ok()"/><testcase classname="x.A" name="bad()"><failure message="expected 1">t</failure></testcase>'),
                              ("b", '<testcase classname="x.B" name="s()"><skipped/></testcase><testcase classname="x.B" name="e()"><error message="boom"/></testcase>')):
                p = os.path.join(d, mod, "build", "test-results", "test")
                os.makedirs(p)
                with open(os.path.join(p, "TEST-x.xml"), "w", encoding="utf-8") as f:
                    f.write(f"<testsuite>{body}</testsuite>")
            tests, failed = B.gradle_tests(d)
            self.assertEqual(tests, {"run": 4, "failures": 1, "errors": 1, "skipped": 1})
            self.assertEqual(failed, [{"test": "x.A.bad()", "msg": "expected 1"}, {"test": "x.B.e()", "msg": "boom"}])


if __name__ == "__main__":
    unittest.main()
