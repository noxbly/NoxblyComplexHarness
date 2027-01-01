'use client';

/**
 * 마이그레이션 화면은 전체 관리자만(2026-12-28 사용자 요청) — 목록·상세(/migrate, /migrate/<id>) 둘 다 이 틀을 거침.
 * 왼쪽 메뉴에서도 숨기고(Sidebar fullOnly), API 도 막음(lib/migration-access.ts·app/api/migrations/route.ts).
 * 화면 막기는 주소를 직접 친 경우의 안내용이고, 실제 차단은 API 쪽.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useT } from '@/components/I18nProvider';

export default function MigrateLayout({ children }: { children: React.ReactNode }) {
  const t = useT();
  const [role, setRole] = useState<'full' | 'normal' | null>(null);
  useEffect(() => {
    fetch('/api/auth/me', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))
      .then((j) => setRole(j?.role === 'full' ? 'full' : 'normal')).catch(() => setRole('normal'));
  }, []);
  if (role === null) return <div className="card muted small">{t('불러오는 중…')}</div>;
  if (role !== 'full') {
    return (
      <div className="card">
        <h2 style={{ margin: 0 }}>🔒 {t('마이그레이션')}</h2>
        <p className="muted small" style={{ margin: '6px 0 0' }}>{t('마이그레이션은 전체 관리자만 쓸 수 있습니다.')} <Link href="/">{t('프롬프트로 돌아가기')}</Link></p>
      </div>
    );
  }
  return <>{children}</>;
}
