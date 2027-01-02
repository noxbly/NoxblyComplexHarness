'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useT } from '@/components/I18nProvider';

/** 로그인 뒤 돌아갈 주소 — 같은 사이트 안의 경로만(외부 주소로 보내지 않게) */
function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\') || raw.startsWith('/login')) return '/';
  return raw;
}

function LoginForm() {
  const t = useT();
  const params = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) return setError(t('아이디와 비밀번호를 입력하세요.'));
    setBusy(true);
    setError('');
    try {
      // 서버가 꺼져 있으면 fetch 가 TypeError("Load failed"·"Failed to fetch")로 실패 — 브라우저 원문 대신 안내
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      }).catch(() => { throw new Error(t('NCH 서버에 연결할 수 없습니다. NCH가 켜져 있는지 확인하세요.')); });
      const j = await r.json().catch(() => ({})); // 본문이 없는 오류 응답이면 아래 상태 코드 문구로
      if (!r.ok) throw new Error(j.error || t('로그인 실패 ({status})', { status: r.status }));
      // 기본 비밀번호 그대로면 먼저 비밀번호 변경(바꾸면 원래 가려던 곳으로)
      const next = safeNext(params.get('next'));
      window.location.href = j.mustChange ? `/change-password${next !== '/' ? `?${new URLSearchParams({ next })}` : ''}` : next;
    } catch (ex) {
      setError((ex as Error).message);
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <form className="card login-card" onSubmit={submit} noValidate>
      <h1>{t('로그인')}</h1>
      <p className="sub">{t('NCH(Noxbly Complex Harness) — 온프레미스 복합 하네스: 자동 검증형 AI 코드 생성·마이그레이션·디자인 도구')}</p>
      {params.get('expired') === '1' && !error && (
        <p className="notice" role="status">{t('로그인 시간이 끝났습니다. 다시 로그인하면 보던 화면으로 돌아갑니다.')}</p>
      )}
      <label htmlFor="username">{t('아이디')}</label>
      <input id="username" type="text" autoComplete="username" autoFocus value={username}
             placeholder={t('아이디 입력')} onChange={(e) => setUsername(e.target.value)} />
      <label htmlFor="password">{t('비밀번호')}</label>
      <input id="password" type="password" autoComplete="current-password" value={password}
             placeholder={t('비밀번호 입력')} onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="err" role="alert">{error}</p>}
      <button className="btn login-btn" type="submit" disabled={busy}>{busy ? t('확인 중…') : t('로그인')}</button>
      <p className="hint login-foot muted small">{t('운영자 아이디와 암호를 입력해주세요.')}</p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="login-wrap">
      <Suspense fallback={null}>
        <LoginForm />
      </Suspense>
    </div>
  );
}
