# NCH — Noxbly Complex Harness

[한국어](README.md) · [English](README.en.md) · [中文](README.zh.md) · **日本語**

**オンプレミス複合ハーネス** — 社内の PC やサーバーで動くローカル AI に、コード生成、レガシー移行、既存コードへの質問・修正、画像デザインを任せ、結果を人の代わりに**自動で検証**するツールです。

- モデルは [Ollama](https://ollama.com) と stable-diffusion.cpp で、この PC（または社内サーバー）の中だけで動かします。質問やソースコードが社外に出ることはありません。
- 生成結果はブラウザ検査（Playwright）・ビルド・テストで確認します。失敗するとエラーをモデルに戻して直させ、それでも駄目ならより大きなモデルに引き継ぎます。
- 中心となる考え方：小さなローカルモデルの力不足を「検証 → 修正 → モデル昇格」の繰り返しで補うことです。

![PC 1 台構成](docs/images/2027-01-01-nch-single-pc-architecture.png)

## 画面

デザイン画面（日本語）— 説明からラフを何枚か描き、気に入ったものを高品質で描き直したり 2 倍・4 倍に拡大したりします。

[![NCH デザイン画面](docs/images/2027-01-02-nch-design-ja-preview.png)](docs/images/2027-01-02-nch-design-ja.png)

[ページ全体を見る](docs/images/2027-01-02-nch-design-ja.png)

## 主な機能

| メニュー | できること |
|---|---|
| **プロンプト** | 言葉で指示すると、Web ページ・SPA（React、Vue、Next）・Java コードを作り、検証に通るまで修正します。続けて修正、デザインプリセット、参考画像、実行履歴と結果比較、モデル比較と統計 |
| **マイグレーション** | 古い Java プロジェクトを診断し（JDK 21・Spring Boot 3/4 が対象）、組み込みルールで自動変換したうえで、コンテナ内のビルドとテストで確認します。残ったコンパイルエラーはモデルで修正 |
| **コードアシスタント** | 既存プロジェクト（zip、tar）をアップロードして質問すると、関連ファイルを選んで読み、根拠の行へのリンク付きで答えます。修正依頼はコピー上で行い、ビルド（Maven、Gradle、Node）で確認したあと `.patch` や GitHub ブランチとして出力します |
| **デザイン** | まず高速な下書き（SD-Turbo）を複数枚、選んだものを高品質（Z-Image Turbo）で描き直します。参考画像、塗った部分だけの描き直し・消去、2 倍・4 倍の拡大 |
| **共通** | ログインとアカウント権限（全権管理者・管理者）、完了通知（Discord、Slack、Webhook、メール）、パッチノート、韓国語・英語・中国語・日本語の画面 |

## 構成

```
ブラウザ ──▶ web/ (Next.js, ポート 9999) ──▶ harness.py · migrate-*.py · assist-*.py
                                              │
                                              ├─▶ aider ─▶ Ollama (ローカル LLM)
                                              ├─▶ verify.js (Playwright 検査)
                                              ├─▶ Maven · Gradle · Node ビルド (コンテナ隔離可)
                                              └─▶ sd-cli (stable-diffusion.cpp, 画像)
```

- 1 人で使うなら PC 1 台で十分です。
- 複数人で使う場合は、画面・ジョブサーバーとモデルサーバーを分けられます。`OLLAMA_URL` を変えるだけでモデルを別サーバーに移せます。図は[サーバー 2 台構成](docs/nch-two-server-architecture.html)をご覧ください。

## 必要なもの

| 必要なもの | 用途 | 備考 |
|---|---|---|
| Node.js 18 以上 | Web 画面、検証（Playwright） | |
| Python 3 | ハーネス・マイグレーション・アシスタントのスクリプト | 3.13 で確認 |
| [Ollama](https://ollama.com) | ローカル LLM | 例：`qwen2.5-coder:1.5b`、`qwen2.5-coder:7b`、`qwen2.5vl:7b`（画像の読み取り）— すべて Apache 2.0。画面にモデルごとのライセンスが表示されます（`qwen2.5-coder:3b` は研究・評価用のため業務には使えません） |
| [aider](https://aider.chat) | モデルがファイルを編集するためのツール | `pip install aider-chat`、PATH に必要 |
| Docker または Podman | マイグレーションとアシスタントのビルド隔離 | 任意（ない場合は、全権管理者が有効にしたときだけこの PC でビルド） |
| JDK 21 · Maven / Gradle | Java のビルド確認 | 任意 |
| stable-diffusion.cpp（`sd-cli`） | デザインメニュー | 任意、エンジンとモデルはデザイン画面からダウンロード |

メモリは 16GB 以上を推奨します。7B モデルと画像生成を同時に使う場合はさらに必要です。モデルがなくても **dry-run** で画面の流れは確認できます。

## インストールと実行

**Windows インストーラー**：[最新版を直接ダウンロード(NCH-Setup-x64.exe)](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-Setup-x64.exe)、または [Releases](https://github.com/noxbly/NoxblyComplexHarness/releases) から `NCH-Setup-<版>-x64.exe` をダウンロードして実行します（管理者権限は不要）。Node・Python・aider・検証用ブラウザーを同梱しているため、別途インストールが必要なのは [Ollama](https://ollama.com/download) だけです。まだコード署名がないため SmartScreen の警告が出た場合は **詳細情報 → 実行** を選んでください。作り方は [packaging/README.md](packaging/README.md)。

**Linux パッケージ**（x64）：Ubuntu・Debian は [nch_amd64.deb](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/nch_amd64.deb) をダウンロードして `sudo apt install ./nch_amd64.deb` の後 `nch`、その他のディストリビューションは [nch-linux-x64.tar.gz](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/nch-linux-x64.tar.gz) を展開して `./nch` を実行します。

**macOS**（Apple Silicon・Intel）：ターミナルで `curl -fsSL https://raw.githubusercontent.com/noxbly/NoxblyComplexHarness/main/packaging/macos/install.sh | bash` を実行すると Finder の **アプリケーション**（`/Applications`）にインストールして起動します（書き込めないアカウントでは `~/Applications`）。[Apple Silicon .dmg](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-macOS-arm64.dmg)・[Intel .dmg](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-macOS-x64.dmg) もありますが、Apple の署名がないため初回は **システム設定 → プライバシーとセキュリティ → このまま開く** が必要です。

ソースから実行する場合：

```bash
git clone https://github.com/noxbly/NoxblyComplexHarness.git nch && cd nch
npm i && npx playwright install chromium     # 検証用ブラウザ（初回のみ）

cd web
npm i
cp .env.example .env.local                   # VIZ_SESSION_SECRET は必ず設定
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # セッションキーの生成

npm run dev                                  # http://127.0.0.1:9999
# 本番：npm run build && npm start
```

初回起動時に既定のアカウント **`root` / `root1234!`**（全権管理者）が作られます。この PC でログインするとまずパスワード変更画面が表示され、変更するまで他のメニューは使えず、外部アドレスからはログインできません。パスワードを忘れたら、サーバーで `node scripts/useradd.js root` を実行して設定し直します。

## 主な設定（`web/.env.local`）

| 名前 | 既定値 | 説明 |
|---|---|---|
| `VIZ_SESSION_SECRET` | （必須） | ログインセッション Cookie の署名キー |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama のアドレス。モデルサーバーを別にする場合はそのアドレス |
| `VIZ_DB_HOST`·`VIZ_DB_PORT`·`VIZ_DB_USER`·`VIZ_DB_PASSWORD`·`VIZ_DB_NAME`·`VIZ_DB_SSL` | （なし）、5432、`nch`、`off` | 複数人で使うとき、アカウントと実行履歴を PostgreSQL に保存（テーブルは初回接続時に自動作成）。空なら NCH フォルダーのファイルに保存 |
| `VIZ_PUBLIC_HOSTS` | （なし） | 外部アドレスで公開するときのみ。空ならこの PC（`localhost`）からのみ接続可能 |
| `VIZ_ALLOWED_IPS` | （なし） | 外部アドレスから入れる IP・範囲（カンマ区切り）。画面（環境設定 → 接続許可 IP）でも管理 |
| `VIZ_PATCH_NOTES_URL` | 公開パッチノートのアドレス | パッチノート画面が新しい情報を読み込む先。`off` にするとこの版に含まれるパッチノートのみ表示 |
| `VIZ_ROOT` | `web` の親フォルダ | ハーネスのスクリプトがあるフォルダ |

全項目と説明は [web/.env.example](web/.env.example) と [web/README.md](web/README.md)（韓国語）にあります。

> 外部アドレスで公開する場合、nginx などの前段が接続元 IP を `X-Real-IP` ヘッダーで渡す必要があります。外部アドレスからの接続は、環境設定 → 接続許可 IP の一覧にある IP・範囲のみ通過し、一覧が空ならすべてブロックされます。この PC（127.0.0.1）で開くのは常に可能です。

## フォルダ構成

| パス | 内容 |
|---|---|
| `harness.py`, `verify.js` | ハーネス本体：生成 → 検証 → 修正 → モデル昇格 |
| `migrate-*.py` | マイグレーションの診断・変換・ビルド確認・エラー修正 |
| `assist-*.py` | コードアシスタントのファイル抽出・修正・ビルド |
| `security_check.py`, `page-check.js` | 結果のセキュリティ・品質チェック |
| `web/` | Next.js 14 の管理画面と API |
| `spa-templates/` | SPA（React、Vue、Next）のひな形 |
| `prompts/` | モデルに渡す指示文のひな形 |
| `regress.py`, `regress/` | 回帰テスト（偽モデルで高速に / 実モデルで） |
| `tests/` | 単体テスト |
| `docs/` | 構成図、画面キャプチャ |

実行履歴（`runs/`）、アップロードしたプロジェクト（`assist/`、`migrations/`）、アカウント・設定ファイル（`.viz-*.json`）は git に含まれません。

## テスト

```bash
python regress.py fast                           # 偽モデルでハーネスの流れだけ確認（約 3 分）
python regress.py real                           # 実モデルで（数十分〜1 時間）
python -m unittest discover -s tests -p "test_*.py"
node tests/design-url.test.js --offline
cd web && npm run typecheck
```

## セキュリティ方針

- モデルが作ったページは、`CSP: sandbox` ヘッダー付きの `sandbox` iframe の中でだけプレビューします。このアプリの権限は使えません。
- ビルドは既定でコンテナ内で実行します。依存関係を取得したあと、ビルドとテストの段階ではネットワークを切断し、メモリと CPU を制限し、権限を外して実行します。
- 外部アドレスを呼び出す機能（通知 Webhook、デザインの参考 URL）は、プライベートネットワークとメタデータのアドレスを遮断します。
- 質問やコードを社外に送る Ollama クラウドモデルは、選択もダウンロードもできません。
- aider が提案するシェルコマンドは実行しません。
- 既定のアカウントは初回ログイン時にパスワードを変更する必要があり、変更するまでこの PC でのみ使えます。
- 外部への接続はパッチノートの読み込みだけです（公開パッチノートのアドレス。送るのはサービス名と言語のみ — インストール番号・版・ユーザー情報は送りません）。`VIZ_PATCH_NOTES_URL=off` で無効にできます。

## ドキュメント

ほとんどのドキュメントは韓国語です。

- [web/README.md](web/README.md) — 画面ごとの動作、設定、DB 構造
- [PC 1 台構成](docs/nch-single-pc-architecture.html) · [サーバー 2 台構成](docs/nch-two-server-architecture.html)

## ライセンス

[MIT ライセンス](LICENSE)で公開しています。著作権表示とライセンス文を残せば、商用利用を含めて自由に使用・改変・配布できます。保証はありません。

ダウンロードするモデル（Ollama のモデル、SD-Turbo、Z-Image Turbo など）と外部ツール（aider、stable-diffusion.cpp、Playwright など）には、それぞれのライセンスが適用されます。商用利用に制限のあるモデルもあるため、使用前に確認してください。

© 2026 NOXBLY R&D
