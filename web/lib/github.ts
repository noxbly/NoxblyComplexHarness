/**
 * GitHub 저장소 설정 + 결과를 새 브랜치로 내보내기 (2026-12-27, 사용자 요청 — "추가 기능 검토 ⑦")
 *
 * 설정(환경설정 → GitHub, 전체 관리자): 저장소 주소(https://github.com/<owner>/<repo>)·기준 브랜치·토큰·커밋 작성자.
 *   저장: 이 PC 파일 VIZ_ROOT/.viz-git.json(git 제외). 토큰은 DB 에 두지 않음(.viz-db-config.json 비밀번호와 같은 생각) —
 *   화면에는 끝 4자만(__masked__:…abcd), 그 값이 그대로 오면 기존 토큰 유지. 토큰은 fine-grained PAT(그 저장소만, Contents: Read and write) 권장.
 * 내보내기(관리자 누구나): 항상 **새 브랜치**만 만든다 — 이미 있는 브랜치 이름이면 거절, 강제 push 없음, 기준 브랜치는 건드리지 않음.
 *   · 실행 결과: 다운로드와 같은 묶음(lib/run-result.ts)을 저장소의 지정 폴더에 써서 커밋
 *   · 마이그레이션 단계: 원본 대비 .patch(lib/migration-patch.ts)를 기준 브랜치에 `git apply` — 저장소가 올린 압축과
 *     달라져 맞지 않으면 덮어쓰지 않고 실패(경로 앞부분이 한 단계 더 있으면 -p2 로 다시 시도). 패치에 blob 해시가 없고 기준 브랜치도
 *     얕게 받으므로 3-way 병합은 쓰지 않음(어차피 "직접 적용"으로 떨어짐)
 *   · push 뒤 PR 만들기 주소(compare)를 돌려줌 — PR 은 사람이 GitHub 에서
 * 안전: 토큰은 명령줄이 아니라 환경 변수(GIT_CONFIG_*)로 http.extraheader 에 넣어 프로세스 목록·.git/config 에 안 남김,
 *   사용자 git 설정(credential helper 등)은 읽지 않음(GIT_CONFIG_NOSYSTEM·빈 GLOBAL), 출력에서 토큰을 지움, 작업 폴더는 끝나면 지움.
 *   주소는 github.com 의 owner/repo 형식만(다른 호스트·사용자 정보·경로 금지).
 */
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { VIZ_ROOT } from './config';

export interface GitRepo {
  id: string;
  name: string;
  owner: string;
  repo: string;
  baseBranch: string;
  token: string;
  authorName: string;
  authorEmail: string;
  updatedBy: string;
  updatedAt: string;
}
export interface GitLog { at: string; by: string; repo: string; branch: string; source: string; ok: boolean; error?: string; url?: string }

const FILE = path.join(VIZ_ROOT, '.viz-git.json');
const MASK = '__masked__:';
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

export class GitError extends Error {}

function load(): { repos: GitRepo[]; log: GitLog[] } {
  try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); return { repos: d.repos ?? [], log: d.log ?? [] }; } catch { return { repos: [], log: [] }; }
}
function save(d: { repos: GitRepo[]; log: GitLog[] }) {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

/** https://github.com/owner/repo(.git)(/) → { owner, repo } — 그 밖의 형식은 GitError */
export function parseRepoUrl(raw: string): { owner: string; repo: string } {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new GitError('저장소 주소 형식이 아닙니다. 예) https://github.com/owner/repo'); }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'github.com' || u.username || u.password || u.port || u.search || u.hash) {
    throw new GitError('GitHub 저장소 주소(https://github.com/owner/repo)만 쓸 수 있습니다.');
  }
  const parts = u.pathname.replace(/\/+$/, '').replace(/\.git$/, '').split('/').filter(Boolean);
  if (parts.length !== 2 || !OWNER_RE.test(parts[0]) || !REPO_RE.test(parts[1]) || parts[1] === '.' || parts[1] === '..') {
    throw new GitError('주소는 https://github.com/<owner>/<repo> 형식이어야 합니다.');
  }
  return { owner: parts[0], repo: parts[1] };
}

export const repoUrl = (r: { owner: string; repo: string }) => `https://github.com/${r.owner}/${r.repo}`;
export const publicRepo = (r: GitRepo) => ({ ...r, token: r.token ? `${MASK}…${r.token.slice(-4)}` : '', url: repoUrl(r) });
export const listRepos = () => load().repos;
export const recentGitLog = () => load().log;

/** 브랜치 이름 — git check-ref-format 규칙의 안전한 부분집합 */
export function checkBranch(b: string): string {
  const x = b.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(x) || x.includes('..') || x.includes('//') || x.endsWith('/') || x.endsWith('.lock') || x.endsWith('.')) {
    throw new GitError(`브랜치 이름이 올바르지 않습니다: ${x || '(빈 값)'} — 영문·숫자·. _ - / 만, 100자까지`);
  }
  return x;
}

export function saveRepo(p: Record<string, unknown>, user: string): GitRepo {
  const d = load();
  const id = typeof p.id === 'string' && p.id ? p.id : null;
  const prev = id ? d.repos.find((r) => r.id === id) : undefined;
  if (id && !prev) throw new GitError('저장소 설정을 찾을 수 없습니다.');
  const name = String(p.name ?? '').trim();
  if (name.length < 1 || name.length > 50) throw new GitError('이름을 50자 이내로 적어 주세요.');
  const { owner, repo } = parseRepoUrl(String(p.url ?? ''));
  const baseBranch = checkBranch(String(p.baseBranch ?? 'main') || 'main');
  let token = String(p.token ?? '').trim();
  if (prev && (token.startsWith(MASK) || token === '')) token = prev.token;
  if (!token) throw new GitError('토큰을 넣어 주세요(fine-grained token, 이 저장소의 Contents: Read and write).');
  if (token.length > 255 || /\s/.test(token)) throw new GitError('토큰 형식이 올바르지 않습니다.');
  const authorName = String(p.authorName ?? '').trim() || 'NCH';
  const authorEmail = String(p.authorEmail ?? '').trim() || 'nch@localhost';
  if (authorName.length > 80 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(authorEmail)) throw new GitError('커밋 작성자 이름·이메일을 확인해 주세요.');
  const r: GitRepo = { id: prev?.id ?? crypto.randomBytes(6).toString('hex'), name, owner, repo, baseBranch, token, authorName, authorEmail, updatedBy: user, updatedAt: new Date().toISOString() };
  d.repos = prev ? d.repos.map((x) => (x.id === r.id ? r : x)) : [...d.repos, r];
  save(d);
  return r;
}

export function deleteRepo(id: string): boolean {
  const d = load();
  const n = d.repos.length;
  d.repos = d.repos.filter((r) => r.id !== id);
  if (d.repos.length === n) return false;
  save(d);
  return true;
}

function addLog(e: GitLog) {
  try { const d = load(); d.log = [e, ...d.log].slice(0, 50); save(d); } catch { /* 무시 */ }
}

// ── git 실행 ────────────────────────────────────────────────────────────

/** 토큰은 환경 변수로만(명령줄·설정 파일에 안 남김). 사용자 git 설정은 읽지 않음 */
type Env = Record<string, string | undefined>;
export function gitEnv(token: string | null, home: string): Env {
  const cfg: [string, string][] = [['safe.directory', '*'], ['credential.helper', ''], ['core.autocrlf', 'false'], ['init.defaultBranch', 'main']];
  if (token) cfg.push(['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`]);
  const env: Env = {
    // Windows 네트워크(Winsock)에 필요한 값·프록시 — Node 의 process.env 는 Windows 에서 대소문자를 가리지 않음(SYSTEMROOT 가 빠지면 DNS 가 실패함)
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, SYSTEMDRIVE: process.env.SYSTEMDRIVE,
    COMSPEC: process.env.COMSPEC, PATHEXT: process.env.PATHEXT, TEMP: process.env.TEMP, TMP: process.env.TMP,
    HTTP_PROXY: process.env.HTTP_PROXY, HTTPS_PROXY: process.env.HTTPS_PROXY, NO_PROXY: process.env.NO_PROXY,
    HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, 'empty.gitconfig'),
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '',
    GIT_CONFIG_COUNT: String(cfg.length),
  };
  cfg.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}

function run(args: string[], cwd: string, env: Env, secret: string | null, timeout = 180_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, env: env as NodeJS.ProcessEnv, windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      let out = `${stdout}${stderr}`;
      if (secret) out = out.split(secret).join('***');
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ code, out: out.trim() });
    });
  });
}

const tail = (s: string, n = 400) => (s.length > n ? `…${s.slice(-n)}` : s);
function explain(out: string): string {
  if (/Authentication failed|could not read Username|403|401|Invalid username or password|Permission to .* denied/i.test(out)) return '토큰이 없거나 권한이 부족합니다(저장소의 Contents: Read and write 필요).';
  if (/Repository not found|not found/i.test(out)) return '저장소를 찾을 수 없습니다(주소 또는 토큰의 저장소 범위를 확인).';
  if (/couldn't find remote ref|Remote branch .* not found/i.test(out)) return '기준 브랜치가 저장소에 없습니다.';
  return tail(out);
}

/** 연결 확인 — 읽기(브랜치 목록)·기준 브랜치 존재·쓰기 권한(GitHub API permissions.push) */
export async function testRepo(id: string): Promise<{ ok: boolean; read: boolean; baseExists: boolean; push: boolean | null; defaultBranch: string | null; message: string }> {
  const r = listRepos().find((x) => x.id === id);
  if (!r) throw new GitError('저장소 설정을 찾을 수 없습니다.');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-git-'));
  try {
    fs.writeFileSync(path.join(home, 'empty.gitconfig'), '');
    const ls = await run(['ls-remote', '--heads', `${repoUrl(r)}.git`], home, gitEnv(r.token, home), r.token, 30_000);
    if (ls.code !== 0) return { ok: false, read: false, baseExists: false, push: null, defaultBranch: null, message: explain(ls.out) };
    const baseExists = ls.out.split('\n').some((l) => l.endsWith(`refs/heads/${r.baseBranch}`));
    let push: boolean | null = null;
    let defaultBranch: string | null = null;
    try {
      const res = await fetch(`https://api.github.com/repos/${r.owner}/${r.repo}`, {
        headers: { Authorization: `Bearer ${r.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'NCH', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(10_000), redirect: 'error',
      });
      if (res.ok) {
        const j = (await res.json()) as { permissions?: { push?: boolean }; default_branch?: string };
        push = j.permissions?.push ?? null;
        defaultBranch = j.default_branch ?? null;
      }
    } catch { /* API 를 못 써도 git 으로 읽기는 확인됨 */ }
    const ok = baseExists && push !== false;
    const message = !baseExists ? `기준 브랜치 "${r.baseBranch}" 가 없습니다${defaultBranch ? `(기본 브랜치는 "${defaultBranch}")` : ''}.`
      : push === false ? '읽기는 되지만 쓰기(push) 권한이 없습니다 — 토큰에 Contents: Read and write 를 주세요.'
        : push === null ? '읽기 확인됨(쓰기 권한은 내보낼 때 확인됩니다).' : '읽기·쓰기 모두 확인됨.';
    return { ok, read: true, baseExists, push, defaultBranch, message };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

export interface ExportInput {
  base: string;
  branch: string;
  message: string;
  authorName: string;
  authorEmail: string;
  files?: { name: string; data: Buffer }[];
  folder?: string;
  patchFile?: string;
  /** 패치를 저장소 안 이 폴더 기준으로 적용(git apply --directory) — 프로젝트가 저장소 하위 폴더에 있을 때 (12-31 코드 어시스턴트) */
  patchDir?: string;
}
export interface ExportResult { branch: string; commit: string; changed: number; strip?: number }

/** 저장소 경로 안전 검사 — 앞뒤 / 정리, .. ·절대 경로·.git 금지 */
export function safeRel(p: string): string {
  const x = p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (x && (x.split('/').some((s) => s === '..' || s === '.' || s === '' || s.toLowerCase() === '.git') || /^[A-Za-z]:/.test(x) || x.length > 200)) {
    throw new GitError(`경로가 올바르지 않습니다: ${p}`);
  }
  return x;
}

/**
 * 원격(remote) 하나에 새 브랜치로 내보내기 — 테스트에서는 로컬 bare 저장소 경로를 넘겨 씀.
 * 순서: 새 브랜치가 원격에 없는지 → 기준 브랜치를 얕게(depth 1) 받기 → 파일 쓰기 또는 패치 적용 → 커밋 → push(새 브랜치만)
 */
export async function exportToRemote(remote: string, token: string | null, x: ExportInput): Promise<ExportResult> {
  const base = checkBranch(x.base);
  const branch = checkBranch(x.branch);
  if (branch === base) throw new GitError('새 브랜치 이름이 기준 브랜치와 같습니다.');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nch-git-'));
  const wd = path.join(home, 'repo');
  const env = gitEnv(token, home);
  const g = async (args: string[], what: string, cwd = wd) => {
    const r = await run(args, cwd, env, token);
    if (r.code !== 0) throw new GitError(`${what} 실패: ${explain(r.out)}`);
    return r.out;
  };
  try {
    fs.writeFileSync(path.join(home, 'empty.gitconfig'), '');
    fs.mkdirSync(wd);
    const exists = await run(['ls-remote', '--heads', remote, `refs/heads/${branch}`], home, env, token, 30_000);
    if (exists.code !== 0) throw new GitError(`저장소 접속 실패: ${explain(exists.out)}`);
    if (exists.out.trim()) throw new GitError(`브랜치 "${branch}" 가 이미 있습니다 — 다른 이름을 쓰세요(덮어쓰지 않음).`);
    await g(['init', '-q'], '작업 폴더 만들기');
    await g(['remote', 'add', 'origin', remote], '원격 등록');
    await g(['fetch', '-q', '--depth', '1', 'origin', `refs/heads/${base}`], `기준 브랜치 "${base}" 받기`);
    await g(['checkout', '-q', '-b', branch, 'FETCH_HEAD'], '새 브랜치 만들기');
    let strip: number | undefined;
    if (x.patchFile) {
      // 올린 압축의 맨 위 폴더가 저장소에 없으면 -p2 (예: project/src/... ↔ src/...)
      let applied = false;
      const fails: string[] = [];
      const dir = safeRel(x.patchDir ?? '');
      const dirArg = dir ? [`--directory=${dir}`] : [];
      for (const p of [1, 2]) {
        const chk = await run(['apply', '--check', `-p${p}`, ...dirArg, x.patchFile], wd, env, token);
        if (chk.code === 0) {
          await g(['apply', '--index', '--whitespace=nowarn', `-p${p}`, ...dirArg, x.patchFile], '패치 적용');
          applied = true;
          strip = p;
          break;
        }
        fails.push(chk.out);
      }
      if (!applied) {
        // 경로가 아예 안 맞은 쪽("does not exist in index")보다 내용이 안 맞은 쪽의 오류가 원인을 더 잘 보여 줌
        const why = fails.find((f) => !/does not exist in index/.test(f)) ?? fails[0] ?? '';
        throw new GitError(`패치를 기준 브랜치 "${base}" 에 적용할 수 없습니다 — 올린 압축과 다른 판이거나 그 뒤에 바뀐 파일이 있습니다(덮어쓰지 않음): ${tail(why, 300)}`);
      }
    } else {
      const folder = safeRel(x.folder ?? '');
      for (const f of x.files ?? []) {
        const rel = safeRel(folder ? `${folder}/${f.name}` : f.name);
        if (!rel) continue;
        const abs = path.join(wd, ...rel.split('/'));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, f.data);
      }
      await g(['add', '-A', '--', folder || '.'], '파일 추가');
    }
    const diff = await run(['diff', '--cached', '--name-only'], wd, env, token);
    const changed = diff.out ? diff.out.split('\n').filter(Boolean).length : 0;
    if (!changed) throw new GitError('기준 브랜치와 달라진 파일이 없어 내보낼 것이 없습니다.');
    const who = ['-c', `user.name=${x.authorName}`, '-c', `user.email=${x.authorEmail}`];
    await g([...who, 'commit', '-q', '--no-verify', '-m', x.message], '커밋');
    const commit = (await g(['rev-parse', 'HEAD'], '커밋 확인')).trim();
    await g(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], 'push');
    return { branch, commit, changed, strip };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/** 설정한 GitHub 저장소로 내보내기 + 기록 */
export async function exportBranch(repoId: string, x: Omit<ExportInput, 'authorName' | 'authorEmail'>, user: string, source: string) {
  const r = listRepos().find((y) => y.id === repoId);
  if (!r) throw new GitError('저장소 설정을 찾을 수 없습니다 — 환경설정 → GitHub 에서 먼저 등록하세요.');
  try {
    const res = await exportToRemote(`${repoUrl(r)}.git`, r.token, { ...x, authorName: r.authorName, authorEmail: r.authorEmail });
    const url = `${repoUrl(r)}/tree/${res.branch.split('/').map(encodeURIComponent).join('/')}`;
    const compare = `${repoUrl(r)}/compare/${encodeURIComponent(x.base)}...${res.branch.split('/').map(encodeURIComponent).join('/')}?expand=1`;
    addLog({ at: new Date().toISOString(), by: user, repo: `${r.owner}/${r.repo}`, branch: res.branch, source, ok: true, url });
    return { ...res, url, compare, repo: `${r.owner}/${r.repo}` };
  } catch (e) {
    addLog({ at: new Date().toISOString(), by: user, repo: `${r.owner}/${r.repo}`, branch: x.branch, source, ok: false, error: String((e as Error).message).slice(0, 300) });
    throw e;
  }
}
