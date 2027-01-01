'use client';

import { useEffect, useState } from 'react';
import NotifySettings from '@/components/NotifySettings';
import { useT } from '@/components/I18nProvider';

/**
 * 알림 설정(2026-12-27) — 예전 환경설정의 "알림" 탭을 좌측 메뉴의 별도 화면으로 분리.
 * 긴 작업(실행·모델 비교·마이그레이션 단계)이 끝나면 Discord·Slack·웹훅·이메일로 알림. 보고 바꾸기는 전체 관리자만.
 * 예전 주소 /settings#notify 는 이 화면으로 넘어온다(app/settings/page.tsx).
 */
export default function NotifyPage() {
  const t = useT();
  const [me, setMe] = useState<{ username: string; role: 'full' | 'normal' } | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { setMe(j); setReady(true); })
      .catch(() => setReady(true));
  }, []);

  return (
    <div className="stack st">
      <div>
        <h1>{t('알림 설정')}</h1>
        <p className="muted" style={{ margin: 0 }}>{t('오래 걸리는 작업이 끝나면 Discord·Slack·웹훅·이메일로 알려 줍니다. 채널마다 "실패만"·"걸린 시간이 N초 이상일 때만"을 고를 수 있습니다.')}</p>
      </div>
      <NotifySettings isFullAdmin={me?.role === 'full'} ready={ready} />
    </div>
  );
}
