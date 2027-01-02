#!/usr/bin/env python3
"""
마이그레이션 남은 오류 고치기 (2026-12-26, 마이그레이션 3단계) — JDK 21 빌드에서 남은 컴파일 오류를 코더 모델(aider)로 고친다.

  1) 변환한 결과(또는 원본)를 풀고 JDK 21 로 컴파일(migrate-build.py 의 build_tree — 컨테이너, 또는 신뢰한 이 PC 빌드)
  2) 오류가 난 Java 파일만 골라(오류 많은 순, 한 번에 --files 개) 모델에게 "이 오류만 고쳐" 라고 맡김
     · 건너뜀: Java 가 아닌 파일, UTF-8 이 아닌 파일, 너무 큰 파일, 의존성이 없어 생긴 오류(package … does not exist)
     · 파일마다 확인: 내용을 40% 넘게 지웠거나 package 선언을 바꿨으면 바로 되돌림, 새로 만든 파일은 지움
  3) 다시 컴파일해서 받아들일지 정함 — 빌드 성공, 오류 수가 줄었음, 또는 "고친 파일의 오류가 줄고 고친 클래스 때문에
     다른 파일에 새 오류가 생기지 않음"(javac 는 문법 오류가 있으면 거기서 멈춰서 고치고 나면 다른 오류가 새로 보일 수 있음)
     → 아니면 그 회차에 고친 파일을 모두 되돌리고, 같은 모델이 두 번 못 고치면 다음(더 큰) 모델로
  4) 컴파일이 되면(선택) 테스트까지 한 번 실행 — 테스트 실패는 모델로 고치지 않음(테스트를 바꿔 통과시키는 일을 막으려고)

모델: 하네스 사다리(.viz-harness.json ladder, 없으면 harness.py CODER_LADDER) — 기본은 로컬(ollama/) 모델만.
      클라우드 모델은 --allow-cloud 일 때만(소스 코드가 밖으로 나감).

  python migrate-repair.py converted.zip --out repairdir --mode container|local [--rounds 4] [--files 5] [--tests] [--allow-cloud]
  python migrate-repair.py --status          # aider·모델 목록(JSON 한 줄)

결과: repairdir/repair.json, repaired.zip(받아들인 수정이 있을 때), repair.log, progress.json(진행 중), calls/(모델 호출 지시문·로그)
"""
import argparse
import difflib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import time
import zipfile

sys.dont_write_bytecode = True   # harness.py 를 불러와도 __pycache__ 를 건드리지 않게
ROOT = os.path.dirname(os.path.abspath(__file__))
VERSION = 1
MAX_FILE = 200 * 1024            # 모델에게 맡길 파일 하나 크기 상한
MAX_ERRS_PER_FILE = 20
MAX_DIFF = 60_000
SHRINK_LIMIT = 0.6               # 고친 뒤 줄 수가 처음의 60% 아래면 "너무 많이 지움" → 되돌림
FAILS_PER_MODEL = 2              # 한 모델이 연속으로 못 고치면 다음 모델로
SKIP_DIRS = {".git", "node_modules", "target", "build", ".gradle", ".idea"}
# 코드로 바꿀 수 있는 JDK 내부 패키지 — 그 밖의 "package X does not exist" 는 의존성 문제라 모델에게 맡기지 않음
JDK_INTERNAL = ("sun.", "com.sun.")
PKG_MISSING = re.compile(r"package ([\w.]+) does not exist")


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, file))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


B = _load("migrate_build", "migrate-build.py")
_H = None


def H():
    """harness.py (aider 찾기·사다리·Ollama) — 필요할 때만 불러옴"""
    global _H
    if _H is None:
        argv = sys.argv
        sys.argv = [argv[0]]
        try:
            _H = _load("viz_harness", "harness.py")
        finally:
            sys.argv = argv
    return _H


def is_local(model):
    return model.startswith(("ollama/", "ollama_chat/")) and not H().is_cloud_model(model)


def ladder():
    return H().configured_ladder() or list(H().CODER_LADDER)


def status():
    return {"ok": True, "aider": bool(H().find_aider()), "models": [{"id": m, "local": is_local(m)} for m in ladder()]}


def fmt(tpl, v=None):
    """화면은 틀(tpl)+값(vars)을 받아 번역한 뒤 채움 — 기록(log)에는 한국어로 채운 글"""
    out = tpl
    for k, x in (v or {}).items():
        out = out.replace("{" + k + "}", str(x))
    return out


# ── 파일 ────────────────────────────────────────────────────────────────
def read_text(path):
    """(글자, 인코딩) — UTF-8(ASCII 포함)만. 아니면 (None, None)"""
    try:
        with open(path, "rb") as f:
            b = f.read()
    except OSError:
        return None, None
    bom = b.startswith(b"\xef\xbb\xbf")
    try:
        return b[3:].decode("utf-8") if bom else b.decode("utf-8"), "utf-8-sig" if bom else "utf-8"
    except UnicodeDecodeError:
        return None, None


def write_text(path, text, enc):
    with open(path, "wb") as f:
        f.write(text.encode(enc))


def list_files(src):
    out = set()
    for dirpath, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for n in files:
            out.add(os.path.relpath(os.path.join(dirpath, n), src).replace("\\", "/"))
    return out


def same_newlines(new, old):
    """모델(aider)이 줄바꿈을 바꿔 쓰면(Windows 에서 LF → CRLF) diff 가 파일 전체가 됨 → 처음 파일의 줄바꿈·끝 줄바꿈으로"""
    nl = "\r\n" if old.count("\r\n") * 2 > old.count("\n") else "\n"
    new = new.replace("\r\n", "\n")
    if nl == "\r\n":
        new = new.replace("\n", "\r\n")
    if old.endswith("\n") and not new.endswith("\n"):
        new += nl
    elif not old.endswith("\n") and new.endswith(nl):
        new = new[: -len(nl)]
    return new


IMPORT_LINE = re.compile(r"^\s*(import\s+[\w.*]+\s*;|package\s+[\w.]+\s*;)?\s*$")


def far_edits(old, new, err_lines, near=3):
    """오류 줄(±near)에서 떨어진 곳을 바꾼 묶음 수 — import·빈 줄만 바꾼 것은 셈하지 않음(검토 안내용)"""
    a, b = old.splitlines(), new.splitlines()
    n = 0
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        if all(IMPORT_LINE.match(x) for x in a[i1:i2] + b[j1:j2]):
            continue
        lo, hi = i1 + 1, max(i2, i1 + 1)       # 바뀐 처음 파일의 줄 범위(1부터)
        if not any(lo - near <= ln <= hi + near for ln in err_lines):
            n += 1
    return n


def package_of(text):
    m = re.search(r"^\s*package\s+([\w.]+)\s*;", text, re.M)
    return m.group(1) if m else None


def class_names(text):
    return set(re.findall(r"\b(?:class|interface|enum|record)\s+([A-Z]\w*)", text))


def archive_entries(archive):
    """압축 파일 안의 (경로, 바이트) — safe_extract 와 같은 기준으로 위험한 항목은 건너뜀"""
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as z:
            for i in z.infolist():
                n = i.filename.replace("\\", "/")
                if i.is_dir() or n.startswith("/") or re.match(r"^[A-Za-z]:", n) or ".." in n.split("/"):
                    continue
                if (i.external_attr >> 16) & 0o170000 == 0o120000:
                    continue
                yield n, z.read(i)
    else:
        with tarfile.open(archive, "r:*") as t:
            for m in t:
                n = m.name.replace("\\", "/")
                if not m.isfile() or n.startswith("/") or ".." in n.split("/"):
                    continue
                with t.extractfile(m) as f:
                    yield n, f.read()


def write_zip(archive, out_zip, replace):
    """원본 압축의 항목 그대로 + 고친 파일만 바꿔서 zip (빌드 산출물·모델이 만든 파일은 들어가지 않음)"""
    tmp = out_zip + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in archive_entries(archive):
            z.writestr(n, replace.get(n, data))
    os.replace(tmp, out_zip)


# ── 오류 분류 ───────────────────────────────────────────────────────────
def group_errors(errors):
    g = {}
    for e in errors:
        g.setdefault(e["file"], []).append(e)
    return g


def skip_reason(src, file, errs):
    """모델에게 맡기지 않을 이유 (틀, 값) — 맡겨도 되면 None"""
    if not file.endswith(".java"):
        return "Java 파일이 아니라 모델로 고치지 않습니다.", {}
    if "/target/" in f"/{file}" or "/generated" in file:
        return "빌드가 만든 파일이라 고치지 않습니다.", {}
    p = os.path.join(src, file)
    if not os.path.isfile(p):
        return "파일을 찾지 못했습니다.", {}
    if os.path.getsize(p) > MAX_FILE:
        return "파일이 너무 커서(200KB 초과) 모델에게 맡기지 않습니다.", {}
    if read_text(p)[0] is None:
        return "UTF-8 파일이 아니라 모델에게 맡기지 않습니다(자동 변환의 'EUC-KR 파일 → UTF-8' 규칙을 먼저 적용하세요).", {}
    for e in errs:
        m = PKG_MISSING.search(e["msg"])
        if m and not m.group(1).startswith(JDK_INTERNAL):
            return "의존성이 없어 생긴 오류입니다(package {pkg}) — 빌드 파일에 의존성을 추가하세요.", {"pkg": m.group(1)}
    return None


def err_keys(errors, files=None):
    """줄 번호는 고치면 바뀌므로 (파일, 메시지) 로 비교"""
    return {(e["file"], e["msg"]) for e in errors if files is None or e["file"] in files}


def judge(prev, nb, edited, edited_classes):
    """다시 빌드한 결과를 받아들일지 — (받아들임, 이유 틀, 값)"""
    if nb["ok"]:
        return True, "빌드 성공", {}
    if not nb["errors"]:
        return False, "컴파일 오류가 아닌 이유로 빌드가 실패해 되돌렸습니다.", {}
    pe, ne = len(prev["errors"]), len(nb["errors"])
    if ne < pe:
        return True, "오류 {a} → {b}", {"a": pe, "b": ne}
    pe_ed = sum(1 for e in prev["errors"] if e["file"] in edited)
    ne_ed = sum(1 for e in nb["errors"] if e["file"] in edited)
    if ne_ed >= pe_ed:
        return False, "고친 파일의 오류가 줄지 않아 되돌렸습니다({a} → {b}).", {"a": pe_ed, "b": ne_ed}
    new_other = [e for e in nb["errors"] if e["file"] not in edited and (e["file"], e["msg"]) not in err_keys(prev["errors"])]
    names = [c for c in edited_classes if c]
    blame = [e for e in new_other if any(re.search(rf"\b{re.escape(c)}\b", e["msg"]) for c in names)]
    if blame:
        return False, "고친 클래스 때문에 다른 파일에 새 오류가 생겨 되돌렸습니다({file}).", {"file": blame[0]["file"]}
    return True, "고친 파일의 오류 {a} → {b} (컴파일이 더 진행되어 다른 파일의 오류가 새로 보임)", {"a": pe_ed, "b": ne_ed}


# ── 모델 호출 ───────────────────────────────────────────────────────────
def prompt(file, errs, text):
    lines = text.splitlines()
    rows = []
    for e in errs[:MAX_ERRS_PER_FILE]:
        code = lines[e["line"] - 1].strip() if 0 < e["line"] <= len(lines) else ""
        rows.append(f"- {e['line']}행{(' ' + str(e['col']) + '열') if e.get('col') else ''}: {e['msg']}" + (f"\n    {e['line']} | {code[:200]}" if code else ""))
    more = f"\n(그 밖에 {len(errs) - MAX_ERRS_PER_FILE}곳 더)" if len(errs) > MAX_ERRS_PER_FILE else ""
    return (
        f"{file} 은 JDK 1.8 로 만든 Java 프로젝트를 JDK 21 로 옮기는 중인 파일이야. JDK 21 로 컴파일하면 아래 오류가 나. 이 오류들만 고쳐 줘.\n\n"
        "규칙:\n"
        "- 오류가 난 곳만 고치고, 관계없는 줄·주석·서식·import 순서는 그대로 둬.\n"
        "- package 선언, 클래스 이름, public·protected 메서드의 이름·매개변수·반환형은 바꾸지 마(다른 파일이 이 파일을 씀).\n"
        "- 코드를 지우거나 주석으로 막아서 오류를 없애지 마. 같은 동작을 하는 JDK 21 표준 API 로 바꿔. "
        "JDK 21 에 대신할 것이 아예 없는 호출(예: Runtime.runFinalizersOnExit)만 그 호출 한 줄을 지우고, 그 자리에 '// JDK 21 에서 없어져 지움: <원래 코드>' 주석을 남겨.\n"
        "- 결과 값·예외·글자 인코딩·줄바꿈 같은 동작이 바뀌지 않게 해(예: BASE64Encoder.encodeBuffer 는 끝에 줄바꿈이 붙음).\n"
        "- '_' 를 변수 이름으로 쓴 곳은 뜻이 드러나는 다른 이름으로 바꿔.\n"
        "- 이 파일 하나만 고치고, 다른 파일은 만들거나 고치지 마.\n\n"
        f"[JDK 21 컴파일 오류]\n" + "\n".join(rows) + more + "\n"
    )


# ── 8단계: 테스트 실패 원인 고치기 ─────────────────────────────────────
# 테스트는 원래(옮기기 전) 동작의 기준이라 읽기만 하고, 실패에 걸린 소스 파일만 모델에게 맡김
REPORT_GLOBS = ("**/target/surefire-reports/TEST-*.xml", "**/build/test-results/**/TEST-*.xml")
FRAME_RX = re.compile(r"^\s*at\s+([\w.$]+)\.([\w$<>]+)\(([\w$]+\.(?:java|kt)):(\d+)\)", re.M)


def clear_reports(src):
    import glob as _g
    for d in _g.glob(os.path.join(src, "**", "target", "surefire-reports"), recursive=True) + _g.glob(os.path.join(src, "**", "build", "test-results"), recursive=True):
        shutil.rmtree(d, ignore_errors=True)


def test_reports(src):
    """(실패 {id: {cls, name, kind, msg, trace}}, 통과 id 집합)"""
    import glob as _g
    import xml.etree.ElementTree as ET
    failed, passed = {}, set()
    for pat in REPORT_GLOBS:
        for f in _g.glob(os.path.join(src, pat), recursive=True):
            try:
                root = ET.parse(f).getroot()
            except (ET.ParseError, OSError):
                continue
            for tc in root.iter("testcase"):
                tid = f"{tc.get('classname', '')}.{tc.get('name', '')}"
                bad = tc.find("failure") if tc.find("failure") is not None else tc.find("error")
                if bad is None:
                    if tc.find("skipped") is None:
                        passed.add(tid)
                    continue
                failed[tid] = {"cls": tc.get("classname", ""), "name": tc.get("name", ""), "kind": bad.tag,
                               "msg": (bad.get("message") or "").strip()[:500], "trace": (bad.text or "")[:6000]}
    return failed, passed


def source_index(src, kind="main"):
    """FQN → 상대 경로 (src/main/java·src/test/java 아래 .java)"""
    idx = {}
    for f in list_files(src):
        m = re.search(rf"(?:^|/)src/{kind}/(?:java|kotlin)/(.+)\.(?:java|kt)$", f)
        if m:
            idx[m.group(1).replace("/", ".")] = f
    return idx


def method_body(text, name):
    m = re.search(rf"\b(?:void|public\s+void|[\w<>\[\]]+)\s+{re.escape(name)}\s*\([^)]*\)\s*(?:throws[^{{]+)?\{{", text)
    if not m:
        return None
    depth, i = 0, m.end() - 1
    while i < len(text):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[m.start(): i + 1]
        i += 1
    return None


def test_candidates(src, fail, main_idx, test_idx):
    """실패한 테스트의 원인일 만한 소스 파일 [(파일, 줄 번호 목록)] — 스택 추적의 프로젝트 소스 → 없으면 테스트 메서드가 쓰는 클래스"""
    out = {}
    for m in FRAME_RX.finditer(fail["trace"]):
        fq = m.group(1).split("$")[0]
        if fq in main_idx:
            out.setdefault(main_idx[fq], []).append(int(m.group(4)))
    if out:
        return list(out.items())
    tf = test_idx.get(fail["cls"].split("$")[0])
    if not tf:
        return []
    text, _ = read_text(os.path.join(src, tf))
    if not text:
        return []
    body = method_body(text, fail["name"].split("(")[0].split("[")[0]) or ""
    pkg = package_of(text) or ""
    imports = dict((x.rsplit(".", 1)[1], x) for x in re.findall(r"^\s*import\s+([\w.]+)\s*;", text, re.M))
    for simple in dict.fromkeys(re.findall(r"\b([A-Z]\w+)\b", body)):
        fq = imports.get(simple) or (f"{pkg}.{simple}" if pkg else simple)
        if fq in main_idx:
            out.setdefault(main_idx[fq], [])
    return list(out.items())


def original_text(archive, rel):
    """옮기기 전 원본 압축에서 같은 경로(또는 같은 파일 이름 하나뿐이면 그것)의 글 — 없으면 None"""
    if not archive or not os.path.isfile(archive):
        return None
    base = rel.rsplit("/", 1)[-1]
    same, by_name = None, []
    try:
        for n, data in archive_entries(archive):
            if n == rel or n.endswith("/" + rel):
                same = data
                break
            if n.rsplit("/", 1)[-1] == base:
                by_name.append(data)
    except Exception:
        return None
    data = same if same is not None else (by_name[0] if len(by_name) == 1 else None)
    if data is None or len(data) > MAX_FILE:
        return None
    for enc in ("utf-8", "cp949"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            pass
    return None


# 옛 JDK API 의 정확한 동작 — 원본(또는 지금 코드)에 있으면 지시문에 넣음 (작은 모델은 이런 세부를 모름)
LEGACY_HINTS = [
    (r"\.encodeBuffer\s*\(", "sun.misc.BASE64Encoder.encodeBuffer(b): MIME 형식으로 76자마다 '\\n' 을 넣고 마지막에도 '\\n' 을 붙임(빈 입력이면 \"\"). "
     "JDK 21 에서 같은 결과: b.length == 0 ? \"\" : Base64.getMimeEncoder(76, new byte[] {'\\n'}).encodeToString(b) + \"\\n\""),
    (r"\bBASE64Encoder\b[^\n]*\.encode\s*\(|new\s+BASE64Encoder\(\)\.encode\s*\(", "sun.misc.BASE64Encoder.encode(b): 76자마다 '\\n'(마지막엔 없음) — Base64.getMimeEncoder(76, new byte[] {'\\n'}).encodeToString(b)"),
    (r"\.decodeBuffer\s*\(", "sun.misc.BASE64Decoder.decodeBuffer(s): 줄바꿈·공백이 섞인 글도 읽음 — Base64.getMimeDecoder().decode(s) (getDecoder() 는 줄바꿈이 있으면 실패)"),
    (r"getTimeZone\(\s*\"(KST|ROK)\"", "TimeZone.getTimeZone(\"KST\") 는 알 수 없는 ID 라 GMT(0)가 됨 — 서울은 \"Asia/Seoul\""),
    (r"\.getBytes\(\s*\)|new\s+String\(\s*\w+\s*\)|new\s+(FileReader|FileWriter|InputStreamReader|OutputStreamWriter|PrintStream)\(", "JDK 18 부터 기본 문자 집합이 UTF-8 — 옛 서버(EUC-KR)와 같게 하려면 Charset 을 명시(StandardCharsets.UTF_8 또는 Charset.forName(\"EUC-KR\"))"),
    (r"new\s+Locale\s*\(\s*\"(iw|ji|in)\"", "JDK 17 부터 Locale 의 옛 언어 코드(iw·ji·in)가 새 코드(he·yi·id)로 바뀜"),
    (r"SimpleDateFormat|DateTimeFormatter", "JDK 9 부터 날짜·숫자 형식에 CLDR 로캘 데이터를 씀 — 옛 결과가 필요하면 -Djava.locale.providers=COMPAT 또는 패턴을 명시"),
]


def legacy_hints(*texts):
    t = "\n".join(x for x in texts if x)
    return [h for rx, h in LEGACY_HINTS if re.search(rx, t)]


def test_prompt(file, text, fails, tests_shown, original=None, last=None):
    rows = []
    for f, lines in fails:
        frame = f" (이 파일 {', '.join(map(str, sorted(set(lines))[:5]))}행에서)" if lines else ""
        rows.append(f"- {f['cls'].rsplit('.', 1)[-1]}.{f['name']}{frame}: {f['msg'][:300] or f['kind']}")
    return (
        f"{file} 은 JDK 1.8 프로젝트를 JDK 21·새 라이브러리 판으로 옮긴 소스야. 옮긴 뒤 아래 테스트가 실패해.\n"
        "테스트는 옮기기 전의 올바른 동작을 나타내므로 테스트는 바꾸지 말고(읽기 전용으로 같이 보여 줌), "
        f"{file} 을 고쳐서 옮기기 전과 같은 동작이 되게 해.\n\n"
        "규칙:\n"
        "- 테스트를 통과시키려고 테스트의 기대값이나 특정 입력을 코드에 그대로 박아 넣지 마(일반적인 동작으로 고쳐).\n"
        "- package 선언, 클래스 이름, public·protected 메서드의 이름·매개변수·반환형은 바꾸지 마.\n"
        "- 원인과 관계없는 줄·주석·서식은 그대로 둬.\n"
        "- 옮기면서 바뀐 JDK·라이브러리 동작(기본 인코딩 UTF-8, 시간대 이름, Base64 줄바꿈, 로캘, Jackson·Hibernate 기본값 등)이 원인인지 먼저 생각해.\n"
        "- 이 파일 하나만 고치고, 다른 파일은 만들거나 고치지 마.\n\n"
        "[실패한 테스트]\n" + "\n".join(rows) + "\n\n"
        "[테스트 코드 일부]\n" + tests_shown[:3000] + "\n"
        + (f"\n[참고 — 옮기기 전 이 파일(이때는 테스트가 통과했음)]\n{original[:3500]}\n" if original and original != text else "")
        + ("\n[참고 — 옛 JDK API 의 정확한 동작]\n" + "\n".join("- " + h for h in legacy_hints(original, text)) + "\n" if legacy_hints(original, text) else "")
        + (f"\n[지난번 시도 — 되돌림]\n아래처럼 바꿨지만 여전히 실패했어: {last[1][:300]}\n{last[0][:1500]}\n같은 방법을 되풀이하지 말고 다른 방법으로 고쳐.\n" if last else "")
    )


def hardcoded(old, new, test_texts):
    """새로 들어간 문자열 상수가 테스트 코드에만 있던 값이면 — 기대값을 박아 넣은 것으로 봄"""
    added = set(re.findall(r'"([^"\\\n]{3,})"', new)) - set(re.findall(r'"([^"\\\n]{3,})"', old))
    for lit in added:
        if any(f'"{lit}"' in t for t in test_texts):
            return lit
    return None


def run_aider(model, src, file, message, calls, n, timeout, reads=()):
    aider = H().find_aider()
    msg_path = os.path.join(calls, f"msg-{n}.txt")
    with open(msg_path, "w", encoding="utf-8") as f:
        f.write(message)
    log_path = os.path.join(calls, f"aider-{n}.log")
    lines = len(read_text(os.path.join(src, file))[0].splitlines())
    cmd = [*H().aider_argv(aider), "--model", model, "--message-file", msg_path, "--file", file, "--yes-always",
           "--no-auto-commits", "--no-show-model-warnings", "--no-suggest-shell-commands", "--no-check-update",
           "--no-pretty", "--no-stream", "--no-git", "--analytics-disable", "--no-show-release-notes",
           "--no-detect-urls", "--no-fancy-input", "--encoding", "utf-8", "--map-tokens", "0", "--max-chat-history-tokens", "1000000",
           # 큰 파일은 고칠 곳만 바꾸는 형식, 작은 파일은 통째로 다시 쓰는 형식(작은 모델은 이쪽이 안정적)
           "--edit-format", "whole" if lines <= 400 else "diff",
           "--chat-history-file", os.path.join(calls, f"chat-{n}.md"), "--input-history-file", os.path.join(calls, "input.history"),
           "--no-restore-chat-history"] + H().no_think_args(model, calls) + [x for r in reads for x in ("--read", r)]
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "OLLAMA_API_BASE": os.environ.get("OLLAMA_API_BASE", H().OLLAMA_URL)}
    t0 = time.time()
    kw = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
    with open(log_path, "w", encoding="utf-8") as lf:
        p = subprocess.Popen(cmd, cwd=src, stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT, env=env, **kw)
        try:
            rc = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            B.kill_tree(p)
            p.wait()
            return None, round(time.time() - t0, 1)
    return rc, round(time.time() - t0, 1)


def fix_tests_loop(a, src, final, build, models, res, touched, originals, calls, note, progress, t0, log):
    """테스트 실패 → 원인 파일을 모델로 고치고 다시 테스트. 실패가 줄고 통과하던 테스트가 새로 실패하지 않을 때만 받아들임"""
    failed, passed = test_reports(src)
    res["testsBefore"] = {"failed": len(failed), "run": len(failed) + len(passed), "ids": sorted(failed)[:50]}
    res["testRounds"] = []
    if not failed:
        res["testStop"] = "테스트 보고서를 찾지 못해 테스트 실패를 고칠 수 없습니다(빌드 로그를 확인하세요)."
        return final
    main_idx, test_idx = source_index(src, "main"), source_index(src, "test")
    test_texts = [read_text(os.path.join(src, f))[0] or "" for f in test_idx.values()]
    rung, fails_n = 0, 0
    last_try = {}   # 파일 → (되돌린 diff, 그때 실패 메시지)
    for rnd in range(1, a.rounds + 1):
        if time.time() - t0 > a.budget:
            res["testStop"] = ("시간 상한({n}분)을 넘겨 더 고치지 않았습니다.", {"n": a.budget // 60})
            break
        model = models[rung]
        by_file = {}
        for tid, f in failed.items():
            for file, lines in test_candidates(src, f, main_idx, test_idx):
                by_file.setdefault(file, []).append((f, lines))
        if not by_file:
            res["testStop"] = "실패한 테스트의 원인 소스를 찾지 못했습니다(스택 추적에 프로젝트 소스가 없고 테스트 메서드가 쓰는 클래스도 못 찾음)."
            break
        pick = sorted(by_file.items(), key=lambda kv: (-len(kv[1]), kv[0]))[: a.files]
        rec = {"n": rnd, "model": model, "before": len(failed), "after": None, "accepted": False, "note": None, "vars": {}, "files": [], "seconds": 0}
        tr = time.time()
        before_files = list_files(src)
        test_hash = {f: read_text(os.path.join(src, f))[0] for f in test_idx.values()}
        saved, edited = {}, []
        for file, fl in pick:
            p = os.path.join(src, file)
            text, enc = read_text(p)
            if text is None:
                continue
            saved[file] = (text, enc)
            originals.setdefault(file, (text, enc))
            tfiles = sorted({test_idx.get(f["cls"].split("$")[0]) for f, _ in fl} - {None})
            shown = ""
            for f, _ in fl:
                tf = test_idx.get(f["cls"].split("$")[0])
                if tf:
                    shown += (method_body(read_text(os.path.join(src, tf))[0] or "", f["name"].split("(")[0]) or "") + "\n"
            res["calls"] += 1
            progress(step="model", round=rnd, model=model, file=file, errors=len(failed))
            note(f"테스트 {rnd}회차 · {model} · {file} (실패 {len(fl)}개)")
            orig = original_text(a.original, file)
            rc, secs = run_aider(model, src, file, test_prompt(file, text, fl, shown, orig, last_try.get(file)), calls, res["calls"], a.aider_timeout, reads=tfiles)
            fr = {"file": file, "errors": len(fl), "result": None, "seconds": secs, "call": res["calls"]}
            new, _ = read_text(p)
            if new is not None and new != text:
                fixed_nl = same_newlines(new, text)
                if fixed_nl != new:
                    new = fixed_nl
                    write_text(p, new, enc)
            lit = hardcoded(text, new, test_texts) if new and new != text else None
            if rc is None:
                fr["result"] = "timeout"
            elif new is None:
                fr["result"], fr["note"], fr["vars"] = "reverted", "고친 파일을 UTF-8 로 읽을 수 없어 되돌렸습니다.", {}
            elif new == text:
                fr["result"] = "unchanged"
            elif len(text.splitlines()) > 20 and len(new.splitlines()) < len(text.splitlines()) * SHRINK_LIMIT:
                fr["result"], fr["note"], fr["vars"] = "reverted", "파일 내용을 너무 많이 지워서 되돌렸습니다({a}줄 → {b}줄).", {"a": len(text.splitlines()), "b": len(new.splitlines())}
            elif package_of(new) != package_of(text):
                fr["result"], fr["note"], fr["vars"] = "reverted", "package 선언을 바꿔서 되돌렸습니다.", {}
            elif lit:
                fr["result"], fr["note"], fr["vars"] = "reverted", "테스트의 기대값(\"{v}\")을 코드에 그대로 넣은 것으로 보여 되돌렸습니다.", {"v": lit[:40]}
            else:
                fr["result"] = "edited"
                edited.append(file)
            if fr["result"] in ("reverted", "timeout") and new != text:
                write_text(p, text, enc)
            rec["files"].append(fr)
            log.write(f"  → {fr['result']} ({secs}초)\n")
        for extra in sorted(list_files(src) - before_files):
            if "/target/" not in f"/{extra}" and "/build/" not in f"/{extra}":
                try:
                    os.remove(os.path.join(src, extra))
                except OSError:
                    pass
        for tf, t in test_hash.items():   # 테스트는 절대 바뀌면 안 됨(읽기 전용으로만 넘기지만 한 번 더)
            if read_text(os.path.join(src, tf))[0] != t and t is not None:
                write_text(os.path.join(src, tf), t, "utf-8")
                rec["files"].append({"file": tf, "errors": 0, "result": "reverted", "seconds": 0, "call": -len(rec["files"]) - 1,
                                     "note": "테스트 파일을 바꿔서 되돌렸습니다(테스트는 읽기 전용).", "vars": {}})
                log.write(f"  테스트 파일이 바뀌어 되돌림: {tf}\n")
        accepted = False
        if edited:
            note(f"테스트 {rnd}회차 다시 테스트 (고친 파일 {len(edited)}개)")
            progress(step="tests", round=rnd, model=model, file=None)
            clear_reports(src)
            nb = build(tests=True)
            if nb["errors"]:
                why, wv = "고친 뒤 컴파일 오류가 나서 되돌렸습니다.", {}
            else:
                nf, npass = test_reports(src)
                broke = sorted(set(nf) & passed)
                if nb["ok"] or (len(nf) < len(failed) and not broke):
                    accepted = True
                    # 한 회차에 여러 파일을 고쳤으면 파일마다 따짐 — 이 파일의 실패 테스트가 하나도 안 풀렸으면 그 파일만 되돌림
                    if not nb["ok"] and len(edited) > 1:
                        own = {file: {f"{f['cls']}.{f['name']}" for f, _ in fl} for file, fl in pick}
                        useless = [f for f in edited if own.get(f) and own[f] <= set(nf)]
                        if useless and len(useless) < len(edited):
                            for f in useless:
                                write_text(os.path.join(src, f), *saved[f])
                                edited.remove(f)
                                for fr in rec["files"]:
                                    if fr["file"] == f and fr["result"] == "edited":
                                        fr["result"], fr["note"], fr["vars"] = "rolledback", "이 파일이 맡은 테스트는 여전히 실패해 이 파일만 되돌렸습니다.", {}
                            clear_reports(src)
                            nb2 = build(tests=True)
                            nf2, npass2 = ({}, set()) if nb2["errors"] else test_reports(src)
                            if not nb2["errors"] and len(nf2) <= len(nf) and not (set(nf2) & passed):
                                nb, nf, npass = nb2, nf2, npass2
                    why, wv = ("테스트 실패 {a} → {b}", {"a": len(failed), "b": len(nf)}) if not nb["ok"] else ("테스트 모두 통과", {})
                    failed, passed, final = nf, npass | passed - set(nf), nb
                elif broke:
                    why, wv = "통과하던 테스트가 새로 실패해서 되돌렸습니다({t}).", {"t": broke[0].rsplit(".", 2)[-2] + "." + broke[0].rsplit(".", 1)[-1]}
                else:
                    why, wv = "테스트 실패가 줄지 않아 되돌렸습니다({a} → {b}).", {"a": len(failed), "b": len(nf)}
            rec.update(after=len(failed), note=why, vars=wv)
            for fr in rec["files"]:
                if fr["result"] == "edited":
                    fr["result"] = "fixed" if accepted else "rolledback"
            if accepted:
                for f in edited:
                    t = touched.setdefault(f, {"rounds": [], "models": [], "far": 0})
                    t["rounds"].append(f"T{rnd}")
                    if model not in t["models"]:
                        t["models"].append(model)
            else:
                msg = "; ".join(v["msg"][:150] for v in (test_reports(src)[0].values() if not nb["errors"] else [])) or (nb["errors"][0]["msg"] if nb["errors"] else "")
                for f in edited:
                    cur_t = read_text(os.path.join(src, f))[0] or ""
                    d = "".join(difflib.unified_diff(saved[f][0].splitlines(keepends=True), cur_t.splitlines(keepends=True), n=1))
                    last_try[f] = (d, msg or fmt(why, wv))
                    write_text(os.path.join(src, f), *saved[f])
        else:
            rec.update(after=len(failed), note="모델이 파일을 고치지 못했습니다.")
        rec["accepted"] = accepted
        rec["seconds"] = round(time.time() - tr, 1)
        res["testRounds"].append(rec)
        note(f"테스트 {rnd}회차 결과: {'받아들임' if accepted else '되돌림'} — {fmt(rec['note'], rec['vars'])}")
        if final["ok"]:
            break
        if accepted:
            fails_n = 0
        else:
            fails_n += 1
            if fails_n >= FAILS_PER_MODEL:
                rung, fails_n = rung + 1, 0
                if rung >= len(models):
                    res["testStop"] = "사다리의 모든 모델이 남은 테스트 실패를 고치지 못했습니다."
                    break
    else:
        if not final["ok"]:
            res["testStop"] = ("반복 횟수 상한({n}회)까지 고쳤지만 테스트 실패가 남았습니다.", {"n": a.rounds})
    res["testsAfter"] = {"failed": len(failed), "ids": sorted(failed)[:50]}
    return final   # 마지막으로 받아들인 테스트 결과(되돌린 회차의 결과는 쓰지 않음)


# ── 본체 ────────────────────────────────────────────────────────────────
def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="마이그레이션 남은 컴파일 오류를 모델로 고치기")
    ap.add_argument("archive", nargs="?")
    ap.add_argument("--out")
    ap.add_argument("--mode", choices=("container", "local"), help="빌드 방식 (웹이 권한을 확인하고 넘김)")
    ap.add_argument("--rounds", type=int, default=4, help="고치기→다시 빌드 반복 횟수 상한")
    ap.add_argument("--files", type=int, default=5, help="한 회차에 모델에게 맡길 파일 수")
    ap.add_argument("--tests", action="store_true", help="컴파일이 되면 마지막에 테스트까지 실행")
    ap.add_argument("--original", help="(8단계) 옮기기 전 원본 압축 — 테스트 실패를 고칠 때 같은 파일의 옛 코드를 참고로 보여 줌")
    ap.add_argument("--fix-tests", action="store_true", help="(8단계) 테스트가 실패하면 원인 소스를 모델로 고침 — 테스트는 바꾸지 않음, --tests 와 함께")
    ap.add_argument("--allow-cloud", action="store_true", help="클라우드 모델도 씀(소스 코드가 밖으로 나감)")
    ap.add_argument("--models", help="사다리 대신 이 모델들만(쉼표로) — 시험·수동 실행용, 로컬·클라우드 거르기는 똑같이")
    ap.add_argument("--build-timeout", type=int, default=900)
    ap.add_argument("--aider-timeout", type=int, default=int(os.environ.get("HARNESS_AIDER_TIMEOUT", 600)))
    ap.add_argument("--budget", type=int, default=3600, help="전체 시간 상한(초) — 넘으면 새 회차를 시작하지 않음")
    ap.add_argument("--status", action="store_true")
    a = ap.parse_args()
    if a.status:
        print(json.dumps(status(), ensure_ascii=False))
        return 0
    if not a.archive or not a.out or not a.mode:
        ap.error("압축 파일·--out·--mode 가 필요합니다")
    a.rounds = max(1, min(a.rounds, 10))
    a.files = max(1, min(a.files, 20))
    os.makedirs(a.out, exist_ok=True)
    calls = os.path.join(a.out, "calls")
    os.makedirs(calls, exist_ok=True)
    t0 = time.time()
    all_models = [m.strip() for m in a.models.split(",") if m.strip()] if a.models else ladder()
    models = [m for m in all_models if a.allow_cloud or is_local(m)]
    bst = B.status()
    res = {"version": VERSION, "ok": False, "compiled": False, "kind": a.mode, "tool": None, "root": None,
           "models": models, "allowCloud": a.allow_cloud, "withTests": a.tests, "before": None, "after": None,
           "rounds": [], "files": [], "skipped": [], "final": None, "reason": None, "seconds": 0, "calls": 0}
    prog = {"step": "prepare", "round": 0, "rounds": a.rounds, "model": None, "file": None, "errors": None, "before": None}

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
        p = os.path.join(a.out, "repair.json")
        with open(p + ".tmp", "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
        os.replace(p + ".tmp", p)
        try:
            os.remove(os.path.join(a.out, "progress.json"))
        except OSError:
            pass
        print(f"MIGRATE_REPAIR ok={res['ok']} compiled={res['compiled']} before={res['before']} after={res['after']} "
              f"changed={len(res['files'])} rounds={len(res['rounds'])} seconds={res['seconds']}")
        return 0

    if not models:
        return finish("쓸 수 있는 로컬 모델이 없습니다(사다리가 모두 클라우드 모델) — 클라우드 모델 사용을 허용하거나 환경설정에서 사다리에 ollama/ 모델을 넣으세요.")
    if not H().find_aider():
        return finish("aider 를 찾지 못했습니다 — 설치: python -m pip install aider-install 후 aider-install")
    if a.mode == "container" and not B.container_cli():
        return finish("컨테이너(docker·podman)가 없어 빌드 확인을 할 수 없습니다.")

    src = os.path.join(a.out, "src")
    with open(os.path.join(a.out, "repair.log"), "w", encoding="utf-8") as log:
        def note(text):
            log.write(f"\n### {time.strftime('%H:%M:%S')} {text}\n")
            log.flush()

        def build(tests=False):
            r = {"kind": a.mode, "tool": None, "root": None}
            tb = time.time()
            B.build_tree(src, r, a.mode, tests, a.build_timeout, log, bst)
            r["seconds"] = round(time.time() - tb, 1)
            r["withTests"] = tests
            return r

        progress(step="extract")
        B.safe_extract(a.archive, src)
        originals = {}      # 처음 내용(받아들인 파일의 diff 기준)
        touched = {}        # 파일 → {rounds, models}
        enc_of = {}
        note("처음 빌드")
        progress(step="build")
        cur = build()
        res.update(tool=cur["tool"], root=cur["root"], before=len(cur["errors"]))
        progress(step="build", errors=len(cur["errors"]), before=len(cur["errors"]))
        if cur["ok"] and not (a.tests and a.fix_tests):
            res.update(ok=True, compiled=True, after=0, final=cur)
            return finish("이미 JDK 21 로 컴파일됩니다 — 고칠 오류가 없습니다.")
        if not cur["ok"] and not cur["errors"]:
            res.update(after=0, final=cur)
            return finish(cur.get("reason") or "컴파일 오류가 아닌 이유로 빌드가 실패해 모델로 고칠 수 없습니다(빌드 로그를 확인하세요).")

        rung, fails = 0, 0
        stop = None
        for rnd in range(1, (0 if cur["ok"] else a.rounds) + 1):
            if time.time() - t0 > a.budget:
                stop = ("시간 상한({n}분)을 넘겨 더 고치지 않았습니다.", {"n": a.budget // 60})
                break
            model = models[rung]
            groups = group_errors(cur["errors"])
            skipped = {}
            fixable = []
            for f, es in groups.items():
                why = skip_reason(src, f, es)
                if why:
                    skipped[f] = why
                else:
                    fixable.append((f, es))
            res["skipped"] = [{"file": f, "reason": r[0], "vars": r[1], "errors": len(groups[f])} for f, r in skipped.items()]
            if not fixable:
                stop = "모델에게 맡길 수 있는 오류가 없습니다(아래 남은 오류의 '건너뜀' 이유를 참고하세요)."
                break
            fixable.sort(key=lambda x: (-len(x[1]), x[0]))
            pick = fixable[: a.files]
            if is_local(model):
                H().ollama_unload_others(model.split("/", 1)[1])   # CPU·RAM 16GB PC 에서 이전 모델과 함께 올라가 죽지 않게
            rec = {"n": rnd, "model": model, "before": len(cur["errors"]), "after": None, "accepted": False, "note": None, "vars": {}, "files": [], "seconds": 0}
            tr = time.time()
            before_files = list_files(src)
            saved = {}
            edited = []
            for f, es in pick:
                p = os.path.join(src, f)
                text, enc = read_text(p)
                saved[f] = (text, enc)
                originals.setdefault(f, (text, enc))
                res["calls"] += 1
                progress(step="model", round=rnd, model=model, file=f, errors=len(cur["errors"]))
                note(f"{rnd}회차 · {model} · {f} (오류 {len(es)}곳)")
                rc, secs = run_aider(model, src, f, prompt(f, es, text), calls, res["calls"], a.aider_timeout)
                fr = {"file": f, "errors": len(es), "result": None, "seconds": secs, "call": res["calls"]}
                new, _ = read_text(p)
                if new is not None and new != text:
                    fixed_nl = same_newlines(new, text)
                    if fixed_nl != new:
                        new = fixed_nl
                        write_text(p, new, enc)
                if rc is None:
                    fr["result"] = "timeout"
                elif new is None:
                    fr["result"] = "reverted"
                    fr["note"], fr["vars"] = "고친 파일을 UTF-8 로 읽을 수 없어 되돌렸습니다.", {}
                elif new == text:
                    fr["result"] = "unchanged"
                elif len(text.splitlines()) > 20 and len(new.splitlines()) < len(text.splitlines()) * SHRINK_LIMIT:
                    fr["result"] = "reverted"
                    fr["note"], fr["vars"] = "파일 내용을 너무 많이 지워서 되돌렸습니다({a}줄 → {b}줄).", {"a": len(text.splitlines()), "b": len(new.splitlines())}
                elif package_of(new) != package_of(text):
                    fr["result"] = "reverted"
                    fr["note"], fr["vars"] = "package 선언을 바꿔서 되돌렸습니다.", {}
                else:
                    fr["result"] = "edited"
                    fr["far"] = far_edits(text, new, [e["line"] for e in es])
                    edited.append(f)
                if fr["result"] in ("reverted", "timeout") and new != text:
                    write_text(p, text, enc)
                rec["files"].append(fr)
                log.write(f"  → {fr['result']} ({secs}초){' — ' + fmt(fr['note'], fr.get('vars')) if fr.get('note') else ''}\n")
            # 모델이 새로 만든 파일은 빌드에 섞이지 않게 지움
            for extra in sorted(list_files(src) - before_files):
                try:
                    os.remove(os.path.join(src, extra))
                    log.write(f"  모델이 만든 파일 지움: {extra}\n")
                except OSError:
                    pass
            accepted = False
            if edited:
                note(f"{rnd}회차 다시 빌드 (고친 파일 {len(edited)}개)")
                progress(step="build", round=rnd, model=model, file=None)
                nb = build()
                classes = set()
                for f in edited:
                    classes |= class_names(saved[f][0])
                accepted, why, wv = judge(cur, nb, set(edited), classes)
                rec.update(after=len(nb["errors"]), note=why, vars=wv)
                for fr in rec["files"]:
                    if fr["result"] != "edited":
                        continue
                    if not accepted:
                        fr["result"] = "rolledback"
                    else:
                        left = sum(1 for e in nb["errors"] if e["file"] == fr["file"])
                        fr["result"] = "fixed" if left == 0 else "partial"
                        fr["left"] = left
                if accepted:
                    cur = nb
                    far = {fr["file"]: fr.get("far", 0) for fr in rec["files"]}
                    for f in edited:
                        t = touched.setdefault(f, {"rounds": [], "models": [], "far": 0})
                        t["far"] += far.get(f, 0)
                        t["rounds"].append(rnd)
                        if model not in t["models"]:
                            t["models"].append(model)
                else:
                    for f in edited:
                        write_text(os.path.join(src, f), *saved[f])
            else:
                rec.update(after=len(cur["errors"]), note="모델이 파일을 고치지 못했습니다.")
            rec["accepted"] = accepted
            rec["seconds"] = round(time.time() - tr, 1)
            res["rounds"].append(rec)
            note(f"{rnd}회차 결과: {'받아들임' if accepted else '되돌림'} — {fmt(rec['note'], rec['vars'])}")
            progress(step="judge", round=rnd, errors=len(cur["errors"]))
            if cur["ok"]:
                break
            if accepted:
                fails = 0
            else:
                fails += 1
                if fails >= FAILS_PER_MODEL:
                    rung, fails = rung + 1, 0
                    if rung >= len(models):
                        stop = "사다리의 모든 모델이 남은 오류를 고치지 못했습니다."
                        break
        else:
            if not cur["ok"]:
                stop = ("반복 횟수 상한({n}회)까지 고쳤지만 오류가 남았습니다.", {"n": a.rounds})

        if not cur["ok"]:   # 건너뛴 파일은 마지막으로 받아들인 빌드 기준
            g = group_errors(cur["errors"])
            res["skipped"] = [{"file": f, "reason": r[0], "vars": r[1], "errors": len(es)} for f, es in g.items() for r in [skip_reason(src, f, es)] if r]
        else:
            res["skipped"] = []
        res["compiled"] = bool(cur["ok"])
        res["after"] = len(cur["errors"]) if not cur["ok"] else 0
        final = cur
        if cur["ok"] and a.tests:
            note("마지막 확인: 테스트까지 실행")
            progress(step="tests", file=None)
            clear_reports(src)
            final = build(tests=True)
            if a.fix_tests and not final["ok"] and not final["errors"]:
                final = fix_tests_loop(a, src, final, build, models, res, touched, originals, calls, note, progress, t0, log)
        res["final"] = final
        res["ok"] = bool(final["ok"])
        # 받아들인 수정 → diff·zip
        replace = {}
        for f, info in sorted(touched.items()):
            old, enc = originals[f]
            new, _ = read_text(os.path.join(src, f))
            if new is None or new == old:
                continue
            d = "".join(difflib.unified_diff(old.splitlines(keepends=True), new.splitlines(keepends=True), f"a/{f}", f"b/{f}", n=2))
            adds = sum(1 for x in d.splitlines() if x.startswith("+") and not x.startswith("+++"))
            dels = sum(1 for x in d.splitlines() if x.startswith("-") and not x.startswith("---"))
            if len(d) > MAX_DIFF:
                d = d[:MAX_DIFF] + "\n… (너무 길어 줄임)\n"
            res["files"].append({"file": f, "diff": d, "adds": adds, "dels": dels, "rounds": info["rounds"], "models": info["models"], "far": info["far"]})
            with open(os.path.join(src, f), "rb") as fh:
                replace[f] = fh.read()
        if replace:
            progress(step="zip")
            write_zip(a.archive, os.path.join(a.out, "repaired.zip"), replace)
        if res["ok"]:
            stop = None
        elif cur["ok"] and a.tests and a.fix_tests:
            stop = res.get("testStop") or "테스트 실패가 남았습니다 — 바뀐 동작인지 직접 확인하세요."
        elif cur["ok"] and a.tests:
            stop = "컴파일은 되지만 테스트가 실패합니다 — 테스트 실패는 모델로 고치지 않습니다(동작이 바뀌었는지 직접 확인하세요)."
        return finish(*stop) if isinstance(stop, tuple) else finish(stop)


if __name__ == "__main__":
    sys.exit(main())
