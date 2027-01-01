/**
 * 코드 어시스턴트 ② 고치기 (2026-12-31) — 요청대로 고른 파일을 프로젝트 복사본에서 고치고 빌드로 확인(assist-edit.py).
 * 보관: <VIZ_ROOT>/assist/<id>/edits/<editId>/
 *   meta.json       요청·파일·모델·빌드 방식·상태·시작 때 파일 지문(반영 때 충돌 확인)·반영한 파일
 *   request.txt     요청 글
 *   progress.json   진행 중 단계(assist-edit.py 가 씀) · edit.json 결과 · changes.patch · changed/<경로> · edit.log · calls/
 * 서버 전체에서 고치기 하나(묻기와도 함께 돌지 않음 — CPU 전용 PC 에서 모델 둘을 같이 올리면 메모리가 모자람).
 * "프로젝트에 반영"은 풀어 둔 소스(tree)만 바꿈 — 올린 원본 압축은 그대로, 다음 질문·고치기는 반영한 내용을 봄.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { PYTHON, VIZ_ROOT } from './config';
import { assist, AssistMeta } from './assist';
import { EDIT_FALLBACK_SECONDS } from './edit-fallback';

export const EDIT_ID_RE = /^e-[a-z0-9]{10}$/;
export const EDIT_MAX_FILES = 6;
export const EDIT_REQUEST_MAX = 4000;
const EDIT_TIMEOUT_MS = 70 * 60 * 1000; // assist-edit.py 의 전체 상한(40분) + 마지막 빌드·테스트 여유

export type EditMode = 'container' | 'local' | 'none';
export interface EditMeta {
  id: string;
  projectId: string;
  chatId: string;
  by: string;
  createdAt: string;
  finishedAt?: string;
  request: string;
  files: string[];
  model: string;
  mode: EditMode;
  modeReason?: string;
  tests: boolean;
  rounds: number;
  /** 첫 모델이 실패했을 때만 쓸 보조 모델(lib/edit-fallback.ts) */
  fallback?: string;
  status: 'running' | 'done' | 'failed' | 'stopped' | 'interrupted';
  error?: string;
  /** 시작 때 tree 파일 내용의 sha1 — 반영할 때 그 사이 다른 반영으로 바뀌었는지 확인 */
  base: Record<string, string>;
  applied?: { files: string[]; at: string; by: string };
}
export interface EditResult {
  ok: boolean; built: boolean; buildSkipped: string | null; buildSkippedVars?: Record<string, string>; mode: EditMode; model: string;
  files: { file: string; diff: string; adds: number; dels: number }[];
  requested: string[]; reverted: { file: string; note: string; vars: Record<string, string | number>; round: number }[]; removedNew: string[];
  rounds: { n: number; model?: string; accepted: boolean; errors: number | null; note: string | null; vars: Record<string, string | number>; seconds: number; model_seconds?: number }[];
  before: number | null; after: number | null; baselineOk: boolean | null;
  lang?: 'java' | 'node' | null;
  final: { ok: boolean; tool: string | null; check?: string | null; note?: string | null; failure?: string | null; tests: { run: number; failures: number; errors: number; skipped: number } | null; failedTests?: unknown[]; hint?: string | null; reason?: string | null; errorCount: number; errors: { file: string; line: number; msg: string }[] } | null;
  fallback?: { model: string; ok: boolean; adopted: boolean; why: 'failed' | 'tests' } | null;
  reason: string | null; reasonVars: Record<string, string | number>; seconds: number; calls: number;
}

const editDir = (id: string, eid: string) => path.join(assist.editsDir(id), eid);
const sha1 = (p: string) => { try { return crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex'); } catch { return ''; } };
function readJson<T>(p: string): T | null { try { return JSON.parse(fs.readFileSync(p, 'utf8')) as T; } catch { return null; } }
function writeMeta(e: EditMeta) {
  const p = path.join(editDir(e.projectId, e.id), 'meta.json');
  fs.writeFileSync(p + '.tmp', JSON.stringify(e, null, 1));
  fs.renameSync(p + '.tmp', p);
}
function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
}

export function getEdit(id: string, eid: string): EditMeta | null {
  if (!EDIT_ID_RE.test(eid)) return null;
  const e = readJson<EditMeta>(path.join(editDir(id, eid), 'meta.json'));
  if (e && e.status === 'running' && assist.editing?.key !== `${id}/${e.chatId}/${eid}`) {
    e.status = 'interrupted'; e.error = '서버가 다시 시작되어 중단되었습니다. 다시 고쳐 보세요.'; e.finishedAt = new Date().toISOString();
    writeMeta(e);
  }
  return e;
}
export const editProgress = (id: string, eid: string) => readJson<Record<string, unknown>>(path.join(editDir(id, eid), 'progress.json'));
export const editResult = (id: string, eid: string) => readJson<EditResult>(path.join(editDir(id, eid), 'edit.json'));
export const editLogPath = (id: string, eid: string) => path.join(editDir(id, eid), 'edit.log');

/** 고치기 시작 — 문자열은 거절 이유 */
export function startEdit(m: AssistMeta, input: { chatId: string; by: string; request: string; files: string[]; model: string; mode: EditMode; modeReason?: string; tests: boolean; rounds: number; fallback?: string }): EditMeta | string {
  if (assist.editing) return '다른 고치기 작업이 진행 중입니다. 끝난 뒤에 다시 하세요.';
  if (assist.isAsking()) return '질문에 답하는 중입니다. 끝난 뒤에 고치기를 시작하세요.';
  const eid = `e-${crypto.randomBytes(8).toString('hex').slice(0, 10)}`;
  const dir = editDir(m.id, eid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'request.txt'), input.request, 'utf8');
  const tree = assist.treeDir(m.id);
  const e: EditMeta = {
    id: eid, projectId: m.id, chatId: input.chatId, by: input.by, createdAt: new Date().toISOString(), request: input.request, files: input.files,
    model: input.model, mode: input.mode, modeReason: input.modeReason, tests: input.tests, rounds: input.rounds, fallback: input.fallback, status: 'running',
    base: Object.fromEntries(input.files.map((f) => [f, sha1(path.join(tree, ...f.split('/')))])),
  };
  writeMeta(e);
  const args = [path.join(VIZ_ROOT, 'assist-edit.py'), assist.sourcePath(m), '--tree', tree, '--out', dir, '--request-file', path.join(dir, 'request.txt'),
    '--files', input.files.join(','), '--model', input.model, '--mode', input.mode, '--rounds', String(input.rounds), ...(input.tests ? ['--tests'] : []),
    ...(input.fallback ? ['--fallback-model', input.fallback, '--fallback-timeout', String(EDIT_FALLBACK_SECONDS)] : [])];
  const child = spawn(PYTHON, args, { cwd: VIZ_ROOT, windowsHide: true, detached: process.platform !== 'win32', env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
  const key = `${m.id}/${input.chatId}/${eid}`;
  let stopped = false, err = '';
  assist.editing = { key, kill: () => { stopped = true; killTree(child); } };
  child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  child.stdout.on('data', () => { /* 마지막 줄 요약은 edit.json 에 같이 있음 */ });
  const timer = setTimeout(() => { stopped = true; err = '시간 제한을 넘겨 멈췄습니다.'; killTree(child); }, EDIT_TIMEOUT_MS);
  const done = (code: number | null, why?: string) => {
    clearTimeout(timer);
    if (assist.editing?.key === key) assist.editing = null;
    const cur = readJson<EditMeta>(path.join(dir, 'meta.json'));
    if (!cur) return;
    const res = editResult(m.id, eid);
    cur.finishedAt = new Date().toISOString();
    if (stopped && !res) { cur.status = 'stopped'; cur.error = err.includes('시간 제한') ? err : '멈췄습니다.'; }
    else if (code === 0 && res) cur.status = 'done';
    else { cur.status = 'failed'; cur.error = why || err.trim().split('\n').slice(-3).join(' ').slice(0, 500) || `고치기 실패 (종료 코드 ${code})`; }
    try { fs.rmSync(path.join(dir, 'progress.json'), { force: true }); } catch { /* 무시 */ }
    writeMeta(cur);
  };
  child.on('close', (code) => done(code));
  child.on('error', (ex) => done(null, `파이썬을 실행하지 못했습니다: ${ex.message}`));
  return e;
}

export function stopEdit(id: string, eid: string): boolean {
  const e = getEdit(id, eid);
  if (!e || e.status !== 'running' || assist.editing?.key !== `${id}/${e.chatId}/${eid}`) return false;
  assist.editing.kill();
  return true;
}

/** 고른 파일만 .patch — changes.patch 를 파일별로 잘라 고름 */
export function editPatch(id: string, eid: string, only?: string[]): string | null {
  let text = '';
  try { text = fs.readFileSync(path.join(editDir(id, eid), 'changes.patch'), 'utf8'); } catch { return null; }
  if (!only?.length) return text;
  const parts = text.split(/(?=^--- a\/)/m);
  return parts.filter((p) => { const m = /^--- a\/(.+)$/m.exec(p); return m && only.includes(m[1]); }).join('');
}

/**
 * 프로젝트에 반영 — 고른 파일의 고친 내용을 tree 에 씀. 빌드로 확인했는데 통과하지 못한 결과는 거절.
 * 시작 뒤 같은 파일을 다른 반영으로 바꿨으면 그 파일은 건너뜀(conflicts).
 */
export function applyEdit(id: string, eid: string, files: string[], by: string): { applied: string[]; conflicts: string[] } | string {
  const e = getEdit(id, eid);
  if (!e || e.status !== 'done') return '끝난 고치기 결과가 없습니다.';
  if (e.applied) return '이미 프로젝트에 반영했습니다.';
  const res = editResult(id, eid);
  if (!res) return '고치기 결과를 읽지 못했습니다.';
  if (res.built && !res.ok) return '빌드 확인을 통과하지 못한 결과는 반영할 수 없습니다(.patch 로 받아 직접 확인하세요).';
  const changed = new Set(res.files.map((f) => f.file));
  const pick = files.filter((f) => changed.has(f));
  if (!pick.length) return '반영할 파일을 고르세요.';
  const tree = assist.treeDir(id);
  const applied: string[] = [], conflicts: string[] = [], idx: { path: string; size: number; lines: number }[] = [];
  for (const f of pick) {
    const dst = path.join(tree, ...f.split('/'));
    if (sha1(dst) !== e.base[f]) { conflicts.push(f); continue; }
    const src = path.join(editDir(id, eid), 'changed', ...f.split('/'));
    const buf = fs.readFileSync(src);
    fs.writeFileSync(dst, buf);
    applied.push(f);
    idx.push({ path: f, size: buf.length, lines: buf.toString('utf8').split('\n').length - (buf.toString('utf8').endsWith('\n') ? 1 : 0) });
  }
  if (idx.length) assist.updateIndex(id, idx);
  if (applied.length) { e.applied = { files: applied, at: new Date().toISOString(), by }; writeMeta(e); }
  return { applied, conflicts };
}
