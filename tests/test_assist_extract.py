"""assist-extract.py (코드 어시스턴트 ① 묻기, 2026-12-31) 시험 — python -m unittest tests/test_assist_extract.py

위험한 경로·링크·빌드 폴더·바이너리·큰 파일을 건너뛰고, 한 폴더로 감싼 압축은 그 폴더를 벗기는지 확인.
"""
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(ROOT, "assist-extract.py")


def run(archive, dest):
    return subprocess.run([sys.executable, SCRIPT, archive, dest], capture_output=True, text=True, encoding="utf-8")


class AssistExtractTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def index(self, dest):
        with open(os.path.join(dest, "index.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_zip_filters_and_prefix(self):
        z = os.path.join(self.d, "p.zip")
        with zipfile.ZipFile(z, "w") as w:
            w.writestr("myproj/src/main/java/App.java", "class App {}\n")
            w.writestr("myproj/pom.xml", "<project/>")
            w.writestr("myproj/node_modules/x/index.js", "x")
            w.writestr("myproj/target/App.class", "cafe")
            w.writestr("myproj/lib/a.jar", "jar")
            w.writestr("myproj/data.bin", b"ab\0cd")
            w.writestr("myproj/big.txt", "a" * (1024 * 1024 + 10))
            w.writestr("../evil.txt", "nope")
            link = zipfile.ZipInfo("myproj/link")
            link.external_attr = (0o120777 << 16)
            w.writestr(link, "/etc/passwd")
        dest = os.path.join(self.d, "out")
        r = run(z, dest)
        self.assertEqual(r.returncode, 0, r.stderr)
        idx = self.index(dest)
        paths = [f["path"] for f in idx["files"]]
        # ../evil.txt 가 섞여 있으면 공통 폴더가 없음 — 위험 이름은 공통 폴더 계산에서 빠지므로 myproj/ 가 벗겨져야 함
        self.assertEqual(paths, ["pom.xml", "src/main/java/App.java"])
        self.assertEqual(idx["skipped"]["dir"], 2)
        self.assertEqual(idx["skipped"]["binary"], 2)  # a.jar(확장자) + data.bin(NUL)
        self.assertEqual(idx["skipped"]["large"], 1)
        self.assertEqual(idx["skipped"]["unsafe"], 2)  # ../evil.txt + 링크
        self.assertFalse(os.path.exists(os.path.join(self.d, "evil.txt")))
        self.assertEqual(idx["files"][1]["lines"], 1)
        self.assertTrue(os.path.isfile(os.path.join(dest, "tree", "src", "main", "java", "App.java")))

    def test_tar_gz(self):
        t = os.path.join(self.d, "p.tgz")
        with tarfile.open(t, "w:gz") as w:
            for name, data in (("a/README.md", b"# hi\nline2"), ("b/x.py", b"print(1)\n")):
                info = tarfile.TarInfo(name)
                info.size = len(data)
                w.addfile(info, io.BytesIO(data))
        dest = os.path.join(self.d, "out")
        r = run(t, dest)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual([f["path"] for f in self.index(dest)["files"]], ["a/README.md", "b/x.py"])  # 최상위가 둘이라 그대로
        self.assertEqual(self.index(dest)["files"][0]["lines"], 2)

    def test_cp949_name(self):
        # 한국 Windows 압축처럼 UTF-8 표시 없이 cp949 바이트 이름(파이썬은 cp437 로 읽음)
        z = os.path.join(self.d, "k.zip")
        with zipfile.ZipFile(z, "w") as w:
            w.writestr("abcd.txt", "내용")  # 같은 길이(8바이트) 이름으로 쓴 뒤 바이트를 바꿔 넣음
        name = "문서.txt".encode("cp949")
        self.assertEqual(len(name), 8)
        with open(z, "rb") as f:
            data = f.read().replace(b"abcd.txt", name)
        with open(z, "wb") as f:
            f.write(data)
        dest = os.path.join(self.d, "out")
        r = run(z, dest)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual([f["path"] for f in self.index(dest)["files"]], ["문서.txt"])

    def test_only_binaries_fails(self):
        z = os.path.join(self.d, "b.zip")
        with zipfile.ZipFile(z, "w") as w:
            w.writestr("a.png", "png")
        r = run(z, os.path.join(self.d, "out"))
        self.assertEqual(r.returncode, 1)
        self.assertIn("소스 파일이 없습니다", r.stderr)

    def test_not_archive(self):
        p = os.path.join(self.d, "x.zip")
        with open(p, "wb") as f:
            f.write(b"not an archive")
        r = run(p, os.path.join(self.d, "out"))
        self.assertEqual(r.returncode, 1)


if __name__ == "__main__":
    unittest.main()
