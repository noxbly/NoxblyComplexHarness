/** 실행 환경 점검 (서버 전용): 하네스가 실제로 돌 수 있는지 하나씩 확인 */
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { HARNESS, OLLAMA_URL, PYTHON, VIZ_ROOT } from './config';
import { readHarnessConfig } from './harness-config';
import { roomForAccurate } from './memory';
import { isCloudTag } from './ollama-http';

export type CheckState = 'ok' | 'warn' | 'fail';
export interface Check { key: string; label: string; state: CheckState; detail: string; hint?: string; }
export interface OllamaModel { name: string; size: number; loaded: boolean; /** 외부 서버에서 도는 Ollama 클라우드 모델 — 고르는 목록에서 뺌 */ cloud?: boolean; }
export interface EnvReport {
  checkedAt: string;
  checks: Check[];
  models: OllamaModel[];
  ladder: string[];
  visionModel: string | null;
  builtinLadder?: string[];
  ladderSource?: 'config' | 'harness';
  /** 웹 페이지(html)에 쓰는 순서가 기본 순서와 다르면 그 순서(harness.py default_ladder 와 같은 규칙), 같으면 null */
  webLadder?: string[] | null;
}

function run(cmd: string, args: string[], cwd = VIZ_ROOT, timeout = 20000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout || ''}${stderr || ''}`.trim() || (err ? err.message : '') });
    });
  });
}

async function getJson(url: string): Promise<any | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000), cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/**
 * 기본 모델 순서·비전 모델. 순서는 환경설정에서 정한 값(.viz-harness.json)이 있으면 그것, 없으면 harness.py 소스의
 * CODER_LADDER(웹에 따로 적어 두면 어긋나므로 소스에서 직접 읽음). builtinLadder 는 항상 소스 값.
 */
export function harnessDefaults(): { ladder: string[]; visionModel: string | null; builtinLadder: string[]; ladderSource: 'config' | 'harness' } {
  const b = builtinDefaults();
  const cfg = readHarnessConfig().ladder;
  return cfg ? { ...b, ladder: cfg, builtinLadder: b.ladder, ladderSource: 'config' } : { ...b, builtinLadder: b.ladder, ladderSource: 'harness' };
}

function builtinDefaults(): { ladder: string[]; visionModel: string | null } {
  try {
    const src = fs.readFileSync(HARNESS, 'utf8');
    const block = src.match(/CODER_LADDER\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? '';
    const ladder = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => !l.startsWith('#'))
      .map((l) => l.match(/^"([^"]+)"/)?.[1])
      .filter((x): x is string => !!x);
    const visionModel = src.match(/^VISION_MODEL\s*=\s*"([^"]+)"/m)?.[1] ?? null;
    return { ladder, visionModel };
  } catch {
    return { ladder: [], visionModel: null };
  }
}

/** harness.py default_ladder('html') 과 같은 규칙 — 순서를 정하지 않았고, 설치돼 있고, 메모리가 넉넉할 때만 */
function webLadder(d: { ladder: string[]; ladderSource: string }, installed: string[]): string[] | null {
  if (d.ladderSource === 'config' || !d.ladder.length || !roomForAccurate()) return null;
  let first = (process.env.HARNESS_WEB_FIRST_MODEL || '').trim();
  try { first ||= fs.readFileSync(HARNESS, 'utf8').match(/^WEB_FIRST_MODEL\s*=\s*"([^"]+)"/m)?.[1] ?? ''; } catch { /* 없음 */ }
  if (!first.startsWith('ollama/') || !installed.some((n) => sameModel(n, first.slice('ollama/'.length)))) return null;
  return [first, ...d.ladder.slice(-1).filter((m) => m !== first)];
}

const sameModel = (a: string, b: string) => {
  const n = (s: string) => (s.includes(':') ? s : `${s}:latest`);
  return n(a) === n(b);
};

/** aider 실행 파일 — harness.py 의 find_aider() 와 같은 순서로 찾음.
 *  aider-install 이 바꾼 PATH 는 새 터미널부터 적용되어, 그 전에 켠 웹 서버는 PATH 만으로 못 찾기 때문 */
function findAider(): { path: string | null; viaPath: boolean } {
  const env = process.env.HARNESS_AIDER;
  if (env) return { path: fs.existsSync(env) ? env : null, viaPath: false };
  const win = process.platform === 'win32';
  const exe = win ? 'aider.exe' : 'aider';
  for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, exe))) return { path: path.join(dir, exe), viaPath: true };
  }
  const cands = [path.join(os.homedir(), '.local', 'bin', exe)];
  if (win && process.env.LOCALAPPDATA) {
    const base = path.join(process.env.LOCALAPPDATA, 'Programs', 'Python');
    try { for (const d of fs.readdirSync(base)) cands.push(path.join(base, d, 'Scripts', exe)); } catch { /* 없음 */ }
  }
  return { path: cands.find((c) => fs.existsSync(c)) || null, viaPath: false };
}

export async function checkEnv(): Promise<EnvReport> {
  const checks: Check[] = [];
  const { ladder, visionModel, builtinLadder, ladderSource } = harnessDefaults();

  const aiderBin = findAider();
  const [py, aider, pw, version, tags, ps, javac, junit, sandbox] = await Promise.all([
    run(PYTHON, ['--version']),
    // HARNESS_AIDER 가 python 실행 파일이면 python -m aider (설치 파일 내장 Python — harness.py aider_argv 와 같음)
    aiderBin.path ? run(aiderBin.path, /^python3?(\.exe)?$/i.test(path.basename(aiderBin.path)) ? ['-m', 'aider', '--version'] : ['--version'], VIZ_ROOT, 30000) : Promise.resolve({ ok: false, out: '' }),
    run('node', ['-e', "const p=require('playwright');const e=p.chromium.executablePath();console.log((require('fs').existsSync(e)?'OK ':'MISSING ')+e)"]),
    getJson(`${OLLAMA_URL}/api/version`),
    getJson(`${OLLAMA_URL}/api/tags`),
    getJson(`${OLLAMA_URL}/api/ps`),
    run('javac', ['-version']),
    run(PYTHON, [HARNESS, '--find-junit'], VIZ_ROOT),
    run(PYTHON, [HARNESS, '--java-sandbox-status'], VIZ_ROOT, 60000),
  ]);

  checks.push({ key: 'python', label: 'Python', state: py.ok ? 'ok' : 'fail', detail: py.ok ? py.out : `${PYTHON} 실행 실패: ${py.out}`, hint: py.ok ? undefined : 'HARNESS_PYTHON 환경변수로 경로를 지정할 수 있습니다.' });
  checks.push({ key: 'harness', label: 'harness.py · verify.js', state: fs.existsSync(HARNESS) && fs.existsSync(path.join(VIZ_ROOT, 'verify.js')) ? 'ok' : 'fail', detail: VIZ_ROOT });

  if (aider.ok) {
    const ver = (aider.out.split('\n').pop() || aider.out).replace(/^__main__\.py\b/, 'aider'); // python -m aider 는 __main__.py 0.86.2 로 찍힘
    checks.push({ key: 'aider', label: 'aider', state: 'ok', detail: aiderBin.viaPath ? ver : `${ver} · ${aiderBin.path}` });
  } else {
    checks.push({
      key: 'aider', label: 'aider', state: 'fail',
      detail: aiderBin.path ? `${aiderBin.path} 실행 실패: ${aider.out}` : '설치 위치에서 찾을 수 없음',
      hint: aiderBin.path ? 'HARNESS_AIDER 환경변수로 다른 경로를 지정할 수 있습니다.' : 'python -m pip install aider-install 후 aider-install 실행',
    });
  }

  const pwOk = pw.ok && pw.out.startsWith('OK');
  checks.push({
    key: 'playwright', label: 'Playwright (검증용 브라우저)', state: pwOk ? 'ok' : 'fail',
    detail: pw.out.replace(/^(OK|MISSING) /, '') || '확인 실패',
    hint: pwOk ? undefined : 'NCH 폴더에서 npm i 후 npx playwright install chromium',
  });

  // java 모드(12-25 1단계)용 — 없어도 html·viz 는 되므로 경고만
  checks.push({
    key: 'java', label: 'JDK (java 모드용)', state: javac.ok ? 'ok' : 'warn',
    detail: javac.ok ? javac.out.split('\n').pop() || javac.out : 'javac 를 찾을 수 없음 — java 모드 실행은 실패합니다',
    hint: javac.ok ? undefined : 'JDK 17 이상을 설치하고 PATH 에 넣으세요 (JDK 23 이하면 실행 중 파일·네트워크 차단도 됨)',
  });

  // java 모드 2단계(12-25): JUnit 테스트를 쓸 때만 필요 — 실행 양식의 "JUnit 받기"로 받을 수 있음
  let junitPath: string | null = null;
  try { junitPath = JSON.parse(junit.out.split('\n').pop() || '{}').path ?? null; } catch { junitPath = null; }
  checks.push({
    key: 'junit', label: 'JUnit (java 테스트용)', state: junitPath ? 'ok' : 'warn',
    detail: junitPath ?? 'JUnit 콘솔 실행 파일 없음 — JUnit 테스트를 넣은 java 실행은 실패합니다',
    hint: junitPath ? undefined : 'java 모드 실행 양식의 "JUnit 받기" 또는 python harness.py --install-junit',
  });

  // java 실행 격리 (12-26): 컨테이너·보안 관리자면 정상, 격리 없음은 경고, 실행 거부도 경고(html·viz 는 영향 없음)
  let sb: { kind?: string; reason?: string; jdk?: number; runtime?: string | null } = {};
  try { sb = JSON.parse(sandbox.out.split('\n').pop() || '{}'); } catch { sb = {}; }
  checks.push({
    key: 'java-sandbox', label: '코드 실행 격리 (java·Next.js)', state: sb.kind === 'container' || sb.kind === 'securitymanager' ? 'ok' : 'warn',
    detail: sb.kind === 'container' ? `컨테이너 (${(sb.runtime ?? '').split(/[\\/]/).pop()})` : sb.kind === 'securitymanager' ? `보안 관리자 (JDK ${sb.jdk})`
      : sb.kind === 'unsafe' ? '격리 없이 실행 중 — 모델이 만든 코드가 이 PC 권한으로 실행됨' : `java 실행 거부 — ${sb.reason ?? '확인 실패'}`,
    hint: sb.kind === 'none' ? 'Docker·Podman 설치 또는 JDK 23 이하 — 아래 "코드 실행 격리"에서 방식 확인' : undefined,
  });

  const models: OllamaModel[] = ((tags?.models as any[]) ?? []).map((m) => ({
    name: String(m.name),
    size: Number(m.size) || 0,
    cloud: isCloudTag({ ...m, name: String(m.name) }) || undefined,
    loaded: ((ps?.models as any[]) ?? []).some((p) => p.name === m.name),
  }));
  checks.push({
    key: 'ollama', label: 'Ollama', state: version ? 'ok' : 'fail',
    detail: version ? `v${version.version} · ${OLLAMA_URL} · 모델 ${models.length}개` : `${OLLAMA_URL} 에 연결할 수 없음`,
    hint: version ? undefined : 'Ollama 앱을 실행하거나 터미널에서 ollama serve',
  });

  if (version) {
    const want = ladder.filter((m) => m.startsWith('ollama/')).map((m) => m.slice('ollama/'.length));
    const missing = want.filter((w) => !models.some((m) => sameModel(m.name, w)));
    const cloud = want.filter((w) => isCloudTag({ name: w }) || models.some((m) => m.cloud && sameModel(m.name, w)));
    if (cloud.length) checks.push({ key: 'ladder', label: '기본 모델 순서', state: 'fail', detail: `클라우드 모델은 쓸 수 없음: ${cloud.join(', ')}`, hint: '질문과 소스가 외부 서버로 나갑니다. 아래 기본 모델 순서에서 빼세요.' });
    else checks.push({
      key: 'ladder', label: '기본 모델 순서', state: missing.length ? 'fail' : 'ok',
      detail: missing.length ? `받지 않은 모델: ${missing.join(', ')}` : want.join(' → '),
      hint: missing.length ? missing.map((m) => `ollama pull ${m}`).join(' / ') : undefined,
    });
    if (visionModel) {
      const has = models.some((m) => sameModel(m.name, visionModel));
      checks.push({
        key: 'vision', label: '비전 모델 (참고 이미지용)', state: has ? 'ok' : 'warn',
        detail: has ? visionModel : `${visionModel} 없음 — 참고 이미지를 넣은 실행은 실패합니다`,
        hint: has ? undefined : `ollama pull ${visionModel}`,
      });
    }
  }

  return { checkedAt: new Date().toISOString(), checks, models, ladder, visionModel, builtinLadder, ladderSource, webLadder: webLadder({ ladder, ladderSource }, models.map((m) => m.name)) };
}
