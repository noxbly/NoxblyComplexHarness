/**
 * 화면 테마(시스템 설정 따르기·다크·화이트).
 * localStorage 에 저장하고, 'system'이면 브라우저의 prefers-color-scheme 을 따른다.
 */

export type Theme = 'system' | 'dark' | 'white';

export const THEME_KEY = 'viz_theme';

export function getStoredTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === 'dark' || v === 'white' || v === 'system') return v;
  } catch {
    // localStorage 접근 불가 — 기본값(system)
  }
  return 'system';
}

/** 'system'이면 OS 선호(prefersDark)를 따르고, 아니면 고른 값 그대로 */
export function resolveTheme(theme: Theme, prefersDark: boolean): 'dark' | 'white' {
  return theme === 'system' ? (prefersDark ? 'dark' : 'white') : theme;
}

/** 화면을 그리기 전에 저장된 테마를 먼저 적용하는 인라인 스크립트(깜빡임 방지) — layout.tsx 의 <head> 에 넣음 */
export const THEME_INIT = `(function(){try{var v=localStorage.getItem('${THEME_KEY}');var dark=window.matchMedia('(prefers-color-scheme: dark)').matches;var r=(v==='dark'||v==='white')?v:(dark?'dark':'white');document.documentElement.setAttribute('data-theme',r);}catch(e){}})();`;
