#!/usr/bin/env node
/**
 * NCH 실행기 — 설치 파일(Windows·macOS·Linux)이 바로가기로 부르는 스크립트.
 *
 *   설치 폴더/
 *     nch-launcher.js        ← 이 파일
 *     app/                   ← harness.py·verify.js 등 + app/web (Next standalone 빌드)
 *     runtime/node/          ← Node (이 스크립트를 실행하는 node 와 같음)
 *     runtime/python/        ← Python + aider
 *
 * 하는 일
 *   1) 데이터 폴더를 만든다 (Windows %LOCALAPPDATA%\NCH, macOS ~/Library/Application Support/NCH,
 *      Linux ~/.local/share/nch). NCH_DATA_DIR 로 바꿀 수 있음. 프로그램 폴더와 따로라 새 판을 설치해도 남음.
 *   2) 처음이면 데이터 폴더에 nch.env(세션 키 자동 생성)를 만든다. 사용자가 고칠 설정도 이 파일.
 *   3) 이미 켜져 있으면 브라우저만 열고 끝. 포트를 다른 프로그램이 쓰고 있으면 알려 준다.
 *   4) 웹 서버를 127.0.0.1 에서만 켜고, 준비되면 브라우저로 연다. 이 창을 닫으면 NCH 도 꺼진다.
 *
 * 환경 변수(시험용): NCH_PORT(기본 9999), NCH_DATA_DIR, NCH_NO_BROWSER=1
 *   NCH_READY_FILE: 준비되면(또는 이미 켜져 있으면) 이 파일에 주소를 씀 — macOS 앱이 "NCH 끄기" 창을 띄울 때 씀
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const BASE = __dirname;
const APP = path.join(BASE, 'app');
const WEB = path.join(APP, 'web');
const WIN = process.platform === 'win32';
const NODE_DIR = path.dirname(process.execPath);
const PY_DIR = path.join(BASE, 'runtime', 'python');
const PYTHON = WIN ? path.join(PY_DIR, 'python.exe') : path.join(PY_DIR, 'bin', 'python3');

function dataDir() {
  if (process.env.NCH_DATA_DIR) return path.resolve(process.env.NCH_DATA_DIR);
  if (WIN) return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'NCH');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'NCH');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'nch');
}

const ENV_TEMPLATE = (secret) => `# NCH 설정 (이 PC 전용) — 고친 뒤 NCH 를 다시 켜면 적용됩니다.
# NCH settings for this PC — restart NCH after editing.
#
# 로그인 세션 서명 키 — 처음 실행 때 자동으로 만들었습니다. 바꾸면 모두 다시 로그인해야 합니다.
VIZ_SESSION_SECRET=${secret}

# 접속 포트 (기본 9999)
# PORT=9999

# PostgreSQL 을 쓰려면 아래를 채우세요 (비워 두면 이 폴더에 파일로 저장)
# VIZ_DB_HOST=
# VIZ_DB_PORT=5432
# VIZ_DB_USER=
# VIZ_DB_PASSWORD=
# VIZ_DB_NAME=nch

# 패치노트를 읽지 않으려면
# VIZ_PATCH_NOTES_URL=off

# Ollama 주소 (기본 http://127.0.0.1:11434)
# OLLAMA_URL=http://127.0.0.1:11434
`;

/** KEY=VALUE 한 줄씩. # 주석·빈 줄 무시, 값의 바깥 따옴표는 벗김 */
function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) out[k] = v;
  }
  return out;
}

function loadSettings(dir) {
  const file = path.join(dir, 'nch.env');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, ENV_TEMPLATE(crypto.randomBytes(32).toString('hex')), { encoding: 'utf8', mode: 0o600 });
  }
  const env = parseEnv(fs.readFileSync(file, 'utf8'));
  if (!env.VIZ_SESSION_SECRET) { // 사용자가 지웠으면 다시 만들어 덧붙임
    const secret = crypto.randomBytes(32).toString('hex');
    fs.appendFileSync(file, `\nVIZ_SESSION_SECRET=${secret}\n`);
    env.VIZ_SESSION_SECRET = secret;
  }
  return { file, env };
}

/** GET 한 번 — { status, body } 또는 연결 실패면 null */
function probe(port, p = '/login', timeout = 2000) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 200000) body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
    req.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? null : { status: 0, body: '' }));
  });
}
const looksLikeNch = (r) => !!r && r.status === 200 && /NCH|Noxbly Complex Harness/.test(r.body);

function openBrowser(url) {
  if (process.env.NCH_NO_BROWSER === '1') return;
  const [cmd, args] = WIN ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* 주소를 화면에 보여 줬으니 무시 */ }
}

function waitKey(msg) {
  console.log(msg);
  if (!process.stdin.isTTY) return Promise.resolve();
  return new Promise((r) => { process.stdin.setRawMode?.(true); process.stdin.resume(); process.stdin.once('data', () => r()); });
}

function openLog(dir) {
  const logs = path.join(dir, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const file = path.join(logs, 'nch.log');
  try { if (fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, path.join(logs, 'nch.old.log')); } catch { /* 처음 */ }
  return fs.createWriteStream(file, { flags: 'a' });
}

async function main() {
  if (WIN) process.title = 'NCH';
  const DATA = dataDir();
  fs.mkdirSync(DATA, { recursive: true });
  const { file: envFile, env: fileEnv } = loadSettings(DATA);
  const port = Number(process.env.NCH_PORT || fileEnv.PORT || 9999);
  const url = `http://127.0.0.1:${port}`;

  console.log('NCH — Noxbly Complex Harness');
  console.log(`  데이터 폴더 / Data : ${DATA}`);
  console.log(`  설정 파일 / Settings: ${envFile}`);

  const first = await probe(port);
  if (first) {
    if (looksLikeNch(first)) {
      console.log(`\nNCH 가 이미 켜져 있습니다. 브라우저를 엽니다 → ${url}\nNCH is already running. Opening the browser.`);
      openBrowser(url);
      if (process.env.NCH_READY_FILE) { try { fs.writeFileSync(process.env.NCH_READY_FILE, `already ${url}\n`); } catch { /* 무시 */ } }
      setTimeout(() => process.exit(0), 1500);
      return;
    }
    await waitKey(`\n⚠ ${port} 포트를 다른 프로그램이 쓰고 있어 NCH 를 켤 수 없습니다.\n  ${envFile} 에서 PORT= 를 다른 번호로 바꾼 뒤 다시 실행하세요.\n` +
      `⚠ Port ${port} is used by another program. Set PORT= in the settings file and try again.\n\n아무 키나 누르면 닫힙니다 / Press any key to close.`);
    process.exit(1);
  }

  const log = openLog(DATA);
  log.write(`\n===== ${new Date().toISOString()} NCH 시작 (port ${port}) =====\n`);

  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const extraPath = [NODE_DIR, PY_DIR, WIN ? path.join(PY_DIR, 'Scripts') : path.join(PY_DIR, 'bin')];
  const env = {
    ...process.env,
    ...fileEnv,
    // 아래는 설치 구조에 묶인 값이라 nch.env 로 바꾸지 않음
    [pathKey]: [...extraPath, process.env[pathKey] || ''].join(path.delimiter),
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    PORT: String(port),
    HOSTNAME: '127.0.0.1',           // 이 PC 에서만 접속 (Next standalone server.js 가 읽음)
    VIZ_ROOT: APP,
    VIZ_DATA_DIR: DATA,
    PLAYWRIGHT_BROWSERS_PATH: '0',   // app/node_modules 안에 넣은 Chromium
    HARNESS_PYTHON: fileEnv.HARNESS_PYTHON || PYTHON,
    HARNESS_AIDER: fileEnv.HARNESS_AIDER || PYTHON, // python 실행 파일이면 python -m aider 로 부름
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  };

  const child = spawn(process.execPath, [path.join(WEB, 'server.js')], { cwd: WEB, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const tee = (s) => (c) => { s.write(c); log.write(c); };
  child.stdout.on('data', tee(process.stdout));
  child.stderr.on('data', tee(process.stderr));

  let ready = false;
  child.on('exit', async (code) => {
    log.write(`===== NCH 종료 (code ${code}) =====\n`);
    if (!ready || code) {
      await waitKey(`\n⚠ NCH 가 멈췄습니다 (code ${code}). 기록: ${path.join(DATA, 'logs', 'nch.log')}\n` +
        `⚠ NCH stopped. See the log file above.\n\n아무 키나 누르면 닫힙니다 / Press any key to close.`);
    }
    process.exit(code ?? 0);
  });
  const stop = () => { try { child.kill(); } catch { /* 이미 꺼짐 */ } };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);

  for (let i = 0; i < 120 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (looksLikeNch(await probe(port))) ready = true;
  }
  if (!ready) { console.log(`\n⚠ 60초 안에 준비되지 않았습니다. 잠시 뒤 브라우저에서 ${url} 을 열어 보세요.`); return; }
  console.log(`\n✔ NCH 가 켜졌습니다 → ${url}\n  처음 로그인: root / root1234! (로그인하면 바로 바꾸게 됩니다)\n` +
    `  이 창을 닫으면 NCH 가 꺼집니다. / Closing this window stops NCH.\n`);
  openBrowser(url);
  if (process.env.NCH_READY_FILE) { try { fs.writeFileSync(process.env.NCH_READY_FILE, `ready ${url}\n`); } catch { /* 무시 */ } }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
