#!/usr/bin/env python3
"""
security_check.py — 모델이 만든 코드의 보안 점검 (2026-12-26, 사용자 요청 "추가 기능 검토 ③")

  python security_check.py <작업 폴더> [--json]

하네스가 성공한 결과에 한 번 돌려 'security' 이벤트로 남긴다(harness.py security_scan). **경고만** — 성공·실패 판정은 바꾸지 않음.
코드를 실행하지 않는 정적 검사(정규식)라 오탐·미탐이 있을 수 있어, 화면에는 "확인해 볼 곳"으로 보여 준다.

점검 항목(심각도 high / medium / low)
  · 웹(html·js·jsx·ts·tsx·vue): eval·new Function·문자열 타이머, innerHTML·outerHTML·insertAdjacentHTML·document.write 에
    입력값·주소창·저장소 값이 들어가는 곳(XSS), dangerouslySetInnerHTML·v-html, javascript: 주소, postMessage('*')·
    origin 확인 없는 message 수신, localStorage 에 토큰·비밀번호 저장, http:// 스크립트·자원·폼 전송(혼합 콘텐츠),
    integrity 없는 외부 CDN 스크립트(공급망)
  · Java: SQL 문자열 이어 붙이기(SQL 인젝션), Runtime.exec·ProcessBuilder, MD5·SHA-1, ObjectInputStream(역직렬화),
    모든 인증서를 믿는 TrustManager·HostnameVerifier
  · 공통: 코드에 들어간 비밀값(AWS·GitHub·Slack·Google·OpenAI/Anthropic 형식 키, 개인 키, password = "…")
제외: node_modules·dist·build·.next·.git·test(사람이 확인한 테스트), *.min.js, *Test.java, 1MB 넘는 파일
"""

import argparse
import json
import os
import re
import sys

SKIP_DIRS = {"node_modules", "dist", "build", ".next", ".git", "test", "tests", "__pycache__", ".vite", "target", "out"}
WEB_EXT = {".html", ".htm", ".js", ".jsx", ".mjs", ".ts", ".tsx", ".vue"}
JAVA_EXT = {".java"}
MAX_BYTES = 1024 * 1024
MAX_FILES = 300
PER_RULE_FILE = 3     # 같은 파일·같은 규칙은 3곳까지만
MAX_FINDINGS = 60

# 입력값·주소창·저장소 등 바깥에서 들어오는 값 — innerHTML 오른쪽에 이게 보이면 XSS 위험이 큼
TAINT = re.compile(r"\.value\b|location\.|URLSearchParams|document\.cookie|localStorage|sessionStorage|prompt\(|\bevent\.data\b|\be\.data\b|\bmsg\.data\b|\.hash\b|\.search\b|fetch\(|responseText|\.json\(\)")

# (규칙, 심각도, 정규식, 설명, 대상 'web' | 'java' | 'all')
RULES = [
    ("js.eval", "high", r"(?<![\w.])eval\s*\(", "eval — 문자열을 코드로 실행합니다. 입력값이 들어가면 임의 코드 실행이 됩니다.", "web"),
    ("js.function", "high", r"\bnew\s+Function\s*\(", "new Function — eval 과 같이 문자열을 코드로 실행합니다.", "web"),
    ("js.timer-string", "medium", r"\bset(?:Timeout|Interval)\s*\(\s*[\"'`]", "setTimeout·setInterval 에 문자열 — 문자열이 코드로 실행됩니다. 함수를 넘기세요.", "web"),
    ("react.dangerous-html", "medium", r"dangerouslySetInnerHTML", "dangerouslySetInnerHTML — 넣는 HTML 이 사용자 입력이면 XSS 가 됩니다.", "web"),
    ("vue.v-html", "medium", r"\bv-html\s*=", "v-html — 넣는 HTML 이 사용자 입력이면 XSS 가 됩니다.", "web"),
    ("js.javascript-url", "low", r"""(?:href|src|action)\s*=\s*["']\s*javascript:""", "javascript: 주소 — 이벤트 처리 함수로 바꾸는 것이 안전합니다.", "web"),
    ("js.postmessage-star", "medium", r"""postMessage\s*\([^;\n]*,\s*["']\*["']""", "postMessage(…, '*') — 어떤 사이트에든 메시지를 보냅니다. 받는 쪽 주소를 지정하세요.", "web"),
    ("js.storage-secret", "medium", r"""(?:localStorage|sessionStorage)\.setItem\(\s*["'`][^"'`]*(?:token|password|passwd|secret|jwt|apikey|api_key)""",
     "브라우저 저장소에 토큰·비밀번호 저장 — XSS 가 생기면 그대로 빼앗깁니다.", "web"),
    ("html.http-script", "high", r"""<script[^>]+src\s*=\s*["']http://(?!localhost|127\.0\.0\.1)""", "http:// 스크립트 — 중간에서 바꿔치기할 수 있습니다(https 로).", "web"),
    ("html.http-resource", "medium", r"""<(?:link|img|iframe|audio|video|source)[^>]+(?:src|href)\s*=\s*["']http://(?!localhost|127\.0\.0\.1)""",
     "http:// 자원 — https 페이지에서 혼합 콘텐츠가 됩니다(https 로).", "web"),
    ("html.http-form", "medium", r"""<form[^>]+action\s*=\s*["']http://(?!localhost|127\.0\.0\.1)""", "http:// 로 폼 전송 — 입력값이 암호화 없이 전송됩니다.", "web"),
    ("java.sql-concat", "high", r"""\b(?:executeQuery|executeUpdate|execute|prepareStatement|createQuery|createNativeQuery)\s*\(\s*"[^"]*"\s*\+""",
     "SQL 에 문자열을 이어 붙임 — SQL 인젝션. PreparedStatement 의 ? 자리표시자를 쓰세요.", "java"),
    ("java.exec", "medium", r"\bRuntime\.getRuntime\(\)\.exec\s*\(|\bnew\s+ProcessBuilder\s*\(", "외부 명령 실행 — 입력값이 명령에 들어가면 명령 주입이 됩니다.", "java"),
    ("java.weak-hash", "medium", r"""MessageDigest\.getInstance\(\s*"(?:MD5|MD2|SHA-?1)"\s*\)""", "MD5·SHA-1 — 비밀번호·서명에는 깨진 해시입니다(SHA-256 이상, 비밀번호는 bcrypt 등).", "java"),
    ("java.deserialize", "medium", r"\bnew\s+(?:java\.io\.)?ObjectInputStream\s*\(", "ObjectInputStream — 믿을 수 없는 데이터를 역직렬화하면 원격 코드 실행이 될 수 있습니다.", "java"),
    ("java.trust-all", "high", r"implements\s+X509TrustManager|\bsetHostnameVerifier\s*\(|\bsetDefaultHostnameVerifier\s*\(", "인증서·호스트 이름 확인을 직접 구현 — 모두 믿게 만들면 중간자 공격에 열립니다.", "java"),
    ("secret.aws", "high", r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", "AWS 액세스 키로 보이는 값 — 코드에서 빼고 키를 바꾸세요.", "all"),
    ("secret.private-key", "high", r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----", "개인 키 — 코드에서 빼고 키를 바꾸세요.", "all"),
    ("secret.github", "high", r"\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b", "GitHub 토큰으로 보이는 값 — 코드에서 빼고 토큰을 바꾸세요.", "all"),
    ("secret.slack", "high", r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b", "Slack 토큰으로 보이는 값 — 코드에서 빼고 토큰을 바꾸세요.", "all"),
    ("secret.google", "high", r"\bAIza[0-9A-Za-z_\-]{35}\b", "Google API 키로 보이는 값 — 코드에서 빼고 키를 바꾸세요.", "all"),
    ("secret.llm", "high", r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_\-]{24,}\b", "OpenAI·Anthropic 등 API 키로 보이는 값 — 코드에서 빼고 키를 바꾸세요.", "all"),
]
COMPILED = [(r, s, re.compile(p, re.I if r.startswith(("html.", "js.javascript", "js.storage")) else 0), m, k) for r, s, p, m, k in RULES]

GENERIC_SECRET = re.compile(r"""\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b\s*[:=]\s*["']([^"'\s]{6,})["']""", re.I)
PLACEHOLDER = re.compile(r"^(?:x+|\*+|\.+|-+|your|change|changeme|example|sample|dummy|test|placeholder|password|secret|<|\$\{|\{\{|process\.env|System\.getenv)", re.I)

HTML_SINK = re.compile(r"\.(innerHTML|outerHTML)\s*\+?=(?!=)\s*(.+)")
CALL_SINK = re.compile(r"\b(insertAdjacentHTML|document\.write(?:ln)?)\s*\((.+)")
EXT_SCRIPT = re.compile(r"""<script\b[^>]*\bsrc\s*=\s*["'](https://[^"']+)["'][^>]*>""", re.I)


def line_of(text, pos):
    return text.count("\n", 0, pos) + 1


def snippet(text, pos):
    s = text.rfind("\n", 0, pos) + 1
    e = text.find("\n", pos)
    return text[s:e if e >= 0 else len(text)].strip()[:160]


def files_of(root):
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for f in sorted(filenames):
            ext = os.path.splitext(f)[1].lower()
            if ext not in WEB_EXT | JAVA_EXT or f.endswith(".min.js") or f.endswith("Test.java") or re.search(r"\.(test|spec)\.[jt]sx?$", f):
                continue
            p = os.path.join(dirpath, f)
            try:
                if os.path.getsize(p) > MAX_BYTES:
                    continue
            except OSError:
                continue
            out.append(p)
            if len(out) >= MAX_FILES:
                return out
    return out


def scan_text(rel, text, kind):
    found = []
    count = {}

    def add(rule, sev, pos, msg):
        k = (rule, rel)
        if count.get(k, 0) >= PER_RULE_FILE:
            return
        count[k] = count.get(k, 0) + 1
        found.append({"sev": sev, "rule": rule, "file": rel, "line": line_of(text, pos), "msg": msg, "code": snippet(text, pos)})

    for rule, sev, rx, msg, target in COMPILED:
        if target != "all" and target != kind:
            continue
        for m in rx.finditer(text):
            add(rule, sev, m.start(), msg)
    if kind == "web":
        # 바깥 값을 받은 변수(const q = new URLSearchParams(location.search)… 등) — 다른 줄의 innerHTML 에 쓰여도 위험으로 봄
        tainted = {v for v, rhs in re.findall(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)", text) if TAINT.search(rhs)}
        taint_var = re.compile(r"(?<![\w$.])(?:" + "|".join(re.escape(v) for v in sorted(tainted)) + r")(?![\w$])") if tainted else None
        for m in HTML_SINK.finditer(text):
            rhs = m.group(2)
            # 고정 문자열(같은 줄에 다른 코드가 이어져도 ; 까지만 봄)
            if re.match(r"""\s*(["'])(?:(?!\1)[^\\\n]|\\.)*\1\s*(?:;|$|\))""", rhs) or re.match(r"\s*`[^`$]*`\s*(?:;|$|\))", rhs):
                continue
            if TAINT.search(rhs) or (taint_var and taint_var.search(rhs)):
                add("js.html-sink", "medium", m.start(), f"{m.group(1)} 에 입력값·주소·저장소 값을 넣음 — XSS. textContent 를 쓰거나 값을 이스케이프하세요.")
            else:
                add("js.html-sink", "low", m.start(), f"{m.group(1)} 에 만든 문자열을 넣음 — 안에 사용자 입력이 섞이면 XSS 가 됩니다(textContent 권장).")
        for m in CALL_SINK.finditer(text):
            sev = "medium" if TAINT.search(m.group(2)) or (taint_var and taint_var.search(m.group(2))) else "low"
            add("js.html-sink", sev, m.start(), f"{m.group(1)} — 넣는 HTML 에 사용자 입력이 섞이면 XSS 가 됩니다.")
        if re.search(r"""addEventListener\(\s*["']message["']""", text) and not re.search(r"\.origin\b", text):
            m = re.search(r"""addEventListener\(\s*["']message["']""", text)
            add("js.message-origin", "low", m.start(), "message 이벤트를 받는데 보낸 곳(event.origin)을 확인하지 않습니다.")
        for m in EXT_SCRIPT.finditer(text):
            if not re.search(r"\bintegrity\s*=", m.group(0), re.I):
                add("html.cdn-no-sri", "low", m.start(), f"외부 스크립트에 integrity(SRI) 없음 — CDN 이 바뀌면 그대로 실행됩니다: {m.group(1)[:80]}")
    for m in GENERIC_SECRET.finditer(text):
        if not PLACEHOLDER.match(m.group(2)):
            add("secret.hardcoded", "medium", m.start(), f"{m.group(1)} 값이 코드에 그대로 들어 있습니다 — 설정·환경 변수로 빼세요.")
    return found


def scan(root):
    files = files_of(root)
    findings = []
    for p in files:
        rel = os.path.relpath(p, root).replace("\\", "/")
        try:
            with open(p, "r", encoding="utf-8", errors="replace") as f:
                text = f.read()
        except OSError:
            continue
        kind = "java" if p.lower().endswith(".java") else "web"
        findings += scan_text(rel, text, kind)
    order = {"high": 0, "medium": 1, "low": 2}
    findings.sort(key=lambda x: (order[x["sev"]], x["file"], x["line"]))
    counts = {k: sum(1 for x in findings if x["sev"] == k) for k in ("high", "medium", "low")}
    return {"files": len(files), "counts": counts, "findings": findings[:MAX_FINDINGS], "truncated": len(findings) > MAX_FINDINGS}


def main():
    ap = argparse.ArgumentParser(description="모델이 만든 코드의 정적 보안 점검(경고용)")
    ap.add_argument("root")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8")   # Windows 콘솔(cp949)에서 — 등이 깨지지 않게
    except Exception:
        pass
    r = scan(a.root)
    if a.json:
        print(json.dumps(r, ensure_ascii=False))
        return
    c = r["counts"]
    print(f"파일 {r['files']}개 · 높음 {c['high']} · 보통 {c['medium']} · 낮음 {c['low']}")
    for x in r["findings"]:
        print(f"[{x['sev']}] {x['file']}:{x['line']} {x['rule']} — {x['msg']}\n    {x['code']}")


if __name__ == "__main__":
    sys.exit(main())
