'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';

/** 좌측 메뉴 — 접기/펼치기만 간단히(localStorage 기억).
 * 로그인 화면(/login)에서는 로그인 전이라 숨긴다(UserBar 와 같은 기준).
 * 2026-12-27 좁은 화면(NARROW 이하)에서는 자동으로 접힌다 — 왼쪽 아래 ☰ 를 누르면 본문 위에
 * 서랍처럼 열리고, 바깥(어두운 부분)·Esc·메뉴 이동으로 닫힌다. 좁은 화면에서 열고 닫은 것은 저장하지 않는다.
 * 첫 그림에서 메뉴가 잠깐 보였다 사라지지 않게 CSS(@media)로도 좁은 화면에선 숨긴다(globals.css .side-nav). */
// 묶음: 작업(만들기·바꾸기) · 모델(비교·통계) · 환경설정(알림·계정·패치노트·시스템)
// 묶음 이름과 겹치지 않게 예전 "환경설정" 메뉴 이름은 "시스템 설정"으로(주소 /settings 는 그대로)
const NAV_GROUPS = [
  {
    title: '작업',
    items: [
      { href: '/', icon: '▶', label: '프롬프트' },
      { href: '/design', icon: '🎨', label: '디자인' }, // 2026-12-28 이미지 생성(SD-Turbo·Z-Image Turbo)
      { href: '/assist', icon: '🧩', label: '코드 어시스턴트', fullOnly: true }, // 2026-12-31 ① 묻기 — 고객 소스라 마이그레이션처럼 전체 관리자만
      { href: '/migrate', icon: '🔄', label: '마이그레이션', fullOnly: true }, // 2026-12-28 전체 관리자만(사용자 요청)
    ],
  },
  {
    title: '모델',
    items: [
      { href: '/bench', icon: '📊', label: '모델 비교' },
      { href: '/stats', icon: '📈', label: '모델 통계' }, // 2026-12-27 모델별 성공률·시간 누적
    ],
  },
  {
    title: '환경설정',
    items: [
      { href: '/notify', icon: '🔔', label: '알림 설정' }, // 2026-12-27 환경설정의 알림 탭에서 분리
      { href: '/admins', icon: '👤', label: '계정 관리' },
      { href: '/patches', icon: '📋', label: '패치노트' },
      { href: '/settings', icon: '⚙️', label: '시스템 설정' },
    ],
  },
] as const;

const HIDDEN_KEY = 'viz_side_hidden';
const NARROW = '(max-width: 900px)'; // globals.css 의 @media 와 같은 값

export default function Sidebar() {
  const t = useT();
  const pathname = usePathname();
  const [hidden, setHidden] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [drawer, setDrawer] = useState(false); // 좁은 화면에서 서랍이 열렸는지
  // 2026-12-28 전체 관리자 전용 메뉴(마이그레이션) — 등급을 알기 전에는 숨김(깜빡임 없이). 로그인 화면을 벗어날 때 다시 읽음
  const [full, setFull] = useState(false);
  // 로그인·첫 로그인 비밀번호 변경 화면에서는 메뉴를 숨김
  const onLogin = pathname === '/login' || pathname === '/change-password';
  useEffect(() => {
    if (onLogin) { setFull(false); return; }
    let alive = true;
    fetch('/api/auth/me', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (alive) setFull(j?.role === 'full'); }).catch(() => {});
    return () => { alive = false; };
  }, [onLogin]);

  useEffect(() => {
    try {
      if (localStorage.getItem(HIDDEN_KEY) === '1') setHidden(true);
    } catch {
      // localStorage 접근 불가 — 펼친 채로
    }
  }, []);

  // 2026-12-27 좁은 화면 감지 — 창 크기가 바뀌면 따라간다
  useEffect(() => {
    const mq = window.matchMedia(NARROW);
    const on = () => { setNarrow(mq.matches); if (!mq.matches) setDrawer(false); };
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  // 메뉴로 이동하면 서랍을 닫는다
  useEffect(() => { setDrawer(false); }, [pathname]);

  // 서랍이 열려 있으면 Esc 로 닫고, 뒤 본문은 스크롤되지 않게
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [drawer]);

  if (onLogin) return null;

  function toggle(next: boolean) {
    setHidden(next);
    try {
      if (next) localStorage.setItem(HIDDEN_KEY, '1');
      else localStorage.removeItem(HIDDEN_KEY);
    } catch {
      // 저장 불가 — 이번 화면에서만 적용
    }
  }

  const menu = (
    <nav className="side-menu">
      {NAV_GROUPS.map((g) => (
        <div key={g.title} className="side-group" role="group" aria-labelledby={`side-g-${g.title}`}>
          <div className="side-group-title" id={`side-g-${g.title}`}>{t(g.title)}</div>
          {g.items.filter((item) => !('fullOnly' in item && item.fullOnly) || full).map((item) => {
            const active = item.href === '/' ? pathname === '/' || pathname.startsWith('/runs/') : pathname.startsWith(item.href);
            return (
              <Link key={item.href} href={item.href} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined}>
                <span className="side-menu-icon" aria-hidden>{item.icon}</span>
                <span>{t(item.label)}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );

  // 2026-12-27 좁은 화면 — 자동으로 접고, 열면 서랍
  if (narrow) {
    if (!drawer) {
      return (
        <button type="button" className="side-show side-fab" aria-label={t('메뉴 펼치기')} title={t('메뉴 펼치기')}
                aria-expanded={false} onClick={() => setDrawer(true)}>
          <span aria-hidden>☰</span>
        </button>
      );
    }
    return (
      <>
        <div className="side-backdrop" onClick={() => setDrawer(false)} aria-hidden />
        <aside className="side-nav side-drawer" aria-label={t('메뉴')}>
          <button type="button" className="side-hide" aria-label={t('메뉴 접기')} title={t('메뉴 접기')} onClick={() => setDrawer(false)}>
            «
          </button>
          {menu}
        </aside>
      </>
    );
  }

  if (hidden) {
    return (
      <button type="button" className="side-show" aria-label={t('메뉴 펼치기')} title={t('메뉴 펼치기')} onClick={() => toggle(false)}>
        »
      </button>
    );
  }

  return (
    <aside className="side-nav">
      <button type="button" className="side-hide" aria-label={t('메뉴 접기')} title={t('메뉴 접기')} onClick={() => toggle(true)}>
        «
      </button>
      {menu}
    </aside>
  );
}
