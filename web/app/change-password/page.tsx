'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useT } from '@/components/I18nProvider';

const MIN = 12;

/** 바꾼 뒤 돌아갈 주소 — 같은 사이트 안의 경로만 */
function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\') || raw.startsWith('/login') || raw.startsWith('/change-password')) return '/';
  return raw;
}

/**
 * 첫 로그인 비밀번호 변경 — 기본 계정(root / root1234!)으로 로그인하면 middleware 가 이 화면으로만 보낸다.
 * 바꾸기 전에는 다른 메뉴·API 가 막혀 있고, 이 PC(127.0.0.1)에서만 열린다.
 */
function ChangeForm() {
  const t = useT();
  const params = useSearchParams();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < MIN) return setError(t('비밀번호는 {n}자 이상이어야 합니다.', { n: MIN }));
    if (password !== confirm) return setError(t('비밀번호 확인이 일치하지 않습니다.'));
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, passwordConfirm: confirm }),
      }).catch(() => { throw new Error(t('NCH 서버에 연결할 수 없습니다. NCH가 켜져 있는지 확인하세요.')); }); // 서버가 꺼져 있을 때 브라우저 원문 대신 안내
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || t('바꾸지 못했습니다 ({status})', { status: r.status }));
      window.location.href = safeNext(params.get('next'));
    } catch (ex) {
      setError((ex as Error).message);
      setBusy(false);
    }
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    window.location.href = '/login';
  }

  return (
    <form className="card login-card" onSubmit={submit} noValidate>
      <h1>{t('비밀번호 바꾸기')}</h1>
      <p className="notice" role="status">{t('기본 비밀번호로 로그인했습니다. 계속하려면 새 비밀번호를 정하세요. 바꾸기 전에는 다른 메뉴를 쓸 수 없고, 이 PC에서만 접속할 수 있습니다.')}</p>
      <label htmlFor="pw">{t('새 비밀번호 ({n}자 이상)', { n: MIN })}</label>
      <input id="pw" type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
      <label htmlFor="pw2">{t('새 비밀번호 확인')}</label>
      <input id="pw2" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      {error && <p className="err" role="alert">{error}</p>}
      <button className="btn login-btn" type="submit" disabled={busy}>{busy ? t('바꾸는 중…') : t('바꾸고 계속하기')}</button>
      <p className="hint login-foot muted small">
        <button type="button" className="linklike" onClick={logout}>{t('로그아웃')}</button>
      </p>
    </form>
  );
}

export default function ChangePasswordPage() {
  return (
    <div className="login-wrap">
      <Suspense fallback={null}>
        <ChangeForm />
      </Suspense>
    </div>
  );
}
