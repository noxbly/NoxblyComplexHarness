#!/usr/bin/env python3
"""
마이그레이션 Linux 전환 (2026-12-26, 마이그레이션 4단계) — Unix(Solaris·AIX·HP-UX) 셸 스크립트·운영 설정을 Linux 용으로.

코드를 실행하지 않고 글자만 본다. 스크립트 동작은 실제 Linux 서버에서 사람이 확인해야 하므로
  · 자동(auto): 결과가 같은 1:1 바꾸기만 — tail +N → tail -n +N, nawk → awk, /usr/xpg4/bin·/usr/ucb 빼기,
                isainfo -b → getconf LONG_BIT, psrinfo | wc -l → nproc, #!/sbin/sh → #!/bin/sh, JVM -d64·-d32 빼기,
                ksh 전용 문법이 없는 ksh 스크립트의 #! → bash
  · 제안(suggest): 줄마다 "이렇게 바꾸세요"(대체 명령·예시) — 출력 형식·옵션이 달라 사람이 판단
                (prstat·truss·svcadm·startsrc·ifconfig·netstat·csh 문법·EUC-KR 로캘·Unix 경로 …)
                --todo 면 그 줄 위에 "# LINUX-TODO: …" 주석을 달아 줌
  · systemd 유닛 초안: 기동 스크립트(start*.sh·init.d·nohup java …)·Solaris SMF 매니페스트에서 deploy/systemd/<이름>.service

  python migrate-linux.py source.zip --out outdir [--todo] [--no-systemd]

결과: outdir/linux.json { summary, files[{file, shell, auto, suggest[{line, code, rule, title, hint, suggestion}], diff}], units[{name, from, text, notes}] },
      outdir/linux.zip (자동 바꾸기·TODO 주석·systemd 초안을 넣은 사본)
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

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.abspath(__file__))
VERSION = 1
MAX_OUT = 2 * 1024 * 1024 * 1024
MAX_DIFF = 60_000
MAX_SUGGEST = 400          # 파일 하나 제안 수 상한


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, file))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


S = _load("migrate_scan", "migrate-scan.py")
F = _load("migrate_fix", "migrate-fix.py")

# ── 자동 바꾸기 (결과가 같은 것만) ──────────────────────────────────────
AUTO = [
    ("auto.tail", r"\btail\s+\+(\d+)\b", r"tail -n +\1", "tail +N → tail -n +N (GNU tail 은 +N 을 파일 이름으로 봄)"),
    ("auto.nawk", r"(?<![\w./-])nawk(?![\w-])", "awk", "nawk → awk"),
    ("auto.xpg4", r"/usr/xpg4/bin/(?=\w)", "", "/usr/xpg4/bin/ 빼기 (Linux 기본 명령이 POSIX)"),
    ("auto.ucb", r"/usr/ucb/(?=\w)", "", "/usr/ucb/ 빼기"),
    ("auto.isainfo", r"\bisainfo\s+-b\b", "getconf LONG_BIT", "isainfo -b → getconf LONG_BIT"),
    ("auto.psrinfo", r"\bpsrinfo\s*\|\s*wc\s+-l\b", "nproc", "psrinfo | wc -l → nproc"),
    ("auto.d64", r"(?<=\s)-d(?:32|64)(?=[\s\"']|$)\s?", "", "JVM -d64·-d32 빼기 (JDK 10 부터 기동 실패)"),
]

# ── 제안 (줄 단위) ──────────────────────────────────────────────────────
# (id, 정규식, 제목, 대체 예시) — 대체 예시는 사람이 고를 수 있게 보여만 줌
SUGGEST = [
    ("cmd.prstat", r"(?<![\w./-])prstat\b", "prstat — Linux 에 없음", "top -b -n 1  (프로세스별: ps -eo pid,pcpu,pmem,args --sort=-pcpu)"),
    ("cmd.truss", r"(?<![\w./-])truss\b", "truss — Linux 에 없음", "strace -f -p <PID>"),
    ("cmd.pfiles", r"(?<![\w./-])pfiles\b", "pfiles — Linux 에 없음", "lsof -p <PID>  또는 ls -l /proc/<PID>/fd"),
    ("cmd.pargs", r"(?<![\w./-])pargs\b", "pargs — Linux 에 없음", "ps -o args= -p <PID>  또는 tr '\\0' ' ' < /proc/<PID>/cmdline"),
    ("cmd.ptree", r"(?<![\w./-])ptree\b", "ptree — Linux 에 없음", "pstree -p <PID>"),
    ("cmd.prtconf", r"(?<![\w./-])prtconf\b", "prtconf — Linux 에 없음", "메모리: free -m 또는 grep MemTotal /proc/meminfo · 장치: lshw"),
    ("cmd.prtdiag", r"(?<![\w./-])prtdiag\b", "prtdiag — Linux 에 없음", "dmidecode (root) · lshw"),
    ("cmd.psrinfo", r"(?<![\w./-])psrinfo\b(?!\s*\|\s*wc)", "psrinfo — Linux 에 없음", "nproc  (자세히: lscpu)"),
    ("cmd.svcadm", r"(?<![\w./-])svcadm\s+(enable|disable|restart|refresh)\b", "svcadm (Solaris SMF) — Linux 는 systemd", "systemctl enable --now <서비스> · systemctl disable --now · systemctl restart · systemctl reload"),
    ("cmd.svcs", r"(?<![\w./-])svcs\b", "svcs (Solaris SMF) — Linux 는 systemd", "systemctl status <서비스>  ·  systemctl list-units --type=service"),
    ("cmd.src", r"(?<![\w./-])(startsrc|stopsrc|lssrc|refresh)\s+-s\b", "AIX SRC(startsrc·stopsrc·lssrc) — Linux 는 systemd", "systemctl start|stop|status <서비스>"),
    ("cmd.mkssys", r"(?<![\w./-])mkssys\b", "AIX mkssys — Linux 는 systemd 유닛", "deploy/systemd/*.service 초안 참고"),
    ("cmd.pkg", r"(?<![\w./-])(pkginfo|pkgadd|pkgrm|swlist|swinstall|installp|lslpp)\b", "Unix 패키지 명령 — Linux 는 rpm·dnf / dpkg·apt", "rpm -qa | grep <이름>  ·  dnf install <이름>  (Debian 계열: dpkg -l · apt install)"),
    ("cmd.oslevel", r"(?<![\w./-])oslevel\b", "oslevel (AIX) — Linux 에 없음", "cat /etc/os-release"),
    ("cmd.errpt", r"(?<![\w./-])errpt\b", "errpt (AIX) — Linux 에 없음", "journalctl -p err -b"),
    ("cmd.topas", r"(?<![\w./-])(topas|nmon)\b", "topas·nmon (AIX)", "top · vmstat 5 · (nmon 은 Linux 판 설치 가능)"),
    ("cmd.lsdev", r"(?<![\w./-])(lsdev|lscfg|lsattr|ioscan)\b", "장치 조회(AIX·HP-UX) — Linux 에 없음", "lsblk · lspci · lshw · cat /proc/meminfo"),
    ("cmd.lsps", r"(?<![\w./-])lsps\b|(?<![\w./-])swap\s+-[ls]\b", "스왑 조회(AIX lsps·Solaris swap -l)", "swapon --show  ·  free -m"),
    ("cmd.bdf", r"(?<![\w./-])bdf\b", "bdf (HP-UX) — Linux 에 없음", "df -kP  (열 순서 같음, 결과를 awk 로 자르면 열 번호 확인)"),
    ("cmd.ndd", r"(?<![\w./-])ndd\b|(?<![\w./-])no\s+-[ao]\b", "커널 네트워크 조정(ndd·no)", "sysctl -w net.ipv4.<항목>=<값>  (영구: /etc/sysctl.d/*.conf)"),
    ("cmd.smitty", r"(?<![\w./-])smit(ty)?\b", "smit·smitty (AIX 관리 메뉴)", "해당 작업의 Linux 명령으로 직접 (useradd·nmcli 등)"),
    ("cmd.ifconfig", r"(?<![\w./-])ifconfig\s+-a\b", "ifconfig -a — 출력 형식이 다르고 최신 Linux 엔 기본 설치 안 됨", "ip -br addr  ·  ip addr show"),
    ("cmd.netstat.rn", r"(?<![\w./-])netstat\s+-rn?\b", "netstat -r — net-tools 미설치일 수 있음", "ip route"),
    ("cmd.netstat", r"(?<![\w./-])netstat\s+-(an|na|anp|tan|nap)\b", "netstat — net-tools 미설치일 수 있음, 출력 형식 다름", "ss -tanp"),
    ("cmd.ping", r"(?<![\w./-])ping\s+-s\s+\S+\s+\d+\s+\d+", "Solaris ping -s 호스트 크기 횟수 — Linux 는 옵션이 다름", "ping -c <횟수> -s <크기> <호스트>"),
    ("cmd.echo.c", r"\becho\b[^\n#|;]*\\c", "echo '…\\c' — bash 의 echo 는 \\c 를 해석하지 않음", "printf '%s' \"…\"  (줄바꿈 없이 출력)"),
    ("cmd.compress", r"(?<![\w./-])(compress|uncompress)\b(?!ed)", "compress·uncompress — Linux 기본 설치 안 됨", "gzip·gunzip (또는 ncompress 패키지 설치)"),
    ("cmd.ps.o", r"(?<![\w./-])ps\s+-[ef]*o\s", "ps -o 열 이름이 Unix 와 다를 수 있음", "Linux: ps -eo pid,ppid,user,etime,args — 열 이름(예: comm·args·etime) 확인"),
    ("cmd.whence", r"(?:^|[;&|(`]\s*|\$\(\s*)whence\b", "whence (ksh 전용)", "command -v <명령>"),
    ("cmd.print", r"(?:^|[;&|]\s*)\s*print\s+(-[nru\d]+\s+)?[\"'$\w]", "print (ksh 전용)", "printf '%s\\n' \"…\"  (print -n → printf '%s', print -u2 → … >&2)"),
    ("cmd.setA", r"(?<![\w-])set\s+-A\s+\w+", "set -A 배열 (ksh 전용)", "이름=(값1 값2 …)  (bash 배열)"),
    ("cmd.typeset", r"(?<![\w-])typeset\s+-[LRZ]\d*", "typeset -L·-R·-Z (ksh 고정 폭) — bash 에 없음", "printf '%-10s' / '%10s' / '%010d' 로 맞추기"),
    ("cmd.coproc", r"\|&\s*$", "|& 코프로세스 (ksh) — bash 는 뜻이 다름(2>&1 | )", "bash: coproc 명령 { …; }  또는 구조 바꾸기"),
    ("loc.euckr", r"\b(LANG|LC_ALL|LC_CTYPE|NLS_LANG)\s*=\s*[\"']?(ko_KR\.(eucKR|EUC-KR|euc|euckr|eucKR@\w+)|ko|Ko_KR|KO_KR\.\w*949|\w*KO16KSC5601)\b", "EUC-KR 로캘 — Linux 는 보통 ko_KR.UTF-8", "LANG=ko_KR.UTF-8  (NLS_LANG=KOREAN_KOREA.AL32UTF8 — DB 문자 집합에 맞춰 확인, 데이터 파일 인코딩도 함께)"),
    ("loc.locale", r"(?<![\w./-])locale\s+-a\b", "로캘 이름이 다름(ko_KR.eucKR 등)", "Linux: localectl list-locales · 한국어는 ko_KR.utf8"),
    ("path.unix", S.RULES[[r["id"] for r in S.RULES].index("linux.path")]["re"], "Unix 전용 경로", "/export/home → /home, /usr/openwin/lib/X11/fonts → /usr/share/fonts, /opt/IBM·/usr/lpp → 설치 위치 확인 (설정 값이나 환경 변수로 빼기)"),
    ("ulimit", r"(?<![\w-])ulimit\s+-[nus]\s+\S+", "ulimit — systemd 서비스로 띄우면 셸 ulimit 이 적용되지 않음", "systemd 유닛의 LimitNOFILE=·LimitNPROC=·LimitSTACK= 에 적기"),
    ("cron.solaris", r"^\s*0,5,10,15,20,25,30,35,40,45,50,55\s", "5분마다를 목록으로 쓴 crontab", "*/5 (Linux cron 은 */N 지원)"),
]
CSH_SUGGEST = [
    ("csh.setenv", r"^\s*setenv\s+(\w+)\s+(.*?)\s*$", lambda m: f'export {m.group(1)}={m.group(2) if m.group(2)[:1] in "\"" else chr(34) + m.group(2) + chr(34)}'),
    ("csh.set", r"^\s*set\s+(\w+)\s*=\s*(.*?)\s*$", lambda m: f"{m.group(1)}={m.group(2)}"),
    ("csh.if", r"^\s*if\s*\((.*)\)\s*then\s*$", lambda m: f"if [ {m.group(1).strip()} ]; then"),
    ("csh.endif", r"^\s*endif\s*$", lambda m: "fi"),
    ("csh.foreach", r"^\s*foreach\s+(\w+)\s*\((.*)\)\s*$", lambda m: f"for {m.group(1)} in {m.group(2).strip()}; do"),
    ("csh.end", r"^\s*end\s*$", lambda m: "done"),
    ("csh.source", r"^\s*source\s+(\S+)", lambda m: f". {m.group(1)}"),
]
KSH_ONLY = re.compile(r"(?:^|[;&|]\s*)\s*(whence|print)\s|\|&\s*$|(?<![\w-])set\s+-A\s|(?<![\w-])typeset\s+-[LRZ]|\bread\s+-u\d|\$\{\.sh\.|\becho\b[^\n#]*\\[cn]", re.M)
SHEBANG = re.compile(r"^#!\s*(\S+)(.*)$")


PATH_MAP = [
    (r"/export/home", "/home"),
    (r"/usr/openwin", "/usr/share/fonts (글꼴) — 보고서·PDF 글꼴 경로 확인"),
    (r"/usr/(jdk/instances|j2se|java[5-8])|/usr/local/jdk1\.[5-8]", "Linux JDK 21 위치(예: /usr/lib/jvm/java-21-openjdk)"),
    (r"/usr/(ucb|xpg4)", "빼기 (Linux 기본 명령)"),
]
PATH_RX = re.compile(S.RULES[[r["id"] for r in S.RULES].index("linux.path")]["re"])


def path_hint(line):
    m = PATH_RX.search(line)
    if not m:
        return None
    p = m.group(0)
    for rx, to in PATH_MAP:
        if re.match(rx, p):
            return "{p} → " + to, {"p": p}
    return "{p} → Linux 의 설치 위치 확인 (설정 값이나 환경 변수로 빼기)", {"p": p}


def shell_of(text):
    m = SHEBANG.match(text.split("\n", 1)[0])
    if not m:
        return None
    exe = m.group(1).rsplit("/", 1)[-1]
    if exe == "env":
        exe = (m.group(2).split() or ["sh"])[0]
    return exe


def comment_line(line, kind):
    if kind == "csh" or kind == "sh":
        return line.strip().startswith("#")
    return False


def fmt(tpl, v=None):
    for k, x in (v or {}).items():
        tpl = tpl.replace("{" + k + "}", str(x))
    return tpl


def N(tpl, **v):
    """화면 번역용 안내 — 틀(t)+값(v)"""
    return {"t": tpl, "v": v}


def nl_of(text):
    return "\r\n" if text.count("\r\n") * 2 > text.count("\n") else "\n"


# ── systemd 유닛 초안 ──────────────────────────────────────────────────
START_NAME = re.compile(r"(^|/)(start|startup|run|boot)[\w.-]*\.(sh|ksh|bash)$|(^|/)(init\.d|rc\d\.d)/[\w.-]+$", re.I)


def unit_name(path, text=""):
    jar = re.search(r"-jar\s+(?:\S*/)?([\w.-]+?)(?:-[\d.]+)?\.jar\b", text)
    if jar:
        return re.sub(r"[^\w.-]", "-", jar.group(1)).lower()
    base = path.rsplit("/", 1)[-1]
    base = re.sub(r"\.(sh|ksh|bash)$", "", base, flags=re.I)
    base = re.sub(r"^(start(up)?|run|boot)[_-]?", "", base, flags=re.I)
    if not base:
        dirs = [d for d in path.split("/")[:-1] if d.lower() not in ("bin", "sbin", "scripts", "script", "sh", "etc", "init.d", "deploy", "src", "main")]
        base = dirs[-1] if dirs else "app"
    return re.sub(r"[^\w.-]", "-", base).strip("-").lower() or "app"


def literal_exports(text):
    env = []
    for m in re.finditer(r"^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=([\"']?)([^\"'$`\s;]*)\2\s*(?:;\s*export\s+\1)?\s*$", text, re.M):
        k, v = m.group(1), m.group(3)
        if k in ("PATH", "PS1", "IFS") or not v:
            continue
        env.append((k, v))
    return env[:20]


def draft_unit(path, text, all_names):
    notes = []
    env = literal_exports(text)
    cds = re.findall(r"^\s*cd\s+([/\w.-]+)\s*$", text, re.M)
    wd = next((c for c in cds if c.startswith("/")), None)
    user = None
    m = re.search(r"\bsu\s+-\s+(\w+)\s+-c\b|\bsu\s+(\w+)\s+-c\b", text)
    if m:
        user = m.group(1) or m.group(2)
    limits = {}
    for flag, key in (("n", "LimitNOFILE"), ("u", "LimitNPROC"), ("s", "LimitSTACK")):
        mm = re.search(rf"(?<![\w-])ulimit\s+(?:-H\s+|-S\s+)?-{flag}\s+(\d+|unlimited)\b", text)
        if mm:
            limits[key] = "infinity" if mm.group(1) == "unlimited" else mm.group(1)
    background = bool(re.search(r"\bnohup\b|&\s*$", text, re.M))
    is_initd = bool(re.search(r"case\s+\"?\$1\"?\s+in", text))
    # 짝이 되는 종료 스크립트
    d = path.rsplit("/", 1)[0] + "/" if "/" in path else ""
    stop = None
    for n in all_names:
        if n.startswith(d) and "/" not in n[len(d):] and re.match(r"(stop|shutdown)[\w.-]*\.(sh|ksh|bash)$", n[len(d):], re.I):
            stop = n
            break
    name = unit_name(path, text)
    app_dir = "/opt/app"
    lines = ["[Unit]", f"Description={name} (Unix 기동 스크립트 {path} 에서 만든 초안 — 확인 후 사용)", "After=network-online.target", "Wants=network-online.target", "", "[Service]"]
    if is_initd:
        lines += ["Type=forking", f"ExecStart=/bin/bash {app_dir}/{path} start", f"ExecStop=/bin/bash {app_dir}/{path} stop"]
        notes.append(N("init.d 스크립트(start·stop 인자) — 가능하면 java 명령을 ExecStart 에 직접 적는 Type=simple 로 바꾸세요."))
    else:
        if background:
            lines.append("Type=forking")
            notes.append(N("스크립트가 프로그램을 백그라운드(nohup·&)로 띄우고 끝납니다 — Type=forking 으로 두었습니다. PID 파일이 있으면 PIDFile= 을 적거나, 백그라운드 실행을 빼고 Type=simple 로 바꾸는 것을 권장합니다."))
        else:
            lines.append("Type=simple")
        lines.append(f"ExecStart=/bin/bash {app_dir}/{path}")
        if stop:
            lines.append(f"ExecStop=/bin/bash {app_dir}/{stop}")
    lines.append(f"User={user or 'app'}")
    if not user:
        notes.append(N("실행 계정을 찾지 못해 User=app 으로 두었습니다 — 실제 계정으로 바꾸세요(root 로 실행하지 않기)."))
    lines.append(f"WorkingDirectory={wd or app_dir}")
    for k, v in env:
        if k in ("LANG", "LC_ALL", "LC_CTYPE") and re.search(r"(?i)euc|^ko$|949", v):
            notes.append(N("{k}={v}(EUC-KR) 를 {k}=ko_KR.UTF-8 로 바꿔 넣었습니다 — 데이터 파일·DB 연계 인코딩도 함께 확인하세요.", k=k, v=v))
            v = "ko_KR.UTF-8"
        if k == "JAVA_HOME":
            notes.append(N("JAVA_HOME={v} 는 Unix 의 JDK 경로입니다 — Linux 의 JDK 21 위치(예: /usr/lib/jvm/java-21-openjdk)로 바꾸세요.", v=v))
        lines.append(f'Environment="{k}={v}"')
    for k, v in limits.items():
        lines.append(f"{k}={v}")
    lines += ["Restart=on-failure", "RestartSec=10", "SuccessExitStatus=143", "", "[Install]", "WantedBy=multi-user.target", ""]
    notes.append(N("설치 위치를 {d} 로 가정했습니다 — ExecStart·WorkingDirectory 의 경로를 실제 위치로 바꾸세요.", d=app_dir))
    unix = sorted({m.group(0) for m in PATH_RX.finditer("\n".join(lines))})
    if unix:
        notes.append(N("Unix 경로가 남아 있습니다({p}) — Linux 경로로 바꾸세요.", p=", ".join(unix[:5])))
    return {"name": f"{name}.service", "from": path, "text": "\n".join(lines), "notes": notes}


def smf_units(path, text):
    """Solaris SMF 매니페스트(service_bundle) → 유닛 초안"""
    out = []
    for sm in re.finditer(r"<service\s+name=['\"]([^'\"]+)['\"](.*?)</service>", text, re.S):
        svc, body = sm.group(1), sm.group(2)
        start = re.search(r"<exec_method[^>]*name=['\"]start['\"][^>]*exec=['\"]([^'\"]+)['\"]", body) or re.search(r"<exec_method[^>]*exec=['\"]([^'\"]+)['\"][^>]*name=['\"]start['\"]", body)
        stop = re.search(r"<exec_method[^>]*name=['\"]stop['\"][^>]*exec=['\"]([^'\"]+)['\"]", body) or re.search(r"<exec_method[^>]*exec=['\"]([^'\"]+)['\"][^>]*name=['\"]stop['\"]", body)
        user = re.search(r"<method_credential[^>]*user=['\"](\w+)['\"]", body)
        envs = re.findall(r"<envvar\s+name=['\"](\w+)['\"]\s+value=['\"]([^'\"]*)['\"]", body)
        name = re.sub(r"[^\w.-]", "-", svc.rsplit("/", 1)[-1]).lower() or "app"
        notes = [N("Solaris SMF 매니페스트에서 만든 초안입니다 — 경로·계정을 확인하세요.")]
        lines = ["[Unit]", f"Description={svc} (SMF {path} 에서 만든 초안 — 확인 후 사용)", "After=network-online.target", "Wants=network-online.target", "", "[Service]", "Type=forking"]
        if start:
            lines.append("ExecStart=" + start.group(1).replace("%m", "").strip())
        if stop and stop.group(1).strip() not in (":kill", ":true"):
            lines.append("ExecStop=" + stop.group(1).strip())
        lines.append(f"User={user.group(1) if user else 'app'}")
        for k, v in envs:
            if k in ("LANG", "LC_ALL", "LC_CTYPE") and re.search(r"(?i)euc|^ko$|949", v):
                notes.append(N("{k}={v}(EUC-KR) 를 {k}=ko_KR.UTF-8 로 바꿔 넣었습니다 — 데이터 파일·DB 연계 인코딩도 함께 확인하세요.", k=k, v=v))
                v = "ko_KR.UTF-8"
            lines.append(f'Environment="{k}={v}"')
        if re.search(r"%[a-z{]", " ".join(lines)):
            notes.append(N("SMF 토큰(%r·%{…} 등)이 남아 있습니다 — 실제 값으로 바꾸세요."))
        unix = sorted({m.group(0) for m in PATH_RX.finditer("\n".join(lines))})
        if unix:
            notes.append(N("Unix 경로가 남아 있습니다({p}) — Linux 경로로 바꾸세요.", p=", ".join(unix[:5])))
        lines += ["Restart=on-failure", "", "[Install]", "WantedBy=multi-user.target", ""]
        out.append({"name": f"{name}.service", "from": path, "text": "\n".join(lines), "notes": notes})
    return out


# ── 본체 ────────────────────────────────────────────────────────────────
def is_script(name, data):
    k = S.kind_of(name, data[:64])
    low = name.lower()
    base = low.rsplit("/", 1)[-1]
    if base.endswith((".bat", ".cmd")):
        return False
    return k == "script" or base.startswith("crontab") or base.endswith(".cron") or bool(re.search(r"(^|/)(init\.d|rc\d\.d)/", low))


def analyze(name, text, todo):
    """(새 글, 자동 기록, 제안 목록, 셸)"""
    sh = shell_of(text) or ("cron" if "cron" in name.lower() else "sh")
    is_csh = sh in ("csh", "tcsh") or name.lower().endswith((".csh", ".tcsh"))
    kind = "csh" if is_csh else "sh"
    nl = nl_of(text)
    lines = text.split(nl) if nl == "\r\n" else text.split("\n")
    autos = {}
    sugg = []
    out_lines = []
    ksh_only = bool(KSH_ONLY.search(text))
    for i, line in enumerate(lines, 1):
        new = line
        if i == 1 and line.startswith("#!"):
            m = SHEBANG.match(line)
            exe = m.group(1) if m else ""
            if exe in ("/sbin/sh", "/usr/bin/sh", "/usr/xpg4/bin/sh"):
                new = "#!/bin/sh" + (m.group(2) or "")
                autos["auto.shebang"] = autos.get("auto.shebang", 0) + 1
            elif re.search(r"/(ksh|ksh93|ksh88)$", exe):
                if not ksh_only:
                    new = "#!/bin/bash" + (m.group(2) or "")
                    autos["auto.ksh"] = autos.get("auto.ksh", 0) + 1
                else:
                    sugg.append({"line": 1, "code": line, "rule": "sh.ksh", "title": "ksh 전용 문법이 있는 ksh 스크립트", "suggestion": "Linux 에 ksh 설치(dnf install ksh) 후 #!/bin/ksh 로 두거나, 아래 ksh 전용 줄을 bash 로 바꾼 뒤 #!/bin/bash"})
            elif is_csh:
                sugg.append({"line": 1, "code": line, "rule": "sh.csh", "title": "csh·tcsh 스크립트 — bash 로 다시 쓰기 권장", "suggestion": "#!/bin/bash  (아래 csh 줄마다 bash 예시 참고, 또는 tcsh 설치)"})
        if comment_line(new, kind):
            out_lines.append(new)
            continue
        # 자동
        for rid, rx, rep, _desc in AUTO:
            new2, k = re.subn(rx, rep, new)
            if k:
                autos[rid] = autos.get(rid, 0) + k
                new = new2
        # 제안
        hits = []
        for rid, rx, title, hint in SUGGEST:
            if re.search(rx, new):
                if rid in ("cmd.whence", "cmd.print", "cmd.setA", "cmd.typeset", "cmd.coproc") and sh not in ("ksh", "ksh93", "ksh88", "bash", "sh") :
                    continue
                h = {"line": i, "code": line.strip()[:300], "rule": rid, "title": title, "suggestion": hint}
                if rid == "path.unix":
                    h["suggestion"], h["vars"] = path_hint(new)
                hits.append(h)
        if is_csh:
            for rid, rx, conv in CSH_SUGGEST:
                m = re.match(rx, new)
                if m:
                    hits.append({"line": i, "code": line.strip()[:300], "rule": rid, "title": "csh 문법 → bash", "suggestion": conv(m), "raw": True})
                    break
        if hits and len(sugg) < MAX_SUGGEST:
            sugg.extend(hits[: MAX_SUGGEST - len(sugg)])
            if todo:
                ind = re.match(r"^\s*", new).group(0)
                for h in hits:
                    out_lines.append(f"{ind}# LINUX-TODO: {h['title']} → {fmt(h['suggestion'], h.get('vars'))}")
        out_lines.append(new)
    return nl.join(out_lines), autos, sugg, sh


def run(src, out, todo, systemd):
    t0 = time.time()
    os.makedirs(out, exist_ok=True)
    entries = []
    total = 0
    for name, size, read in S.members(src):
        sn = F.safe_name(name)
        if not sn:
            continue
        parts = sn.split("/")
        if any(p in S.SKIP_DIRS for p in parts[:-1]):
            continue
        total += size
        if total > MAX_OUT:
            raise SystemExit("압축을 푼 크기가 너무 큽니다(2GB 초과).")
        entries.append((sn, read(-1)))
    names = [n for n, _ in entries]
    files = []
    units = []
    replaced = {}
    sum_auto = {}
    nsugg = 0
    for n, data in entries:
        low = n.lower()
        if len(data) > S.MAX_TEXT:
            continue
        if low.endswith(".xml") and b"service_bundle" in data[:4096] and systemd:
            text, _ = S.decode(data)
            units += smf_units(n, text)
            continue
        if not is_script(n, data):
            continue
        text, enc = S.decode(data)
        if enc == "unknown":
            continue
        new, autos, sugg, sh = analyze(n, text, todo)
        if systemd and (START_NAME.search(n) or re.search(r"^\s*(nohup\s+)?\$?\{?JAVA(_HOME)?\}?[/\w]*java\b.*(-jar|-cp|-classpath)|catalina\.sh\s+start|startServer\.sh|startWebLogic\.sh", text, re.M)) \
                and not re.search(r"(^|/)(stop|shutdown)[\w.-]*$", low):
            units.append(draft_unit(n, text, names))
        if not autos and not sugg:
            continue
        d = ""
        if new != text:
            d = "".join(difflib.unified_diff(text.splitlines(keepends=True), new.splitlines(keepends=True), f"a/{n}", f"b/{n}", n=1))
            if len(d) > MAX_DIFF:
                d = d[:MAX_DIFF] + "\n… (너무 길어 줄임)\n"
            replaced[n] = F.encode_like(new, enc, False)
        for k, v in autos.items():
            sum_auto[k] = sum_auto.get(k, 0) + v
        nsugg += len(sugg)
        files.append({"file": n, "shell": sh, "encoding": enc, "auto": autos, "suggest": sugg, "diff": d})
    # 같은 이름 유닛은 번호를 붙임
    seen = {}
    for u in units:
        base = u["name"][:-8]
        k = seen.get(base, 0)
        seen[base] = k + 1
        if k:
            u["name"] = f"{base}-{k + 1}.service"
    with zipfile.ZipFile(os.path.join(out, "linux.zip.tmp"), "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in entries:
            z.writestr(n, replaced.get(n, data))
        for u in units:
            p = f"deploy/systemd/{u['name']}"
            if p in names:
                p = f"deploy/systemd/draft-{u['name']}"
            u["path"] = p
            z.writestr(p, u["text"].encode("utf-8"))
    os.replace(os.path.join(out, "linux.zip.tmp"), os.path.join(out, "linux.zip"))
    files.sort(key=lambda f: (-len(f["suggest"]) - sum(f["auto"].values()), f["file"]))
    res = {"version": VERSION, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "todo": todo, "systemd": systemd,
           "summary": {"scripts": sum(1 for n, d in entries if len(d) <= S.MAX_TEXT and is_script(n, d)), "files": len(files),
                       "auto": sum(sum_auto.values()), "suggest": nsugg, "units": len(units), "changed": len(replaced)},
           "autoRules": [{"id": rid, "desc": desc, "count": sum_auto.get(rid, 0)} for rid, _, _, desc in AUTO] +
                        [{"id": "auto.shebang", "desc": "#!/sbin/sh·/usr/bin/sh → #!/bin/sh", "count": sum_auto.get("auto.shebang", 0)},
                         {"id": "auto.ksh", "desc": "ksh 전용 문법이 없는 ksh 스크립트의 #! → bash", "count": sum_auto.get("auto.ksh", 0)}],
           "files": files, "units": units, "seconds": round(time.time() - t0, 2)}
    p = os.path.join(out, "linux.json")
    with open(p + ".tmp", "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    os.replace(p + ".tmp", p)
    s = res["summary"]
    print(f"MIGRATE_LINUX scripts={s['scripts']} files={s['files']} auto={s['auto']} suggest={s['suggest']} units={s['units']} seconds={res['seconds']}")
    return 0


def main():
    for st in (sys.stdout, sys.stderr):
        try:
            st.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="마이그레이션 Unix → Linux 스크립트 전환")
    ap.add_argument("archive")
    ap.add_argument("--out", required=True)
    ap.add_argument("--todo", action="store_true", help="직접 고칠 줄 위에 # LINUX-TODO 주석")
    ap.add_argument("--no-systemd", action="store_true", help="systemd 유닛 초안을 만들지 않음")
    a = ap.parse_args()
    return run(a.archive, a.out, a.todo, not a.no_systemd)


if __name__ == "__main__":
    sys.exit(main())
