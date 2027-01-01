'use client';

import GitSettings from '@/components/GitSettings';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import AppearanceSettings from '@/components/AppearanceSettings';
import DbSettingsForm from '@/components/DbSettingsForm';
import EnvCheck from '@/components/EnvCheck';
import IpAllowSettings from '@/components/IpAllowSettings';
import { useT } from '@/components/I18nProvider';
import type { EnvReport } from '@/lib/env';

/**
 * 환경설정
 *   상태 타일(누르면 해당 탭) → 탭: 화면·언어(#appearance) / 실행 환경(#env) / DB 저장(#db) / 접속 허용 IP(#access)
 *   12-26 알림(#notify) 탭 추가 — 긴 작업 완료 알림(Discord·Slack·웹훅·이메일)
 *   12-27 알림은 좌측 메뉴 "알림 설정"(/notify)으로 분리 — 예전 #notify 주소는 그 화면으로 넘김
 *   예전 /env 주소·다른 화면의 "환경 점검" 링크는 #env 로 들어와 실행 환경 탭이 열림
 */
type Tab = 'appearance' | 'env' | 'db' | 'access' | 'github';
const TABS: Tab[] = ['appearance', 'env', 'db', 'access', 'github']; // 12-27 GitHub(결과를 새 브랜치로 내보낼 저장소) · access = 접속 허용 IP

export default function SettingsPage() {
  const t = useT();
  const [env, setEnv] = useState<(EnvReport & { storage: 'db' | 'file' }) | null>(null);
  const [me, setMe] = useState<{ username: string; role: 'full' | 'normal' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<Tab>('appearance');

  const loadEnv = useCallback(async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/env', { cache: 'no-store' });
      setEnv(await r.json());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    loadEnv();
    fetch('/api/auth/me', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then(setMe).catch(() => {});
    const fromHash = () => {
      const h = window.location.hash.slice(1) as Tab;
      if ((h as string) === 'notify') { window.location.replace('/notify'); return; } // 12-27 알림은 별도 화면
      if (TABS.includes(h)) setTab(h);
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, [loadEnv]);

  const go = (next: Tab) => {
    setTab(next);
    history.replaceState(null, '', `#${next}`);
  };

  const ollama = env?.checks.find((c) => c.key === 'ollama');
  const aider = env?.checks.find((c) => c.key === 'aider');
  const fails = env?.checks.filter((c) => c.state === 'fail').length ?? 0;
  const warns = env?.checks.filter((c) => c.state === 'warn').length ?? 0;
  const items: { label: string; value: string; ok: boolean; title?: string; to?: Tab; href?: string }[] = env
    ? [
        { label: t('기록 저장'), value: env.storage === 'db' ? 'DB' : t('파일'), ok: env.storage === 'db', title: t('계정·실행 기록을 저장하는 곳'), to: 'db' },
        { label: 'Ollama', value: ollama?.state === 'ok' ? t('연결됨') : t('안 됨'), ok: ollama?.state === 'ok', title: ollama?.detail, to: 'env' },
        { label: t('받은 모델'), value: t('{n}개', { n: env.models.length }), ok: env.models.length > 0, to: 'env' },
        { label: 'aider', value: aider?.state === 'ok' ? t('있음') : t('없음'), ok: aider?.state === 'ok', title: aider?.detail, to: 'env' },
        { label: t('내 등급'), value: me ? (me.role === 'full' ? t('전체 관리자') : t('일반 관리자')) : '…', ok: true, title: me?.username, href: '/admins' },
      ]
    : [];

  const tabLabel: Record<Tab, string> = { appearance: t('화면·언어'), env: t('실행 환경'), db: t('DB 저장'), access: t('접속 허용 IP'), github: 'GitHub' };

  return (
    <div className="stack st">
      <div>
        <h1>{t('환경설정')}</h1>
        <p className="muted" style={{ margin: 0 }}>{t('화면·언어, 계정·실행 기록을 저장할 DB 접속 정보와 실행 환경 점검을 한곳에서 관리합니다.')}</p>
      </div>

      <div className="sys-status">
        {env === null
          ? <div className="sys-status-item"><span className="sys-status-label">{t('불러오는 중…')}</span></div>
          : items.map((it) => {
              const body = (
                <>
                  <span className="sys-status-label">{it.label}</span>
                  <span className="sys-status-value"><i aria-hidden>{it.ok ? '●' : '▲'}</i>{it.value}</span>
                </>
              );
              const cls = `sys-status-item ${it.ok ? 'ok' : 'warn'} clickable`;
              return it.href
                ? <Link key={it.label} href={it.href} className={cls} title={it.title}>{body}</Link>
                : <button key={it.label} type="button" className={cls} title={it.title} onClick={() => it.to && go(it.to)}>{body}</button>;
            })}
      </div>

      <nav className="st-tabs" role="tablist">
        {TABS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => go(k)}>
            {tabLabel[k]}
            {k === 'env' && env && (fails ? <span className="st-badge bad">{fails}</span> : warns ? <span className="st-badge warn">{warns}</span> : <span className="st-badge ok">✓</span>)}
            {k === 'db' && env && <span className={`st-badge ${env.storage === 'db' ? 'ok' : 'warn'}`}>{env.storage === 'db' ? 'DB' : t('파일')}</span>}
          </button>
        ))}
      </nav>

      <div role="tabpanel">
        {tab === 'appearance' && <AppearanceSettings />}
        {tab === 'env' && <EnvCheck rep={env} busy={busy} err={err} onReload={loadEnv} isFull={me?.role === 'full'} />}
        {tab === 'db' && <div className="st-narrow"><DbSettingsForm isFullAdmin={me?.role === 'full'} ready={me !== null} /></div>}
        {tab === 'access' && <div className="st-narrow"><IpAllowSettings isFullAdmin={me?.role === 'full'} ready={me !== null} /></div>}
        {tab === 'github' && <GitSettings isFullAdmin={me?.role === 'full'} ready={me !== null} />}
      </div>
    </div>
  );
}
