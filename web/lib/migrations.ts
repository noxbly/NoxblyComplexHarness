/**
 * 마이그레이션 (2026-12-26) — 올린 Java·Spring 프로젝트 압축 파일을
 *  1단계: migrate-scan.py 로 정적 진단(코드 실행 없음) → report.json
 *  2단계: migrate-fix.py 로 규칙 변환(글자만 바꿈) → fix/converted.zip·changes.json
 *         migrate-build.py 로 JDK 21 빌드 확인(컨테이너, 또는 전체 관리자가 켠 이 PC 빌드) → build/build.json·build.log
 *  3단계: migrate-repair.py 로 남은 컴파일 오류를 코더 모델(aider)로 고침 — 다시 빌드해 오류가 줄 때만 받아들임
 *         → repair/repair.json·repaired.zip·repair.log·progress.json(진행 중)
 *  4단계: migrate-linux.py 로 Unix 셸 스크립트 → Linux(1:1 자동 바꾸기·줄별 제안·systemd 유닛 초안) → linux/linux.json·linux.zip
 *         migrate-encoding.py 로 인코딩 일괄 변환(섞임·깨진 바이트·고정 길이 레코드는 건너뜀) → encoding/encoding.json·encoded.zip
 *  5단계: migrate-spring.py 로 Spring 5.3.39·Boot 2.7.18 판 올리기(글자만) + Boot 3.5·4.x 진단 → spring/spring.json·spring.zip
 *  6단계: migrate-boot3.py 로 Boot 3.5.16·Spring 6.2.19(jakarta) 올리기(글자만) + Boot 4.x 진단 → boot35/boot3.json·boot3.zip
 *  7단계: migrate-boot4.py 로 Boot 4.2.1·Spring 7.1.1(Security 7 람다·Jackson 3·클래스 이동 표) 올리기(글자만) → boot4/boot4.json·boot4.zip
 *  각 작업의 입력(source)은 앞 단계 결과를 고를 수 있음 — 앞 단계를 다시 하면 그 결과로 만든 뒤 단계 결과는 지움(invalidate)
 *
 * 보관: <VIZ_ROOT>/migrations/<id>/ (git 제외) — source.<ext>(올린 원본), meta.json, report.json, scan.log, fix/, build/, repair/
 * 고객 소스 코드일 수 있으므로 목록·보기·삭제는 올린 사람과 전체 관리자만. 한 기록에는 한 번에 작업 하나.
 */
import fs from 'fs';
import path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { DATA_DIR, PYTHON, VIZ_ROOT } from './config';
import { newId } from './runs';
import { clip, notifyDone } from './notify';

export const MIGRATIONS_DIR = process.env.HARNESS_MIGRATIONS_DIR || path.join(DATA_DIR, 'migrations');
export const MIGRATION_ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
export const MIGRATION_MAX_BYTES = 200 * 1024 * 1024;
export const MIGRATION_EXT = ['.zip', '.tar', '.tar.gz', '.tgz'] as const;
export type MigrationTarget = 'jdk21' | 'linux';
export const SCAN_TIMEOUT_MS = 5 * 60 * 1000;
const FIX_TIMEOUT_MS = 10 * 60 * 1000;
const BUILD_TIMEOUT_S = 15 * 60;            // migrate-build.py 안의 제한(프로세스 트리째 종료)
const BUILD_TIMEOUT_MS = BUILD_TIMEOUT_S * 1000 + 3 * 60 * 1000; // 바깥 안전장치
const REPAIR_BUDGET_S = 60 * 60;          // migrate-repair.py: 이 시간을 넘기면 새 회차를 시작하지 않음
const REPAIR_TIMEOUT_MS = (REPAIR_BUDGET_S + BUILD_TIMEOUT_S * 2 + 15 * 60) * 1000; // 마지막 회차(모델+빌드)·테스트까지 기다림
const MAX_RUNNING = 2;

type JobStatus = 'running' | 'done' | 'failed' | 'interrupted';
export interface FixState {
  status: JobStatus; startedAt: string; finishedAt?: string; error?: string; by: string;
  rules: string[];
  summary?: { files: number; edits: number; afterCritical: number; afterWarn: number; afterInfo: number };
}
export interface BuildState {
  status: JobStatus; startedAt: string; finishedAt?: string; error?: string; by: string;
  source: MigrationSource; withTests: boolean;
  ok?: boolean; kind?: string | null; tests?: { run: number; failures: number; errors: number; skipped: number } | null; errorCount?: number;
}

export interface RepairState {
  status: JobStatus; startedAt: string; finishedAt?: string; error?: string; by: string;
  source: MigrationSource; withTests: boolean; allowCloud: boolean; rounds: number; fixTests?: boolean;
  ok?: boolean; compiled?: boolean; before?: number | null; after?: number | null; changed?: number;
}

/** 작업 입력으로 쓸 수 있는 결과 — original(올린 원본)·converted(2단계 변환)·spring(5단계 판 올리기)·repaired(3단계)·linux(4단계) */
export type MigrationSource = 'original' | 'converted' | 'spring' | 'boot35' | 'boot4' | 'repaired' | 'linux';
export interface SpringState {
  status: JobStatus; startedAt: string; finishedAt?: string; error?: string; by: string;
  source: MigrationSource; rules: string[];
  summary?: { files: number; edits: number; now: number; boot3?: number; boot4: number };
}
export interface LinuxState {
  status: JobStatus; startedAt: string; finishedAt?: string; error?: string; by: string;
  source: MigrationSource; todo: boolean; systemd: boolean;
  summary?: { scripts: number; files: number; auto: number; suggest: number; units: number; changed: number };
}
export interface EncodingState {
  status: JobStatus; startedAt: string; finishedAt?: string; error?: string; by: string;
  source: MigrationSource; bomCsv: boolean; eol: 'keep' | 'lf' | 'crlf'; escapeProps: boolean;
  summary?: { files: number; text: number; converted: number; already: number; skipped: number; bom: number; escaped: number; decls: number; renamed: number; eol: number; fixedWidth: number };
}

export interface MigrationMeta {
  id: string;
  name: string; // 올린 파일 이름
  size: number;
  ext: string;
  targets: MigrationTarget[];
  boot3: boolean;
  createdBy: string;
  createdAt: string;
  status: JobStatus;
  finishedAt?: string;
  error?: string;
  summary?: { critical: number; warn: number; info: number; hits: number };
  seconds?: number;
  fix?: FixState;
  build?: BuildState;
  repair?: RepairState;
  linux?: LinuxState;
  encoding?: EncodingState;
  spring?: SpringState;
  boot35?: SpringState;
  boot4?: SpringState;
}

const dirOf = (id: string) => path.join(MIGRATIONS_DIR, id);
const metaPath = (id: string) => path.join(dirOf(id), 'meta.json');
export const convertedPath = (id: string) => path.join(dirOf(id), 'fix', 'converted.zip');
export const buildLogPath = (id: string) => path.join(dirOf(id), 'build', 'build.log');
export const repairedPath = (id: string) => path.join(dirOf(id), 'repair', 'repaired.zip');
export const repairLogPath = (id: string) => path.join(dirOf(id), 'repair', 'repair.log');
export const linuxZipPath = (id: string) => path.join(dirOf(id), 'linux', 'linux.zip');
export const springZipPath = (id: string) => path.join(dirOf(id), 'spring', 'spring.zip');
export const boot35ZipPath = (id: string) => path.join(dirOf(id), 'boot35', 'boot3.zip');
export const boot4ZipPath = (id: string) => path.join(dirOf(id), 'boot4', 'boot4.zip');
export const encodedZipPath = (id: string) => path.join(dirOf(id), 'encoding', 'encoded.zip');

/** 입력으로 고른 결과의 압축 파일 — 아직 없으면 null */
export function sourceArchive(m: MigrationMeta, src: MigrationSource): string | null {
  const p = src === 'original' ? path.join(dirOf(m.id), `source${m.ext}`)
    : src === 'converted' ? (m.fix?.status === 'done' ? convertedPath(m.id) : null)
    : src === 'spring' ? (m.spring?.status === 'done' ? springZipPath(m.id) : null)
    : src === 'boot35' ? (m.boot35?.status === 'done' ? boot35ZipPath(m.id) : null)
    : src === 'boot4' ? (m.boot4?.status === 'done' ? boot4ZipPath(m.id) : null)
    : src === 'repaired' ? (m.repair?.status === 'done' ? repairedPath(m.id) : null)
    : m.linux?.status === 'done' ? linuxZipPath(m.id) : null;
  return p && fs.existsSync(p) ? p : null;
}
export const MIGRATION_SOURCES: MigrationSource[] = ['original', 'converted', 'spring', 'boot35', 'boot4', 'repaired', 'linux'];

function writeMeta(m: MigrationMeta) {
  const p = metaPath(m.id);
  fs.writeFileSync(p + '.tmp', JSON.stringify(m, null, 1));
  fs.renameSync(p + '.tmp', p);
}

function readJson(p: string): unknown | null {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

/** 파일 이름에서 압축 형식 — 지원하지 않으면 null */
export function archiveExt(name: string): string | null {
  const low = name.toLowerCase();
  return MIGRATION_EXT.find((e) => low.endsWith(e)) ?? null;
}

/** 프로세스 트리째 끝내기 (Windows 는 mvn.cmd → java 처럼 자식이 남음) */
function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
  else child.kill('SIGKILL');
}

type Kind = 'scan' | 'fix' | 'build' | 'repair' | 'linux' | 'encoding' | 'spring' | 'boot35' | 'boot4';

class Migrations {
  private procs = new Map<string, { kind: Kind; child: ChildProcess; stopped?: string }>();

  private read(id: string): MigrationMeta | null {
    if (!MIGRATION_ID_RE.test(id)) return null;
    const m = readJson(metaPath(id)) as MigrationMeta | null;
    if (!m) return null;
    // 서버가 작업 중에 다시 켜졌으면 그 작업은 끝나지 않음
    if (!this.procs.has(id)) {
      let changed = false;
      if (m.status === 'running') { m.status = 'interrupted'; m.error = '서버가 다시 시작되어 진단이 중단되었습니다. 다시 진단하세요.'; changed = true; }
      for (const j of [m.fix, m.build, m.repair, m.linux, m.encoding, m.spring, m.boot35, m.boot4]) {
        if (j?.status === 'running') { j.status = 'interrupted'; j.error = '서버가 다시 시작되어 중단되었습니다. 다시 실행하세요.'; changed = true; }
      }
      if (changed) writeMeta(m);
    }
    return m;
  }

  /** 볼 수 있는 사람: 올린 사람·전체 관리자 */
  canSee(m: MigrationMeta, me: string, full: boolean) {
    return full || m.createdBy === me;
  }

  list(me: string, full: boolean): MigrationMeta[] {
    if (!fs.existsSync(MIGRATIONS_DIR)) return [];
    return fs.readdirSync(MIGRATIONS_DIR)
      .filter((d) => MIGRATION_ID_RE.test(d))
      .map((d) => this.read(d))
      .filter((m): m is MigrationMeta => !!m && this.canSee(m, me, full))
      .sort((a, b) => b.id.localeCompare(a.id));
  }

  get(id: string): MigrationMeta | null { return this.read(id); }
  report(id: string): unknown | null { return readJson(path.join(dirOf(id), 'report.json')); }
  changes(id: string): unknown | null { return readJson(path.join(dirOf(id), 'fix', 'changes.json')); }
  buildResult(id: string): unknown | null { return readJson(path.join(dirOf(id), 'build', 'build.json')); }
  repairResult(id: string): unknown | null { return readJson(path.join(dirOf(id), 'repair', 'repair.json')); }
  repairProgress(id: string): unknown | null { return readJson(path.join(dirOf(id), 'repair', 'progress.json')); }
  linuxResult(id: string): unknown | null { return readJson(path.join(dirOf(id), 'linux', 'linux.json')); }
  encodingResult(id: string): unknown | null { return readJson(path.join(dirOf(id), 'encoding', 'encoding.json')); }
  springResult(id: string): unknown | null { return readJson(path.join(dirOf(id), 'spring', 'spring.json')); }
  boot35Result(id: string): unknown | null { return readJson(path.join(dirOf(id), 'boot35', 'boot3.json')); }
  boot4Result(id: string): unknown | null { return readJson(path.join(dirOf(id), 'boot4', 'boot4.json')); }

  /** produced 결과를 다시 만들면 그것을 입력으로 쓴 뒤 단계 결과는 맞지 않으므로 지움(연쇄) */
  private invalidate(m: MigrationMeta, produced: MigrationSource) {
    const dir = dirOf(m.id);
    const chain: [keyof MigrationMeta & ('spring' | 'boot35' | 'boot4' | 'build' | 'repair' | 'linux' | 'encoding'), MigrationSource | null][] = [['spring', 'spring'], ['boot35', 'boot35'], ['boot4', 'boot4'], ['build', null], ['repair', 'repaired'], ['linux', 'linux'], ['encoding', null]];
    for (const [k, prod] of chain) {
      const j = m[k] as { source?: string } | undefined;
      if (j && j.source === produced) {
        fs.rmSync(path.join(dir, k), { recursive: true, force: true });
        delete m[k];
        if (prod) this.invalidate(m, prod);
      }
    }
  }

  busy() { return this.procs.size >= MAX_RUNNING; }
  active(id: string) { return this.procs.has(id); }

  create(input: { name: string; ext: string; data: Buffer; targets: MigrationTarget[]; boot3: boolean; createdBy: string }): MigrationMeta {
    const id = newId();
    fs.mkdirSync(dirOf(id), { recursive: true });
    fs.writeFileSync(path.join(dirOf(id), `source${input.ext}`), input.data);
    const m: MigrationMeta = {
      id, name: input.name.slice(0, 200), size: input.data.length, ext: input.ext, targets: input.targets, boot3: input.boot3,
      createdBy: input.createdBy, createdAt: new Date().toISOString(), status: 'running',
    };
    writeMeta(m);
    this.startScan(m);
    return m;
  }

  /** 같은 원본으로 다시 진단 (규칙이 바뀌었거나 중단됐을 때) */
  rescan(id: string): MigrationMeta | 'active' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    m.status = 'running';
    delete m.error; delete m.summary; delete m.finishedAt;
    m.createdAt = new Date().toISOString();
    writeMeta(m);
    this.startScan(m);
    return m;
  }

  /** 작업 하나 실행 — 끝나면 onDone(종료 코드, 출력) 으로 meta 갱신 */
  private run(m: MigrationMeta, kind: Kind, script: string, args: string[], timeoutMs: number, logName: string, onDone: (cur: MigrationMeta, code: number | null, out: string, err?: string) => void) {
    const dir = dirOf(m.id);
    const t0 = Date.now();
    let out = '';
    const child = spawn(PYTHON, [path.join(VIZ_ROOT, script), ...args], { cwd: VIZ_ROOT, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    this.procs.set(m.id, { kind, child });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const take = (b: Buffer) => { if (out.length < 20000) out += b.toString('utf8'); };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    let finished = false;
    const done = (code: number | null, err?: string) => {
      if (finished) return; // error 와 close 가 둘 다 올 수 있음
      finished = true;
      clearTimeout(timer);
      try { fs.writeFileSync(path.join(dir, logName), out); } catch { /* 무시 */ }
      const cur = this.read(m.id) ?? m; // procs 에서 빼기 전에 읽어야 "중단됨"으로 잘못 바꾸지 않음
      const stopped = this.procs.get(m.id)?.stopped;
      this.procs.delete(m.id);
      onDone(cur, timedOut ? null : code, out, stopped ?? err);
      writeMeta(cur);
      if (!stopped) try { this.notifyEnd(cur, kind, Math.round((Date.now() - t0) / 1000)); } catch { /* 알림 실패는 무시 */ }
    };
    child.on('error', (e) => done(-1, `실행 실패: ${e.message}`));
    child.on('close', (code) => done(code));
  }

  /** 긴 작업 완료 알림(12-26, lib/notify.ts) — 사용자가 멈춘 것은 안 보냄. 빌드 확인·오류 고치기는 ok 까지 봄 */
  private notifyEnd(cur: MigrationMeta, kind: Kind, seconds: number) {
    const LABEL: Record<Kind, string> = { scan: '진단', fix: '자동 변환', build: 'JDK 21 빌드 확인', repair: '남은 오류 고치기', linux: 'Linux 전환',
      encoding: '인코딩 변환', spring: 'Spring 판 올리기', boot35: 'Boot 3.5 올리기', boot4: 'Boot 4.2 올리기' };
    const st = kind === 'scan' ? { status: cur.status, error: cur.error, by: cur.createdBy } : cur[kind];
    if (!st || st.status === 'running' || st.status === 'interrupted') return;
    const extra = kind === 'build' || kind === 'repair' ? (cur[kind] as { ok?: boolean } | undefined)?.ok : undefined;
    const ok = st.status === 'done' && extra !== false;
    const result = st.status !== 'done' ? `실패${st.error ? ` — ${clip(st.error, 60)}` : ''}`
      : extra === false ? (kind === 'build' ? '완료 — 빌드 실패' : '완료 — 오류가 남음') : '완료';
    notifyDone({ kind: 'migration', title: `마이그레이션 · ${LABEL[kind]}`, subject: cur.name, ok, result, seconds, by: st.by ?? cur.createdBy, link: `/migrate/${cur.id}` });
  }

  private tailMsg(out: string, code: number | null, timeoutMin: number) {
    return out.trim().split('\n').filter((l) => !/^(MIGRATE_|\s*$)/.test(l)).slice(-3).join(' ').slice(0, 500)
      || (code === null ? `제한 시간(${timeoutMin}분)을 넘겨 중단했습니다.` : `실패 (종료 코드 ${code})`);
  }

  private startScan(m: MigrationMeta) {
    const dir = dirOf(m.id);
    try { fs.rmSync(path.join(dir, 'report.json'), { force: true }); } catch { /* 없음 */ }
    const args = [path.join(dir, `source${m.ext}`), '--targets', m.targets.join(','), '--out', path.join(dir, 'report.json')];
    if (m.boot3) args.push('--boot3');
    this.run(m, 'scan', 'migrate-scan.py', args, SCAN_TIMEOUT_MS, 'scan.log', (cur, code, out, err) => {
      cur.finishedAt = new Date().toISOString();
      const rep = code === 0 ? (this.report(m.id) as { summary?: MigrationMeta['summary']; seconds?: number } | null) : null;
      if (rep?.summary) {
        cur.status = 'done';
        cur.summary = rep.summary;
        cur.seconds = rep.seconds;
      } else {
        cur.status = 'failed';
        cur.error = err || this.tailMsg(out, code, 5);
      }
    });
  }

  /** 자동 변환 (2단계) — 고른 규칙만. 이전 변환·빌드 결과는 지움 */
  fix(id: string, rules: string[], by: string): MigrationMeta | 'active' | 'notready' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    if (m.status !== 'done') return 'notready';
    const dir = dirOf(id);
    fs.rmSync(path.join(dir, 'fix'), { recursive: true, force: true });
    this.invalidate(m, 'converted');
    m.fix = { status: 'running', startedAt: new Date().toISOString(), by, rules };
    writeMeta(m);
    const args = [path.join(dir, `source${m.ext}`), '--out', path.join(dir, 'fix'), '--rules', rules.join(','), '--targets', m.targets.join(',')];
    if (m.boot3) args.push('--boot3');
    this.run(m, 'fix', 'migrate-fix.py', args, FIX_TIMEOUT_MS, 'fix.log', (cur, code, out, err) => {
      const f = cur.fix!;
      f.finishedAt = new Date().toISOString();
      const ch = code === 0 ? (this.changes(id) as { summary?: { files: number; edits: number }; after?: { summary?: { critical: number; warn: number; info: number } } } | null) : null;
      if (ch?.summary) {
        f.status = 'done';
        f.summary = { ...ch.summary, afterCritical: ch.after?.summary?.critical ?? 0, afterWarn: ch.after?.summary?.warn ?? 0, afterInfo: ch.after?.summary?.info ?? 0 };
      } else {
        f.status = 'failed';
        f.error = err || this.tailMsg(out, code, 10);
      }
    });
    return m;
  }

  /** JDK 21 빌드 확인 (2단계) — 방식(컨테이너·이 PC)은 migrate-build.py 가 설정을 보고 정함. local 은 API 가 권한·신뢰 확인 후에만 부름 */
  build(id: string, opts: { source: MigrationSource; withTests: boolean; mode: 'container' | 'local' }, by: string): MigrationMeta | 'active' | 'notready' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    const dir = dirOf(id);
    const archive = opts.source === 'repaired' || opts.source === 'linux' ? null : sourceArchive(m, opts.source);
    if (!archive) return 'notready';
    fs.rmSync(path.join(dir, 'build'), { recursive: true, force: true });
    m.build = { status: 'running', startedAt: new Date().toISOString(), by, source: opts.source, withTests: opts.withTests };
    writeMeta(m);
    const args = [archive, '--out', path.join(dir, 'build'), '--mode', opts.mode, '--timeout', String(BUILD_TIMEOUT_S)];
    if (opts.withTests) args.push('--tests');
    this.run(m, 'build', 'migrate-build.py', args, BUILD_TIMEOUT_MS, 'build-run.log', (cur, code, out, err) => {
      const b = cur.build!;
      b.finishedAt = new Date().toISOString();
      const r = this.buildResult(id) as { ok?: boolean; kind?: string | null; tests?: BuildState['tests']; errors?: unknown[]; reason?: string | null } | null;
      // 빌드 산출물(풀어 둔 소스·target)은 크므로 결과만 남기고 지움
      fs.rmSync(path.join(dir, 'build', 'src'), { recursive: true, force: true });
      if (code === 0 && r) {
        b.status = 'done';
        b.ok = !!r.ok;
        b.kind = r.kind;
        b.tests = r.tests ?? null;
        b.errorCount = r.errors?.length ?? 0;
        if (r.reason) b.error = r.reason;
      } else {
        b.status = 'failed';
        b.error = err || this.tailMsg(out, code, Math.round(BUILD_TIMEOUT_MS / 60000));
      }
    });
    return m;
  }

  /** 남은 오류 고치기 (3단계) — 빌드 방식은 build() 와 같이 API 가 권한·신뢰를 확인해서 넘김 */
  repair(id: string, opts: { source: MigrationSource; withTests: boolean; allowCloud: boolean; rounds: number; fixTests: boolean; mode: 'container' | 'local' }, by: string): MigrationMeta | 'active' | 'notready' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    const dir = dirOf(id);
    const archive = opts.source === 'repaired' || opts.source === 'linux' ? null : sourceArchive(m, opts.source);
    if (!archive) return 'notready';
    fs.rmSync(path.join(dir, 'repair'), { recursive: true, force: true });
    this.invalidate(m, 'repaired');
    m.repair = { status: 'running', startedAt: new Date().toISOString(), by, source: opts.source, withTests: opts.withTests, allowCloud: opts.allowCloud, rounds: opts.rounds, fixTests: opts.withTests && opts.fixTests };
    writeMeta(m);
    const args = [archive, '--out', path.join(dir, 'repair'), '--mode', opts.mode, '--rounds', String(opts.rounds),
      '--build-timeout', String(BUILD_TIMEOUT_S), '--budget', String(REPAIR_BUDGET_S)];
    if (opts.withTests) args.push('--tests');
    if (opts.withTests && opts.fixTests) args.push('--fix-tests', '--original', path.join(dir, `source${m.ext}`)); // 8단계: 옛 코드를 참고로
    if (opts.allowCloud) args.push('--allow-cloud');
    this.run(m, 'repair', 'migrate-repair.py', args, REPAIR_TIMEOUT_MS, 'repair-run.log', (cur, code, out, err) => {
      const r = cur.repair!;
      r.finishedAt = new Date().toISOString();
      const j = this.repairResult(id) as { ok?: boolean; compiled?: boolean; before?: number | null; after?: number | null; files?: unknown[]; reason?: string | null } | null;
      fs.rmSync(path.join(dir, 'repair', 'src'), { recursive: true, force: true }); // 풀어 둔 소스·빌드 산출물
      fs.rmSync(path.join(dir, 'repair', 'progress.json'), { force: true });
      if (code === 0 && j) {
        r.status = 'done';
        r.ok = !!j.ok;
        r.compiled = !!j.compiled;
        r.before = j.before ?? null;
        r.after = j.after ?? null;
        r.changed = j.files?.length ?? 0;
        if (j.reason) r.error = j.reason;
      } else {
        r.status = 'failed';
        r.error = err || this.tailMsg(out, code, Math.round(REPAIR_TIMEOUT_MS / 60000));
      }
    });
    return m;
  }

  /** Unix → Linux 스크립트 전환 (4단계) — 글자만 바꿈·실행 없음 */
  linux(id: string, opts: { source: MigrationSource; todo: boolean; systemd: boolean }, by: string): MigrationMeta | 'active' | 'notready' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    const archive = opts.source === 'linux' ? null : sourceArchive(m, opts.source);
    if (!archive) return 'notready';
    const dir = dirOf(id);
    fs.rmSync(path.join(dir, 'linux'), { recursive: true, force: true });
    this.invalidate(m, 'linux');
    m.linux = { status: 'running', startedAt: new Date().toISOString(), by, source: opts.source, todo: opts.todo, systemd: opts.systemd };
    writeMeta(m);
    const args = [archive, '--out', path.join(dir, 'linux')];
    if (opts.todo) args.push('--todo');
    if (!opts.systemd) args.push('--no-systemd');
    this.run(m, 'linux', 'migrate-linux.py', args, FIX_TIMEOUT_MS, 'linux.log', (cur, code, out, err) => {
      const j = cur.linux!;
      j.finishedAt = new Date().toISOString();
      const r = code === 0 ? (this.linuxResult(id) as { summary?: LinuxState['summary'] } | null) : null;
      if (r?.summary) { j.status = 'done'; j.summary = r.summary; } else { j.status = 'failed'; j.error = err || this.tailMsg(out, code, 10); }
    });
    return m;
  }

  /** 인코딩 일괄 변환 (4단계) — 글자만 바꿈·실행 없음 */
  encoding(id: string, opts: { source: MigrationSource; bomCsv: boolean; eol: 'keep' | 'lf' | 'crlf'; escapeProps: boolean }, by: string): MigrationMeta | 'active' | 'notready' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    const archive = sourceArchive(m, opts.source);
    if (!archive) return 'notready';
    const dir = dirOf(id);
    fs.rmSync(path.join(dir, 'encoding'), { recursive: true, force: true });
    m.encoding = { status: 'running', startedAt: new Date().toISOString(), by, ...opts };
    writeMeta(m);
    const args = [archive, '--out', path.join(dir, 'encoding'), '--eol', opts.eol];
    if (opts.bomCsv) args.push('--bom', 'csv,tsv');
    if (opts.escapeProps) args.push('--escape-properties');
    this.run(m, 'encoding', 'migrate-encoding.py', args, FIX_TIMEOUT_MS, 'encoding.log', (cur, code, out, err) => {
      const j = cur.encoding!;
      j.finishedAt = new Date().toISOString();
      const r = code === 0 ? (this.encodingResult(id) as { summary?: EncodingState['summary'] } | null) : null;
      if (r?.summary) { j.status = 'done'; j.summary = r.summary; } else { j.status = 'failed'; j.error = err || this.tailMsg(out, code, 10); }
    });
    return m;
  }

  /** Spring·Spring Boot 판 올리기 (5단계) — 5.3.39·2.7.18 로 글자만 바꾸고, Boot 3.5·4.x 로 갈 때 걸리는 곳은 진단만 */
  spring(id: string, opts: { source: MigrationSource; rules: string[] }, by: string): MigrationMeta | 'active' | 'notready' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    const archive = opts.source === 'original' || opts.source === 'converted' ? sourceArchive(m, opts.source) : null;
    if (!archive) return 'notready';
    const dir = dirOf(id);
    fs.rmSync(path.join(dir, 'spring'), { recursive: true, force: true });
    this.invalidate(m, 'spring');
    m.spring = { status: 'running', startedAt: new Date().toISOString(), by, source: opts.source, rules: opts.rules };
    writeMeta(m);
    this.run(m, 'spring', 'migrate-spring.py', [archive, '--out', path.join(dir, 'spring'), '--rules', opts.rules.join(',')], FIX_TIMEOUT_MS, 'spring.log', (cur, code, out, err) => {
      const j = cur.spring!;
      j.finishedAt = new Date().toISOString();
      const r = code === 0 ? (this.springResult(id) as { summary?: SpringState['summary'] } | null) : null;
      if (r?.summary) { j.status = 'done'; j.summary = r.summary; } else { j.status = 'failed'; j.error = err || this.tailMsg(out, code, 10); }
    });
    return m;
  }

  /** Spring Boot 3.5 올리기 (6단계) — 3.5.16·Spring 6.2.19·jakarta 로 글자만 바꾸고, 4.x 로 갈 때 걸리는 곳은 진단만 */
  boot35(id: string, opts: { source: MigrationSource; rules: string[] }, by: string): MigrationMeta | 'active' | 'notready' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    const archive = ['original', 'converted', 'spring'].includes(opts.source) ? sourceArchive(m, opts.source) : null;
    if (!archive) return 'notready';
    const dir = dirOf(id);
    fs.rmSync(path.join(dir, 'boot35'), { recursive: true, force: true });
    this.invalidate(m, 'boot35');
    m.boot35 = { status: 'running', startedAt: new Date().toISOString(), by, source: opts.source, rules: opts.rules };
    writeMeta(m);
    this.run(m, 'boot35', 'migrate-boot3.py', [archive, '--out', path.join(dir, 'boot35'), '--rules', opts.rules.join(',')], FIX_TIMEOUT_MS, 'boot3.log', (cur, code, out, err) => {
      const j = cur.boot35!;
      j.finishedAt = new Date().toISOString();
      const r = code === 0 ? (this.boot35Result(id) as { summary?: SpringState['summary'] } | null) : null;
      if (r?.summary) { j.status = 'done'; j.summary = r.summary; } else { j.status = 'failed'; j.error = err || this.tailMsg(out, code, 10); }
    });
    return m;
  }

  /** Spring Boot 4.2 올리기 (7단계) — 4.2.1·Spring 7.1.1·Security 7 람다·Jackson 3 로 글자만 바꿈 */
  boot4(id: string, opts: { source: MigrationSource; rules: string[] }, by: string): MigrationMeta | 'active' | 'notready' | null {
    const m = this.read(id);
    if (!m) return null;
    if (this.procs.has(id)) return 'active';
    const archive = ['original', 'converted', 'spring', 'boot35'].includes(opts.source) ? sourceArchive(m, opts.source) : null;
    if (!archive) return 'notready';
    const dir = dirOf(id);
    fs.rmSync(path.join(dir, 'boot4'), { recursive: true, force: true });
    this.invalidate(m, 'boot4');
    m.boot4 = { status: 'running', startedAt: new Date().toISOString(), by, source: opts.source, rules: opts.rules };
    writeMeta(m);
    this.run(m, 'boot4', 'migrate-boot4.py', [archive, '--out', path.join(dir, 'boot4'), '--rules', opts.rules.join(',')], FIX_TIMEOUT_MS, 'boot4.log', (cur, code, out, err) => {
      const j = cur.boot4!;
      j.finishedAt = new Date().toISOString();
      const r = code === 0 ? (this.boot4Result(id) as { summary?: SpringState['summary'] } | null) : null;
      if (r?.summary) { j.status = 'done'; j.summary = r.summary; } else { j.status = 'failed'; j.error = err || this.tailMsg(out, code, 10); }
    });
    return m;
  }

  /** 진행 중인 작업 멈추기 (3단계처럼 오래 걸리는 작업용) — 프로세스 트리째 끝냄 */
  stop(id: string, kind: Kind): 'ok' | 'idle' {
    const p = this.procs.get(id);
    if (!p || p.kind !== kind) return 'idle';
    p.stopped = '멈춤 단추로 중지했습니다.';
    killTree(p.child);
    return 'ok';
  }

  remove(id: string): 'ok' | 'active' | 'missing' {
    if (!this.read(id)) return 'missing';
    if (this.procs.has(id)) return 'active';
    fs.rmSync(dirOf(id), { recursive: true, force: true });
    return 'ok';
  }
}

// 개발 서버가 코드를 바꿔 다시 불러와도 예전 객체(옛 메서드)가 남지 않게 판 번호를 키에 붙임 (2단계 fix·build, 3단계 repair·stop, 4단계 linux·encoding, 5단계 spring, 6단계 boot35, 7단계 boot4)
const g = globalThis as unknown as { __vizMigrations7?: Migrations };
export const migrations = g.__vizMigrations7 ?? (g.__vizMigrations7 = new Migrations());
