#!/usr/bin/env python3
"""
migrate-patch.py — 마이그레이션 단계 결과를 원본 대비 git 패치(.patch)로 만든다 (2026-12-26, 사용자 요청)

  python migrate-patch.py <원본 압축> <단계 결과 압축> --out <x.patch> [--label "Boot 3.5 올리기"]

원래 저장소 맨 위에서 `git apply --check x.patch` → `git apply x.patch` 로 적용하는 용도.
· 바뀐 파일·새 파일만 넣는다. 결과에 없는 원본 파일(안전하지 않은 경로라 빠진 것 등)은 **지우지 않고** 머리말에만 적는다
  — 패치를 적용했다가 파일이 사라지는 일을 막기 위해.
· 바이트 그대로 비교한다(latin-1 로 읽고 써서 EUC-KR·CRLF·BOM 도 원본과 똑같이) — 인코딩 변환 결과도 git apply 로 맞게 적용됨.
· 0 바이트가 든 파일(바이너리)은 패치에 넣지 않고 머리말에 적는다(변환 단계는 글자 파일만 바꿈).
· 머리말(첫 `diff --git` 앞 글)은 git apply 가 무시한다.
· 압축은 풀어 디스크에 쓰지 않는다(migrate-scan.members) — 경로는 migrate-fix 와 같은 safe_name 규칙.
"""

import argparse
import difflib
import importlib.util
import json
import os
import re
import sys

_spec = importlib.util.spec_from_file_location("migrate_scan", os.path.join(os.path.dirname(os.path.abspath(__file__)), "migrate-scan.py"))
scan_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(scan_mod)

MAX_FILE = 20 * 1024 * 1024  # 이보다 큰 파일은 비교하지 않음(변환 단계가 다루는 글자 파일보다 훨씬 큼)


def safe_name(name):
    name = re.sub(r"^(\./)+", "", name.replace("\\", "/")).lstrip("/")
    if not name or re.match(r"^[A-Za-z]:", name) or any(p in ("..", "") for p in name.split("/")):
        return None
    return name


def read_all(path):
    files, skipped = {}, []
    for name, size, read in scan_mod.members(path):
        sn = safe_name(name)
        if not sn:
            continue
        if size > MAX_FILE:
            skipped.append(sn)
            continue
        files[sn] = read(size)
    return files, skipped


def quote_path(p):
    # git 은 공백·따옴표·제어 문자·비 ASCII 가 든 경로를 "..." 로 감싸고 \ooo 로 적음
    if re.fullmatch(r"[\x21-\x7e]+", p) and '"' not in p and "\\" not in p:
        return p, False
    out = []
    for b in p.encode("utf-8"):
        c = chr(b)
        if c == '"' or c == "\\":
            out.append("\\" + c)
        elif 0x20 <= b < 0x7f:
            out.append(c)
        else:
            out.append("\\%03o" % b)
    return "".join(out), True


def hdr(prefix, p):
    q, quoted = quote_path(p)
    return f'"{prefix}{q}"' if quoted else f"{prefix}{q}"


def lines_of(data):
    return [ln for ln in re.split(r"(?<=\n)", data.decode("latin-1")) if ln]


def file_diff(name, old, new):
    """old 가 None 이면 새 파일. 바이트를 latin-1 글자로 바꿔 줄 단위 비교 → 결과도 latin-1 로 쓰면 원래 바이트."""
    # splitlines() 는 \x85·\x0c 등에서도 끊어 한글(UTF-8·EUC-KR) 바이트 중간을 자름 → git 처럼 \n 에서만 끊음
    a = lines_of(old) if old is not None else []
    b = lines_of(new)
    body = list(difflib.unified_diff(a, b, "/dev/null" if old is None else hdr("a/", name), hdr("b/", name), n=3))
    if not body:
        return ""
    out = [f"diff --git {hdr('a/', name)} {hdr('b/', name)}\n"]
    if old is None:
        out.append("new file mode 100644\n")
    out += [body[0].rstrip("\n") + "\n", body[1].rstrip("\n") + "\n"]  # --- / +++
    for ln in body[2:]:
        # 마지막 줄에 줄바꿈이 없으면 git 형식 표시를 붙임
        out.append(ln if ln.endswith("\n") else ln + "\n\\ No newline at end of file\n")
    return "".join(out)


def run(original, result, out, label):
    orig, big_o = read_all(original)
    res, big_r = read_all(result)
    changed, added, binary, missing = [], [], [], []
    chunks = []
    for name in sorted(res):
        new = res[name]
        old = orig.get(name)
        if old == new:
            continue
        if b"\0" in new or (old is not None and b"\0" in old):
            binary.append(name)
            continue
        d = file_diff(name, old, new)
        if not d:
            continue
        chunks.append(d)
        (added if old is None else changed).append(name)
    missing = sorted(n for n in orig if n not in res)
    head = [
        f"NCH 마이그레이션 패치 — {label}\n" if label else "NCH 마이그레이션 패치\n",
        f"원본: {os.path.basename(original)} / 결과: {os.path.basename(result)}\n",
        f"바뀐 파일 {len(changed)}개, 새 파일 {len(added)}개\n",
        "적용: 원래 저장소 맨 위에서  git apply --check 이파일.patch  →  git apply 이파일.patch\n",
        "  (커밋 메시지·작성자 정보가 없는 패치라 git am 이 아니라 git apply 로 적용)\n",
    ]
    if missing:
        head.append(f"결과에 없는 원본 파일 {len(missing)}개 — 지우지 않고 그대로 둠(패치에서 제외): " + ", ".join(missing[:20]) + (" …\n" if len(missing) > 20 else "\n"))
    if binary:
        head.append(f"바이너리 파일 {len(binary)}개는 패치에서 제외: " + ", ".join(binary[:20]) + (" …\n" if len(binary) > 20 else "\n"))
    if big_o or big_r:
        head.append(f"20MB 넘는 파일은 비교하지 않음: {', '.join(sorted(set(big_o + big_r))[:20])}\n")
    head.append("\n")
    tmp = out + ".tmp"
    with open(tmp, "wb") as f:  # 머리말은 한국어라 UTF-8, 본문은 원래 바이트(latin-1)
        f.write("".join(head).encode("utf-8"))
        f.write("".join(chunks).encode("latin-1"))
    os.replace(tmp, out)
    summary = {"changed": len(changed), "added": len(added), "missing": len(missing), "binary": len(binary),
               "bytes": os.path.getsize(out)}
    print(json.dumps(summary, ensure_ascii=False))
    return summary


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("original")
    ap.add_argument("result")
    ap.add_argument("--out", required=True)
    ap.add_argument("--label", default="")
    a = ap.parse_args()
    if not os.path.isfile(a.original) or not os.path.isfile(a.result):
        sys.exit("압축 파일이 없습니다.")
    run(a.original, a.result, a.out, a.label)


if __name__ == "__main__":
    main()
