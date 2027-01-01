'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { THEME_KEY, type Theme, getStoredTheme, resolveTheme } from '@/lib/theme';

interface Ctx { theme: Theme; resolved: 'dark' | 'white'; setTheme: (t: Theme) => void; }
const ThemeContext = createContext<Ctx>({ theme: 'system', resolved: 'white', setTheme: () => {} });

/**
 * 테마 상태 — I18nProvider 와 같은 이유로 서버 렌더는
 * 기본값으로 시작하고 마운트 직후 localStorage 값으로 맞춘다. 첫 프레임 깜빡임은 layout.tsx 의
 * 인라인 스크립트(THEME_INIT)가 hydration 전에 <html data-theme> 을 먼저 붙여 막는다.
 */
export default function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>('system');
  const [prefersDark, setPrefersDark] = useState(false);

  useEffect(() => {
    setThemeState(getStoredTheme());
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setPrefersDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const resolved = useMemo(() => resolveTheme(theme, prefersDark), [theme, prefersDark]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolved);
  }, [resolved]);

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {
      // localStorage 차단 — 이번 접속에서만 적용
    }
  }, []);

  const value = useMemo(() => ({ theme, resolved, setTheme }), [theme, resolved, setTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Ctx {
  return useContext(ThemeContext);
}
