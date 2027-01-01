# NCH — Noxbly Complex Harness (웹 화면)

`../harness.py`(생성 → 검증 → 수정 → 모델 승격)를 브라우저에서 실행하고 진행을 실시간으로 보는 도구. 기본은 이 PC 전용(127.0.0.1:9999).

## 실행

```bash
cd <NCH 폴더> && npm i && npx playwright install chromium   # verify.js 용 (최초 1회)
cd web && npm i
cp .env.example .env.local   # VIZ_SESSION_SECRET 을 채움
npm run dev          # http://127.0.0.1:9999
# 또는 npm run build && npm start
```

실제 모델로 돌리려면 `aider`(pip install aider-chat)가 PATH 에 있고 Ollama 가 실행 중이어야 한다. 없으면 화면에서 **dry-run** 으로 흐름만 확인할 수 있다.

처음 시작하면 기본 계정 `root` / `root1234!` 가 생긴다. 이 PC 에서 로그인해 비밀번호를 바꾸면 모든 메뉴가 열린다(아래 "로그인" 참고).

## 동작

- 실행마다 `runs/<id>/`(NCH 폴더) 에 기록: `meta.json`, `events.jsonl`(harness `--json` 출력), `work/`(작업 폴더), `iter-<사다리>-<시도>.html`, `aider-N.log`, `msg-N.txt`, `shot_*.png`
- 한 번에 1개만 실행, 나머지는 대기열. 취소는 프로세스 트리째 종료(Windows `taskkill /T`)
- 웹 서버가 재시작되면 실행 중·대기였던 기록은 `중단됨` 으로 정리
- PostgreSQL(`VIZ_DB_*`)을 쓰면 다른 기기에서 실행한 기록·모델 비교도 목록에 `다른 기기` 표시로 함께 보임(`nch_runs`·`nch_batches`·`nch_run_files`). 그 기기의 진행 로그·스크린샷은 없어서 설정·상태·결과 파일(미리보기·비교)만 볼 수 있고, 취소·삭제는 실행한 기기에서만 됨
- 결과 미리보기는 `sandbox="allow-scripts"` iframe + 응답 헤더 `CSP: sandbox` — 모델이 만든 코드가 이 앱 권한을 못 씀

## 화면

- **프롬프트** (`/`, 2026-12-24 메뉴 이름 "실행"→"프롬프트"): 실행 양식(받은 모델 칩을 눌러 모델 순서에 추가) + 실행 기록(검색·상태 필터·삭제). 환경에 문제가 있으면 양식 위에 경고
- **실행 상세** (`/runs/<id>`): 진행 단계·시도별 결과 미리보기·검증 출력·스크린샷·실시간 로그
  - **바뀐 부분 비교**: 시작 파일 / 시도별 결과 / 최종 파일 중 두 개를 골라 줄 단위 비교 (기본: 직전 시도 → 마지막 시도)
  - **그대로 다시 실행**: 같은 설정 + 보관된 시작 파일·참고 이미지 사본으로 새 실행
  - **설정 바꿔 다시 실행**: `/?from=<id>` 로 양식을 채워서 열기
  - **이어서 수정** (2026-12-25, 바이브 코딩 연속 수정): 끝난 실행의 결과(최종 작업 파일 또는 고른 시도)를 시작 파일로 "리셋 버튼 추가해 줘" 같은 추가 지시를 내리는 새 실행. 설정(모델 순서·검증 횟수·편집 형식·제한 시간)은 그대로 따르고 하네스를 `--edit` 로 돌림
    - 하네스가 "요청 부분만 고치고 기존 기능·구조 유지" 지시 + 지시 이력(처음 만들 때·1차·2차 … 수정, `runs/<id>/context.txt`)을 함께 넘김
    - 시작 파일과 바이트까지 같으면 "변경 없음"으로 검증 실패 → 다시 시킴. 다음 모델로 승격할 때는 시작 파일로 되돌린 뒤 시작
    - 상세 위쪽에 "n차 수정 ← 이전 단계", 아래에 "이 결과에서 이어서 수정한 실행" 목록. 비교 탭 기본은 "이전 단계 결과 → 이번 결과". 목록에는 "n차 수정" 표시
    - API `POST /api/runs/<id>/continue` `{ task, file? }` — `file` 은 `work/<대상>` 또는 `iter-<사다리>-<시도>.<확장자>`만. 진행 중인 실행은 409. 다른 기기 기록이면 DB 사본에서 이어 감
    - 한계: 요청이 실제로 반영됐는지·기존 기능이 빠졌는지는 검증(verify.js)이 못 봄 — 미리보기·비교로 확인
  - **참고 디자인** (2026-12-25, 이어서 수정 카드 안) — 이미지(파일·끌어다 놓기·붙여넣기) → 브라우저가 픽셀 주요 색 측정 → "디자인 값 추출"(서버 작업, 비전 모델 `qwen2.5vl:7b`, 이 PC CPU 약 3~7분, 한 번에 하나·취소·새로고침해도 이어짐, `runs/design/<id>/`) → 색 견본과 함께 확인·수정 → "수정 실행"(지시 없이도 됨). 실행에는 `design.txt`·`design-ref.*` 사본과 meta `designRef`, 하네스 `--design-file`(비전 재호출 없음). 이어서 수정에서는 기존 구조를 지키려고 "레이아웃"·"구성 요소 모양" 줄을 모델에 넘기지 않음. 프롬프트는 `prompts/vision-design.txt`(하네스와 공용)
    - **메모리 부족 대응**(12-25, RAM 16GB·CPU 전용 PC 에서 `std::bad_alloc` 발생 후): 추출 전에 하네스 실행·대기가 없으면 다른 Ollama 모델을 내림(`keep_alive: 0`, `lib/ollama-mem.ts`), 비전 모델은 추출 뒤 1분만 유지, `bad_alloc`·out of memory 는 "메모리 부족 — 잠시 뒤 다시 추출하거나 다른 프로그램을 닫으세요" 안내로 표시. harness.py 도 비전 호출 직전 다른 모델을 내리고(`🧹 메모리 확보` 단계 줄) 비전 모델은 끝나자마자 내림
  - **사이트 주소 참고** (2026-12-25, 같은 칸의 "사이트 주소" 탭) — 공개 사이트 주소 → 서버가 격리된 브라우저로 열어 **계산된 스타일**에서 디자인 값을 잼(수 초, 이미지보다 색·크기가 정확) → 1280·390 캡처와 함께 확인·수정 → 수정 실행. 실행 기록에는 주소·시각·캡처만(원 사이트 HTML 은 저장 안 함). 로그인한 관리자 누구나, **계정당 10분에 5번**, 한 번에 하나. 추출 기록 `runs/design/url-log.ndjson`(전체 관리자는 환경설정 → 실행 환경 맨 아래에서 봄)
    - 🚨 보안(`design-url.js`, NCH 루트): http/https·허용 포트만(기본 **80·443·8443**, 환경설정 → 실행 환경 "허용 포트"에서 전체 관리자가 바꿈, `.viz-harness.json` 의 `designPorts`), 아이디·비번 든 주소·localhost·`*.local`·NCH 자기 주소(`VIZ_PUBLIC_HOSTS`)·`VIZ_DENY_HOSTS` 거부, DNS 결과 **전부**가 공인 IP 여야 함(사설·루프백·링크로컬·CGNAT·메타데이터·IPv4 매핑 IPv6 등 거부). 브라우저는 스스로 이름을 못 풀고(`--host-resolver-rules=MAP * ~NOTFOUND`) 모든 요청을 스크립트가 **검사한 IP 로만** 가져옴(DNS 리바인딩 차단) — 리다이렉트·하위 요청도 매번 다시 검사. GET/HEAD 만, 쿠키·저장소·다운로드·팝업·서비스 워커·웹소켓 없음, 20초·200요청·20MB 제한
    - 직접 시험: `node design-url.js https://www.python.org/ --out <폴더> --ports 80,443,8443` → 마지막 줄 `DESIGN_URL_RESULT {...}`
    - 보안 시험: `node tests/design-url.test.js` (55개, `--offline` 이면 DNS 항목 건너뜀)
  - **새 실행에도 참고 디자인** (12-25) — 고급 설정에 같은 입력. 새로 만들 때는 레이아웃 줄도 넘기되, 폭 값은 `max-width` 로만(고정 width 로 390px 넘침 방지). "다시 실행"은 원래 실행의 참고 디자인을 이어받음(체크 해제 가능)
  - **결과 점검** (12-25, 경고만 — 통과/실패와 별개) — 성공 직후 `page-check.js` 가 결과를 열어(네트워크 차단) 단계에 "🔎 결과 점검": 참고 디자인이 있으면 **디자인 반영도**(핵심 = 배경·글자·강조색·모서리·글꼴·본문 크기, 펼치면 항목별 참고값→결과값), 이어서 수정이면 수정 전과 비교한 **기능 누락 의심**(버튼·입력·링크·제목·그림 수, id, 함수 이름, 글자 양). 경고가 있으면 요약 바에 "⚠️ 점검 경고". 직접: `node page-check.js 결과.html --before 수정전.html --design design.txt`
- **모델 비교** (`/bench`): 같은 작업 × 모델 N개(최대 6) × 반복 R회(최대 5, 합계 20회 이하). 칸마다 승격 없이 모델 하나로만 실행하는 일반 실행을 만들어 대기열에 넣음. 기록은 `runs/batches/<id>.json`
  - 결과(`/bench/<id>`): 모델별 성공률·평균 통과 시도·평균 시간·받은 토큰·생성 속도(지표마다 따로 그린 막대), 모델 × 반복 결과 칸, 실패 이유
  - **반복마다 temperature**(12-25): 고급 설정에 `0, 0.4, 0.8` 처럼 반복 수만큼 쉼표로(1개면 모든 반복). 비우면 aider 기본값 0 — 그때는 같은 모델 반복이 토큰 수까지 같게 나옴. 결과 표 열 머리에 회차별 temperature, 칸에 받은 토큰
- **temperature**(12-25): 새 실행 고급 설정에서도 0~2. 하네스 `--temperature` → 실행 폴더 `aider-settings.yml`(`aider/extra_params`)을 aider `--model-settings-file` 로 넘김
- **SPA 모드**(12-26): 만들 것 `SPA` → `React · Vue.js · Next.js`. 모델은 앱 파일 하나(`src/App.jsx`·`src/App.vue`·`app/page.jsx`)만 고치고 package.json·설정은 `spa-templates/` 고정. 빌드 결과는 HTML 한 파일로 합쳐 verify.js(`--spa`: 빈 화면이면 실패)로 검사하고 실행 상세 미리보기에 시도별로 보여 줌(`build-<사다리>-<시도>.html`, "소스 ↗" 로 코드). 의존성은 환경설정 "SPA 템플릿"(전체 관리자) 또는 `python harness.py --install-spa react,vue,next` → `tools/spa/`(git 제외, `npm ci --ignore-scripts`, React·Vue 약 60MB·Next.js 약 360MB). React·Vue 빌드는 이 PC 에서(변환만), Next.js 빌드는 페이지 코드를 실행하므로 "코드 실행 격리"(컨테이너 `HARNESS_NODE_IMAGE`=node:22-slim, 없으면 거부). 빌드 제한 `HARNESS_SPA_BUILD_TIMEOUT`(기본 300초)
- **SPA 3단계**(12-26): 고급 설정 "컴포넌트 파일 나누기 허용"(기본 끔)이면 모델이 `src/`(React·Vue)·`app/`·`components/`(Next) 아래에 `.jsx·.js·.vue·.css` 를 최대 20개 나눠 만들 수 있음(진입 파일·설정은 못 바꿈). 시도별 파일은 `iter-<사다리>-<시도>.files/`, 실행 상세 미리보기 아래 "나눈 파일". SPA 에서도 참고 이미지·참고 디자인을 쓸 수 있고, 디자인 반영도는 빌드 결과로 계산
- **SPA 2단계 — 동작 테스트**(12-26): SPA 를 고르면 "동작 테스트로 확인"(기본 켬). "작업 지시로 테스트 만들기" → 모델(기본 가장 큰 모델, `prompts/spa-test.txt`)이 `app.test.js` 를 씀 — 형식 `test('이름', async ({ page, assert }) => { await page.getByRole('button', { name: '추가' }).click(); assert.equal(await page.getByRole('listitem').count(), 1, '…'); })` → 사람이 확인·수정 → 실행. `spa-test.js` 가 빌드된 앱을 테스트마다 새로 열어 실행(외부 요청 차단, 테스트당 15초, 전체 `HARNESS_SPA_TEST_TIMEOUT` 120초), 모두 통과해야 성공. 테스트 코드는 page·assert 만(require·process·constructor 등과 문자열 대괄호 접근 금지). 결과는 실행 상세 미리보기 아래
- **java 실행 격리**(12-26): 환경설정 → 실행 환경 "java 실행 격리". `auto`(기본) = Docker·Podman 이 동작하면 컨테이너(네트워크 없음·읽기 전용·메모리 384MB·CPU 1·프로세스 128·권한 제거·nobody, 이미지 `eclipse-temurin:21-jre` — `HARNESS_JAVA_IMAGE`), 없으면 JDK 23 이하에서 보안 관리자, **둘 다 없으면 java 실행 거부**(모델 호출 전에). `container`·`securitymanager`·`unsafe`(격리 없이 — 전체 관리자가 확인 후) 로 고정 가능, 이 PC 설정(`.viz-harness.json` javaSandbox) 또는 `HARNESS_JAVA_SANDBOX`. 컨테이너 도구는 `HARNESS_CONTAINER_CLI` 로 지정 가능. 하네스 `--java-sandbox-status`·`--prepare-java-sandbox`
- **java 2단계 — JUnit 테스트**(12-25): java 를 고르면 "JUnit 테스트로 확인"(기본 켬). "작업 지시로 테스트 만들기" → 모델(기본 = 모델 순서의 가장 큰 모델, 작은 모델은 기대값을 자주 틀림)이 `<클래스>Test.java` 를 씀(이 PC CPU 7b 약 4분, `prompts/java-test.txt`) → **기대값을 사람이 확인·수정** → 실행. 실행 중 모델은 테스트를 aider `--read` 로 볼 수만 있고, 모든 테스트가 통과해야 성공(실패 내용 expected/but was 를 모델에 돌려줌). "뼈대 넣기"로 직접 써도 됨. 결과 화면에 시도별 "테스트 p/n"·JUnit 결과·테스트 코드. 다시 실행·이어서 수정·모델 비교(모든 칸 같은 테스트)도 같은 테스트를 씀
  - JUnit 실행 jar(junit-platform-console-standalone 1.11.4, 약 2.7MB): 양식의 "JUnit 받기"(전체 관리자) 또는 `python harness.py --install-junit` → `tools/`(git 제외, Maven Central·SHA-1 확인). `HARNESS_JUNIT_JAR` 로 다른 위치 지정, `~/.m2` 에 있으면 그것도 씀. 테스트 실행 제한 `HARNESS_JUNIT_TIMEOUT`(기본 60초)
- **모델 비교 기록**(12-26): 실행 기록과 같은 페이지 나누기(`components/Pager.tsx`, 개수는 `viz_bench_page_size`)·역순 번호·시작한 관리자(`nch_batches.created_by`, 예전 기록은 첫 칸 실행의 관리자)
- **계획 단계**(12-26): 실행 양식 "만들기 전에 명세 정리"(기본 끔) → "작업 지시로 명세 만들기"(기본 가장 큰 모델, `prompts/plan.txt`, `POST /api/plans`) → 명세 확인·수정 → 실행(하네스 `--plan-file`, 실행 폴더 `plan.txt`). 동작 테스트 생성에도 같은 명세를 씀. 모델 비교·다시 실행도
- **마이그레이션 진단**(12-26, 1단계): 왼쪽 메뉴 "🔄 마이그레이션"(`/migrate`) — Java·Spring 프로젝트 압축 파일(zip·tar·tar.gz, 200MB)을 올리면 `migrate-scan.py` 가 코드를 실행하지 않고 JDK 1.8 → 21·Unix → Linux(선택: Spring Boot 3) 전환 때 고칠 곳을 찾음(제거 API·내부 API·JVM 옵션·인코딩·셸 스크립트·네이티브 라이브러리·라이브러리 최소 버전). 보고서 화면(심각도·목표 거르기·검색·위치)·Markdown/JSON 받기·다시 진단. 보관 `migrations/<id>/`(git 제외), 올린 사람과 전체 관리자만 볼 수 있음. 직접 실행: `python migrate-scan.py project.zip --targets jdk21,linux [--boot3] --out report.json`
- **마이그레이션 2단계**(12-26): 보고서 탭 "자동 변환" — `migrate-fix.py` 가 글자만 바꾼 사본(자바 버전 21·라이브러리 최소 버전·JDK 11 제거 모듈 의존성·BASE64→Base64·EUC-KR→UTF-8·없어진/J9 JVM 옵션·javax→jakarta 등 11개 규칙, OpenRewrite 안 씀)을 만들고 파일별 diff·남은 고칠 곳·zip 받기. 탭 "JDK 21 빌드 확인" — `migrate-build.py` 가 컨테이너(의존성 받기만 네트워크, 빌드·테스트는 네트워크 없음)에서, 또는 환경설정에서 전체 관리자가 켠 경우 이 PC JDK 21·Maven 으로(실행마다 "신뢰하는 프로젝트" 확인) 컴파일·테스트 → 파일:줄 오류·실패한 테스트·원인 안내·로그. 설정 `.viz-harness.json migrateBuild`(auto·container·local)
- **마이그레이션 3단계**(12-26): 보고서 탭 "남은 오류 고치기" — `migrate-repair.py` 가 JDK 21 컴파일에서 남은 오류가 난 Java 파일만 코더 모델(aider, 하네스 사다리 순서·기본 로컬 모델만, 클라우드는 직접 허용)에게 맡기고, 다시 빌드해 오류가 줄었을 때만 받아들임(아니면 되돌리고 다음 모델). 안전 확인(많이 지움·package 변경 되돌림, 새 파일 지움), 의존성 누락·UTF-8 아닌 파일은 건너뜀(이유 표시), 테스트 실패는 고치지 않음. 진행 표시·멈추기·diff(오류와 먼 곳 표시)·회차별 기록·고친 zip. 직접 실행: `python migrate-repair.py converted.zip --out dir --mode container|local [--tests] [--rounds 4] [--allow-cloud]`
- **마이그레이션 4단계**(12-26): 보고서 탭 "Linux 전환" — `migrate-linux.py` 가 셸 스크립트·crontab·init.d·SMF 에서 결과가 같은 1:1 바꾸기만 자동(tail +N·nawk·/usr/xpg4·isainfo·-d64·ksh→bash 등), 나머지는 줄마다 대체 명령 제안(선택: `# LINUX-TODO` 주석), 기동 스크립트·SMF → `deploy/systemd/*.service` 초안. 탭 "인코딩 변환" — `migrate-encoding.py` 가 EUC-KR·UTF-16 → UTF-8(선언·CP949 파일 이름 포함, 선택: CSV BOM·줄바꿈·properties \\uXXXX), 섞임·깨진 바이트·고정 길이 레코드는 바꾸지 않고 이유 표시. 입력은 앞 단계 결과 중 고름. 직접 실행: `python migrate-linux.py src.zip --out dir [--todo]` · `python migrate-encoding.py src.zip --out dir [--bom csv] [--eol lf] [--escape-properties]`
- **마이그레이션 5단계**(12-26): 보고서 탭 "Spring 판 올리기" — `migrate-spring.py` 가 Spring 5.3.39·Spring Boot 2.7.18(javax 유지, JDK 21 호환)로 판 번호·옮겨진 import·없어진 클래스·바뀐 설정 이름 등 11개 규칙을 글자만 바꾸고, Boot 3.5·4.x 로 갈 때 걸리는 곳은 진단만. 결과는 빌드 확인·남은 오류 고치기의 입력으로 쓸 수 있음. 직접 실행: `python migrate-spring.py src.zip --out dir [--rules a,b]`
- **마이그레이션 6단계**(12-26): 보고서 탭 "Boot 3.5 올리기" — `migrate-boot3.py` 가 Boot 2.7 → 3.5.16(Boot 없으면 Spring 6.2.19)로 판 번호·자바 21·javax→jakarta(Java·JSP·XML·의존성 좌표)·Security 6(SecurityFilterChain 등)·어댑터·Boot 3 변경·Hibernate 방언을 글자만 바꾸고, Boot 4.x 로 갈 때 걸리는 곳은 진단만. Boot 2.7 미만이면 아무것도 바꾸지 않음(5단계 먼저). 직접 실행: `python migrate-boot3.py src.zip --out dir [--rules a,b]`
- **마이그레이션 7단계**(12-26): 보고서 탭 "Boot 4.2 올리기" — `migrate-boot4.py` 가 Boot 3.5 → 4.2.1(Boot 없으면 Spring 7.1.1)로 판 번호·스타터 이름·기능별 test 스타터·Boot 클래스 이동(실제 jar 비교 표 `migrate-boot4-relocations.json`)·@MockitoBean·Security 7 람다 DSL·Jackson 3(또는 spring-boot-jackson2 로 버티기)·설정 이름을 글자만 바꿈. Boot 3 미만이면 아무것도 바꾸지 않음(6단계 먼저). 직접 실행: `python migrate-boot4.py src.zip --out dir [--rules a,b]`, 이동 표 다시 만들기: `--build-relocations <3.5 jar 폴더> <4.2 jar 폴더>`
- **마이그레이션 8단계**(12-26): "남은 오류 고치기"의 "테스트 실패도 고치기" — 테스트는 읽기 전용으로 두고, 테스트 보고서·스택 추적으로 원인 소스를 찾아 옮기기 전 코드·옛 JDK API 동작 힌트와 함께 모델에게 맡김. 실패가 줄고 통과하던 테스트가 새로 실패하지 않을 때만 받아들이고(파일마다 판정), 기대값을 코드에 박아 넣거나 테스트를 고치면 되돌림. 직접 실행: `python migrate-repair.py src.zip --out dir --mode local --tests --fix-tests [--original 원본.zip]`
- **마이그레이션 9단계**(12-26): 실제 운영 중인 Spring Boot 2.7 프로젝트 2개의 복사본을 Boot 3.5 → 4.2 로 변환해 컴파일만 시험하고 빈 규칙을 보강(Security 체인 해석, Boot 4 모듈별 starter, Jackson 3 의 jsr310·DateTimeFeature·JsonMapper.builder, Thymeleaf 3.1 WebContext 등, javac 가 죽으면 별도 프로세스로 다시 빌드). 한 곳은 오류 0, 다른 한 곳은 동작이 바뀌는 1곳만 진단으로 남김
- **마이그레이션 변경분 .patch 받기**(12-26): 각 단계 결과(자동 변환·Spring·Boot 3.5·Boot 4.2·남은 오류 고치기·Linux 전환·인코딩 변환)의 zip 옆 "변경분 받기 (.patch)" — `GET /api/migrations/<id>/patch?stage=fix|spring|boot35|boot4|repair|linux|encoding` → `migrate-patch.py` 가 **원본 대비** git 패치를 만들어 `<마이그레이션>/patches/<단계>.patch` 에 둠(결과가 더 새로우면 다시 만듦). 원래 저장소 맨 위에서 `git apply --check` → `git apply`. 바뀐·새 파일만(결과에 없는 원본 파일은 지우지 않고 머리말에만), 바이트 그대로 비교(EUC-KR·CRLF·마지막 줄바꿈 없음도 그대로), 바이너리·20MB 초과 파일은 제외하고 머리말에 적음
- **시간 단축**(12-27, 하네스): 검증 실패 시 모델 전에 기계적 수정(없는 파일 참조·DOCTYPE·lang·title·viewport, `harness.py auto_fix`) → 바로 재검증, 같은 실패·같은 답이 되풀이되면 temperature 를 올려 한 번 더, 그래도 같으면 다음 모델로(`fail_signature`). 실행 상세 단계에 🔧·🔁·⏭ 줄
- **모델별 최대 시도·기본 모양·완성도 경고·실패 이유**(12-27): 5B 미만 2회·10B 미만 3회(마지막 모델 제외, `HARNESS_MODEL_CAPS=off`), 디자인 지시가 없으면 기본 모양 규칙, 품질 점수에 내용 빈약·왼쪽 끝 붙음·빈 공간 감점, 실패한 시도 줄에 이유(verify 이벤트 `reasons`)
- **참고 이미지 추출 강화·디자인 프리셋**(12-27): 디자인 값에 '배경 종류'·'효과'·'글자 모양'·'내용 구조' 줄(비전 프롬프트·사이트 추출·반영도 점검 모두), 디자인 프리셋 6종(`lib/design-presets.ts`, 새 실행·이어서 수정, 참고 디자인이 있으면 그쪽이 먼저, 명세 디자인 절도 따름)
- **검증 보강**(12-27): 사진·그라데이션·반투명 면 위 글자는 실제 픽셀로 대비를 잼(`verify.js pixelContrast`, 디자인 바꾸는 수정에선 3:1 미만 실패), 명세의 디자인 세부(구분선·값 오른쪽·가운데·대문자·자간·반투명·그림자·그라데이션·사진·분류 수)가 결과에 있는지 결과 점검에 표시(`page-check.js --plan`)
- **빈 결과·엉뚱한 결과 막기**(12-27): 결과 파일이 비면 처음 지시를 다시 보냄, 시간 초과로 못 쓴 작은 모델은 바로 다음 모델로, 짧은 페이지에 요청 주제 낱말이 하나도 없으면 실패(하네스 `content_gate`·`topic_missing`), 고치기 지시에 원래 요청을 붙임
- **디자인(이미지 생성)**(12-28, `/design`): stable-diffusion.cpp 엔진 + SD-Turbo(빠른 시안)·Z-Image Turbo(고품질) — 엔진·모델은 화면 '준비'에서 받음(전체 관리자, 폴더 `.viz-harness.json` imageGenDir 또는 `VIZ_IMAGE_GEN_DIR`, 기본 `tools/sd`). 코드 `lib/image-gen.ts`·`lib/image-jobs.ts`·`app/api/images/*`. 코딩 실행과 대기열 공유, 그리기 전 Ollama 모델 내림. '결과에 넣을 이미지로'는 `/?asset=<작업>/<img-N.png>`(&preset=<프리셋>)
  - **2단계 참고 이미지·프리셋**(12-28): 올린 그림(브라우저가 긴 변 1024px JPEG 로 줄여 보냄, PNG·JPEG 8MB 까지)이나 갤러리 그림('참고로 쓰기', `refFrom`)을 작업 폴더 `ref.png|jpg` 로 복사해 sd-cli `--init-img`·`--strength`(참고 정도 거의 그대로 0.4·보통 0.6·분위기만 0.8). 크기 '참고 이미지 비율'(긴 변 시안 512·고품질 1024, SD-Turbo 64px·Z-Image 16px 단위). '고품질로'는 시안을 참고 이미지(0.7)로 넘겨 구도 유지. 디자인 프리셋은 `lib/design-presets.ts` 의 `image` 화풍을 영어 프롬프트 끝에 붙이고, 프롬프트 화면은 `?preset=` 을 받아 같은 프리셋을 골라 둠
  - **3단계 이어서 수정**(12-28): 그림마다 '✏️ 수정'(`components/ImageEditDialog.tsx`) — 전체 다시 그리기(0.35·0.5·0.7, 시간대·계절·날씨 지시는 최소 0.7, 원래 설명의 부딪히는 말은 `mergeEditPrompt` 가 뺌)·칠한 곳만(붓 마스크 → sd-cli `--mask`, 새로 그려 넣기 0.9·자연스럽게 섞기 0.75). 부분 수정은 서버가 `lib/png-lite.ts`(zlib PNG 읽기·쓰기)로 합성 — 바깥은 원본 픽셀 그대로, 안쪽 가장자리 3% 섞기, 엔진 결과는 `img-N.raw.png` 로 남김. 작업 필드 `parent`·`edit`·`base`·`scene`·`mask`. SD-Turbo 는 참고 이미지가 있으면 8단계, 번역은 사다리의 8B 이하 가장 큰 모델
  - **업스케일**(12-28): `POST /api/images { upscale: '<작업>/img-N.png', scale: 2|4 }` → `imageJobs.upscaleJob`·`runUpscale`(`sd-cli -M upscale`, Real-ESRGAN x4plus `upscale` 모델, 2배는 4배를 절반으로). 긴 변 1024 이하만, 키운 그림은 수정 불가
  - **올린 사진 바로 수정·지우기**(12-28): `POST /api/images { upload: PNG data URL, name, ow, oh }` → `imageJobs.upload`(1024 이하·64px 단위로 맞춰 '올린 사진' 작업), 이어서 수정의 `photoDesc`(사진 설명 → 원래 설명). 번역은 설치된 범용 모델(qwen2.5vl 등) 우선, 그리기 전 Ollama 메모리가 실제로 비워질 때까지 기다림(`freeForDrawing`)
  - **칠한 곳 지우기**(12-28): 이어서 수정 창 세 번째 탭, 모델 'SD 1.5 Inpainting'(준비 카드에서 선택해 받기, `inpaint`). 칠한 둘레만 잘라 긴 변 512 로 줄이고 칠한 곳을 중간 회색(128)으로 지워 엔진에 넘긴 뒤 되돌려 붙임(`eraseFiles`·`erasePaste`, `png-lite` `cropRaster`·`resizeBilinear`), `--type f16`·`--vae-tiling`. 모든 모델 공통: Vulkan 메모리 부족이면 자동으로 한 번 더(`job.retried`)
- **권한(12-28)**: 마이그레이션(메뉴·화면·`/api/migrations*`)은 전체 관리자만(`lib/migration-access.ts` `migrationAdmin`), 디자인 그림은 만든 사람만(`imageJobs.list(by)`·`getOwn`, 전체 관리자도 자기 것만), 프롬프트 실행 기록은 실행한 사람만·실행자가 없는 기록은 전체 관리자만(`lib/run-access.ts`, 모델 비교 칸은 상세 열림)
- **회귀 시험**(12-28, 저장소 루트 `regress.py`): 하네스를 고친 뒤 `python regress.py fast`(가짜 aider, 모델 없이 약 2분 — 하나라도 실패하면 하네스 로직이 깨진 것), 큰 변경 뒤 `python regress.py real`(실모델 7사례, 기준선과 비교). 사례 추가: fast 는 `regress.py` FAST_CASES·`regress/fixtures/`, real 은 `regress/cases.json`
- **결과에 넣을 이미지·디자인 명세·전체 분위기 바꾸기**(12-27): 새 실행·이어서 수정의 '🖼 결과에 넣을 이미지'(html·시각화, PNG·JPG·WEBP 5MB×5, 용도 배경·로고·사진·아이콘) → 실행 폴더 `work/assets/`·`assets/`·`assets.json`, 하네스 `--assets-file`(`lib/run-assets.ts`). 명세 정리에 '## 디자인'·'## 내용' 절(`prompts/plan.txt`·`lib/test-jobs.ts` planPrompt), 짧은 지시는 켜기 권유. 이어서 수정 '전체 분위기 바꾸기'(하네스 `--redesign`, 명세도 씀). 참고 디자인: 사이트 주소가 이미지면 이미지로 분석(`design-url.js` kind image → 비전 추출), 쓸 만한 값이 3분의 1 미만이면 반영 막음, 지시와 밝기가 부딪치면 알림(하네스는 '요청 우선' 규칙). 디자인을 바꾸는 이어서 수정은 `verify.js --contrast-fail`(본문 3:1 미만 실패)
- **SNS 공유 이미지**(12-27): `public/images/og-nch.png`(1200×630). 원본 `../docs/og/og-nch.html` → `../docs/og/og-shot.js` 로 다시 찍음. 로그인·IP 접근 제어 뒤라 아직 og:image 메타는 안 붙임(미들웨어 matcher 에도 예외 없음)
- **좁은 화면 메뉴**(12-27): 900px 이하에서는 좌측 메뉴가 자동으로 접히고 왼쪽 아래 ☰ 버튼으로 본문 위에 서랍처럼 열림(바깥·Esc·메뉴 이동으로 닫힘, 저장 안 함). 넓은 화면의 «/» 접기(`viz_side_hidden`)는 그대로. 기준 폭은 `components/Sidebar.tsx` NARROW 와 `app/globals.css` @media 둘 다 900px — 바꿀 땐 함께
- **작업 완료 알림**(12-26, 12-27 화면 개편 — 보내는 때 3종 카드·채널 표(켜기 스위치)·기록 표, 12-27 좌측 메뉴 "알림 설정" `/notify` 로 분리 — 예전 `/settings#notify` 는 그리로 이동): 알림 설정 화면(전체 관리자)에서 Discord·Slack·웹훅·이메일 채널 등록·테스트. 실행 하나(모델 비교 칸 제외)·모델 비교 전체·마이그레이션 단계가 끝나면 채널마다 "성공·실패 모두/실패만"·"걸린 시간 N초 이상(기본 60)" 조건으로 보냄, 취소·사용자가 멈춘 작업은 안 보냄. `lib/notify.ts` — 웹훅은 https 만·공인 IP 만(저장·보낼 때 둘 다, 검사한 IP 로만 접속, 리다이렉트 안 따라감, 5초), 화면에는 웹훅 주소 끝 6자만, 이메일은 서버 SMTP(`VIZ_SMTP_USER`·`VIZ_SMTP_PASSWORD`, 없으면 `MAIL_USERNAME`·`MAIL_PASSWORD`)로만. 내용은 작업 지시 앞부분·결과·걸린 시간·실행한 관리자·화면 주소(`VIZ_PUBLIC_URL`)뿐. 설정은 이 PC 파일 `VIZ_ROOT/.viz-notify.json`(git 제외, 최근 보낸 기록 50건 포함). 새 의존성 `nodemailer`(11.x)
- **생성 코드 보안 점검**(12-26): 실행이 성공하면 하네스가 `security_check.py` 로 작업 폴더(html·js·jsx·ts·tsx·vue·java, node_modules·dist·test·*Test.java 제외)를 정적 검사해 `security` 이벤트로 남김 — **경고만**(성공·실패 판정 그대로). 실행 상세 단계 목록 "🛡 보안 점검"(높음·보통이면 펼침, 파일:줄·설명·코드 줄)과 요약 줄 태그 "🛡 보안 N건". 항목: eval·new Function·문자열 타이머, innerHTML·document.write 등에 입력값·주소·저장소 값(같은 파일에서 그런 값을 받은 변수도 추적), dangerouslySetInnerHTML·v-html, javascript: 주소, postMessage('*')·origin 확인 없는 message, 저장소에 토큰·비밀번호, http:// 스크립트·자원·폼, integrity 없는 CDN 스크립트, Java SQL 이어 붙이기·exec·MD5/SHA-1·ObjectInputStream·TrustManager, 코드 속 비밀값(AWS·GitHub·Slack·Google·OpenAI/Anthropic 키, 개인 키, password="…"). 단독 실행: `python security_check.py <폴더> [--json]`. 항목 설명은 한국어만(하네스 문구와 같음)
- **수식 표시**(12-27): html·viz 결과에 LaTeX 수식(`\( \)`·`\[ \]`·`$$ $$`)이 있는데 수식 스크립트가 없으면 하네스가 검증 전에 MathJax 4.1.3(jsDelivr, SRI 고정)을 `</head>` 앞에 넣음(`harness.py` `ensure_mathjax`). 판을 올리면 `MATHJAX_SRC`·`MATHJAX_SRI` 둘 다 바꿀 것(해시 계산 명령은 주석). CDN 이 막힌 환경이면 수식이 원문으로 보임
- **자주 쓰는 지시(템플릿)**(12-27): 새 실행·모델 비교 양식 "📋 템플릿"·"＋ 지금 지시 저장" — 지시 + 만들 것 종류(웹 페이지·시각화·SPA 프레임워크·Java, 한/여러 페이지)를 이름 붙여 저장·검색·적용. `GET/POST/DELETE /api/templates`(`lib/templates.ts`), PostgreSQL 이면 `nch_templates`, 아니면 `VIZ_ROOT/.viz-templates.json`. 고치기·지우기는 만든 사람 또는 전체 관리자
- **모델 통계**(12-27): `/stats`(왼쪽 메뉴 📈) — 이 PC 실행 기록(events.jsonl)에서 모델별 맡은 실행·성공률·첫 시도 통과·평균 통과 회차·모델 시간·승격 수·종류별 통과를 기간·종류로 집계(`GET /api/stats?days=&mode=`, `lib/model-stats.ts`). 다른 기기 기록은 합계에만
- **마이그레이션 고객용 보고서**(12-27): 진단 상세의 "고객용 보고서 PDF"·"보기 (HTML)" — `report?format=pdf|html`. 표지·요약(전환 난이도·핵심 숫자·자동 변환 가능)·진행 결과·상세·부록의 A4 문서(`lib/migration-report-html.ts`), PDF 는 루트 `report-pdf.js`(Playwright, JS·네트워크 막음). 한국어만
- **GitHub 브랜치로 내보내기**(12-27): 환경설정 → GitHub(전체 관리자)에서 저장소(https://github.com/owner/repo)·기준 브랜치·fine-grained 토큰(그 저장소 Contents: Read and write)·커밋 작성자 등록 → 실행 상세·마이그레이션 단계의 "⇪ GitHub 브랜치로". 항상 새 브랜치만 만들고 PR 은 GitHub 에서(링크 제공). 실행은 결과 묶음을 폴더에 커밋, 마이그레이션은 원본 대비 .patch 를 git apply(안 맞으면 실패). 설정·토큰은 `VIZ_ROOT/.viz-git.json`(git 제외), 코드 `lib/github.ts`. 서버에 git 필요
- **마이그레이션 시작 화면 안내**(12-26): `/migrate` 아래 "진단 목표별 작업 안내" 카드(`components/MigrateGuide.tsx`) — 목표마다 진단에서 찾는 것·자동으로 바꾸는 것·이어지는 탭, 고른 목표는 강조. 규칙을 바꾸면 이 안내 문구도 함께 고칠 것
- **코드 어시스턴트 ① 묻기**(12-31): 왼쪽 메뉴 "작업 › 🧩 코드 어시스턴트"(`/assist`, 전체 관리자만 — 고객 소스라 마이그레이션과 같음). 프로젝트 압축(zip·tar·tar.gz·tgz, 200MB)을 올리거나 마이그레이션 진단의 결과(원본·변환·고친 결과 등)를 가져오면 `assist-extract.py` 가 소스 파일만 풂(빌드 폴더·바이너리·1MB 초과·위험한 경로·링크 건너뜀, cp949 이름 복원). 왼쪽 파일 목록(이름 거르기·내용 검색·체크로 최대 8개 고르기·줄 번호 보기), 오른쪽 대화: 고른 파일 + (켜면) 질문 낱말로 자동으로 고른 파일을 로컬 Ollama 모델이 읽고 답함 — 낱말 드묾(idf)·파일 이름 점수, 한국어 개발 용어 → 영어 낱말 사전, 긴 파일은 앞부분 + 낱말 나온 줄 앞뒤만. 읽을 양 적게(8천 자·파일 3개)·보통(1만 4천 자·5개)·많이(2만 2천 자·6개), 답은 쓰이는 대로 보임·멈추기, 답 속 `경로:줄`·`파일의 n줄` 은 눌러서 그 줄 보기, 대화 저장(`assist/<id>/chats`, git 제외). 묻기는 코드를 실행하지 않음, 한 번에 질문 하나(서버 전체).
- **코드 어시스턴트 자체 보강 1단계**(01-01): 모든 질문에 **프로젝트 요약 카드**(빌드 파일 등에서 규칙으로 — 파일 칸 위 '📋 프로젝트 요약'), 모델이 답할 수 없으면 **더 읽기**(모델이 요청한 파일·답에서 말한 파일·다음 후보를 넣고 다시, 최대 2회). 평가: `node regress/assist-eval.js`(고정 예제, 틀리면 종료 코드 1 — 파일 고르기 규칙을 바꾸면 꼭 돌릴 것) · `node regress/assist-eval.js --project assist/<id>`(더 읽기로 모인 실제 질문)
- **코드 어시스턴트 지속 교정 C단계 — 모델 고르기**(01-01): 모델 선택 **🤖 자동** — 질문 종류(버전·설정값·위치·동작 설명·그 밖)별 성적(대화 기록 + 재평가, 최근 30건)에서 충분히 좋고(최고에서 10%p 안) 가장 빠른 모델, 자료가 모자라면 기본 모델. 맨 위 **📊 모델 성적**. 자료 모으기: `node regress/assist-eval.js --real --models qwen2.5-coder:3b,qwen2.5-coder:7b`
- **코드 어시스턴트 지속 교정 B단계**(01-01): 화면 맨 위 **🔤 용어 사전** — 확인된 답에서 '한국어 ↔ 코드 낱말' 후보를 찾아 올리고(외래어 소리 비교·질문 2개 이상), 승인한 짝만 모든 프로젝트의 파일 고르기에 씀. 파일 칸 **🧪 재평가** — 정정 메모·모인 질문을 실제 모델로 다시(지난번 대비). 명령: `node regress/assist-eval.js --real [--project assist/<id>] [--variants current,strict] [--save-baseline]`(밤에 작업 스케줄러·cron 으로 돌리면 자동 재평가)
- **코드 어시스턴트 지속 교정 A단계**(01-01): 답마다 '✎ 정답 알려 주기' → 프로젝트의 **확인된 사실**로 저장해 비슷한 질문에 함께 넣음(파일 칸 '📌 확인된 사실'), **근거 인용 확인**(기본 켬) — 답한 뒤 근거 줄을 그대로 옮겨 적게 해 실제 파일과 대조, 없으면 '⚠️ 인용 확인 안 됨' + 더 읽기(해석이 맞는지는 보장하지 않음)
- **코드 어시스턴트 자체 보강 2단계 — 실패에서 배우기**(01-01): 답마다 👍/👎, 더 읽기로 답을 얻거나 파일을 직접 골라 다시 물어 답을 얻으면 '질문 → 파일'을 프로젝트별로 배워 비슷한 질문에서 먼저 고름(파일 칸 '🧠 배운 것'에서 보고 지움, `assist/<id>/learned.json`)
- **코드 어시스턴트 ② 고치기**(12-31): 대화 칸 "✎ 고치기" — 고른 파일(1~6개)을 `assist-edit.py` 가 원본 복사본에서 aider 로 고치고 빌드로 확인(빌드 실패면 오류를 넘겨 다시, 1~5회), 선택으로 테스트. 빌드 대상: Java(Maven·Gradle) · Node(package.json — `assist-node-build.py`: `npm ci`/`npm install --ignore-scripts` 후 `npm run build` 또는 `tsc --noEmit` 또는 `node --check`, 테스트는 `npm test`, 01-01). 빌드 방식은 마이그레이션 빌드 확인 설정(컨테이너, 또는 이 PC 빌드 + 실행마다 신뢰 확인), 없으면 빌드 없이 고치고 ⚠️. 결과 카드에서 파일별 diff·.patch 받기·**프로젝트에 반영**(빌드 실패 결과는 반영 불가, 원본 압축은 그대로)·**⇪ GitHub 브랜치로**(체크한 파일의 .patch 를 기준 브랜치에 적용해 새 브랜치로 push, 프로젝트가 저장소 하위 폴더에 있으면 "저장소 안 프로젝트 폴더" 지정, 빌드 실패 결과는 불가). 직접 실행: `python assist-edit.py 원본.zip --tree assist/<id>/tree --out dir --request-file req.txt --files a.java,b.java --model ollama/qwen2.5-coder:7b --mode container|local|none [--tests] [--rounds 3]`
- **HTML 품질 검사**(12-26): 고급 설정 "품질 검사"(기본 켬 — 끄면 하네스 `--no-quality`, 실행 기록 `noQuality`). 문법·접근성·768px 넘침은 실패로 고치게 하고, 제목 구조·터치 크기·대비·글자 크기는 점수(경고)만. 명세가 있으면 명세 문구가 결과물에 있는지 대조(없으면 실패 + "빠진 것 추가" 지시). 단계 목록 "품질 n점·명세 문구 a/b", 실행 상세 "품질 검사" 카드. 다시 실행·이어서 수정·모델 비교도 같은 설정
- **웹 페이지 동작 테스트**(12-26): 웹 페이지·시각화·여러 페이지 사이트에서도 "동작 테스트로 확인"(기본 끔) — SPA 와 같은 `app.test.js` 형식, 화면 검사 통과 뒤 첫 화면에서 실행(여러 페이지는 링크로 이동), 외부 요청(CDN) 허용 `spa-test.js --allow-net`
- **여러 페이지 사이트**(12-26): 만들 것 "웹 페이지" 옆 **한 페이지 | 여러 페이지** 칸(12-26 고급 설정 체크박스에서 옮김, 마지막 선택 기억, 지시에 "소개·문의 페이지" 등이 있으면 바꾸기 제안) → 하네스 `--multi-page`. index.html + 다른 .html·.css·.js(최대 20개), 모든 페이지 검사·링크 검사(없는 파일·첫 화면에서 못 가는 페이지). 실행 상세 미리보기 아래 페이지 칩, 미리보기 안 링크를 눌러도 이동(시도별 `site-<사다리>-<시도>/` 사본 — 샌드박스 iframe 에 로그인 쿠키가 안 붙어 CSS·JS 를 합쳐 둠). 다운로드는 사이트 zip
- **종류 표시·다운로드**(12-26): 실행 기록 각 줄에 종류(웹 페이지·시각화·SPA · 프레임워크·Java)와 ⤓ 다운로드, 상세 화면 "⤓ 다운로드"(최종)·"⤓ 이 시도". `GET /api/runs/<id>/download[?file=iter-<사다리>-<시도>.<ext>]` — 웹 페이지·시각화는 HTML, java 는 zip(소스·테스트·README), SPA 는 다시 빌드할 수 있는 프로젝트 zip(+ `dist/index.html`)
- **실행 기록 목록**(12-26): 왼쪽 역순 번호(검색·필터 결과 기준), 각 행에 실행한 관리자 이메일(meta `createdBy`·DB `nch_runs.created_by`, 12-26 이전 기록은 "—"), 검색에 이메일 포함
- **기억하는 설정**(12-26): 만들 것 종류(`viz_kind`, 새 실행·모델 비교 공용)와 실행 기록 한 페이지 개수(`viz_runs_page_size`, 기본 10 · 10/20/50/100)는 브라우저 localStorage 에 저장
- **만들 것 고르기**(12-25): 새 실행·모델 비교의 작업 지시 위 `웹 페이지 · 시각화 · Java` 버튼이 하네스 `--mode`(html·viz·java). 지시 내용과 안 맞으면(예: "자바로 …"인데 웹 페이지) 아래에 바꾸기 제안 — 판별 규칙은 `components/KindPicker.tsx` 의 `detectKind`
- **java 모드 1단계**(12-25): 검증 모드 `java` — 대상은 폴더 없이 `클래스이름.java`(예: `Main.java`). 하네스가 javac 로 컴파일한 뒤 입력 없이 실행해 종료 코드 0 + 출력이 있으면 통과(실행 10초 `HARNESS_JAVA_RUN_TIMEOUT`·메모리 256MB·출력 1MB 제한, JDK 23 이하는 보안 관리자로 파일·네트워크·프로그램 실행 차단 — JDK 24+ 는 차단 없이 실행되니 격리 전엔 믿을 수 있는 작업만). 실행 상세 첫 탭이 "코드·실행 결과"(소스 + 시도별 출력 `out-<사다리>-<시도>.txt`), 이어서 수정도 됨. 참고 이미지·디자인은 숨김. JDK 가 없으면 환경 점검에 경고
  - 순서: 모델별로 묶어서(모델 교체 적음, 기본) / 번갈아. 모두 취소·삭제
- **패치노트** (`/patches`) — 읽기 전용. 글은 NCH 를 만드는 쪽이 따로 관리하고, NCH 는 보여 주기만 한다(`lib/patch-notes.ts`). 버전·분류(새 기능/개선/버그 수정/보안)·배포일·제목·내용, 내용은 글자 그대로(HTML·링크로 만들지 않음), `- ` 로 시작하는 줄은 목록. 한국어 외 화면은 영어 글
  - 읽는 곳: ① 온라인 `VIZ_PATCH_NOTES_URL`(기본 `https://api.noxbly.com/api/public/patches?site=nch`, `off` 로 끔) — NCH 서버가 읽고, 보내는 값은 site·lang·page·size 뿐(설치 번호·판 번호·사용자 정보 없음). https 만·redirect 거부·5초·크기 제한·형식 검사, 목록 6시간 캐시(실패하면 10분 뒤 다시), 본문은 바뀐 글만 다시 받음 ② 동봉 `lib/patch-notes-bundled.json` — 온라인이 꺼져 있거나 닿지 않으면(폐쇄망) 이것만
  - 판 번호: `web/package.json` 의 version 한곳(`lib/version.ts`, 화면 아래에 표시). 설치된 판보다 새 글은 "새 판" 표시(비교는 NCH 안에서만). 판을 낼 때 `node scripts/export-patch-notes.js` 로 동봉본을 새로 만든다
- **환경설정** (`/settings`) 
  - 상태 한 줄: 기록 저장(DB/파일)·Ollama·받은 모델·aider·내 등급 — 12-25부터 타일을 누르면 해당 탭으로. 탭: 화면·언어(`#appearance`)·실행 환경(`#env`, 환경 점검+Ollama 모델)·DB 저장(`#db`)·접속 허용 IP(`#access`)·GitHub(`#github`)
  - **모델 관리** (실행 환경 탭, 2026-12-25 — 받기·지우기·순서 변경은 전체 관리자만)
    - 받기: 추천 목록(qwen2.5-coder 1.5b/7b/14b·gemma4:12b, 비전 qwen2.5vl:7b — 크기·라이선스·이 PC 메모리로 쓸 만한지·디스크 공간 표시. qwen2.5-coder:3b 는 연구·평가용 라이선스라 "상업 사용 불가"로 표시하고 받기 전에 확인) 또는 이름 직접 입력(`이름[:태그]`·`네임스페이스/이름[:태그]`만, `hf.co/…` 같은 주소는 거부). 웹 서버가 Ollama `/api/pull` 을 대신 호출하고 진행률은 SSE(`/api/models/pull/events`) — 화면을 떠나도 계속, 한 번에 하나, 취소 가능(받던 조각은 다음에 이어 받음). 추천 목록 모델은 받기 전에 모델 폴더 남은 공간 확인(`OLLAMA_MODELS` → Windows 사용자 환경변수 → `~/.ollama/models` 중 실제 모델이 든 곳)
    - 지우기: 모델 카드의 ✕ (`POST /api/models/delete`). 받는 중이거나 그 모델을 쓸 수 있는 실행이 대기·진행 중이면 거부, 기본 순서에 든 모델이면 경고
    - 기본 모델 순서: ↑↓✕·받은 모델 추가 후 저장 → NCH 폴더의 `.viz-harness.json`(이 PC 전용, git 제외). harness.py 도 이 파일을 읽어 `--ladder` 없이 실행되면(실행 양식에서 모델 순서를 비운 경우) 이 순서를 씀. "하네스 기본값으로" = 파일 삭제 → harness.py 의 `CODER_LADDER`. 순서에 있는데 안 받은 모델은 그 자리에서 "받기"
    - 비전 모델 경고 줄에 "받기" 버튼
    - **모델 폴더 경로** (12-25): PC·맥마다 다른 Ollama 모델 폴더를 "경로 변경"으로 지정 → `.viz-harness.json` 의 `ollamaModelsDir`(이 PC 전용). 지정 안 하면 자동 찾기(서버 `OLLAMA_MODELS` → Windows 사용자 환경변수 → `~/.ollama/models` 중 실제 모델이 든 곳). 폴더의 manifests 를 읽어 Ollama 목록(`/api/tags`)과 같은지 표시(같음/일부만/아님/폴더 없음), 저장 전 "점검", "자동 찾기로" 되돌리기. ⚠️ NCH 가 보는 위치(디스크 공간 확인·일치 점검)일 뿐 Ollama 의 저장 위치를 옮기지 않음 — Ollama 쪽 변경 방법(Windows 앱 Model location/환경변수, macOS 앱 설정/`launchctl setenv`, Linux systemd)을 화면에 안내. API `GET/PUT /api/settings/ollama-dir`(`?check=<경로>` 미리 점검)
  - **화면·언어**: 테마(시스템 설정 따르기/다크/화이트)·언어 — 바로 적용, 이 브라우저(localStorage `viz_theme`·`viz_lang`)에 저장
  - **DB 저장**: 전체 관리자만. PostgreSQL(선택 — 여럿이 함께 쓸 때). 환경 변수(`VIZ_DB_*`, `web/.env.local` 포함)로 설정돼 있으면 읽기 전용, 아니면 화면에서 입력(호스트·포트 기본 5432·사용자·비밀번호·DB 이름 기본 `nch`·암호화 off/require/verify) → 실제 접속 확인 후 `VIZ_ROOT/.viz-db-config.json`(git 제외, 비밀번호 평문)에 저장하고 재시작 없이 DB 모드로 전환. 호스트·포트·사용자·암호화 방식을 바꾸면 비밀번호 재입력 필수(기존 비밀번호가 다른 서버나 암호화 없는 연결로 새는 것 방지). `scripts/useradd.js` 도 같은 파일을 읽음
  - **접속 허용 IP**: 전체 관리자만. 외부 주소(`VIZ_PUBLIC_HOSTS`)로 들어올 수 있는 IP·대역(IPv4 /8, IPv6 /16 보다 좁게) — 아래 "외부 주소로 열기"
- **환경 점검**: 2026-12-24 별도 메뉴를 없애고 **환경설정** 화면 아래쪽으로 옮김(Python·aider·Playwright·Ollama 연결, 하네스 기본 모델·비전 모델을 받았는지). 예전 `/env` 주소는 `/settings#env` 로 넘어감

- **로그인** (`/login`) — 등급은 둘 — **전체 관리자**(`full`)와 **관리자**(`normal`). 계정 관리 화면(`/admins`)에서 추가할 때 고르거나 목록에서 바꿈(`PATCH /api/admins/<아이디>` `{role}`). 계정 추가·삭제·등급 변경·다른 계정 비밀번호 변경은 전체 관리자만, 관리자는 자기 비밀번호만. 자기 계정의 등급 변경과 삭제, **마지막 남은 전체 관리자**의 삭제·낮추기는 막음(🔒 고정 표시). 계정 추가·비밀번호 변경 때는 비밀번호를 두 번 입력해 확인(12자 이상, 기본 비밀번호 금지). 로그인 안 하면 모든 페이지가 `/login?next=…`로, `/api/*`(로그인 자체는 빼고)는 401 로 막힘
  - **기본 계정·첫 로그인**: 계정이 하나도 없으면 처음 시작할 때 `root` / `root1234!` 를 전체 관리자로 만든다. 이 계정으로 로그인하면 비밀번호 변경 화면(`/change-password`, `POST /api/auth/password`)만 열리고 다른 메뉴·API 는 403, **바꾸기 전에는 이 PC(127.0.0.1)에서만** 로그인·사용 가능(외부 주소로는 로그인부터 거부). 바꾸면 새 세션으로 바로 이어 감. 세션 토큰에 "바꿔야 함" 표시(`pw`)를 넣어 미들웨어가 막음
  - **비밀번호를 잊으면**(서버에서): `cd web && node scripts/useradd.js <아이디>` (두 번 가려 입력) 또는 `--password <값>`(확인 없이 바로, 스크립트용). `--full` 은 전체 관리자로, `--delete` 로 삭제(마지막 전체 관리자는 못 지움)
  - 계정 저장: PostgreSQL 이 설정돼 있으면 `nch_users` 표, 아니면 `VIZ_ROOT/.viz-users.json` 파일(비밀번호는 PBKDF2-SHA256 60만 회 해시만, git 제외)
  - 세션 쿠키(`viz_session`, 8시간)는 `VIZ_SESSION_SECRET` 로 서명 — `web/.env.local` 에 넣어 둔다(PC마다 따로). 지우거나 바꾸면 로그인해 있던 사람 전부 로그아웃
  - 같은 아이디로 10분 안에 5번 틀리면 10분 동안 잠김(서버 메모리 — 재시작하면 풀림)

## 보안

127.0.0.1 에만 열림. Host 가 로컬이 아니면 403(외부 주소 제외), GET 외 요청은 Origin 이 같은 주소여야 함(CSRF 방지). 로그인 안 하면 페이지·API 모두 막힘(위 "로그인" 참고).

### 외부 주소로 열기

기본은 이 PC 전용이다. `VIZ_PUBLIC_HOSTS` 에 적은 주소(예: `nch.example.com`)로 nginx 같은 앞단이 넘겨준 요청도 받는다.
그 주소로 온 요청은 **로그인보다 먼저** 환경설정 → 접속 허용 IP 에 있는지 확인한다(`lib/ip-allow.ts`, 파일 `VIZ_ROOT/.viz-ip-allow.json` + 환경 변수 `VIZ_ALLOWED_IPS`).

- 허용 안 된 IP: 페이지·`/api/*` 모두 403(안내 문구)
- **목록이 비어 있으면 외부 주소 요청은 전부 차단**(끄는 길 없음 — 요청 한 번으로 로컬 프로세스를 띄우는 앱이라)
- 미들웨어(엣지)는 파일을 못 읽으므로 같은 서버의 `/api/internal/ip-check` 에 묻는다(`http://127.0.0.1:$PORT`, 세션 키로 만든 서명 `X-Nch-Internal` — 이 PC·서명이 맞을 때만 답함). 결과는 허용 60초·막힘 10초 기억 → 추가는 10초, 삭제는 1분 안에 반영. 물을 수 없으면 최근 결과를 10분까지 쓰고, 없으면 차단
- 접속자 IP 는 앞단이 넣는 `X-Real-IP` 만 믿는다(`X-Forwarded-For` 는 안 믿음). 없으면 차단
- 쓰기 요청의 Origin 은 그 주소와 정확히 같아야 함
- 이 PC(localhost)로 연 요청은 IP 를 확인하지 않는다
- 기본 비밀번호 그대로인 계정은 외부 주소로 로그인할 수 없다

nginx 예(서버는 계속 127.0.0.1:9999 에만 띄운다):

```nginx
location / {
    proxy_pass http://127.0.0.1:9999;
    proxy_set_header Host $host;                 # nch.example.com 그대로 (포트 없이)
    proxy_set_header X-Real-IP $remote_addr;     # 접속자 IP — 허용 여부는 이 값으로만 확인(없으면 차단, X-Forwarded-For 는 안 믿음)
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;  # https 면 로그인 쿠키에 Secure
    proxy_http_version 1.1;                      # 실행 로그 실시간(SSE)
    proxy_buffering off;
}
```

## 환경변수

설정은 `web/.env.local`(git 제외)에 둔다. 항목과 설명은 [.env.example](.env.example) 참고 — 새 PC에서는 `cp .env.example .env.local` 후 값을 채운다. `scripts/useradd.js` 도 같은 파일을 읽는다.

| 이름 | 기본값 | 설명 |
|---|---|---|
| `VIZ_SESSION_SECRET` | (필수, `.env.local` 에 직접 넣음 — 생성 명령은 `.env.example`) | 로그인 세션 쿠키 서명 키(미들웨어 내부 확인 서명에도 씀) |
| `VIZ_ROOT` | `..` | harness.py·verify.js·`.viz-*.json` 이 있는 폴더 |
| `HARNESS_RUNS_DIR` | `$VIZ_ROOT/runs` | 실행 기록 폴더 |
| `HARNESS_VISION_TIMEOUT` | 900 | 비전 모델(참고 이미지 해석) 1회 제한(초). 실행마다 고급 설정의 "비전 모델 제한"으로도 바꿈. CPU 전용 PC 측정: 1360×860 이미지 약 7분 |
| `HARNESS_PYTHON` | Windows `python`, 그 외 `python3` | 파이썬 실행 파일 |
| `VIZ_DB_HOST`/`VIZ_DB_PORT`/`VIZ_DB_USER`/`VIZ_DB_PASSWORD`/`VIZ_DB_NAME`/`VIZ_DB_SSL` | (없으면 파일로), 5432, —, —, `nch`, `off` | PostgreSQL 에 저장할 때 — 아래 "PostgreSQL 저장" |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama 주소(환경 점검 화면·harness.py). 모델을 다른 서버에 두면 그 주소로. 기본값을 쓸 땐 빈 값으로 두지 말고 줄을 지울 것 |
| `VIZ_PUBLIC_HOSTS` | (없음 = 이 PC 전용) | 외부에서 받을 주소, 쉼표로 여러 개(예 `nch.example.com`) — 위 "외부 주소로 열기" |
| `VIZ_ALLOWED_IPS` | (없음) | 외부 주소 허용 IP·대역(쉼표) — 화면 목록에 더해짐, 화면에서는 읽기 전용 |
| `VIZ_PATCH_NOTES_URL` | `https://api.noxbly.com/api/public/patches?site=nch` | 패치노트 온라인 주소, `off` 로 끔 |
| `VIZ_DENY_HOSTS` | (없음) | 디자인 "사이트 주소에서 가져오기"가 부르지 못하게 할 주소(쉼표) |
| `VIZ_PUBLIC_URL` | (없음) | 알림 속 화면 주소 앞부분 |
| `NEXT_DIST_DIR` | `.next` | 확인용 빌드는 `.next-verify` 로 분리 (dev 서버 캐시와 섞이면 깨짐) |

## PostgreSQL 저장

`VIZ_DB_*`(또는 환경설정 → DB 저장)를 설정하면 계정·실행·모델 비교 기록·템플릿·어시스턴트 대화를 PostgreSQL 에 저장한다(`lib/db.ts`, 접속 풀 5개).
표는 모두 NCH 전용(`nch_*`)이고 **처음 접속할 때 `CREATE TABLE IF NOT EXISTS` 로 스스로 만든다**(`lib/schema.ts` — 따로 실행할 SQL 없음, 다른 서비스와 같이 쓰는 표 없음).
DB 에는 빈 데이터베이스와 그 안에 표를 만들 수 있는 사용자만 준비하면 된다:

```sql
CREATE USER nch WITH PASSWORD '...';
CREATE DATABASE nch OWNER nch;
```

| 표 | 내용 |
|---|---|
| `nch_users` | 계정(아이디·비밀번호 해시·등급·첫 로그인 변경 필요 여부) |
| `nch_runs` · `nch_batches` | 실행·모델 비교의 메타(상태·설정) |
| `nch_run_files` | 실행이 만든 결과 파일(바이트 그대로, `BYTEA`) |
| `nch_templates` | 자주 쓰는 지시 |
| `nch_assist_chats` | 코드 어시스턴트 대화 사본(다른 PC 에서 보기) |

로그·실시간 진행(`events.jsonl`, `aider-*.log`, `msg-*.txt`, 스크린샷)은 계속 `runs/<id>/` 파일로만 둔다 — 원본이 파일이고, 진행 중 매 줄마다 DB에 쓰면 트래픽만 커지기 때문. DB 쓰기가 실패해도(접속 끊김 등) 실행 자체는 멈추지 않는다(최선 노력).

### 생성된 결과물(파일 내용) 자체도 DB에

실행이 끝나면(성공·실패 모두) `work/`(작업 폴더) 전체와 시도별 스냅샷(`iter-<사다리>-<시도>.ext`, "바뀐 부분 비교" 화면이 쓰는 것과 같은 파일)을 `nch_run_files` 표에 파일 하나당 한 행씩 바이트 그대로 올린다(`lib/runs.ts`의 `collectGeneratedFiles()` → `vizdb.upsertRunFiles()`):

- **단일 html**: `work/index.html` 한 행
- **SPA·다중 파일**: 파일마다 `work/css/app.css`, `work/js/app.js`처럼 상대 경로(`rel_path`)를 그대로 키로 써서 각각 한 행
- **압축 파일(zip 등)**: 바이너리 파일 하나로 취급해 내용 그대로 저장
- `node_modules`·`.git` 폴더와 10MB 넘는 파일은 건너뜀, `meta.json`·`events.jsonl`·로그·스크린샷·참고 이미지는 "생성된 결과물"이 아니라서 제외

실행 상세 화면의 다운로드 경로(`/api/runs/<id>/files/<경로>`)는 **로컬 파일을 먼저 찾고, 없으면 이 DB 사본으로 대신 내려준다**(`lib/runs.ts`의 `readFile()`). 실행 기록을 지우면 이 파일 행들도 같이 지워진다.
