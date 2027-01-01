'use client';

import { useT } from './I18nProvider';

/** 상단 바 오른쪽 안내 문구 — layout.tsx 는 서버 컴포넌트라 번역 훅을 여기 따로 둠 */
export default function TopbarTagline() {
  const t = useT();
  // 2026-12-26 어두운 상단 바에서 흐리게 보여(사용자 요청) .muted 대신 로고 보라색 테두리 배지로
  return <span className="topbar-tagline">{t('온프레미스 복합 하네스 — 자동 검증형 AI 코드 생성·마이그레이션·디자인 도구')}</span>;
}
