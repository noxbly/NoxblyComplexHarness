/**
 * Ollama 모델 받기 작업 (2026-12-25) — 서버 쪽에서 /api/pull 스트림을 읽으며 진행률을 기억·중계.
 * 한 번에 하나만. 브라우저를 닫아도 계속되고, 취소하면 요청을 끊어 Ollama 도 받기를 멈춤(받던 조각은 남아 다음에 이어 받음).
 */
import { EventEmitter } from 'events';
import { OLLAMA_URL } from './config';

export interface PullJob {
  model: string;
  by: string;
  startedAt: string;
  endedAt?: string;
  status: string; // Ollama 가 보내는 단계 문구 (pulling manifest, pulling <digest>, verifying …, success)
  total: number; // 지금 받는 조각의 전체 바이트
  completed: number;
  state: 'running' | 'done' | 'error' | 'canceled';
  error?: string;
}

class PullManager {
  job: PullJob | null = null;
  private ctrl: AbortController | null = null;
  emitter = new EventEmitter().setMaxListeners(50);

  start(model: string, by: string): PullJob | string {
    if (this.job?.state === 'running') return `이미 ${this.job.model} 을(를) 받는 중입니다.`;
    const job: PullJob = { model, by, startedAt: new Date().toISOString(), status: '시작', total: 0, completed: 0, state: 'running' };
    this.job = job;
    this.ctrl = new AbortController();
    this.emit();
    void this.run(job, this.ctrl.signal);
    return job;
  }

  cancel(): boolean {
    if (this.job?.state !== 'running' || !this.ctrl) return false;
    this.ctrl.abort();
    return true;
  }

  private emit() {
    this.emitter.emit('state', this.job);
  }

  private finish(job: PullJob, state: PullJob['state'], error?: string) {
    job.state = state;
    job.error = error;
    job.endedAt = new Date().toISOString();
    this.ctrl = null;
    this.emit();
  }

  private async run(job: PullJob, signal: AbortSignal) {
    try {
      const r = await fetch(`${OLLAMA_URL}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: job.model, name: job.model, stream: true }),
        signal,
      });
      if (!r.ok || !r.body) return this.finish(job, 'error', `Ollama 응답 ${r.status}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let last = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let m: { status?: string; total?: number; completed?: number; error?: string };
          try { m = JSON.parse(line); } catch { continue; }
          if (m.error) return this.finish(job, 'error', m.error);
          if (m.status) job.status = m.status;
          if (typeof m.total === 'number') job.total = m.total;
          job.completed = typeof m.completed === 'number' ? m.completed : m.total ? job.completed : 0;
          if (m.status === 'success') return this.finish(job, 'done');
          // 진행 이벤트는 0.5초에 한 번만 내보냄 (Ollama 는 아주 자주 보냄)
          const now = Date.now();
          if (now - last > 500) { last = now; this.emit(); }
        }
      }
      if (job.state === 'running') this.finish(job, job.status === 'success' ? 'done' : 'error', job.status === 'success' ? undefined : '받기가 중간에 끝났습니다.');
    } catch (e) {
      if (signal.aborted) this.finish(job, 'canceled');
      else this.finish(job, 'error', (e as Error).message);
    }
  }
}

// next dev 의 모듈 재로딩에도 하나만 유지 (메서드는 새 코드로 — runs.ts 와 같은 방식)
const g = globalThis as unknown as { __vizPull?: PullManager };
export const pulls: PullManager = (g.__vizPull ??= new PullManager());
if (Object.getPrototypeOf(pulls) !== PullManager.prototype) Object.setPrototypeOf(pulls, PullManager.prototype);
