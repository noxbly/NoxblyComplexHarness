/**
 * 실행·모델 비교 기록을 DB에도 남긴다(PostgreSQL 이 설정됐을 때만 — lib/db.ts).
 *
 * 작업 폴더·스냅샷·로그·실시간 이벤트(events.jsonl)는 계속 runs/<id>/ 파일로만 둔다(원본이 파일이라
 * 진행 중 매 줄마다 DB 에 쓰면 트래픽만 커짐). 여기서 DB에 남기는 건 실행·배치의 "메타"(상태·설정)와
 * 실행이 만든 결과 파일 — SQL로 조회·집계하거나, 다른 기기에서도 보려고.
 *
 * DB 접속 정보가 없으면(``db.configured()`` false) 전부 조용히 아무것도 안 함 — 파일 기반 동작은
 * 그대로. 쓰기 실패해도 실행 자체를 막지 않는다(최선 노력 — 호출부는 전부 fire-and-forget).
 */
import * as db from './db';
import type { RunMeta } from './types';

export interface BatchRecord {
  id: string;
  createdAt: string;
  task: string;
  target: string;
  mode: string;
  maxIters: number;
  editFormat: string | null;
  aiderTimeout: number | null;
  source: string | null;
  dryRun: boolean;
  models: string[];
  repeats: number;
  order: string;
  cells: { model: string; rep: number; runId: string; temperature?: number | null }[];
  createdBy?: string | null;
}

const toDate = (iso?: string | null) => (iso ? new Date(iso) : null);

/** INSERT … ON CONFLICT (키) DO UPDATE — 키·만든 시각은 그대로 두고 나머지를 바꿈 */
function upsertSql(table: string, cols: string[], keys: string[], keep: string[] = []): string {
  const ph = cols.map((_, i) => `$${i + 1}`).join(', ');
  const upd = cols.filter((c) => !keys.includes(c) && !keep.includes(c)).map((c) => `${c} = EXCLUDED.${c}`).join(', ');
  return `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${ph}) ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${upd}`;
}

const RUN_COLS = ['id', 'created_at', 'started_at', 'ended_at', 'status', 'exit_code', 'task', 'target', 'mode', 'ladder',
  'max_iters', 'dry_run', 'edit_format', 'aider_timeout', 'source', 'image', 'initial', 'rerun_of', 'batch_id',
  'continue_of', 'edit_round', 'temperature', 'created_by'];
const RUN_UPSERT = upsertSql('nch_runs', RUN_COLS, ['id'], ['created_at']);

export async function upsertRun(m: RunMeta): Promise<void> {
  if (!db.configured()) return;
  await db.exec(RUN_UPSERT, [
    m.id, toDate(m.createdAt), toDate(m.startedAt), toDate(m.endedAt), m.status, m.exitCode ?? null,
    m.task, m.target, m.mode, JSON.stringify(m.ladder ?? []), m.maxIters, !!m.dryRun,
    m.editFormat ?? null, m.aiderTimeout ?? null, m.source ?? null, m.image ?? null,
    m.initial ?? null, m.rerunOf ?? null, m.batchId ?? null,
    m.continueOf ?? null, m.editRound ?? null, m.temperature ?? null, m.createdBy ?? null,
  ]);
}

export async function deleteRun(id: string): Promise<void> {
  if (!db.configured()) return;
  await db.exec('DELETE FROM nch_runs WHERE id = $1', [id]);
}

const BATCH_COLS = ['id', 'created_at', 'task', 'target', 'mode', 'max_iters', 'edit_format', 'aider_timeout', 'source', 'dry_run',
  'models', 'repeats', 'cell_order', 'cells', 'created_by'];
const BATCH_UPSERT = upsertSql('nch_batches', BATCH_COLS, ['id'], ['created_at']);

export async function upsertBatch(b: BatchRecord): Promise<void> {
  if (!db.configured()) return;
  await db.exec(BATCH_UPSERT, [
    b.id, toDate(b.createdAt), b.task, b.target, b.mode, b.maxIters, b.editFormat ?? null,
    b.aiderTimeout ?? null, b.source ?? null, !!b.dryRun, JSON.stringify(b.models ?? []),
    b.repeats, b.order, JSON.stringify(b.cells ?? []), b.createdBy ?? null,
  ]);
}

export async function deleteBatch(id: string): Promise<void> {
  if (!db.configured()) return;
  await db.exec('DELETE FROM nch_batches WHERE id = $1', [id]);
}

export interface RunFileContent {
  relPath: string;
  content: Buffer;
}

const FILE_UPSERT = upsertSql('nch_run_files', ['run_id', 'rel_path', 'content', 'size', 'updated_at'], ['run_id', 'rel_path']);

/** 실행 하나가 만든 파일들을 통째로 교체 저장(그 실행의 최신 상태로 덮어씀). 파일 하나가 실패해도 나머지는 계속. */
export async function upsertRunFiles(runId: string, files: RunFileContent[]): Promise<void> {
  if (!db.configured() || files.length === 0) return;
  await db.withConnection(async (conn) => {
    for (const f of files) {
      try {
        await conn.exec(FILE_UPSERT, [runId, f.relPath, f.content, f.content.length, new Date()]);
      } catch {
        // 파일 하나가 너무 크거나 깨져도 나머지 파일은 계속 저장(최선 노력)
      }
    }
  });
}

export async function deleteRunFiles(runId: string): Promise<void> {
  if (!db.configured()) return;
  await db.exec('DELETE FROM nch_run_files WHERE run_id = $1', [runId]);
}

/** 로컬 파일이 사라졌을 때(배포 교체 등) DB 사본으로 대신 내려주기 위한 조회 */
export async function getRunFile(runId: string, relPath: string): Promise<Buffer | null> {
  if (!db.configured()) return null;
  const rows = await db.query<{ content: Buffer }>('SELECT content FROM nch_run_files WHERE run_id = $1 AND rel_path = $2', [runId, relPath]);
  return rows[0] ? rows[0].content : null;
}

// ── 읽기 — 다른 기기에서 실행한 기록도 목록·상세에 보이게 ─────────────────
// runs/ 폴더는 git 제외라 기기마다 따로다. DB에는 meta 와 생성된 결과물(nch_run_files)만 있으므로
// 다른 기기 기록은 진행 로그·aider 로그·스크린샷 없이 설정·상태·결과 파일만 볼 수 있다.
// DB가 안 되면 빈 결과 — 이 PC의 파일 기록은 그대로 보여야 하므로.

type Row = db.Row;

const iso = (v: unknown): string | undefined =>
  v instanceof Date ? v.toISOString() : typeof v === 'string' && v ? new Date(v).toISOString() : undefined;

/** JSONB 는 객체로 오지만, 혹시 문자열이면 풀어서 */
function json<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v !== 'string') return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function rowToRun(r: Row): RunMeta {
  return {
    id: String(r.id),
    createdAt: iso(r.created_at) ?? new Date(0).toISOString(),
    startedAt: iso(r.started_at),
    endedAt: iso(r.ended_at),
    status: r.status as RunMeta['status'],
    exitCode: num(r.exit_code),
    task: String(r.task ?? ''),
    target: String(r.target ?? ''),
    mode: r.mode as RunMeta['mode'],
    ladder: json<string[]>(r.ladder, []),
    maxIters: Number(r.max_iters),
    dryRun: r.dry_run === true,
    editFormat: (r.edit_format as RunMeta['editFormat']) ?? null,
    aiderTimeout: num(r.aider_timeout),
    source: (r.source as string | null) ?? null,
    image: (r.image as string | null) ?? null,
    initial: (r.initial as string | null) ?? null,
    rerunOf: (r.rerun_of as string | null) ?? null,
    batchId: (r.batch_id as string | null) ?? null,
    continueOf: (r.continue_of as string | null) ?? null,
    editRound: num(r.edit_round),
    temperature: num(r.temperature),
    createdBy: (r.created_by as string | null) ?? null,
  };
}

function rowToBatch(r: Row): BatchRecord {
  return {
    id: String(r.id),
    createdAt: iso(r.created_at) ?? new Date(0).toISOString(),
    task: String(r.task ?? ''),
    target: String(r.target ?? ''),
    mode: String(r.mode),
    maxIters: Number(r.max_iters),
    editFormat: (r.edit_format as string | null) ?? null,
    aiderTimeout: num(r.aider_timeout),
    source: (r.source as string | null) ?? null,
    dryRun: r.dry_run === true,
    models: json<string[]>(r.models, []),
    repeats: Number(r.repeats),
    order: String(r.cell_order),
    cells: json<BatchRecord['cells']>(r.cells, []),
    createdBy: (r.created_by as string | null) ?? null,
  };
}

async function safeQuery(sql: string, params: unknown[] = []): Promise<Row[]> {
  if (!db.configured()) return [];
  try {
    return await db.query(sql, params);
  } catch {
    return []; // 접속 실패 — 파일 기록만으로 계속
  }
}

export async function listRuns(limit: number): Promise<RunMeta[]> {
  return (await safeQuery('SELECT * FROM nch_runs ORDER BY id DESC LIMIT $1', [limit])).map(rowToRun);
}

export async function getRun(id: string): Promise<RunMeta | null> {
  const rows = await safeQuery('SELECT * FROM nch_runs WHERE id = $1', [id]);
  return rows[0] ? rowToRun(rows[0]) : null;
}

export async function getRuns(ids: string[]): Promise<RunMeta[]> {
  if (ids.length === 0) return [];
  return (await safeQuery('SELECT * FROM nch_runs WHERE id = ANY($1::text[])', [ids])).map(rowToRun);
}

/** 그 실행의 DB 사본 파일 목록(내용 없이) — 다른 기기 기록의 미리보기·비교용 */
export async function listRunFiles(runId: string): Promise<{ relPath: string; size: number; mtime: number }[]> {
  return (await safeQuery('SELECT rel_path, size, updated_at FROM nch_run_files WHERE run_id = $1 ORDER BY rel_path', [runId])).map((r) => ({
    relPath: String(r.rel_path),
    size: Number(r.size),
    mtime: r.updated_at instanceof Date ? r.updated_at.getTime() : 0,
  }));
}

export async function listBatches(limit: number): Promise<BatchRecord[]> {
  return (await safeQuery('SELECT * FROM nch_batches ORDER BY id DESC LIMIT $1', [limit])).map(rowToBatch);
}

export async function getBatch(id: string): Promise<BatchRecord | null> {
  const rows = await safeQuery('SELECT * FROM nch_batches WHERE id = $1', [id]);
  return rows[0] ? rowToBatch(rows[0]) : null;
}
