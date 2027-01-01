/**
 * Ollama 메모리 관리 (12-25) — CPU 전용·RAM 16GB PC 에서 비전 7b 와 코딩 모델이 함께 올라가
 * llama-server 가 std::bad_alloc 으로 죽던 문제 대응. harness.py 의 같은 처리와 짝.
 *  - 지금 올라와 있는 모델 목록(/api/ps), 특정 모델 내리기(keep_alive: 0)
 *  - 메모리 부족 오류 문구 판별
 */
import { OLLAMA_URL } from './config';

/** 비전 모델을 추출 뒤 메모리에 남겨 둘 시간 — 곧 이어질 코딩 실행이 쓸 메모리를 남기려고 짧게 (기본 5분 → 1분) */
export const VISION_KEEP_ALIVE = '1m';

const norm = (m: string) => (m.includes(':') ? m : `${m}:latest`).toLowerCase();

export async function loadedModels(): Promise<string[]> {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/ps`, { signal: AbortSignal.timeout(5000) });
    const j = (await r.json()) as { models?: { name?: string; model?: string }[] };
    return (j.models ?? []).map((m) => m.name || m.model || '').filter(Boolean);
  } catch { return []; }
}

/** keep 에 든 모델 말고 올라와 있는 모델을 모두 내림. 실제로 내린 이름 목록을 돌려줌 (실패는 무시) */
export async function unloadOthers(keep: string): Promise<string[]> {
  const freed: string[] = [];
  for (const name of await loadedModels()) {
    if (norm(name) === norm(keep)) continue;
    try {
      const r = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: name, keep_alive: 0 }),
        signal: AbortSignal.timeout(15000),
      });
      if (r.ok) freed.push(name);
    } catch { /* 못 내려도 추출은 그대로 시도 */ }
  }
  return freed;
}

/** llama.cpp·Ollama 가 메모리를 못 잡았을 때 내는 문구들 */
export function isMemoryError(msg: string): boolean {
  return /bad_alloc|out of memory|failed to allocate|unable to allocate|insufficient memory|not enough memory|requires more system memory|cudaMalloc/i.test(msg);
}
