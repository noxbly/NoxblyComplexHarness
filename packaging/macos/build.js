#!/usr/bin/env node
/**
 * NCH macOS 설치 파일 빌드 — Apple Silicon(arm64) · Intel(x64), Apple 서명·공증 없음(ad-hoc 서명만)
 *
 *   node packaging/macos/build.js            → 이 Mac 의 CPU 용
 *   node packaging/macos/build.js --arch x64 → Intel 용 (Intel Mac 또는 Rosetta 에서 빌드)
 *   결과: dist/NCH-<판>-macOS-<arch>.dmg · dist/nch-<판>-macos-<arch>.tar.gz (+ .sha256)
 *
 * 필요한 것(빌드하는 Mac): macOS 13.5 이상, Xcode 명령줄 도구(codesign), git, Node 18 이상, 인터넷
 * 받는 것(dist/cache, 모두 SHA-256 확인): Node · Python(python-build-standalone) · aider(PyPI) · Chromium(Playwright)
 *
 * NCH.app 구조
 *   Contents/MacOS/NCH          ← packaging/macos/NCH (서버 켜기 + "NCH 끄기" 창)
 *   Contents/Resources/nch/     ← nch-launcher.js · app/ · runtime/node · runtime/python
 *   데이터는 ~/Library/Application Support/NCH
 * .dmg 는 창에서 Applications 로 끌어다 놓는 방식, .tar.gz 는 install.sh(터미널 한 줄 설치)가 씀.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const NODE_VERSION = '24.24.0';
const PY_RELEASE = '20261215';
const PY_VERSION = '3.12.16';
const PY_SHA256 = { // 릴리스 자산 digest(01-02 확인)
  arm64: '8f49cf65aeaf5f9e412ba809c8fd298bdd062e51995dcbe68fc566d70495ead4',
  x64: 'b97d29d167d50b9e266b853edfcf8a2ff7923fb063cdf72c7e8f62e4ea9fc2f6',
};
const AIDER_VERSION = '0.86.2';

const argv = process.argv.slice(2);
const ARCH = argv.includes('--arch') ? argv[argv.indexOf('--arch') + 1] : process.arch;
if (!['arm64', 'x64'].includes(ARCH)) throw new Error(`--arch 는 arm64 또는 x64: ${ARCH}`);
const NODE_ARCH = ARCH;                                   // node-v…-darwin-arm64 / darwin-x64
const PY_TRIPLE = ARCH === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');
const CACHE = path.join(DIST, 'cache');
const WORK = path.join(DIST, `work-macos-${ARCH}`);
const OUT = path.join(DIST, `stage-macos-${ARCH}`);
const APPDIR = path.join(OUT, 'NCH.app');
const RES = path.join(APPDIR, 'Contents', 'Resources');
const STAGE = path.join(RES, 'nch');
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'package.json'), 'utf8')).version;

const log = (m) => console.log(`\n▶ ${m}`);
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function run(cmd, a, opts = {}) {
  console.log(`  $ ${path.basename(cmd)} ${a.join(' ')}`);
  execFileSync(cmd, a, { stdio: 'inherit', ...opts });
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

async function stageNode() {
  log(`Node ${NODE_VERSION} (darwin-${NODE_ARCH})`);
  const name = `node-v${NODE_VERSION}-darwin-${NODE_ARCH}`;
  const tarball = await cached(`https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.gz`, `${name}.tar.gz`);
  const sums = await cached(`https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`, `node-v${NODE_VERSION}-SHASUMS256.txt`);
  const want = fs.readFileSync(sums, 'utf8').split('\n').find((l) => l.endsWith(`  ${name}.tar.gz`))?.split(' ')[0];
  const got = sha256(tarball);
  if (!want || want !== got) throw new Error(`Node SHA-256 불일치: 기대 ${want} / 받은 ${got}`);
  const dest = path.join(STAGE, 'runtime', 'node');
  fs.mkdirSync(dest, { recursive: true });
  run('tar', ['-xzf', tarball, '-C', dest, '--strip-components=1']);
  return path.join(dest, 'bin', 'node');
}

async function stagePython() {
  log(`Python ${PY_VERSION} (${PY_TRIPLE}) + aider ${AIDER_VERSION}`);
  const name = `cpython-${PY_VERSION}+${PY_RELEASE}-${PY_TRIPLE}-install_only.tar.gz`;
  const tarball = await cached(`https://github.com/astral-sh/python-build-standalone/releases/download/${PY_RELEASE}/${encodeURIComponent(name)}`, name);
  const got = sha256(tarball);
  if (got !== PY_SHA256[ARCH]) throw new Error(`Python SHA-256 불일치: 기대 ${PY_SHA256[ARCH]} / 받은 ${got}`);
  const dest = path.join(STAGE, 'runtime', 'python');
  fs.mkdirSync(dest, { recursive: true });
  run('tar', ['-xzf', tarball, '-C', dest, '--strip-components=1']);
  const py = path.join(dest, 'bin', 'python3');
  const env = { ...process.env, PYTHONUTF8: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONNOUSERSITE: '1' };
  run(py, ['-m', 'pip', 'install', '--no-warn-script-location', '--no-cache-dir', `aider-chat==${AIDER_VERSION}`], { env });
  run(py, ['-m', 'aider', '--version'], { env });
  return py;
}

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
    if (SKIP_TOP.has(f.split('/')[0]) || f === '.gitignore') continue;
    fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(app, f));
  }
  log('Playwright + Chromium (검증용 브라우저)');
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: '0', npm_config_fund: 'false', npm_config_audit: 'false' };
  run(node, [npmCli(), 'ci', '--omit=dev', '--ignore-scripts'], { cwd: app, env });
  run(node, [path.join(app, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], { cwd: app, env });
  try { run(py, ['-m', 'compileall', '-q', '-x', 'node_modules|fixtures', app]); } catch { console.log('  ⚠ 일부 파일은 컴파일하지 않음(시험용 예제 등) — 실행에는 영향 없음'); }
  fs.copyFileSync(path.join(ROOT, 'packaging', 'launcher', 'nch-launcher.js'), path.join(STAGE, 'nch-launcher.js'));
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(STAGE, 'LICENSE.txt'));
}

function stageWeb(node) {
  log('웹 빌드 (Next standalone)');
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
  if (!fs.existsSync(path.join(standalone, 'server.js'))) throw new Error('standalone/server.js 가 없음');
  const dest = path.join(STAGE, 'app', 'web');
  fs.cpSync(standalone, dest, { recursive: true });
  fs.cpSync(path.join(work, '.next', 'static'), path.join(dest, '.next', 'static'), { recursive: true });
  fs.cpSync(path.join(work, 'public'), path.join(dest, 'public'), { recursive: true });
  for (const f of fs.readdirSync(dest)) if (f.startsWith('.env')) rm(path.join(dest, f));
}

function thirdParty(py) {
  log('제3자 고지 (THIRD_PARTY_NOTICES.txt)');
  const lines = [
    'NCH (Noxbly Complex Harness) — 함께 들어 있는 제3자 소프트웨어 / Bundled third-party software',
    'Full license texts are included next to each component inside NCH.app/Contents/Resources/nch.',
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

function bundle() {
  log('NCH.app 묶기');
  const contents = path.join(APPDIR, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'NCH'), path.join(contents, 'MacOS', 'NCH'));
  fs.chmodSync(path.join(contents, 'MacOS', 'NCH'), 0o755);
  fs.copyFileSync(path.join(__dirname, 'nch.icns'), path.join(RES, 'nch.icns'));
  fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>NCH</string>
  <key>CFBundleDisplayName</key><string>NCH</string>
  <key>CFBundleIdentifier</key><string>com.noxbly.nch</string>
  <key>CFBundleVersion</key><string>${APP_VERSION}</string>
  <key>CFBundleShortVersionString</key><string>${APP_VERSION}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>NCH</string>
  <key>CFBundleIconFile</key><string>nch.icns</string>
  <key>LSMinimumSystemVersion</key><string>13.5</string>
  <key>LSArchitecturePriority</key><array><string>${ARCH === 'arm64' ? 'arm64' : 'x86_64'}</string></array>
  <key>NSHumanReadableCopyright</key><string>Copyright (c) 2026 NOXBLY R&amp;D</string>
</dict>
</plist>
`);
  // Apple 서명 없이 ad-hoc 서명 — Apple Silicon 은 서명 없는 실행 파일을 막으므로 최소한 필요(경고 창은 그대로 뜸)
  log('ad-hoc 서명 (codesign -s -)');
  run('codesign', ['--force', '--deep', '--sign', '-', APPDIR]);
  run('codesign', ['--verify', '--deep', '--strict', APPDIR]);
}

function writeSum(file) {
  const sum = sha256(file);
  fs.writeFileSync(`${file}.sha256`, `${sum}  ${path.basename(file)}\n`);
  console.log(`\n✔ ${file}\n  ${(fs.statSync(file).size / 1048576).toFixed(0)} MB · SHA-256 ${sum}`);
}

function pack() {
  log('.tar.gz (터미널 설치용)');
  const tgz = path.join(DIST, `nch-${APP_VERSION}-macos-${ARCH}.tar.gz`);
  rm(tgz);
  run('tar', ['-czf', tgz, '-C', OUT, 'NCH.app']);
  writeSum(tgz);

  log('.dmg (Applications 로 끌어다 놓기)');
  const dmgDir = path.join(WORK, 'dmg');
  rm(dmgDir);
  fs.mkdirSync(dmgDir, { recursive: true });
  run('cp', ['-R', APPDIR, dmgDir]);
  fs.symlinkSync('/Applications', path.join(dmgDir, 'Applications'));
  const dmg = path.join(DIST, `NCH-${APP_VERSION}-macOS-${ARCH}.dmg`);
  rm(dmg);
  for (let i = 1; ; i++) { // hdiutil 은 가끔 "Resource busy" 로 실패 — 몇 번 다시
    try { run('hdiutil', ['create', '-volname', 'NCH', '-srcfolder', dmgDir, '-ov', '-format', 'UDZO', '-imagekey', 'zlib-level=9', dmg]); break; }
    catch (e) { if (i >= 4) throw e; console.log(`  hdiutil 실패 — ${i * 5}초 뒤 다시`); execFileSync('sleep', [String(i * 5)]); }
  }
  writeSum(dmg);
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('macOS 에서만 빌드할 수 있습니다');
  if (ARCH !== process.arch) console.log(`⚠ 이 Mac 은 ${process.arch}, 만들 판은 ${ARCH} — aider 의존성이 맞는 CPU 용으로 설치되는지 주의`);
  console.log(`NCH ${APP_VERSION} macOS(${ARCH}) 설치 파일 빌드`);
  rm(OUT);
  fs.mkdirSync(STAGE, { recursive: true });
  const node = await stageNode();
  const py = await stagePython();
  stageApp(node, py);
  stageWeb(node);
  thirdParty(py);
  bundle();
  pack();
}

main().catch((e) => { console.error(`\n✖ ${e.message}`); process.exit(1); });
