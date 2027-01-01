#!/usr/bin/env python3
"""
코드 어시스턴트 ① 묻기 (2026-12-31) — 올린 프로젝트 압축을 '읽을 수 있는 소스 파일'만 풀어 둔다.

  python assist-extract.py <압축 파일> <풀 폴더>

- 코드를 실행하지 않는다(읽기 전용 질문용). 위험한 경로(절대 경로·..·드라이브 문자)·링크는 건너뜀.
- 빌드 결과·의존성 폴더(.git·node_modules·target·build 등)와 바이너리(앞 8KB 에 NUL), 1MB 넘는 파일은 건너뜀.
- 파일 2만 개·풀린 합계 300MB 를 넘으면 거기서 멈추고 '잘림'으로 표시.
- 결과: <풀 폴더>/tree/ 아래 파일들 + <풀 폴더>/index.json
  {"files":[{"path":"src/A.java","size":123,"lines":10}], "skipped":{"binary":n,"large":n,"dir":n,"unsafe":n}, "truncated":false}
마지막 줄에 위 요약 JSON 을 한 줄로 출력(웹이 읽음). 실패하면 종료 코드 1 + 한국어 오류.
"""
import json
import os
import re
import shutil
import sys
import tarfile
import zipfile

MAX_FILE = 1024 * 1024
MAX_FILES = 20000
MAX_TOTAL = 300 * 1024 * 1024
SKIP_DIRS = {".git", ".svn", ".hg", "node_modules", "target", "build", "dist", "out", ".gradle", ".idea", ".vscode",
             "__pycache__", ".next", ".nuxt", "bin", "obj", ".mvn", "vendor", "coverage", ".venv", "venv"}
BIN_EXT = {".class", ".jar", ".war", ".ear", ".zip", ".gz", ".tgz", ".tar", ".7z", ".rar", ".png", ".jpg", ".jpeg", ".gif",
           ".webp", ".ico", ".bmp", ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".exe", ".dll", ".so",
           ".dylib", ".o", ".a", ".lib", ".pyc", ".woff", ".woff2", ".ttf", ".otf", ".eot", ".mp3", ".mp4", ".mov", ".avi"}


def bad_name(n):
    return n.startswith("/") or re.match(r"^[A-Za-z]:", n) is not None or ".." in n.split("/")


def skip_reason(n, size):
    parts = n.split("/")
    if any(p in SKIP_DIRS for p in parts[:-1]):
        return "dir"
    if os.path.splitext(parts[-1])[1].lower() in BIN_EXT:
        return "binary"
    if size > MAX_FILE:
        return "large"
    return None


def entries(archive):
    """(이름, 크기, 여는 함수, 링크인가) — 폴더는 뺌"""
    if zipfile.is_zipfile(archive):
        z = zipfile.ZipFile(archive)
        for i in z.infolist():
            if i.is_dir():
                continue
            name = i.filename
            if not (i.flag_bits & 0x800):  # UTF-8 표시가 없으면 cp437 로 읽힌 이름 — 한국 Windows 압축(cp949) 복원 시도
                try:
                    name = name.encode("cp437").decode("cp949")
                except (UnicodeEncodeError, UnicodeDecodeError):
                    pass
            link = (i.external_attr >> 16) & 0o170000 == 0o120000
            yield name, i.file_size, (lambda i=i: z.open(i)), link
    else:
        t = tarfile.open(archive, "r:*")
        for m in t:
            if m.isdir():
                continue
            yield m.name, m.size, (lambda m=m: t.extractfile(m)), not m.isfile()


def common_prefix(names):
    """모든 파일이 폴더 하나 안에 있으면(myproj/…) 그 폴더를 뺌 — 트리가 한 단계 얕아짐"""
    tops = {n.split("/", 1)[0] for n in names}
    if len(tops) == 1 and all("/" in n for n in names):
        return next(iter(tops)) + "/"
    return ""


def main():
    for st in (sys.stdout, sys.stderr):  # Windows 기본(cp949) 대신 UTF-8 — 웹·시험이 UTF-8 로 읽음
        try:
            st.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    if len(sys.argv) != 3:
        print("사용법: assist-extract.py <압축 파일> <풀 폴더>", file=sys.stderr)
        return 2
    archive, dest = sys.argv[1], sys.argv[2]
    tree = os.path.join(dest, "tree")
    if os.path.exists(tree):
        shutil.rmtree(tree)
    os.makedirs(tree)
    tree_abs = os.path.abspath(tree)
    skipped = {"binary": 0, "large": 0, "dir": 0, "unsafe": 0}
    files, total, truncated = [], 0, False
    try:
        items = list(entries(archive))
    except (zipfile.BadZipFile, tarfile.TarError, OSError) as e:
        print(f"압축 파일을 읽지 못했습니다: {e}", file=sys.stderr)
        return 1
    names = [n.replace("\\", "/") for n, _, _, _ in items]
    prefix = common_prefix([n for n in names if not bad_name(n)])
    for (raw, size, opener, link), n in zip(items, names):
        if link or bad_name(n):
            skipped["unsafe"] += 1
            continue
        rel = n[len(prefix):] if prefix and n.startswith(prefix) else n
        if not rel:
            continue
        why = skip_reason(rel, size)
        if why:
            skipped[why] += 1
            continue
        if len(files) >= MAX_FILES or total + size > MAX_TOTAL:
            truncated = True
            break
        p = os.path.abspath(os.path.join(tree, rel))
        if not p.startswith(tree_abs + os.sep):
            skipped["unsafe"] += 1
            continue
        src = opener()
        if src is None:
            skipped["unsafe"] += 1
            continue
        with src:
            data = src.read(MAX_FILE + 1)
        if len(data) > MAX_FILE:
            skipped["large"] += 1
            continue
        if b"\0" in data[:8192]:
            skipped["binary"] += 1
            continue
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as out:
            out.write(data)
        total += len(data)
        lines = data.count(b"\n") + (1 if data and not data.endswith(b"\n") else 0)
        files.append({"path": rel, "size": len(data), "lines": lines})
    files.sort(key=lambda f: f["path"].lower())
    summary = {"files": files, "skipped": skipped, "truncated": truncated, "bytes": total}
    with open(os.path.join(dest, "index.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False)
    if not files:
        print("읽을 수 있는 소스 파일이 없습니다(바이너리·빌드 결과만 있거나 빈 압축).", file=sys.stderr)
        return 1
    print(json.dumps({"files": len(files), "bytes": total, "skipped": skipped, "truncated": truncated}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
