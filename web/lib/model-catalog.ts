/**
 * 모델 받기 추천 목록 (2026-12-25) — 화면·서버 둘 다 씀(Node 전용 import 금지).
 * 크기는 ollama.com 기준 대략값(받기 전 디스크 확인·메모리 권장 판단용), 실제 크기는 받은 뒤 /api/tags 값.
 */
/**
 * license: 모델 파일에 붙은 라이선스(2027-01-02 확인 — 모델 파일 매니페스트·Hugging Face 라이선스 파일).
 * commercial: 회사 업무에 써도 되는지 — false 면 고를 때 경고, null 이면 받기 전에 직접 확인.
 */
export interface CatalogModel { name: string; gb: number; role: 'coder' | 'vision'; note: string; license: string; commercial: boolean | null; }

export const MODEL_CATALOG: CatalogModel[] = [
  { name: 'qwen2.5-coder:1.5b', gb: 1.0, role: 'coder', note: '가장 가벼움 — CPU 전용 PC 기본 1차 모델', license: 'Apache 2.0', commercial: true },
  { name: 'qwen2.5-coder:7b', gb: 4.7, role: 'coder', note: '더 정확 — 기본 2차 모델', license: 'Apache 2.0', commercial: true },
  { name: 'qwen2.5-coder:14b', gb: 9.0, role: 'coder', note: 'GPU 있는 PC 권장', license: 'Apache 2.0', commercial: true },
  { name: 'gemma4:12b', gb: 7.7, role: 'coder', note: '고치기 보조 모델 — 7b 가 실패했을 때 한 번 더(Mac 16GB, Windows·Linux 24GB 이상)', license: 'Gemma 약관 — 받기 전에 확인', commercial: null },
  { name: 'qwen2.5vl:7b', gb: 6.0, role: 'vision', note: '비전 모델 — 참고 이미지 실행에 필요', license: 'Apache 2.0', commercial: true },
  { name: 'qwen2.5-coder:3b', gb: 1.9, role: 'coder', note: '연구·평가용 — 회사 업무에는 쓸 수 없음(Qwen RESEARCH LICENSE)', license: 'Qwen Research(상업 사용 불가)', commercial: false },
];

/**
 * Ollama 모델 이름: 이름[:태그] 또는 네임스페이스/이름[:태그] — 주소(hf.co/… 등 점이 든 호스트)는 받지 않음.
 * 2027-01-01: 이름의 점을 막아 qwen2.5-coder:3b·qwen3.5:9b 를 받거나 지우지 못했음 → 점은 / 앞(네임스페이스)에서만 막음
 */
export const PULL_NAME_RE = /^([a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*(:[a-z0-9][a-z0-9._-]{0,63})?$/i;
/**
 * Ollama 클라우드 모델인지(태그가 cloud 또는 …-cloud) — 로컬 모델처럼 보이지만 질문·소스가 외부 서버로 나감(2027-01-01).
 * 이름을 바꿔 둔 것(ollama cp)은 이름으로 모르므로 서버에서는 lib/ollama-http.ts cloudError 를 씀. harness.py is_cloud_model 과 같은 규칙
 */
export const isCloudName = (model: string): boolean => /:([^:/]*-)?cloud$/i.test(model.trim());
export const CLOUD_BLOCKED = '클라우드 모델은 쓸 수 없습니다 — 질문과 소스가 외부 서버로 나갑니다. 이 PC에서 도는 모델을 고르세요.';
/** 실행에 쓰는 모델 이름(사다리 항목) — runs API 와 같은 규칙 */
export const LADDER_NAME_RE = /^[A-Za-z0-9_.:/\-]{1,120}$/;

/** 이 PC 메모리로 무리 없이 돌릴 수 있는지 — 모델 크기의 약 1.6배를 여유 기준으로 */
export function fitsMemory(gb: number, memTotalBytes: number): boolean {
  return gb * 1.6 * 1024 ** 3 <= memTotalBytes;
}
