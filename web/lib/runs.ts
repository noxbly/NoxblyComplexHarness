/**
 * 실행 관리자 (서버 전용) — harness.py 를 자식 프로세스로 돌리고 이벤트를 모은다.
 *  · 한 번에 1개만 실행 (로컬 GPU 메모리 한계), 나머지는 대기열
 *  · 실행마다 runs/<id>/ : meta.json, events.jsonl, work/(작업 폴더), harness 산출물
 *  · 서버가 재시작되면 실행 중·대기였던 기록은 'interrupted' 로 정리
 *  · 2026-12-24: meta 는 파일이 원본이고, DB 접속 정보가 있으면 viz_runs 테이블에도 거울처럼 남김(viz-db.ts)
 */
import { ChildProcess, execFile, spawn } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { HARNESS, LIMITS, PYTHON, RUNS_DIR, VIZ_ROOT } from './config';
import { isActive } from './types';
import type { HEvent, RunFile, RunMeta, RunMode, SpaFramework } from './types';
import * as vizdb from './viz-db';
import { clip, notifyDone, secondsBetween } from './notify';
import { AssetIn, readAssets, writeAssets } from './run-assets';

export const ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;

interface Live {
  meta: RunMeta;
  events: HEvent[];
  emitter: EventEmitter;
  proc?: ChildProcess;
  cancelRequested?: boolean;
  finished?: boolean;
}

export interface CreateInput {
  task: string;
  target: string;
  mode: RunMode;
  ladder: string[];
  maxIters: number;
  dryRun: boolean;
  editFormat: 'whole' | 'diff' | 'udiff' | null;
  aiderTimeout: number | null;
  visionTimeout?: number | null;
  temperature?: number | null;
  spaFramework?: SpaFramework | null;
  spaMulti?: boolean;
  multiPage?: boolean;
  noQuality?: boolean;
  /** 계획 단계(12-26): 명세 텍스트 */
  plan?: string | null;
  /** SPA 여러 파일(12-26): 대상 파일 말고 작업 폴더에 함께 넣을 파일 (상대 경로 → 내용) */
  extraFiles?: { rel: string; buf: Buffer }[] | null;
  /** 실행한 관리자 이메일 (12-26) */
  createdBy?: string | null;
  /** java 모드 JUnit 테스트 코드 (확인을 거친 것) */
  javaTest?: { code: string; source: 'auto' | 'manual' } | null;
  /** 화면 표시용 시작 파일 이름 */
  source: string | null;
  /** 작업 폴더로 복사할 실제 파일 (루트의 시작 파일 또는 이전 실행의 initial 사본) */
  sourcePath: string | null;
  /** sourcePath 대신 내용을 직접 줄 때 (다른 기기 기록의 DB 사본에서 이어서 수정할 때) */
  sourceBuf?: Buffer | null;
  image: { buf: Buffer; ext: string } | null;
  rerunOf?: string | null;
  /** 참고 디자인 값 — design.txt 로 저장해 하네스 --design-file 로 넘김 (이미지는 참고용 사본) */
  design?: { text: string; preset?: string | null; image?: { buf: Buffer; ext: string } | null; jobId?: string | null; source?: { url: string; finalUrl?: string; fetchedAt?: string; mobile?: Buffer | null } | null } | null;
  /** 이어서 수정: 이전 단계 실행 ID·차수·이전 지시 이력(하네스 --context-file 로 넘김) */
  /** 12-27 D2: 결과에 넣을 이미지 (html·시각화만) */
  assets?: AssetIn[] | null;
  continueOf?: string | null;
  /** 12-27 E4: 전체 분위기 바꾸기 */
  redesign?: boolean;
  editRound?: number | null;
  context?: string | null;
  batchId?: string | null;
}

const now = () => new Date().toISOString();
const runDir = (id: string) => path.join(RUNS_DIR, id);

export function newId() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const r = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${r}`;
}

function readMeta(id: string): RunMeta | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(runDir(id), 'meta.json'), 'utf8'));
  } catch {
    return null;
  }
}

function writeMeta(m: RunMeta) {
  fs.writeFileSync(path.join(runDir(m.id), 'meta.json'), JSON.stringify(m, null, 2), 'utf8');
  void vizdb.upsertRun(m).catch(() => {});
}

const MAX_MIRROR_FILE_BYTES = 10 * 1024 * 1024; // DB 쪽 패킷 크기 한도 고려 — 파일 하나당 10MB 넘으면 건너뜀
const SKIP_DIRS = new Set(['node_modules', '.git']);

/**
 * DB(viz_run_files)에 거울로 남길 "생성된 결과물" 모음 — work/(작업 폴더, 단일 html 이든
 * SPA 여러 파일·하위 폴더든 zip 등 바이너리 압축 파일이든 있는 그대로) 전체 + 시도별 스냅샷
 * (iter-<사다리>-<시도>.ext, 비교 화면이 쓰는 것과 같은 파일). meta.json·events.jsonl·로그·
 * 스크린샷·참고 이미지는 "생성된 결과물"이 아니라서 제외(이미 파일로만 둠).
 */
function collectGeneratedFiles(id: string): { relPath: string; content: Buffer }[] {
  const dir = runDir(id);
  const out: { relPath: string; content: Buffer }[] = [];
  const walk = (abs: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        walk(path.join(abs, ent.name), `${rel}/${ent.name}`);
      } else if (ent.isFile()) {
        const abspath = path.join(abs, ent.name);
        if (fs.statSync(abspath).size > MAX_MIRROR_FILE_BYTES) continue;
        out.push({ relPath: `${rel}/${ent.name}`, content: fs.readFileSync(abspath) });
      }
    }
  };
  const work = path.join(dir, 'work');
  if (fs.existsSync(work)) walk(work, 'work');
  const test = path.join(dir, 'test'); // java 모드 JUnit 테스트 (12-25)
  if (fs.existsSync(test)) walk(test, 'test');
  for (const name of fs.readdirSync(dir)) {
    if (/^iter-\d+-\d+\.files$/.test(name) && fs.statSync(path.join(dir, name)).isDirectory()) { walk(path.join(dir, name), name); continue; }
    // out-<사다리>-<시도>.txt: java 모드 실행 출력 (12-25) — 다른 기기에서도 결과를 볼 수 있게
    // build-<사다리>-<시도>.html: SPA 빌드 결과 (12-26)
    if (/^iter-\d+-\d+\.\w+$/.test(name) || /^out-\d+-\d+\.txt$/.test(name) || /^build-\d+-\d+\.html$/.test(name) || name === 'design.txt' || name === 'plan.txt') {
      const p = path.join(dir, name);
      if (fs.statSync(p).size <= MAX_MIRROR_FILE_BYTES) out.push({ relPath: name, content: fs.readFileSync(p) });
    }
  }
  return out;
}

function readEvents(id: string): HEvent[] {
  try {
    return fs
      .readFileSync(path.join(runDir(id), 'events.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

class RunManager {
  private live = new Map<string, Live>();
  private queue: string[] = [];
  private running: string | null = null;

  constructor() {
    fs.mkdirSync(RUNS_DIR, { recursive: true });
    // 서버 재시작 전 실행 중·대기였던 기록 정리 (자식 프로세스는 이미 연결이 끊김)
    for (const id of fs.readdirSync(RUNS_DIR)) {
      if (!ID_RE.test(id)) continue;
      const m = readMeta(id);
      if (m && (m.status === 'queued' || m.status === 'running')) {
        m.status = 'interrupted';
        m.endedAt = now();
        writeMeta(m);
      }
    }
  }

  create(input: CreateInput): RunMeta {
    const id = newId();
    const dir = runDir(id);
    const work = path.join(dir, 'work');
    fs.mkdirSync(work, { recursive: true });

    let initial: string | null = null;
    const srcBuf = input.sourceBuf ?? (input.sourcePath ? fs.readFileSync(input.sourcePath) : null);
    if (srcBuf) {
      const dst = path.join(work, input.target);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, srcBuf);
      initial = `initial${path.extname(input.target) || '.html'}`;
      fs.writeFileSync(path.join(dir, initial), srcBuf);
    }
    for (const x of input.extraFiles ?? []) {
      // 상대 경로만 (작업 폴더 밖으로 못 나감)
      const dst = path.resolve(work, x.rel);
      if (!dst.startsWith(path.resolve(work) + path.sep)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, x.buf);
    }
    if (input.continueOf && input.context) fs.writeFileSync(path.join(dir, 'context.txt'), input.context, 'utf8');
    // 12-27 D2: 결과에 넣을 이미지 — work/assets/(모델·검증)·assets/(시도별 미리보기) + assets.json(하네스)
    const assets = (input.mode === 'html' || input.mode === 'viz') && input.assets?.length ? writeAssets(dir, input.assets) : [];
    // 12-27 E4: 이어서 수정은 원래 명세를 안 쓰지만, '전체 분위기 바꾸기'는 새 명세(디자인·내용)를 씀
    const planText = (!input.continueOf || input.redesign) && input.plan?.trim() ? input.plan.trim().slice(0, 4000) : '';
    if (planText) fs.writeFileSync(path.join(dir, 'plan.txt'), planText, 'utf8');
    let designRef: RunMeta['designRef'] = null;
    if (input.design?.text.trim()) {
      fs.writeFileSync(path.join(dir, 'design.txt'), input.design.text.trim(), 'utf8');
      let refImage: string | null = null;
      if (input.design.image) {
        refImage = `design-ref.${input.design.image.ext}`;
        fs.writeFileSync(path.join(dir, refImage), input.design.image.buf);
      }
      const src = input.design.source;
      let shotMobile: string | null = null;
      if (src?.mobile) {
        shotMobile = 'design-ref-mobile.png';
        fs.writeFileSync(path.join(dir, shotMobile), src.mobile);
      }
      designRef = input.design.preset
        ? { type: 'preset', preset: input.design.preset, image: null, jobId: null, chars: input.design.text.trim().length }
        : src
        ? { type: 'url', image: refImage, jobId: input.design.jobId ?? null, chars: input.design.text.trim().length, url: src.url, finalUrl: src.finalUrl, fetchedAt: src.fetchedAt, shotMobile }
        : { type: 'image', image: refImage, jobId: input.design.jobId ?? null, chars: input.design.text.trim().length };
    }
    let javaTest: RunMeta['javaTest'] = null;
    if (input.javaTest?.code.trim()) {
      // java: JUnit <클래스>Test.java, spa: 동작 테스트 app.test.js (12-26)
      const file = input.mode !== 'java' ? 'test/app.test.js' : `test/${input.target.replace(/\.java$/, '')}Test.java`;
      fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
      fs.writeFileSync(path.join(dir, file), input.javaTest.code, 'utf8');
      const count = input.mode !== 'java' ? (input.javaTest.code.match(/(^|\n)\s*test\s*\(/g) ?? []).length : (input.javaTest.code.match(/@Test\b/g) ?? []).length;
      javaTest = { file, count, source: input.javaTest.source };
    }
    let image: string | null = null;
    if (input.image) {
      image = `input.${input.image.ext}`;
      fs.writeFileSync(path.join(dir, image), input.image.buf);
    }

    const meta: RunMeta = {
      id,
      createdAt: now(),
      status: 'queued',
      task: input.task,
      target: input.target,
      mode: input.mode,
      ladder: input.ladder,
      maxIters: input.maxIters,
      dryRun: input.dryRun,
      editFormat: input.editFormat,
      aiderTimeout: input.aiderTimeout,
      visionTimeout: input.visionTimeout ?? null,
      temperature: input.temperature ?? null,
      createdBy: input.createdBy ?? null,
      spaFramework: input.mode === 'spa' ? input.spaFramework ?? 'react' : null,
      spaMulti: input.mode === 'spa' ? !!input.spaMulti : undefined,
      multiPage: input.mode === 'html' ? !!input.multiPage : undefined,
      noQuality: input.noQuality ? true : undefined,
      plan: planText ? { chars: planText.length } : null,
      javaTest,
      source: input.source,
      image,
      initial,
      rerunOf: input.rerunOf ?? null,
      batchId: input.batchId ?? null,
      continueOf: input.continueOf ?? null,
      redesign: input.continueOf && input.redesign ? true : undefined,
      assets: assets.length ? assets : undefined,
      editRound: input.continueOf ? input.editRound ?? 1 : null,
      designRef,
    };
    writeMeta(meta);
    fs.writeFileSync(path.join(dir, 'events.jsonl'), '');
    this.live.set(id, { meta, events: [], emitter: new EventEmitter().setMaxListeners(50) });
    this.queue.push(id);
    this.pump();
    return meta;
  }

  private pump() {
    if (this.running || this.queue.length === 0) return;
    // 12-28 디자인 메뉴: 이미지를 그리는 동안(GPU·메모리 사용)에는 다음 실행을 시작하지 않음 — 끝나면 image-jobs 가 다시 부름
    if ((globalThis as unknown as { __vizImageBusy?: () => boolean }).__vizImageBusy?.()) return;
    const id = this.queue.shift()!;
    this.start(id);
  }

  /** 12-28: 이미지 작업이 끝났을 때 기다리던 실행을 시작 */
  resume() { this.pump(); }

  private push(L: Live, e: HEvent) {
    L.events.push(e);
    fs.appendFileSync(path.join(runDir(L.meta.id), 'events.jsonl'), JSON.stringify(e) + '\n');
    L.emitter.emit('event', e);
  }

  private start(id: string) {
    const L = this.live.get(id);
    if (!L) return this.pump();
    const m = L.meta;
    const dir = runDir(id);
    this.running = id;
    m.status = 'running';
    m.startedAt = now();
    writeMeta(m);

    const args = [
      HARNESS, '--json',
      '--task', m.task,
      '--target', m.target,
      '--mode', m.mode,
      '--workdir', path.join(dir, 'work'),
      '--snapdir', dir,
      '--max-iters', String(m.maxIters),
    ];
    if (m.ladder.length) args.push('--ladder', m.ladder.join(','));
    if (m.image) args.push('--image', path.join(dir, m.image));
    if (m.editFormat) args.push('--edit-format', m.editFormat);
    if (m.aiderTimeout) args.push('--aider-timeout', String(m.aiderTimeout));
    if (m.image && m.visionTimeout) args.push('--vision-timeout', String(m.visionTimeout));
    if (m.temperature !== null && m.temperature !== undefined) args.push('--temperature', String(m.temperature));
    if (m.mode === 'spa') args.push('--spa-framework', m.spaFramework ?? 'react');
    if (m.mode === 'spa' && m.spaMulti) args.push('--spa-multi');
    if (m.mode === 'html' && m.multiPage) args.push('--multi-page');
    if (m.noQuality) args.push('--no-quality');
    if (m.plan && (!m.continueOf || m.redesign) && fs.existsSync(path.join(dir, 'plan.txt'))) args.push('--plan-file', path.join(dir, 'plan.txt'));
    if (m.javaTest && fs.existsSync(path.join(dir, m.javaTest.file))) args.push('--test-file', path.join(dir, m.javaTest.file));
    if (m.dryRun) args.push('--dry-run');
    if (m.designRef && fs.existsSync(path.join(dir, 'design.txt'))) args.push('--design-file', path.join(dir, 'design.txt'));
    if (m.assets?.length && fs.existsSync(path.join(dir, 'assets.json'))) args.push('--assets-file', path.join(dir, 'assets.json'));
    if (m.continueOf) {
      args.push('--edit');
      if (m.redesign) args.push('--redesign');
      const ctx = path.join(dir, 'context.txt');
      if (fs.existsSync(ctx)) args.push('--context-file', ctx);
    }

    let proc: ChildProcess;
    try {
      proc = spawn(PYTHON, args, {
        cwd: VIZ_ROOT,
        windowsHide: true,
        detached: process.platform !== 'win32', // 유닉스: 프로세스 그룹째 종료하려고
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
      });
    } catch (e) {
      this.push(L, { ev: 'error', ts: now(), msg: `하네스 실행 실패: ${(e as Error).message}`, fatal: true });
      return this.finish(id, null);
    }
    L.proc = proc;

    const lines = (stream: NodeJS.ReadableStream | null, isErr: boolean) => {
      if (!stream) return;
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          if (line.trim()) this.push(L, this.parse(line, isErr));
        }
      });
      stream.on('end', () => {
        if (buf.trim()) this.push(L, this.parse(buf, isErr));
      });
    };
    lines(proc.stdout, false);
    lines(proc.stderr, true);

    proc.on('error', (e) => {
      this.push(L, { ev: 'error', ts: now(), msg: `하네스 실행 실패 (${PYTHON}): ${e.message}`, fatal: true });
      this.finish(id, null);
    });
    proc.on('close', (code) => this.finish(id, code));
  }

  private parse(line: string, isErr: boolean): HEvent {
    if (!isErr && line.startsWith('{')) {
      try {
        const e = JSON.parse(line);
        if (e && typeof e.ev === 'string') return e;
      } catch {
        /* 일반 줄로 처리 */
      }
    }
    return { ev: isErr ? 'stderr' : 'raw', ts: now(), msg: line };
  }

  private finish(id: string, code: number | null) {
    const L = this.live.get(id);
    if (!L || L.finished) return;
    L.finished = true;
    const m = L.meta;
    m.exitCode = code;
    m.endedAt = now();
    m.status = L.cancelRequested ? 'canceled' : code === 0 ? 'passed' : code === 1 ? 'failed' : 'error';
    writeMeta(m);
    void vizdb.upsertRunFiles(id, collectGeneratedFiles(id)).catch(() => {});
    L.emitter.emit('end', m);
    try { this.notifyEnd(m); } catch { /* 알림 실패는 무시 */ }
    this.live.delete(id);
    if (this.running === id) this.running = null;
    this.pump();
  }

  /** 긴 작업 완료 알림(12-26, lib/notify.ts) — 취소는 안 보냄, 모델 비교 칸은 비교 전체가 끝날 때 한 번 */
  private notifyEnd(m: RunMeta) {
    if (m.status === 'canceled') return;
    if (m.batchId) {
      const bid = m.batchId;
      void import('./batches').then(async ({ batchDetail }) => {
        const d = await batchDetail(bid);
        if (!d || d.active) return;
        const fin = d.summary.reduce((a, x) => a + x.finished, 0);
        const ok = d.summary.reduce((a, x) => a + x.passed, 0);
        if (!fin) return;
        notifyDone({
          kind: 'batch', title: `모델 비교 · ${d.batch.models.length}개 모델`, subject: clip(d.batch.task), ok: ok === fin,
          result: `성공 ${ok}/${fin}`, seconds: secondsBetween(d.batch.createdAt, m.endedAt), by: d.batch.createdBy ?? m.createdBy, link: `/bench/${bid}`,
        });
      }).catch(() => {});
      return;
    }
    const label: Record<string, string> = { html: '웹 페이지', viz: '시각화', spa: 'SPA', java: 'Java' };
    notifyDone({
      kind: 'run', title: `실행 · ${label[m.mode] ?? m.mode}`, subject: clip(m.task), ok: m.status === 'passed',
      result: m.status === 'passed' ? '성공' : m.status === 'failed' ? '실패' : '오류', seconds: secondsBetween(m.startedAt ?? m.createdAt, m.endedAt),
      by: m.createdBy, link: `/runs/${m.id}`,
    });
  }

  cancel(id: string): boolean {
    const L = this.live.get(id);
    if (!L) return false;
    const qi = this.queue.indexOf(id);
    if (qi >= 0) {
      this.queue.splice(qi, 1);
      L.cancelRequested = true;
      this.finish(id, null);
      return true;
    }
    const pid = L.proc?.pid;
    if (!pid) return false;
    L.cancelRequested = true;
    this.push(L, { ev: 'cancel', ts: now(), msg: '사용자가 취소 요청 — 하위 프로세스(aider·node)까지 종료' });
    if (process.platform === 'win32') {
      // 자식만 죽이면 aider·node 가 남으므로 프로세스 트리째 종료
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        L.proc?.kill('SIGTERM');
      }
    }
    return true;
  }

  /** 이전 실행과 같은 설정의 새 실행 입력 (시작 파일·참고 이미지는 그 실행에 보관된 사본을 씀) */
  rerunInput(id: string): CreateInput | null {
    const m = this.get(id);
    if (!m) return null;
    const dir = runDir(id);
    let sourcePath: string | null = null;
    if (m.initial && fs.existsSync(path.join(dir, m.initial))) sourcePath = path.join(dir, m.initial);
    else if (m.source && fs.existsSync(path.join(VIZ_ROOT, m.source))) sourcePath = path.join(VIZ_ROOT, m.source); // initial 사본 도입 전 기록
    const image = m.image && fs.existsSync(path.join(dir, m.image))
      ? { buf: fs.readFileSync(path.join(dir, m.image)), ext: path.extname(m.image).slice(1) }
      : null;
    return {
      task: m.task, target: m.target, mode: m.mode, ladder: m.ladder, maxIters: m.maxIters, dryRun: m.dryRun,
      editFormat: m.editFormat ?? null, aiderTimeout: m.aiderTimeout ?? null, visionTimeout: m.visionTimeout ?? null,
      temperature: m.temperature ?? null,
      spaFramework: m.spaFramework ?? null,
      spaMulti: !!m.spaMulti,
      multiPage: !!m.multiPage,
      noQuality: !!m.noQuality,
      plan: m.plan && fs.existsSync(path.join(dir, 'plan.txt')) ? fs.readFileSync(path.join(dir, 'plan.txt'), 'utf8') : null,
      javaTest: this.readTest(id, m),
      source: m.source ?? null, sourcePath, image, rerunOf: id,
      assets: readAssets(dir, m.assets),
      continueOf: m.continueOf ?? null, editRound: m.editRound ?? null,
      context: m.continueOf && fs.existsSync(path.join(dir, 'context.txt')) ? fs.readFileSync(path.join(dir, 'context.txt'), 'utf8') : null,
      design: m.designRef && fs.existsSync(path.join(dir, 'design.txt'))
        ? {
            text: fs.readFileSync(path.join(dir, 'design.txt'), 'utf8'),
            image: m.designRef.image && fs.existsSync(path.join(dir, m.designRef.image))
              ? { buf: fs.readFileSync(path.join(dir, m.designRef.image)), ext: path.extname(m.designRef.image).slice(1) }
              : null,
            jobId: m.designRef.jobId,
            preset: m.designRef.type === 'preset' ? m.designRef.preset ?? null : null,
            source: m.designRef.type === 'url' && m.designRef.url
              ? {
                  url: m.designRef.url, finalUrl: m.designRef.finalUrl, fetchedAt: m.designRef.fetchedAt,
                  mobile: m.designRef.shotMobile && fs.existsSync(path.join(dir, m.designRef.shotMobile)) ? fs.readFileSync(path.join(dir, m.designRef.shotMobile)) : null,
                }
              : null,
          }
        : null,
    };
  }

  /**
   * 이어서 수정: 이전 실행의 결과 파일(최종 작업 파일 또는 고른 시도)을 시작 파일로, 같은 설정의 새 실행 입력을 만듦.
   * 다른 기기 기록이면 DB 사본에서 가져옴. 이전 지시 이력(원래 생성 지시 + 앞선 수정들)을 함께 넘김.
   */
  async continueInput(parentId: string, task: string, file: string | null): Promise<CreateInput | string> {
    const p = await this.getAny(parentId);
    if (!p) return '이전 실행을 찾을 수 없습니다.';
    if (isActive(p.status)) return '아직 진행 중인 실행에서는 이어서 수정할 수 없습니다. 끝난 뒤에 하세요.';
    const ext = path.extname(p.target) || '.html';
    const rel = file || `work/${p.target}`;
    const ok = rel === `work/${p.target}` || new RegExp(`^iter-\\d{1,2}-\\d{1,2}\\${ext}$`).test(rel);
    if (!ok) return '시작 파일로 쓸 수 없는 파일입니다.';
    const buf = await this.readFile(parentId, rel);
    if (!buf || buf.length === 0) return '이전 실행의 결과 파일이 없어 이어서 수정할 수 없습니다.';

    // 지시 이력: 원본까지 거슬러 올라가며 모음 (순환·과도한 깊이 방지로 최대 20단계)
    const chain: RunMeta[] = [p];
    for (let cur = p, n = 0; cur.continueOf && n < 20; n++) {
      const up = await this.getAny(cur.continueOf);
      if (!up || chain.some((c) => c.id === up.id)) break;
      chain.unshift(up);
      cur = up;
    }
    const context = chain
      .map((c) => `${c.continueOf ? `${c.editRound ?? '?'}차 수정` : '처음 만들 때'}: ${c.task.replace(/\s+/g, ' ').slice(0, 300)}`)
      .join('\n');
    return {
      task, target: p.target, mode: p.mode, ladder: p.ladder, maxIters: p.maxIters, dryRun: false,
      editFormat: p.editFormat ?? null, aiderTimeout: p.aiderTimeout ?? null, visionTimeout: p.visionTimeout ?? null,
      // 이어서 수정에도 같은 테스트를 그대로 (정답 기준 유지)
      javaTest: p.remote ? null : this.readTest(p.id, p),
      spaFramework: p.spaFramework ?? null,
      spaMulti: !!p.spaMulti,
      // SPA 여러 파일: 고른 결과(최종 작업 파일 또는 시도)의 나머지 파일도 함께 이어 감 (이 PC 기록만)
      multiPage: !!p.multiPage,
      noQuality: !!p.noQuality,
      extraFiles: ((p.mode === 'spa' && p.spaMulti) || (p.mode === 'html' && p.multiPage)) && !p.remote ? this.spaExtras(p.id, p.target, rel, p.mode === 'html' ? /\.(html|css|js)$/ : undefined) : null,
      temperature: p.temperature ?? null,
      source: `${p.id} · ${rel}`, sourcePath: null, sourceBuf: buf, image: null, // source: 언어와 무관한 표기(화면 번역 대상 밖)
      continueOf: p.id, editRound: (p.continueOf ? p.editRound ?? 1 : 0) + 1, context,
      // 12-27 D2: 이전 단계의 결과용 이미지를 그대로 이어 감 (이 PC 기록만)
      assets: p.remote ? null : readAssets(runDir(p.id), p.assets),
    };
  }

  /** 이어서 수정 이력: 원본부터 바로 앞 단계까지 (이 실행 제외, 최대 20단계) */
  async ancestorsOf(m: RunMeta): Promise<RunMeta[]> {
    const out: RunMeta[] = [];
    for (let cur = m, n = 0; cur.continueOf && n < 20; n++) {
      const up = await this.getAny(cur.continueOf);
      if (!up || up.id === m.id || out.some((c) => c.id === up.id)) break;
      out.unshift(up);
      cur = up;
    }
    return out;
  }

  /** 이 실행에서 이어서 수정한 실행들 (이 PC + 다른 기기) */
  async childrenOf(id: string): Promise<RunMeta[]> {
    return (await this.listAll()).filter((r) => r.continueOf === id).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** 끝난 실행 기록 삭제 (대기·실행 중이면 거부). 다른 기기 기록(DB에만 있음)은 그 기기에서 지워야 함 */
  async remove(id: string): Promise<'ok' | 'active' | 'missing' | 'remote'> {
    if (this.live.has(id)) return 'active';
    const dir = runDir(id);
    if (!fs.existsSync(dir)) return (await vizdb.getRun(id)) ? 'remote' : 'missing';
    fs.rmSync(dir, { recursive: true, force: true });
    void vizdb.deleteRun(id).catch(() => {});
    void vizdb.deleteRunFiles(id).catch(() => {});
    return 'ok';
  }

  get(id: string): RunMeta | null {
    return this.live.get(id)?.meta ?? readMeta(id);
  }

  list(): RunMeta[] {
    const ids = fs.readdirSync(RUNS_DIR).filter((d) => ID_RE.test(d)).sort().reverse().slice(0, LIMITS.listMax);
    return ids.map((id) => this.get(id)).filter((m): m is RunMeta => !!m);
  }

  /**
   * 12-28: 이 관리자가 볼 수 있는 기록만(lib/run-access.ts 규칙 — 내 것, 실행한 사람이 없으면 전체 관리자) 최근 listMax 개.
   * 남의 기록이 많아도 내 것이 밀려나지 않게 거른 뒤 자름(DB 기록은 최근 500개 안에서).
   */
  async listFor(visible: (m: RunMeta) => boolean): Promise<RunMeta[]> {
    const out: RunMeta[] = [];
    let ids: string[] = [];
    try { ids = fs.readdirSync(RUNS_DIR).filter((d) => ID_RE.test(d)).sort().reverse(); } catch { ids = []; }
    for (const id of ids) {
      const m = this.get(id);
      if (m && visible(m)) out.push(m);
      if (out.length >= LIMITS.listMax) break;
    }
    const seen = new Set(ids);
    const remote = (await vizdb.listRuns(500)).filter((m) => !seen.has(m.id) && visible(m)).map((m) => ({ ...m, remote: true }));
    return [...out, ...remote].sort((a, b) => b.id.localeCompare(a.id)).slice(0, LIMITS.listMax);
  }

  /** 이 PC 기록 + DB에만 있는 다른 기기 기록(remote 표시). 같은 ID 는 이 PC 파일이 우선 */
  async listAll(): Promise<RunMeta[]> {
    const local = this.list();
    const seen = new Set(local.map((m) => m.id));
    const remote = (await vizdb.listRuns(LIMITS.listMax)).filter((m) => !seen.has(m.id)).map((m) => ({ ...m, remote: true }));
    return [...local, ...remote].sort((a, b) => b.id.localeCompare(a.id)).slice(0, LIMITS.listMax);
  }

  /** 이 PC 기록, 없으면 DB의 다른 기기 기록 */
  async getAny(id: string): Promise<RunMeta | null> {
    const m = this.get(id);
    if (m) return m;
    const r = await vizdb.getRun(id);
    return r ? { ...r, remote: true } : null;
  }

  /** 여러 ID 를 한 번에 — 이 PC 에 없는 것만 DB 에서 한 번에 조회 */
  async getMany(ids: string[]): Promise<Map<string, RunMeta>> {
    const out = new Map<string, RunMeta>();
    const missing: string[] = [];
    for (const id of ids) {
      const m = this.get(id);
      if (m) out.set(id, m);
      else missing.push(id);
    }
    for (const r of await vizdb.getRuns(missing)) out.set(r.id, { ...r, remote: true });
    return out;
  }

  /** SPA 여러 파일(12-26): work/ 의 대상 외 파일, 또는 시도 iter-R-I.<ext> 를 골랐으면 iter-R-I.files/ */
  spaExtras(id: string, target: string, rel: string, exts: RegExp = /\.(jsx|js|vue|css)$/): { rel: string; buf: Buffer }[] {
    const base = rel.startsWith('iter-') ? path.join(runDir(id), rel.replace(/\.[^.]+$/, '.files')) : path.join(runDir(id), 'work');
    const out: { rel: string; buf: Buffer }[] = [];
    const walk = (d: string, pre: string) => {
      let ents: fs.Dirent[];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name === 'node_modules' || e.name.startsWith('.aider')) continue;
        const r = pre ? `${pre}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), r);
        else if (e.isFile() && r !== target && exts.test(r) && out.length < 20) out.push({ rel: r, buf: fs.readFileSync(path.join(d, e.name)) });
      }
    };
    walk(base, '');
    return out;
  }

  /** 이 PC 실행 폴더의 JUnit 테스트 코드 (다시 실행·이어서 수정용) */
  readTest(id: string, m: RunMeta): CreateInput['javaTest'] {
    if (!m.javaTest) return null;
    try { return { code: fs.readFileSync(path.join(runDir(id), m.javaTest.file), 'utf8'), source: m.javaTest.source }; } catch { return null; }
  }

  queuePosition(id: string): number {
    return this.queue.indexOf(id);
  }

  /** 하네스 실행(모델 비교 포함)이 돌고 있거나 대기 중인지 — 디자인 추출 전 다른 모델을 내려도 되는지 판단용 (12-25) */
  busy(): boolean {
    return this.running !== null || this.queue.length > 0;
  }

  /** 지금까지의 이벤트 + (진행 중이면) 이후 이벤트 구독. 같은 동기 구간에서 처리해 누락·중복 없음 */
  subscribe(id: string, onEvent: (e: HEvent) => void, onEnd: (m: RunMeta) => void) {
    const L = this.live.get(id);
    if (!L) return { snapshot: readEvents(id), done: true as const, meta: readMeta(id), unsubscribe: () => {} };
    L.emitter.on('event', onEvent);
    L.emitter.on('end', onEnd);
    return {
      snapshot: [...L.events],
      done: false as const,
      meta: L.meta,
      unsubscribe: () => {
        L.emitter.off('event', onEvent);
        L.emitter.off('end', onEnd);
      },
    };
  }

  files(id: string): { root: RunFile[]; work: RunFile[] } {
    const ls = (d: string, prefix = ''): RunFile[] => {
      try {
        return fs
          .readdirSync(d, { withFileTypes: true })
          .filter((f) => f.isFile())
          .map((f) => {
            const st = fs.statSync(path.join(d, f.name));
            return { name: prefix + f.name, size: st.size, mtime: st.mtimeMs };
          });
      } catch {
        return [];
      }
    };
    // 하위 폴더까지 (SPA 의 work/src/App.jsx, 시도별 iter-R-I.files/… — 12-26)
    const lsr = (d: string, prefix: string): RunFile[] => {
      let ents: fs.Dirent[];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return []; }
      return ents.flatMap((e) => {
        if (e.name === 'node_modules' || e.name.startsWith('.aider')) return [];
        if (e.isDirectory()) return lsr(path.join(d, e.name), `${prefix}${e.name}/`);
        if (!e.isFile()) return [];
        const st = fs.statSync(path.join(d, e.name));
        return [{ name: prefix + e.name, size: st.size, mtime: st.mtimeMs }];
      });
    };
    const dir = runDir(id);
    let iterDirs: RunFile[] = [];
    try {
      iterDirs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^(iter-\d+-\d+\.files|site-\d+-\d+)$/.test(e.name)).flatMap((e) => lsr(path.join(dir, e.name), `${e.name}/`));
    } catch { /* 없음 */ }
    return { root: [...ls(dir), ...iterDirs], work: lsr(path.join(dir, 'work'), 'work/') };
  }

  /** 다른 기기 기록이면 DB 사본 목록(시도별 스냅샷 iter-* 와 work/ 결과물)으로 대신 */
  async filesAny(id: string, remote: boolean): Promise<{ root: RunFile[]; work: RunFile[] }> {
    if (!remote) return this.files(id);
    const all = await vizdb.listRunFiles(id);
    const f = (x: { relPath: string; size: number; mtime: number }): RunFile => ({ name: x.relPath, size: x.size, mtime: x.mtime });
    return {
      root: all.filter((x) => !x.relPath.includes('/')).map(f),
      work: all.filter((x) => x.relPath.startsWith('work/')).map(f),
    };
  }

  /** 실행 폴더 안의 파일 경로로 풀기 (밖으로 나가면 null) */
  resolveFile(id: string, rel: string): string | null {
    const dir = path.resolve(runDir(id));
    const p = path.resolve(dir, rel);
    if (!p.startsWith(dir + path.sep)) return null;
    return fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
  }

  /** 로컬 파일 우선, 없으면(폴더가 지워졌거나 다른 서버로 옮겨간 경우) DB 사본으로 대신 */
  async readFile(id: string, rel: string): Promise<Buffer | null> {
    const p = this.resolveFile(id, rel);
    if (p) return fs.readFileSync(p);
    return vizdb.getRunFile(id, rel);
  }
}

// next dev 의 모듈 재로딩에도 하나만 유지
const g = globalThis as unknown as { __vizRuns?: RunManager };
export const runs: RunManager = (g.__vizRuns ??= new RunManager());
// 코드가 바뀌어 모듈만 다시 읽힌 경우(next dev 수정·재컴파일): 대기열·진행 중 실행 상태는 그대로 두고
// 메서드만 새 클래스 것으로 바꿈 — 안 그러면 새로 추가한 메서드가 없어 API 가 500 (12-25 childrenOf 사례)
if (Object.getPrototypeOf(runs) !== RunManager.prototype) Object.setPrototypeOf(runs, RunManager.prototype);
// 12-28 디자인 메뉴(image-jobs.ts)가 쓰는 연결 — 실행이 돌고 있는지, 이미지가 끝난 뒤 대기열 깨우기 (순환 import 피함)
const gl = globalThis as unknown as { __vizRunsBusy?: () => boolean; __vizRunsPump?: () => void };
gl.__vizRunsBusy = () => runs.busy();
gl.__vizRunsPump = () => runs.resume();

/** NCH 루트의 시작 파일 후보 (*.html, java 모드용 *.java) */
export function listSources(): string[] {
  return fs
    .readdirSync(VIZ_ROOT, { withFileTypes: true })
    .filter((f) => f.isFile() && (f.name.endsWith('.html') || f.name.endsWith('.java')))
    .map((f) => f.name)
    .sort();
}
