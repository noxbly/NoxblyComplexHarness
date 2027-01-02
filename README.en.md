# NCH — Noxbly Complex Harness

[한국어](README.md) · **English** · [中文](README.zh.md) · [日本語](README.ja.md)

**An on-premises all-in-one AI harness** — hand code generation, legacy migration, questions and fixes on existing code, and image design to local AI running on a PC or server inside your company, and let the tool **verify the results automatically** instead of a person.

- Models run only on this PC (or a company server) with [Ollama](https://ollama.com) and stable-diffusion.cpp. Questions and source code never leave the company.
- Results are checked with browser tests (Playwright), builds and unit tests. On failure, the errors are fed back to the model to fix. If it still fails, a larger model takes over.
- The core idea: make up for the limits of small local models with a "verify → fix → escalate" loop.

![Single-PC setup](docs/images/2027-01-01-nch-single-pc-architecture.png)

## Screenshot

Design screen (English) — draw several quick drafts from a description, then redraw the one you like in high quality or upscale it 2× / 4×.

[![NCH design screen](docs/images/2027-01-02-nch-design-en-preview.png)](docs/images/2027-01-02-nch-design-en.png)

[View the full page](docs/images/2027-01-02-nch-design-en.png)

## Features

| Menu | What it does |
|---|---|
| **Prompt** | Describe what you want and it builds web pages, SPAs (React, Vue, Next) or Java code, fixing them until verification passes. Continue editing, design presets, reference images, run history and result comparison, model comparison and statistics |
| **Migration** | Diagnoses old Java projects (targeting JDK 21 and Spring Boot 3/4), converts them with built-in rules, then verifies with a build and tests inside a container. Remaining compile errors can be fixed by a model |
| **Code Assistant** | Upload an existing project (zip, tar) and ask questions; it picks and reads the relevant files and answers with links to the cited lines. Fix requests are applied to a copy, verified by a build (Maven, Gradle, Node), and exported as a `.patch` or a GitHub branch |
| **Design** | Several quick drafts (SD-Turbo), then the chosen one redrawn in high quality (Z-Image Turbo). Reference images, redraw or erase only the painted area, 2x/4x upscaling |
| **Common** | Login and account levels (full administrator, administrator), completion notifications (Discord, Slack, webhook, email), patch notes, UI in Korean, English, Chinese and Japanese |

## Architecture

```
Browser ──▶ web/ (Next.js, port 9999) ──▶ harness.py · migrate-*.py · assist-*.py
                                            │
                                            ├─▶ aider ─▶ Ollama (local LLM)
                                            ├─▶ verify.js (Playwright checks)
                                            ├─▶ Maven · Gradle · Node builds (container isolation available)
                                            └─▶ sd-cli (stable-diffusion.cpp, images)
```

- For a single user, one PC is enough.
- For a team, you can split the web/job server and the model server. Changing `OLLAMA_URL` is enough to move the models to another server. See the [two-server setup](docs/nch-two-server-architecture.html) for a diagram.

## Requirements

| Requirement | Used for | Notes |
|---|---|---|
| Node.js 18 or later | Web UI, verification (Playwright) | |
| Python 3 | Harness, migration and assistant scripts | Tested with 3.13 |
| [Ollama](https://ollama.com) | Local LLM | e.g. `qwen2.5-coder:1.5b`, `qwen2.5-coder:7b`, `qwen2.5vl:7b` (image understanding) — all Apache 2.0. The UI shows each model's license (`qwen2.5-coder:3b` is research/evaluation only and cannot be used for business) |
| [aider](https://aider.chat) | Lets the model edit files | `pip install aider-chat`, must be on PATH |
| Docker or Podman | Build isolation for migration and the assistant | Optional (without it, builds run on this PC only if a full administrator enables it) |
| JDK 21 · Maven / Gradle | Java build checks | Optional |
| stable-diffusion.cpp (`sd-cli`) | Design menu | Optional; the engine and models are downloaded from the Design screen |

16 GB of memory or more is recommended. Running a 7B model and image generation together needs more. Without models, you can still walk through the UI flow with **dry-run**.

## Install and run

**Windows installer**: [download the latest (NCH-Setup-x64.exe)](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-Setup-x64.exe) or pick `NCH-Setup-<version>-x64.exe` from [Releases](https://github.com/noxbly/NoxblyComplexHarness/releases) and run it (no admin rights needed). Node, Python, aider and the verification browser are bundled, so you only need to install [Ollama](https://ollama.com/download). The installer is not code-signed yet; if SmartScreen warns you, choose **More info → Run anyway**. How it is built: [packaging/README.md](packaging/README.md).

**Linux packages** (x64): on Ubuntu/Debian download [nch_amd64.deb](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/nch_amd64.deb), run `sudo apt install ./nch_amd64.deb` and then `nch`; on other distributions extract [nch-linux-x64.tar.gz](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/nch-linux-x64.tar.gz) and run `./nch`.

**macOS** (Apple Silicon / Intel): run `curl -fsSL https://raw.githubusercontent.com/noxbly/NoxblyComplexHarness/main/packaging/macos/install.sh | bash` in Terminal to install it into the Finder **Applications** folder (`/Applications`) and launch it (or `~/Applications` if your account cannot write there). [Apple Silicon .dmg](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-macOS-arm64.dmg) and [Intel .dmg](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-macOS-x64.dmg) are also available, but they are not signed by Apple, so the first time you must choose **System Settings → Privacy & Security → Open Anyway**.

To run from source:

```bash
git clone https://github.com/noxbly/NoxblyComplexHarness.git nch && cd nch
npm i && npx playwright install chromium     # browser for verification (first time only)

cd web
npm i
cp .env.example .env.local                   # VIZ_SESSION_SECRET must be set
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # generate a session key

npm run dev                                  # http://127.0.0.1:9999
# production: npm run build && npm start
```

On first start, a default account **`root` / `root1234!`** (full administrator) is created. When you sign in on this PC, the password change screen comes first; until you change it, other menus are unavailable and sign-in from an external address is refused. If you forget the password, reset it on the server with `node scripts/useradd.js root`.

## Main settings (`web/.env.local`)

| Name | Default | Description |
|---|---|---|
| `VIZ_SESSION_SECRET` | (required) | Signing key for the login session cookie |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama address. Point it at the model server if you run one separately |
| `VIZ_DB_HOST`·`VIZ_DB_PORT`·`VIZ_DB_USER`·`VIZ_DB_PASSWORD`·`VIZ_DB_NAME`·`VIZ_DB_SSL` | (none), 5432, `nch`, `off` | Store accounts and run history in PostgreSQL when several people share NCH (tables are created automatically on first connection). If empty, files in the NCH folder are used |
| `VIZ_PUBLIC_HOSTS` | (none) | Only when serving on an external address. If empty, only this PC (`localhost`) can connect |
| `VIZ_ALLOWED_IPS` | (none) | IPs and ranges (comma-separated) allowed through the external address. Also managed in Settings → Allowed IPs |
| `VIZ_PATCH_NOTES_URL` | public patch notes URL | Where the Patch notes screen reads news from. Set to `off` to show only the notes included in this version |
| `VIZ_ROOT` | parent folder of `web` | Folder containing the harness scripts |

The full list and descriptions are in [web/.env.example](web/.env.example) and [web/README.md](web/README.md) (Korean).

> When serving on an external address, a front proxy such as nginx must pass the client IP in the `X-Real-IP` header. Requests through the external address are allowed only from the IPs and ranges in Settings → Allowed IPs; if the list is empty, all are blocked. Opening NCH on this PC (127.0.0.1) always works.

## Folder structure

| Path | Contents |
|---|---|
| `harness.py`, `verify.js` | Harness core: generate → verify → fix → escalate model |
| `migrate-*.py` | Migration diagnosis, conversion, build check and error fixing |
| `assist-*.py` | Code Assistant file extraction, fixes and builds |
| `security_check.py`, `page-check.js` | Security and quality checks for results |
| `web/` | Next.js 14 admin UI and API |
| `spa-templates/` | SPA (React, Vue, Next) starter templates |
| `prompts/` | Instruction templates given to the models |
| `regress.py`, `regress/` | Regression tests (fast with a fake model / with real models) |
| `tests/` | Unit tests |
| `docs/` | Architecture diagrams, screenshots |

Run history (`runs/`), uploaded projects (`assist/`, `migrations/`) and account/settings files (`.viz-*.json`) are not committed to git.

## Tests

```bash
python regress.py fast                           # harness flow only, with a fake model (about 3 minutes)
python regress.py real                           # with real models (tens of minutes to an hour)
python -m unittest discover -s tests -p "test_*.py"
node tests/design-url.test.js --offline
cd web && npm run typecheck
```

## Security principles

- Pages generated by models are previewed only inside a `sandbox` iframe with a `CSP: sandbox` header, so they cannot use this app's privileges.
- Builds run in a container by default. After dependencies are downloaded, the build and test steps run with the network cut off, limited memory and CPU, and dropped privileges.
- Features that call external addresses (notification webhooks, design reference URLs) block private network and metadata addresses.
- Ollama cloud models, which would send questions or code outside the company, cannot be selected or downloaded.
- Shell commands suggested by aider are never run.
- The default account must change its password at first sign-in, and until then it works only on this PC.
- The only outbound connection is reading patch notes (the public patch notes URL; it sends only the service name and language — no install ID, version or user information). Turn it off with `VIZ_PATCH_NOTES_URL=off`.

## Documentation

Most documents are in Korean.

- [web/README.md](web/README.md) — screen behavior, settings, DB structure
- [Single-PC setup](docs/nch-single-pc-architecture.html) · [Two-server setup](docs/nch-two-server-architecture.html)

## License

Released under the [MIT License](LICENSE). You may use, modify and distribute it freely, including commercially, as long as the copyright notice and license text are kept. It comes with no warranty.

Downloaded models (Ollama models, SD-Turbo, Z-Image Turbo, etc.) and external tools (aider, stable-diffusion.cpp, Playwright, etc.) have their own licenses. Some models restrict commercial use, so check before using them.

© 2026 NOXBLY R&D
