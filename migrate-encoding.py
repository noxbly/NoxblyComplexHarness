#!/usr/bin/env python3
"""
마이그레이션 인코딩 일괄 변환 (2026-12-26, 마이그레이션 4단계) — 소스·설정·데이터 파일을 EUC-KR(CP949) 등에서 UTF-8 로.

2단계 '자동 변환'의 EUC-KR → UTF-8 규칙보다 넓고 조심스럽게:
  · 글자 파일 판별: 아는 글자 확장자(소스·설정·SQL·CSV·데이터 등) + NUL 바이트 없음. 바이너리·모르는 확장자는 그대로.
  · 인코딩 판별: ASCII · UTF-8 · UTF-8(BOM) · UTF-16(BOM) · EUC-KR(CP949) · 섞임 · 알 수 없음
  · 바꾸지 않고 이유를 알림:
      - 섞임: 같은 파일 안에 UTF-8 줄과 EUC-KR 줄이 함께 있음(어느 쪽으로 바꿔도 일부가 깨짐) — 줄 번호
      - 깨진 바이트: EUC-KR 로도 읽을 수 없는 바이트 — 줄 번호
      - 고정 길이 레코드: 줄의 바이트 길이가 거의 같음 — UTF-8 로 바꾸면 한글이 2→3바이트가 되어 자리가 어긋남
  · 선택: CSV 등에 BOM(엑셀이 UTF-8 로 열게), 줄바꿈(그대로·LF·CRLF), .properties 의 한글을 \\uXXXX 로
    (Properties.load(InputStream) 은 ISO-8859-1 로 읽어 UTF-8 한글이 깨지므로, \\uXXXX 는 어떤 방법으로 읽어도 같음)
  · 파일 안 인코딩 선언(JSP pageEncoding·charset, XML 머리글, HTML meta, pom sourceEncoding, javac -encoding)도 UTF-8 로
  · 파일 이름: UTF-8 표시 없는 zip·tar 의 CP949 한글 이름 → UTF-8
  · 알림: -Dfile.encoding=EUC-KR·MS949 같은 실행 설정(데이터 파일을 그대로 둘 거면 유지해야 할 수도 있어 자동으로 바꾸지 않음)

  python migrate-encoding.py source.zip --out outdir [--bom csv,txt] [--eol keep|lf|crlf] [--escape-properties]

결과: outdir/encoding.json, outdir/encoded.zip
"""
import argparse
import importlib.util
import json
import os
import re
import sys
import tarfile
import time
import zipfile

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.abspath(__file__))
VERSION = 1
MAX_OUT = 2 * 1024 * 1024 * 1024
MAX_TEXT = 64 * 1024 * 1024        # 데이터 파일도 다루므로 소스(2MB)보다 크게
MAX_LIST = 3000
TEXT_EXT = {
    ".java", ".kt", ".groovy", ".scala", ".jsp", ".jspf", ".jspx", ".tag", ".tld", ".html", ".htm", ".xhtml", ".js", ".css",
    ".json", ".xml", ".xsl", ".xslt", ".xsd", ".wsdl", ".properties", ".yml", ".yaml", ".conf", ".cfg", ".ini", ".config",
    ".sql", ".ddl", ".csv", ".tsv", ".txt", ".dat", ".log", ".md", ".vm", ".ftl", ".mustache", ".sh", ".ksh", ".csh",
    ".bash", ".env", ".profile", ".bat", ".cmd", ".gradle", ".kts", ".policy", ".service", ".cron", ".c", ".h", ".cpp",
    ".pc", ".cob", ".cbl", ".cpy", ".pl", ".py", ".rb", ".awk", ".sed", ".mf", ".tpl", ".jrxml", ".rpt",
}
TEXT_NAMES = {"pom.xml", "dockerfile", "makefile", "procfile", "crontab", "jvm.options", "manifest.mf", "readme", "license"}
DECL_RX = re.compile(r"(?i)(pageEncoding\s*=\s*\"|charset\s*=\s*\"?|encoding\s*=\s*[\"']|<project\.build\.sourceEncoding>\s*|(?<![\w.])-encoding\s+|options\.encoding\s*=\s*['\"]|<encoding>\s*)(euc-kr|euc_kr|euckr|ksc5601|ks_c_5601-1987|ms949|x-windows-949|cp949|utf-16(?:le|be)?)\b")
RUNTIME_RX = re.compile(r"(?i)-Dfile\.encoding=(euc-kr|euc_kr|euckr|ksc5601|ms949|x-windows-949|cp949)\b|-Dsun\.jnu\.encoding=(euc-kr|ms949|cp949)\b")
HANGUL_UTF8 = re.compile(rb"[\xea-\xed][\x80-\xbf][\x80-\xbf]")


def safe_name(name):
    name = re.sub(r"^(\./)+", "", name.replace("\\", "/")).lstrip("/")
    if not name or re.match(r"^[A-Za-z]:", name) or any(p in ("..", "") for p in name.split("/")):
        return None
    return name


def members(path):
    """(이름, 데이터, 이름을 CP949 에서 고쳤는지) — 심볼릭 링크·장치 파일은 건너뜀"""
    if zipfile.is_zipfile(path):
        try:
            z = zipfile.ZipFile(path)
        except (UnicodeDecodeError, zipfile.BadZipFile):
            raise SystemExit("압축 파일 안 파일 이름을 읽을 수 없습니다(UTF-8 표시가 있는데 UTF-8 이 아님) — 압축을 다시 만들어 올리세요.")
        with z:
            for i in z.infolist():
                if i.is_dir() or (i.external_attr >> 16) & 0o170000 == 0o120000:
                    continue
                name, fixed = i.filename, False
                if not i.flag_bits & 0x800 and not name.isascii():
                    try:
                        raw = name.encode("cp437")
                        try:
                            name = raw.decode("utf-8")
                        except UnicodeDecodeError:
                            name, fixed = raw.decode("cp949"), True
                    except (UnicodeEncodeError, UnicodeDecodeError):
                        pass
                yield name, i.file_size, (lambda i=i: z.read(i)), fixed
        return
    try:
        t = tarfile.open(path, "r:*", encoding="utf-8", errors="surrogateescape")
    except tarfile.TarError:
        raise SystemExit("zip 또는 tar(.tar·.tar.gz·.tgz) 파일이 아닙니다.")
    with t:
        for m in t:
            if not m.isfile():
                continue
            name, fixed = m.name, False
            if re.search(r"[\udc80-\udcff]", name):
                try:
                    name, fixed = name.encode("utf-8", "surrogateescape").decode("cp949"), True
                except UnicodeDecodeError:
                    pass
            yield name, m.size, (lambda m=m: t.extractfile(m).read()), fixed


def is_text_name(name):
    base = name.lower().rsplit("/", 1)[-1]
    ext = os.path.splitext(base)[1]
    return ext in TEXT_EXT or base in TEXT_NAMES or base.startswith(("crontab", "readme"))


def detect(b):
    """(인코딩, 글자 또는 None, 문제 줄 [(줄, 내용)])"""
    if b.startswith(b"\xef\xbb\xbf"):
        try:
            return "utf-8-bom", b[3:].decode("utf-8"), []
        except UnicodeDecodeError:
            return "unknown", None, []
    if b.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return "utf-16", b.decode("utf-16"), []
        except UnicodeDecodeError:
            return "unknown", None, []
    if b"\x00" in b[:8192]:
        return "binary", None, []
    if b.isascii():
        return "ascii", b.decode("ascii"), []
    try:
        return "utf-8", b.decode("utf-8"), []
    except UnicodeDecodeError:
        pass
    # 줄마다: UTF-8 한글 줄과 UTF-8 이 아닌 줄이 함께 있으면 섞임
    utf8_lines, bad_lines, broken = [], [], []
    for n, line in enumerate(b.split(b"\n"), 1):
        if line.isascii():
            continue
        try:
            line.decode("utf-8")
            if HANGUL_UTF8.search(line):
                utf8_lines.append(n)
        except UnicodeDecodeError:
            bad_lines.append(n)
            try:
                line.decode("cp949")
            except UnicodeDecodeError:
                broken.append((n, line.decode("cp949", "replace")[:120]))
    if utf8_lines and bad_lines:
        return "mixed", None, [(n, "UTF-8") for n in utf8_lines[:5]] + [(n, "EUC-KR") for n in bad_lines[:5]]
    if broken:
        return "broken", None, broken[:10]
    try:
        return "euc-kr", b.decode("cp949"), []
    except UnicodeDecodeError:
        return "broken", None, []


def fixed_width(b):
    """줄 바이트 길이가 거의 같은(고정 길이 레코드) 파일인지 — 줄 20개 이상, 90% 가 같은 길이, 한글 포함"""
    lines = [x.rstrip(b"\r") for x in b.split(b"\n") if x.strip()]
    if len(lines) < 20:
        return None
    lens = {}
    for x in lines:
        lens[len(x)] = lens.get(len(x), 0) + 1
    ln, cnt = max(lens.items(), key=lambda kv: kv[1])
    if cnt >= len(lines) * 0.9 and ln >= 20 and not all(x.isascii() for x in lines):
        return ln
    return None


def escape_props(text):
    out, n = [], 0
    for ch in text:
        if ord(ch) > 0x7e:
            n += 1
            if ord(ch) > 0xffff:
                b = ch.encode("utf-16-be")
                out.append("\\u%04x\\u%04x" % (int.from_bytes(b[:2], "big"), int.from_bytes(b[2:], "big")))
            else:
                out.append("\\u%04x" % ord(ch))
        else:
            out.append(ch)
    return "".join(out), n


def sample(text):
    for i, line in enumerate(text.splitlines(), 1):
        if re.search(r"[가-힣]", line):
            return {"line": i, "text": line.strip()[:160]}
    return None


def run(src, out, bom_ext, eol, esc_props):
    t0 = time.time()
    os.makedirs(out, exist_ok=True)
    counts = {k: 0 for k in ("ascii", "utf-8", "utf-8-bom", "utf-16", "euc-kr", "mixed", "broken", "binary", "unknown")}
    files, warnings = [], []
    sm = {"files": 0, "text": 0, "converted": 0, "already": 0, "skipped": 0, "bom": 0, "escaped": 0, "decls": 0, "renamed": 0, "eol": 0, "fixedWidth": 0}
    total = 0
    tmp = os.path.join(out, "encoded.zip.tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for raw_name, size, read, renamed in members(src):
            name = safe_name(raw_name)
            if not name:
                continue
            total += size
            if total > MAX_OUT:
                raise SystemExit("압축을 푼 크기가 너무 큽니다(2GB 초과).")
            data = read()
            sm["files"] += 1
            if renamed:
                sm["renamed"] += 1
            rec = None
            new = data
            if is_text_name(name) and size <= MAX_TEXT:
                sm["text"] += 1
                enc, text, probs = detect(data)
                counts[enc] = counts.get(enc, 0) + 1
                ext = os.path.splitext(name.lower())[1]
                if enc in ("mixed", "broken", "unknown", "binary"):
                    if enc != "binary":
                        sm["skipped"] += 1
                        why = {"mixed": "UTF-8 줄과 EUC-KR 줄이 섞여 있어 바꾸지 않았습니다 — 줄을 확인해 한쪽으로 맞추세요.",
                               "broken": "EUC-KR 로도 읽을 수 없는 바이트가 있어 바꾸지 않았습니다(다른 인코딩이거나 바이너리).",
                               "unknown": "인코딩을 알 수 없어 바꾸지 않았습니다."}[enc]
                        rec = {"file": name, "from": enc, "action": "skipped", "reason": why, "lines": [{"line": n, "text": s} for n, s in probs]}
                else:
                    fw = fixed_width(data) if enc == "euc-kr" else None
                    if fw:
                        sm["skipped"] += 1
                        sm["fixedWidth"] += 1
                        rec = {"file": name, "from": enc, "action": "skipped", "reason": "고정 길이 레코드 파일로 보여 바꾸지 않았습니다(줄마다 {n}바이트) — UTF-8 로 바꾸면 한글이 2→3바이트가 되어 자리가 어긋납니다. 읽는 프로그램이 EUC-KR 로 읽게 하세요.", "vars": {"n": fw}, "sample": sample(text)}
                    else:
                        cur = text
                        notes = []
                        cur, k = DECL_RX.subn(lambda m: m.group(1) + "UTF-8", cur)
                        if k:
                            sm["decls"] += k
                            notes.append({"t": "인코딩 선언 {n}곳 → UTF-8", "v": {"n": k}})
                        if esc_props and ext == ".properties":
                            cur, k = escape_props(cur)
                            if k:
                                sm["escaped"] += 1
                                notes.append({"t": "한글 {n}자를 \\uXXXX 로", "v": {"n": k}})
                        if eol in ("lf", "crlf"):
                            want = "\n" if eol == "lf" else "\r\n"
                            c2 = cur.replace("\r\n", "\n")
                            if eol == "crlf":
                                c2 = c2.replace("\n", "\r\n")
                            if c2 != cur:
                                sm["eol"] += 1
                                notes.append({"t": "줄바꿈 → {e}", "v": {"e": eol.upper()}})
                                cur = c2
                        add_bom = ext.lstrip(".") in bom_ext
                        new = (b"\xef\xbb\xbf" if add_bom else b"") + cur.encode("utf-8")
                        if add_bom and enc != "utf-8-bom":
                            sm["bom"] += 1
                            notes.append({"t": "BOM 붙임", "v": {}})
                        if enc == "utf-8-bom" and not add_bom and ext in (".java", ".properties", ".xml", ".jsp", ".sh", ".ksh"):
                            notes.append({"t": "BOM 뺌(javac·셸에서 문제가 되어)", "v": {}})
                        elif enc == "utf-8-bom" and not add_bom:
                            new = b"\xef\xbb\xbf" + cur.encode("utf-8")  # 다른 파일은 BOM 유지
                        if new != data:
                            if enc in ("euc-kr", "utf-16"):
                                sm["converted"] += 1
                            rec = {"file": name, "from": enc, "action": "converted" if enc in ("euc-kr", "utf-16") else "edited", "notes": notes, "sample": sample(cur) if enc in ("euc-kr", "utf-16") else None}
                        elif enc not in ("ascii",):
                            sm["already"] += 1
                    for m in RUNTIME_RX.finditer(text or ""):
                        ln = (text or "")[: m.start()].count("\n") + 1
                        warnings.append({"file": name, "line": ln, "text": m.group(0)})
            if rec and len(files) < MAX_LIST:
                files.append(rec)
            z.writestr(name, new)
    os.replace(tmp, os.path.join(out, "encoded.zip"))
    order = {"skipped": 0, "converted": 1, "edited": 2}
    files.sort(key=lambda f: (order.get(f["action"], 3), f["file"]))
    res = {"version": VERSION, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "options": {"bom": sorted(bom_ext), "eol": eol, "escapeProperties": esc_props},
           "summary": sm, "counts": counts, "files": files, "runtime": warnings[:200], "seconds": round(time.time() - t0, 2)}
    p = os.path.join(out, "encoding.json")
    with open(p + ".tmp", "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    os.replace(p + ".tmp", p)
    print(f"MIGRATE_ENCODING files={sm['files']} converted={sm['converted']} skipped={sm['skipped']} renamed={sm['renamed']} seconds={res['seconds']}")
    return 0


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="마이그레이션 인코딩 일괄 변환")
    ap.add_argument("archive")
    ap.add_argument("--out", required=True)
    ap.add_argument("--bom", default="", help="BOM 을 붙일 확장자(쉼표, 예: csv)")
    ap.add_argument("--eol", choices=("keep", "lf", "crlf"), default="keep")
    ap.add_argument("--escape-properties", action="store_true", help=".properties 의 한글을 \\uXXXX 로")
    a = ap.parse_args()
    bom = {x.strip().lower().lstrip(".") for x in a.bom.split(",") if x.strip()}
    return run(a.archive, a.out, bom, a.eol, a.escape_properties)


if __name__ == "__main__":
    sys.exit(main())
