import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import Link from 'next/link';
import I18nProvider from '@/components/I18nProvider';
import LangSwitcher from '@/components/LangSwitcher';
import SessionGuard from '@/components/SessionGuard';
import Sidebar from '@/components/Sidebar';
import ThemeProvider from '@/components/ThemeProvider';
import UserBar from '@/components/UserBar';
import { isLang, LANG_COOKIE, pickLang, translate } from '@/lib/i18n';
import { THEME_INIT } from '@/lib/theme';
import { APP_VERSION } from '@/lib/version';
import './globals.css';

/**
 * 처음 그릴 언어 — 사용자가 고른 언어(쿠키) → 브라우저 언어(Accept-Language) → 영어 (2027-01-02)
 * 쿠키·헤더를 읽으므로 모든 화면이 요청마다 서버에서 그려짐(로컬 앱이라 속도 차이 거의 없음).
 */
function requestLang() {
  const chosen = cookies().get(LANG_COOKIE)?.value;
  return { lang: pickLang(chosen, headers().get('accept-language')), chosen: isLang(chosen) };
}

export function generateMetadata(): Metadata {
  const { lang } = requestLang();
  return {
    title: 'NCH — Noxbly Complex Harness',
    description: translate('온프레미스 복합 하네스 — 자동 검증형 AI 코드 생성·마이그레이션·디자인 도구', lang),
    robots: { index: false, follow: false },
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const { lang, chosen } = requestLang();
  return (
    // data-theme 은 THEME_INIT 가 hydration 전에 붙이므로 서버 HTML 과 달라도 경고를 내지 않게 함
    <html lang={lang} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body>
        <ThemeProvider>
        <I18nProvider initialLang={lang} chosen={chosen}>
          <SessionGuard />
          <header className="topbar">
            <Link href="/" className="brand">
              {/* 2026-12-26 로고 점 → 이미지(사용자 요청, 원본 docs/images/2026-12-26-nch-logo-original.png) — 파비콘은 app/favicon.ico·icon.png·apple-icon.png */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="brand-logo" src="/nch-logo.png" width={24} height={24} alt="" aria-hidden /> NCH
            </Link>
            <span className="muted small">Noxbly Complex Harness</span>
            <span className="grow" />
            {/* 2027-01-02 상단 바 소개 문구 배지 삭제(사용자 요청) — 같은 소개가 로그인 카드·페이지 설명(meta)에 있음 */}
            <LangSwitcher />
            <UserBar />
          </header>
          <div className="app-shell">
            <Sidebar />
            <main className="main">{children}</main>
          </div>
          <footer className="app-footer">© 2026 NOXBLY. All rights reserved. · v{APP_VERSION}</footer>
        </I18nProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
