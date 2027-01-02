#!/bin/bash
# NCH macOS 터미널 설치 — 서명 없는 앱이라도 "확인되지 않은 개발자" 창 없이 설치·실행됨
# (curl 로 받은 파일에는 macOS 의 "인터넷에서 받은 파일" 표시가 붙지 않기 때문)
#
#   curl -fsSL https://raw.githubusercontent.com/noxbly/NoxblyComplexHarness/main/packaging/macos/install.sh | bash
#
# 설치 위치: /Applications/NCH.app (Finder 의 "응용 프로그램") — 그 폴더에 쓸 수 없는 계정이면 ~/Applications/NCH.app
#           NCH_INSTALL_DIR 로 바꿀 수 있음 · 데이터: ~/Library/Application Support/NCH
# 같은 명령을 다시 실행하면 최신 판으로 바뀜(데이터는 그대로). 지우려면 NCH.app 을 휴지통으로.
set -euo pipefail

case "$(uname -m)" in
  arm64) ARCH=arm64 ;;
  x86_64) ARCH=x64 ;;
  *) echo "지원하지 않는 CPU: $(uname -m)"; exit 1 ;;
esac
BASE="${NCH_RELEASE_BASE:-https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download}"
FILE="nch-macos-$ARCH.tar.gz"
SYS_DIR=/Applications
USER_DIR="$HOME/Applications"
if [ -n "${NCH_INSTALL_DIR:-}" ]; then
  DEST="$NCH_INSTALL_DIR"
elif [ -w "$SYS_DIR" ] && { [ ! -e "$SYS_DIR/NCH.app" ] || [ -w "$SYS_DIR/NCH.app" ]; }; then
  DEST="$SYS_DIR"        # 관리자 계정이면 보통 암호 없이 씀
else
  DEST="$USER_DIR"
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "NCH 내려받는 중 ($ARCH)…"
curl -fL --progress-bar -o "$TMP/$FILE" "$BASE/$FILE"
curl -fsSL -o "$TMP/$FILE.sha256" "$BASE/$FILE.sha256"
( cd "$TMP" && shasum -a 256 -c "$FILE.sha256" )

mkdir -p "$DEST"
# 켜져 있는 NCH 를 끄고 바꿈 (예전 판이 다른 폴더에 있어도 끔)
for d in "$DEST" "$SYS_DIR" "$USER_DIR"; do
  pkill -f "$d/NCH.app/Contents/" 2>/dev/null || true
done
sleep 1
rm -rf "$DEST/NCH.app"
tar -xzf "$TMP/$FILE" -C "$DEST"

# 다른 기본 폴더에 남은 예전 NCH.app 정리 — NCH 가 두 개 보이지 않게 (NCH_INSTALL_DIR 를 준 경우는 건드리지 않음)
OLD=""
for d in "$SYS_DIR" "$USER_DIR"; do
  [ -n "${NCH_INSTALL_DIR:-}" ] && break
  [ "$d" = "$DEST" ] && continue
  [ -d "$d/NCH.app" ] || continue
  if rm -rf "$d/NCH.app" 2>/dev/null; then
    echo "예전 위치의 NCH 를 지웠습니다: $d/NCH.app"
  else
    OLD="$d/NCH.app"
  fi
done

echo
echo "✔ 설치했습니다: $DEST/NCH.app"
echo "  Launchpad·Spotlight 에서 NCH 를 찾아 실행하세요. 처음 로그인: root / root1234!"
echo "  Ollama 가 없으면 https://ollama.com/download 에서 설치하세요."
if [ -n "$OLD" ]; then
  echo "  ⚠ 예전 NCH 가 남아 있습니다(지울 권한 없음): $OLD — Finder 에서 휴지통으로 옮기세요."
fi
if [ "${NCH_NO_OPEN:-}" != "1" ]; then open "$DEST/NCH.app"; fi
