#!/usr/bin/env python3
"""
마이그레이션 자동 변환 (2026-12-26, 마이그레이션 2단계) — migrate-scan.py 가 찾은 것 중
규칙으로 안전하게 바꿀 수 있는 것만 바꾼 프로젝트 사본(converted.zip)과 변경 내역(changes.json)을 만든다.

OpenRewrite 를 쓰지 않는다(12-26 사용자 결정): Java·Spring 마이그레이션 레시피가 Apache 가 아닌
Moderne Source Available License 이고, 프로젝트 Maven 을 돌려야 해서 올린 코드를 실행하기 때문.
이 변환기는 글자만 바꾸고 아무것도 실행하지 않는다. 원본 압축 파일은 그대로 둔다.

  python migrate-fix.py source.zip --out fixdir --rules fix.java-version,fix.libs,... [--targets jdk21,linux] [--boot3]

결과: fixdir/converted.zip, fixdir/changes.json { rules[], files[{file, rules[], edits, diff, encoding}], skipped[], after{...} }
after = 변환한 결과를 다시 진단한 보고서(남은 고칠 곳). 바꾼 뒤에도 빌드로 확인해야 한다(migrate-build.py).
"""
import argparse
import difflib
import importlib.util
import json
import os
import re
import sys
import time
import zipfile

sys.dont_write_bytecode = True  # 진단기를 불러올 때 __pycache__ 를 만들지 않음
_spec = importlib.util.spec_from_file_location("migrate_scan", os.path.join(os.path.dirname(os.path.abspath(__file__)), "migrate-scan.py"))
scan_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(scan_mod)

VERSION = 1
MAX_OUT = 2 * 1024 * 1024 * 1024   # 풀어 쓴 결과 합계 상한
MAX_DIFF = 60_000                  # 파일 하나 diff 글자 수
MAX_DIFF_TOTAL = 3_000_000

# 규칙 → 고쳐 주는 진단 항목(화면에서 "자동 변환 가능"을 고를 때 씀, web/lib/migration-types.ts FIX_RULES 와 같음)
FIX_RULES = {
    "fix.java-version": dict(target="jdk21", covers=["build.java"]),
    "fix.libs": dict(target="jdk21", covers=["lib.lombok", "lib.jacoco", "lib.asm", "lib.aspectj", "lib.compiler", "lib.surefire", "lib.gradle"]),
    "fix.deps": dict(target="jdk21", covers=["jdk.jaxb", "jdk.jaxws", "jdk.activation", "jdk.annotation", "jdk.nashorn"]),
    "fix.base64": dict(target="jdk21", covers=["jdk.base64"]),
    "fix.boxctor": dict(target="jdk21", covers=["jdk.boxctor"]),
    "fix.tz": dict(target="jdk21", covers=["jdk.tz"]),
    "fix.jvm": dict(target="jdk21", covers=["jvm.removed"]),
    "fix.j9": dict(target="linux", covers=["jvm.ibm"]),
    "fix.unixcmd": dict(target="linux", covers=["linux.cmd"]),
    "fix.utf8": dict(target="any", covers=["enc.euckr", "build.encoding"]),
    "fix.jakarta": dict(target="boot3", covers=["boot3.jakarta"]),
}

# 올릴 버전 — 모두 Maven Central 에 있는 확인된 버전(최신 패치는 따로 확인 권장)
LIB_TARGET = {
    "lombok": ("1.18.36", re.compile(r"^lombok$")),
    "jacoco": ("0.8.12", re.compile(r"^(org\.)?jacoco[\w.-]*$|^jacoco-maven-plugin$")),
    "asm": ("9.7", re.compile(r"^asm(-all)?$")),
    "aspectj": ("1.9.22.1", re.compile(r"^aspectj(weaver|rt|tools)$")),
    "compiler": ("3.13.0", re.compile(r"^maven-compiler-plugin$")),
    "surefire": ("3.2.5", re.compile(r"^maven-(surefire|failsafe)-plugin$")),
}
LIB_MIN = {"lombok": (1, 18, 30), "jacoco": (0, 8, 11), "asm": (9, 5), "aspectj": (1, 9, 21), "compiler": (3, 8), "surefire": (2, 22)}
GRADLE_TARGET = "8.10.2"

# 넣을 의존성 (javax 그대로 = Boot 2, jakarta = Boot 3 전환)
DEPS = {
    "jaxb": {"javax": [("javax.xml.bind", "jaxb-api", "2.3.1"), ("org.glassfish.jaxb", "jaxb-runtime", "2.3.3")],
             "jakarta": [("jakarta.xml.bind", "jakarta.xml.bind-api", "4.0.2"), ("org.glassfish.jaxb", "jaxb-runtime", "4.0.5")],
             "rx": re.compile(r"\bjavax\.xml\.bind\b"), "have": re.compile(r"jaxb-api|jakarta\.xml\.bind-api")},
    "jaxws": {"javax": [("javax.xml.ws", "jaxws-api", "2.3.1"), ("com.sun.xml.ws", "jaxws-rt", "2.3.3")], "jakarta": None,
              "rx": re.compile(r"\bjavax\.(xml\.ws|jws|xml\.soap)\b"), "have": re.compile(r"jaxws-api|jakarta\.xml\.ws-api|jaxws-rt|cxf-")},
    "activation": {"javax": [("com.sun.activation", "javax.activation", "1.2.0")], "jakarta": [("jakarta.activation", "jakarta.activation-api", "2.1.3")],
                   "rx": re.compile(r"\bjavax\.activation\b"), "have": re.compile(r"activation")},
    "annotation": {"javax": [("javax.annotation", "javax.annotation-api", "1.3.2")], "jakarta": [("jakarta.annotation", "jakarta.annotation-api", "2.1.1")],
                   "rx": re.compile(r"\bjavax\.annotation\.(PostConstruct|PreDestroy|Resource|Resources|Generated|ManagedBean|Priority|security)\b"),
                   "have": re.compile(r"javax\.annotation-api|jakarta\.annotation-api|spring-boot-starter")},
    "nashorn": {"javax": [("org.openjdk.nashorn", "nashorn-core", "15.4")], "jakarta": [("org.openjdk.nashorn", "nashorn-core", "15.4")],
                "rx": re.compile(r"jdk\.nashorn|getEngineByName\(\s*\"(nashorn|javascript|JavaScript|js|ecmascript|ECMAScript)\""), "have": re.compile(r"nashorn-core|graaljs")},
}

JAKARTA_RX = re.compile(r"\bjavax\.(servlet|persistence|validation|ws\.rs|faces|ejb|mail|websocket|inject|el|jms|batch|json|annotation\.(PostConstruct|PreDestroy|Resource|Resources|Generated|ManagedBean|Priority|security)|transaction(?!\.xa\b))\b")

REMOVED_JVM = re.compile(r"(?<![\w-])-XX:[+-]?(UseConcMarkSweepGC|UseParNewGC|CMS\w+|MaxPermSize|PermSize|PrintGCDateStamps|PrintGCTimeStamps|PrintGCApplicationStoppedTime|PrintHeapAtGC|PrintTenuringDistribution|UseGCLogFileRotation|NumberOfGCLogFiles|GCLogFileSize|AggressiveOpts|UseBiasedLocking|UseSplitVerifier|UseStringCache|UseCompressedStrings|UseAdaptiveSizePolicyWithSystemGC|PrintGCDetails)(=\S*?)?(?=[\s\"']|$)|(?<![\w-])-Xincgc(?=[\s\"']|$)|(?<![\w-])-d(32|64)(?=[\s\"']|$)")
LOGGC = re.compile(r"(?<![\w-])-Xloggc:([^\s\"']+)")
J9_MAP = [
    (re.compile(r"(?<![\w-])-Xverbosegclog:([^\s\"']+)"), lambda m: f"-Xlog:gc*:file={m.group(1)}:time,uptime"),
    (re.compile(r"(?<![\w-])-Xdisableexplicitgc(?=[\s\"']|$)"), lambda m: "-XX:+DisableExplicitGC"),
    (re.compile(r"(?<![\w-])-Xnocompressedrefs(?=[\s\"']|$)"), lambda m: "-XX:-UseCompressedOops"),
    (re.compile(r"(?<![\w-])-X(gcpolicy|shareclasses|jit|quickstart|dump|compressedrefs|lp|softrefthreshold|mxcl|aggressive)\S*?(?=[\s\"']|$)"), lambda m: ""),
]


def nl_of(text):
    return "\r\n" if "\r\n" in text else "\n"


def tidy_spaces(line_before, line_after):
    """옵션을 지운 자리의 겹친 공백만 정리 (따옴표 안 "  " → " ")"""
    if line_after == line_before:
        return line_after
    s = re.sub(r"(?<=\S)  +(?=\S)", " ", line_after)
    s = re.sub(r"(=[\"'])[ \t]+", r"\1", s)                 # 여는 따옴표 뒤
    s = re.sub(r"(?<=\S)[ \t]+([\"'])([ \t]*\r?\n?)$", r"\1\2", s)  # 줄 끝 닫는 따옴표 앞
    return s


# ── 파일별 변환 ───────────────────────────────────────────────────────────
def fix_base64(text):
    n = 0
    enc_vars = set(re.findall(r"\bBASE64Encoder\s+(\w+)\s*=\s*new\s+BASE64Encoder\(\s*\)\s*;", text))
    dec_vars = set(re.findall(r"\bBASE64Decoder\s+(\w+)\s*=\s*new\s+BASE64Decoder\(\s*\)\s*;", text))
    MIME = "Base64.getMimeEncoder(76, new byte[] {'\\n'})"  # BASE64Encoder 와 같은 76자 줄바꿈
    rules = [
        (r"\bnew\s+(sun\.misc\.)?BASE64Encoder\(\s*\)\s*\.encode\(", MIME + ".encodeToString("),
        (r"\bnew\s+(sun\.misc\.)?BASE64Decoder\(\s*\)\s*\.decodeBuffer\(", "Base64.getMimeDecoder().decode("),
        (r"\b(sun\.misc\.)?BASE64Encoder\s+(\w+)\s*=\s*new\s+(sun\.misc\.)?BASE64Encoder\(\s*\)\s*;", lambda m: f"Base64.Encoder {m.group(2)} = {MIME};"),
        (r"\b(sun\.misc\.)?BASE64Decoder\s+(\w+)\s*=\s*new\s+(sun\.misc\.)?BASE64Decoder\(\s*\)\s*;", lambda m: f"Base64.Decoder {m.group(2)} = Base64.getMimeDecoder();"),
    ]
    for pat, rep in rules:
        text, k = re.subn(pat, rep if callable(rep) else (lambda m, r=rep: r), text)
        n += k
    for v in enc_vars:
        text, k = re.subn(rf"\b{re.escape(v)}\.encode\(", f"{v}.encodeToString(", text)
        n += k
    for v in dec_vars:
        text, k = re.subn(rf"\b{re.escape(v)}\.decodeBuffer\(", f"{v}.decode(", text)
        n += k
    if n:
        text, k = re.subn(r"^[ \t]*import\s+sun\.misc\.BASE64(En|De)coder\s*;[ \t]*\r?\n", "", text, flags=re.M)
        n += k
        if not re.search(r"^\s*import\s+java\.util\.(Base64|\*)\s*;", text, re.M):
            nl = nl_of(text)
            text, k = re.subn(r"^(?=import\s)", "import java.util.Base64;" + nl, text, count=1, flags=re.M)
            if not k:
                text, k = re.subn(r"^(package\s+[\w.]+\s*;[ \t]*\r?\n)", lambda m: m.group(1) + nl + "import java.util.Base64;" + nl, text, count=1, flags=re.M)
            if not k:
                text = "import java.util.Base64;" + nl + text
    return text, n


def fix_boxctor(text):
    return re.subn(r"\bnew\s+(Integer|Long|Short|Byte|Double|Float|Boolean|Character)\s*\(", lambda m: f"{m.group(1)}.valueOf(", text)


def fix_tz(text):
    return re.subn(r"(TimeZone\.getTimeZone\(\s*)\"(KST|ROK)\"", r'\1"Asia/Seoul"', text)


def fix_jakarta(text):
    return JAKARTA_RX.subn(lambda m: "jakarta." + m.group(0)[len("javax."):], text)


def fix_jvm(text):
    n = 0
    out = []
    for line in text.splitlines(keepends=True):
        if line.lstrip().startswith("#") and not line.startswith("#!"):
            out.append(line)
            continue
        new = LOGGC.sub(lambda m: f"-Xlog:gc*:file={m.group(1)}:time,uptime", line)
        new = REMOVED_JVM.sub("", new)
        if new != line:
            n += 1
            new = tidy_spaces(line, new)
        out.append(new)
    return "".join(out), n


def fix_j9(text):
    n = 0
    out = []
    for line in text.splitlines(keepends=True):
        if line.lstrip().startswith("#") and not line.startswith("#!"):
            out.append(line)
            continue
        new = line
        for rx, rep in J9_MAP:
            new = rx.sub(rep, new)
        if new != line:
            n += 1
            new = tidy_spaces(line, new)
        out.append(new)
    return "".join(out), n


def fix_unixcmd(text):
    n = 0
    for pat, rep in [(r"(?<![\w./-])nawk(?![\w-])", "awk"), (r"/usr/xpg4/bin/(?=\w)", ""), (r"/usr/ucb/(?=\w)", ""),
                     (r"\bpsrinfo\s*\|\s*wc\s+-l\b", "nproc")]:
        text, k = re.subn(pat, rep, text)
        n += k
    return text, n


def fix_encoding_decl(text):
    """UTF-8 로 바꾼 파일 안의 인코딩 선언도 같이 (JSP pageEncoding·charset, XML 머리글)"""
    rx = r"(?i)(pageEncoding\s*=\s*\"|charset\s*=\s*\"?|encoding\s*=\s*\")(euc-kr|euc_kr|ksc5601|ks_c_5601-1987|ms949|x-windows-949|cp949)"
    return re.subn(rx, lambda m: m.group(1) + "UTF-8", text)


# ── 빌드 파일 ─────────────────────────────────────────────────────────────
def block_spans(text, tag):
    return [(m.start(), m.end()) for m in re.finditer(rf"<{tag}>.*?</{tag}>", text, re.S)]


def pom_add_deps(text, deps):
    """의존성 추가(이미 있으면 건너뜀). dependencyManagement·plugin·profile 안의 <dependencies> 는 피함"""
    deps = [d for d in deps if not re.search(rf"<artifactId>\s*{re.escape(d[1])}\s*</artifactId>", text)]
    if not deps:
        return text, []
    nl = nl_of(text)
    avoid = block_spans(text, "dependencyManagement") + block_spans(text, "plugin") + block_spans(text, "profile")
    target = next((m for m in re.finditer(r"<dependencies>", text) if not any(s <= m.start() < e for s, e in avoid)), None)
    def snippet(ind):
        body = f"{nl}{ind}<!-- NCH 마이그레이션: JDK 11 에서 빠진 모듈 -->"
        for g, a, v in deps:
            body += f"{nl}{ind}<dependency>{nl}{ind}  <groupId>{g}</groupId>{nl}{ind}  <artifactId>{a}</artifactId>{nl}{ind}  <version>{v}</version>{nl}{ind}</dependency>"
        return body
    if target:
        sib = re.match(r"[ \t]*\r?\n([ \t]*)<", text[target.end():])
        if sib:
            ind = sib.group(1)
        else:
            ls = text.rfind("\n", 0, target.start()) + 1
            ind = re.match(r"[ \t]*", text[ls:]).group(0) + "  "
        text = text[:target.end()] + snippet(ind) + text[target.end():]
    else:
        k = text.rfind("</project>")
        if k < 0:
            return text, []
        text = text[:k] + "  <dependencies>" + snippet("    ") + f"{nl}  </dependencies>{nl}" + text[k:]
    return text, [f"{g}:{a}:{v}" for g, a, v in deps]


def gradle_add_deps(text, deps):
    added = []
    m = re.search(r"^dependencies\s*\{[ \t]*\r?\n", text, re.M)
    if not m:
        return text, added
    nl = nl_of(text)
    kts = "implementation(" in text
    ins = ""
    for g, a, v in deps:
        if f":{a}:" in text or f"'{g}:{a}" in text or f'"{g}:{a}' in text:
            continue
        ins += (f'    implementation("{g}:{a}:{v}") // NCH 마이그레이션{nl}' if kts else f"    implementation '{g}:{a}:{v}' // NCH 마이그레이션{nl}")
        added.append(f"{g}:{a}:{v}")
    return text[:m.end()] + ins + text[m.end():], added


def pom_java_version(text):
    n = 0
    def num(v):
        t = scan_mod.vtuple(v)
        return t is not None and t[0] < 21
    for key in ("java.version", "maven.compiler.source", "maven.compiler.target", "maven.compiler.release", "jdk.version", "java.source.version", "java.target.version"):
        def rep(m):
            nonlocal n
            if num(m.group(2)):
                n += 1
                return f"{m.group(1)}21{m.group(3)}"
            return m.group(0)
        text = re.sub(rf"(<{re.escape(key)}>\s*)([\d.]+)(\s*</{re.escape(key)}>)", rep, text)
    # maven-compiler-plugin 안의 <source>·<target>·<release>
    def plug(m):
        nonlocal n
        body = m.group(0)
        if "maven-compiler-plugin" not in body:
            return body
        def r2(x):
            nonlocal n
            if num(x.group(2)):
                n += 1
                return f"{x.group(1)}21{x.group(3)}"
            return x.group(0)
        return re.sub(r"(<(?:source|target|release)>\s*)([\d.]+)(\s*</(?:source|target|release)>)", r2, body)
    text = re.sub(r"<plugin>.*?</plugin>", plug, text, flags=re.S)
    return text, n


def gradle_java_version(text):
    n = 0

    def rep2(m):
        nonlocal n
        raw = m.group(4)
        t = scan_mod.vtuple(raw.replace("_", "."))
        if not t or t[0] >= 21:
            return m.group(0)
        n += 1
        if m.group(2):
            return f"{m.group(1)}JavaVersion.VERSION_21"
        q = m.group(3)
        return f"{m.group(1)}{q}21{q}"
    text = re.sub(r"((?:sourceCompatibility|targetCompatibility)\s*=\s*)(JavaVersion\.VERSION_)?(['\"]?)([\d._]+)\3", rep2, text)
    def rep3(m):
        nonlocal n
        if int(m.group(2)) < 21:
            n += 1
            return f"{m.group(1)}21"
        return m.group(0)
    text = re.sub(r"(JavaLanguageVersion\.of\(\s*)(\d+)", rep3, text)
    return text, n


def lib_key(artifact):
    for k, (_, rx) in LIB_TARGET.items():
        if rx.match(artifact):
            return k
    return None


def pom_libs(text, all_props_texts):
    """버전 올리기 — 글자 버전은 그 자리에서, ${속성} 이면 속성 값을 바꿀 목록으로 돌려줌"""
    n = 0
    props_to_set = {}
    def blk(m):
        nonlocal n
        body = m.group(0)
        a = re.search(r"<artifactId>\s*([^<]+?)\s*</artifactId>", body)
        v = re.search(r"(<version>\s*)([^<]+?)(\s*</version>)", body)
        if not a or not v:
            return body
        k = lib_key(a.group(1))
        if not k:
            return body
        val = v.group(2)
        pm = re.fullmatch(r"\$\{([\w.\-]+)\}", val)
        if pm:
            props_to_set[pm.group(1)] = k
            return body
        if scan_mod.vless(scan_mod.vtuple(val), LIB_MIN[k]):
            n += 1
            return body[:v.start(2)] + LIB_TARGET[k][0] + body[v.end(2):]
        return body
    text = re.sub(r"<(dependency|plugin)>.*?</\1>", blk, text, flags=re.S)
    return text, n, props_to_set


def pom_set_props(text, props):
    n = 0
    for p, k in props.items():
        def rep(m):
            nonlocal n
            if scan_mod.vless(scan_mod.vtuple(m.group(2)), LIB_MIN[k]):
                n += 1
                return m.group(1) + LIB_TARGET[k][0] + m.group(3)
            return m.group(0)
        text = re.sub(rf"(<{re.escape(p)}>\s*)([^<]+?)(\s*</{re.escape(p)}>)", rep, text)
    return text, n


def gradle_libs(text):
    n = 0
    def rep(m):
        nonlocal n
        k = lib_key(m.group(2))
        if k and scan_mod.vless(scan_mod.vtuple(m.group(3)), LIB_MIN[k]):
            n += 1
            return f"{m.group(1)}{m.group(2)}:{LIB_TARGET[k][0]}"
        return m.group(0)
    text = re.sub(r"(['\"][\w.\-]+:)([\w.\-]+):([\w.\-]+)(?=['\"])", rep, text)
    def jac(m):
        nonlocal n
        if scan_mod.vless(scan_mod.vtuple(m.group(2)), LIB_MIN["jacoco"]):
            n += 1
            return f"{m.group(1)}{LIB_TARGET['jacoco'][0]}"
        return m.group(0)
    text = re.sub(r"(toolVersion\s*=\s*['\"])([\d.]+)", jac, text)
    return text, n


def wrapper_gradle(text):
    m = re.search(r"gradle-([\d.]+)-(bin|all)\.zip", text)
    if m and scan_mod.vless(scan_mod.vtuple(m.group(1)), (8, 5)):
        return text.replace(m.group(0), f"gradle-{GRADLE_TARGET}-{m.group(2)}.zip"), 1
    return text, 0


def encoding_props(text, is_pom):
    if is_pom:
        return re.subn(r"(<project\.build\.sourceEncoding>\s*)(?!UTF-?8\b)[\w-]+(\s*</project\.build\.sourceEncoding>)", r"\1UTF-8\2", text, flags=re.I)
    return re.subn(r"(options\.encoding\s*=\s*['\"])(?!UTF-?8\b)[\w-]+", r"\1UTF-8", text, flags=re.I)


# ── 본체 ────────────────────────────────────────────────────────────────
def safe_name(name):
    name = re.sub(r"^(\./)+", "", name.replace("\\", "/")).lstrip("/")
    if not name or re.match(r"^[A-Za-z]:", name) or any(p in ("..", "") for p in name.split("/")):
        return None
    return name


def encode_like(text, enc, to_utf8):
    if to_utf8 or enc in ("ascii", "utf-8"):
        return text.encode("utf-8")
    if enc == "euc-kr":
        return text.encode("cp949")
    return text.encode("latin-1")


def run(src, out, rules, targets, boot3):
    t0 = time.time()
    os.makedirs(out, exist_ok=True)
    ns = "jakarta" if boot3 else "javax"
    rules = [r for r in rules if r in FIX_RULES]
    tg = set(targets) | ({"boot3"} if boot3 else set())
    rules = [r for r in rules if FIX_RULES[r]["target"] in tg or FIX_RULES[r]["target"] == "any"]
    if "fix.jakarta" in rules and not boot3:
        rules.remove("fix.jakarta")

    # 1차: 파일 목록·글자 파일 내용, 어떤 모듈에 어떤 의존성이 필요한지
    entries = []      # (name, data bytes)
    texts = {}        # name -> (text, enc, kind)
    skipped = []
    total = 0
    need = {}         # 빌드 파일 이름 -> set(dep key)
    for name, size, read in scan_mod.members(src):
        sn = safe_name(name)
        if not sn:
            skipped.append({"file": name, "reason": "안전하지 않은 경로"})
            continue
        parts = sn.split("/")
        if any(p in scan_mod.SKIP_DIRS for p in parts[:-1]):
            continue
        total += size
        if total > MAX_OUT:
            raise SystemExit("압축을 푼 크기가 너무 큽니다(2GB 초과).")
        data = read(-1)
        entries.append((sn, data))
        k = scan_mod.kind_of(sn, data[:64])
        base = sn.lower().rsplit("/", 1)[-1]
        if k in ("java", "script", "config") or base in ("gradle-wrapper.properties",):
            if len(data) <= scan_mod.MAX_TEXT:
                text, enc = scan_mod.decode(data)
                texts[sn] = (text, enc, k or "config")
    builds = sorted([n for n in texts if n.lower().rsplit("/", 1)[-1] in ("pom.xml", "build.gradle", "build.gradle.kts")], key=lambda n: -len(n))

    def build_of(fname):
        for b in builds:   # 가장 가까운(깊은) 빌드 파일
            d = b.rsplit("/", 1)[0] + "/" if "/" in b else ""
            if fname.startswith(d):
                return b
        return None

    if "fix.deps" in rules:
        for n, (text, enc, k) in texts.items():
            if k != "java":
                continue
            for key, d in DEPS.items():
                if d["rx"].search(text):
                    b = build_of(n)
                    if b:
                        need.setdefault(b, set()).add(key)

    changes = {}   # name -> {"rules": set, "edits": int, "notes": []}
    new_texts = {}
    to_utf8 = set()

    def note(n, rule, k, msg=None):
        c = changes.setdefault(n, {"rules": set(), "edits": 0, "notes": []})
        c["rules"].add(rule)
        c["edits"] += k
        if msg:
            c["notes"].append(msg)

    all_poms = [n for n in texts if n.lower().endswith("pom.xml")]
    pom_props = {}
    for n, (text, enc, k) in texts.items():
        cur = text
        base = n.lower().rsplit("/", 1)[-1]
        is_pom = base == "pom.xml"
        is_gradle = base in ("build.gradle", "build.gradle.kts")
        if k == "java":
            for rule, fn in (("fix.base64", fix_base64), ("fix.boxctor", fix_boxctor), ("fix.tz", fix_tz), ("fix.jakarta", fix_jakarta)):
                if rule in rules:
                    cur2, c = fn(cur)
                    if c:
                        cur = cur2
                        note(n, rule, c)
        if k in ("script", "config") and not is_pom:
            for rule, fn in (("fix.jvm", fix_jvm), ("fix.j9", fix_j9)):
                if rule in rules:
                    cur2, c = fn(cur)
                    if c:
                        cur = cur2
                        note(n, rule, c)
            if "fix.unixcmd" in rules and k == "script":
                cur2, c = fix_unixcmd(cur)
                if c:
                    cur = cur2
                    note(n, "fix.unixcmd", c)
        if is_pom or is_gradle:
            if "fix.java-version" in rules:
                cur2, c = (pom_java_version if is_pom else gradle_java_version)(cur)
                if c:
                    cur = cur2
                    note(n, "fix.java-version", c)
            if "fix.libs" in rules:
                if is_pom:
                    cur2, c, props = pom_libs(cur, None)
                    for p, key in props.items():
                        pom_props[p] = key
                else:
                    cur2, c = gradle_libs(cur)
                if c:
                    cur = cur2
                    note(n, "fix.libs", c)
            if "fix.deps" in rules and n in need:
                deps = []
                for key in sorted(need[n]):
                    dd = DEPS[key][ns]
                    if dd is None:
                        note(n, "fix.deps", 0, f"{key}: Boot 3(jakarta)용 의존성은 직접 넣어야 합니다")
                        continue
                    if DEPS[key]["have"].search(cur):
                        continue
                    deps += dd
                cur2, added = (pom_add_deps if is_pom else gradle_add_deps)(cur, deps)
                if added:
                    cur = cur2
                    note(n, "fix.deps", len(added), "추가: " + ", ".join(added))
                elif deps and is_gradle:
                    note(n, "fix.deps", 0, "Gradle dependencies 블록을 못 찾아 의존성을 직접 넣어야 합니다")
            if "fix.utf8" in rules:
                cur2, c = encoding_props(cur, is_pom)
                if c:
                    cur = cur2
                    note(n, "fix.utf8", c)
        if base == "gradle-wrapper.properties" and "fix.libs" in rules:
            cur2, c = wrapper_gradle(cur)
            if c:
                cur = cur2
                note(n, "fix.libs", c, f"Gradle {GRADLE_TARGET}")
        if "fix.utf8" in rules and texts[n][1] == "euc-kr":
            to_utf8.add(n)
            cur2, c = fix_encoding_decl(cur)
            cur = cur2
            note(n, "fix.utf8", 1 + c, "EUC-KR → UTF-8")
        if cur != text or n in to_utf8:
            new_texts[n] = cur
    # ${속성} 으로 된 라이브러리 버전 — 속성을 정의한 pom 에서 바꿈
    if pom_props:
        for n in all_poms:
            cur = new_texts.get(n, texts[n][0])
            cur2, c = pom_set_props(cur, pom_props)
            if c:
                new_texts[n] = cur2
                note(n, "fix.libs", c)

    # 결과 압축 파일 + diff
    zpath = os.path.join(out, "converted.zip")
    tmp = zpath + ".tmp"
    files = []
    diff_total = 0
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in entries:
            if name in new_texts:
                old, enc, _ = texts[name]
                new = new_texts[name]
                z.writestr(name, encode_like(new, enc, name in to_utf8))
                c = changes.get(name, {"rules": set(), "edits": 0, "notes": []})
                d = "".join(difflib.unified_diff(old.splitlines(keepends=True), new.splitlines(keepends=True), f"a/{name}", f"b/{name}", n=2))
                if d and not d.endswith("\n"):
                    d += "\n"
                if len(d) > MAX_DIFF:
                    d = d[:MAX_DIFF] + "\n… (diff 가 길어 잘림)\n"
                if diff_total > MAX_DIFF_TOTAL:
                    d = "(diff 가 많아 생략 — converted.zip 에서 확인)\n"
                diff_total += len(d)
                files.append({"file": name, "rules": sorted(c["rules"]), "edits": c["edits"], "notes": c["notes"],
                              "encoding": "euc-kr → utf-8" if name in to_utf8 else texts[name][1], "diff": d if old != new else ""})
            else:
                z.writestr(name, data)
    os.replace(tmp, zpath)
    files.sort(key=lambda f: f["file"])
    per_rule = {r: {"files": 0, "edits": 0} for r in rules}
    for f in files:
        for r in f["rules"]:
            per_rule[r]["files"] += 1
            per_rule[r]["edits"] += f["edits"] if len(f["rules"]) == 1 else 1
    # 바꾼 결과를 다시 진단 — 남은 고칠 곳
    after = scan_mod.scan(zpath, targets, boot3)
    res = {"version": VERSION, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "seconds": round(time.time() - t0, 2),
           "rules": rules, "perRule": per_rule, "files": files, "skipped": skipped[:200],
           "summary": {"files": len(files), "edits": sum(f["edits"] for f in files)},
           "after": after}
    with open(os.path.join(out, "changes.json.tmp"), "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    os.replace(os.path.join(out, "changes.json.tmp"), os.path.join(out, "changes.json"))
    return res


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")  # Windows 콘솔(cp949)에서도 한국어·기호 출력
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="Java·Spring 마이그레이션 자동 변환 (글자만 바꿈, 실행 없음)")
    ap.add_argument("archive")
    ap.add_argument("--out", required=True)
    ap.add_argument("--rules", default=",".join(FIX_RULES))
    ap.add_argument("--targets", default="jdk21,linux")
    ap.add_argument("--boot3", action="store_true")
    a = ap.parse_args()
    targets = [t for t in a.targets.split(",") if t in ("jdk21", "linux")]
    rules = [r.strip() for r in a.rules.split(",") if r.strip()]
    if not targets:
        ap.error("--targets 는 jdk21, linux 중에서 고릅니다")
    try:
        r = run(a.archive, a.out, rules, targets, a.boot3)
    except (zipfile.BadZipFile, OSError, EOFError) as ex:
        print(f"변환 실패: {ex}", file=sys.stderr)
        return 2
    s = r["after"]["summary"]
    print(f"MIGRATE_FIX files={r['summary']['files']} edits={r['summary']['edits']} after_critical={s['critical']} after_warn={s['warn']} seconds={r['seconds']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
