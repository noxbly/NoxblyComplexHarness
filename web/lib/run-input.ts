/**
 * 실행·모델 비교 양식 공통 검사 (2026-12-25) — 모드별 대상 파일 이름, temperature.
 * java 모드(1단계)는 단일 파일이라 폴더 없이 "클래스이름.java" 만 받음 (public class 이름 = 파일 이름).
 */
import { checkSpaTestCode, checkTestCode } from './test-jobs';
import { SPA_FRAMEWORKS, SPA_TARGET, type RunMode, type SpaFramework } from './types';

export const MODES: RunMode[] = ['html', 'viz', 'java', 'spa'];
const HTML_TARGET_RE = /^(?!.*\.\.)(?![\\/])[A-Za-z0-9_\-./]{1,120}\.(html|htm)$/;
const JAVA_TARGET_RE = /^[A-Za-z_][A-Za-z0-9_]{0,60}\.java$/;

/** 모드·대상 파일·시작 파일 조합 검사. 문제 없으면 null */
export function checkModeTarget(mode: string, target: string, source: string | null, spa: SpaFramework | null = null): string | null {
  if (!MODES.includes(mode as RunMode)) return '모드는 html·viz·java·spa 중 하나입니다.';
  if (mode === 'spa') {
    if (!spa) return 'SPA 프레임워크(react·vue·next)를 고르세요.';
    if (target !== SPA_TARGET[spa]) return `SPA(${spa}) 의 대상 파일은 ${SPA_TARGET[spa]} 입니다.`;
    if (source) return 'SPA 모드는 시작 파일을 고를 수 없습니다 (템플릿에서 시작).';
    return null;
  }
  if (mode === 'java') {
    if (!JAVA_TARGET_RE.test(target)) return 'java 모드의 대상 파일은 폴더 없이 클래스 이름.java 여야 합니다 (예: Main.java — 영문으로 시작, 영문·숫자·_ 만).';
    if (source && !source.endsWith('.java')) return 'java 모드에서는 .java 시작 파일만 쓸 수 있습니다.';
  } else {
    if (!HTML_TARGET_RE.test(target)) return '대상 파일은 영문·숫자·_-./ 로 된 .html 경로여야 합니다 (.. 금지).';
    if (source && source.endsWith('.java')) return '.java 시작 파일은 java 모드에서만 쓸 수 있습니다.';
  }
  return null;
}

/** SPA 프레임워크 값 — spa 모드가 아니면 null, 잘못된 값이면 'bad' */
export function parseSpaFramework(mode: string, v: string): SpaFramework | null | 'bad' {
  if (mode !== 'spa') return null;
  return SPA_FRAMEWORKS.includes(v as SpaFramework) ? (v as SpaFramework) : 'bad';
}

/** java 모드 JUnit 테스트 입력 (12-25 2단계): useTest=on 이면 javaTest 코드 필수. 돌려줌: 테스트·null·오류 문자열 */
export function parseJavaTest(mode: string, target: string, get: (k: string) => string): { code: string; source: 'auto' | 'manual' } | null | string {
  // java: JUnit, spa: Playwright 동작 테스트 (12-26 SPA 2단계) — 필드 이름은 javaTest 그대로
  // 웹 페이지·시각화도 같은 동작 테스트 (12-26)
  if (!['java', 'spa', 'html', 'viz'].includes(mode) || get('useTest') !== 'on') return null;
  const code = get('javaTest');
  if (!code.trim()) return mode !== 'java'
    ? '동작 테스트를 만들거나 직접 써 넣으세요 (테스트 없이 하려면 "동작 테스트로 확인" 체크를 끄세요).'
    : 'JUnit 테스트를 만들거나 직접 써 넣으세요 (테스트 없이 하려면 "JUnit 테스트로 확인" 체크를 끄세요).';
  const err = mode !== 'java' ? checkSpaTestCode(code) : checkTestCode(code, target);
  if (err) return err;
  return { code: code.replace(/\r\n/g, '\n'), source: get('javaTestSource') === 'auto' ? 'auto' : 'manual' };
}

/** '' → null(aider 기본값 0), 0~2 숫자 → 소수 둘째 자리까지, 그 밖 → 'bad' */
export function parseTemperature(v: string): number | null | 'bad' {
  const s = v.trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 2) return 'bad';
  return Math.round(n * 100) / 100;
}

/** 모델 비교: "0, 0.4, 0.8" — 값 1개면 모든 반복에, 여러 개면 반복 수와 같아야 함 */
export function parseTemperatures(v: string, repeats: number): (number | null)[] | string {
  const parts = v.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length === 0) return Array(repeats).fill(null);
  const vals = parts.map(parseTemperature);
  if (vals.some((x) => x === 'bad' || x === null)) return 'temperature 는 0~2 사이 숫자여야 합니다.';
  if (vals.length === 1) return Array(repeats).fill(vals[0]);
  if (vals.length !== repeats) return `반복마다 temperature 를 다르게 하려면 반복 수(${repeats})만큼 쉼표로 적으세요 (지금 ${vals.length}개).`;
  return vals as number[];
}
