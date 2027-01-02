#!/usr/bin/env node
/**
 * NCH Windows 설치 파일 빌드 (x64, 코드 서명 없음)
 *
 *   node packaging/windows/build.js            → dist/NCH-Setup-<판>-x64.exe
 *   node packaging/windows/build.js --no-installer   → dist/stage/NCH 까지만 (설치 파일 없이 시험할 때)
 *   node packaging/windows/build.js --installer-only → 이미 만든 dist/stage/NCH 로 설치 파일만 다시
 *
 * 필요한 것(빌드하는 PC): Windows 10 이상(tar.exe 내장), git, Node 18 이상, 인터넷, Inno Setup(ISCC.exe — ISCC 환경 변수 또는 흔한 설치 위치)
 * 받는 것(dist/cache 에 보관해 다음 빌드부터는 다시 받지 않음, 모두 SHA-256 확인):
 *   Node(nodejs.org) · Python(nuget.org 의 python 패키지 — 옮겨도 되는 Windows 용 Python) · aider(PyPI) · Chromium(Playwright)
 *
 * 만들어지는 설치 폴더 구조는 packaging/launcher/nch-launcher.js 머리말 참고.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// ── 넣을 구성 요소 판 (올릴 때는 SHA-256 도 같이 바꿀 것) ─────────────────────────
const NODE_VERSION = '24.24.0';          // LTS. SHA-256 은 nodejs.org SHASUMS256.txt 로 확인
const PYTHON_VERSION = '3.12.10';        // aider 0.86.x 가 Python 3.13 미만만 지원
const PYTHON_SHA256 = '0eb85c2dfccccf1b17352de4c397f69194035b7d37149eacc16f1147d93de3b8'; // nuget.org packageHash(SHA-512)와 대조해 확인한 값(01-02). 판을 올리면 새로 확인해서 바꿀 것
const AIDER_VERSION = '0.86.2';

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');
const CACHE = path.join(DIST, 'cache');
const WORK = path.join(DIST, 'work');
const STAGE = path.join(DIST, 'stage', 'NCH');
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'); // zip 도 풂(bsdtar)
const args = new Set(process.argv.slice(2));

const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'package.json'), 'utf8')).version;

const log = (m) => console.log(`\n▶ ${m}`);
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function run(cmd, argv, opts = {}) {
  console.log(`  $ ${path.basename(cmd)} ${argv.join(' ')}`);
  execFileSync(cmd, argv, { stdio: 'inherit', windowsHide: true, ...opts });
}
function rm(p) { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5 }); }

function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'nch-build' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), dest, redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`${url} → HTTP ${res.statusCode}`)); }
      const tmp = `${dest}.part`;
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => out.close(() => { fs.renameSync(tmp, dest); resolve(dest); }));
      out.on('error', reject);
    }).on('error', reject);
  });
}
async function cached(url, name) {
  fs.mkdirSync(CACHE, { recursive: true });
  const dest = path.join(CACHE, name);
  if (!fs.existsSync(dest)) { console.log(`  받는 중: ${url}`); await download(url, dest); }
  return dest;
}
function extract(zip, dir) { fs.mkdirSync(dir, { recursive: true }); run(TAR, ['-xf', zip, '-C', dir]); }

// ── 1. Node ───────────────────────────────────────────────────────────────────────
async function stageNode() {
  log(`Node ${NODE_VERSION}`);
  const name = `node-v${NODE_VERSION}-win-x64`;
  const zip = await cached(`https://nodejs.org/dist/v${NODE_VERSION}/${name}.zip`, `${name}.zip`);
  const sums = await cached(`https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`, `node-v${NODE_VERSION}-SHASUMS256.txt`);
  const want = fs.readFileSync(sums, 'utf8').split('\n').find((l) => l.endsWith(`  ${name}.zip`))?.split(' ')[0];
  const got = sha256(zip);
  if (!want || want !== got) throw new Error(`Node SHA-256 불일치: 기대 ${want} / 받은 ${got}`);
  rm(path.join(WORK, name));
  extract(zip, WORK);
  fs.cpSync(path.join(WORK, name), path.join(STAGE, 'runtime', 'node'), { recursive: true });
  return path.join(STAGE, 'runtime', 'node', 'node.exe');
}

// ── 2. Python + aider ─────────────────────────────────────────────────────────────
async function stagePython() {
  log(`Python ${PYTHON_VERSION} + aider ${AIDER_VERSION}`);
  const pkg = await cached(`https://api.nuget.org/v3-flatcontainer/python/${PYTHON_VERSION}/python.${PYTHON_VERSION}.nupkg`, `python.${PYTHON_VERSION}.nupkg`);
  const got = sha256(pkg);
  if (PYTHON_SHA256 && PYTHON_SHA256 !== got) throw new Error(`Python SHA-256 불일치: 기대 ${PYTHON_SHA256} / 받은 ${got}`);
  if (!PYTHON_SHA256) console.log(`  ⚠ Python 패키지 SHA-256 = ${got} (build.js PYTHON_SHA256 에 고정하세요)`);
  const dir = path.join(WORK, `python-${PYTHON_VERSION}`);
  rm(dir);
  extract(pkg, dir);
  const dest = path.join(STAGE, 'runtime', 'python');
  fs.cpSync(path.join(dir, 'tools'), dest, { recursive: true });
  const py = path.join(dest, 'python.exe');
  const env = { ...process.env, PYTHONUTF8: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONNOUSERSITE: '1' };
  try { execFileSync(py, ['-m', 'pip', '--version'], { stdio: 'ignore', env }); } catch { run(py, ['-m', 'ensurepip', '--default-pip'], { env }); }
  run(py, ['-m', 'pip', 'install', '--no-warn-script-location', '--no-cache-dir', `aider-chat==${AIDER_VERSION}`], { env });
  run(py, ['-m', 'aider', '--version'], { env });
  return py;
}

// ── 3. 프로그램 파일 + Playwright Chromium ──────────────────────────────────────────
const SKIP_TOP = new Set(['web', 'docs', 'tests', 'packaging', '.github', 'dist']);
function gitFiles(dir = ROOT) {
  const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: dir, maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
  return out.split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(dir, f)));
}
function stageApp(node) {
  log('프로그램 파일');
  const app = path.join(STAGE, 'app');
  for (const f of gitFiles()) {
    const top = f.split('/')[0];
    if (SKIP_TOP.has(top) || f === '.gitignore') continue;
    fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(app, f));
  }
  log('Playwright + Chromium (검증용 브라우저)');
  const npm = path.join(STAGE, 'runtime', 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: '0', npm_config_fund: 'false', npm_config_audit: 'false' };
  run(node, [npm, 'ci', '--omit=dev', '--ignore-scripts'], { cwd: app, env });
  run(node, [path.join(app, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], { cwd: app, env });
  fs.copyFileSync(path.join(ROOT, 'packaging', 'launcher', 'nch-launcher.js'), path.join(STAGE, 'nch-launcher.js'));
  fs.copyFileSync(path.join(ROOT, 'packaging', 'windows', 'nch.ico'), path.join(STAGE, 'nch.ico'));
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(STAGE, 'LICENSE.txt'));
}

// ── 4. 웹 (Next standalone) ───────────────────────────────────────────────────────
function stageWeb(node) {
  log('웹 빌드 (Next standalone) — 저장소의 web/ 은 건드리지 않고 dist/work/web 에 복사해서 빌드');
  const src = path.join(ROOT, 'web');
  const work = path.join(WORK, 'web');
  rm(work);
  for (const f of gitFiles(src)) {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.copyFileSync(path.join(src, f), path.join(work, f));
  }
  const npm = path.join(STAGE, 'runtime', 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const env = { ...process.env, NCH_STANDALONE: '1', NEXT_TELEMETRY_DISABLED: '1', npm_config_fund: 'false', npm_config_audit: 'false' };
  delete env.NEXT_DIST_DIR; // 기본 .next (복사본이라 사용자 개발 서버와 겹치지 않음)
  run(node, [npm, 'ci'], { cwd: work, env });
  run(node, [path.join(work, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], { cwd: work, env });
  const standalone = path.join(work, '.next', 'standalone');
  if (!fs.existsSync(path.join(standalone, 'server.js'))) throw new Error('standalone/server.js 가 없음 — next.config.mjs 의 NCH_STANDALONE 확인');
  const dest = path.join(STAGE, 'app', 'web');
  fs.cpSync(standalone, dest, { recursive: true });
  fs.cpSync(path.join(work, '.next', 'static'), path.join(dest, '.next', 'static'), { recursive: true });
  fs.cpSync(path.join(work, 'public'), path.join(dest, 'public'), { recursive: true });
  // 빌드 PC 의 .env* 가 섞이지 않게
  for (const f of fs.readdirSync(dest)) if (f.startsWith('.env')) rm(path.join(dest, f));
  return work;
}

// ── 5. 제3자 고지 ─────────────────────────────────────────────────────────────────
function thirdParty(py, webWork) {
  log('제3자 고지 (THIRD_PARTY_NOTICES.txt)');
  const lines = [
    'NCH (Noxbly Complex Harness) — 함께 들어 있는 제3자 소프트웨어 / Bundled third-party software',
    '각 구성 요소의 전체 라이선스 원문은 설치 폴더 안 해당 폴더(runtime/node/LICENSE, runtime/python/LICENSE.txt,',
    'app/node_modules/*/LICENSE, app/web/node_modules/*/LICENSE, runtime/python/Lib/site-packages/*.dist-info/)에 있습니다.',
    'Full license texts are included next to each component in the install folder.',
    '',
    `Node.js ${NODE_VERSION} — MIT and others (runtime/node/LICENSE)`,
    `Python ${PYTHON_VERSION} — PSF License (runtime/python/LICENSE.txt)`,
    `aider ${AIDER_VERSION} — Apache-2.0`,
    'Chromium (via Playwright) — BSD-3-Clause and others (app/node_modules/playwright-core/.local-browsers)',
    '',
  ];
  const npmList = (dir, title) => {
    lines.push(`== npm packages: ${title} ==`);
    const nm = path.join(dir, 'node_modules');
    const walk = (d) => {
      if (!fs.existsSync(d)) return;
      for (const n of fs.readdirSync(d)) {
        if (n.startsWith('.')) continue;
        const p = path.join(d, n);
        if (n.startsWith('@')) { walk(p); continue; }
        try {
          const j = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8'));
          lines.push(`${j.name} ${j.version} — ${typeof j.license === 'string' ? j.license : (j.license?.type || 'see package')}`);
        } catch { /* 패키지 아님 */ }
      }
    };
    walk(nm);
    lines.push('');
  };
  npmList(path.join(STAGE, 'app'), 'app (Playwright)');
  npmList(path.join(STAGE, 'app', 'web'), 'app/web (Next.js server)');
  lines.push('== Python packages ==');
  const code = "import importlib.metadata as m\nfor d in sorted(m.distributions(), key=lambda d: (d.metadata['Name'] or '').lower()):\n"
    + "    md=d.metadata; lic=md.get('License-Expression') or (md.get('License') or '').split('\\n')[0][:80]\n"
    + "    if not lic or lic=='UNKNOWN':\n        cl=[c.split('::')[-1].strip() for c in (md.get_all('Classifier') or []) if c.startswith('License ::')]\n        lic=', '.join(cl) or 'see package metadata'\n"
    + "    print(f\"{md['Name']} {d.version} — {lic}\")\n";
  lines.push(execFileSync(py, ['-c', code], { env: { ...process.env, PYTHONUTF8: '1' } }).toString('utf8').trim());
  fs.writeFileSync(path.join(STAGE, 'THIRD_PARTY_NOTICES.txt'), lines.join('\r\n') + '\r\n', 'utf8');
}

// ── 6. Inno Setup ─────────────────────────────────────────────────────────────────
function findIscc() {
  const c = [process.env.ISCC,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 7', 'ISCC.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    'C:\\Program Files (x86)\\Inno Setup 7\\ISCC.exe', 'C:\\Program Files\\Inno Setup 7\\ISCC.exe',
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe'].filter(Boolean);
  return c.find((p) => fs.existsSync(p));
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows 에서만 빌드할 수 있습니다');
  console.log(`NCH ${APP_VERSION} Windows 설치 파일 빌드`);
  if (!args.has('--installer-only')) { // --installer-only: 이미 만든 dist/stage/NCH 로 설치 파일만 다시 만듦
    rm(path.join(DIST, 'stage'));
    fs.mkdirSync(STAGE, { recursive: true });
    const node = await stageNode();
    const py = await stagePython();
    stageApp(node);
    const webWork = stageWeb(node);
    thirdParty(py, webWork);
  }

  if (args.has('--no-installer')) { console.log(`\n✔ 설치 폴더 준비 끝: ${STAGE}`); return; }
  const iscc = findIscc();
  if (!iscc) throw new Error('ISCC.exe(Inno Setup)를 찾을 수 없음 — ISCC 환경 변수에 경로 지정');
  log('설치 파일 (Inno Setup)');
  run(iscc, [`/DAppVersion=${APP_VERSION}`, `/DSourceDir=${STAGE}`, `/DOutputDir=${DIST}`, path.join(__dirname, 'nch.iss')]);
  const exe = path.join(DIST, `NCH-Setup-${APP_VERSION}-x64.exe`);
  const sum = sha256(exe);
  fs.writeFileSync(`${exe}.sha256`, `${sum}  ${path.basename(exe)}\n`);
  console.log(`\n✔ ${exe}\n  ${(fs.statSync(exe).size / 1048576).toFixed(0)} MB · SHA-256 ${sum}`);
}

main().catch((e) => { console.error(`\n✖ ${e.message}`); process.exit(1); });
