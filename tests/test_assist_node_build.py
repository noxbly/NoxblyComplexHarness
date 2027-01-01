"""assist-node-build.py (코드 어시스턴트 Node 빌드 확인, 2027-01-01) 오류·테스트 요약 읽기 시험 — python -m unittest tests/test_assist_node_build.py"""
import importlib.util
import os
import sys
import unittest

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("assist_node_build", os.path.join(ROOT, "assist-node-build.py"))
N = importlib.util.module_from_spec(spec)
spec.loader.exec_module(N)
R = r"C:\w\proj\web"


class ParseTest(unittest.TestCase):
    def one(self, text):
        e = N.parse_errors(text, R, "web")
        self.assertEqual(len(e), 1, e)
        return e[0]

    def test_tsc_both_formats(self):
        e = N.parse_errors("src/cart.ts(14,5): error TS2339: Property 'foo' does not exist.\nsrc/main.ts(3,1): error TS2304: Cannot find name 'x'.", R, "web")
        self.assertEqual([(x["file"], x["line"], x["col"]) for x in e], [("web/src/cart.ts", 14, 5), ("web/src/main.ts", 3, 1)])
        self.assertEqual(self.one("src/cart.ts:14:5 - error TS2339: Property 'foo' does not exist.")["msg"], "TS2339: Property 'foo' does not exist.")

    def test_bundlers(self):
        self.assertEqual(self.one("./src/app/page.tsx:12:4\nType error: Property 'x' does not exist.\n")["file"], "web/src/app/page.tsx")
        self.assertEqual(self.one('✘ [ERROR] Expected ";" but found "}"\n\n    src/main.ts:7:2:\n')["line"], 7)
        self.assertEqual(self.one("ERROR in ./src/index.js 5:10\nModule parse failed: Unexpected token (5:10)\n")["col"], 10)

    def test_node_check_absolute_path(self):
        e = self.one(R + "\\src\\a.js:3\n  return (a * b;\n         ^\n\nSyntaxError: Unexpected token ';'\n")
        self.assertEqual((e["file"], e["line"], e["msg"]), ("web/src/a.js", 3, "SyntaxError: Unexpected token ';'"))

    def test_test_summaries(self):
        self.assertEqual(N.parse_tests("Tests:       1 failed, 3 passed, 4 total")["run"], 4)
        self.assertEqual(N.parse_tests(" Tests  1 failed | 4 passed (5)")["failures"], 1)
        self.assertEqual(N.parse_tests("ℹ tests 2\nℹ pass 1\nℹ fail 1"), {"run": 2, "failures": 1, "errors": 0, "skipped": 0})
        self.assertEqual(N.parse_tests("# tests 3\n# pass 3\n# fail 0")["run"], 3)
        self.assertIsNone(N.parse_tests("nothing"))


if __name__ == "__main__":
    unittest.main()
