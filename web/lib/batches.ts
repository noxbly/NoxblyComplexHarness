/**
 * 모델 비교 실행 (서버 전용): 같은 작업 × 모델 N개 × 반복 R회.
 * 칸마다 모델 하나만 쓰는(승격 없는) 일반 실행을 만들어 기존 대기열·취소·상세 화면을 그대로 쓴다.
 * 기록: runs/batches/<id>.json (2026-12-24: DB 접속 정보가 있으면 viz_batches 테이블에도 거울로 남김)
 */
import fs from 'fs';
import path from 'path';
import { RUNS_DIR } from './config';
import { runMetrics, RunMetrics } from './metrics';
import { CreateInput, newId, runs } from './runs';
import { isActive, RunMeta, RunMode } from './types';
import * as vizdb from './viz-db';

export const BATCH_RE = /^b-\d{8}-\d{6}-[a-z0-9]{4}$/;
const BATCH_DIR = path.join(RUNS_DIR, 'batches');

export interface Batch {
  id: string;
  createdAt: string;
  task: string;
  target: string;
  mode: RunMode;
  maxIters: number;
  editFormat: CreateInput['editFormat'];
  aiderTimeout: number | null;
  source: string | null;
  dryRun: boolean;
  models: string[];
  repeats: number;
  order: 'grouped' | 'interleaved';
  /** 반복 회차별 temperature (12-25) — 칸에도 같은 값(temperature)이 들어감. 없으면 aider 기본값 */
  temperatures?: (number | null)[];
  cells: { model: string; rep: number; runId: string; temperature?: number | null }[];
  /** 비교를 시작한 관리자 (12-26) — 그 전 기록은 없음(목록에서는 첫 칸 실행의 createdBy 로 대신) */
  createdBy?: string | null;
  spaFramework?: 'react' | 'vue' | 'next' | null;
  /** 이 PC의 runs/batches 에 없고 DB(viz_batches)에만 있는 비교 — 다른 기기에서 실행한 것 */
  remote?: boolean;
}

export interface BatchInput {
  task: string; target: string; mode: RunMode; maxIters: number;
  editFormat: CreateInput['editFormat']; aiderTimeout: number | null;
  source: string | null; sourcePath: string | null; dryRun: boolean;
  models: string[]; repeats: number; order: 'grouped' | 'interleaved';
  /** 길이 = repeats. rep 회차(1부터)는 temperatures[rep-1] 로 실행 */
  temperatures: (number | null)[];
  /** java 모드 JUnit 테스트 — 모든 칸이 같은 테스트로 (12-25) */
  javaTest?: CreateInput['javaTest'];
  /** 비교를 시작한 관리자 — 칸마다 실행 기록에 남김 (12-26) */
  createdBy?: string | null;
  spaFramework?: CreateInput['spaFramework'];
  spaMulti?: boolean;
  multiPage?: boolean;
  noQuality?: boolean;
  plan?: string | null;
}

export interface ModelSummary {
  model: string;
  total: number;
  finished: number;
  passed: number;
  /** 끝난 실행 중 성공 비율 (0~1), 끝난 게 없으면 null */
  successRate: number | null;
  /** 1번째 시도에서 바로 통과한 수 */
  firstTry: number;
  /** 성공한 실행의 평균 통과 시도 번호 */
  avgPassedAt: number | null;
  /** 끝난 실행(취소 제외)의 평균 걸린 시간 */
  avgDurationSec: number | null;
  avgTokensRecv: number | null;
  /** 받은 토큰 ÷ aider 시간 */
  tokPerSec: number | null;
  timeouts: number;
  strays: number;
}

export interface BatchDetail {
  batch: Batch;
  runs: { model: string; rep: number; meta: RunMeta | null; metrics: RunMetrics | null }[];
  summary: ModelSummary[];
  active: boolean;
}

const file = (id: string) => path.join(BATCH_DIR, `${id}.json`);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function createBatch(input: BatchInput): Batch {
  fs.mkdirSync(BATCH_DIR, { recursive: true });
  const id = `b-${newId()}`;
  const order: { model: string; rep: number }[] = [];
  // grouped: 모델별로 묶어서 (Ollama 모델 교체·로딩이 적음 — 메모리 적은 PC 권장)
  // interleaved: 번갈아 (시간대·발열 영향이 모델 간에 고르게)
  if (input.order === 'grouped') for (const model of input.models) for (let rep = 1; rep <= input.repeats; rep++) order.push({ model, rep });
  else for (let rep = 1; rep <= input.repeats; rep++) for (const model of input.models) order.push({ model, rep });

  const cells = order.map(({ model, rep }) => {
    const temperature = input.temperatures[rep - 1] ?? null;
    const meta = runs.create({
      task: input.task, target: input.target, mode: input.mode, ladder: [model], maxIters: input.maxIters,
      dryRun: input.dryRun, editFormat: input.editFormat, aiderTimeout: input.aiderTimeout,
      source: input.source, sourcePath: input.sourcePath, image: null, batchId: id, temperature, javaTest: input.javaTest ?? null, createdBy: input.createdBy ?? null, spaFramework: input.spaFramework ?? null, spaMulti: !!input.spaMulti, multiPage: !!input.multiPage, noQuality: !!input.noQuality, plan: input.plan ?? null,
    });
    return { model, rep, runId: meta.id, temperature };
  });
  const batch: Batch = {
    id, createdAt: new Date().toISOString(), task: input.task, target: input.target, mode: input.mode,
    maxIters: input.maxIters, editFormat: input.editFormat, aiderTimeout: input.aiderTimeout,
    source: input.source, dryRun: input.dryRun, models: input.models, repeats: input.repeats, order: input.order,
    temperatures: input.temperatures, createdBy: input.createdBy ?? null, spaFramework: input.spaFramework ?? null, cells,
  };
  fs.writeFileSync(file(id), JSON.stringify(batch, null, 2), 'utf8');
  void vizdb.upsertBatch(batch).catch(() => {});
  return batch;
}

export function getBatch(id: string): Batch | null {
  try {
    return JSON.parse(fs.readFileSync(file(id), 'utf8'));
  } catch {
    return null;
  }
}

/** 이 PC 기록, 없으면 DB의 다른 기기 기록 */
async function getBatchAny(id: string): Promise<Batch | null> {
  const local = getBatch(id);
  if (local) return local;
  const r = await vizdb.getBatch(id);
  return r ? ({ ...r, remote: true } as Batch) : null;
}

export async function batchDetail(id: string): Promise<BatchDetail | null> {
  const batch = await getBatchAny(id);
  if (!batch) return null;
  const metas = await runs.getMany(batch.cells.map((c) => c.runId));
  const rows = batch.cells.map((c) => {
    const meta = metas.get(c.runId) ?? null;
    return { model: c.model, rep: c.rep, meta, metrics: meta ? runMetrics(meta) : null };
  });
  const summary: ModelSummary[] = batch.models.map((model) => {
    const mine = rows.filter((r) => r.model === model && r.meta);
    const fin = mine.filter((r) => r.meta && !isActive(r.meta.status) && r.meta.status !== 'canceled');
    const ok = fin.filter((r) => r.meta!.status === 'passed');
    // 다른 기기 기록은 진행 로그가 없어 토큰·aider 시간이 0 — 평균에 섞으면 틀린 값이 되므로 뺌
    const logged = fin.filter((r) => !r.meta!.remote);
    const recv = logged.map((r) => r.metrics!.tokensRecv);
    const aSec = logged.reduce((a, r) => a + r.metrics!.aiderSec, 0);
    return {
      model,
      total: mine.length,
      finished: fin.length,
      passed: ok.length,
      successRate: fin.length ? ok.length / fin.length : null,
      firstTry: ok.filter((r) => r.metrics!.passedAt === 1).length,
      avgPassedAt: avg(ok.map((r) => r.metrics!.passedAt!).filter((x) => x !== null)),
      avgDurationSec: avg(fin.map((r) => r.metrics!.durationSec).filter((x): x is number => x !== null)),
      avgTokensRecv: avg(recv),
      tokPerSec: aSec > 0 ? recv.reduce((a, b) => a + b, 0) / aSec : null,
      timeouts: fin.reduce((a, r) => a + r.metrics!.aiderTimeouts, 0),
      strays: fin.reduce((a, r) => a + r.metrics!.strays, 0),
    };
  });
  return { batch, runs: rows, summary, active: !batch.remote && rows.some((r) => r.meta && isActive(r.meta.status)) };
}

export async function listBatches(): Promise<{ batch: Batch; total: number; finished: number; passed: number; active: boolean }[]> {
  const local = fs.existsSync(BATCH_DIR)
    ? fs
        .readdirSync(BATCH_DIR)
        .map((f) => f.replace(/\.json$/, ''))
        .filter((id) => BATCH_RE.test(id))
        .map((id) => getBatch(id))
        .filter((b): b is Batch => !!b)
    : [];
  // 다른 기기에서 돌린 비교(DB에만 있음)도 함께 — 같은 ID 는 이 PC 파일이 우선
  const seen = new Set(local.map((b) => b.id));
  const remote = (await vizdb.listBatches(100)).filter((b) => !seen.has(b.id)).map((b) => ({ ...b, remote: true }) as Batch);
  const all = [...local, ...remote].sort((a, b) => b.id.localeCompare(a.id));
  const metas = await runs.getMany(all.flatMap((b) => b.cells.map((c) => c.runId)));
  return all.map((batch) => {
      const mine = batch.cells.map((c) => metas.get(c.runId)).filter((m): m is RunMeta => !!m);
      return {
        batch: batch.createdBy ? batch : { ...batch, createdBy: mine.find((m) => m.createdBy)?.createdBy ?? null },
        total: batch.cells.length,
        finished: mine.filter((m) => !isActive(m.status)).length,
        passed: mine.filter((m) => m.status === 'passed').length,
        // 다른 기기 기록은 여기서 진행 상황을 알 수 없으므로(그쪽 서버가 멈췄을 수도) 진행 중으로 치지 않음
        active: !batch.remote && mine.some((m) => isActive(m.status)),
      };
    });
}

export function cancelBatch(id: string): number {
  const b = getBatch(id);
  if (!b) return -1;
  let n = 0;
  // 대기 중인 것부터 빼야 실행 중인 걸 취소한 순간 다음 칸이 시작되지 않음
  const metas = b.cells.map((c) => runs.get(c.runId)).filter((m): m is RunMeta => !!m);
  for (const m of metas.filter((m) => m.status === 'queued')) if (runs.cancel(m.id)) n++;
  for (const m of metas.filter((m) => m.status === 'running')) if (runs.cancel(m.id)) n++;
  return n;
}

export async function removeBatch(id: string): Promise<'ok' | 'active' | 'missing' | 'remote'> {
  const b = getBatch(id);
  if (!b) return (await vizdb.getBatch(id)) ? 'remote' : 'missing';
  if (b.cells.some((c) => {
    const m = runs.get(c.runId);
    return m && isActive(m.status);
  })) return 'active';
  for (const c of b.cells) await runs.remove(c.runId);
  fs.rmSync(file(id), { force: true });
  void vizdb.deleteBatch(id).catch(() => {});
  return 'ok';
}
