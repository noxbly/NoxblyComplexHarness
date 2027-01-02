# 설치 파일 만들기

비개발자가 내려받아 바로 쓸 수 있는 설치 파일을 만드는 곳입니다. 지금은 **Windows(x64)** 만 있습니다. macOS·Linux 는 이후에 추가합니다.

| 파일 | 하는 일 |
|---|---|
| `launcher/nch-launcher.js` | 바로가기가 부르는 실행기. 데이터 폴더·설정 파일을 만들고, 서버를 127.0.0.1 에서만 켠 뒤 브라우저를 엶 |
| `windows/build.js` | 구성 요소를 받아(SHA-256 확인) 설치 폴더를 꾸미고 Inno Setup 으로 설치 파일을 만듦 |
| `windows/nch.iss` | Inno Setup 스크립트 (관리자 권한 없이 사용자 폴더에 설치, 한국어·영어·중국어·일본어) |
| `windows/nch.ico` | 아이콘 |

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
- 판 태그(`v1.4.1` 등)를 올리면 GitHub Actions(`.github/workflows/windows-installer.yml`)가 같은 빌드를 하고, 설치·실행 시험 뒤 Releases 초안에 올립니다.
- Releases 에는 `NCH-Setup-<판>-x64.exe` 와 판 번호 없는 같은 파일 `NCH-Setup-x64.exe`(각각 `.sha256`)를 올립니다. 게시한 최신 판은 늘 같은 주소로 받을 수 있습니다: https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-Setup-x64.exe
  (초안·시험판(pre-release)은 "최신"에 들어가지 않으므로 게시해야 이 주소가 새 판을 가리킵니다)

## 설치하면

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
