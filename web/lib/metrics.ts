/** 실행 1건의 지표 (서버 전용): events.jsonl 과 aider 로그에서 계산 */
import fs from 'fs';
import path from 'path';
import { RUNS_DIR } from './config';
import type { HEvent, RunMeta } from './types';

export interface RunMetrics {
  /** 검증을 몇 번 했는지 */
  verifies: number;
  /** 몇 번째 검증에서 통과했는지 (실패면 null) */
  passedAt: number | null;
  /** 실행 시작~끝 (초) */
  durationSec: number | null;
  /** aider 호출에 쓴 시간 합 (초, 이벤트 시각 기준 근사) */
  aiderSec: number;
  aiderCalls: number;
  aiderTimeouts: number;
  tokensSent: number;
  tokensRecv: number;
  /** 대상 외 파일 생성 횟수 */
  strays: number;
  /** 마지막 검증의 첫 오류 줄 (실패 이유 요약) */
  lastError: string | null;
}

const sec = (a?: string, b?: string) => (a && b ? Math.max(0, (new Date(b).getTime() - new Date(a).getTime()) / 1000) : null);

/** "1.2k" → 1200 */
const num = (v: string, k: string) => Math.round(parseFloat(v) * (k ? 1000 : 1));

export function readEvents(dir: string): HEvent[] {
  try {
    return fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

export function runMetrics(meta: RunMeta): RunMetrics {
  const dir = path.join(RUNS_DIR, meta.id);
  const events = readEvents(dir);
  const m: RunMetrics = {
    verifies: 0, passedAt: null, durationSec: sec(meta.startedAt, meta.endedAt),
    aiderSec: 0, aiderCalls: 0, aiderTimeouts: 0, tokensSent: 0, tokensRecv: 0, strays: 0, lastError: null,
  };
  let prevTs: string | undefined;
  let lastOut = '';
  for (const e of events) {
    if (e.ev === 'aider' && !e.dry) {
      m.aiderCalls++;
      if (e.timeout) m.aiderTimeouts++;
      // aider 이벤트는 호출이 끝날 때 남음 → 직전 이벤트 시각부터를 호출 시간으로 봄
      m.aiderSec += sec(prevTs, e.ts as string) ?? 0;
      const log = typeof e.log === 'string' ? path.join(dir, e.log) : null;
      if (log && fs.existsSync(log)) {
        for (const t of fs.readFileSync(log, 'utf8').matchAll(/Tokens:\s*([\d.]+)(k?)\s*sent,\s*([\d.]+)(k?)\s*received/g)) {
          m.tokensSent += num(t[1], t[2]);
          m.tokensRecv += num(t[3], t[4]);
        }
      }
    }
    if (e.ev === 'verify') {
      m.verifies++;
      if (e.passed && m.passedAt === null) m.passedAt = Number(e.iter);
      lastOut = String(e.output ?? '');
    }
    if (e.ev === 'stray') m.strays++;
    if (e.ts) prevTs = e.ts as string;
  }
  if (meta.status !== 'passed') {
    const line = lastOut.split('\n').map((l) => l.trim()).find((l) => l.startsWith('- ') || l.startsWith('Error:'));
    m.lastError = line ? line.replace(/^- /, '').slice(0, 200) : meta.status === 'error' ? '하네스 오류' : null;
  }
  return m;
}
