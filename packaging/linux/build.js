#!/usr/bin/env node
/**
 * NCH Linux 설치 파일 빌드 (x64) — .deb(Ubuntu·Debian) 와 .tar.gz
 *
 *   node packaging/linux/build.js        → dist/nch_<판>_amd64.deb, dist/nch-<판>-linux-x64.tar.gz (+ .sha256)
 *   node packaging/linux/build.js --no-package   → dist/stage-linux/nch 까지만
 *
 * 필요한 것(빌드하는 PC): Linux x64(glibc), git, Node 18 이상, tar·xz, dpkg-deb(.deb 만들 때), 인터넷
 * 받는 것(dist/cache 에 보관, 모두 SHA-256 확인):
 *   Node(nodejs.org) · Python(python-build-standalone — 옮겨 써도 되는 Linux 용 Python) · aider(PyPI) · Chromium(Playwright)
 *
 * 설치 구조
 *   .deb   : /opt/nch (프로그램) · /usr/bin/nch (실행) · 시작 메뉴 항목 · 데이터는 사용자마다 ~/.local/share/nch
 *   .tar.gz: 아무 곳에나 풀고 ./nch 실행
 * Chromium 이 쓰는 시스템 라이브러리는 .deb 의 Depends 로 함께 설치됨(.tar.gz 는 README 의 apt 명령으로 직접 설치).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// ── 넣을 구성 요소 판 (올릴 때는 SHA-256 도 같이 바꿀 것) ─────────────────────────
const NODE_VERSION = '24.24.0';   // Windows 판과 같음. SHA-256 은 nodejs.org SHASUMS256.txt 로 확인
const PY_RELEASE = '20261215';    // astral-sh/python-build-standalone 릴리스
const PY_VERSION = '3.12.16';     // aider 0.86.x 가 Python 3.13 미만만 지원
const PY_SHA256 = 'bcf13b51a5db1de95ae4e72498c0d46f14dd79a7fee55b58cb7f4166687b9093'; // 릴리스 자산 digest(01-02 확인)
const AIDER_VERSION = '0.86.2';

// Playwright 가 Ubuntu 24.04 / 22.04 에서 Chromium 에 요구하는 패키지(playwright-core nativeDeps) — t64 이름 바뀜은 | 로 둘 다 허용
const CHROMIUM_DEPENDS = [
  'libasound2t64 | libasound2', 'libatk-bridge2.0-0t64 | libatk-bridge2.0-0', 'libatk1.0-0t64 | libatk1.0-0',
  'libatspi2.0-0t64 | libatspi2.0-0', 'libcairo2', 'libcups2t64 | libcups2', 'libdbus-1-3', 'libdrm2', 'libgbm1',
  'libglib2.0-0t64 | libglib2.0-0', 'libnspr4', 'libnss3', 'libpango-1.0-0', 'libwayland-client0', 'libx11-6', 'libxcb1',
  'libxcomposite1', 'libxdamage1', 'libxext6', 'libxfixes3', 'libxkbcommon0', 'libxrandr2',
];

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');
const CACHE = path.join(DIST, 'cache');
const WORK = path.join(DIST, 'work-linux');
const STAGE = path.join(DIST, 'stage-linux', 'nch');
const args = new Set(process.argv.slice(2));
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'package.json'), 'utf8')).version;

const log = (m) => console.log(`\n▶ ${m}`);
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function run(cmd, argv, opts = {}) {
  console.log(`  $ ${path.basename(cmd)} ${argv.join(' ')}`);
  execFileSync(cmd, argv, { stdio: 'inherit', ...opts });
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

// ── 1. Node ───────────────────────────────────────────────────────────────────────
async function stageNode() {
  log(`Node ${NODE_VERSION}`);
  const name = `node-v${NODE_VERSION}-linux-x64`;
  const tarball = await cached(`https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.xz`, `${name}.tar.xz`);
  const sums = await cached(`https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`, `node-v${NODE_VERSION}-SHASUMS256.txt`);
  const want = fs.readFileSync(sums, 'utf8').split('\n').find((l) => l.endsWith(`  ${name}.tar.xz`))?.split(' ')[0];
  const got = sha256(tarball);
  if (!want || want !== got) throw new Error(`Node SHA-256 불일치: 기대 ${want} / 받은 ${got}`);
  const dest = path.join(STAGE, 'runtime', 'node');
  fs.mkdirSync(dest, { recursive: true });
  run('tar', ['-xJf', tarball, '-C', dest, '--strip-components=1']);
  return path.join(dest, 'bin', 'node');
}

// ── 2. Python + aider ─────────────────────────────────────────────────────────────
async function stagePython() {
  log(`Python ${PY_VERSION} + aider ${AIDER_VERSION}`);
  const name = `cpython-${PY_VERSION}+${PY_RELEASE}-x86_64-unknown-linux-gnu-install_only.tar.gz`;
  const tarball = await cached(`https://github.com/astral-sh/python-build-standalone/releases/download/${PY_RELEASE}/${encodeURIComponent(name)}`, name);
  const got = sha256(tarball);
  if (got !== PY_SHA256) throw new Error(`Python SHA-256 불일치: 기대 ${PY_SHA256} / 받은 ${got}`);
  const dest = path.join(STAGE, 'runtime', 'python');
  fs.mkdirSync(dest, { recursive: true });
  run('tar', ['-xzf', tarball, '-C', dest, '--strip-components=1']); // 압축 안 맨 위 폴더 python/
  const py = path.join(dest, 'bin', 'python3');
  const env = { ...process.env, PYTHONUTF8: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONNOUSERSITE: '1' };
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
const npmCli = () => path.join(STAGE, 'runtime', 'node', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
function stageApp(node, py) {
  log('프로그램 파일');
  const app = path.join(STAGE, 'app');
  for (const f of gitFiles()) {
    const top = f.split('/')[0];
    if (SKIP_TOP.has(top) || f === '.gitignore') continue;
    fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(app, f));
  }
  log('Playwright + Chromium (검증용 브라우저)');
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: '0', npm_config_fund: 'false', npm_config_audit: 'false' };
  run(node, [npmCli(), 'ci', '--omit=dev', '--ignore-scripts'], { cwd: app, env });
  run(node, [path.join(app, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], { cwd: app, env });
  // /opt/nch 는 일반 사용자가 쓸 수 없으니 파이썬 캐시를 미리 만들어 둠
  try { run(py, ['-m', 'compileall', '-q', '-x', 'node_modules|fixtures', app]); } catch { console.log('  ⚠ 일부 파일은 컴파일하지 않음(시험용 예제 등) — 실행에는 영향 없음'); }
  fs.copyFileSync(path.join(ROOT, 'packaging', 'launcher', 'nch-launcher.js'), path.join(STAGE, 'nch-launcher.js'));
  fs.copyFileSync(path.join(ROOT, 'packaging', 'linux', 'nch.png'), path.join(STAGE, 'nch.png'));
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(STAGE, 'LICENSE.txt'));
  // tar.gz 용 실행 스크립트 (.deb 는 /usr/bin/nch 가 이 파일을 가리키는 링크)
  fs.writeFileSync(path.join(STAGE, 'nch'), [
    '#!/bin/sh',
    '# NCH 실행 — 창(터미널)을 닫거나 Ctrl+C 를 누르면 NCH 가 꺼집니다',
    'D="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"',
    'exec "$D/runtime/node/bin/node" "$D/nch-launcher.js" "$@"',
    '',
  ].join('\n'), { mode: 0o755 });
}

// ── 4. 웹 (Next standalone) ───────────────────────────────────────────────────────
function stageWeb(node) {
  log('웹 빌드 (Next standalone) — 저장소의 web/ 은 건드리지 않고 dist/work-linux/web 에 복사해서 빌드');
  const src = path.join(ROOT, 'web');
  const work = path.join(WORK, 'web');
  rm(work);
  for (const f of gitFiles(src)) {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.copyFileSync(path.join(src, f), path.join(work, f));
  }
  const env = { ...process.env, NCH_STANDALONE: '1', NEXT_TELEMETRY_DISABLED: '1', npm_config_fund: 'false', npm_config_audit: 'false' };
  delete env.NEXT_DIST_DIR;
  run(node, [npmCli(), 'ci'], { cwd: work, env });
  run(node, [path.join(work, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], { cwd: work, env });
  const standalone = path.join(work, '.next', 'standalone');
  if (!fs.existsSync(path.join(standalone, 'server.js'))) throw new Error('standalone/server.js 가 없음 — next.config.mjs 의 NCH_STANDALONE 확인');
  const dest = path.join(STAGE, 'app', 'web');
  fs.cpSync(standalone, dest, { recursive: true });
  fs.cpSync(path.join(work, '.next', 'static'), path.join(dest, '.next', 'static'), { recursive: true });
  fs.cpSync(path.join(work, 'public'), path.join(dest, 'public'), { recursive: true });
  for (const f of fs.readdirSync(dest)) if (f.startsWith('.env')) rm(path.join(dest, f));
}

// ── 5. 제3자 고지 ─────────────────────────────────────────────────────────────────
function thirdParty(py) {
  log('제3자 고지 (THIRD_PARTY_NOTICES.txt)');
  const lines = [
    'NCH (Noxbly Complex Harness) — 함께 들어 있는 제3자 소프트웨어 / Bundled third-party software',
    '각 구성 요소의 전체 라이선스 원문은 설치 폴더 안 해당 폴더(runtime/node/LICENSE, runtime/python/lib/python3.12/LICENSE.txt,',
    'app/node_modules/*/LICENSE, app/web/node_modules/*/LICENSE, runtime/python/lib/python3.12/site-packages/*.dist-info/)에 있습니다.',
    'Full license texts are included next to each component in the install folder.',
    '',
    `Node.js ${NODE_VERSION} — MIT and others (runtime/node/LICENSE)`,
    `Python ${PY_VERSION} (python-build-standalone ${PY_RELEASE}) — PSF License and others`,
    `aider ${AIDER_VERSION} — Apache-2.0`,
    'Chromium (via Playwright) — BSD-3-Clause and others (app/node_modules/playwright-core/.local-browsers)',
    '',
  ];
  const npmList = (dir, title) => {
    lines.push(`== npm packages: ${title} ==`);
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
    walk(path.join(dir, 'node_modules'));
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
  fs.writeFileSync(path.join(STAGE, 'THIRD_PARTY_NOTICES.txt'), lines.join('\n') + '\n', 'utf8');
}

// ── 6. 묶기 ───────────────────────────────────────────────────────────────────────
function writeSum(file) {
  const sum = sha256(file);
  fs.writeFileSync(`${file}.sha256`, `${sum}  ${path.basename(file)}\n`);
  console.log(`\n✔ ${file}\n  ${(fs.statSync(file).size / 1048576).toFixed(0)} MB · SHA-256 ${sum}`);
}

function packTar() {
  log('.tar.gz');
  const name = `nch-${APP_VERSION}-linux-x64`;
  const out = path.join(DIST, `${name}.tar.gz`);
  rm(out);
  // 압축 안 맨 위 폴더를 nch-<판>-linux-x64 로
  run('tar', ['-czf', out, '--owner=0', '--group=0', '-C', path.dirname(STAGE), `--transform=s,^nch,${name},`, 'nch']);
  writeSum(out);
}

function packDeb() {
  log('.deb');
  const root = path.join(WORK, 'deb', `nch_${APP_VERSION}_amd64`);
  rm(path.join(WORK, 'deb'));
  const opt = path.join(root, 'opt', 'nch');
  fs.mkdirSync(path.dirname(opt), { recursive: true });
  run('cp', ['-a', STAGE, opt]);
  fs.mkdirSync(path.join(root, 'usr', 'bin'), { recursive: true });
  fs.symlinkSync('/opt/nch/nch', path.join(root, 'usr', 'bin', 'nch'));
  const apps = path.join(root, 'usr', 'share', 'applications');
  fs.mkdirSync(apps, { recursive: true });
  fs.writeFileSync(path.join(apps, 'nch.desktop'), [
    '[Desktop Entry]', 'Type=Application', 'Name=NCH', 'GenericName=Noxbly Complex Harness',
    'Comment=On-premises AI harness — self-verifying code generation, migration and design',
    'Comment[ko]=온프레미스 복합 하네스 — 자동 검증형 AI 코드 생성·마이그레이션·디자인',
    'Exec=nch', 'Icon=nch', 'Terminal=true', 'Categories=Development;', '',
  ].join('\n'));
  const icons = path.join(root, 'usr', 'share', 'icons', 'hicolor', '256x256', 'apps');
  fs.mkdirSync(icons, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'packaging', 'linux', 'nch.png'), path.join(icons, 'nch.png'));
  const doc = path.join(root, 'usr', 'share', 'doc', 'nch');
  fs.mkdirSync(doc, { recursive: true });
  fs.writeFileSync(path.join(doc, 'copyright'),
    'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/\nUpstream-Name: NCH\nSource: https://github.com/noxbly/NoxblyComplexHarness\n\n'
    + 'Files: *\nCopyright: 2026 NOXBLY R&D\nLicense: MIT\n\nBundled third-party software: see /opt/nch/THIRD_PARTY_NOTICES.txt\n\n'
    + fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8'));
  const kb = Number(execFileSync('du', ['-sk', root]).toString().split(/\s/)[0]);
  fs.mkdirSync(path.join(root, 'DEBIAN'), { recursive: true });
  fs.writeFileSync(path.join(root, 'DEBIAN', 'control'), [
    'Package: nch',
    `Version: ${APP_VERSION}`,
    'Section: devel',
    'Priority: optional',
    'Architecture: amd64',
    'Maintainer: NOXBLY R&D <nch@noxbly.com>',
    'Homepage: https://github.com/noxbly/NoxblyComplexHarness',
    `Installed-Size: ${kb}`,
    `Depends: ${CHROMIUM_DEPENDS.join(', ')}`,
    'Recommends: xdg-utils, fonts-noto-cjk',
    'Description: NCH (Noxbly Complex Harness) — on-premises AI harness',
    ' Hands code generation, legacy migration, code questions and image design',
    ' to local AI (Ollama) and verifies the results automatically.',
    ' Bundles Node, Python, aider and Chromium. Install Ollama separately.',
    '',
  ].join('\n'));
  const out = path.join(DIST, `nch_${APP_VERSION}_amd64.deb`);
  rm(out);
  run('dpkg-deb', ['--root-owner-group', '-Zxz', '--build', root, out]);
  writeSum(out);
}

async function main() {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Linux x64 에서만 빌드할 수 있습니다');
  console.log(`NCH ${APP_VERSION} Linux 설치 파일 빌드`);
  rm(path.join(DIST, 'stage-linux'));
  fs.mkdirSync(STAGE, { recursive: true });
  const node = await stageNode();
  const py = await stagePython();
  stageApp(node, py);
  stageWeb(node);
  thirdParty(py);
  if (args.has('--no-package')) { console.log(`\n✔ 설치 폴더 준비 끝: ${STAGE}`); return; }
  packTar();
  packDeb();
}

main().catch((e) => { console.error(`\n✖ ${e.message}`); process.exit(1); });
