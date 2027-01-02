# NCH — Noxbly Complex Harness

**한국어** · [English](README.en.md) · [中文](README.zh.md) · [日本語](README.ja.md)

**온프레미스 복합 하네스** — 회사 안의 PC나 서버에서 도는 로컬 AI로 코드 생성, 레거시 마이그레이션, 기존 코드 질문·수정, 이미지 디자인을 맡기고, 결과를 사람 대신 **자동으로 검증**하는 도구입니다.

- 모델은 [Ollama](https://ollama.com)와 stable-diffusion.cpp로 이 PC(또는 회사 서버)에서만 돌립니다. 질문과 소스 코드가 회사 밖으로 나가지 않습니다.
- 모델이 만든 결과는 브라우저 검사(Playwright)·빌드·테스트로 확인하고, 실패하면 오류를 다시 모델에 넘겨 고치게 합니다. 그래도 안 되면 더 큰 모델로 넘어갑니다.
- 작은 로컬 모델의 부족한 실력을 "검증 → 수정 → 승격" 반복으로 메우는 것이 핵심입니다.

![PC 한 대 구성](docs/images/2027-01-01-nch-single-pc-architecture.png)

## 화면

디자인 화면(한국어) — 설명으로 시안 여러 장을 그리고, 마음에 드는 것을 고품질로 다시 그리거나 2배·4배로 키웁니다.

[![NCH 디자인 화면](docs/images/2027-01-02-nch-design-ko-preview.png)](docs/images/2027-01-02-nch-design-ko.png)

[전체 화면 보기](docs/images/2027-01-02-nch-design-ko.png)

## 주요 기능

| 메뉴 | 하는 일 |
|---|---|
| **프롬프트** | 말로 지시하면 웹 페이지·SPA(React·Vue·Next)·Java 코드를 만들고, 검증을 통과할 때까지 고칩니다. 이어서 수정, 디자인 프리셋, 참고 이미지, 실행 기록·결과 비교, 모델 비교·통계 |
| **마이그레이션** | 오래된 Java 프로젝트를 진단하고(JDK 21·Spring Boot 3/4 기준), 정해 둔 규칙으로 자동 변환한 뒤 컨테이너에서 빌드·테스트로 확인합니다. 남은 컴파일 오류는 모델로 고치기 |
| **코드 어시스턴트** | 기존 프로젝트(zip·tar)를 올려 질문하면 관련 파일을 골라 읽고 근거 줄과 함께 답합니다. 수정 요청은 복사본에서 고친 뒤 빌드(Maven·Gradle·Node)로 확인하고, `.patch`·GitHub 브랜치로 내보냅니다 |
| **디자인** | 빠른 시안(SD-Turbo) 여러 장 → 고른 것을 고품질(Z-Image Turbo)로. 참고 이미지, 칠한 곳만 다시 그리기·지우기, 2배·4배 키우기 |
| **공통** | 로그인·계정 등급(전체 관리자·관리자), 작업 완료 알림(Discord·Slack·웹훅·이메일), 패치노트, 한국어·영어·중국어·일본어 화면 |

## 구성

```
브라우저 ──▶ web/ (Next.js, 포트 9999) ──▶ harness.py · migrate-*.py · assist-*.py
                                              │
                                              ├─▶ aider ─▶ Ollama (로컬 LLM)
                                              ├─▶ verify.js (Playwright 검증)
                                              ├─▶ Maven · Gradle · Node 빌드 (컨테이너 격리 가능)
                                              └─▶ sd-cli (stable-diffusion.cpp, 이미지)
```

- 혼자 쓸 때는 PC 한 대로 충분합니다.
- 여럿이 쓸 때는 화면·작업 서버와 모델 서버를 나눌 수 있습니다. `OLLAMA_URL`만 바꾸면 모델을 다른 서버로 보낼 수 있습니다. 자세한 그림은 [2대 서버 구성](docs/nch-two-server-architecture.html)을 보세요.

## 준비물

| 필요한 것 | 용도 | 비고 |
|---|---|---|
| Node.js 18 이상 | 웹 화면, 검증(Playwright) | |
| Python 3 | 하네스·마이그레이션·어시스턴트 스크립트 | 3.13 으로 확인 |
| [Ollama](https://ollama.com) | 로컬 LLM | 예: `qwen2.5-coder:1.5b`, `qwen2.5-coder:7b`, `qwen2.5vl:7b`(이미지 해석) — 모두 Apache 2.0. 화면에 모델별 라이선스가 나옵니다(`qwen2.5-coder:3b` 는 연구·평가용이라 회사 업무에 쓸 수 없음) |
| [aider](https://aider.chat) | 모델이 파일을 고치는 도구 | `pip install aider-chat`, PATH 에 있어야 함 |
| Docker 또는 Podman | 마이그레이션·어시스턴트 빌드 격리 | 선택(없으면 전체 관리자가 켠 경우에만 이 PC에서 빌드) |
| JDK 21 · Maven / Gradle | Java 빌드 확인 | 선택 |
| stable-diffusion.cpp(`sd-cli`) | 디자인 메뉴 | 선택, 엔진·모델은 디자인 화면에서 받음 |

메모리는 16GB 이상을 권장합니다. 7B 모델과 이미지 생성을 함께 쓰면 더 필요합니다. 모델이 없어도 **dry-run**으로 화면 흐름은 확인할 수 있습니다.

## 설치와 실행

**Windows 설치 파일**: [최신 판 바로 받기(NCH-Setup-x64.exe)](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-Setup-x64.exe) 또는 [Releases](https://github.com/noxbly/NoxblyComplexHarness/releases)에서 `NCH-Setup-<판>-x64.exe`를 내려받아 실행하면 됩니다(관리자 권한 불필요). Node·Python·aider·검증용 브라우저가 들어 있어 따로 설치할 것은 [Ollama](https://ollama.com/download)뿐입니다. 아직 코드 서명이 없어 SmartScreen 경고가 뜨면 **추가 정보 → 실행**을 누르세요. 만드는 법은 [packaging/README.md](packaging/README.md).

**Linux 설치 파일**(x64): Ubuntu·Debian 은 [nch_amd64.deb](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/nch_amd64.deb)를 받아 `sudo apt install ./nch_amd64.deb` 후 `nch`, 그 밖의 배포판은 [nch-linux-x64.tar.gz](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/nch-linux-x64.tar.gz)를 풀고 `./nch` 를 실행합니다.

**macOS 설치 파일**(Apple Silicon·Intel): 터미널에서 `curl -fsSL https://raw.githubusercontent.com/noxbly/NoxblyComplexHarness/main/packaging/macos/install.sh | bash` 한 줄이면 Finder 의 **응용 프로그램**(`/Applications`)에 설치되고 바로 실행됩니다(그 폴더에 쓸 수 없는 계정이면 `~/Applications`). [Apple Silicon .dmg](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-macOS-arm64.dmg) · [Intel .dmg](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-macOS-x64.dmg)도 있지만, Apple 서명이 없어 처음에 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**를 눌러야 합니다.

소스에서 직접 실행하려면:

```bash
git clone https://github.com/noxbly/NoxblyComplexHarness.git nch && cd nch
npm i && npx playwright install chromium     # 검증용 브라우저(최초 1회)

cd web
npm i
cp .env.example .env.local                   # VIZ_SESSION_SECRET 만은 꼭 채울 것
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # 세션 키 만들기

npm run dev                                  # http://127.0.0.1:9999
# 운영: npm run build && npm start
```

처음 시작하면 기본 계정 **`root` / `root1234!`**(전체 관리자)가 생깁니다. 이 PC에서 로그인하면 비밀번호 변경 화면이 먼저 뜨고, 바꾸기 전에는 다른 메뉴를 쓸 수 없으며 외부 주소로는 로그인할 수 없습니다. 비밀번호를 잊으면 서버에서 `node scripts/useradd.js root` 로 다시 정합니다.

## 주요 설정(`web/.env.local`)

| 이름 | 기본값 | 설명 |
|---|---|---|
| `VIZ_SESSION_SECRET` | (필수) | 로그인 세션 쿠키 서명 키 |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama 주소. 모델 서버를 따로 두면 그 주소로 |
| `VIZ_DB_HOST`·`VIZ_DB_PORT`·`VIZ_DB_USER`·`VIZ_DB_PASSWORD`·`VIZ_DB_NAME`·`VIZ_DB_SSL` | (없음), 5432, `nch`, `off` | 여럿이 함께 쓸 때 계정·실행 기록을 PostgreSQL 에 저장(표는 처음 접속할 때 자동으로 만듦). 비우면 NCH 폴더의 파일로 저장 |
| `VIZ_PUBLIC_HOSTS` | (없음) | 외부 주소로 열 때만. 비우면 이 PC(`localhost`)에서만 접속됨 |
| `VIZ_ALLOWED_IPS` | (없음) | 외부 주소로 들어올 수 있는 IP·대역(쉼표). 화면(환경설정 → 접속 허용 IP)에서도 관리 |
| `VIZ_PATCH_NOTES_URL` | 공개 패치노트 주소 | 패치노트 화면이 새 소식을 읽어 오는 곳. `off` 로 끄면 이 판에 든 패치노트만 보임 |
| `VIZ_ROOT` | `web` 의 상위 폴더 | 하네스 스크립트가 있는 폴더 |

전체 목록과 설명은 [web/.env.example](web/.env.example)과 [web/README.md](web/README.md)에 있습니다.

> 외부 주소로 열 때는 nginx 같은 앞단이 접속자 IP를 `X-Real-IP` 헤더로 넘겨야 합니다. 외부 주소로 온 접속은 환경설정 → 접속 허용 IP 목록에 있는 IP·대역만 통과하고, 목록이 비어 있으면 전부 막힙니다. 이 PC(127.0.0.1)에서 여는 것은 늘 됩니다.

## 폴더 구조

| 경로 | 내용 |
|---|---|
| `harness.py`, `verify.js` | 하네스 본체: 생성 → 검증 → 수정 → 모델 승격 |
| `migrate-*.py` | 마이그레이션 진단·변환·빌드 확인·오류 수정 |
| `assist-*.py` | 코드 어시스턴트 파일 추출·수정·빌드 |
| `security_check.py`, `page-check.js` | 결과물 보안·품질 점검 |
| `web/` | Next.js 14 관리 화면과 API |
| `spa-templates/` | SPA(React·Vue·Next) 시작 틀 |
| `prompts/` | 모델에게 주는 지시문 틀 |
| `regress.py`, `regress/` | 회귀 시험(가짜 모델로 빠르게 / 실제 모델로) |
| `tests/` | 단위 시험 |
| `docs/` | 구성도, 화면 캡처 |

실행 기록(`runs/`), 올린 프로젝트(`assist/`, `migrations/`), 계정·설정 파일(`.viz-*.json`)은 git 에 올라가지 않습니다.

## 시험

```bash
python regress.py fast                           # 가짜 모델로 하네스 흐름만 확인(약 3분)
python regress.py real                           # 실제 모델로(수십 분~1시간)
python -m unittest discover -s tests -p "test_*.py"
node tests/design-url.test.js --offline
cd web && npm run typecheck
```

## 보안 원칙

- 모델이 만든 페이지는 `sandbox` iframe과 `CSP: sandbox` 헤더 안에서만 미리 봅니다. 이 앱의 권한을 쓸 수 없습니다.
- 빌드는 기본으로 컨테이너 안에서 돌립니다. 의존성을 받은 뒤 빌드·테스트 단계는 네트워크를 끊고, 메모리·CPU를 제한하고, 권한을 빼고 실행합니다.
- 외부 주소를 부르는 기능(알림 웹훅, 디자인 참고 주소)은 사설망·메타데이터 주소를 막습니다.
- 질문이나 코드가 밖으로 나가는 Ollama 클라우드 모델은 고르거나 받을 수 없습니다.
- aider가 제안하는 셸 명령은 실행하지 않습니다.
- 기본 계정은 첫 로그인 때 비밀번호를 바꿔야 하고, 바꾸기 전에는 이 PC에서만 쓸 수 있습니다.
- 바깥으로 나가는 연결은 패치노트 읽기 하나뿐입니다(공개 패치노트 주소, 보내는 값은 서비스 이름·언어뿐 — 설치 번호·판 번호·사용자 정보 없음). `VIZ_PATCH_NOTES_URL=off` 로 끌 수 있습니다.

## 문서

- [web/README.md](web/README.md) — 화면별 동작, 설정, DB 구조
- [PC 한 대 구성](docs/nch-single-pc-architecture.html) · [2대 서버 구성](docs/nch-two-server-architecture.html)

## 라이선스

[MIT 라이선스](LICENSE)로 배포합니다. 저작권 표시와 라이선스 문구를 남기면 상업적 사용을 포함해 자유롭게 쓰고 고치고 배포할 수 있으며, 보증은 없습니다.

내려받는 모델(Ollama 모델, SD-Turbo, Z-Image Turbo 등)과 외부 도구(aider, stable-diffusion.cpp, Playwright 등)에는 각자의 라이선스가 따로 적용됩니다. 특히 일부 모델은 상업적 사용에 제한이 있으니 쓰기 전에 확인하세요.

© 2026 NOXBLY R&D
