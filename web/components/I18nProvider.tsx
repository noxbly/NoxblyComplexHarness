'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Lang, LANG_KEY, translate } from '@/lib/i18n';

interface Ctx { lang: Lang; setLang: (l: Lang) => void; }
const LangContext = createContext<Ctx>({ lang: 'ko', setLang: () => {} });

function getStoredLang(): Lang | null {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return v === 'ko' || v === 'en' || v === 'zh' || v === 'ja' ? v : null;
  } catch {
    return null;
  }
}

/** 서버는 항상 한국어로 그려서(hydration mismatch 방지), 마운트 뒤 localStorage 값으로 전환(한 프레임 깜빡임은 감수) */
export default function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>('ko');

  useEffect(() => {
    const stored = getStoredLang();
    if (stored) {
      setLangState(stored);
      document.documentElement.lang = stored;
    }
  }, []);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    document.documentElement.lang = l;
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      // localStorage 접근 불가 — 이번 화면에서만 적용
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
