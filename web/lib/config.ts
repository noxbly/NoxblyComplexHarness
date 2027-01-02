import path from 'path';

/** NCH 루트 (harness.py, verify.js 가 있는 곳). 기본: web 의 상위 폴더 */
export const VIZ_ROOT = process.env.VIZ_ROOT || path.resolve(process.cwd(), '..');
/** 데이터 폴더 — 설정 파일(.viz-*.json)·runs/·assist/·migrations/·tools/ 를 두는 곳.
 *  설치 파일은 프로그램 폴더와 따로(VIZ_DATA_DIR, 예: %LOCALAPPDATA%\NCH) 두어 새 판을 설치해도 데이터가 남게 함.
 *  지정하지 않으면 지금처럼 VIZ_ROOT(저장소에서 직접 실행) */
export const DATA_DIR = process.env.VIZ_DATA_DIR || VIZ_ROOT;
/** 실행 기록 폴더 — NCH/.gitignore 의 runs/ 로 git 제외 */
export const RUNS_DIR = process.env.HARNESS_RUNS_DIR || path.join(DATA_DIR, 'runs');
export const HARNESS = path.join(VIZ_ROOT, 'harness.py');
/** Windows 는 python, 그 외는 python3 */
export const PYTHON = process.env.HARNESS_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

/** harness.py 와 같은 기본값 (환경 점검용). 기본 모델 순서는 lib/env.ts 가 harness.py 에서 직접 읽음 */
export const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

export const LIMITS = {
  taskMax: 8000,
  imageMaxBytes: 10 * 1024 * 1024,
  maxIters: 10,
  listMax: 100,
};
