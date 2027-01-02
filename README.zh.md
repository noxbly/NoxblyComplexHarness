# NCH — Noxbly Complex Harness

[한국어](README.md) · [English](README.en.md) · **中文** · [日本語](README.ja.md)

**本地部署的一体化 AI 框架** — 把代码生成、遗留系统迁移、对现有代码的提问与修改、图像设计交给运行在公司内部 PC 或服务器上的本地 AI，并由工具代替人**自动验证**结果。

- 模型只通过 [Ollama](https://ollama.com) 和 stable-diffusion.cpp 在本机（或公司服务器）上运行。提问和源代码不会离开公司。
- 生成结果通过浏览器检查（Playwright）、构建和测试来确认。失败时把错误交回模型修改，仍然失败就换用更大的模型。
- 核心思路：用"验证 → 修改 → 升级模型"的循环弥补小型本地模型的不足。

![单台 PC 配置](docs/images/2027-01-01-nch-single-pc-architecture.png)

## 界面

设计界面（中文）— 根据描述生成多张草图，把喜欢的重新以高质量绘制，或放大 2 倍、4 倍。

[![NCH 设计界面](docs/images/2027-01-02-nch-design-zh-preview.png)](docs/images/2027-01-02-nch-design-zh.png)

[查看完整页面](docs/images/2027-01-02-nch-design-zh.png)

## 主要功能

| 菜单 | 功能 |
|---|---|
| **提示词** | 用文字描述需求，即可生成网页、SPA（React、Vue、Next）或 Java 代码，并一直修改到通过验证。支持继续修改、设计预设、参考图片、运行记录与结果对比、模型对比与统计 |
| **迁移** | 诊断旧 Java 项目（以 JDK 21、Spring Boot 3/4 为目标），按内置规则自动转换，再在容器中通过构建和测试确认。剩余的编译错误可交给模型修复 |
| **代码助手** | 上传现有项目（zip、tar）后提问，它会挑选并阅读相关文件，回答时附带可跳转的依据行。修改请求在副本上进行，经构建（Maven、Gradle、Node）确认后，可导出为 `.patch` 或 GitHub 分支 |
| **设计** | 先生成多张快速草图（SD-Turbo），再把选中的一张以高质量（Z-Image Turbo）重绘。支持参考图片、只重绘或擦除涂抹区域、2 倍/4 倍放大 |
| **通用** | 登录与账号等级（全权管理员、管理员）、完成通知（Discord、Slack、Webhook、邮件）、更新日志，界面支持韩语、英语、中文、日语 |

## 架构

```
浏览器 ──▶ web/ (Next.js, 端口 9999) ──▶ harness.py · migrate-*.py · assist-*.py
                                          │
                                          ├─▶ aider ─▶ Ollama (本地 LLM)
                                          ├─▶ verify.js (Playwright 检查)
                                          ├─▶ Maven · Gradle · Node 构建 (可用容器隔离)
                                          └─▶ sd-cli (stable-diffusion.cpp, 图像)
```

- 一个人使用时，一台 PC 就够了。
- 多人使用时，可以把界面/任务服务器和模型服务器分开。只需修改 `OLLAMA_URL` 就能把模型放到另一台服务器上。示意图见[双服务器配置](docs/nch-two-server-architecture.html)。

## 准备条件

| 需要的软件 | 用途 | 说明 |
|---|---|---|
| Node.js 18 或更高 | 网页界面、验证（Playwright） | |
| Python 3 | 框架、迁移、助手脚本 | 已在 3.13 上确认 |
| [Ollama](https://ollama.com) | 本地 LLM | 例：`qwen2.5-coder:1.5b`、`qwen2.5-coder:7b`、`qwen2.5vl:7b`（图像理解）— 均为 Apache 2.0。界面会显示每个模型的许可证（`qwen2.5-coder:3b` 仅限研究和评估，不能用于公司业务） |
| [aider](https://aider.chat) | 让模型修改文件 | `pip install aider-chat`，需在 PATH 中 |
| Docker 或 Podman | 迁移与助手的构建隔离 | 可选（没有时，仅在全权管理员开启后才在本机构建） |
| JDK 21 · Maven / Gradle | Java 构建确认 | 可选 |
| stable-diffusion.cpp（`sd-cli`） | 设计菜单 | 可选，引擎和模型可在设计界面中下载 |

建议内存 16GB 以上。同时使用 7B 模型和图像生成时需要更多。没有模型时，也可以用 **dry-run** 查看界面流程。

## 安装与运行

**Windows 安装程序**：[直接下载最新版(NCH-Setup-x64.exe)](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-Setup-x64.exe)，或从 [Releases](https://github.com/noxbly/NoxblyComplexHarness/releases) 下载 `NCH-Setup-<版本>-x64.exe` 并运行即可（无需管理员权限）。已内置 Node、Python、aider 和验证用浏览器，只需另外安装 [Ollama](https://ollama.com/download)。安装程序暂未进行代码签名，如出现 SmartScreen 警告，请点击 **更多信息 → 仍要运行**。构建方法见 [packaging/README.md](packaging/README.md)。

**Linux 安装包**（x64）：Ubuntu/Debian 下载 [nch_amd64.deb](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/nch_amd64.deb)，执行 `sudo apt install ./nch_amd64.deb` 后运行 `nch`；其他发行版解压 [nch-linux-x64.tar.gz](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/nch-linux-x64.tar.gz) 后运行 `./nch`。

**macOS 安装包**（Apple Silicon·Intel）：在终端运行 `curl -fsSL https://raw.githubusercontent.com/noxbly/NoxblyComplexHarness/main/packaging/macos/install.sh | bash` 即可安装到 Finder 的 **应用程序**（`/Applications`）并启动（若该账户无权写入，则安装到 `~/Applications`）。也提供 [Apple Silicon .dmg](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-macOS-arm64.dmg) 和 [Intel .dmg](https://github.com/noxbly/NoxblyComplexHarness/releases/latest/download/NCH-macOS-x64.dmg)，但未经 Apple 签名，首次运行需在 **系统设置 → 隐私与安全性 → 仍要打开** 中允许。

从源码运行：

```bash
git clone https://github.com/noxbly/NoxblyComplexHarness.git nch && cd nch
npm i && npx playwright install chromium     # 验证用浏览器（仅首次）

cd web
npm i
cp .env.example .env.local                   # 必须填写 VIZ_SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # 生成会话密钥

npm run dev                                  # http://127.0.0.1:9999
# 正式运行：npm run build && npm start
```

首次启动时会创建默认账号 **`root` / `root1234!`**（全权管理员）。在本机登录后会先显示修改密码界面；修改前无法使用其他菜单，也无法通过外部地址登录。忘记密码时，在服务器上用 `node scripts/useradd.js root` 重新设置。

## 主要设置（`web/.env.local`）

| 名称 | 默认值 | 说明 |
|---|---|---|
| `VIZ_SESSION_SECRET` | （必填） | 登录会话 Cookie 的签名密钥 |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama 地址。单独部署模型服务器时改为该地址 |
| `VIZ_DB_HOST`·`VIZ_DB_PORT`·`VIZ_DB_USER`·`VIZ_DB_PASSWORD`·`VIZ_DB_NAME`·`VIZ_DB_SSL` | （无）、5432、`nch`、`off` | 多人共用时把账号和运行记录保存到 PostgreSQL（首次连接时自动建表）。留空则保存为 NCH 文件夹中的文件 |
| `VIZ_PUBLIC_HOSTS` | （无） | 仅在通过外部地址提供服务时使用。留空则只能从本机（`localhost`）访问 |
| `VIZ_ALLOWED_IPS` | （无） | 允许通过外部地址访问的 IP 和网段（逗号分隔）。也可在界面（环境设置 → 允许访问的 IP）中管理 |
| `VIZ_PATCH_NOTES_URL` | 公开的更新日志地址 | 更新日志界面读取新消息的地址。设为 `off` 则只显示此版本包含的更新日志 |
| `VIZ_ROOT` | `web` 的上级文件夹 | 存放框架脚本的文件夹 |

完整列表和说明见 [web/.env.example](web/.env.example) 和 [web/README.md](web/README.md)（韩语）。

> 通过外部地址提供服务时，nginx 等前端需通过 `X-Real-IP` 头传递访问者 IP。经外部地址的访问只允许环境设置 → 允许访问的 IP 列表中的 IP 和网段，列表为空时全部拦截。在本机（127.0.0.1）打开始终可用。

## 文件夹结构

| 路径 | 内容 |
|---|---|
| `harness.py`, `verify.js` | 框架核心：生成 → 验证 → 修改 → 升级模型 |
| `migrate-*.py` | 迁移诊断、转换、构建确认、错误修复 |
| `assist-*.py` | 代码助手的文件提取、修改、构建 |
| `security_check.py`, `page-check.js` | 结果的安全与质量检查 |
| `web/` | Next.js 14 管理界面和 API |
| `spa-templates/` | SPA（React、Vue、Next）起始模板 |
| `prompts/` | 提供给模型的指令模板 |
| `regress.py`, `regress/` | 回归测试（用假模型快速运行 / 用真实模型运行） |
| `tests/` | 单元测试 |
| `docs/` | 架构图、界面截图 |

运行记录（`runs/`）、上传的项目（`assist/`、`migrations/`）以及账号/设置文件（`.viz-*.json`）不会提交到 git。

## 测试

```bash
python regress.py fast                           # 用假模型只检查框架流程（约 3 分钟）
python regress.py real                           # 用真实模型（几十分钟到一小时）
python -m unittest discover -s tests -p "test_*.py"
node tests/design-url.test.js --offline
cd web && npm run typecheck
```

## 安全原则

- 模型生成的页面只在带 `CSP: sandbox` 响应头的 `sandbox` iframe 中预览，无法使用本应用的权限。
- 构建默认在容器中运行。下载依赖之后，构建和测试阶段会断开网络、限制内存和 CPU，并去除权限。
- 调用外部地址的功能（通知 Webhook、设计参考地址）会拦截私有网络和元数据地址。
- 会把提问或代码发送到公司外部的 Ollama 云模型，无法选择或下载。
- aider 建议的 Shell 命令一律不执行。
- 默认账号首次登录时必须修改密码，修改前只能在本机使用。
- 唯一的对外连接是读取更新日志（公开的更新日志地址，只发送服务名和语言 — 不发送安装编号、版本或用户信息）。可用 `VIZ_PATCH_NOTES_URL=off` 关闭。

## 文档

大部分文档为韩语。

- [web/README.md](web/README.md) — 各界面的行为、设置、数据库结构
- [单台 PC 配置](docs/nch-single-pc-architecture.html) · [双服务器配置](docs/nch-two-server-architecture.html)

## 许可证

以 [MIT 许可证](LICENSE) 发布。只要保留版权声明和许可证文本，即可自由使用、修改和分发（包括商业用途），不提供任何担保。

下载的模型（Ollama 模型、SD-Turbo、Z-Image Turbo 等）和外部工具（aider、stable-diffusion.cpp、Playwright 等）各自适用其许可证。部分模型限制商业用途，使用前请确认。

© 2026 NOXBLY R&D
