#!/usr/bin/env python3
"""
regress.py — 하네스 회귀 시험 세트 (2026-12-28, 사용자 요청 "모델 회귀 시험 세트 진행")

하네스(harness.py·verify.js·page-check.js)를 고칠 때마다 결과가 좋아졌는지·나빠졌는지 숫자로 보려는 것.

  python regress.py fast                      # ⚡ 빠른 시험: 가짜 aider(정해 둔 답)로 하네스 로직만 — 모델 없이 약 3분
  python regress.py real [--cases a,b]        # 🐢 실모델 시험: 정해 둔 지시를 실제 모델로 — 수십 분~1시간
                         [--ladder ...]       #    (기본: .viz-harness.json 의 모델 순서)
  python regress.py real --save-baseline      #    이번 결과를 기준(baseline)으로 저장
  python regress.py compare <이전.json> <이번.json>

결과: regress/results/<날짜-시각>-<fast|real>.json + .md (git 제외), 기준은 regress/results/baseline-<fast|real>.json.
· fast: 사례마다 기대(검사 함수)를 확인해 PASS/FAIL — 하나라도 FAIL 이면 종료 코드 1 (하네스 로직이 깨짐)
· real: 사례마다 성공·걸린 시간·aider 호출 수·통과 시도·품질 점수·결과 점검을 기록하고 기준과 비교해
        나빠진 것(성공→실패, 시간 +50% 이상, 품질 -10점 이상, 호출 +2회 이상)을 ⚠️ 로 표시
실모델 시험은 CPU 를 오래 쓰니 다른 무거운 작업(이미지 생성 실측·빌드)과 겹치지 않게 돌릴 것.
"""
import argparse, datetime, json, os, re, shutil, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
HARNESS = os.path.join(HERE, "harness.py")
FIX = os.path.join(HERE, "regress", "fixtures")
RESULTS = os.path.join(HERE, "regress", "results")
WORK = os.path.join(HERE, "regress", ".work")

# ── 공통: 하네스 한 번 실행 → 이벤트 목록 ──────────────────────────────────
def run_harness(args, workdir, snapdir, env=None, timeout=3600):
    t0 = time.time()
    try:
        r = subprocess.run([sys.executable, HARNESS] + args + ["--workdir", workdir, "--snapdir", snapdir, "--json"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                           env={**os.environ, "PYTHONIOENCODING": "utf-8", **(env or {})})
        out, rc = r.stdout, r.returncode
    except subprocess.TimeoutExpired as e:
        out, rc = (e.stdout or "") if isinstance(e.stdout, str) else "", None
    events = []
    for line in out.splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                events.append(json.loads(line))
            except ValueError:
                pass
    return {"rc": rc, "sec": round(time.time() - t0, 1), "events": events}

def summarize(res, snapdir):
    """이벤트에서 비교할 숫자 뽑기"""
    ev = res["events"]
    done = next((e for e in reversed(ev) if e.get("ev") == "done"), {})
    verifies = [e for e in ev if e.get("ev") == "verify"]
    passed_v = next((e for e in verifies if e.get("passed")), None)
    q = (passed_v or (verifies[-1] if verifies else {})).get("quality") or {}
    chk = next((e for e in ev if e.get("ev") == "check"), {})
    calls = [e for e in ev if e.get("ev") == "aider"]
    return {
        "ok": bool(done.get("ok")),
        "sec": res["sec"],
        "model": done.get("model"),
        "aider_calls": len(calls),
        "timeouts": sum(1 for e in calls if e.get("timeout")),
        "attempts": len(verifies),
        "quality": q.get("score"),
        "warns": len(q.get("warns") or []),
        "design": (chk.get("design") or {}).get("coreMatched"), "design_total": (chk.get("design") or {}).get("coreTotal"),
        "plan": (chk.get("plan") or {}).get("matched"), "plan_total": (chk.get("plan") or {}).get("total"),
        "autofix": sum(1 for e in ev if e.get("ev") == "autofix"),
        "repeat": [e.get("action") for e in ev if e.get("ev") == "repeat"],
        "reasons": [r for e in verifies for r in (e.get("reasons") or [])][:6],
    }

def git_state():
    try:
        h = subprocess.run(["git", "-C", HERE, "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
        dirty = bool(subprocess.run(["git", "-C", HERE, "status", "--porcelain", "--", "harness.py", "verify.js", "page-check.js", "design-url.js", "prompts"],
                                    capture_output=True, text=True).stdout.strip())
        return f"{h}{' (+커밋 전 변경)' if dirty else ''}"
    except OSError:
        return "?"

# ── ⚡ 빠른 시험: 가짜 aider ────────────────────────────────────────────────
FAKE_AIDER = r'''
import os, shutil, sys, time
a = sys.argv[1:]
f = a[a.index("--file") + 1]
d = os.environ["REGRESS_FAKE_DIR"]
seq_path = os.path.join(d, "seq.txt")
seq = [x for x in open(seq_path, encoding="utf-8").read().split(",") if x]
ans = seq.pop(0) if seq else (open(os.path.join(d, "last.txt"), encoding="utf-8").read() if os.path.exists(os.path.join(d, "last.txt")) else "EMPTY")
open(seq_path, "w", encoding="utf-8").write(",".join(seq))
open(os.path.join(d, "last.txt"), "w", encoding="utf-8").write(ans)
ms = a[a.index("--model-settings-file") + 1] if "--model-settings-file" in a else "-"
with open(os.path.join(d, "calls.log"), "a", encoding="utf-8") as lg:
    lg.write(f"{a[a.index('--model') + 1]}\t{os.path.basename(ms)}\t{'hist-off' if '--max-chat-history-tokens' in a else 'hist-on'}\t{os.path.basename(a[a.index('--message-file') + 1])}\n")
if ans == "SLEEP":
    time.sleep(45); sys.exit(0)
if ans == "EMPTY":
    open(f, "w").close(); sys.exit(0)
shutil.copyfile(os.path.join(os.environ["REGRESS_FIX_DIR"], ans), f)
print("Tokens: 1k sent, 100 received.")
'''

def make_fake(d):
    py = os.path.join(d, "fake_aider.py")
    with open(py, "w", encoding="utf-8") as f:
        f.write(FAKE_AIDER)
    if os.name == "nt":
        cmd = os.path.join(d, "aider.cmd")
        with open(cmd, "w", encoding="utf-8") as f:
            f.write(f'@echo off\r\n"{sys.executable}" "{py}" %*\r\n')
        return cmd
    sh = os.path.join(d, "aider")
    with open(sh, "w", encoding="utf-8") as f:
        f.write(f'#!/bin/sh\nexec "{sys.executable}" "{py}" "$@"\n')
    os.chmod(sh, 0o755)
    return sh

def evs(ev, name):
    return [e for e in ev if e.get("ev") == name]

def calls_log(d):
    try:
        return [l.split("\t") for l in open(os.path.join(d, "calls.log"), encoding="utf-8").read().splitlines() if l]
    except OSError:
        return []

def read(p):
    try:
        return open(p, encoding="utf-8", errors="replace").read()
    except OSError:
        return ""

TASK = "커피숍 메뉴판, 바닷가 느낌"
# 사례: (이름, 설명, 가짜 답 순서, 모델 순서, 추가 인자, 기대 검사 [(설명, 함수(ev, d, snap) -> bool)])
FAST_CASES = [
    ("autofix_missing_images", "없는 이미지 3개 → 모델 없이 지우고 첫 시도 통과(A1)",
     ["missing_images.html"], "ollama/fake:7b", [],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("aider 1회", lambda ev, d, s: len(evs(ev, "aider")) == 1),
      ("🔧 자동 수정 이벤트", lambda ev, d, s: any("3곳" in x for e in evs(ev, "autofix") for x in e.get("fixes", []))),
      ("시도 1 에 통과", lambda ev, d, s: evs(ev, "verify")[0].get("passed"))]),
    ("autofix_wide_table", "넘치는 표·고정 너비 → 모델 없이 가로 스크롤 상자·max-width 로 고치고 통과(12-28 구구단)",
     ["wide_table.html"], "ollama/fake:7b", ["--task-override", "2단부터 9단까지 구구단 표를 html로 만들어 줘"],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("aider 1회", lambda ev, d, s: len(evs(ev, "aider")) == 1),
      ("표 감싸기·너비 고침", lambda ev, d, s: any("가로 스크롤" in x for e in evs(ev, "autofix") for x in e.get("fixes", [])))]),
    ("empty_then_offtopic", "빈 답 → 처음 지시 재전송(F1) → 관계없는 페이지 실패(F2) → 좋은 답 통과",
     ["EMPTY", "generic_index.html", "good_menu.html"], "ollama/fake:7b", [],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("2번째 지시에 원래 작업이 있음", lambda ev, d, s: TASK in read(os.path.join(s, "msg-2.txt")) and "아무것도 쓰지 못했어" in read(os.path.join(s, "msg-2.txt"))),
      ("인덱스 페이지가 '요청 주제 없음'으로 실패", lambda ev, d, s: any("요청 주제" in r for r in (evs(ev, "verify")[1].get("reasons") or []))),
      ("3번째 지시에 [원래 요청]", lambda ev, d, s: "[원래 요청" in read(os.path.join(s, "msg-3.txt"))),
      ("시도 3 에 통과", lambda ev, d, s: len(evs(ev, "verify")) == 3 and evs(ev, "verify")[2].get("passed"))]),
    ("repeat_then_next_model", "같은 실패 반복 → temperature 올려 한 번(A2) → 그래도 같으면 다음 모델",
     ["wide_menu.html"] * 3 + ["good_menu.html"], "ollama/fake:14b,ollama/fake:32b", [],   # 10B 이상이라 A3 횟수 제한 없음 — A2 만 봄
     [("성공(다음 모델에서)", lambda ev, d, s: evs(ev, "done")[-1].get("ok") and evs(ev, "done")[-1].get("model") == "ollama/fake:32b"),
      ("반복 감지: hot → next", lambda ev, d, s: [e.get("action") for e in evs(ev, "repeat")] == ["hot", "next"]),
      ("hot 설정은 3번째 호출에만", lambda ev, d, s: [c[1] for c in calls_log(d)][:3] == ["aider-settings-max6000.yml", "aider-settings-max6000.yml", "aider-settings-hot-max6000.yml"]),
      ("실패 이유에 가로 넘침", lambda ev, d, s: any("가로 넘침" in r for e in evs(ev, "verify") for r in (e.get("reasons") or [])))]),
    ("small_model_cap_and_limits", "작은 모델(3b): 최대 2회(A3)·답 길이 상한·요약 끄기, 그 뒤 다음 모델",
     ["wide_menu.html", "wide_menu.html", "good_menu.html"], "ollama/fake:3b,ollama/fake:7b", [],
     [("성공(7b)", lambda ev, d, s: evs(ev, "done")[-1].get("model") == "ollama/fake:7b"),
      ("3b 최대 2회", lambda ev, d, s: evs(ev, "model")[0].get("max") == 2 and evs(ev, "model")[0].get("capped")),
      ("3b 호출에 max2200 설정", lambda ev, d, s: all("max2200" in c[1] for c in calls_log(d) if c[0].endswith(":3b"))),
      ("7b 호출엔 넉넉한 상한(6,000)", lambda ev, d, s: all("max6000" in c[1] for c in calls_log(d) if c[0].endswith(":7b"))),
      ("모든 호출에 요약 끄기", lambda ev, d, s: all(c[2] == "hist-off" for c in calls_log(d)))]),
    ("timeout_small_skips", "작은 모델 시간 초과로 아무것도 못 씀 → 같은 모델로 다시 안 하고 다음 모델(F4)",
     ["SLEEP", "good_menu.html"], "ollama/fake:3b,ollama/fake:7b", ["--aider-timeout", "30"],
     [("성공(7b)", lambda ev, d, s: evs(ev, "done")[-1].get("model") == "ollama/fake:7b"),
      ("timeout 반복 이벤트", lambda ev, d, s: [e.get("action") for e in evs(ev, "repeat")] == ["timeout"]),
      ("aider 2회", lambda ev, d, s: len(evs(ev, "aider")) == 2)]),
    ("counter_app_not_false_fail", "카운터 앱(글자 적음·버튼 있음)은 내용 검사에 걸리지 않음",
     ["counter.html"], "ollama/fake:7b", ["--task-override", "버튼을 누르면 1씩 증가하는 카운터를 만들어 줘"],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("시도 1 에 통과", lambda ev, d, s: evs(ev, "verify")[0].get("passed"))]),
    ("plan_design_details", "명세 디자인 세부(구분선·자간·반투명 등) 대조(D5) + 픽셀 대비 통과",
     ["glass_menu.html"], "ollama/fake:7b", ["--plan-file", os.path.join(FIX, "plan_glass.txt")],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("명세 디자인 세부 9/9", lambda ev, d, s: (lambda p: p and p.get("matched") == 9 and p.get("total") == 9)(evs(ev, "check")[-1].get("plan") if evs(ev, "check") else None)),
      ("품질 100", lambda ev, d, s: (evs(ev, "verify")[0].get("quality") or {}).get("score") == 100)]),
    ("edit_contrast_fail", "디자인 바꾸는 이어서 수정: 어두운 배경에 회색 글자 → 대비 실패(E5) → 고친 답 통과",
     ["dark_gray.html", "dark_ok.html"], "ollama/fake:7b", ["--edit", "--design-file", os.path.join(FIX, "design_dark.txt"), "--initial", "good_menu.html"],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("시도 1 이 대비로 실패", lambda ev, d, s: not evs(ev, "verify")[0].get("passed") and any("대비" in r for r in (evs(ev, "verify")[0].get("reasons") or []))),
      ("시도 2 통과", lambda ev, d, s: evs(ev, "verify")[1].get("passed"))]),
    ("request_not_met", "html+js 요청: 영어 글뿐 → 죽은 버튼·휴대폰 폭 → 동작하는 한국어 화면만 통과(2027-01-01)",
     ["grammar_static.html", "grammar_dead.html", "grammar_ok.html"], "ollama/fake:14b",
     ["--task-override", "영어 기본문법을 학습할 수 있는 html+js를 만들어죠", "--design-file", os.path.join(FIX, "design_pastel.txt")],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("시도 1: 동작 없음·한국어 아님·강조색", lambda ev, d, s: [x[:9] for x in evs(ev, "verify")[0].get("reasons")] == ["요청한 동작(자바", "화면 글이 한국어", "디자인의 강조색을"]),
      ("시도 2: 죽은 버튼", lambda ev, d, s: any("눌러도" in r for r in evs(ev, "verify")[1].get("reasons"))),
      ("휴대폰 폭은 모델 없이 고침", lambda ev, d, s: any("960px" in x for e in evs(ev, "autofix") for x in e.get("fixes", []))),
      ("시도 3 통과", lambda ev, d, s: evs(ev, "verify")[2].get("passed"))]),
    ("accent_soft_on_last", "강조색만 빠진 결과는 마지막 시도에서 버리지 않음(2027-01-01)",
     ["good_menu.html"], "ollama/fake:14b", ["--task-override", "커피숍 메뉴판", "--design-file", os.path.join(FIX, "design_pastel.txt"), "--max-iters", "2"],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("시도 1 은 강조색으로 실패", lambda ev, d, s: any("강조색" in r for r in evs(ev, "verify")[0].get("reasons"))),
      ("시도 2 통과", lambda ev, d, s: evs(ev, "verify")[1].get("passed"))]),
    ("js_rendered_not_thin", "스크립트가 그리는 메뉴판('한 줄 설명') — 화면에 그려진 글자로 세어 첫 시도 통과(2027-01-01)",
     ["js_menu.html"], "ollama/fake:14b", ["--task-override", '카페 메뉴판 페이지를 HTML+JS로 만들어 줘.\n- 커피·음료·디저트 세 분류에 메뉴를 4개씩, 이름·한 줄 설명·가격(원)과 함께 보여 줘.\n- 위쪽 분류 버튼을 누르면 그 분류의 메뉴만 보이게 해 줘.'],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("시도 1 에 통과", lambda ev, d, s: evs(ev, "verify")[0].get("passed")),
      ("화면 글자 줄은 로그에 안 남음", lambda ev, d, s: "VISIBLE_TEXT" not in json.dumps(ev))]),
    ("app_not_explain", "계산기 요청의 '안내 문구' — 설명글 기준으로 떨어뜨리지 않음(2027-01-01)",
     ["loan_calc.html"], "ollama/fake:14b", ["--task-override", '대출 이자 계산기 페이지를 HTML+JS로 만들어 줘.\n- 대출 금액(원)·연 이자율(%)·기간(개월)을 입력하고 계산 버튼을 누르면 월 상환액을 보여 줘.\n- 비었거나 0보다 작은 값이면 안내 문구를 보여 줘.'],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("시도 1 에 통과", lambda ev, d, s: evs(ev, "verify")[0].get("passed"))]),
    ("thin_explain_still_fails", "설명 요청에 글은 거의 없고 버튼만 — 계속 실패, 여러 줄 지시가 실패 이유로 새지 않음(2027-01-01)",
     ["thin_explain.html"], "ollama/fake:14b", ["--task-override", "미분 페이지를 만들어 줘.\n- 미분의 원리를 설명해 줘.", "--max-iters", "1"],
     [("실패", lambda ev, d, s: not evs(ev, "done")[-1].get("ok")),
      ("이유 1개: 본문 글자", lambda ev, d, s: [r[:5] for r in evs(ev, "verify")[0].get("reasons")] == ["본문 글자"])]),
    ("faint_text_fails", "밝은 버튼 위 흰 글자(1.1:1) → 실패 → 고친 답 통과, 마지막 시도면 버리지 않음(2027-01-01)",
     ["faint_text.html", "faint_fixed.html"], "ollama/fake:14b", [],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("시도 1: 안 보이는 글자", lambda ev, d, s: any("안 보임" in r for r in evs(ev, "verify")[0].get("reasons"))),
      ("시도 2 통과", lambda ev, d, s: evs(ev, "verify")[1].get("passed"))]),
    ("faint_soft_on_last", "안 보이는 글자만 남은 결과는 마지막 시도에서 버리지 않음(2027-01-01)",
     ["faint_text.html"], "ollama/fake:14b", ["--max-iters", "1"],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok"))]),
    ("script_rules_by_request", "눌러 보면 틀리던 것(정렬·카드 등)의 주의는 요청에 그 기능이 있을 때만 붙음(2027-01-01)",
     ["js_menu.html"], "ollama/fake:14b", ["--task-override", '카페 메뉴판 페이지를 HTML+JS로 만들어 줘.\n- 커피·음료·디저트 세 분류에 메뉴를 4개씩, 이름·한 줄 설명·가격(원)과 함께 보여 줘.\n- 가격 순서로 정렬하는 버튼을 넣어 줘.'],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("정렬 주의 있음", lambda ev, d, s: "객체 배열을 정렬" in read(os.path.join(s, "msg-1.txt"))),
      ("달력·결과 화면·카드 주의 없음", lambda ev, d, s: not re.search(r"setMonth|showResult|textContent|viewBox", read(os.path.join(s, "msg-1.txt"))))]),
    ("steps_stuck_fails", "점수를 골라도 안 넘어가는 설문·다시 시작하면 질문이 안 나오는 설문 → 눌러 보고 실패 → 끝까지 가는 답 통과(2027-01-01)",
     ["survey_stuck.html", "survey_restart.html", "survey_ok.html"], "ollama/fake:14b", ["--task-override", '고객 만족도 설문 페이지를 HTML+JS로 만들어 줘.\n- 질문 5개를 한 번에 하나씩 보여 주고, 위쪽에 진행률 막대를 넣어 줘. 질문은 점수(1~5점) 3개, 여러 개 고르기 1개, 의견 쓰기 1개로 해 줘.\n- 이전·다음 버튼으로 오가고, 이전으로 돌아가도 고른 답이 남게 해 줘. 점수를 고르지 않으면 다음으로 넘어가지 않고 안내해 줘.\n- 마지막에 고른 답 요약과 평균 점수를 보여 주고, "처음부터 다시" 버튼을 넣어 줘.'],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("시도 1·2: 끝까지 진행 못 함", lambda ev, d, s: all(any("단계를 끝까지" in r for r in e.get("reasons")) for e in evs(ev, "verify")[:2])),
      ("시도 3 통과", lambda ev, d, s: evs(ev, "verify")[2].get("passed"))]),
    ("js_error_where", "스크립트 오류는 몇 번째 줄인지·안쪽 블록 선언인지까지 모델에 알려 줌(2027-01-01)",
     ["survey_scope.html", "survey_ok.html"], "ollama/fake:14b", ["--task-override", '고객 만족도 설문 페이지를 HTML+JS로 만들어 줘.\n- 질문 5개를 한 번에 하나씩 보여 주고, 위쪽에 진행률 막대를 넣어 줘. 질문은 점수(1~5점) 3개, 여러 개 고르기 1개, 의견 쓰기 1개로 해 줘.\n- 이전·다음 버튼으로 오가고, 이전으로 돌아가도 고른 답이 남게 해 줘. 점수를 고르지 않으면 다음으로 넘어가지 않고 안내해 줘.\n- 마지막에 고른 답 요약과 평균 점수를 보여 주고, "처음부터 다시" 버튼을 넣어 줘.'],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("이유는 오류 이름만", lambda ev, d, s: evs(ev, "verify")[0].get("reasons") == ["스크립트 오류: errorMsg is not defined"]),
      ("2번째 지시에 줄 번호·선언 위치", lambda ev, d, s: all(w in read(os.path.join(s, "msg-2.txt")) for w in ("283번째 줄", "278번째 줄")))]),
    ("autofix_const", "const 에 다시 값을 넣은 설문 → 모델 없이 let 으로 고치고 첫 시도 통과(2027-01-01)",
     ["survey_const.html"], "ollama/fake:14b", ["--task-override", '고객 만족도 설문 페이지를 HTML+JS로 만들어 줘.\n- 질문 5개를 한 번에 하나씩 보여 주고, 위쪽에 진행률 막대를 넣어 줘. 질문은 점수(1~5점) 3개, 여러 개 고르기 1개, 의견 쓰기 1개로 해 줘.\n- 이전·다음 버튼으로 오가고, 이전으로 돌아가도 고른 답이 남게 해 줘. 점수를 고르지 않으면 다음으로 넘어가지 않고 안내해 줘.\n- 마지막에 고른 답 요약과 평균 점수를 보여 주고, "처음부터 다시" 버튼을 넣어 줘.'],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("aider 1회", lambda ev, d, s: len(evs(ev, "aider")) == 1),
      ("let 으로 고침", lambda ev, d, s: any("let 으로" in x for e in evs(ev, "autofix") for x in e.get("fixes", [])))]),
    ("autofix_calendar", "휴대폰에서 넘치고 31일에 한 달을 건너뛰는 달력 → 모델 없이 고치고 첫 시도 통과(2027-01-01)",
     ["calendar_wide.html"], "ollama/fake:14b", ["--task-override", '월간 일정 달력 페이지를 HTML+JS로 만들어 줘.\n- 이번 달 달력을 일요일부터 보여 주고, 이전 달·다음 달·오늘 버튼으로 이동하게 해 줘. 오늘 날짜는 눈에 띄게 표시해 줘.\n- 날짜를 누르면 그 날의 일정 목록이 나오고, 일정을 추가하거나 삭제할 수 있게 해 줘.\n- 일정이 있는 날은 달력에 개수를 표시하고, 새로고침해도 남게 브라우저에 저장해 줘(localStorage).'],
     [("성공", lambda ev, d, s: evs(ev, "done")[-1].get("ok")),
      ("aider 1회", lambda ev, d, s: len(evs(ev, "aider")) == 1),
      ("격자 칸 폭·달 이동 고침", lambda ev, d, s: all(any(w in x for e in evs(ev, "autofix") for x in e.get("fixes", [])) for w in ("칸 폭", "1일 기준"))),
      ("파일에 반영", lambda ev, d, s: "getMonth() + 1, 1)" in read(os.path.join(d, "w", "index.html")))]),
]

def run_fast(only=None):
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    base = os.path.join(WORK, f"fast-{stamp}")
    rows, failed = [], 0
    for name, desc, answers, ladder, extra, checks in FAST_CASES:
        if only and name not in only:
            continue
        d = os.path.join(base, name)
        work, snap = os.path.join(d, "w"), os.path.join(d, "snap")
        os.makedirs(work); os.makedirs(snap)
        with open(os.path.join(d, "seq.txt"), "w", encoding="utf-8") as f:
            f.write(",".join(answers))
        aider = make_fake(d)
        args, task = [], TASK
        i = 0
        while i < len(extra):   # 사례 전용 인자: --task-override, --initial(작업 폴더 시작 파일)
            if extra[i] == "--task-override":
                task = extra[i + 1]; i += 2; continue
            if extra[i] == "--initial":
                shutil.copyfile(os.path.join(FIX, extra[i + 1]), os.path.join(work, "index.html")); i += 2; continue
            args.append(extra[i]); i += 1
        if "--edit" in args:
            with open(os.path.join(d, "ctx.txt"), "w", encoding="utf-8") as f:
                f.write("처음 만들 때: 커피숍 메뉴판")
            args += ["--context-file", os.path.join(d, "ctx.txt")]
        res = run_harness(["--task", task, "--target", "index.html", "--mode", "html", "--ladder", ladder, "--max-iters", "4"] + args,
                          work, snap, env={"HARNESS_AIDER": aider, "REGRESS_FAKE_DIR": d, "REGRESS_FIX_DIR": FIX}, timeout=900)
        results = []
        for label, fn in checks:
            try:
                ok = bool(fn(res["events"], d, snap))
            except Exception as e:   # 이벤트가 모자라 인덱스 오류 등 — 실패로
                ok = False
                label += f" (오류: {type(e).__name__})"
            results.append((label, ok))
        good = all(ok for _, ok in results)
        failed += 0 if good else 1
        rows.append({"name": name, "desc": desc, "ok": good, "sec": res["sec"], "checks": results, "summary": summarize(res, snap)})
        print(f"{'✅' if good else '❌'} {name} ({res['sec']}초) — {desc}")
        for label, ok in results:
            if not ok:
                print(f"     ✗ {label}")
    out = {"tier": "fast", "at": stamp, "git": git_state(), "cases": rows, "failed": failed}
    write_result(out)
    print(f"\n⚡ 빠른 시험: {len(rows) - failed}/{len(rows)} 통과")
    if failed == 0:
        shutil.rmtree(base, ignore_errors=True)   # 다 통과하면 작업 폴더는 지움(실패하면 regress/.work 에 남겨 원인 확인)
    else:
        print(f"   실패한 사례의 기록: {base}")
    return 1 if failed else 0

# ── 🐢 실모델 시험 ─────────────────────────────────────────────────────────
REAL_CASES = os.path.join(HERE, "regress", "cases.json")

def keep_awake(on=True):
    """12-28: 실모델 시험 중 PC 가 절전(모던 스탠바이)에 들어가 3시간이 걸린 시간에 더해진 일 — 도는 동안 절전 막기(Windows)"""
    if os.name != "nt":
        return
    import ctypes
    ES_CONTINUOUS, ES_SYSTEM_REQUIRED, ES_AWAYMODE_REQUIRED = 0x80000000, 0x00000001, 0x00000040
    ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ((ES_SYSTEM_REQUIRED | ES_AWAYMODE_REQUIRED) if on else 0))

def run_real(only=None, ladder=None, save_baseline=False):
    keep_awake(True)
    cases = json.load(open(REAL_CASES, encoding="utf-8"))
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    base = os.path.join(WORK, f"real-{stamp}")
    rows = []
    for c in cases:
        if only and c["name"] not in only:
            continue
        d = os.path.join(base, c["name"])
        work, snap = os.path.join(d, "w"), os.path.join(d, "snap")
        os.makedirs(work); os.makedirs(snap)
        args = ["--task", c["task"], "--target", c.get("target", "index.html"), "--mode", c.get("mode", "html"), "--max-iters", str(c.get("max_iters", 4))]
        if ladder or c.get("ladder"):
            args += ["--ladder", ladder or c["ladder"]]
        if c.get("plan"):
            p = os.path.join(d, "plan.txt")
            with open(p, "w", encoding="utf-8") as f:
                f.write(c["plan"])
            args += ["--plan-file", p]
        if c.get("design"):
            p = os.path.join(d, "design.txt")
            with open(p, "w", encoding="utf-8") as f:
                f.write(c["design"])
            args += ["--design-file", p]
        if c.get("spa_framework"):
            args += ["--spa-framework", c["spa_framework"]]
        print(f"🐢 {c['name']} — {c['task'][:40]} …", flush=True)
        res = run_harness(args, work, snap, timeout=c.get("timeout", 3600))
        s = summarize(res, snap)
        rows.append({"name": c["name"], "task": c["task"], "mode": c.get("mode", "html"), "summary": s})
        print(f"   {'✅ 성공' if s['ok'] else '❌ 실패'} · {s['sec']}초 · aider {s['aider_calls']}회(시간초과 {s['timeouts']}) · 시도 {s['attempts']} · 품질 {s['quality']} · {s['model']}", flush=True)
    keep_awake(False)
    out = {"tier": "real", "at": stamp, "git": git_state(), "ladder": ladder, "cases": rows}
    path = write_result(out)
    bl = os.path.join(RESULTS, "baseline-real.json")
    if os.path.exists(bl) and not save_baseline:
        print("\n" + compare(json.load(open(bl, encoding="utf-8")), out))
    if save_baseline:
        if only and os.path.exists(bl):
            # 일부 사례만 다시 돌렸으면 기준선의 그 사례만 바꿔 씀
            old = json.load(open(bl, encoding="utf-8"))
            keep = [c for c in old["cases"] if c["name"] not in only]
            out = {**out, "cases": keep + rows, "merged_from": old.get("at")}
            with open(bl, "w", encoding="utf-8") as f:
                json.dump(out, f, ensure_ascii=False, indent=1)
        else:
            shutil.copyfile(path, bl)
        print(f"\n기준으로 저장: {bl}")
    return 0

# ── 비교 ──────────────────────────────────────────────────────────────────
def compare(a, b):
    """a(기준) 대비 b(이번) — 나빠진 것은 ⚠️"""
    ai = {c["name"]: c["summary"] for c in a["cases"]}
    lines = [f"## 비교 — 기준 {a['at']} ({a.get('git', '?')}) → 이번 {b['at']} ({b.get('git', '?')})", "",
             "| 사례 | 성공 | 걸린 시간 | aider 호출 | 품질 | 판정 |", "|---|---|---|---|---|---|"]
    worse = 0
    for c in b["cases"]:
        s, o = c["summary"], ai.get(c["name"])
        if not o:
            lines.append(f"| {c['name']} | {'✅' if s['ok'] else '❌'} | {s['sec']}초 | {s['aider_calls']} | {s['quality']} | 새 사례 |")
            continue
        flags = []
        if o["ok"] and not s["ok"]:
            flags.append("성공→실패")
        if o["sec"] and s["sec"] > o["sec"] * 1.5:
            flags.append(f"시간 +{round((s['sec'] / o['sec'] - 1) * 100)}%")
        if o.get("quality") is not None and s.get("quality") is not None and s["quality"] <= o["quality"] - 10:
            flags.append(f"품질 {s['quality'] - o['quality']}")
        if s["aider_calls"] >= o["aider_calls"] + 2:
            flags.append(f"호출 +{s['aider_calls'] - o['aider_calls']}")
        better = []
        if not o["ok"] and s["ok"]:
            better.append("실패→성공")
        if o["sec"] and s["sec"] < o["sec"] * 0.67:
            better.append(f"시간 {round((s['sec'] / o['sec'] - 1) * 100)}%")
        worse += 1 if flags else 0
        verdict = ("⚠️ " + ", ".join(flags)) if flags else ("✅ " + ", ".join(better) if better else "같음")
        lines.append(f"| {c['name']} | {'✅' if o['ok'] else '❌'}→{'✅' if s['ok'] else '❌'} | {o['sec']}→{s['sec']}초 | {o['aider_calls']}→{s['aider_calls']} | {o.get('quality')}→{s.get('quality')} | {verdict} |")
    lines += ["", f"나빠진 사례: {worse}개"]
    return "\n".join(lines)

def write_result(out):
    os.makedirs(RESULTS, exist_ok=True)
    path = os.path.join(RESULTS, f"{out['at']}-{out['tier']}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    md = [f"# 회귀 시험 {out['tier']} — {out['at']} ({out.get('git', '?')})", ""]
    if out["tier"] == "fast":
        md += ["| 사례 | 결과 | 시간 | 설명 |", "|---|---|---|---|"]
        md += [f"| {c['name']} | {'✅' if c['ok'] else '❌ ' + ', '.join(l for l, ok in c['checks'] if not ok)} | {c['sec']}초 | {c['desc']} |" for c in out["cases"]]
    else:
        md += ["| 사례 | 성공 | 시간 | aider 호출(시간초과) | 시도 | 품질 | 모델 | 실패 이유 |", "|---|---|---|---|---|---|---|---|"]
        md += [f"| {c['name']} | {'✅' if c['summary']['ok'] else '❌'} | {c['summary']['sec']}초 | {c['summary']['aider_calls']}({c['summary']['timeouts']}) | {c['summary']['attempts']} | {c['summary']['quality']} | {c['summary']['model']} | {', '.join(c['summary']['reasons'][:3])} |" for c in out["cases"]]
    with open(path[:-5] + ".md", "w", encoding="utf-8") as f:
        f.write("\n".join(md) + "\n")
    print(f"결과: {path}")
    return path

def main():
    ap = argparse.ArgumentParser(description="하네스 회귀 시험 세트")
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fast", help="가짜 aider 로 하네스 로직 시험 (모델 없음)")
    f.add_argument("--cases", help="쉼표로 사례 이름")
    r = sub.add_parser("real", help="실제 모델로 정해 둔 지시 실행 + 기준과 비교")
    r.add_argument("--cases", help="쉼표로 사례 이름")
    r.add_argument("--ladder", help="모델 순서 (기본: .viz-harness.json)")
    r.add_argument("--save-baseline", action="store_true", help="이번 결과를 기준으로 저장")
    c = sub.add_parser("compare", help="두 결과 파일 비교")
    c.add_argument("a"); c.add_argument("b")
    a = ap.parse_args()
    only = set(a.cases.split(",")) if getattr(a, "cases", None) else None
    if a.cmd == "fast":
        return run_fast(only)
    if a.cmd == "real":
        return run_real(only, a.ladder, a.save_baseline)
    print(compare(json.load(open(a.a, encoding="utf-8")), json.load(open(a.b, encoding="utf-8"))))
    return 0

if __name__ == "__main__":
    sys.exit(main())
