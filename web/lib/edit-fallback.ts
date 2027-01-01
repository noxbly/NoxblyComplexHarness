/**
 * 고치기 보조 모델 (2027-01-01 사용자 요청) — 첫 모델이 실패했을 때만 처음부터 한 번 더(assist-edit.py --fallback-model).
 * 비교(M2 Pro 16GB, 수정 과제 6개 × 2번): qwen2.5-coder:7b 6/12, gemma4:12b 10/12. 가끔 몇 분씩 헛돌아 시간 제한을 둠.
 * 쓰는 조건: 설치돼 있고 메모리가 넉넉함(Mac 16GB, Windows·Linux 24GB 이상 — 번역 9b 와 같은 기준).
 */
import { OLLAMA_URL } from './config';
import { roomForAccurate } from './memory';
import { cloudError } from './ollama-http';

export const EDIT_FALLBACK_MODEL = 'gemma4:12b';
export const EDIT_FALLBACK_SECONDS = 300;

/** 이 PC에서 쓸 수 있으면 보조 모델 이름, 아니면 null. main = 고른 모델(같으면 다시 할 이유가 없음) */
export async function editFallback(main?: string): Promise<string | null> {
  if (main === EDIT_FALLBACK_MODEL || !roomForAccurate()) return null;
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    const names = ((await r.json()) as { models?: { name?: string }[] }).models?.map((m) => m.name) ?? [];
    return names.includes(EDIT_FALLBACK_MODEL) && !(await cloudError(EDIT_FALLBACK_MODEL)) ? EDIT_FALLBACK_MODEL : null;
  } catch {
    return null;
  }
}
