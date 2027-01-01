/**
 * NCH 판 번호 — web/package.json 의 version 한곳에서만 정한다(설치 파일·화면·패치노트 "새 판" 비교가 모두 이 값).
 * 판을 낼 때: web/package.json version 을 올리고 → node scripts/export-patch-notes.js 로 동봉 패치노트를 새로 만든다.
 */
import pkg from '../package.json';

export const APP_VERSION: string = pkg.version;

/** "1.10.2" 와 "1.9" 같은 판 번호 비교 — a 가 크면 양수. 숫자가 아닌 부분(1.4.0-beta 의 beta)은 0 으로 봄 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.\-+]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.\-+]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
