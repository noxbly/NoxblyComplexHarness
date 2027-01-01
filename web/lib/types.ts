export type RunStatus = 'queued' | 'running' | 'passed' | 'failed' | 'error' | 'canceled' | 'interrupted';
/** java: 2026-12-25 1단계 — 단일 .java 파일, javac 컴파일 + 제한 실행 */
export type RunMode = 'html' | 'viz' | 'java' | 'spa';
/** SPA 모드 프레임워크 (12-26) — 대상 파일은 프레임워크마다 고정 */
export type SpaFramework = 'react' | 'vue' | 'next';
export const SPA_TARGET: Record<SpaFramework, string> = { react: 'src/App.jsx', vue: 'src/App.vue', next: 'app/page.jsx' };
export const SPA_FRAMEWORKS: SpaFramework[] = ['react', 'vue', 'next'];
export const SPA_LABEL: Record<SpaFramework, string> = { react: 'React', vue: 'Vue.js', next: 'Next.js' };

export interface RunMeta {
  id: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  status: RunStatus;
  exitCode?: number | null;
  task: string;
  target: string;
  mode: RunMode;
  ladder: string[];
  maxIters: number;
  dryRun: boolean;
  editFormat?: 'whole' | 'diff' | 'udiff' | null;
  aiderTimeout?: number | null;
  /** 비전 모델 1회 호출 제한(초) — 참고 이미지가 있을 때만 의미 (2026-12-25) */
  visionTimeout?: number | null;
  /** aider 모델 요청 temperature (2026-12-25) — 없으면 aider 기본값(0) */
  temperature?: number | null;
  /** SPA 모드 프레임워크 (12-26) */
  spaFramework?: SpaFramework | null;
  /** SPA 3단계(12-26): 컴포넌트 파일 나누기 허용 */
  spaMulti?: boolean;
  /** 여러 페이지 사이트(12-26, html 모드) — index.html + 다른 .html·.css·.js */
  multiPage?: boolean;
  /** HTML 품질 검사를 끈 실행(12-26) — 기본은 켬 */
  noQuality?: boolean;
  /** 계획 단계(12-26): 사람이 확인한 명세 — runs/<id>/plan.txt */
  plan?: { chars: number } | null;
  /** 실행한 관리자 이메일 (12-26) — 그 전 기록은 없음 */
  createdBy?: string | null;
  /** java 모드 JUnit 테스트 (12-25 2단계) · spa 모드 동작 테스트 test/app.test.js (12-26) — runs/<id>/test/<클래스>Test.java, 모두 통과해야 성공. source: auto=모델이 만든 뒤 사람이 확인, manual=직접 작성 */
  javaTest?: { file: string; count: number; source: 'auto' | 'manual' } | null;
  /** 참고 디자인(2026-12-25) — 미리 뽑아 확인한 디자인 값(design.txt)을 이 실행에 적용. image 는 참고 이미지 사본 파일 이름 */
  /** 참고 디자인 — 'url'(2단계)이면 url·finalUrl·fetchedAt 이 있고 image 는 1280px 캡처, shotMobile 은 390px 캡처. 원 사이트 HTML 은 저장 안 함 */
  /** 12-27 D2: 결과에 넣을 이미지(work/assets/·assets/) — 이름·용도·크기 */
  assets?: { name: string; role: string; bytes: number; width?: number; height?: number }[];
  /** 12-27 D4: type 'preset' 이면 디자인 프리셋(preset = 프리셋 id) */
  designRef?: { type: 'image' | 'url' | 'preset'; preset?: string; image: string | null; jobId: string | null; chars: number; url?: string; finalUrl?: string; fetchedAt?: string; shotMobile?: string | null } | null;
  source?: string | null;
  image?: string | null;
  /** 시작 파일 사본 (runs/<id>/initial.<ext>) — 비교·다시 실행용 */
  initial?: string | null;
  /** 다시 실행한 경우 원래 실행 ID */
  rerunOf?: string | null;
  /** 이어서 수정(2026-12-25): 이 실행의 시작 파일이 된 이전 단계 실행 ID — 있으면 하네스를 --edit 로 돌림 */
  continueOf?: string | null;
  /** 12-27 E4: 이어서 수정 '전체 분위기 바꾸기' — 디자인·내용을 새로 써도 됨(하네스 --redesign), 명세도 씀 */
  redesign?: boolean;
  /** 이어서 수정 차수 (원본 생성 = 0, 첫 수정 = 1 …) */
  editRound?: number | null;
  /** 모델 비교 실행에 속한 경우 그 ID */
  batchId?: string | null;
  /** 이 PC의 runs/ 에 없고 DB(viz_runs)에만 있는 기록 — 다른 기기에서 실행한 것. 로그·스크린샷 없음, 취소·삭제·같은 조건 재실행 불가 */
  remote?: boolean;
}

/** harness.py --json 이 내보내는 이벤트 (+ 웹이 감싼 raw/stderr 줄) */
export interface HEvent {
  ev: string;
  ts?: string;
  msg?: string;
  [k: string]: unknown;
}

export interface RunFile {
  name: string;
  size: number;
  mtime: number;
}

export const STATUS_LABEL: Record<RunStatus, string> = {
  queued: '대기',
  running: '실행 중',
  passed: '성공',
  failed: '실패',
  error: '오류',
  canceled: '취소됨',
  interrupted: '중단됨',
};

export const isActive = (s: RunStatus) => s === 'queued' || s === 'running';

/** 실행 종류 표시 (12-26) — 웹 페이지·시각화·SPA(프레임워크)·Java */
export function kindLabel(m: { mode: RunMode; spaFramework?: SpaFramework | null }): string {
  if (m.mode === 'spa') return `SPA · ${SPA_LABEL[m.spaFramework ?? 'react']}`;
  return m.mode === 'java' ? 'Java' : m.mode === 'viz' ? '시각화' : '웹 페이지';
}
/** 결과 다운로드 주소 (12-26) — file 이 iter-<사다리>-<시도>.<ext> 면 그 시도 */
export const downloadUrl = (id: string, file?: string | null) => `/api/runs/${id}/download${file ? `?file=${encodeURIComponent(file)}` : ''}`;
