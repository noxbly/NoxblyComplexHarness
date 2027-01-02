#!/usr/bin/env python3
"""
harness.py — 로컬 LLM용 실전 코딩 하네스
================================================================
raw 모델을 받아 "생성 → 검증 → 수정 → (실패 시) 에스컬레이션"을
자동으로 돌리는 오케스트레이션 계층.

구현한 하네스 요소:
  · 모델 라우팅   : 이미지가 있으면 비전 모델로 '명세' 추출 후 코더에 전달
  · 에이전트 루프 : 생성 → 검증 → 오류 먹여 수정 (최대 N회)
  · 검증·피드백   : html/viz는 verify.js (종료 코드), spa는 npm run build, java는 javac 컴파일 + 제한 실행
  · 에스컬레이션  : 1차 모델이 N회 안에 못 고치면 더 큰 모델로 승격
  · 가드레일      : 반복 상한 + 서브프로세스 타임아웃 + aider 셸 명령 제안 차단
  · 관측 가능성   : 단계별 로그(텍스트 또는 --json 이벤트) + 반복마다 결과 스냅샷

수정 모드(--edit, 2026-12-25): 작업 폴더의 기존 대상 파일을 "요청한 부분만" 고침
  · 지시문을 '기존 기능·구조 유지 + 요청 부분만 수정'으로 감싸고, --context-file 의 이전 지시 이력을 함께 넘김
  · 시작 파일과 바이트까지 같으면 "변경 없음"으로 검증 실패 처리 (작은 모델이 아무것도 안 하고 끝내는 경우)
  · 다음 모델로 승격할 때는 앞 모델이 망가뜨린 파일이 아니라 시작 파일로 되돌린 뒤 시작

모드:
  html : 일반 페이지. JS 오류·콘솔 오류·가로 넘침만 검사
  viz  : 수학 시각화 페이지. html 검사 + window.__viz={MODS,select} 노출 필수
  spa  : 작업 폴더에서 npm run build 성공 여부
  java : (2026-12-25 1단계) 단일 .java 파일 — javac 컴파일 → java 로 실행(표준 입력 없음·시간·메모리·출력량 제한,
         JDK 23 이하는 보안 관리자로 파일·네트워크·프로세스 실행 차단) → 종료 코드 0 + 출력이 있으면 통과.
         실행 출력은 snapdir/out-<사다리>-<시도>.txt
         --test-file <클래스>Test.java (2단계): JUnit 5 테스트도 모두 통과해야 성공. 모델에게는 aider --read 로
         읽기 전용으로만 줌. JUnit 실행 jar 는 --install-junit 으로 tools/ 에 받음 (Maven Central, SHA-1 확인)

temperature(--temperature, 2026-12-25): aider 는 기본 temperature 0 이라 같은 모델 반복이 토큰 수까지 같았음
  → snapdir/aider-settings.yml(aider/extra_params) 로 모든 모델 요청에 temperature 를 넣음

사용 예:
  python harness.py --task "버튼 누르면 숫자 증가하는 카운터. Vue3 CDN, 20줄." --target index.html
  python harness.py --task "이 화면을 재현" --target index.html --image ui.png
  python harness.py --task "사각파 근사 페이지" --target fourier.html --mode viz
  python harness.py ... --workdir runs/r1/work --snapdir runs/r1 --json   # 웹 UI용
  python harness.py ... --dry-run        # 실제 실행 없이 명령만 출력(안전 점검)

이벤트(--json, 표준출력 한 줄에 하나): 모두 {"ev":..., "ts":...} 포함
  start, vision, model, gen, aider(log·prompt 파일명), stray(대상 외 파일), snapshot, verify(passed·output·tests), escalate, done(ok), error,
  test(java 모드 JUnit 테스트 파일 — --test-file), plan(계획 단계 명세 — --plan-file),
  security(성공 뒤 생성 코드 보안 점검 — files·counts{high,medium,low}·findings[{sev,rule,file,line,msg,code}]·warn, 12-26)
  verify 의 quality={score,warns}(HTML 품질 점수, 12-26)·spec={total,missing}(명세 문구 대조, 12-26)

사전 준비:
  · Ollama 실행 중 (ollama serve), 비전/코더 모델 pull 완료
  · aider 설치 (PATH에 있어야 함)
  · html/viz 모드면 이 파일과 같은 폴더에 verify.js + npm i + npx playwright install chromium
  · 클라우드 에스컬레이션을 쓰려면 해당 API 키 env 설정 (예: OPENROUTER_API_KEY)
"""

import argparse, base64, json, os, re, shutil, subprocess, sys, urllib.error, urllib.parse, urllib.request
import html as htmllib
from datetime import datetime

# ───────────────────────── 설정 (여기만 바꾸면 됨) ─────────────────────────
VISION_MODEL = "qwen2.5vl:7b"                 # 이미지 해석용 (Ollama 태그)
OLLAMA_URL   = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")

# 코더 모델 "사다리": 앞에서부터 시도하고, 실패하면 다음(더 큰) 모델로 승격.
# --ladder 로 실행마다 바꿀 수 있음. 클라우드는 해당 API 키 env가 필요합니다.
# 기본: GPU 없는 PC(RAM 16GB, CPU 실행)에서도 돌릴 수 있는 크기. 두 모델 모두 Apache 2.0(회사 업무 사용 가능).
# qwen2.5-coder:3b 는 연구·평가용 라이선스(Qwen RESEARCH LICENSE)라 기본값에 넣지 않음.
# GPU 16GB 급이면 --ladder ollama/qwen2.5-coder:7b,ollama/qwen2.5-coder:14b 권장
CODER_LADDER = [
    "ollama/qwen2.5-coder:1.5b",              # 1차 (가장 빠름 · 약 1.0GB)
    "ollama/qwen2.5-coder:7b",                # 2차 (더 정확 · 약 4.7GB)
    # "ollama/qwen2.5-coder:14b",             # GPU 있는 PC용 (약 9GB)
    # "openrouter/deepseek/deepseek-chat",    # 3차 (클라우드 · 필요 시 주석 해제)
]

# 웹 페이지(html)를 만들 때 먼저 쓸 모델 (2027-01-01) — 모델 순서를 따로 정하지 않았고, 설치돼 있고, 메모리가 넉넉할 때만.
# 같은 요청(영어 문법 학습 html+js) 비교: 3b·7b 는 글만 있고 동작이 없었고, gemma4:12b 는 첫 시도에 동작하는 퀴즈까지 만듦(107초).
# 바꾸기: HARNESS_WEB_FIRST_MODEL=ollama/이름, 끄기: off. web/lib/env.ts 도 이 값을 읽어 화면에 보여 줌
WEB_FIRST_MODEL = "ollama/gemma4:12b"

# 웹 환경설정(실행 환경 탭)에서 바꾼 기본 순서 — 이 PC 전용 파일(git 제외). 있으면 위 목록 대신 씀 (2026-12-25)
# 데이터 폴더(설정·tools/) — 설치 파일은 VIZ_DATA_DIR 로 프로그램 폴더와 분리, 없으면 이 파일이 있는 폴더 (웹 lib/config.ts DATA_DIR 과 같음)
DATA_DIR = os.environ.get("VIZ_DATA_DIR") or os.path.dirname(os.path.abspath(__file__))
HARNESS_CONFIG = os.path.join(DATA_DIR, ".viz-harness.json")

_CLOUD_TAG = re.compile(r":([^:/]*-)?cloud$", re.I)

def is_cloud_model(model):
    """Ollama 클라우드 모델인지(2027-01-01) — ollama/ 로 시작해 로컬처럼 보이지만 지시·소스가 외부 서버로 나감.
    태그(cloud·…-cloud) 또는 Ollama 가 목록에 적는 원격 표시(이름을 바꿔도 남음)로 확인. web/lib/model-catalog.ts isCloudName 과 같은 규칙"""
    if not model.startswith(("ollama/", "ollama_chat/")):
        return False
    name = model.split("/", 1)[1]
    if _CLOUD_TAG.search(name):
        return True
    try:
        with urllib.request.urlopen(f"{OLLAMA_URL}/api/tags", timeout=4) as r:
            tags = json.loads(r.read()).get("models") or []
    except Exception:
        return False   # Ollama 가 꺼져 있음 — 모델 호출이 실패로 알려 줌
    return any(_model_key(t.get("name") or "") == _model_key(name) and (t.get("remote_host") or t.get("remote_model")) for t in tags)

def no_think(model):
    """aider 설정에 넣을 생각 모드 끄기 줄 — Ollama 모델만(litellm 이 think 를 그대로 넘김, 생각 기능이 없는 모델도 받음).
    켜 두면 qwen3.5:9b 가 3,000토큰을 생각만 하다 답이 비었음(2027-01-01 실측)"""
    return ["    think: false"] if model.startswith(("ollama/", "ollama_chat/")) else []

def no_think_args(model, folder):
    """고치기(assist-edit.py·migrate-repair.py)용 aider 인자"""
    if not no_think(model):
        return []
    p = os.path.join(folder, "aider-settings.yml")
    with open(p, "w", encoding="utf-8") as f:
        f.write("\n".join(["- name: aider/extra_params", "  extra_params:"] + no_think(model)) + "\n")
    return ["--model-settings-file", p]

def configured_ladder():
    try:
        with open(HARNESS_CONFIG, encoding="utf-8") as f:
            v = json.load(f).get("ladder")
        if isinstance(v, list) and v and all(isinstance(x, str) and x.strip() for x in v):
            return [x.strip() for x in v]
    except (OSError, ValueError, AttributeError):
        pass
    return None

def total_memory():
    """이 PC 메모리(바이트) — 알 수 없으면 0"""
    try:
        if os.name == "nt":
            import ctypes
            class MS(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong)] + [(n, ctypes.c_ulonglong) for n in
                            ("ullTotalPhys", "ullAvailPhys", "ullTotalPageFile", "ullAvailPageFile", "ullTotalVirtual", "ullAvailVirtual", "ullAvailExtendedVirtual")]
            m = MS()
            m.dwLength = ctypes.sizeof(MS)
            return int(m.ullTotalPhys) if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)) else 0
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (OSError, ValueError, AttributeError):
        return 0

def room_for_large():
    """12B 모델을 쓸 만한 메모리인지 — Mac 16GB, Windows·Linux 24GB 이상(0.5GB 여유). web/lib/image-jobs.ts roomForAccurate 와 같은 기준"""
    return total_memory() >= ((16 if sys.platform == "darwin" else 24) - 0.5) * 1024 ** 3

def default_ladder(mode):
    """순서를 따로 정하지 않았을 때의 모델 순서 — html 은 쓸 수 있으면 WEB_FIRST_MODEL 먼저, 그다음 기본 순서의 마지막(가장 큰) 모델"""
    first = os.environ.get("HARNESS_WEB_FIRST_MODEL", "").strip() or WEB_FIRST_MODEL
    if mode != "html" or first.lower() in ("off", "0", "false") or not first.startswith("ollama/") or not room_for_large():
        return CODER_LADDER
    try:
        with urllib.request.urlopen(f"{OLLAMA_URL}/api/tags", timeout=4) as r:
            names = [_model_key(t.get("name") or "") for t in json.loads(r.read()).get("models") or []]
    except Exception:
        return CODER_LADDER
    if _model_key(first.split("/", 1)[1]) not in names:
        return CODER_LADDER
    return [first] + [m for m in CODER_LADDER[-1:] if m != first]

JAVA_RUN_TIMEOUT = int(os.environ.get("HARNESS_JAVA_RUN_TIMEOUT", 10))  # java 모드: 생성된 프로그램 1회 실행 제한(초)
JAVA_OUT_MAX     = 64 * 1024   # 실행 출력은 앞 64KB 만 보관
JAVA_OUT_KILL    = 1024 * 1024 # 1MB 넘게 쏟아내면 바로 종료 (무한 출력 방지)
MAX_ITERS       = 4        # 모델당 수정 시도 횟수 (--max-iters)
VISION_TIMEOUT  = int(os.environ.get("HARNESS_VISION_TIMEOUT", 900))  # 비전 모델 1회 호출 제한(초) — aider 와 따로 (--vision-timeout, 2026-12-25)
AIDER_TIMEOUT   = int(os.environ.get("HARNESS_AIDER_TIMEOUT", 900))  # aider 1회 호출 타임아웃(초) · 12-28 600→900: 이 PC(CPU) 7b 는 초당 3.5~4토큰이라 긴 페이지(구구단 2,100토큰)가 10분에 두 번 잘림 (--aider-timeout)
VERIFY_TIMEOUT  = 180      # 검증 1회 타임아웃(초)
# ──────────────────────────────────────────────────────────────────────────

HERE = os.path.dirname(os.path.abspath(__file__))
VERIFY_JS = os.path.join(HERE, "verify.js")

def quality_flags():
    """verify.js 품질 옵션 — 12-27 E5: 디자인을 바꾸는 이어서 수정이면 낮은 글자 대비(3:1 미만)를 실패로"""
    if not Ctx.quality:
        return []
    narrow_ok = Ctx.final_try or NARROW_OK_RX.search(f"{Ctx.user_task} {Ctx.context}")
    return (["--quality"] + (["--contrast-fail"] if Ctx.contrast_fail else []) + (["--allow-narrow"] if narrow_ok else [])
            + (["--allow-faint"] if Ctx.final_try else []) + (["--text"] if Ctx.mode in ("html", "viz") else []))
# 일부러 좁게 만드는 요청 — 넓은 화면에서 휴대폰 폭으로 붙은 것을 실패로 보지 않음
NARROW_OK_RX = re.compile(r"모바일|휴대폰|핸드폰|스마트폰|폰 ?화면|앱 ?화면|좁은|세로형|mobile|phone|narrow", re.I)
PAGE_CHECK_JS = os.path.join(HERE, "page-check.js")
SECURITY_PY = os.path.join(HERE, "security_check.py")   # 12-26 생성 코드 보안 점검(경고용)
# 12-27 수식 표시 — 결과에 LaTeX 수식(\( \)·\[ \]·$$ $$)이 있는데 수식 스크립트가 없으면 하네스가 MathJax 를 넣음(ensure_mathjax).
# 판을 고정하고 SRI(integrity) 를 붙임 — 보안 점검의 "integrity 없는 CDN" 경고가 나지 않게. 판을 올리면 해시도 다시 계산:
#   curl -s https://cdn.jsdelivr.net/npm/mathjax@<판>/tex-chtml.js | openssl dgst -sha384 -binary | openssl base64 -A
MATHJAX_SRC = "https://cdn.jsdelivr.net/npm/mathjax@4.1.3/tex-chtml.js"
MATHJAX_SRI = "sha384-IgpmJyK7IVIVd18E1Ubslp9a1s6/6VBt9aJFbpzNIJPPMaxwEV7OxR/xY0hHbSck"
SPA_TEST_JS = os.path.join(HERE, "spa-test.js")   # SPA 동작 테스트 실행기 (12-26)
SPA_TEST_TIMEOUT = int(os.environ.get("HARNESS_SPA_TEST_TIMEOUT", 120))

# Windows 파이프 기본 인코딩(cp949)에서 이모지·한글 출력 시 죽지 않도록
for s in (sys.stdout, sys.stderr):
    try: s.reconfigure(encoding="utf-8")
    except Exception: pass

class Ctx:
    json_mode = False
    mode = "html"
    edit_format = None     # aider 편집 형식 (작은 모델은 whole 이 안정적)
    settings_file = None   # --temperature 가 있으면 aider 모델 설정 파일 경로
    temperature = None     # 12-27 A2: 사용자가 준 temperature (같은 답 반복 시 올려서 다시 시도할 때 기준)
    plan_text = ""         # 12-27 D5: 확인한 명세 — 결과 점검에서 명세의 디자인 세부가 들어갔는지 봄
    has_design = False     # 12-27 B2: 참고 디자인·명세 디자인 절·전체 분위기 바꾸기 — 있으면 기본 모양 규칙을 안 붙임
    call_timeout = None    # 12-28: 이번 모델의 aider 1회 제한(작은 모델은 짧게)
    call_max_tokens = None # 12-28: 이번 모델의 답 길이 상한(token_cap — 끝없이 쓰는 것 막기)
    last_timeout = False   # 12-27 F4: 마지막 aider 호출이 시간 초과였는지
    early = None           # 12-27 A2: 같은 실패 반복으로 일찍 다음 모델로 넘긴 이유 (승격 문구용)
    spa_fw = "react"       # SPA 모드 프레임워크 (react·vue·next)
    spa_multi = False      # SPA 3단계(12-26): 컴포넌트 파일 나누기 허용
    html_multi = False     # 여러 페이지 사이트(12-26, html 모드)
    assets = []            # 12-27 D2: 결과에 넣을 이미지 [{name, role, width, height}] — 작업 폴더 assets/<name>
    redesign = False       # 12-27 E4: 이어서 수정 '전체 분위기 바꾸기'
    contrast_fail = False  # 12-27 E5: 디자인을 바꾸는 이어서 수정(참고 디자인·전체 분위기 바꾸기)이면 True
    quality = True         # HTML 품질 검사(12-26) — verify.js --quality + 명세 문구 대조, --no-quality 로 끔
    plan_phrases = []      # 계획 단계 명세에서 뽑은 "문구" — 결과물에 그대로 있어야 함
    plan_where = {}        # 문구 → 명세의 어느 줄에서 나왔는지 ("[기능] …") — 고칠 때 무엇을 만들지 알려 줌
    last_spec = None       # 마지막 검증의 명세 대조 결과 {total, missing}
    design = ""            # 2027-01-01: 참고 디자인 값 — 강조색을 실제로 썼는지 봄(request_gaps)
    context = ""           # 이어서 수정: 이전 지시 이력
    original = None        # 이어서 수정: 시작 파일 글
    final_try = False      # 마지막 모델의 마지막 시도 — 모양만 아쉬운 항목(강조색·좁은 폭)으로 결과를 통째로 버리지 않음
    rendered = ""          # 2027-01-01: 마지막 검증에서 화면에 그려진 글자(verify.js --text, h1 뺌) — 내용 검사용
    user_task = ""         # 사용자가 쓴 작업 지시 원문(명세·참고 디자인을 붙이기 전) — 내용 검사(content_gate)용, 12-27
    target = ""
    read_files = []        # aider --read 로 보여 줄 참고 파일(읽기 전용) — SPA 진입 파일 등
    test_file = None       # java 모드 JUnit 테스트(읽기 전용) 경로 — snapdir/test/<클래스>Test.java
    snapdir = "."
    aider_calls = 0

def emit(ev, text="", **data):
    """텍스트 로그(harness.log)는 항상, 콘솔에는 텍스트 또는 JSON 한 줄."""
    now = datetime.now()
    line = f"{now:%H:%M:%S} [{ev.upper()}] {text}".rstrip()
    with open(os.path.join(Ctx.snapdir, "harness.log"), "a", encoding="utf-8") as f:
        f.write(line + "\n")
    if Ctx.json_mode:
        print(json.dumps({"ev": ev, "ts": now.isoformat(timespec="seconds"), "msg": text, **data},
                         ensure_ascii=False), flush=True)
    else:
        print(line, flush=True)

def which(cmd):
    """Windows에서 npm.cmd 같은 실행 파일도 찾도록."""
    return shutil.which(cmd) or cmd

def find_aider():
    """aider 실행 파일 경로. PATH 에 없어도 흔한 설치 위치를 직접 찾아봄.
    (aider-install 은 ~/.local/bin 에 설치하고 PATH 는 '새 터미널부터' 적용되므로,
     그 전에 켠 웹 서버·에디터에서 띄운 하네스는 PATH 만으로는 못 찾음)"""
    env = os.environ.get("HARNESS_AIDER")
    if env:
        return env if os.path.isfile(env) else None
    found = shutil.which("aider")
    if found:
        return found
    exe = "aider.exe" if os.name == "nt" else "aider"
    py_dir = os.path.dirname(sys.executable)
    cands = [os.path.join(os.path.expanduser("~"), ".local", "bin", exe),
             os.path.join(py_dir, "Scripts", exe), os.path.join(py_dir, exe)]
    try:
        import sysconfig
        cands.append(os.path.join(sysconfig.get_path("scripts", f"{os.name}_user"), exe))
    except Exception:
        pass
    return next((c for c in cands if os.path.isfile(c)), None)

def aider_argv(aider):
    """aider 실행 명령 앞부분. HARNESS_AIDER 가 python 실행 파일이면 ``python -m aider`` 로 부름 —
    설치 파일에 넣은 Python 의 Scripts/aider.exe 는 빌드한 곳의 경로가 박혀 있어 설치 폴더로 옮기면 못 쓰기 때문"""
    name = os.path.basename(aider or "").lower()
    if name in ("python", "python.exe", "python3", "python3.exe"):
        return [aider, "-m", "aider"]
    return [aider]

def tail(s, n):
    return s[-n:] if s else ""

# ── 모델 라우팅: 이미지 → 비전 모델로 '명세' 추출 ──────────────────────────
DESIGN_PROMPT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "prompts", "vision-design.txt")

def design_prompt(palette=""):
    """디자인 값만 뽑는 비전 프롬프트 (웹 서버의 디자인 추출과 같은 파일을 씀)"""
    try:
        with open(DESIGN_PROMPT_FILE, encoding="utf-8") as f:
            tpl = f.read()
    except OSError:
        tpl = "이 UI 화면의 디자인 값(색 #RRGGBB·글꼴·글자 크기·간격·모서리·그림자·레이아웃)만 20줄 이내로 써줘.\n{palette}"
    hint = f"[픽셀에서 잰 실제 주요 색]\n{palette.strip()}" if palette and palette.strip() else ""
    return tpl.replace("{palette}", hint)

# ── Ollama 메모리 (12-25) ─────────────────────────────────────────────────
# CPU 전용·RAM 16GB PC 에서 직전 실행의 코딩 모델(기본 5분 유지)과 비전 7b 가 함께 올라가
# llama-server 가 std::bad_alloc 으로 죽던 문제 → 비전 호출 전 다른 모델을 내리고, 끝나면 비전 모델도 바로 내림.
MEMORY_ERR_RE = re.compile(r"bad_alloc|out of memory|failed to allocate|unable to allocate|insufficient memory|"
                           r"not enough memory|requires more system memory|cudaMalloc", re.I)

def _model_key(m):
    return (m if ":" in m else m + ":latest").lower()

def ollama_unload_others(keep):
    """keep 말고 올라와 있는 Ollama 모델을 내림. 내린 이름 목록 (실패는 무시)"""
    freed = []
    try:
        with urllib.request.urlopen(f"{OLLAMA_URL}/api/ps", timeout=5) as r:
            names = [m.get("name") or m.get("model") or "" for m in json.loads(r.read()).get("models", [])]
    except Exception:
        return freed
    for name in names:
        if not name or _model_key(name) == _model_key(keep):
            continue
        try:
            req = urllib.request.Request(f"{OLLAMA_URL}/api/generate",
                                         data=json.dumps({"model": name, "keep_alive": 0}).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=15):
                freed.append(name)
        except Exception:
            pass
    return freed

def vision_describe(image_path, dry=False, purpose="recreate"):
    if purpose == "design":
        prompt = design_prompt()
    else:
        prompt = ("이 UI 화면을 코드로 재현하기 위한 명세를 써줘. "
                  "레이아웃, 구성요소와 위치, 색상, 간격, 폰트 느낌. 코드 말고 명세만.")
    if dry:
        emit("vision", f"[dry] {VISION_MODEL} <- {image_path}", model=VISION_MODEL, chars=0, dry=True)
        return "[dry-run 명세]"
    with open(image_path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode()
    # 개선 1: 다른 모델(직전 실행의 코딩 모델 등)을 먼저 내려 비전 모델이 쓸 메모리 확보
    freed = ollama_unload_others(VISION_MODEL)
    if freed:
        emit("vision", f"메모리 확보: 다른 모델 {len(freed)}개를 내림 ({', '.join(freed)})", model=VISION_MODEL, phase="freed", freed=freed)
    # 개선 2: 바로 이어서 aider 가 코딩 모델을 올리므로 비전 모델은 끝나자마자 내림 (keep_alive 0)
    body = json.dumps({"model": VISION_MODEL, "prompt": prompt,
                       "images": [b64], "stream": False, "keep_alive": 0}).encode()
    req = urllib.request.Request(f"{OLLAMA_URL}/api/generate", data=body,
                                 headers={"Content-Type": "application/json"})
    emit("vision", f"{VISION_MODEL} 로 이미지 해석 시작 (최대 {VISION_TIMEOUT}초)", model=VISION_MODEL,
         phase="start", timeout=VISION_TIMEOUT)
    t0 = datetime.now()
    try:
        with urllib.request.urlopen(req, timeout=VISION_TIMEOUT) as r:
            res = json.loads(r.read())
    except Exception as e:  # 시간 초과(socket.timeout/URLError)·연결 실패 — 원인을 분명히 남기고 중단
        sec = round((datetime.now() - t0).total_seconds())
        detail = str(e)
        if isinstance(e, urllib.error.HTTPError):  # Ollama 는 500 본문에 {"error": "..."} 로 진짜 원인을 줌
            try:
                detail = json.loads(e.read().decode("utf-8", "replace")).get("error") or detail
            except Exception:
                pass
        if MEMORY_ERR_RE.search(detail):  # 개선 3: 메모리 부족은 할 일을 알려 줌
            emit("error", f"비전 모델 {VISION_MODEL} 메모리 부족 — 이미지를 처리하지 못했습니다. "
                          f"잠시 뒤 다시 실행하거나 다른 프로그램을 닫으세요. ({detail}, {sec}초)",
                 fatal=True, sec=sec, kind="memory")
            raise SystemExit(2)
        reason = "시간 초과" if "timed out" in detail.lower() else f"{type(e).__name__}: {detail}"
        emit("error", f"비전 모델 {VISION_MODEL} 호출 실패 — {reason} ({sec}초). "
                      f"--vision-timeout 을 늘리거나 이미지를 작게 해 보세요.", fatal=True, sec=sec)
        raise SystemExit(2)
    spec = res.get("response", "").strip()
    sec = round((datetime.now() - t0).total_seconds())
    emit("vision", f"명세 {len(spec)}자 추출 ({sec}초)", model=VISION_MODEL, phase="done", chars=len(spec), spec=spec, sec=sec,
         eval_count=res.get("eval_count"), prompt_eval_count=res.get("prompt_eval_count"))
    return spec

# ── 작업 폴더 파일 목록 (aider 가 대상 외 파일을 만들었는지 감지용) ──────────
def work_files():
    out = set()
    for root, dirs, files in os.walk("."):
        dirs[:] = [d for d in dirs if not d.startswith(".aider") and d != "node_modules"]
        for f in files:
            if not f.startswith(".aider"):
                out.add(os.path.normpath(os.path.join(root, f)))
    return out

def spa_fix_paths(target):
    """aider 는 git 이 아닌 폴더에서 열어 둔 파일들의 공통 폴더(예: src/)를 기준으로 경로를 풀어서, 모델이 'src/components/X.jsx'
    라고 쓰면 src/src/components/X.jsx 가 생김 (12-26 확인) → 겹친 첫 폴더를 한 단계 올림. 같은 이름이 있으면 새로 쓴 쪽이 이김"""
    top = target.replace(os.sep, "/").split("/")[0]
    dup = os.path.join(top, top)
    if "/" not in target.replace(os.sep, "/") or not os.path.isdir(dup):
        return []
    moved = []
    for root, dirs, files in os.walk(dup):
        for f in files:
            src = os.path.join(root, f)
            dst = os.path.join(top, os.path.relpath(src, dup))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.move(src, dst)
            moved.append(dst.replace(os.sep, "/"))
    shutil.rmtree(dup, ignore_errors=True)
    return moved

def quarantine_stray(before, target, n):
    """aider 가 대상 외 새 파일을 만들면 snapdir/stray-N/ 으로 옮기고 이름 목록을 돌려줌.
    (작은 모델이 수정 지시를 받고 엉뚱한 새 파일에 코드를 쓰는 일이 실제로 있었음 — 2026-12-24 3b)"""
    stray = sorted(work_files() - before - {os.path.normpath(target)})
    if (Ctx.mode == "spa" and Ctx.spa_multi) or (Ctx.mode == "html" and Ctx.html_multi):
        # SPA 3단계·여러 페이지 사이트(12-26): 허용된 폴더·확장자의 파일은 결과물로 인정 (템플릿 파일·너무 큰 파일·개수 초과는 격리)
        keep = set(extra_files())
        stray = [f for f in stray if f.replace(os.sep, "/") not in keep]
    if not stray:
        return []
    dst = os.path.join(Ctx.snapdir, f"stray-{n}")
    for f in stray:
        os.makedirs(os.path.dirname(os.path.join(dst, f)) or dst, exist_ok=True)
        shutil.move(f, os.path.join(dst, f))
    emit("stray", f"대상 외 파일 생성 → stray-{n}/ 로 격리: {', '.join(stray)}", call=n, files=stray)
    return stray

# ── aider 호출 (비대화형) ──────────────────────────────────────────────────
def run_aider(model, target, message, dry=False, hot=False):
    """aider 를 한 번 부르고, 대상 외로 만든 파일 목록을 돌려줌."""
    Ctx.aider_calls += 1
    n = Ctx.aider_calls
    # 지시문은 파일로 넘김: 여러 줄 인자가 Windows .cmd 래퍼에서 잘리고 명령줄 길이 제한(~32K)도 있어서
    msg_path = os.path.join(Ctx.snapdir, f"msg-{n}.txt")
    with open(msg_path, "w", encoding="utf-8") as mf:
        mf.write(message)
    aider = find_aider() or ("aider" if dry else None)   # dry-run 은 설치 안 돼 있어도 명령만 보여 줌
    if not aider:
        emit("error", "aider 실행 파일을 찾을 수 없음 — 설치: python -m pip install aider-install 후 aider-install "
                      "(설치 위치가 특이하면 HARNESS_AIDER 환경변수에 전체 경로 지정)", fatal=True)
        raise SystemExit(2)
    extra = [x for f in extra_files() for x in ("--file", f)]
    cmd = [*aider_argv(aider), "--model", model, "--message-file", msg_path,
           "--file", target, *extra, "--yes-always",
           "--no-auto-commits", "--no-show-model-warnings",
           "--no-suggest-shell-commands",      # --yes-always 로 셸 명령이 자동 실행되지 않게
           "--no-check-update", "--no-pretty", "--no-stream",
           # 작업 폴더(runs/<id>/work)는 NCH 저장소의 .gitignore 대상이라 git 모드면 aider가 파일을 빼 버림
           "--no-git", "--analytics-disable", "--no-show-release-notes",
           "--no-detect-urls", "--no-fancy-input", "--encoding", "utf-8",
           "--map-tokens", "0",                # 파일 1개 작업이라 저장소 맵 불필요 (CPU 실행 시간 절약)
           # 12-28: 한 번 부르고 끝나는 호출이라 대화 기록 요약이 필요 없음 — 7b 답(5분 10초) 뒤에 같은 모델로 요약을 2번 더 돌려 2분 10초를 썼음
           "--max-chat-history-tokens", "1000000"]
    if Ctx.edit_format:
        cmd += ["--edit-format", Ctx.edit_format]
    settings = call_settings(hot, model)
    if settings:
        cmd += ["--model-settings-file", settings]
    if Ctx.test_file:
        cmd += ["--read", Ctx.test_file]
    for rf in Ctx.read_files:
        cmd += ["--read", rf]   # 테스트는 보여만 주고 고치지 못하게
    shown = "aider " + " ".join(f'"{c}"' if " " in c or "\n" in c else c for c in cmd[1:])
    if dry:
        emit("aider", f"[dry] {shown[:300]}", call=n, model=model, dry=True, prompt=os.path.basename(msg_path))
        return []
    log_path = os.path.join(Ctx.snapdir, f"aider-{n}.log")
    before = work_files()
    Ctx.last_timeout = False
    try:
        with open(log_path, "w", encoding="utf-8") as lf:
            r = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT,
                               timeout=Ctx.call_timeout or AIDER_TIMEOUT, env={**os.environ, "PYTHONIOENCODING": "utf-8",
                                    # aider 는 이 값으로 Ollama 를 찾음 (없으면 연결 실패)
                                    "OLLAMA_API_BASE": os.environ.get("OLLAMA_API_BASE", OLLAMA_URL)})
        emit("aider", f"{model} 호출 #{n} 종료 (rc={r.returncode})", call=n, model=model,
             rc=r.returncode, log=os.path.basename(log_path), prompt=os.path.basename(msg_path))
    except subprocess.TimeoutExpired:
        Ctx.last_timeout = True   # 12-27 F4: 시간 초과 — 작은 모델은 같은 지시로 또 돌리지 않고 다음 모델로
        emit("aider", f"{model} 호출 #{n} 타임아웃 ({Ctx.call_timeout or AIDER_TIMEOUT}s 초과)", call=n, model=model,
             rc=None, timeout=True, log=os.path.basename(log_path), prompt=os.path.basename(msg_path))
    except FileNotFoundError:
        emit("error", f"aider 실행 실패 — 파일을 실행할 수 없음: {aider}", fatal=True)
        raise SystemExit(2)
    if Ctx.mode == "spa":
        spa_fix_paths(target)
    return quarantine_stray(before, target, n)

# ── 반복 결과 스냅샷 ───────────────────────────────────────────────────────
def snapshot(target, rung, it, dry=False):
    if dry or not os.path.isfile(target):
        return
    base, ext = os.path.splitext(os.path.basename(target))
    name = f"iter-{rung}-{it}{ext}"
    shutil.copyfile(target, os.path.join(Ctx.snapdir, name))
    extras = extra_files()
    if extras:
        # 3단계(12-26): 나눈 컴포넌트 파일도 시도별로 남김 — iter-<사다리>-<시도>.files/<상대 경로>
        d = os.path.join(Ctx.snapdir, f"iter-{rung}-{it}.files")
        shutil.rmtree(d, ignore_errors=True)
        for rel in extras:
            os.makedirs(os.path.dirname(os.path.join(d, *rel.split("/"))), exist_ok=True)
            shutil.copyfile(rel, os.path.join(d, *rel.split("/")))
    emit("snapshot", f"{target} → {name}" + (f" (+ 파일 {len(extras)}개)" if extras else ""), rung=rung, iter=it, file=name, extras=extras)

# ── 검증 (결정론적 피드백) ──────────────────────────────────────────────────
def verify(target, mode, dry=False, rung=0, it=0):
    if dry:
        return True, "[dry-run ok]"
    Ctx.last_spec = None
    if mode == "java":
        return spec_gate(target, *verify_java(target, rung, it))
    try:
        if mode == "spa":
            return content_gate(target, mode, *spec_gate(target, *verify_spa(target, Ctx.spa_fw, rung, it)))
        add_mathjax(target, mode)   # 12-27 수식이 있으면 MathJax 를 넣고 나서 검사(화면에 수식이 그려진 상태로)
        if mode == "html" and Ctx.html_multi:
            ok, out = verify_site(target, rung, it)
        else:
            cmd = [which("node"), VERIFY_JS, target, "--out", Ctx.snapdir] + quality_flags()
            if mode == "viz":
                cmd.append("--viz")
            r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", timeout=VERIFY_TIMEOUT)
            out = r.stdout + r.stderr
            # 종료 코드 + 마지막 판정 줄 둘 다 PASS 여야 통과 (verify.js가 중간에 죽은 경우 대비)
            ok = r.returncode == 0 and "VERIFY_RESULT PASS" in out
        out = take_rendered(out)
        ok, out = spec_gate(target, ok, out)
        ok, out = content_gate(target, mode, ok, out)   # 12-27 자리표시·본문 분량
        if Ctx.test_file:
            return html_behavior(target, ok, out, rung, it)
        return ok, out
    except subprocess.TimeoutExpired:
        return False, f"Error: 검증 타임아웃 ({VERIFY_TIMEOUT}s 초과)"

# ── 수식 표시 (12-27) ────────────────────────────────────────────────────
MATH_RX = re.compile(r"\\\((?:(?!\\\)).){1,300}?\\\)|\\\[(?:(?!\\\]).){1,500}?\\\]|\$\$[^$]{1,500}?\$\$", re.S)
MATHJAX_TAG = ('<script>window.MathJax = { tex: { inlineMath: [["\\\\(", "\\\\)"]], displayMath: [["\\\\[", "\\\\]"], ["$$", "$$"]] } };</script>\n'
               f'<script defer src="{MATHJAX_SRC}" integrity="{MATHJAX_SRI}" crossorigin="anonymous"></script>\n')

def ensure_mathjax(path):
    """html 에 LaTeX 수식이 있는데 MathJax·KaTeX 가 없으면 </head> 앞에 넣음 → True. 스크립트·스타일 안의 \\( 는 수식으로 안 봄"""
    try:
        text = open(path, encoding="utf-8", errors="replace").read()
    except OSError:
        return False
    if re.search(r"mathjax|katex", text, re.I):
        return False
    shown = re.sub(r"(?is)<(script|style)\b.*?</\1\s*>|<!--.*?-->", " ", text)
    if not MATH_RX.search(shown):
        return False
    if re.search(r"(?i)</head\s*>", text):
        text = re.sub(r"(?i)</head\s*>", lambda m: MATHJAX_TAG + m.group(0), text, count=1)
    elif re.search(r"(?i)<body\b[^>]*>", text):
        text = re.sub(r"(?i)<body\b[^>]*>", lambda m: m.group(0) + "\n" + MATHJAX_TAG, text, count=1)
    else:
        text = MATHJAX_TAG + text
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(text)
    return True

def add_mathjax(target, mode):
    if mode not in ("html", "viz"):
        return
    for f in [target] + extra_files():
        if f.lower().endswith((".html", ".htm")) and os.path.exists(f) and ensure_mathjax(f):
            emit("raw", f"수식이 있어 {f} 에 MathJax(수식 표시) 스크립트를 넣음")

# ── 명세 문구 대조 (12-26 HTML 품질 검사) ───────────────────────────────────
def plan_phrases(plan):
    """명세의 "따옴표 문구"(제목·버튼·안내·빈 상태 등) — '하지 말 것'·'디자인' 절은 제외"""
    out, skip, sec = [], False, ""
    Ctx.plan_where = {}
    for line in plan.splitlines():
        h = re.match(r"\s*#+\s*(.+)", line)
        if h:
            sec = h.group(1).strip()
            skip = "하지 말" in sec or "디자인" in sec   # 12-27 D1: 디자인 절(글꼴 이름 등)은 화면 문구가 아님
            continue
        if skip:
            continue
        for a, b in re.findall(r'"([^"\n]{1,40})"|“([^”\n]{1,40})”', line):
            q = (a or b).strip()
            if q and re.search(r"[0-9A-Za-z가-힣]", q) and q not in out:
                out.append(q)
                Ctx.plan_where[q] = (f"[{sec}] " if sec else "") + line.strip().lstrip("-* ").strip()[:120]
    return out[:40]

def _plain(s):
    s = re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m.group(1), 16)), s)   # 번들러가 한글을 \uXXXX 로 바꾼 경우
    return re.sub(r"\s+", "", htmllib.unescape(s))

def spec_gate(target, ok, out):
    """결과물(대상 + 나눈 파일)에 명세 문구가 하나라도 없으면 실패 — 화면 검사로는 못 잡는 '명세 기능 빠뜨림'(12-26 실모델 비교)"""
    if not (Ctx.quality and Ctx.plan_phrases):
        return ok, out
    text = ""
    for f in [target] + extra_files():
        try:
            text += open(f, encoding="utf-8", errors="replace").read()
        except OSError:
            pass
    src = _plain(text)
    missing = [p for p in Ctx.plan_phrases if _plain(p) not in src]
    Ctx.last_spec = {"total": len(Ctx.plan_phrases), "missing": missing}
    if not missing:
        return ok, out
    body = re.sub(r"\n?VERIFY_RESULT [^\n]*\s*$", "", out.rstrip())
    # 맨 앞에 — 작은 모델은 긴 검사 출력 뒤쪽 지적을 흘려 버림(12-26 실모델 3b: 품질 경고만 고치고 명세 문구는 3번 다 무시)
    # 번호 목록 — "   - " 글머리는 작은 모델이 diff 로 착각해 빈 ```diff 블록만 냄(12-26 실모델 3b·7b 둘 다)
    items = "\n".join(f'  {n}) "{m}" — 명세 {Ctx.plan_where.get(m, "")}' for n, m in enumerate(missing[:15], 1))
    return False, (f"Error: 명세에 있는데 결과물에 없는 것 {len(missing)}개 — 하나씩 만들어 넣어. 화면에 보이는 글자(제목·이름표·버튼·안내 문구)로 "
                   f"따옴표 안 문구를 글자 그대로 써(예: 버튼이면 <button>문구</button>, 영역·목록 이름이면 그 위에 <h2>문구</h2>, 기능이면 그 기능을 실제로 동작하게 구현). 이미 있는 기능은 그대로 둬:\n{items}\n"
                   f"{body}\nVERIFY_RESULT FAIL 1")

# ── 내용 검사 (12-27) — 품질 검사가 켜져 있을 때 ─────────────────────────────
# 검증(verify.js)은 오류·넘침·품질 항목만 봐서, 내용 없이 자리표시 요소만 있는 페이지도 통과했음(실행 20261226-235210-yjzy)
PLACEHOLDER_RX = [
    (re.compile(r">\s*(버튼|라벨|레이블|Button|Label)\s*</", re.I), "요소 글자가 자리표시 \"{0}\""),
    (re.compile(r"""aria-label\s*=\s*["']\s*((?:버튼|입력란|입력칸|이미지|아이콘|링크)\s*설명|Button description|Input description)\s*["']""", re.I), "aria-label 이 자리표시 \"{0}\""),
    (re.compile(r"""alt\s*=\s*["']\s*(이미지\s*설명|image description|이미지)\s*["']""", re.I), "alt 가 자리표시 \"{0}\""),
    (re.compile(r"(이미지가\s*없습니다|Lorem\s+ipsum|여기에\s*(?:내용|텍스트|설명)[을를]?\s*(?:입력|작성|넣)|TODO:|placeholder\s+text)", re.I), "자리표시 문구 \"{0}\""),
]
# 이런 말이 든 지시는 "설명·글" 이 본문이어야 함 — 본문이 거의 없으면 실패
EXPLAIN_RX = re.compile(r"설명|소개|안내|가이드|정리|알려|블로그|문서|강의|튜토리얼|개념|원리|이란|란\s*무엇|explain|describ|introduc|about|tutorial|guide|overview|article", re.I)
MIN_BODY_CHARS = 150
MIN_APP_CHARS = 40

def visible_text(html):
    """대략적인 화면 글자 — head·script·style·주석·h1 을 빼고 태그를 지움"""
    t = re.sub(r"(?is)<(head|script|style|noscript|template|svg)\b.*?</\1\s*>|<!--.*?-->", " ", html)
    t = re.sub(r"(?is)<h1\b.*?</h1\s*>", " ", t)
    t = re.sub(r"(?s)<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", htmllib.unescape(t)).strip()

# 12-27 F2: 요청 주제 낱말 — '커피숍 메뉴판, 바닷가 느낌' 실행에서 3b 가 '인덱스 페이지'(21자)만 만들고 통과한 일
TOPIC_STOP = set("만들어 만들어줘 만들어죠 만들어주세요 만들기 만들 만든 해줘 해죠 해주세요 주세요 느낌 느낌으로 스타일 페이지 화면 웹페이지 웹 사이트 홈페이지 html js css 파일 하나 간단한 간단히 예쁜 예쁘게 멋진 그리고 으로 에서 같은 이용한 이용해 사용한 사용해".split())
_JOSA2 = re.compile(r"(으로|에서|에게|까지|부터|처럼|하고|하는|하면|해서|이랑|이나|이에)$")
_JOSA1 = re.compile(r"(을|를|이|가|은|는|의|에|로|과|와|도|만)$")
# 같은 뜻 낱말(작은 목록) — 영어 상호·분류로 쓴 좋은 결과(SEA SIDE·COFFEE·라떼)를 주제 없음으로 잘못 보지 않게
TOPIC_SYN = {"커피": "coffee cafe 카페 라떼 아메리카노 에스프레소 브루", "카페": "cafe coffee 커피", "메뉴": "menu 가격", "바다": "sea ocean beach 해변 바닷 파도",
             "바닷": "sea ocean beach 해변 바다 파도", "해변": "beach sea 바다", "할일": "todo task 할 일", "계산": "calc 계산기 =", "시계": "clock 시 분 초"}

def topic_words(task):
    """작업 지시의 주제 낱말(한글 2자 이상·영문 4자 이상, 조사·만들기 말 뺌) — 최대 8개"""
    out = []
    for w in re.findall(r"[가-힣]{2,}|[A-Za-z]{4,}", task or ""):
        w2 = (_JOSA2.sub("", w) if len(w) >= 4 else w) if re.match(r"[가-힣]", w) else w.lower()
        if re.match(r"[가-힣]", w2) and len(w2) >= 4:
            w2 = _JOSA1.sub("", w2)
        if len(w2) < 2 or w.lower() in TOPIC_STOP or w2.lower() in TOPIC_STOP:
            continue
        if w2 not in out:
            out.append(w2)
    return out[:8]

def topic_missing(task, text):
    """주제 낱말이 화면 글자에 하나도 없으면 그 낱말 목록, 있으면 None (한글은 앞 2자만 맞아도 인정 — 커피숍↔커피)"""
    words = topic_words(task)
    if not words:
        return None
    low = text.lower()
    for w in words:
        cands = [w.lower()] + ([w[:2]] if re.match(r"[가-힣]", w) else []) + TOPIC_SYN.get(w[:2], "").split()
        if any(c and c.lower() in low for c in cands):
            return None
    return words

# 2027-01-01: 요청한 것이 실제로 들어갔는지 — "영어 기본문법을 학습할 수 있는 html+js" 에 스크립트 없는 영어 글만 나오고도 통과(90점)한 일
_JS = r"(?<![A-Za-z])(?:js|javascript|자바 ?스크립트)(?![A-Za-z])"
JS_ASK_RX = re.compile(rf"(?:html5?|css3?)\s*(?:[+,·/&]|와|과|랑|하고)\s*(?:css3?\s*(?:[+,·/&]|와|과|랑|하고)\s*)?{_JS}|{_JS}\s*(?:를|을)?\s*(?:이용|사용|활용|써서|쓰는|넣)|{_JS}\s*로\s*(?:동작|만들|구현|작성)", re.I)
JS_NO_RX = re.compile(rf"{_JS}\s*(?:는|은|를|을)?\s*(?:없이|말고|쓰지|사용하지|넣지|금지|빼)|(?:no|without)\s+{_JS}", re.I)
ACT_ASK_RX = re.compile(r"누르면|클릭하면|클릭 ?시|눌러서|드래그|퀴즈|계산기|카운터|타이머|스톱워치|게임", re.I)
LANG_OTHER_RX = re.compile(r"(?:영어|영문|일본어|일어|중국어|프랑스어|독일어|스페인어|베트남어)(?:로|으로| ?버전| ?페이지| ?사이트| ?홈페이지)|(?:영문|다국어)|in english", re.I)
KO_ASK_RX = re.compile(r"(?:한글|한국어|우리말)(?:로|으로)|in korean", re.I)

def has_script(html):
    """동작하는 것이 있는지 — 내용 있는 <script>·불러온 스크립트·onclick 류 속성·<details>"""
    for m in re.finditer(r"(?is)<script\b([^>]*)>(.*?)</script\s*>", html):
        if re.search(r"type\s*=\s*[\"']?application/(?:ld\+)?json", m.group(1), re.I) or "mathjax" in m.group(1).lower():
            continue
        if re.search(r"\bsrc\s*=", m.group(1), re.I) or re.sub(r"(?s)/\*.*?\*/|//[^\n]*", "", m.group(2)).strip():
            return True
    return bool(re.search(r"<[a-z][^>]*\son(?:click|change|input|submit|key\w+|pointer\w+|mouse\w+|touch\w+)\s*=|<details\b", html, re.I))

def accent_missing(design, css):
    """디자인 값의 강조색이 CSS 어디에도 쓰이지 않으면 그 색, 아니면 None (변수로 정의만 하고 안 쓴 것도 안 쓴 것)"""
    m = re.search(r"(?m)^\s*강조색[^:\n]*:\s*(#[0-9a-fA-F]{6})\b", design or "")
    if not m:
        return None
    h = m.group(1).lower()
    r, g, b = (int(h[i:i + 2], 16) for i in (1, 3, 5))
    forms = [re.escape(h) + r"(?![0-9a-f]{3})", rf"rgba?\(\s*{r}[\s,]+{g}[\s,]+{b}\b"]
    if h[1] == h[2] and h[3] == h[4] and h[5] == h[6]:
        forms.append(f"#{h[1]}{h[3]}{h[5]}(?![0-9a-f])")
    css = re.sub(r"(?s)/\*.*?\*/|<!--.*?-->", " ", css).lower()
    for x in re.finditer("|".join(forms), css):
        var = re.search(r"(--[\w-]+)\s*:\s*[^;{}]*$", css[max(0, x.start() - 120):x.start()])
        if not var or re.search(r"var\(\s*" + re.escape(var.group(1)) + r"(?![\w-])", css):
            return None
    return h

def asks_script(task):
    """동작(자바스크립트)을 요청했는지 — '자바스크립트 문법 설명'처럼 주제로만 나온 것은 아님"""
    return not JS_NO_RX.search(task) and bool(JS_ASK_RX.search(task) or (ACT_ASK_RX.search(task) and not re.search(r"소개|설명|원리|개념|역사|안내|목록|순위|추천", task)))

def asks_korean(task):
    return bool(KO_ASK_RX.search(task) or (Ctx.original is None and len(re.findall(r"[가-힣]", task)) >= 2 and not LANG_OTHER_RX.search(task)))

def request_gaps(task, html, src):
    """요청과 결과를 대조해 빠진 것(각 항목은 '짧은 이유 — 고칠 방법')"""
    gaps = []
    lost = Ctx.original is not None and has_script(Ctx.original) and not JS_NO_RX.search(task)   # 이어서 수정에서 있던 스크립트가 사라짐
    if (asks_script(task) or lost) and not has_script(html):
        gaps.append("요청한 동작(자바스크립트)이 없음 — " + ("원래 있던 스크립트를 빠뜨렸어. 기능을 되살려" if lost and not asks_script(task) else
                    "글만 있고 움직이는 기능이 없어. </body> 앞 <script> 안에 요청에 맞는 기능(학습이면 정답을 확인하는 문제 등)을 실제로 동작하게 써"))
    if asks_korean(task):
        text = visible_text(re.sub(r"(?is)<(code|pre|kbd)\b.*?</\1\s*>", " ", html))
        ko, other = len(re.findall(r"[가-힣]", text)), len(re.findall(r"[A-Za-z]", text))
        if other >= 150 and ko < 0.1 * (ko + other):
            gaps.append("화면 글이 한국어가 아님 — 제목·설명·버튼을 한국어로 써. 외국어를 배우는 페이지면 예문·단어만 원문으로 두고 옆에 한국어 뜻을 붙여")
    # 요청이 색·분위기를 따로 말하면 디자인 값보다 요청이 먼저(design_block 규칙) — 프리셋 버튼이 넣는 문구("디자인 프리셋 '파스텔'의 색·글꼴…")는 예외
    own_mood = re.search(r"색|컬러|톤|느낌|분위기|테마|color|theme", re.sub(r"디자인 프리셋 '[^']*'의 색·글꼴·효과를 반영해", "", task), re.I)
    if not Ctx.final_try and not own_mood:
        miss = accent_missing(Ctx.design, src)
        if miss:
            gaps.append(f"디자인의 강조색을 쓰지 않음 — {miss} 를 제목·버튼·링크 같은 눈에 띄는 곳의 색이나 배경으로 써(글자와 배경 대비는 유지)")
    return gaps

def one_line(s):
    """여러 줄 지시를 한 줄로 — '- ' 로 시작하는 줄이 실패 이유(fail_reasons)로 잘못 표시되던 것"""
    return re.sub(r"\s+", " ", s or "").strip()

def take_rendered(out):
    """verify.js 의 VISIBLE_TEXT 줄(여러 페이지면 여러 줄)을 Ctx.rendered 로 옮기고 출력에서 뺌 — 모델·로그에는 안 보냄"""
    texts = []
    for m in re.finditer(r"(?m)^VISIBLE_TEXT (.*)$", out):
        try:
            texts.append(json.loads(m.group(1)))
        except ValueError:
            pass
    Ctx.rendered = " ".join(texts)
    return re.sub(r"(?m)^VISIBLE_TEXT .*\n?", "", out)

def shown_text(html):
    """화면 글자 — 소스에 적힌 것과 실제로 그려진 것 중 긴 쪽. 스크립트가 그리는 메뉴판은 소스에 42자뿐이라
    '본문이 거의 없음'으로 잘못 떨어졌음(2027-01-01). 접힌 탭은 반대로 소스에만 있음"""
    return max(visible_text(html), Ctx.rendered, key=len)

APP_ASK_RX = re.compile(r"누르면|누를|클릭|버튼|입력하|계산|담기|추가하|저장|퀴즈|게임", re.I)

def working_app(task, html):
    """기능을 요청했고 누르거나 입력하는 것과 스크립트가 있는 페이지 — 계산기처럼 글이 적은 게 정상.
    요청이 설명뿐이면('미분의 원리를 설명하는 페이지') 버튼이 있어도 설명글로 봄"""
    return bool(APP_ASK_RX.search(task)) and has_script(html) and bool(re.search(r"<(button|input|select|textarea|canvas)\b", html, re.I))

def content_gate(target, mode, ok, out):
    """자리표시 요소·문구가 있거나(모든 웹 모드), 설명형 지시인데 본문이 거의 없으면(html 모드) 실패로 바꿈 — 고칠 지시를 맨 앞에"""
    if not ok or not Ctx.quality or mode not in ("html", "viz", "spa"):
        return ok, out
    files = [target] + extra_files()
    src = ""
    for f in files:
        try:
            src += open(f, encoding="utf-8", errors="replace").read() + "\n"
        except OSError:
            pass
    task = Ctx.user_task or ""
    problems = []
    for rx, msg in PLACEHOLDER_RX:
        for m in rx.finditer(src):
            word = m.group(1).strip()
            if word and word.lower() in task.lower():   # 사용자가 그 글자를 직접 요청한 경우
                continue
            line = src.count("\n", 0, m.start()) + 1
            problems.append(msg.format(word) + f" ({line}번째 줄)")
            break
    body_len = None
    if mode == "html" and EXPLAIN_RX.search(task):
        html_src = "".join(open(f, encoding="utf-8", errors="replace").read() for f in files if f.lower().endswith((".html", ".htm")) and os.path.exists(f))
        body_len = len(shown_text(html_src))
        # '한 줄 설명'·'안내 문구' 처럼 기능 요청에 섞인 낱말로 설명글로 보던 것 — 동작하는 앱이면 아주 적을 때만
        if body_len < (MIN_APP_CHARS if working_app(task, html_src) else MIN_BODY_CHARS):
            problems.append(f"본문 글자가 {body_len}자뿐 — 요청이 설명·소개형인데 내용이 거의 없음(제목 빼고 최소 {MIN_BODY_CHARS}자)")
    if mode in ("html", "viz"):
        # 12-27 F2: 요청 주제가 화면에 하나도 없음 / 글을 보여 주는 페이지인데 글자가 거의 없음
        html_all = "".join(open(f, encoding="utf-8", errors="replace").read() for f in files if f.lower().endswith((".html", ".htm")) and os.path.exists(f))
        vis = shown_text(html_all)
        title = " ".join(re.findall(r"<title[^>]*>(.*?)</title>", html_all, re.I | re.S))
        miss = topic_missing(task, vis + " " + title) if len(vis) < 150 else None   # 글이 충분하면 낱말이 달라도(영어 상호 등) 통과
        if miss:
            problems.append(f"요청 주제({'·'.join(miss[:4])})가 화면 어디에도 없음 — 일반적인 예시 페이지가 아니라 요청한 \"{one_line(task)[:80]}\" 를 만들어")
        app = re.search(r"<(button|input|select|textarea|canvas|svg)\b", html_all, re.I)
        if mode == "html" and not app and len(vis) < 40:
            problems.append(f"화면 글자가 {len(vis)}자뿐 — 요청 주제에 맞는 제목·항목·설명을 실제로 채워")
    if mode == "html":
        # 같은 문장 되풀이로 분량만 채운 경우(12-27 실모델 3b: 같은 두 문장을 소제목만 바꿔 3번) — 20자 이상 문장이 3번 이상
        html_src = "".join(open(f, encoding="utf-8", errors="replace").read() for f in files if f.lower().endswith((".html", ".htm")) and os.path.exists(f))
        sents = [x.strip() for x in re.split(r"(?<=[.!?。])\s+|\n", visible_text(html_src)) if len(x.strip()) >= 20]
        seen = {}
        for x in sents:
            seen[x] = seen.get(x, 0) + 1
        rep = [x for x, n in seen.items() if n >= 3]
        if rep:
            problems.append(f"같은 문장을 {seen[rep[0]]}번 되풀이 — \"{rep[0][:60]}\" 등 {len(rep)}개. 문단마다 다른 내용(정의·예시·계산법·활용 등)을 써")
        problems += request_gaps(task, html_src, src)
    if not problems:
        return ok, out
    body = re.sub(r"\n?VERIFY_RESULT [^\n]*\s*$", "", out.rstrip())
    items = "\n".join(f"  {n}) {p}" for n, p in enumerate(problems, 1))
    return False, (f"Error: 요청한 내용이 페이지에 제대로 채워지지 않음(자리표시·빈약한 본문·요청한 것 빠짐). 아래를 고쳐서 {target} 전체를 다시 써:\n{items}\n"
                   f"자리표시 글자·요청에 없는 버튼·입력칸·이미지는 지우고, 요청 \"{one_line(task)[:200]}\" 의 실제 내용(설명이면 여러 문단의 설명 문장, 예시·정리)을 화면 글자로 채워.\n\n"
                   f"{body}\nVERIFY_RESULT FAIL 1")

def quality_rules(mode):
    if not Ctx.quality or mode not in ("html", "viz", "spa"):
        return ""
    head = "" if mode == "spa" else "<!DOCTYPE html>·<html lang=\"ko\">·<title>·<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"> 를 넣고, "
    # 12-27: 작은 모델(3b·7b)이 이 목록을 "만들 요소 목록"으로 오해해 요청 내용 없이 img·button·input·label 만 만든 일이 있어
    # (실행 20261226-235210-yjzy "미분 설명 페이지" → 제목·"버튼"·"라벨"만으로 통과) — 규칙일 뿐이라고 못 박고 작업을 다시 붙임
    task = (Ctx.user_task or "").strip()
    again = f"\n\n[다시 한번, 만들 것] {task}\n→ 이 요청의 실제 내용(설명이면 설명 문장, 기능이면 동작하는 기능)을 채우는 것이 가장 중요해." if task else ""
    return (f"\n\n[기본 품질 — 자동 검사함] 아래는 요소를 쓸 때 지킬 규칙일 뿐이야. 이 요소들(이미지·버튼·입력칸·라벨)을 새로 만들라는 뜻이 아니니, "
            f"요청에 필요 없는 요소는 만들지 마. 자리표시 글자(\"버튼\"·\"라벨\"·\"이미지 설명\"·\"이미지가 없습니다\" 등)도 쓰지 마. "
            f"{head}이미지를 쓴다면 alt, 글자 없는 아이콘 버튼을 쓴다면 aria-label, 입력칸을 쓴다면 <label> 이나 aria-label, "
            "같은 id 두 번 금지, 없는 이미지 파일 금지, 390px·768px 화면에서 가로 넘침 금지. 권장: <h1> 은 하나, 버튼·입력칸 높이 40px 이상, 글자는 배경과 충분히 대비."
            + (" 수식은 LaTeX 로 문장 안이면 \\( … \\), 따로 한 줄이면 \\[ … \\] 로 써 — 수식 표시 스크립트(MathJax)는 자동으로 넣으니 직접 넣지 마." if mode != "spa" else "")
            + base_style(mode)
            + request_rules(mode)
            + fill_content(mode)
            + f"{again}")

WIDTH_RULE = "PC 화면에서는 본문 영역을 max-width 960px 안팎으로 넓게 써(390px·768px 는 검사하는 휴대폰·태블릿 폭일 뿐이니 max-width 값으로 쓰지 마)."

# 2027-01-01: 검증(스크립트 오류·버튼)은 통과하는데 눌러 보면 틀리던 것 — 예제 5개를 실제로 눌러 보고 찾음
SORT_RX = re.compile(r"정렬|순서로|순으로|\bsort", re.I)
CALENDAR_RX = re.compile(r"달력|캘린더|이전 달|다음 달|calendar", re.I)
CHART_RX = re.compile(r"그래프|차트|\bchart|\bgraph", re.I)
STEP_RX = re.compile(r"결과|마지막|끝나면|하나씩|단계|시작 버튼|result|finish|step", re.I)
PAGES_RX = re.compile(r"이전\s*[·,/와과]\s*다음\s*버튼|한 번에 하나씩|여러 단계|multi-?step|wizard", re.I)
FLIP_RX = re.compile(r"카드.{0,40}뒤집|짝 맞추기|memory (?:card )?game", re.I | re.S)
ANSWER_RX = re.compile(r"퀴즈|문제|정답|quiz", re.I)

def script_rules(task):
    """요청에 나온 기능에만 붙임 — 작은 모델에 긴 지시를 늘 주지 않으려고"""
    r = []
    if SORT_RX.search(task):
        r.append("표를 정렬할 때는 값만 따로 정렬하지 말고 {이름, 값} 객체 배열을 정렬해 한 줄의 내용이 함께 움직이게 해.")
    if CHART_RX.search(task):
        r.append("SVG 그래프는 viewBox=\"0 0 800 400\" 을 넣고 CSS 로 width:100%; min-width:640px 을 줘. 감싼 상자에는 overflow-x:auto 를 줘 좁은 화면에서는 상자 안에서 밀어 보게 해(글자가 작아지거나 잘리지 않게). 항목 이름(예: 1월)과 값을 16px 이상 글자로 함께 표시해.")
    if CALENDAR_RX.search(task):
        r.append("달을 옮길 때는 new Date(연, 월 ± 1, 1) 처럼 1일로 만들어(31일에 setMonth 를 쓰면 한 달을 건너뜀).")
    if STEP_RX.search(task):
        r.append("화면을 바꿔 보여 줄 때는 숨길 때와 보일 때 같은 방법 하나만 써(style=\"display:none\" 으로 숨긴 것은 class 를 바꿔도 안 보임). 다시 시작하면 결과 화면을 숨기고 첫 화면을 다시 보여 줘.")
        r.append("결과 화면은 함수 하나(showResult)에서 내용을 채우고 보이게까지 하고, 마지막 단계의 버튼이나 타이머가 끝날 때 그 함수를 꼭 호출해(내용이 빈 결과 화면이 나오지 않게).")
    if PAGES_RX.search(task):
        r.append("질문(단계)은 모두 HTML 에 미리 써 두고 보이기·숨기기만 바꿔(innerHTML 로 다시 그리면 고른 답과 쓴 글이 사라짐). 진행률처럼 나중에 값을 바꾸는 변수는 const 가 아니라 let 으로 써.")
    if FLIP_RX.search(task):
        r.append("카드를 뒤집으면 그림을 card.textContent 에 실제로 넣고, 다시 덮으면 '?' 로 바꿔(data 속성에만 두면 화면에 안 보임).")
    if ANSWER_RX.search(task):
        r.append("답 하나는 한 번만 채점해. 다음 문제로 넘어가기를 기다리는 동안 들어온 입력은 무시해.")
    return r

def request_rules(mode):
    """2027-01-01: 통과 기준(request_gaps·verify.js 버튼 검사)과 같은 내용을 만들 때부터 알려 줌"""
    if mode not in ("html", "viz"):
        return ""
    task = Ctx.user_task or ""
    r = ["버튼을 만들면 눌렀을 때 실제로 동작하게 하고, 동작하지 않는 버튼은 만들지 마."]
    if Ctx.has_design and not NARROW_OK_RX.search(task):
        r.append(WIDTH_RULE)   # 디자인이 없으면 base_style 이 폭을 말함
    if Ctx.design:
        r.append("디자인 값의 강조색은 제목·버튼처럼 눈에 띄는 곳에 꼭 써.")
    if mode == "html" and asks_script(task):
        r.append("글만 쓰지 말고 </body> 앞 <script> 에 요청에 맞는 기능을 실제로 동작하게 써(학습 페이지면 답을 고르면 정답·설명을 보여 주는 문제 4개 이상).")
    if mode == "html" and asks_script(task):
        r += script_rules(task)
    if asks_korean(task):
        r.append("제목·설명·버튼은 한국어로 써. 외국어를 배우는 페이지면 예문·단어는 원문으로 두고 한국어 뜻을 함께 써.")
    return "\n[요청대로 — 자동 검사함] " + " ".join(r)

TRANSLATE_RX = re.compile(r"번역|(?:한글|한국어|우리말)(?:로|으로)|translate|in korean", re.I)

def edit_notes(task):
    """이어서 수정(웹 페이지)에 붙이는 주의 — '한글로 번역' 에 영어 예문까지 지우고 agreement→동의, article→사전으로 옮긴 일 / 390px 로 좁아진 일"""
    if Ctx.mode not in ("html", "viz"):
        return ""
    r = []
    if TRANSLATE_RX.search(task):
        r.append("번역은 제목·설명·버튼에 해. 외국어를 배우는 페이지면 예문·단어는 지우거나 번역문으로 바꾸지 말고 원문을 그대로 둔 채 옆에 한국어 뜻을 덧붙여. "
                 "전문 용어는 낱말 뜻이 아니라 그 분야에서 쓰는 한국어 용어로 옮겨(예: 문법의 article 은 '관사', agreement 는 '일치', preposition 은 '전치사').")
    if Ctx.design:
        r.append("디자인 값의 강조색은 제목·버튼처럼 눈에 띄는 곳에 꼭 써.")
        if not NARROW_OK_RX.search(f"{task} {Ctx.context}"):
            r.append(WIDTH_RULE)
    if asks_script(task):
        r.append("요청한 기능은 <script> 로 실제로 동작하게 써.")
    return "\n\n[주의] " + " ".join(r) if r else ""

def fill_content(mode):
    """12-28: 명세 정리 없이 짧은 지시('커피숍 메뉴판, 바닷가 느낌')면 내용을 지어 채우라고 — 메뉴 3개·이름·가격뿐인 결과가 되풀이됨.
    요청이 한국어면 화면 글·가격도 한국어로($3.50 대신 4,500원)"""
    task = (Ctx.user_task or "").strip()
    if mode not in ("html", "viz") or not task or Ctx.plan_text or len(re.sub(r"\s+", "", task)) >= 40:
        return ""
    ko = bool(re.search(r"[가-힣]", task))
    return ("\n[내용 채우기 — 요청이 짧아 내용이 정해져 있지 않음] 요청 주제에 맞는 그럴듯한 예시 내용을 지어 화면을 채워: "
            "제목과 한 줄 소개, 분류 2~3개, 분류마다 항목 3~4개, 항목마다 짧은 설명(필요하면 가격·시간 등), 맺음 문구. 같은 문장을 되풀이하지 마."
            + (" 화면 글은 한국어로, 가격은 4,500원처럼 원 단위로." if ko else ""))

def base_style(mode):
    """12-27 B2: 디자인 지시가 없을 때의 기본 모양 — 작은 모델이 Arial·여백 0·화면 끝에 붙은 제목·어색한 2+1 카드로 내던 것
    (커피숍 메뉴판 실행). 참고 디자인·명세의 디자인 절이 있으면 그쪽이 먼저라 붙이지 않음"""
    if mode not in ("html", "viz") or Ctx.has_design:
        return ""
    return ("\n[기본 모양 — 따로 디자인 지시가 없을 때] 글꼴 font-family: system-ui, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif, "
            "본문은 가운데 정렬된 영역(max-width 960px 안팎, margin 0 auto, 좌우 padding 16~24px)에 두고 제목이 화면 끝에 붙지 않게, "
            "제목·소제목·본문 글자 크기 차이를 분명히(예: 32px / 20px / 16px), 카드·항목 여러 개는 display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap 16px, "
            "면은 흰색·옅은 회색 배경에 모서리 8~12px·옅은 그림자, 강조색 하나를 정해 제목·가격·버튼에 일관되게.")

def quality_info(out):
    """verify.js 출력의 QUALITY_SCORE·QUALITY_WARN — 여러 페이지면 가장 낮은 점수"""
    sc = [int(x) for x in re.findall(r"^QUALITY_SCORE (\d+)\s*$", out, re.M)]
    if not sc:
        return None
    warns = []
    for w in re.findall(r"^QUALITY_WARN -\d+ (.+?)\s*$", out, re.M):
        if w not in warns:
            warns.append(w)
    return {"score": min(sc), "warns": warns[:12]}

def run_behavior_tests(html_path, allow_net=False):
    """동작 테스트(spa-test.js) 실행 → (결과 dict, 출력). 웹 페이지 모드는 CDN 을 쓸 수 있어 외부 요청 허용(--allow-net)"""
    cmd = [which("node"), SPA_TEST_JS, os.path.abspath(html_path), Ctx.test_file] + (["--allow-net"] if allow_net else [])
    try:
        tr = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=SPA_TEST_TIMEOUT)
        tout = (tr.stdout + tr.stderr).strip()
        line = next((l for l in reversed(tout.splitlines()) if l.startswith("SPA_TEST_RESULT ")), None)
        tests = json.loads(line[len("SPA_TEST_RESULT "):]) if line else {"passed": 0, "failed": 0, "total": 0, "error": tail(tout, 300)}
    except subprocess.TimeoutExpired:
        tests, tout = {"passed": 0, "failed": 0, "total": 0, "error": f"동작 테스트가 {SPA_TEST_TIMEOUT}초 안에 끝나지 않음 (페이지나 테스트의 무한 루프)"}, ""
    return tests, "\n".join(l for l in tout.splitlines() if not l.startswith("SPA_TEST_RESULT "))

def html_behavior(target, ok, vout, rung, it):
    """웹 페이지·시각화·여러 페이지 사이트의 동작 테스트 (12-26) — 화면 검사 통과 뒤 실행, 결과는 out-<사다리>-<시도>.txt"""
    tests, tout = (run_behavior_tests(target, allow_net=True) if ok else (None, ""))
    head = f"$ test {os.path.basename(target)}" + (f"   (tests {tests['passed']}/{tests['total']})" if tests else "   (화면 검사 실패로 동작 테스트 건너뜀)")
    try:
        with open(os.path.join(Ctx.snapdir, f"out-{rung}-{it}.txt"), "w", encoding="utf-8") as f:
            f.write(f"{head}\n--- 검사 ---\n{vout}\n" + (f"--- 테스트 ---\n{tout or tests.get('error', '')}\n" if tests else ""))
    except OSError:
        pass
    if not ok or tests is None:
        return False, vout
    tline = f"\nTESTS {tests['passed']}/{tests['total']}"
    if tests.get("error") and not tests["total"]:
        emit("error", f"동작 테스트를 실행할 수 없음 — {tests['error']} (테스트는 사람이 고쳐야 함)", fatal=True)
        raise SystemExit(2)
    if tests.get("error") or tests["failed"] or tests["passed"] == 0:
        return False, (f"Error: 동작 테스트 실패 {tests['failed']}건 (통과 {tests['passed']}/{tests['total']}) — 아래 ✘ 이유를 보고 {target} 를 고쳐. "
                       f"테스트는 고칠 수 없어 — 테스트가 찾는 버튼 문구·placeholder·역할을 그대로 맞춰.\n{tail(tout, 2500)}{tline}\nVERIFY_RESULT FAIL 1")
    return True, f"{vout}\n[동작 테스트] {tests['passed']}/{tests['total']} 통과{tline}\nVERIFY_RESULT PASS"

# ── java 모드 (2026-12-25 1단계): 단일 파일 컴파일 + 제한 실행 ─────────────────
_JAVA_MAJOR = None

def java_major():
    """java -version 의 주 버전 (8, 17, 21 …). 못 읽으면 0"""
    global _JAVA_MAJOR
    if _JAVA_MAJOR is None and os.environ.get("HARNESS_FAKE_JAVA_MAJOR", "").isdigit():
        _JAVA_MAJOR = int(os.environ["HARNESS_FAKE_JAVA_MAJOR"])   # 시험용 (JDK 24+ 거부 동작 확인)
    if _JAVA_MAJOR is None:
        _JAVA_MAJOR = 0
        try:
            r = subprocess.run([which("java"), "-version"], capture_output=True, text=True, timeout=20)
            m = re.search(r'version "(\d+)(?:\.(\d+))?', r.stderr + r.stdout)
            if m:
                _JAVA_MAJOR = int(m.group(2)) if m.group(1) == "1" and m.group(2) else int(m.group(1))
        except (OSError, subprocess.SubprocessError):
            pass
    return _JAVA_MAJOR

# ── java 실행 격리 (2026-12-26) ────────────────────────────────────────────
# 모델이 만든 코드를 이 PC 에서 실행하므로 격리 방식을 고름 (.viz-harness.json javaSandbox 또는 HARNESS_JAVA_SANDBOX):
#   auto(기본)      : 컨테이너(docker·podman)가 있으면 컨테이너 → 없으면 JDK 23 이하에서 보안 관리자 → 둘 다 없으면 실행 거부
#   container       : 컨테이너만 (없으면 거부)
#   securitymanager : 보안 관리자만 (JDK 24+ 면 거부)
#   unsafe          : 격리 없이 실행 — 믿을 수 있는 작업에서만, 전체 관리자가 명시적으로 켬
# 컨테이너: 네트워크 없음·루트 읽기 전용·/tmp 만 32MB·메모리 384MB(스왑 없음)·CPU 1·프로세스 128·권한 전부 제거·
#           nobody 사용자, 컴파일 결과 폴더와 JUnit jar 만 읽기 전용으로 붙임. 이미지는 HARNESS_JAVA_IMAGE(기본 eclipse-temurin:21-jre)
JAVA_SANDBOX_MODES = ("auto", "container", "securitymanager", "unsafe")
JAVA_IMAGE = os.environ.get("HARNESS_JAVA_IMAGE", "eclipse-temurin:21-jre")
_CONTAINER_RT = "unset"

def configured_value(key):
    try:
        with open(HARNESS_CONFIG, encoding="utf-8") as f:
            return json.load(f).get(key)
    except (OSError, ValueError, AttributeError):
        return None

def java_sandbox_mode():
    v = os.environ.get("HARNESS_JAVA_SANDBOX") or configured_value("javaSandbox") or "auto"
    return v if v in JAVA_SANDBOX_MODES else "auto"

def container_runtime():
    """동작 중인 docker·podman 실행 파일 경로 (데몬 응답까지 확인), 없으면 None. HARNESS_CONTAINER_CLI 로 지정 가능"""
    global _CONTAINER_RT
    if _CONTAINER_RT == "unset":
        _CONTAINER_RT = None
        names = [os.environ["HARNESS_CONTAINER_CLI"]] if os.environ.get("HARNESS_CONTAINER_CLI") else ["docker", "podman"]
        for n in names:
            path = shutil.which(n) or (n if os.path.isfile(n) else None)
            if not path:
                continue
            try:
                r = subprocess.run([path, "info", "--format", "{{.ServerVersion}}"], capture_output=True, text=True, timeout=20)
                if r.returncode == 0:
                    _CONTAINER_RT = path
                    break
            except (OSError, subprocess.SubprocessError):
                pass
    return _CONTAINER_RT

def resolve_java_sandbox():
    """(종류, 컨테이너 실행 파일 또는 None, 거부 이유). 종류: container·securitymanager·unsafe·none"""
    mode, major = java_sandbox_mode(), java_major()
    sm_ok = 0 < major <= 23
    if mode == "unsafe":
        return "unsafe", None, ""
    if mode == "securitymanager":
        return ("securitymanager", None, "") if sm_ok else ("none", None, f"JDK {major or '?'} 에서는 보안 관리자를 켤 수 없음 (JDK 23 이하만)")
    rt = container_runtime()
    if mode == "container":
        return ("container", rt, "") if rt else ("none", None, "컨테이너 실행 도구(docker·podman)가 없거나 동작하지 않음")
    if rt:
        return "container", rt, ""
    if sm_ok:
        return "securitymanager", None, ""
    return "none", None, f"컨테이너(docker·podman)가 없고 JDK {major or '?'} 라 보안 관리자도 쓸 수 없음"

def java_sandbox_status():
    kind, rt, why = resolve_java_sandbox()
    st = {"mode": java_sandbox_mode(), "kind": kind, "reason": why, "jdk": java_major(), "runtime": rt or container_runtime(),
          "image": JAVA_IMAGE, "imageReady": None}
    if st["runtime"]:
        try:
            st["imageReady"] = subprocess.run([st["runtime"], "image", "inspect", JAVA_IMAGE], capture_output=True, timeout=30).returncode == 0
        except (OSError, subprocess.SubprocessError):
            st["imageReady"] = False
    return st

def prepare_java_sandbox():
    rt = container_runtime()
    if not rt:
        print(json.dumps({"ok": False, "error": "컨테이너 실행 도구(docker·podman)가 없거나 동작하지 않음"}, ensure_ascii=False))
        return 1
    try:
        r = subprocess.run([rt, "pull", JAVA_IMAGE], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900)
        ok = r.returncode == 0
        print(json.dumps({"ok": ok, "image": JAVA_IMAGE, **({} if ok else {"error": tail(r.stdout + r.stderr, 400)})}, ensure_ascii=False))
        return 0 if ok else 1
    except subprocess.TimeoutExpired:
        print(json.dumps({"ok": False, "error": "이미지 받기 시간 초과 (900초)"}, ensure_ascii=False))
        return 1

SANDBOX_LABEL = {"container": "container", "securitymanager": "SecurityManager", "unsafe": "UNSAFE (no sandbox)"}

# 보안 관리자 정책: 시스템 속성 읽기만 허용 → 파일 읽기·쓰기, 네트워크, 다른 프로그램 실행, 종료 훅 등은 전부 막힘
JAVA_POLICY = 'grant {\n  permission java.util.PropertyPermission "*", "read";\n};\n'
JAVA_NOISE_RE = re.compile(r"^WARNING: .*(SecurityManager|Security Manager|terminally deprecated|System::setSecurityManager)", re.I)

# ── JUnit (2026-12-25 java 2단계) ───────────────────────────────────────────
# 테스트(<클래스>Test.java, JUnit 5)는 사람이 확인한 "정답 기준". 모델에게는 aider --read 로 읽기 전용으로만 주고
# 대상 파일만 고치게 함 → 테스트를 고쳐서 통과하는 꼼수를 막음.
JUNIT_VERSION = "1.11.4"
JUNIT_ARTIFACT = "junit-platform-console-standalone"
JUNIT_JAR_NAME = f"{JUNIT_ARTIFACT}-{JUNIT_VERSION}.jar"
JUNIT_URL = f"https://repo1.maven.org/maven2/org/junit/platform/{JUNIT_ARTIFACT}/{JUNIT_VERSION}/{JUNIT_JAR_NAME}"
TOOLS_DIR = os.path.join(DATA_DIR, "tools")
JUNIT_RUN_TIMEOUT = int(os.environ.get("HARNESS_JUNIT_TIMEOUT", 60))

def find_junit():
    """JUnit 콘솔 실행 jar: HARNESS_JUNIT_JAR → NCH/tools/ → ~/.m2 (있는 것 중 최신)"""
    env = os.environ.get("HARNESS_JUNIT_JAR")
    if env:
        return env if os.path.isfile(env) else None
    import glob
    cands = sorted(glob.glob(os.path.join(TOOLS_DIR, f"{JUNIT_ARTIFACT}-*.jar")), reverse=True)
    cands += sorted(glob.glob(os.path.join(os.path.expanduser("~"), ".m2", "repository", "org", "junit", "platform",
                                           JUNIT_ARTIFACT, "*", f"{JUNIT_ARTIFACT}-*.jar")), reverse=True)
    return next((c for c in cands if os.path.isfile(c) and not c.endswith(("-sources.jar", "-javadoc.jar"))), None)

def install_junit():
    """Maven Central 에서 JUnit 콘솔 jar 를 받아 SHA-1 확인 후 tools/ 에 둠. 결과를 JSON 한 줄로 출력"""
    import hashlib
    have = find_junit()
    if have:
        print(json.dumps({"ok": True, "path": have, "already": True}, ensure_ascii=False))
        return 0
    try:
        with urllib.request.urlopen(JUNIT_URL + ".sha1", timeout=30) as r:
            want = r.read().decode().strip().split()[0].lower()
        with urllib.request.urlopen(JUNIT_URL, timeout=120) as r:
            data = r.read(20 * 1024 * 1024 + 1)
        if len(data) > 20 * 1024 * 1024:
            raise ValueError("파일이 너무 큼")
        got = hashlib.sha1(data).hexdigest()
        if got != want:
            raise ValueError(f"SHA-1 불일치 ({got} != {want})")
        os.makedirs(TOOLS_DIR, exist_ok=True)
        dst = os.path.join(TOOLS_DIR, JUNIT_JAR_NAME)
        with open(dst + ".tmp", "wb") as f:
            f.write(data)
        os.replace(dst + ".tmp", dst)
        print(json.dumps({"ok": True, "path": dst, "bytes": len(data), "sha1": got}, ensure_ascii=False))
        return 0
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}", "url": JUNIT_URL}, ensure_ascii=False))
        return 1

def java_rules(target):
    cls = os.path.splitext(os.path.basename(target))[0]
    rules = (f"\n\n[Java 규칙] 단일 파일 {target} 하나로 끝나는 Java 프로그램. package 선언 금지, "
             f"public class 이름은 반드시 {cls} (다른 이름의 클래스·파일을 새로 만들지 마), public static void main(String[] args) 필수. "
             f"표준 라이브러리만 쓰고 외부 라이브러리 금지. "
             f"표준 입력(Scanner·System.in)을 읽지 마 — 입력 없이 실행돼. 파일·네트워크·다른 프로그램 실행 금지(막혀 있어). "
             f"실행 결과를 System.out 으로 출력하고 {JAVA_RUN_TIMEOUT}초 안에 끝나야 해.")
    if Ctx.test_file:
        rules += (f"\n[테스트] 함께 준 {os.path.basename(Ctx.test_file)}(JUnit 5, 읽기 전용)의 테스트를 모두 통과해야 해. "
                  f"테스트 파일은 고치지 말고 {target} 만 고쳐. 테스트가 부르는 메서드 이름·인자·반환형과 출력 형식을 그대로 맞춰.")
    return rules

def _run_limited(cmd, cwd, timeout, on_kill=None):
    """출력량을 제한하며 실행: (rc|None, stdout, stderr, timed_out, killed_for_output, sec).
    on_kill: 강제 종료할 때 함께 부를 함수 (컨테이너는 docker 클라이언트만 죽이면 컨테이너가 남으므로 docker kill)"""
    import threading, time
    t0 = time.monotonic()
    p = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    bufs = {"out": bytearray(), "err": bytearray()}
    total = [0]
    flood = [False]
    def pump(stream, key):
        while True:
            chunk = stream.read(8192)
            if not chunk:
                break
            total[0] += len(chunk)
            b = bufs[key]
            if len(b) < JAVA_OUT_MAX:
                b.extend(chunk[: JAVA_OUT_MAX - len(b)])
            if total[0] > JAVA_OUT_KILL and not flood[0]:
                flood[0] = True
                if on_kill:
                    on_kill()
                try:
                    p.kill()
                except OSError:
                    pass
    th = [threading.Thread(target=pump, args=(p.stdout, "out"), daemon=True),
          threading.Thread(target=pump, args=(p.stderr, "err"), daemon=True)]
    for x in th:
        x.start()
    timed_out = False
    try:
        rc = p.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        if on_kill:
            on_kill()
        p.kill()
        rc = p.wait()
    for x in th:
        x.join(timeout=5)
    dec = lambda b: bytes(b).decode("utf-8", "replace")
    return (None if timed_out or flood[0] else rc), dec(bufs["out"]), dec(bufs["err"]), timed_out, flood[0], round(time.monotonic() - t0, 1)

JUNIT_OK_RE = re.compile(r"\[\s*(\d+)\s+tests successful\s*\]")
JUNIT_FAIL_RE = re.compile(r"\[\s*(\d+)\s+tests failed\s*\]")
JUNIT_FOUND_RE = re.compile(r"\[\s*(\d+)\s+tests found\s*\]")
# JUnit 내부·리플렉션 스택 줄 — 화면·모델 피드백에 필요 없음 (실패 메시지와 생성 코드의 줄만 남김)
JUNIT_STACK_RE = re.compile(r"^\s*(at\s+)?(org\.junit\.|org\.opentest4j\.|java\.base/|jdk\.internal\.|java\.lang\.reflect\.|\[\s*\d+ containers )")

JVM_OPTS = ["-Xmx256m", "-Xss8m", "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1",
            "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8"]

def _java_exec(kind, rt, java, build, junit, args, extra_policy=""):
    """격리 방식에 맞는 실행 명령 (cmd, on_kill). args 안의 "{B}"=컴파일 결과 폴더, "{J}"=JUnit jar"""
    if kind == "container":
        import uuid
        name = f"viz-java-{uuid.uuid4().hex[:12]}"
        mounts = ["-v", f"{os.path.abspath(build)}:/w:ro"] + (["-v", f"{os.path.abspath(junit)}:/opt/junit.jar:ro"] if junit else [])
        cmd = [rt, "run", "--rm", "--name", name, "--network", "none", "--read-only", "--tmpfs", "/tmp:rw,size=32m",
               "--memory", "384m", "--memory-swap", "384m", "--cpus", "1", "--pids-limit", "128",
               "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65534:65534", "-w", "/w",
               *mounts, JAVA_IMAGE, "java", *JVM_OPTS] + [a.replace("{B}", "/w").replace("{J}", "/opt/junit.jar") for a in args]
        def kill():
            try:
                subprocess.run([rt, "kill", name], capture_output=True, timeout=20)
            except (OSError, subprocess.SubprocessError):
                pass
        return cmd, kill
    cmd = [java, *JVM_OPTS]
    if kind == "securitymanager":
        pol = os.path.join(build, "harness.policy")
        with open(pol, "w", encoding="utf-8") as f:
            f.write(JAVA_POLICY + extra_policy)
        cmd += ["-Djava.security.manager", f"-Djava.security.policy=={pol}"]
    return cmd + [a.replace("{B}", build).replace("{J}", junit or "") for a in args], None

def verify_java(target, rung=0, it=0):
    def fail(msg):
        return False, f"{msg}\nVERIFY_RESULT FAIL 1"
    try:
        with open(target, encoding="utf-8", errors="replace") as f:
            src = f.read()
    except OSError:
        return fail(f"Error: {target} 파일이 없음 (모델이 아무것도 쓰지 않음)")
    if not src.strip():
        return fail(f"Error: {target} 파일이 비어 있음 (모델이 아무것도 쓰지 않음)")
    cls = os.path.splitext(os.path.basename(target))[0]
    if re.search(r"^\s*package\s+[\w.]+\s*;", src, re.M):
        return fail("Error: package 선언이 있음 — 단일 파일 실행이라 package 줄을 지워.")
    if not re.search(r"\bclass\s+" + re.escape(cls) + r"\b", src):
        return fail(f"Error: class {cls} 가 없음 — public class 이름은 파일 이름과 같은 {cls} 여야 해.")
    javac, java = shutil.which("javac"), shutil.which("java")
    if not javac or not java:
        emit("error", "java 모드인데 javac·java 를 찾을 수 없음 — JDK 를 설치하고 PATH 에 넣으세요", fatal=True)
        raise SystemExit(2)
    junit = None
    if Ctx.test_file:
        junit = find_junit()
        if not junit:
            emit("error", "JUnit 테스트가 있는데 JUnit 실행 파일이 없음 — 환경설정 → 실행 환경에서 \"JUnit 받기\" "
                          "또는 python harness.py --install-junit", fatal=True)
            raise SystemExit(2)
    kind, rt, why = resolve_java_sandbox()
    if kind == "none":
        emit("error", f"🚨 java 실행 격리 수단이 없어 실행하지 않음 — {why}. Docker·Podman 을 설치·실행하거나 JDK 23 이하를 쓰세요. "
                      "믿을 수 있는 작업만 돌린다면 전체 관리자가 환경설정 → 실행 환경 → \"코드 실행 격리\"에서 \"격리 없이 실행\"을 고를 수 있음",
             fatal=True, sandbox="none")
        raise SystemExit(2)
    build = os.path.join(Ctx.snapdir, "java-build")
    shutil.rmtree(build, ignore_errors=True)
    os.makedirs(build, exist_ok=True)
    try:
        try:
            r = subprocess.run([javac, "-encoding", "UTF-8", "-d", build, target], capture_output=True,
                               text=True, encoding="utf-8", errors="replace", timeout=VERIFY_TIMEOUT)
        except subprocess.TimeoutExpired:
            return fail(f"Error: javac 컴파일 타임아웃 ({VERIFY_TIMEOUT}s 초과)")
        if r.returncode != 0:
            return fail("Error: javac 컴파일 실패\n" + tail(r.stdout + r.stderr, 3000))
        test_cls = None
        if junit:
            test_cls = os.path.splitext(os.path.basename(Ctx.test_file))[0]
            try:
                r = subprocess.run([javac, "-encoding", "UTF-8", "-d", build, "-cp", os.pathsep.join([build, junit]), Ctx.test_file],
                                   capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=VERIFY_TIMEOUT)
            except subprocess.TimeoutExpired:
                return fail(f"Error: 테스트 컴파일 타임아웃 ({VERIFY_TIMEOUT}s 초과)")
            if r.returncode != 0:
                return fail(f"Error: 테스트({test_cls}.java) 컴파일 실패 — {target} 에 테스트가 부르는 메서드가 없거나 "
                            f"이름·인자·반환형이 다름. 테스트는 고칠 수 없으니 {target} 를 테스트에 맞춰.\n" + tail(r.stdout + r.stderr, 3000))
        major = java_major()
        # 1) 프로그램 실행 (출력 확인·표시용) — 컨테이너는 JVM·컨테이너 시작 시간이 더해지므로 제한 시간에 15초 여유
        slack = 15 if kind == "container" else 0
        cmd, on_kill = _java_exec(kind, rt, java, build, None, ["-cp", "{B}", cls])
        rc, out, err, timed_out, flood, sec = _run_limited(cmd, build, JAVA_RUN_TIMEOUT + slack, on_kill)
        err = "\n".join(l for l in err.splitlines() if not JAVA_NOISE_RE.match(l))
        # 2) JUnit 실행 — JUnit jar 는 전체 권한, 생성 코드(build)는 표준 출력 바꾸기(setIO)·속성 읽기만
        tests = None
        tout = ""
        if junit and not timed_out and not flood:
            from pathlib import Path
            uri = lambda p: Path(os.path.abspath(p)).as_uri()   # 정책 파일 codeBase 는 file: URL
            extra = (f'grant codeBase "{uri(junit)}" {{\n  permission java.security.AllPermission;\n}};\n'
                     f'grant codeBase "{uri(build)}/-" {{\n  permission java.lang.RuntimePermission "setIO";\n}};\n')
            jcmd, jkill = _java_exec(kind, rt, java, build, junit, ["-jar", "{J}", "execute", "--class-path", "{B}",
                    "--select-class", test_cls, "--disable-banner", "--disable-ansi-colors", "--details=tree", "--fail-if-no-tests"], extra)
            jrc, jo, je, jto, jfl, jsec = _run_limited(jcmd, build, JUNIT_RUN_TIMEOUT + slack, jkill)
            tout = "\n".join(l for l in (jo + ("\n" + je if je.strip() else "")).splitlines()
                             if not JAVA_NOISE_RE.match(l) and not JUNIT_STACK_RE.match(l))
            ok_n = int(m.group(1)) if (m := JUNIT_OK_RE.search(jo)) else 0
            fail_n = int(m.group(1)) if (m := JUNIT_FAIL_RE.search(jo)) else 0
            found = int(m.group(1)) if (m := JUNIT_FOUND_RE.search(jo)) else ok_n + fail_n
            tests = {"passed": ok_n, "failed": fail_n, "total": found, "timeout": jto, "rc": jrc}
        # 화면 언어와 무관하게 읽히도록 기호·영문 약어로 (웹 JavaView 가 첫 줄을 그대로 보여 줌)
        tpart = f" · tests {tests['passed']}/{tests['total']}" if tests else ""
        jdk = f"JDK {major or '?'}" if kind != "container" else JAVA_IMAGE
        head = f"$ java {cls}   ({jdk} · {SANDBOX_LABEL[kind]} · {sec}s · exit {rc if rc is not None else '-'}{tpart})"
        try:
            with open(os.path.join(Ctx.snapdir, f"out-{rung}-{it}.txt"), "w", encoding="utf-8") as f:
                f.write(f"{head}\n--- 표준 출력 ---\n{out}\n--- 표준 오류 ---\n{err}\n" + (f"--- 테스트 ---\n{tout}\n" if tests else ""))
        except OSError:
            pass
        body = f"{head}\n[표준 출력]\n{tail(out, 1200)}\n[표준 오류]\n{tail(err, 1200)}"
        tline = f"\nTESTS {tests['passed']}/{tests['total']}" if tests else ""
        if timed_out:
            return fail(f"Error: 실행이 {JAVA_RUN_TIMEOUT}초 안에 끝나지 않음 — 무한 루프나 입력 대기(Scanner)를 없애.\n{body}")
        if flood:
            return fail(f"Error: 출력이 {JAVA_OUT_KILL // 1024}KB 를 넘어 중단 — 무한 출력을 없애.\n{body}")
        if rc != 0:
            hint = " 표준 입력은 비어 있으니 Scanner 로 읽지 마." if "NoSuchElementException" in err else ""
            hint += " 파일·네트워크·프로그램 실행은 막혀 있어." if ("AccessControlException" in err or "SecurityException" in err) else ""
            return fail(f"Error: 실행 실패 (종료 코드 {rc}).{hint}\n{body}")
        if tests is not None:
            if tests["timeout"]:
                return fail(f"Error: 테스트가 {JUNIT_RUN_TIMEOUT}초 안에 끝나지 않음 — 무한 루프를 없애.\n{body}{tline}")
            if tests["rc"] != 0 or tests["failed"] or tests["passed"] == 0:
                return fail(f"Error: JUnit 테스트 실패 {tests['failed']}건 (통과 {tests['passed']}/{tests['total']}) — "
                            f"아래 실패 내용(expected/but was)을 보고 {target} 를 고쳐. 테스트는 고칠 수 없어.\n"
                            f"[테스트 결과]\n{tail(tout, 2500)}\n{body}{tline}")
            return True, f"{body}\n[테스트] {tests['passed']}/{tests['total']} 통과{tline}\nVERIFY_RESULT PASS"
        if not out.strip():
            return fail(f"Error: 아무것도 출력하지 않음 — main 에서 결과를 System.out 으로 출력해.\n{body}")
        return True, f"{body}\nVERIFY_RESULT PASS"
    finally:
        shutil.rmtree(build, ignore_errors=True)

# ── SPA 모드 (2026-12-26): React·Vue(Vite)·Next.js ─────────────────────────────
# 모델은 대상 파일 하나만 고침(react src/App.jsx · vue src/App.vue · next app/page.jsx). package.json·설정·진입 파일은
# 빌드 때마다 spa-templates/<fw>/ 로 덮어써서 모델이 빌드 스크립트·의존성을 바꾸지 못함. 의존성은 우리가
# tools/spa/<fw>/ 에 npm ci --ignore-scripts 로 미리 설치(--install-spa)하고 빌드 폴더에 연결만 함.
#   react·vue: Vite 빌드는 코드를 변환만 하고 실행하지 않음 → 이 PC 에서 빌드
#   next     : next build 가 페이지 코드를 실행(정적 생성) → java 와 같은 코드 실행 격리(컨테이너, 또는 명시적 unsafe)
# 결과는 HTML 한 파일(vite-plugin-singlefile / Next 는 out/index.html 에 스크립트·스타일을 합침)로 만들어
# verify.js(--spa: 화면이 비어 있지 않은지까지)로 검사하고 snapdir/build-<사다리>-<시도>.html 로 남김(미리보기용).
SPA_TEMPLATES = os.path.join(HERE, "spa-templates")
SPA_FRAMEWORKS = ("react", "vue", "next")
SPA_TARGET = {"react": "src/App.jsx", "vue": "src/App.vue", "next": "app/page.jsx"}
SPA_CONTEXT = {"react": ["src/main.jsx", "index.html"], "vue": ["src/main.js", "index.html"], "next": ["app/layout.jsx"]}
SPA_LABEL = {"react": "React 19 (Vite)", "vue": "Vue 3 (Vite)", "next": "Next.js 16 (App Router, 정적 내보내기)"}
SPA_BUILD_TIMEOUT = int(os.environ.get("HARNESS_SPA_BUILD_TIMEOUT", 300))
NODE_IMAGE = os.environ.get("HARNESS_NODE_IMAGE", "node:22-slim")
SPA_SKIP = {"node_modules", "dist", "out", ".next", "package-lock.json.bak"}
# 3단계(12-26) 컴포넌트 파일 나누기: 이 폴더 아래 이 확장자만, 템플릿이 가진 파일(진입 파일·설정)은 제외, 최대 개수·크기
SPA_EXTRA_DIRS = {"react": ("src",), "vue": ("src",), "next": ("app", "components")}
SPA_EXTRA_EXT = (".jsx", ".js", ".vue", ".css")
SPA_EXTRA_MAX, SPA_EXTRA_BYTES = 20, 200 * 1024

def spa_protected(fw):
    """템플릿이 가진 파일(모델이 만들거나 바꾸면 안 됨) — 상대 경로, / 구분"""
    root = os.path.join(SPA_TEMPLATES, fw)
    out = set()
    for r, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SPA_SKIP]
        for f in files:
            out.add(os.path.relpath(os.path.join(r, f), root).replace(os.sep, "/"))
    return out - {SPA_TARGET[fw]}

def spa_extra_ok(fw, rel):
    """작업 폴더 기준 상대 경로가 허용된 추가 파일인지"""
    rel = rel.replace(os.sep, "/").lstrip("./")
    return (rel.split("/")[0] in SPA_EXTRA_DIRS[fw] and rel.endswith(SPA_EXTRA_EXT) and ".." not in rel.split("/")
            and rel not in spa_protected(fw) and rel != SPA_TARGET[fw])

def spa_extra_files(fw):
    """작업 폴더의 허용된 추가 파일 목록 (상대 경로, / 구분, 정렬)"""
    if not Ctx.spa_multi:
        return []
    out = []
    for f in sorted(work_files()):
        rel = f.replace(os.sep, "/")
        if spa_extra_ok(fw, rel) and os.path.getsize(f) <= SPA_EXTRA_BYTES:
            out.append(rel)
    return out[:SPA_EXTRA_MAX]

def spa_cache(fw, linux=False):
    return os.path.join(TOOLS_DIR, "spa", fw + ("-linux" if linux else ""))

def _sha(path):
    import hashlib
    try:
        with open(path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None

def spa_installed(fw, linux=False):
    """의존성이 템플릿 잠금 파일(package-lock.json)과 같은 내용으로 설치돼 있는지"""
    c = spa_cache(fw, linux)
    want = _sha(os.path.join(SPA_TEMPLATES, fw, "package-lock.json"))
    return bool(want) and os.path.isdir(os.path.join(c, "node_modules")) and _sha(os.path.join(c, "package-lock.json")) == want

def spa_status():
    rt = container_runtime()
    out = {"node": None, "frameworks": {}, "runtime": rt}
    try:
        out["node"] = subprocess.run([which("node"), "-v"], capture_output=True, text=True, timeout=20).stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        pass
    for fw in SPA_FRAMEWORKS:
        st = {"installed": spa_installed(fw), "target": SPA_TARGET[fw], "label": SPA_LABEL[fw]}
        if fw == "next":
            kind, _rt, why = resolve_build_sandbox()
            st.update({"sandbox": kind, "reason": why, "linuxInstalled": spa_installed(fw, True) if rt else None})
        out["frameworks"][fw] = st
    return out

def _copy_template(fw, dst):
    src = os.path.join(SPA_TEMPLATES, fw)
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in SPA_SKIP]
        rel = os.path.relpath(root, src)
        os.makedirs(os.path.join(dst, rel), exist_ok=True)
        for f in files:
            shutil.copyfile(os.path.join(root, f), os.path.join(dst, rel, f))

def install_spa(fws):
    """tools/spa/<fw>/ 에 템플릿 복사 + npm ci --ignore-scripts (의존성 설치 스크립트는 실행하지 않음).
    next 는 컨테이너가 있으면 리눅스용(tools/spa/next-linux, 컨테이너 안에서 npm ci)도 설치 — 네이티브 빌드 도구(swc)가 OS 별이라"""
    res = {}
    for fw in fws:
        try:
            c = spa_cache(fw)
            os.makedirs(c, exist_ok=True)
            _copy_template(fw, c)
            r = subprocess.run([which("npm"), "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"], cwd=c,
                               capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1200)
            res[fw] = {"ok": r.returncode == 0, **({} if r.returncode == 0 else {"error": tail(r.stdout + r.stderr, 400)})}
            rt = container_runtime()
            if fw == "next" and rt and res[fw]["ok"]:
                cl = spa_cache(fw, True)
                os.makedirs(cl, exist_ok=True)
                _copy_template(fw, cl)
                r = subprocess.run([rt, "run", "--rm", "-v", f"{os.path.abspath(cl)}:/app", "-w", "/app", NODE_IMAGE,
                                    "npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"],
                                   capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800)
                res[fw]["linux"] = r.returncode == 0
                if r.returncode != 0:
                    res[fw]["linuxError"] = tail(r.stdout + r.stderr, 400)
        except Exception as e:
            res[fw] = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    ok = all(v.get("ok") for v in res.values())
    print(json.dumps({"ok": ok, "frameworks": res}, ensure_ascii=False))
    return 0 if ok else 1

def resolve_build_sandbox():
    """Next.js 빌드용 격리: 컨테이너 또는 명시적 unsafe 만 (보안 관리자는 node 에 해당 없음)"""
    kind, rt, why = resolve_java_sandbox()
    if kind == "securitymanager":
        return "none", None, "Next.js 빌드는 페이지 코드를 실행하는데 이 PC 에 컨테이너(docker·podman)가 없음 (보안 관리자는 Java 전용)"
    return kind, rt, why

def spa_rules(fw, target):
    if Ctx.spa_multi:
        dirs = " 또는 ".join(f"{d}/" for d in SPA_EXTRA_DIRS[fw])
        css = " CSS 는 Next.js 규칙상 `*.module.css`(CSS 모듈)만." if fw == "next" else ""
        common = (f" 화면이 크면 {dirs} 아래에 컴포넌트 파일(.jsx·.vue)·.css 를 나눠 만들어 {target} 에서 상대 경로로 import 해도 돼(최대 {SPA_EXTRA_MAX}개).{css} "
                  "진입 파일·설정 파일(main·index.html·layout·package.json·vite.config 등)은 만들거나 고치지 마. "
                  "외부 패키지 import 금지, 네트워크 요청 금지. 390px 좁은 화면에서도 가로로 넘치지 않게(고정 width 대신 max-width·%).")
    else:
        common = (f" 모든 컴포넌트·스타일을 {target} 한 파일 안에 작성(다른 파일·CSS 파일 import 금지). "
                  "외부 패키지 import 금지, 네트워크 요청 금지. 390px 좁은 화면에서도 가로로 넘치지 않게(고정 width 대신 max-width·%).")
    if fw == "react":
        return ("\n\n[React 규칙] React 19 함수형 컴포넌트로 `export default function App()` 을 만들어. import 는 'react' 만(useState 등)." + common +
                " 스타일은 인라인 style 객체나 컴포넌트 안의 <style> 태그 문자열로.")
    if fw == "vue":
        return ("\n\n[Vue 규칙] Vue 3 단일 파일 컴포넌트(<script setup> + <template> + 필요하면 <style scoped>). import 는 'vue' 만." + common)
    return ("\n\n[Next.js 규칙] 첫 줄에 'use client'; 를 두고 `export default function Page()` 를 만들어. import 는 'react' 만(next/* 도 쓰지 마). "
            "fs·process 같은 서버 전용 API 금지 — 정적 HTML 로 내보냄." + common)

def spa_test_note(target):
    """동작 테스트가 있으면 규칙에 덧붙임 (12-26 SPA 2단계)"""
    if not Ctx.test_file:
        return ""
    return (f"\n[동작 테스트] 함께 준 {os.path.basename(Ctx.test_file)}(읽기 전용)의 테스트를 모두 통과해야 해. 테스트는 고치지 말고 {target} 만 고쳐. "
            "테스트가 찾는 버튼 문구·placeholder·제목·역할(button·heading·listitem 등)과 화면 문구를 테스트에 적힌 그대로 써.")

def _link_dir(src, dst):
    """node_modules 연결: Windows 는 디렉터리 정션(관리자 권한 불필요), 그 밖은 심볼릭 링크"""
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(os.path.abspath(src), dst)
    else:
        os.symlink(os.path.abspath(src), dst)

def _inline_next(out_dir):
    """Next 정적 내보내기 out/index.html 에 /_next/ 스크립트·스타일을 합쳐 한 파일로 (webpack 빌드 기준)"""
    with open(os.path.join(out_dir, "index.html"), encoding="utf-8") as f:
        html = f.read()
    def read(u):
        with open(os.path.join(out_dir, *u.lstrip("/").split("?")[0].split("/")), encoding="utf-8") as f:
            return f.read()
    html = re.sub(r'<link[^>]+rel="preload"[^>]*>', "", html)
    html = re.sub(r'<link[^>]+rel="stylesheet"[^>]+href="(/_next/[^"]+)"[^>]*>', lambda m: "<style>" + read(m.group(1)) + "</style>", html)
    html = re.sub(r'<script[^>]+src="(/_next/[^"]+)"[^>]*></script>',
                  lambda m: "<script>" + read(m.group(1)).replace("</script", "<\\/script") + "</script>", html)
    return html

def verify_spa(target, fw, rung=0, it=0):
    def fail(msg):
        return False, f"{msg}\nVERIFY_RESULT FAIL 1"
    try:
        with open(target, encoding="utf-8", errors="replace") as f:
            src = f.read()
    except OSError:
        return fail(f"Error: {target} 파일이 없음 (모델이 아무것도 쓰지 않음)")
    if not src.strip():
        return fail(f"Error: {target} 파일이 비어 있음 (모델이 아무것도 쓰지 않음)")
    if not spa_installed(fw):
        emit("error", f"SPA({fw}) 의존성이 설치되지 않음 — 환경설정 → 실행 환경 \"SPA 템플릿\" 또는 python harness.py --install-spa {fw}", fatal=True)
        raise SystemExit(2)
    kind, rt = "host", None
    if fw == "next":
        kind, rt, why = resolve_build_sandbox()
        if kind == "none":
            emit("error", f"🚨 Next.js 빌드 격리 수단이 없어 실행하지 않음 — {why}", fatal=True, sandbox="none")
            raise SystemExit(2)
        if kind == "container" and not spa_installed(fw, True):
            emit("error", "컨테이너용 Next.js 의존성(tools/spa/next-linux)이 없음 — \"SPA 템플릿\"에서 Next.js 를 다시 설치하세요", fatal=True)
            raise SystemExit(2)
    build = os.path.join(Ctx.snapdir, "spa-build")
    shutil.rmtree(build, ignore_errors=True)
    try:
        _copy_template(fw, build)
        shutil.copyfile(target, os.path.join(build, *SPA_TARGET[fw].split("/")))
        for rel in spa_extra_files(fw):   # 3단계: 나눈 컴포넌트 파일 (템플릿 파일은 spa_extra_ok 에서 이미 제외)
            os.makedirs(os.path.dirname(os.path.join(build, *rel.split("/"))), exist_ok=True)
            shutil.copyfile(rel, os.path.join(build, *rel.split("/")))
        env = {**os.environ, "NEXT_TELEMETRY_DISABLED": "1", "CI": "1", "NO_COLOR": "1"}
        if fw == "next":
            bin_args = ["node_modules/next/dist/bin/next", "build", "--webpack"]
        else:
            bin_args = ["node_modules/vite/bin/vite.js", "build"]
        on_kill = None
        if kind == "container":
            import uuid
            name = f"viz-spa-{uuid.uuid4().hex[:12]}"
            user = f"{os.getuid()}:{os.getgid()}" if hasattr(os, "getuid") else "65534:65534"
            cmd = [rt, "run", "--rm", "--name", name, "--network", "none", "--read-only", "--tmpfs", "/tmp:rw,size=256m",
                   "--memory", "2g", "--memory-swap", "2g", "--cpus", "2", "--pids-limit", "512", "--cap-drop", "ALL",
                   "--security-opt", "no-new-privileges", "--user", user, "-e", "NEXT_TELEMETRY_DISABLED=1", "-e", "CI=1", "-e", "HOME=/tmp",
                   "-v", f"{os.path.abspath(build)}:/app", "-v", f"{os.path.abspath(os.path.join(spa_cache(fw, True), 'node_modules'))}:/app/node_modules:ro",
                   "-w", "/app", NODE_IMAGE, "node", *bin_args]
            def on_kill():
                try:
                    subprocess.run([rt, "kill", name], capture_output=True, timeout=20)
                except (OSError, subprocess.SubprocessError):
                    pass
        else:
            _link_dir(os.path.join(spa_cache(fw), "node_modules"), os.path.join(build, "node_modules"))
            cmd = [which("node"), *bin_args]
        import time
        t0 = time.monotonic()
        p = subprocess.Popen(cmd, cwd=build, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            bout, _ = p.communicate(timeout=SPA_BUILD_TIMEOUT)
        except subprocess.TimeoutExpired:
            if on_kill:
                on_kill()
            p.kill()
            p.communicate()
            return fail(f"Error: {SPA_LABEL[fw]} 빌드가 {SPA_BUILD_TIMEOUT}초 안에 끝나지 않음")
        bsec = round(time.monotonic() - t0, 1)
        blog = (bout or b"").decode("utf-8", "replace").replace(os.path.abspath(build) + os.sep, "")
        blog = "\n".join(l for l in blog.splitlines() if not re.match(r"^\s+at ", l))   # 빌드 도구 내부 스택 줄은 뺌
        if p.returncode != 0:
            return fail(f"Error: {SPA_LABEL[fw]} 빌드 실패 ({bsec}초) — 아래 오류를 보고 {target} 를 고쳐.\n{tail(blog, 3000)}")
        try:
            html = _inline_next(os.path.join(build, "out")) if fw == "next" else open(os.path.join(build, "dist", "index.html"), encoding="utf-8").read()
        except OSError as e:
            return fail(f"Error: 빌드 결과(index.html)를 찾을 수 없음: {e}")
        out_html = os.path.join(Ctx.snapdir, f"build-{rung}-{it}.html")
        with open(out_html, "w", encoding="utf-8") as f:
            f.write(html)
        # 빌드된 한 파일을 html 모드와 같은 방법으로 검사 + 화면이 비었는지(--spa)
        try:
            r = subprocess.run([which("node"), VERIFY_JS, out_html, "--out", Ctx.snapdir, "--spa"] + quality_flags(), capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=VERIFY_TIMEOUT)
        except subprocess.TimeoutExpired:
            return fail(f"Error: 검증 타임아웃 ({VERIFY_TIMEOUT}s 초과)")
        vout = r.stdout + r.stderr
        tests = None
        tout = ""
        if Ctx.test_file and r.returncode == 0:
            # 2단계(12-26): 사람이 확인한 동작 테스트(app.test.js)를 빌드된 앱에 실행 — 동기 무한 루프 대비 프로세스 전체 시간 제한
            try:
                tr = subprocess.run([which("node"), SPA_TEST_JS, out_html, Ctx.test_file], capture_output=True, text=True,
                                    encoding="utf-8", errors="replace", timeout=SPA_TEST_TIMEOUT)
                tout = (tr.stdout + tr.stderr).strip()
                line = next((l for l in reversed(tout.splitlines()) if l.startswith("SPA_TEST_RESULT ")), None)
                tests = json.loads(line[len("SPA_TEST_RESULT "):]) if line else {"passed": 0, "failed": 0, "total": 0, "error": tail(tout, 300)}
            except subprocess.TimeoutExpired:
                tests = {"passed": 0, "failed": 0, "total": 0, "error": f"동작 테스트가 {SPA_TEST_TIMEOUT}초 안에 끝나지 않음 (앱이나 테스트의 무한 루프)"}
            tout = "\n".join(l for l in tout.splitlines() if not l.startswith("SPA_TEST_RESULT "))
        head = f"$ build {fw}   ({SPA_LABEL[fw]} · {'container' if kind == 'container' else ('UNSAFE (no sandbox)' if kind == 'unsafe' else 'host build')} · {bsec}s · {len(html) // 1024}KB)"
        try:
            with open(os.path.join(Ctx.snapdir, f"out-{rung}-{it}.txt"), "w", encoding="utf-8") as f:
                tpart = f" · tests {tests['passed']}/{tests['total']}" if tests else ""
                tsec = f"--- 테스트 ---\n{tout or tests.get('error', '')}\n" if tests else ""
                f.write(f"{head}{tpart}\n--- 검사 ---\n{vout}\n{tsec}")
        except OSError:
            pass
        if tests is None:
            return r.returncode == 0 and "VERIFY_RESULT PASS" in vout, f"{head}\n{vout}"
        if r.returncode != 0:
            return False, f"{head}\n{vout}"
        tline = f"\nTESTS {tests['passed']}/{tests['total']}"
        if tests.get("error") and not tests["total"]:
            emit("error", f"동작 테스트를 실행할 수 없음 — {tests['error']} (테스트는 사람이 고쳐야 함)", fatal=True)
            raise SystemExit(2)
        if tests.get("error") or tests["failed"] or tests["passed"] == 0:
            return False, (f"{head}\nError: 동작 테스트 실패 {tests['failed']}건 (통과 {tests['passed']}/{tests['total']}) — 아래 ✘ 이유를 보고 {target} 를 고쳐. "
                           f"테스트는 고칠 수 없어 — 테스트가 찾는 버튼 문구·placeholder·역할을 그대로 맞춰.\n{tail(tout, 2500)}{tline}\nVERIFY_RESULT FAIL 1")
        return True, f"{head}\n{vout}\n[동작 테스트] {tests['passed']}/{tests['total']} 통과{tline}\nVERIFY_RESULT PASS"
    finally:
        # 정션·링크는 rmtree 가 링크 대상(캐시 node_modules)까지 지우지 않도록 먼저 끊음
        nm = os.path.join(build, "node_modules")
        try:
            if os.path.islink(nm):
                os.unlink(nm)
            elif os.path.isdir(nm) and os.name == "nt":
                os.rmdir(nm)   # 정션은 rmdir 로 링크만 제거
        except OSError:
            pass
        shutil.rmtree(build, ignore_errors=True)

# ── 여러 페이지 사이트 (2026-12-26, html 모드 --multi-page) ────────────────────
# index.html(대상)이 첫 화면, 같은 작업 폴더에 다른 페이지(.html)·공통 .css·.js 를 최대 20개까지 결과물로 인정.
# 검증: 모든 페이지를 verify.js 로(페이지마다 JS 오류·넘침) + 내부 링크가 없는 파일을 가리키지 않는지 + index 에서 모든 페이지로 갈 수 있는지.
# 미리보기: 로그인 쿠키(SameSite=Lax)가 샌드박스 iframe 안의 하위 요청에 안 붙어 CSS·다른 페이지를 못 불러오므로,
#   시도마다 snapdir/site-<사다리>-<시도>/ 에 CSS·JS 를 합친 페이지 사본 + 내부 링크를 누르면 부모 화면에 알리는 스크립트를 넣어 둠.
SITE_EXT = (".html", ".css", ".js")
SITE_MAX, SITE_BYTES = 20, 200 * 1024
SITE_NAV_SCRIPT = ("<script>document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');"
                   "if(!a)return;var h=a.getAttribute('href')||'';if(!h||/^(https?:|mailto:|tel:|#|javascript:|data:)/i.test(h))return;"
                   "e.preventDefault();try{parent.postMessage({vizNav:h},'*')}catch(_){} },true);</script>")
LOCAL_REF_RE = re.compile(r'''(?:href|src)\s*=\s*["']([^"'#?]+)(?:[#?][^"']*)?["']''', re.I)

def html_extra_files():
    if not Ctx.html_multi:
        return []
    out = []
    for f in sorted(work_files()):
        rel = f.replace(os.sep, "/")
        if (rel.endswith(SITE_EXT) and ".." not in rel.split("/") and rel.count("/") <= 2
                and os.path.normpath(rel) != os.path.normpath(Ctx.target) and os.path.getsize(f) <= SITE_BYTES):
            out.append(rel)
    return out[:SITE_MAX]

def extra_files():
    """대상 외에 결과물로 인정하는 파일 — SPA 여러 파일(3단계) 또는 여러 페이지 사이트"""
    if Ctx.mode == "spa":
        return spa_extra_files(Ctx.spa_fw)
    if Ctx.mode == "html":
        return html_extra_files()
    return []

def _local_refs(html):
    """페이지 안의 상대 경로 참조(href·src) — 외부 주소·data:·mailto 등 제외"""
    return [u for u in LOCAL_REF_RE.findall(html) if not re.match(r"^(https?:|//|mailto:|tel:|javascript:|data:|blob:)", u, re.I) and u.strip()]

def _resolve(page, ref):
    return os.path.normpath(os.path.join(os.path.dirname(page), ref)).replace(os.sep, "/")

def build_site_preview(target, rung, it):
    """site-<사다리>-<시도>/ — 페이지마다 같은 폴더의 .css·.js 를 합치고 내부 링크 알림 스크립트를 넣은 미리보기 사본"""
    pages = [target.replace(os.sep, "/")] + [p for p in html_extra_files() if p.endswith(".html")]
    d = os.path.join(Ctx.snapdir, f"site-{rung}-{it}")
    shutil.rmtree(d, ignore_errors=True)
    for page in pages:
        try:
            html = open(page, encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        def css(m):
            p = _resolve(page, m.group(1))
            return f"<style>{open(p, encoding='utf-8', errors='replace').read()}</style>" if os.path.isfile(p) else m.group(0)
        def js(m):
            p = _resolve(page, m.group(1))
            return (f"<script>{open(p, encoding='utf-8', errors='replace').read().replace('</script', '<\\/script')}</script>"
                    if os.path.isfile(p) else m.group(0))
        html = re.sub(r'<link[^>]*rel=["\']?stylesheet["\']?[^>]*href=["\']([^"\':]+\.css)["\'][^>]*>', css, html, flags=re.I)
        html = re.sub(r'<link[^>]*href=["\']([^"\':]+\.css)["\'][^>]*rel=["\']?stylesheet["\']?[^>]*>', css, html, flags=re.I)
        html = re.sub(r'<script[^>]*src=["\']([^"\':]+\.js)["\'][^>]*>\s*</script>', js, html, flags=re.I)
        html = re.sub(r"</body>", SITE_NAV_SCRIPT + "</body>", html, count=1, flags=re.I) if re.search(r"</body>", html, re.I) else html + SITE_NAV_SCRIPT
        dst = os.path.join(d, *page.split("/"))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, "w", encoding="utf-8") as f:
            f.write(html)

def verify_site(target, rung=0, it=0):
    """여러 페이지 사이트 검증 — 모든 페이지 verify.js + 링크 검사(없는 파일·도달 못 하는 페이지)"""
    pages = [target.replace(os.sep, "/")] + [p for p in html_extra_files() if p.endswith(".html")]
    try:
        build_site_preview(target, rung, it)
    except Exception as e:   # 미리보기 사본 실패는 검증과 무관
        emit("raw", f"미리보기 사본을 만들지 못함: {type(e).__name__}: {e}")
    outs, ok = [], True
    for page in pages:
        # 첫 화면 스크린샷은 snapdir 에(스크린샷 탭), 나머지는 shots/<페이지>/ 에 — verify.js 가 out 폴더의 shot_* 를 지우므로 분리
        out_dir = Ctx.snapdir if page == pages[0] else os.path.join(Ctx.snapdir, "shots", re.sub(r"[^\w.-]", "_", page))
        try:
            r = subprocess.run([which("node"), VERIFY_JS, page, "--out", out_dir] + quality_flags(), capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=VERIFY_TIMEOUT)
            o = r.stdout + r.stderr
            passed = r.returncode == 0 and "VERIFY_RESULT PASS" in o
        except subprocess.TimeoutExpired:
            o, passed = f"Error: 검증 타임아웃 ({VERIFY_TIMEOUT}s 초과)", False
        ok = ok and passed
        outs.append(f"[페이지 {page}] {'PASS' if passed else 'FAIL'}\n" + "\n".join(l for l in o.splitlines() if not l.startswith("VERIFY_RESULT")))
    # 링크 검사
    files = set([target.replace(os.sep, "/")] + html_extra_files())
    broken, graph = [], {}
    for page in pages:
        try:
            html = open(page, encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        refs = _local_refs(html)
        graph[page] = [r2 for r2 in (_resolve(page, r) for r in refs) if r2.endswith(".html")]
        for r in refs:
            if _resolve(page, r) not in files:
                broken.append(f"{page} → {r}")
    seen, todo = {pages[0]}, [pages[0]]
    while todo:
        for n in graph.get(todo.pop(), []):
            if n in files and n not in seen:
                seen.add(n)
                todo.append(n)
    unreached = [p for p in pages if p not in seen]
    if broken:
        ok = False
        outs.append("Error: 없는 파일을 가리키는 링크·참조 — 그 파일을 만들거나 링크를 고쳐:\n" + "\n".join(f"   - {b}" for b in broken[:20]))
    if unreached:
        ok = False
        outs.append(f"Error: {pages[0]} 에서 링크로 갈 수 없는 페이지 — 모든 페이지에 공통 메뉴(<a href=\"…\">)를 넣어 연결해: {', '.join(unreached)}")
    head = f"[사이트] 페이지 {len(pages)}개: {', '.join(pages)}"
    return ok, f"{head}\n" + "\n".join(outs) + f"\nVERIFY_RESULT {'PASS' if ok else 'FAIL 1'}"

def site_rules(target):
    if not Ctx.html_multi:
        return ""
    return (f"\n\n[여러 페이지 사이트 규칙] {target} 이 첫 화면. 다른 페이지는 같은 폴더에 about.html 처럼 따로 만들고 "
            f"모든 페이지에 같은 메뉴(<a href=\"index.html\"> 등 상대 경로)를 넣어 서로 오갈 수 있게 해. 공통 스타일·스크립트는 style.css·app.js 로 나눠 "
            f"<link rel=\"stylesheet\" href=\"style.css\"> · <script src=\"app.js\"></script> 로 불러와도 돼(최대 {SITE_MAX}개, .html·.css·.js 만). "
            "없는 파일을 가리키는 링크는 만들지 마. 각 페이지는 390px 좁은 화면에서도 가로로 넘치지 않게.")

# ── 결과 점검 (경고만 — 통과/실패에는 안 넣음) ─────────────────────────────
def security_scan(dry=False):
    """2026-12-26 생성 코드 보안 점검(security_check.py) — 성공한 결과의 작업 폴더를 정적 검사해 'security' 이벤트로.
    경고만 남기고 성공 판정은 그대로(eval·innerHTML 에 입력값·http 자원·SQL 이어 붙이기·코드 속 비밀값 등)."""
    if dry or not os.path.exists(SECURITY_PY):
        return
    import importlib.util
    spec = importlib.util.spec_from_file_location("security_check", SECURITY_PY)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    r = mod.scan(".")   # 작업 폴더(main 에서 --workdir 로 chdir)
    c = r["counts"]
    text = (f"🛡️ 보안 점검: 높음 {c['high']} · 보통 {c['medium']} · 낮음 {c['low']}" if r["findings"]
            else f"🛡️ 보안 점검: 확인할 곳 없음 (파일 {r['files']}개)")
    emit("security", text, warn=bool(c["high"] or c["medium"]), **r)


def page_check(target, mode, edit, design, dry=False):
    """2026-12-25 디자인 참고 수정 3단계: 성공한 결과를 page-check.js 로 점검해 'check' 이벤트로 알림.
    · 이어서 수정이면 수정 전(시작 파일)과 비교해 버튼·입력·제목·id·함수가 줄었는지(기능 누락 의심)
    · 참고 디자인이 있으면 그 값이 결과의 계산된 스타일에 실제로 쓰였는지(디자인 반영도)
    검증(verify.js)이 못 보는 부분이라 사람이 보도록 경고만 남긴다."""
    if dry or mode == "java" or not os.path.exists(PAGE_CHECK_JS):
        return
    if mode == "spa":
        # SPA 3단계(12-26): 참고 디자인 반영도는 마지막 빌드 결과(build-*.html)로. 기능 누락 비교는 원본이 소스(jsx·vue)라 건너뜀
        import glob
        builds = sorted(glob.glob(os.path.join(Ctx.snapdir, "build-*.html")), key=os.path.getmtime)
        if not builds or not design:
            return
        target, edit = builds[-1], None
    before = edit["original"] if edit is not None else None
    plan = Ctx.plan_text if "## 디자인" in Ctx.plan_text or "## 내용" in Ctx.plan_text else ""
    if before is None and not design and not plan:
        return
    tmp = []
    try:
        cmd = [which("node"), PAGE_CHECK_JS, target]
        if before is not None:
            p = os.path.join(Ctx.snapdir, "check-before" + (os.path.splitext(target)[1] or ".html"))
            with open(p, "wb") as f:
                f.write(before)
            tmp.append(p)
            cmd += ["--before", p]
        if design:
            p = os.path.join(Ctx.snapdir, "check-design.txt")
            with open(p, "w", encoding="utf-8") as f:
                f.write(design)
            tmp.append(p)
            cmd += ["--design", p]
        if plan:
            p = os.path.join(Ctx.snapdir, "check-plan.txt")
            with open(p, "w", encoding="utf-8") as f:
                f.write(plan)
            tmp.append(p)
            cmd += ["--plan", p]
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
        line = next((l for l in reversed(r.stdout.splitlines()) if l.startswith("PAGE_CHECK_RESULT ")), None)
        res = json.loads(line[len("PAGE_CHECK_RESULT "):]) if line else {"ok": False, "error": tail(r.stdout + r.stderr, 300)}
    except (subprocess.TimeoutExpired, OSError, ValueError) as e:
        res = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    finally:
        for p in tmp:
            try:
                os.remove(p)
            except OSError:
                pass
    if not res.get("ok"):
        emit("check", f"결과 점검을 하지 못함: {res.get('error', '?')}", ok=False, failed=True)
        return
    parts, warn = [], False
    lost = res.get("lost")
    if lost is not None:
        if lost:
            warn = True
            desc = []
            for x in lost:
                if x["kind"] == "count":
                    desc.append(f"{x['label']} {x['before']}→{x['after']}")
                elif x["kind"] == "text":
                    desc.append(f"글자 양 {x['before']}→{x['after']}")
                else:
                    desc.append(f"{x['label']} {', '.join(x['items'][:3])}{' 외' if x['n'] > 3 else ''}")
            parts.append("⚠️ 기능 누락 의심 — " + ", ".join(desc))
        else:
            parts.append("기능 누락 없음")
    d = res.get("design")
    if d and d.get("total"):
        low = d["coreTotal"] and d["coreMatched"] * 2 < d["coreTotal"]
        warn = warn or bool(low)
        parts.append(f"{'⚠️ ' if low else ''}디자인 반영도 핵심 {d['coreMatched']}/{d['coreTotal']} (전체 {d['matched']}/{d['total']})")
    pl = res.get("plan")
    if pl and pl.get("total"):
        # 12-27 D5: 명세의 디자인 세부(구분선·값 오른쪽·가운데·대문자·자간·반투명·그림자·그라데이션·사진·분류 수)
        miss = [x["label"] for x in pl["items"] if not x["ok"]]
        low = pl["matched"] * 2 < pl["total"]
        warn = warn or low
        parts.append(f"{'⚠️ ' if low else ''}명세 디자인 세부 {pl['matched']}/{pl['total']}" + (f" (빠짐: {', '.join(miss[:4])})" if miss else ""))
    emit("check", "결과 점검: " + " · ".join(parts), ok=not warn, warn=warn,
         lost=lost, design=d, plan=pl, before=res.get("before"), after=res.get("after"))

# ── 한 모델로 생성 + 수정 루프 ──────────────────────────────────────────────
LAYOUT_LINE_PREFIXES = ("레이아웃", "구성 요소 모양", "구성요소 모양", "내용 구조")   # 12-27 D3 내용 구조도 구조라 일반 수정에선 뺌

def design_block(design, editing=False):
    """참고 디자인 값을 지시문에 붙이는 부분 (2026-12-25 디자인 참고 수정).
    이어서 수정(editing)일 때는 '레이아웃'·'구성 요소 모양' 줄을 뺌 — 작은 모델이 규칙 문구가 있어도 그 줄을 보고
    메뉴·패널을 새로 만드는 것을 12-25 시험에서 확인(3b). 새로 만들 때는 그대로 넣음."""
    if not design or not design.strip():
        return ""
    lines = [l for l in design.strip().splitlines()
             if not (editing and not Ctx.redesign and l.strip().startswith(LAYOUT_LINE_PREFIXES))]
    # 12-25 시험: "본문 최대 폭 약 1152px" 를 3b 가 width: 1152px 로 써서 390px 에서 가로 넘침 3회 실패
    # → 폭 값은 max-width 로만 쓰라고 줄 안에서 바로 고쳐 씀
    lines = [re.sub(r"(최대 ?폭)\s*(약\s*)?(\d+)\s*px", r"\1 max-width: \3px (width 고정 금지, 좁은 화면에선 100%)", l) for l in lines]
    design = "\n".join(lines)
    # 12-27 E3: 작업 지시·수정 요청과 부딪치면 요청이 먼저 (참고 이미지 주소를 잘못 읽어 '어두운 문서형'이 바닷가 요청을 이긴 일)
    first = ("단, 위 값이 작업 지시·[이번 수정 요청]과 부딪치면(예: 요청은 밝은 바닷가 느낌인데 값은 어두운 배경) 요청을 따르고 그 값은 버려. ")
    if editing and Ctx.redesign:
        return ("\n\n[참고 디자인 — 아래 디자인 값을 반영]\n" + design.strip() +
                "\n(규칙: 색·글꼴·글자 크기·간격·모서리·그림자·레이아웃을 위 값에 맞춰 다시 꾸며. " + first +
                "#RRGGBB 색은 그대로 써. 폭·크기는 고정 width 대신 max-width·% 로 써서 390px 좁은 화면에서도 가로로 넘치지 않게 해.)")
    return ("\n\n[참고 디자인 — 아래 디자인 값을 반영]\n" + design.strip() +
            "\n(규칙: " + first + "기능·내용·문구·구조는 바꾸지 말고 색·글꼴·글자 크기·간격·모서리·그림자 같은 디자인만 위 값에 맞춰. "
            "#RRGGBB 색은 그대로 써. 폭·크기는 고정 width 대신 max-width·% 로 써서 390px 좁은 화면에서도 가로로 넘치지 않게 해. '레이아웃'·'구성 요소 모양' 줄은 분위기 참고용이야 — 새 영역·메뉴·패널을 추가하거나 "
            "기존 배치를 바꾸지 말고, 이미 있는 요소의 모양에만 적용해."
            + (" '배경 종류'·'효과'·'글자 모양' 줄(반투명 면·흐림·글자 그림자·자간·대문자 등)도 그대로 살려. '내용 구조' 줄은 영역·분류·항목 줄의 배치 참고이고, 글자 내용은 작업 지시대로 써." if not editing else
               " '배경 종류'·'효과'·'글자 모양' 줄(반투명 면·흐림·글자 그림자·자간·대문자 등)도 이미 있는 요소에 살려.")
            + ")")

def assets_rules():
    """12-27 D2: 사용자가 올린 결과용 이미지 — 이 경로 그대로 쓰게. 배경은 글자가 읽히게 덧칠까지"""
    if not Ctx.assets or Ctx.mode not in ("html", "viz"):
        return ""
    def one(x):
        size = f", {x['width']}×{x['height']}" if x.get("width") and x.get("height") else ""
        return f"assets/{x['name']} ({x.get('role', '사진')}{size})"
    items = "\n".join("- " + one(x) for x in Ctx.assets)
    bg = any(x.get("role") == "배경" for x in Ctx.assets)
    return ("\n\n[결과에 넣을 이미지 — 사용자가 올린 파일, 작업 폴더에 이미 있음]\n" + items +
            "\n(규칙: 이 이미지는 위 경로(assets/이름) 그대로 써 — 용도대로 쓰고, 다른 이미지 파일·외부 이미지 주소는 만들지 마. "
            + ("배경 이미지는 background: url('assets/이름') center/cover 로 화면 전체에 깔고, 그 위 글자는 어두운 반투명 덧칠·글자 그림자로 읽히게 해. " if bg else "")
            + "<img> 로 쓰면 alt 를 넣고 max-width:100% 로.)")

def edit_prompt(target, task, context, design=""):
    """수정 모드 지시문: 기존 파일을 살리고 요청한 부분만 고치게."""
    hist = f"[지금까지의 지시 이력 — 이미 반영돼 있음, 다시 하지 마]\n{context.strip()}\n\n" if context and context.strip() else ""
    extra = (java_rules(target) if target.endswith('.java') else spa_rules(Ctx.spa_fw, target) + spa_test_note(target) if Ctx.mode == 'spa' else site_rules(target) + spa_test_note(target) if Ctx.mode in ('html', 'viz') else '') + assets_rules()
    if Ctx.redesign:
        # 12-27 E4: 전체 분위기 바꾸기 — '요청한 부분만·문구 유지' 규칙 때문에 '바닷가 느낌' 같은 요청에도 내용·구조가 그대로 남던 것
        hist2 = f"[지금까지의 지시 이력]\n{context.strip()}\n\n" if context and context.strip() else ""
        return (f"{target} 는 이미 있는 페이지야. 이 페이지를 [이번 수정 요청]의 분위기로 **전체를 다시 꾸며** 줘.\n"
                f"규칙: 페이지의 목적(무엇을 보여 주는 페이지인지)과 동작하는 기능은 유지하고, 디자인(배경·색·글꼴·배치·면 모양)은 요청에 맞게 새로 써. "
                f"내용(제목·분류·항목·문구)도 요청의 분위기에 맞게 다시 쓰거나 늘려도 돼. 명세가 있으면 명세를 빠짐없이 따라. 원래 지시의 오타는 바로잡아.\n\n"
                f"{hist2}[이번 수정 요청]\n{task}{design_block(design, editing=True)}{extra}{quality_rules(Ctx.mode)}\n\n(결과는 {target} 파일 하나에만 작성하고, 다른 파일은 만들지 마.)")
    return (f"{target} 는 이미 만들어져 동작하는 파일이야. 이 파일을 수정해 줘.\n"
            f"규칙: 아래 [이번 수정 요청]에 해당하는 부분만 바꾸고, 그 밖의 기존 기능·구조·문구·스타일은 그대로 유지해. "
            f"파일을 처음부터 새로 만들지 말고, 기존 기능을 빼먹지 마.\n\n"
            f"{hist}[이번 수정 요청]\n{task}{design_block(design, editing=True)}{extra}{edit_notes(task)}\n\n(결과는 {target} 파일 하나에만 작성하고, 다른 파일은 만들지 마.)")

def read_bytes(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except OSError:
        return None

# ── 12-27 A1: 모델 없이 기계적으로 고칠 수 있는 실패 ─────────────────────────
# 계기: '커피숍 메뉴판' 실행에서 3b 가 없는 이미지 coffee1~3.jpg 를 넣고 4번 모두 같은 이유로 실패(15분 36초) —
# 이미지 3개만 지우면 첫 결과(1분 41초)가 통과했음. 모델에게 다시 맡기기 전에 하네스가 직접 고치고 바로 다시 검증한다.
_EXTERNAL_REF = re.compile(r"^(?:[a-z][a-z0-9+.-]*:|//|#)", re.I)

def _missing_local(ref, base_dir):
    r = htmllib.unescape(ref.strip()).split("#")[0].split("?")[0]
    if not r or _EXTERNAL_REF.match(r) or r.startswith("{") or "${" in r:   # 외부 주소·data:·템플릿 문자열은 건드리지 않음
        return False
    return not os.path.exists(os.path.normpath(os.path.join(base_dir, urllib.parse.unquote(r))))

def fix_month_skip(path, task):
    """2027-01-01: 달력에서 31일에 setMonth(getMonth()+1) 을 하면 한 달을 건너뜀(1월 31일 → 3월). 지시에 적어도 가끔 어기고,
    검증하는 날이 31일이 아니면 드러나지 않아 검증 전에 1일로 맞춤. 달력 요청에서 이 모양 그대로일 때만"""
    raw = read_bytes(path)
    if raw is None or not CALENDAR_RX.search(task):
        return []
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return []
    text, n = re.subn(r"\b([A-Za-z_$][\w$.]*)\.setMonth\(\s*\1\.getMonth\(\)\s*([-+])\s*1\s*\)", r"\1.setMonth(\1.getMonth() \2 1, 1)", text)
    if not n:
        return []
    with open(path, "wb") as f:
        f.write(text.encode("utf-8"))
    return [f"달 이동 {n}곳을 1일 기준으로(31일에 한 달을 건너뜀)"]

def auto_fix(path, out, task=""):
    """검증 출력에 나온 기계적 실패를 path(HTML)에서 직접 고침 → 고친 내용 목록(없으면 []).
    없는 로컬 이미지·CSS url()·스타일시트·스크립트 참조 제거, <!DOCTYPE html>·lang·<title>·viewport 넣기"""
    raw = read_bytes(path)
    if raw is None:
        return []
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return []
    orig, fixes, base = text, [], os.path.dirname(os.path.abspath(path))
    if "깨진 이미지" in out or "ERR_FILE_NOT_FOUND" in out:
        gone = []
        # 검증이 '깨진 이미지'로 꼭 집어 말한 주소는 외부 주소여도 지움 (외부 이미지는 규칙상 금지이고, 검증 중엔 못 불러옴)
        named = set()
        for m in re.finditer(r"깨진 이미지\(불러오지 못함\)[^:]*:\s*(.+)", out):
            named.update(re.sub(r"\s*외 \d+개$", "", x).strip() for x in re.split(r",\s*", m.group(1)) if x.strip())
        def drop_tag(m, attr):
            a = re.search(attr + r"\s*=\s*([\"'])(.*?)\1", m.group(0), re.I | re.S)
            if a and (_missing_local(a.group(2), base) or (attr == r"\bsrc" and m.group(0).lower().startswith("<img") and a.group(2).strip() in named)):
                gone.append(a.group(2))
                return ""
            return m.group(0)
        text = re.sub(r"<img\b[^>]*>", lambda m: drop_tag(m, r"\bsrc"), text, flags=re.I)
        text = re.sub(r"<source\b[^>]*>", lambda m: drop_tag(m, r"\bsrcset"), text, flags=re.I)
        text = re.sub(r"<link\b[^>]*>", lambda m: drop_tag(m, r"\bhref"), text, flags=re.I)
        text = re.sub(r"<script\b[^>]*\bsrc\s*=[^>]*>\s*</script>", lambda m: drop_tag(m, r"\bsrc"), text, flags=re.I)
        def drop_url(m):
            if _missing_local(m.group(2), base):
                gone.append(m.group(2))
                return "none"
            return m.group(0)
        text = re.sub(r"url\(\s*([\"']?)([^\"')]+)\1\s*\)", drop_url, text)
        if gone:
            names = sorted(set(gone))
            fixes.append(f"없는 파일 참조 {len(gone)}곳 제거({', '.join(names[:4])}{' …' if len(names) > 4 else ''})")
    if "OVERFLOW" in out or "가로로 넘침" in out:
        # 12-28 회귀 시험: 구구단 9칸 표가 768px 에서 넘쳐 7b 가 4번 연속 못 고침 → 표는 가로 스크롤 상자로 감싸고,
        # 400px 이상 고정 너비는 'width:100% + 같은 max-width' 로 (min-·max-width 는 건드리지 않음)
        n_tab = 0
        def wrap_table(m):
            nonlocal n_tab
            n_tab += 1
            return f'<div style="overflow-x:auto;max-width:100%">{m.group(0)}</div>'
        if "nch-scroll" not in text:
            text2 = re.sub(r"<table\b.*?</table>", wrap_table, text, flags=re.I | re.S)
            if n_tab:
                text = text2.replace('<div style="overflow-x:auto;max-width:100%">', '<div class="nch-scroll" style="overflow-x:auto;max-width:100%">')
                fixes.append(f"넘치는 표 {n_tab}개를 가로 스크롤 상자로 감쌈")
        n_w = 0
        def fix_width(m):
            nonlocal n_w
            if int(m.group(2)) < 400:
                return m.group(0)
            n_w += 1
            return f"{m.group(1)}width:100%;max-width:{m.group(2)}px"
        text = re.sub(r"((?<![-\w])\s*)width\s*:\s*(\d{3,4})px", fix_width, text)
        if n_w:
            fixes.append(f"고정 너비 {n_w}곳을 width:100%·max-width 로")
        # 2027-01-01: 달력 7칸이 390px 에서 넘쳐 12b 가 2번(6분) 못 고침 — 1fr 은 내용보다 좁아지지 않음
        text, n_g = re.subn(r"repeat\(\s*(\d+)\s*,\s*1fr\s*\)", r"repeat(\1, minmax(0, 1fr))", text)
        if n_g:
            fixes.append(f"격자 {n_g}곳의 칸 폭을 minmax(0, 1fr) 로")
    if "Assignment to constant variable" in out:
        n_c = 0
        def unconst(m):
            nonlocal n_c
            body = m.group(2)
            def one(c):
                nonlocal n_c
                v = re.escape(c.group(1))
                rest = body[:c.start()] + " " + body[c.end():]
                if not re.search(rf"(?<![\w$.])(?:{v}\s*(?:=(?![=>])|[-+*/%]=|\+\+|--)|(?:\+\+|--){v}(?![\w$]))", rest):
                    return c.group(0)
                n_c += 1
                return "let" + c.group(0)[5:]
            return m.group(1) + re.sub(r"\bconst\s+([A-Za-z_$][\w$]*)\s*=(?!=)", one, body) + m.group(3)
        text = re.sub(r"(?is)(<script\b(?![^>]*\bsrc\s*=)[^>]*>)(.*?)(</script>)", unconst, text)
        if n_c:
            fixes.append(f"값을 바꾸는 const {n_c}개를 let 으로")
    if "휴대폰 폭으로 좁음" in out:
        # 2027-01-01: '390px 에서 넘치지 않게' 를 max-width:390px 로 쓴 일 — 바깥 영역의 좁은 max-width 만 960px 로
        n_max = 0
        def widen(m):
            nonlocal n_max
            def one(x):
                nonlocal n_max
                if not 300 <= int(x.group(2)) <= 480:
                    return x.group(0)
                n_max += 1
                return f"{x.group(1)}960px"
            return m.group(1) + re.sub(r"((?<![-\w])(?:max-)?width\s*:\s*)(\d{3})px", lambda x: one(x) if x.group(1).startswith("max") else x.group(0), m.group(2)) + "}"
        css_rx = r"((?:^|[};>\s])(?:html|body|main|\.(?:container|wrapper|wrap|content|page|app)|#(?:app|root|container|wrapper|main|content))(?:\s*,[^{}]*)?\s*\{)([^{}]*)\}"
        text = re.sub(r"(?is)(<style\b[^>]*>)(.*?)(</style>)",
                      lambda m: m.group(1) + re.sub(css_rx, widen, m.group(2), flags=re.I) + m.group(3), text)
        if n_max:
            fixes.append(f"휴대폰 폭으로 묶인 본문 {n_max}곳을 max-width 960px 로")
    if "DOCTYPE html> 이 없음" in out and not text.lstrip().lower().startswith("<!doctype"):
        text = "<!DOCTYPE html>\n" + text.lstrip("\ufeff")
        fixes.append("<!DOCTYPE html> 넣음")
    if "lang 이 없음" in out and re.search(r"<html(?![^>]*\blang\s*=)", text, re.I):
        text = re.sub(r"<html(?![^>]*\blang\s*=)", '<html lang="ko"', text, count=1, flags=re.I)
        fixes.append('lang="ko" 넣음')
    def into_head(tag):
        nonlocal text
        if re.search(r"<head\b[^>]*>", text, re.I):
            text = re.sub(r"(<head\b[^>]*>)", lambda m: m.group(1) + "\n" + tag, text, count=1, flags=re.I)
        elif re.search(r"<html\b[^>]*>", text, re.I):
            text = re.sub(r"(<html\b[^>]*>)", lambda m: m.group(1) + "\n<head>\n" + tag + "\n</head>", text, count=1, flags=re.I)
        else:
            return False
        return True
    if "<title> 이 없거나" in out:
        h1 = re.search(r"<h1\b[^>]*>(.*?)</h1>", text, re.I | re.S)
        name = re.sub(r"<[^>]+>", "", h1.group(1)).strip() if h1 else ""
        name = re.sub(r"\s+", " ", htmllib.unescape(name or task.strip().splitlines()[0] if task.strip() else name))[:60] or "페이지"
        esc = htmllib.escape(name, quote=False)
        if re.search(r"<title\b[^>]*>\s*</title>", text, re.I):
            text = re.sub(r"(<title\b[^>]*>)\s*(</title>)", lambda m: m.group(1) + esc + m.group(2), text, count=1, flags=re.I)
            fixes.append(f"<title> 채움({name})")
        elif into_head(f"<title>{esc}</title>"):
            fixes.append(f"<title> 넣음({name})")
    if "viewport 설정이 없음" in out and not re.search(r"<meta[^>]+name\s*=\s*[\"']viewport", text, re.I):
        if into_head('<meta name="viewport" content="width=device-width, initial-scale=1">'):
            fixes.append("viewport 넣음")
    if text != orig and fixes:
        with open(path, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        return fixes
    return []

def model_cap(model, max_iters, last):
    """12-27 A3: 모델 크기별 최대 시도 — 5B 미만 2회, 10B 미만 3회(마지막 모델은 넘길 곳이 없으니 그대로).
    커피숍 실행에서 3b 가 4번 모두 같은 이유로 실패해 6분 43초를 썼음. HARNESS_MODEL_CAPS=off 로 끔"""
    if last or os.environ.get("HARNESS_MODEL_CAPS", "").lower() in ("off", "0", "false"):
        return max_iters
    m = re.search(r"[:\-_/](\d+(?:\.\d+)?)b(?:\b|-)", model.lower())
    if not m:
        return max_iters
    size = float(m.group(1))
    cap = 2 if size < 5 else 3 if size < 10 else max_iters
    return max(1, min(max_iters, cap))

def fail_reasons(out):
    """12-27 C1: 실패 이유 요약(최대 3개) — 단계 목록 FAIL 줄에 '품질 100점' 대신 보여 줌"""
    out_l, seen = [], set()
    def add(x):
        x = x.strip().rstrip(".")
        if x and x not in seen:
            seen.add(x)
            out_l.append(x[:48])
    for l in out.splitlines():
        t = l.strip()
        m = re.match(r"viewport (\d+): scrollWidth=\d+ \*\*\* OVERFLOW", t)
        if m:
            add(f"{m.group(1)}px 가로 넘침")
            continue
        if t.startswith("- "):
            t = t[2:].strip()
            if t.startswith("console:"):
                add("콘솔 오류" + (" (없는 파일)" if "ERR_FILE_NOT_FOUND" in t else ""))
            elif t.startswith("JS:"):
                add("스크립트 오류: " + t[3:].split(" — ")[0].strip()[:30])
            else:
                t = re.sub(r"^품질:\s*", "", t)
                add(re.split(r" — |\(불러오지|: ", t)[0])
        elif re.match(r"^\d+\) ", t):
            add(re.split(r" — ", re.sub(r"^\d+\)\s*", "", t))[0])   # 12-27 내용 검사(content_gate)의 번호 붙은 항목
        elif t.startswith("Error: 요청한 내용이"):
            continue
        elif t.startswith("Error: 명세에 있는데"):
            add("명세 문구 빠짐")
        elif t.startswith("Error:"):
            add(t[6:].strip().split(" — ")[0][:40])
        elif re.search(r"\.java:\d+: error:", t):
            add("컴파일 오류")
        elif t.startswith("✘"):
            add("테스트 실패")
    return out_l[:3]

def fail_signature(out):
    """12-27 A2: 실패 내용의 지문 — 오류 줄만 모아(숫자·수치 제외) 같은 실패가 되풀이되는지 봄"""
    lines = []
    for l in out.splitlines():
        l = l.strip()
        if l.startswith(("- ", "Error", "✘", "error")) or "품질:" in l or re.match(r"\d+\) ", l):
            lines.append(re.sub(r"\d+(\.\d+)?", "#", l)[:200])
    return tuple(sorted(set(lines)))

def hot_settings():
    """12-27 A2: 같은 답이 되풀이될 때 한 번 쓸 '더 높은 temperature' 설정 파일 (aider 기본은 0 이라 같은 지시에 같은 답)"""
    t = Ctx.temperature or 0.0
    hot = 0.7 if t < 0.7 else min(round(t + 0.3, 2), 1.2)
    p = os.path.join(Ctx.snapdir, "aider-settings-hot.yml")
    if not os.path.exists(p):
        with open(p, "w", encoding="utf-8") as sf:
            sf.write(f"- name: aider/extra_params\n  extra_params:\n    temperature: {hot}\n")
    return p

def token_cap(small, mode, edit):
    """모델 1회 답 길이 상한 — 작은 모델 2,200(12-28). 2027-01-01 나머지 모델도: 상한이 없어 7b 가 10분 넘게 끝없이 쓴 일.
    정상 답(영어 문법+퀴즈 페이지 약 2,500토큰)은 안 잘리게 6,000. 파일을 여러 개 쓰거나 시각화면 12,000,
    이어서 수정은 파일 전체를 다시 쓰므로 지금 파일 크기만큼 더(바이트/2 — 실제 토큰 수보다 넉넉히)"""
    if mode not in ("html", "viz"):
        return None
    if small:
        return 2200
    cap = 12000 if mode == "viz" or Ctx.html_multi else 6000
    size = len((edit or {}).get("original") or b"")
    return max(cap, size // 2 + 3000)

def call_settings(hot=False, model=""):
    """aider 모델 설정 파일 — temperature(사용자 값·A2 hot)와 12-28 작은 모델 답 길이 상한(max_tokens), 생각 모드 끄기(no_think)를 함께.
    모두 없으면 None(aider 기본). 같은 조합은 파일 하나를 다시 씀"""
    t = Ctx.temperature
    if hot:
        t0 = Ctx.temperature or 0.0
        t = 0.7 if t0 < 0.7 else min(round(t0 + 0.3, 2), 1.2)
    cap = Ctx.call_max_tokens
    nt = no_think(model)
    if t is None and not cap and not nt:
        return None
    p = os.path.join(Ctx.snapdir, f"aider-settings{'-hot' if hot else ''}{f'-max{cap}' if cap else ''}{'' if nt else '-remote'}.yml")
    if not os.path.exists(p):
        lines = ["- name: aider/extra_params", "  extra_params:"]
        if t is not None:
            lines.append(f"    temperature: {t}")
        if cap:
            lines.append(f"    max_tokens: {cap}")   # litellm → Ollama num_predict
        lines += nt
        with open(p, "w", encoding="utf-8") as sf:
            sf.write("\n".join(lines) + "\n")
    return p

def try_with_model(model, rung, target, task, mode, max_iters, dry=False, edit=None, last_rung=True):
    """edit: 수정 모드면 {"original": 시작 파일 바이트, "context": 이전 지시 이력}"""
    if edit is not None:
        if rung > 1 and edit["original"] is not None and not dry:
            with open(target, "wb") as f:      # 앞 모델이 망가뜨린 파일 말고 시작 파일에서 다시
                f.write(edit["original"])
            emit("gen", f"{model} 로 수정 시작 (시작 파일로 되돌림)", model=model, rung=rung, edit=True)
        else:
            emit("gen", f"{model} 로 수정 시작", model=model, rung=rung, edit=True)
        first = edit_prompt(target, task, edit["context"], edit.get("design", ""))
    else:
        emit("gen", f"{model} 로 생성 시작", model=model, rung=rung)
        first = f"{task}{java_rules(target) if mode == 'java' else spa_rules(Ctx.spa_fw, target) + spa_test_note(target) if mode == 'spa' else site_rules(target) + spa_test_note(target) if mode in ('html', 'viz') else ''}{assets_rules()}{quality_rules(mode)}\n\n(결과는 {target} 파일 하나에만 작성하고, 다른 파일은 만들지 마.)"
    stray = run_aider(model, target, first, dry)
    prev_bytes = None
    prev_sig = None      # 12-27 A2: 지난 시도의 실패 지문
    hot_used = False     # 12-27 A2: temperature 올려 다시 시도를 이미 썼는지
    Ctx.early = None
    for i in range(1, max_iters + 1):
        Ctx.final_try = last_rung and i == max_iters
        snapshot(target, rung, i, dry)
        cur_bytes = None if dry else read_bytes(target)
        # 고쳐 달라고 했는데 파일이 한 글자도 안 바뀜 — 작은 모델이 빈 diff 를 내고 aider 는 "적용함"이라 함(12-26 실모델 3b, 3번 연속)
        stuck = i > 1 and cur_bytes is not None and cur_bytes == prev_bytes
        prev_bytes = cur_bytes
        unchanged = (edit is not None and not dry and edit["original"] is not None
                     and read_bytes(target) == edit["original"])
        if unchanged:
            passed, out = False, ("Error: 수정 요청이 반영되지 않음 — 파일이 시작 파일과 완전히 같음.\n"
                                  f"아래 요청을 {target} 에 실제로 반영해:\n{task}\nVERIFY_RESULT FAIL")
        else:
            pre = fix_month_skip(target, Ctx.user_task or task) if mode == "html" and not dry else []
            if pre:
                emit("autofix", "🔧 모델 없이 고침: " + " · ".join(pre), rung=rung, iter=i, fixes=pre)
                snapshot(target, rung, i, dry)
                prev_bytes = read_bytes(target)
            passed, out = verify(target, mode, dry, rung, i)
        autofixed = []
        if not passed and not unchanged and not dry and mode in ("html", "viz"):
            # 12-27 A1: 기계적으로 고칠 수 있는 것은 모델 없이 고치고 바로 다시 검증 (다른 페이지도 — 여러 페이지 사이트)
            pages = [target] + ([f for f in extra_files() if f.endswith(".html")] if mode == "html" and Ctx.html_multi else [])
            for pg in pages:
                for fx in auto_fix(pg, out, Ctx.user_task or task):
                    autofixed.append(fx if pg == target else f"{os.path.basename(pg)}: {fx}")
            if autofixed:
                emit("autofix", "🔧 모델 없이 고침: " + " · ".join(autofixed), rung=rung, iter=i, fixes=autofixed)
                snapshot(target, rung, i, dry)
                prev_bytes = read_bytes(target)   # 다음 시도의 '안 바뀜' 판정은 고친 파일 기준
                passed, out = verify(target, mode, dry, rung, i)
        last = out.strip().splitlines()[-3:] if out.strip() else []
        tm = re.search(r"^TESTS (\d+)/(\d+)$", out, re.M)   # java 모드 JUnit 결과 (웹 단계 목록에 표시)
        extra = {"tests": {"passed": int(tm.group(1)), "total": int(tm.group(2))}} if tm else {}
        qi = quality_info(out)
        if qi:
            extra["quality"] = qi
        if Ctx.last_spec:
            extra["spec"] = Ctx.last_spec
        if not passed:
            rs = fail_reasons(out)
            if rs:
                extra["reasons"] = rs
        emit("verify", f"{i}/{max_iters} → {'PASS' if passed else 'FAIL'} | " + " ".join(last),
             model=model, rung=rung, iter=i, max=max_iters, passed=passed, output=tail(out, 3000),
             **({"unchanged": True} if unchanged else {}), **({"autofixed": autofixed} if autofixed else {}), **extra)
        if passed:
            return True
        if i == max_iters:
            break      # 마지막 검증 실패 후엔 수정 호출을 하지 않고 다음 모델로
        # 12-27 A2: 결과 파일이 그대로이거나 실패 내용이 지난번과 똑같음 — temperature 0 이라 같은 지시엔 같은 답이 나옴
        # (커피숍 실행: 2~4회차가 글자 하나 다르지 않게 같았음). 첫 번째엔 temperature 를 올려 다시, 두 번째엔 다음 모델로
        sig = fail_signature(out)
        repeat = (stuck or unchanged or (prev_sig is not None and sig == prev_sig)) and not dry
        prev_sig = sig
        hot = False
        if repeat:
            if not hot_used:
                hot_used = hot = True
                emit("repeat", f"같은 실패가 되풀이됨 — 이번 수정은 temperature 를 올려 다른 답을 받아 봄", rung=rung, iter=i, action="hot")
            elif not last_rung:
                Ctx.early = f"같은 실패가 되풀이돼 남은 {max_iters - i}번은 쓰지 않음"
                emit("repeat", f"temperature 를 올려도 같은 실패 — 남은 {max_iters - i}번은 쓰지 않고 다음 모델로", rung=rung, iter=i, action="next", skipped=max_iters - i)
                return False
            else:
                hot = True   # 마지막 모델이면 넘길 곳이 없으니 높인 temperature 로 계속
        note = (f"\n주의: 지난번에 {', '.join(stray)} 을(를) 새로 만들었지만 검증 대상은 {target} 뿐이라 "
                f"반영되지 않았고 삭제됐어. 반드시 {target} 안에서 고쳐.\n") if stray else ""
        if stuck:
            emit("raw", f"수정 요청 뒤에도 {target} 이 바뀌지 않음 — 파일 전체를 다시 쓰라고 지시", rung=rung, iter=i)
            note += (f"\n주의: 지난번 답이 {target} 을 하나도 바꾸지 못했어(빈 코드 블록·설명만). "
                     f"이번엔 고친 {target} 의 전체 내용을 처음부터 끝까지 빠짐없이 코드 블록 하나로 다시 써.\n")
        empty = not dry and not (cur_bytes or b"").strip()
        if empty and Ctx.last_timeout and not last_rung:
            # 12-27 F4: 시간 초과로 아무것도 못 씀 — Ollama 로그상 3b 가 9분 30초 동안 2960토큰을 끝없이 쓰다 잘림(temperature 0 이라
            # 같은 지시면 또 그럴 가능성이 큼) → 같은 모델로 10분을 더 쓰지 않고 다음 모델로
            Ctx.early = "시간 초과로 아무것도 못 써서 남은 시도는 쓰지 않음"
            emit("repeat", f"{model} 이 시간 초과로 아무것도 못 씀 — 같은 모델로 다시 하지 않고 다음 모델로", rung=rung, iter=i, action="timeout")
            return False
        if empty:
            # 12-27 F1: 지난 호출이 아무것도 못 씀(시간 초과·빈 답) — '오류를 고쳐 줘'만 보내면 작업 지시가 없어 엉뚱한 페이지를 만듦
            # ('인덱스 페이지' 사례) → 처음 지시를 그대로 다시 보냄
            emit("raw", f"{target} 이 비어 있음(지난 호출이 아무것도 못 씀) — 처음 지시를 다시 보냄", rung=rung, iter=i)
            fix_msg = f"지난번엔 {target} 에 아무것도 쓰지 못했어. 아래 지시대로 {target} 전체를 처음부터 써. 같은 내용을 되풀이하지 말고 페이지 하나만 짧고 완결되게.\n\n{first}"
            hot_used = True   # 마지막 모델의 시간 초과·빈 답이면 같은 답이 또 나오지 않게 temperature 를 올림
            stray = run_aider(model, target, fix_msg, dry, hot=True)
            continue
        elif unchanged:
            fix_msg = (f"{target} 파일이 하나도 바뀌지 않았어. 기존 내용은 유지하면서 아래 요청을 실제로 반영해. "
                       f"다른 파일은 만들지 마.{note}\n\n[수정 요청]\n{task}")
        elif Ctx.last_spec and Ctx.last_spec["missing"]:
            # 명세에서 빠진 것은 '오류 고치기'가 아니라 '추가' 지시로 — "오류를 고쳐줘·구조 유지"로 보내면 작은 모델은
            # 쉬운 경고(aria-label 등)만 고치고 빠진 기능은 건너뜀(12-26 실모델 3b·7b 각 2~3회)
            miss = Ctx.last_spec["missing"]
            items = "\n".join(f'{n}. "{m}" — 명세: {Ctx.plan_where.get(m, "")}' for n, m in enumerate(miss[:15], 1))
            other = re.sub(r"(?s)^Error: 명세에 있는데.*?(?=\nviewport |\n\[|\Z)", "", out).strip()
            fix_msg = (f"{target} 에 명세의 아래 {len(miss)}가지가 빠졌어. 지금 있는 기능·문구는 그대로 두고 이것들을 추가해서, "
                       f"{target} 전체 내용을 처음부터 끝까지 다시 써. 따옴표 안 문구는 화면에 보이는 글자로 글자 그대로 넣고"
                       f"(버튼이면 <button>, 영역·목록 이름이면 <h2>, 안내면 <p>), 기능은 실제로 동작하게 구현해. 다른 파일은 만들지 마.{note}\n\n"
                       f"[추가할 것]\n{items}\n\n[참고 — 다른 검사 결과]\n{tail(other, 1500)}")
        else:
            keep = " 기존 기능과 이번 수정 요청 내용은 유지해." if edit is not None else ""
            # 12-27 F3: 고치는 지시에도 원래 요청을 짧게 다시 붙임 — 오류만 보고 요청과 상관없는 페이지로 바꾸지 않게
            ask = (Ctx.user_task or "").strip()
            remind = f"\n\n[원래 요청 — 이 내용은 그대로 유지] {ask[:300]}" if ask else ""
            fix_msg = (f"{target} 파일 안에서 아래 검증 결과의 오류를 고쳐줘. 다른 파일은 만들지 마. "
                       f"구조는 유지하고, 불필요한 중첩/반복 금지.{keep}{note}\n{tail(out, 3000)}{remind}")
        stray = run_aider(model, target, fix_msg, dry, hot=hot)
    return False

# ── 메인: 라우팅 → 사다리 에스컬레이션 ─────────────────────────────────────
def main():
    global AIDER_TIMEOUT, VISION_TIMEOUT
    ap = argparse.ArgumentParser(description="로컬 LLM 실전 코딩 하네스")
    ap.add_argument("--task", help="생성 지시 (필수, --install-junit 일 때만 생략)")
    ap.add_argument("--target", help="대상 파일, 작업 폴더 기준 (예: index.html, src/App.vue)")
    ap.add_argument("--image", help="참고할 UI 스크린샷 (있으면 비전 모델로 명세화)")
    ap.add_argument("--mode", choices=["html", "viz", "spa", "java"], default="html")
    ap.add_argument("--spa-framework", choices=list(SPA_FRAMEWORKS), default="react", help="SPA 모드 프레임워크 (react·vue·next)")
    ap.add_argument("--no-quality", action="store_true", help="HTML 품질 검사(문법·접근성·명세 문구 대조, 12-26) 끔")
    ap.add_argument("--multi-page", action="store_true", help="html 모드: 여러 페이지 사이트 (index.html + 다른 .html·.css·.js, 링크 검사)")
    ap.add_argument("--spa-multi", action="store_true", help="SPA: 컴포넌트 파일 나누기 허용 (src/·app/·components/ 아래 .jsx·.js·.vue·.css)")
    ap.add_argument("--install-spa", help="SPA 템플릿 의존성 설치: react,vue,next 중 쉼표로 (그것만 하고 끝)")
    ap.add_argument("--spa-status", action="store_true", help="SPA 템플릿 설치 상태를 JSON 한 줄로 출력하고 끝")
    ap.add_argument("--test-file", help="java 모드: JUnit 5 테스트(<클래스>Test.java) — 모두 통과해야 성공, 모델에게는 읽기 전용")
    ap.add_argument("--java-sandbox-status", action="store_true", help="java 실행 격리 상태를 JSON 한 줄로 출력하고 끝")
    ap.add_argument("--prepare-java-sandbox", action="store_true", help="컨테이너 격리용 Java 이미지를 받음 (그것만 하고 끝)")
    ap.add_argument("--find-junit", action="store_true", help="JUnit 콘솔 실행 jar 위치를 JSON 한 줄로 출력하고 끝")
    ap.add_argument("--install-junit", action="store_true", help="JUnit 콘솔 실행 jar 를 Maven Central 에서 받아 tools/ 에 둠 (그것만 하고 끝)")
    ap.add_argument("--temperature", type=float, help="aider 모델 요청 temperature (0~2, 기본: aider 기본값 0)")
    ap.add_argument("--workdir", help="작업 폴더 (aider·검증이 여기서 실행됨). 기본: 현재 폴더")
    ap.add_argument("--snapdir", help="로그·스냅샷·스크린샷 저장 폴더. 기본: 작업 폴더")
    ap.add_argument("--ladder", help="코더 모델 사다리, 쉼표 구분 (예: ollama/qwen2.5-coder:7b,ollama/qwen2.5-coder:14b)")
    ap.add_argument("--max-iters", type=int, default=MAX_ITERS, help=f"모델당 검증 횟수 (기본 {MAX_ITERS})")
    ap.add_argument("--aider-timeout", type=int, help=f"aider 1회 호출 제한 시간(초), 기본 {AIDER_TIMEOUT}")
    ap.add_argument("--vision-timeout", type=int, help=f"비전 모델 1회 호출 제한 시간(초), 기본 {VISION_TIMEOUT}")
    ap.add_argument("--edit-format", choices=["whole", "diff", "udiff"], help="aider 편집 형식 (작은 모델은 whole 권장)")
    ap.add_argument("--image-purpose", choices=["recreate", "design"], default="recreate",
                    help="참고 이미지 용도: recreate=화면 재현 명세(기본), design=디자인 값만(색·글꼴·크기·간격)")
    ap.add_argument("--plan-file", help="계획 단계(12-26): 사람이 확인한 명세(텍스트) — 생성 지시 뒤에 붙임 (이어서 수정에는 안 씀)")
    ap.add_argument("--design-file", help="미리 뽑아 둔 디자인 값(텍스트) — 있으면 비전 모델을 부르지 않고 이 값을 씀")
    ap.add_argument("--edit", action="store_true", help="수정 모드: 작업 폴더의 기존 대상 파일에서 요청한 부분만 고침")
    ap.add_argument("--assets-file", help="12-27 D2: 결과에 넣을 이미지 목록(JSON [{name, role, width, height}]) — 작업 폴더 assets/ 에 이미 있음")
    ap.add_argument("--redesign", action="store_true", help="12-27 E4: --edit 와 함께 — 전체 분위기 바꾸기(디자인·내용을 새로 써도 됨, 페이지 목적만 유지, --plan-file 도 씀)")
    ap.add_argument("--context-file", help="수정 모드에서 함께 넘길 이전 지시 이력 (UTF-8 텍스트)")
    ap.add_argument("--json", action="store_true", help="표준출력을 JSON 이벤트 한 줄씩으로 (웹 UI용)")
    ap.add_argument("--dry-run", action="store_true", help="실제 실행 없이 명령만 출력")
    a = ap.parse_args()
    if a.spa_status:
        print(json.dumps(spa_status(), ensure_ascii=False))
        return 0
    if a.install_spa:
        fws = [x.strip() for x in a.install_spa.split(",") if x.strip() in SPA_FRAMEWORKS]
        return install_spa(fws or list(SPA_FRAMEWORKS))
    if a.java_sandbox_status:
        print(json.dumps(java_sandbox_status(), ensure_ascii=False))
        return 0
    if a.prepare_java_sandbox:
        return prepare_java_sandbox()
    if a.find_junit:
        j = find_junit()
        print(json.dumps({"ok": bool(j), "path": j}, ensure_ascii=False))
        return 0 if j else 1
    if a.install_junit:
        return install_junit()
    if not a.task or not a.target:
        ap.error("--task 와 --target 은 필수입니다")
    test_src = None
    if a.test_file:
        try:
            with open(a.test_file, encoding="utf-8") as tf:
                test_src = tf.read()
        except OSError as e:
            print(f"테스트 파일을 읽을 수 없음: {e}", file=sys.stderr)
            return 2

    image = os.path.abspath(a.image) if a.image else None   # chdir 전에 절대경로로
    if a.design_file:
        a.design_file = os.path.abspath(a.design_file)
    context = ""
    if a.context_file:
        try:
            with open(a.context_file, encoding="utf-8") as cf:
                context = cf.read()[:4000]
        except OSError:
            context = ""
    if a.workdir:
        os.chdir(a.workdir)
    Ctx.json_mode = a.json
    Ctx.edit_format = a.edit_format
    if a.aider_timeout:
        AIDER_TIMEOUT = max(30, min(a.aider_timeout, 7200))
    if a.vision_timeout:
        VISION_TIMEOUT = max(60, min(a.vision_timeout, 7200))
    Ctx.snapdir = os.path.abspath(a.snapdir) if a.snapdir else os.getcwd()
    os.makedirs(Ctx.snapdir, exist_ok=True)
    temperature = None
    if a.temperature is not None:
        temperature = round(max(0.0, min(a.temperature, 2.0)), 2)
        Ctx.temperature = temperature
        # aider/extra_params 는 aider 가 모든 모델 요청에 덧붙이는 특별 항목 (temperature 기본 0 을 덮어씀)
        Ctx.settings_file = os.path.join(Ctx.snapdir, "aider-settings.yml")
        with open(Ctx.settings_file, "w", encoding="utf-8") as sf:
            sf.write(f"- name: aider/extra_params\n  extra_params:\n    temperature: {temperature}\n")
    if a.mode == "java" and not a.target.endswith(".java"):
        emit("error", f"java 모드의 대상 파일은 .java 여야 함: {a.target}", fatal=True)
        return 2
    Ctx.mode = a.mode
    Ctx.target = a.target
    Ctx.quality = not a.no_quality
    Ctx.redesign = bool(a.edit and a.redesign)
    if a.assets_file:
        try:
            with open(a.assets_file, encoding="utf-8") as af:
                Ctx.assets = [x for x in json.load(af) if isinstance(x, dict) and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,40}\.(png|jpg|webp)", str(x.get("name", "")))][:5]
        except (OSError, ValueError) as e:
            emit("error", f"결과용 이미지 목록을 읽을 수 없음: {e}", fatal=True)
            return 2
        if Ctx.assets:
            emit("assets", f"결과에 넣을 이미지 {len(Ctx.assets)}장: " + ", ".join(f"{x['name']}({x.get('role', '사진')})" for x in Ctx.assets),
                 files=[x["name"] for x in Ctx.assets])
    if a.multi_page:
        if a.mode != "html":
            emit("error", "--multi-page 는 html 모드에서만 씀", fatal=True)
            return 2
        Ctx.html_multi = True
    if a.mode == "spa":
        Ctx.spa_fw = a.spa_framework
        Ctx.spa_multi = a.spa_multi
        want = SPA_TARGET[Ctx.spa_fw]
        if os.path.normpath(a.target) != os.path.normpath(want):
            emit("error", f"SPA({Ctx.spa_fw}) 모드의 대상 파일은 {want} 여야 함: {a.target}", fatal=True)
            return 2
        # 대상 파일이 없으면(새로 만들 때) 템플릿 기본 파일로 시작 — 모델이 빈 파일 대신 구조를 보고 고치게
        if not os.path.exists(a.target):
            os.makedirs(os.path.dirname(a.target) or ".", exist_ok=True)
            shutil.copyfile(os.path.join(SPA_TEMPLATES, Ctx.spa_fw, *want.split("/")), a.target)
        ctx_dir = os.path.join(Ctx.snapdir, "spa-context")
        os.makedirs(ctx_dir, exist_ok=True)
        for rel in SPA_CONTEXT[Ctx.spa_fw]:
            dst = os.path.join(ctx_dir, os.path.basename(rel))
            shutil.copyfile(os.path.join(SPA_TEMPLATES, Ctx.spa_fw, *rel.split("/")), dst)
            Ctx.read_files.append(dst)
        if not a.dry_run and not spa_installed(Ctx.spa_fw):
            emit("error", f"SPA({Ctx.spa_fw}) 의존성이 설치되지 않음 — 환경설정 → 실행 환경 \"SPA 템플릿\"에서 설치 또는 python harness.py --install-spa {Ctx.spa_fw}", fatal=True)
            emit("done", "⚠️ SPA 의존성 없음", ok=False)
            return 2
        if Ctx.spa_fw == "next" and not a.dry_run:
            kind, _rt, why = resolve_build_sandbox()
            if kind == "none":
                emit("error", f"🚨 Next.js 빌드 격리 수단이 없어 실행하지 않음 — {why}. Docker·Podman 을 설치·실행하세요. 믿을 수 있는 작업만 돌린다면 "
                              "전체 관리자가 환경설정 → 실행 환경 → \"코드 실행 격리\"에서 \"격리 없이 실행\"을 고를 수 있음", fatal=True, sandbox="none")
                emit("done", "⚠️ 빌드 격리 수단 없음", ok=False)
                return 2
    if a.mode == "java" and not a.dry_run:
        # 격리 수단이 없으면 모델을 부르기 전에 바로 거부 (12-26) — 코드를 다 만들고 나서야 실패하지 않게
        kind, _rt, why = resolve_java_sandbox()
        if kind == "none":
            emit("error", f"🚨 java 실행 격리 수단이 없어 실행하지 않음 — {why}. Docker·Podman 을 설치·실행하거나 JDK 23 이하를 쓰세요. "
                          "믿을 수 있는 작업만 돌린다면 전체 관리자가 환경설정 → 실행 환경 → \"코드 실행 격리\"에서 \"격리 없이 실행\"을 고를 수 있음",
                 fatal=True, sandbox="none")
            emit("done", "⚠️ java 실행 격리 수단 없음", ok=False)
            return 2
    if test_src is not None:
        tdir = os.path.join(Ctx.snapdir, "test")
        os.makedirs(tdir, exist_ok=True)
        if a.mode == "java":
            cls = os.path.splitext(os.path.basename(a.target))[0]
            if not re.search(r"\bclass\s+" + re.escape(cls + "Test") + r"\b", test_src) or "@Test" not in test_src:
                emit("error", f"테스트 파일에 class {cls}Test 와 @Test 가 있어야 함", fatal=True)
                return 2
            name, count, label = f"{cls}Test.java", test_src.count("@Test"), "JUnit 테스트"
        elif a.mode in ("spa", "html", "viz"):
            # SPA 2단계(12-26) · 웹 페이지·시각화도 같은 형식(12-26): Playwright 동작 테스트 — test('이름', async ({ page, assert }) => …) 형식, spa-test.js 가 실행
            count = len(re.findall(r"(?m)^\s*test\s*\(", test_src))
            if not count:
                emit("error", "동작 테스트 파일에 test('이름', async ({ page, assert }) => { … }) 가 있어야 함", fatal=True)
                return 2
            name, label = "app.test.js", "동작 테스트(Playwright)"
        else:
            emit("error", "--test-file 은 java·spa·html·viz 모드에서만 씀", fatal=True)
            return 2
        Ctx.test_file = os.path.join(tdir, name)
        if os.path.abspath(a.test_file) != os.path.abspath(Ctx.test_file):
            with open(Ctx.test_file, "w", encoding="utf-8") as tf:
                tf.write(test_src)
        emit("test", f"{label} {name} ({count}개) — 모두 통과해야 성공", file=f"test/{name}", count=count, kind="junit" if a.mode == "java" else "spa")

    # 가드레일: 대상 파일은 작업 폴더 안이어야 함
    target_abs = os.path.abspath(a.target)
    if os.path.commonpath([target_abs, os.getcwd()]) != os.getcwd():
        emit("error", f"대상 파일이 작업 폴더 밖: {a.target}", fatal=True)
        return 2
    ladder = [m.strip() for m in a.ladder.split(",") if m.strip()] if a.ladder else (configured_ladder() or default_ladder(a.mode))
    cloud = [m for m in ladder if is_cloud_model(m)]
    if cloud:
        emit("error", f"클라우드 모델은 쓸 수 없음(지시와 소스가 외부 서버로 나감): {', '.join(cloud)} — 모델 순서에서 빼세요", fatal=True)
        return 2
    max_iters = max(1, min(a.max_iters, 10))
    edit = None
    if a.edit:
        original = read_bytes(a.target)
        if original is None and not a.dry_run:
            emit("error", f"수정 모드인데 작업 폴더에 대상 파일이 없음: {a.target}", fatal=True)
            return 2
        edit = {"original": original, "context": context, "design": ""}
        Ctx.context = context
        Ctx.original = (original or b"").decode("utf-8", "replace")

    emit("start", f"target={a.target} mode={a.mode} image={a.image or '-'}",
         target=a.target, mode=a.mode, image=a.image, ladder=ladder, max_iters=max_iters,
         aider_timeout=AIDER_TIMEOUT, vision_timeout=VISION_TIMEOUT if image else None, edit_format=a.edit_format, edit=bool(a.edit),
         temperature=temperature, spa_framework=Ctx.spa_fw if a.mode == "spa" else None,
         workdir=os.getcwd(), snapdir=Ctx.snapdir, dry=a.dry_run)
    task = a.task
    Ctx.user_task = a.task or ""
    if a.plan_file and (not a.edit or Ctx.redesign):   # 12-27 E4: 전체 분위기 바꾸기에는 명세도 씀
        # 계획 단계(12-26): 짧은 지시를 명세로 구체화한 것 — 작은 모델이 최소한만 만드는 것을 막음
        try:
            with open(a.plan_file, encoding="utf-8") as pf:
                plan = pf.read()[:4000].strip()
        except OSError as e:
            emit("error", f"명세 파일을 읽을 수 없음: {e}", fatal=True)
            return 2
        if plan:
            Ctx.plan_text = plan
            task = f"{task}\n\n[명세 — 아래 명세를 빠짐없이 지켜서 만들어. 명세의 문구는 그대로 써]\n{plan}"
            Ctx.plan_phrases = plan_phrases(plan)
            emit("plan", f"명세 {len(plan)}자 적용" + (f" · 문구 {len(Ctx.plan_phrases)}개 대조" if Ctx.quality and Ctx.plan_phrases else ""),
                 chars=len(plan), phrases=len(Ctx.plan_phrases) if Ctx.quality else 0)

    try:
        # 모델 라우팅: 이미지가 있으면 비전 모델이 먼저 '명세'로 변환
        design = ""
        if a.design_file:
            try:
                with open(a.design_file, encoding="utf-8") as df:
                    design = df.read()[:4000].strip()
            except OSError as e:
                emit("error", f"디자인 값 파일을 읽을 수 없음: {e}", fatal=True)
                return 2
            emit("design", f"참고 디자인 값 {len(design)}자 사용", chars=len(design), source="file")
        elif image and a.image_purpose == "design":
            design = vision_describe(image, a.dry_run, "design")
            try:
                with open(os.path.join(Ctx.snapdir, "design.txt"), "w", encoding="utf-8") as df:
                    df.write(design)
            except OSError:
                pass
        elif image:
            spec = vision_describe(image, a.dry_run)
            task = f"{task}\n\n[참고 이미지 명세]\n{spec}"
        if edit is not None and (design or Ctx.redesign):
            Ctx.contrast_fail = True   # 12-27 E5: 디자인을 바꾸는 수정 — 옛 글자색이 새 배경 위에 남아 안 읽히면 실패로 고치게
        if design:
            if edit is not None:
                edit["design"] = design
            else:
                task = f"{task}{design_block(design)}"
        Ctx.design = design
        Ctx.has_design = bool(design) or Ctx.redesign or "## 디자인" in task

        # 에스컬레이션: 사다리의 모델을 차례로 시도
        for rung, model in enumerate(ladder, 1):
            last = rung == len(ladder)
            iters = model_cap(model, max_iters, last)
            # 12-28: 작은 모델(5B 미만, 마지막 아님)은 aider 1회 제한을 짧게 — 보통 답은 2분 안팎인데 끝없이 쓰다 10분을 다 쓴 일(2번 연속)
            small = iters < max_iters and model_cap(model, 99, False) <= 2
            # 12-28 회귀 시험: 1,400토큰·300초는 정상적인 긴 답(유리 메뉴판·구구단·설명 1.4k 이상)까지 잘라 3b 가 매번 시간 초과
            # → 상한 2,200토큰(3b 초당 약 5.7토큰 ≈ 390초 + 지시 읽기) · 제한 480초. 끝없이 쓰는 경우는 약 7분에 멈춤
            Ctx.call_timeout = min(AIDER_TIMEOUT, 480) if small else None
            # 같은 지시를 Ollama 에 직접 주면 3b 는 122초·802토큰에 끝나는데, aider 경로에선 2,900토큰 넘게 쓰다 잘림 → 답 길이 상한
            Ctx.call_max_tokens = token_cap(small, a.mode, edit)
            emit("model", f"사다리 {rung}/{len(ladder)} · {model}" + (f" (최대 {iters}회 — 작은 모델은 빨리 다음 모델로)" if iters < max_iters else ""),
                 rung=rung, total=len(ladder), model=model, max=iters, capped=iters < max_iters)
            if try_with_model(model, rung, a.target, task, a.mode, iters, a.dry_run, edit, last_rung=last):
                try:
                    page_check(a.target, a.mode, edit, design, a.dry_run)
                except Exception as e:   # 점검은 경고용 — 실패해도 성공 결과는 그대로
                    emit("check", f"결과 점검을 하지 못함: {type(e).__name__}: {e}", ok=False, failed=True)
                try:
                    security_scan(a.dry_run)
                except Exception as e:   # 보안 점검도 경고용
                    emit("security", f"보안 점검을 하지 못함: {type(e).__name__}: {e}", failed=True)
                emit("done", f"✅ 성공 (model={model})", ok=True, model=model)
                return 0
            emit("escalate", f"{model} — {Ctx.early} → 다음 모델로 승격" if Ctx.early else f"{model} 로 {iters}회 내 실패 → 다음 모델로 승격", model=model, early=bool(Ctx.early))
    except SystemExit as e:
        return e.code if isinstance(e.code, int) else 2
    except Exception as e:
        emit("error", f"{type(e).__name__}: {e}", fatal=True)
        emit("done", "⚠️ 오류로 중단", ok=False)
        return 2

    emit("done", "⚠️ 모든 모델 소진 — 작업을 더 쪼개거나 더 큰 모델이 필요", ok=False)
    return 1

if __name__ == "__main__":
    sys.exit(main())
