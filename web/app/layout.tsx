import type { Metadata } from 'next';
import Link from 'next/link';
import I18nProvider from '@/components/I18nProvider';
import LangSwitcher from '@/components/LangSwitcher';
import SessionGuard from '@/components/SessionGuard';
import Sidebar from '@/components/Sidebar';
import ThemeProvider from '@/components/ThemeProvider';
import TopbarTagline from '@/components/TopbarTagline';
import UserBar from '@/components/UserBar';
import { THEME_INIT } from '@/lib/theme';
import { APP_VERSION } from '@/lib/version';
import './globals.css';

export const metadata: Metadata = {
  title: 'NCH — Noxbly Complex Harness',
  description: '온프레미스 복합 하네스 — 자동 검증형 AI 코드 생성·마이그레이션·디자인 도구 · harness.py 생성 → 검증 → 수정 → 승격 흐름을 웹에서 실행하고 지켜봄',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // data-theme 은 THEME_INIT 가 hydration 전에 붙이므로 서버 HTML 과 달라도 경고를 내지 않게 함
    <html lang="ko" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body>
        <ThemeProvider>
        <I18nProvider>
          <SessionGuard />
          <header className="topbar">
            <Link href="/" className="brand">
              {/* 2026-12-26 로고 점 → 이미지(사용자 요청, 원본 docs/images/2026-12-26-nch-logo-original.png) — 파비콘은 app/favicon.ico·icon.png·apple-icon.png */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="brand-logo" src="/nch-logo.png" width={24} height={24} alt="" aria-hidden /> NCH
            </Link>
            <span className="muted small">Noxbly Complex Harness</span>
            <span className="grow" />
            <TopbarTagline />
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
