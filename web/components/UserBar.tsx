'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';

/** 상단 오른쪽 — 로그인한 아이디 + 로그아웃(로그인 화면에서는 숨김) */
export default function UserBar() {
  const t = useT();
  const path = usePathname();
  const [username, setUsername] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (path === '/login') return;
    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (!cancelled) setUsername(j?.username ?? null); })
      .catch(() => { if (!cancelled) setUsername(null); });
    return () => { cancelled = true; };
  }, [path]);

  if (path === '/login' || !username) return null;

  async function logout() {
    setBusy(true);
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    window.location.href = '/login';
  }

  return (
    <div className="user-menu">
      <span className="user-name" title={t('로그인한 계정')}>{username}</span>
      <button type="button" className="logout" onClick={logout} disabled={busy}>{t('로그아웃')}</button>
    </div>
  );
}
