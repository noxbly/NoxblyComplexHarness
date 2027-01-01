/**
 * 모델별 성공률·시간 누적 통계 (2026-12-27, 사용자 요청 — "추가 기능 검토 ⑤")
 * 이 PC 의 실행 기록(runs/<id>/events.jsonl)에서 모델마다: 맡은 실행 수·통과·첫 시도 통과·평균 시도·평균 모델 시간·
 * 다음 모델로 넘긴 수를 모은다. 사다리(3b → 7b …)라 한 실행에 여러 모델이 들어갈 수 있어 "맡은 실행" 기준으로 셈.
 * 다른 기기(DB 에만 있는) 기록은 진행 로그가 없어 모델별로 나눌 수 없어 전체 합계에만 넣는다.
 * 빼는 것: dry-run, 아직 진행 중, 사용자가 취소한 실행.
 */
import path from 'path';
import { RUNS_DIR } from './config';
import { readEvents } from './metrics';
import { runs } from './runs';
import { isActive, type HEvent, type RunMeta } from './types';

export interface ModelStat {
  model: string;
  tried: number;       // 이 모델이 맡은 실행 수
  passed: number;      // 이 모델에서 통과한 실행 수
  firstTry: number;    // 첫 검증에서 바로 통과
  escalated: number;   // 다 못 고쳐 다음 모델로 넘긴 수
  attempts: number;    // 검증 횟수 합
  avgPassAt: number | null;  // 통과까지 평균 몇 번째 검증
  avgModelSec: number | null; // 실행 1건당 이 모델의 aider 시간 평균(초)
  avgPassSec: number | null;  // 통과한 실행에서 이 모델 시간 평균(초)
  byMode: Record<string, { tried: number; passed: number }>;
}

export interface StatsResult {
  days: number | null;
  mode: string | null;
  totals: { runs: number; passed: number; failed: number; avgSec: number | null; escalatedRuns: number; local: number; remote: number };
  models: ModelStat[];
  modes: string[];
}

const sec = (a?: string, b?: string) => (a && b ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 1000) : null);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
/** "ollama/qwen2.5-coder:1.5b" · "ollama_chat/…" → "qwen2.5-coder:1.5b" (같은 모델을 한 줄로) */
export const shortModel = (m: string) => m.replace(/^(ollama_chat|ollama)\//, '');

export async function computeStats(opts: { days?: number | null; mode?: string | null }): Promise<StatsResult> {
  const since = opts.days ? Date.now() - opts.days * 86400_000 : 0;
  const keep = (m: RunMeta) => !m.dryRun && !isActive(m.status) && m.status !== 'canceled'
    && Date.parse(m.createdAt) >= since && (!opts.mode || m.mode === opts.mode);
  const all = (await runs.listAll()).filter(keep);
  const local = all.filter((m) => !m.remote);

  const per = new Map<string, { s: ModelStat; passAt: number[]; secs: number[]; passSecs: number[] }>();
  const get = (model: string) => {
    let x = per.get(model);
    if (!x) {
      x = { s: { model, tried: 0, passed: 0, firstTry: 0, escalated: 0, attempts: 0, avgPassAt: null, avgModelSec: null, avgPassSec: null, byMode: {} }, passAt: [], secs: [], passSecs: [] };
      per.set(model, x);
    }
    return x;
  };
  let escalatedRuns = 0;
  const modes = new Set<string>();

  for (const m of local) {
    modes.add(m.mode);
    const events: HEvent[] = readEvents(path.join(RUNS_DIR, m.id));
    // 이 실행에서 모델마다: 검증 횟수·처음 통과한 회차·aider 시간·승격 여부
    const run = new Map<string, { verifies: number; passAt: number | null; sec: number; escalated: boolean }>();
    let prevTs: string | undefined;
    for (const e of events) {
      const model = typeof e.model === 'string' ? shortModel(e.model) : null;
      if (model && (e.ev === 'model' || e.ev === 'verify' || e.ev === 'aider' || e.ev === 'escalate') && !run.has(model)) {
        run.set(model, { verifies: 0, passAt: null, sec: 0, escalated: false });
      }
      const r = model ? run.get(model) : undefined;
      if (r && e.ev === 'aider' && !e.dry) r.sec += sec(prevTs, e.ts as string) ?? 0;
      if (r && e.ev === 'verify') {
        r.verifies++;
        if (e.passed && r.passAt === null) r.passAt = Number(e.iter) || r.verifies;
      }
      if (r && e.ev === 'escalate') r.escalated = true;
      if (e.ts) prevTs = e.ts as string;
    }
    if ([...run.values()].some((r) => r.escalated)) escalatedRuns++;
    for (const [model, r] of run) {
      if (!r.verifies && !r.sec) continue; // 사다리에 있었지만 실제로 안 돌린 모델(예: 앞 모델이 이미 통과)
      const x = get(model);
      x.s.tried++;
      x.s.attempts += r.verifies;
      x.secs.push(r.sec);
      const bm = (x.s.byMode[m.mode] ??= { tried: 0, passed: 0 });
      bm.tried++;
      if (r.passAt !== null && m.status === 'passed') {
        x.s.passed++;
        bm.passed++;
        x.passAt.push(r.passAt);
        x.passSecs.push(r.sec);
        if (r.passAt === 1) x.s.firstTry++;
      }
      if (r.escalated) x.s.escalated++;
    }
  }

  const models = [...per.values()].map(({ s, passAt, secs, passSecs }) => ({
    ...s, avgPassAt: avg(passAt), avgModelSec: avg(secs), avgPassSec: avg(passSecs),
  })).sort((a, b) => b.tried - a.tried || a.model.localeCompare(b.model));

  const durs = all.map((m) => sec(m.startedAt, m.endedAt)).filter((x): x is number => x !== null);
  const passedN = all.filter((m) => m.status === 'passed').length;
  return {
    days: opts.days ?? null, mode: opts.mode ?? null,
    totals: { runs: all.length, passed: passedN, failed: all.length - passedN, avgSec: avg(durs), escalatedRuns, local: local.length, remote: all.length - local.length },
    models, modes: [...modes].sort(),
  };
}

