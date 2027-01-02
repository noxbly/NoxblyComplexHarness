# 설치 파일 만들기

비개발자가 내려받아 바로 쓸 수 있는 설치 파일을 만드는 곳입니다. **Windows(x64)**, **Linux(x64 · .deb·.tar.gz)**, **macOS(Apple Silicon·Intel · .dmg·.tar.gz)** 가 있습니다.

| 파일 | 하는 일 |
|---|---|
| `launcher/nch-launcher.js` | 바로가기가 부르는 실행기. 데이터 폴더·설정 파일을 만들고, 서버를 127.0.0.1 에서만 켠 뒤 브라우저를 엶 |
| `windows/build.js` | 구성 요소를 받아(SHA-256 확인) 설치 폴더를 꾸미고 Inno Setup 으로 설치 파일을 만듦 |
| `windows/nch.iss` | Inno Setup 스크립트 (관리자 권한 없이 사용자 폴더에 설치, 한국어·영어·중국어·일본어) |
| `windows/nch.ico` | 아이콘 |
| `linux/build.js` | Linux 용 — 같은 구성 요소를 받아 `.deb`(Ubuntu·Debian)와 `.tar.gz` 를 만듦 |
| `linux/nch.png` | 아이콘 (시작 메뉴 항목) |
| `macos/build.js` | macOS 용 — `NCH.app` 을 꾸며 ad-hoc 서명한 뒤 `.dmg` 와 `.tar.gz` 를 만듦 (`--arch arm64` / `--arch x64`) |
| `macos/NCH` | `NCH.app` 실행 파일 — 서버를 뒤에서 켜고 "켜졌습니다" 창을 띄움, 켜져 있을 때 다시 실행하면 "NCH 끄기" 창 |
| `macos/install.sh` | 터미널 한 줄 설치 스크립트 |
| `macos/nch.icns` | 아이콘 |
| `../.github/workflows/installers.yml` | 판 태그를 올리면 Windows·Linux·macOS 를 빌드·시험하고 Releases 초안 하나에 올림 |

## Windows 설치 파일 빌드

필요한 것: Windows 10 이상, git, Node 18 이상, 인터넷, [Inno Setup](https://jrsoftware.org/isinfo.php) 7 이상(6에는 중국어 간체 언어 파일이 없음)

```powershell
# Inno Setup 을 흔하지 않은 곳에 설치했다면 ISCC 환경 변수로 지정
$env:ISCC = 'D:\tools\Inno Setup 7\ISCC.exe'
node packaging/windows/build.js
# → dist/NCH-Setup-<판>-x64.exe 와 .sha256
```

- 판 번호는 `web/package.json` 의 `version` 을 씁니다.
- 내려받은 구성 요소는 `dist/cache` 에 남아 다음 빌드부터는 다시 받지 않습니다.
- `--no-installer` 를 붙이면 `dist/stage/NCH`(설치될 폴더 모양)까지만 만듭니다.
- 판 태그(`v1.4.1` 등)를 올리면 GitHub Actions(`.github/workflows/installers.yml`)가 Windows·Linux·macOS 를 빌드하고, 설치·실행 시험을 모두 통과하면 Releases 초안 하나에 올립니다.
- Releases 에는 `NCH-Setup-<판>-x64.exe` 와 판 번호 없는 같은 파일 `NCH-Setup-x64.exe`(각각 `.sha256`)를 올립니다. 게시한 최신 판은 늘 같은 주소로 받을 수 있습니다: https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-Setup-x64.exe
  (초안·시험판(pre-release)은 "최신"에 들어가지 않으므로 게시해야 이 주소가 새 판을 가리킵니다)

## Linux 설치 파일 빌드

필요한 것: Linux x64(glibc, 예: Ubuntu 22.04 이상), git, Node 18 이상, tar·xz, dpkg-deb, 인터넷

```bash
node packaging/linux/build.js
# → dist/nch_<판>_amd64.deb · dist/nch-<판>-linux-x64.tar.gz (각각 .sha256)
```

- Python 은 [python-build-standalone](https://github.com/astral-sh/python-build-standalone)(옮겨 써도 되는 Linux 용 Python)을 씁니다.
- `--no-package` 를 붙이면 `dist/stage-linux/nch` 까지만 만듭니다.

### Linux 에 설치하면

| 형식 | 설치 | 위치 |
|---|---|---|
| `.deb` (Ubuntu·Debian) | `sudo apt install ./nch_<판>_amd64.deb` — Chromium 이 쓰는 시스템 라이브러리도 함께 설치 | 프로그램 `/opt/nch`, 실행 명령 `nch`, 시작 메뉴 **NCH** |
| `.tar.gz` | 아무 곳에나 풀고 `./nch` 실행 | 푼 폴더 |

- 데이터는 사용자마다 `~/.local/share/nch` 에 둡니다(`nch.env` 설정, 계정·실행 기록, `logs/nch.log`). 제거해도 남습니다.
- `nch` 를 실행한 터미널을 닫거나 Ctrl+C 를 누르면 NCH 가 꺼집니다.
- `.tar.gz` 는 Chromium 용 시스템 라이브러리를 직접 설치해야 할 수 있습니다(Ubuntu 24.04 예):
  `sudo apt install libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcups2t64 libgbm1 libnss3 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libpango-1.0-0 libcairo2`
- Linux 는 코드 서명이 필요 없습니다. 파일 확인은 `sha256sum -c nch_<판>_amd64.deb.sha256`.
- 판 번호 없는 고정 주소: `releases/latest/download/nch_amd64.deb` · `releases/latest/download/nch-linux-x64.tar.gz`

## macOS 설치 파일 빌드

필요한 것: macOS 13.5 이상, Xcode 명령줄 도구(`xcode-select --install`), git, Node 18 이상, 인터넷

```bash
node packaging/macos/build.js               # 이 Mac 의 CPU 용
node packaging/macos/build.js --arch x64    # Intel 용 (Intel Mac 에서)
# → dist/NCH-<판>-macOS-<arch>.dmg · dist/nch-<판>-macos-<arch>.tar.gz (각각 .sha256)
```

- **Apple 서명·공증은 하지 않습니다**(Apple Developer Program 연 99달러 필요). Apple Silicon 은 서명 없는 실행 파일을 막으므로 ad-hoc 서명(`codesign -s -`)만 합니다.

### macOS 에 설치하면

| 방법 | 설치 | 처음 실행할 때 |
|---|---|---|
| **터미널 한 줄**(추천) | `curl -fsSL https://raw.githubusercontent.com/noxbly/NoxblyComplexHarness/main/packaging/macos/install.sh | bash` | 경고 없이 바로 실행 (curl 로 받은 파일에는 "인터넷에서 받은 파일" 표시가 붙지 않음). 설치 위치는 `/Applications`, 그 폴더에 쓸 수 없는 계정이면 `~/Applications` — 다른 쪽에 남은 예전 NCH.app 은 지움. `NCH_INSTALL_DIR=<폴더>` 로 바꿀 수 있음 |
| `.dmg` | 열어서 `NCH` 를 `Applications` 로 끌어다 놓기 | ⚠️ "확인되지 않은 개발자" 창 → **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기** (macOS 15 부터 Control+클릭 우회 안 됨) |

- 실행하면 브라우저에 `http://127.0.0.1:9999` 가 열리고 "NCH 가 켜졌습니다" 창이 뜹니다([확인]을 눌러도 계속 켜져 있음). 끄려면 NCH 를 한 번 더 실행해 **NCH 끄기** 를 누릅니다.
- 데이터는 `~/Library/Application Support/NCH` 에 있고, 앱을 지워도 남습니다.
- 지원: macOS 13.5 이상(Node 24 기준). Apple Silicon 은 `arm64`, Intel 은 `x64` 판.
- 판 번호 없는 고정 주소: `releases/latest/download/NCH-macOS-arm64.dmg` · `NCH-macOS-x64.dmg` · `nch-macos-arm64.tar.gz` · `nch-macos-x64.tar.gz`

## Windows 에 설치하면

| 위치 | 내용 |
|---|---|
| `%LOCALAPPDATA%\Programs\NCH` | 프로그램 (Node · Python + aider · Chromium · NCH). 새 판을 설치하면 통째로 바뀜 |
| `%LOCALAPPDATA%\NCH` | 데이터 (`nch.env` 설정, 계정·실행 기록·받은 도구, `logs\nch.log`). 새 판을 설치해도 그대로. 제거할 때 지울지 물어봄 |

- 시작 메뉴의 **NCH** 를 누르면 창이 하나 뜨고 브라우저로 `http://127.0.0.1:9999` 가 열립니다. 그 창을 닫으면 NCH 가 꺼집니다.
- 처음 로그인은 `root` / `root1234!` 이고, 로그인하면 바로 암호를 바꾸게 됩니다.
- **Ollama 와 모델은 들어 있지 않습니다.** [Ollama](https://ollama.com/download) 를 설치한 뒤 NCH 환경설정 → 모델 관리에서 받으세요.
- Java 모드는 JDK 17 이상을 따로 설치해야 합니다.

### 코드 서명

아직 서명하지 않았습니다. 처음 실행할 때 Windows SmartScreen 이 "Windows의 PC 보호" 경고를 띄우면 **추가 정보 → 실행** 을 누르세요. 내려받은 파일이 맞는지는 Releases 의 `.sha256` 값과 비교해 확인할 수 있습니다.

```powershell
Get-FileHash .\NCH-Setup-1.4.0-x64.exe -Algorithm SHA256
```
