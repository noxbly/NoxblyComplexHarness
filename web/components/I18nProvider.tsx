'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { FALLBACK_LANG, isLang, Lang, LANG_COOKIE, LANG_KEY, translate } from '@/lib/i18n';

interface Ctx { lang: Lang; setLang: (l: Lang) => void; }
const LangContext = createContext<Ctx>({ lang: FALLBACK_LANG, setLang: () => {} });

/** 고른 언어를 서버도 읽도록 1년짜리 쿠키로 남김 */
function saveCookie(l: Lang) {
  document.cookie = `${LANG_COOKIE}=${l}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/**
 * 2027-01-02 서버가 처음부터 그 언어로 그림(app/layout.tsx 가 쿠키·브라우저 언어로 initialLang 을 정해 넘김)
 * → 한국어가 한 번 보였다가 바뀌던 깜빡임이 없어짐.
 * chosen=false(아직 고른 적 없음)인데 예전 판이 localStorage 에만 남긴 선택이 있으면, 그 값으로 바꾸고 쿠키로 옮김(한 번만).
 */
export default function I18nProvider({ children, initialLang, chosen }: { children: React.ReactNode; initialLang: Lang; chosen: boolean }) {
  const [lang, setLangState] = useState<Lang>(initialLang);

  useEffect(() => {
    if (chosen) return;
    try {
      const old = localStorage.getItem(LANG_KEY);
      if (isLang(old)) {
        saveCookie(old);
        setLangState(old);
        document.documentElement.lang = old;
      }
    } catch {
      // localStorage 접근 불가 — 브라우저 언어 그대로
    }
  }, [chosen]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    document.documentElement.lang = l;
    saveCookie(l);
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      // localStorage 접근 불가 — 쿠키만으로 충분
    }
  }, []);

  return <LangContext.Provider value={{ lang, setLang }}>{children}</LangContext.Provider>;
}

export function useLang() {
  return useContext(LangContext);
}

export function useT() {
  const { lang } = useContext(LangContext);
  return useCallback((ko: string, vars?: Record<string, string | number>) => translate(ko, lang, vars), [lang]);
}
