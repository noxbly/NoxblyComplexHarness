'use client';

import { useEffect, useRef, useState } from 'react';
import { useLang, useT } from './I18nProvider';
import { LANGS } from '@/lib/i18n';

/**
 * 상단 바 언어 전환 — 새로고침 없이 즉시 전환.
 * 2027-01-01 상단 언어 선택 영역 개선: 4개 버튼을 한 줄로 늘어놓던 것을
 * "🌐 한국어 ▾" 드롭다운 — 상단 바 자리를 덜 씀.
 * 바깥 누르기·Esc 로 닫고, 메뉴 안에서는 ↑↓·Home·End 로 옮기고 Enter 로 고름. 언어 이름은 그 언어 자체로 고정(번역 안 함).
 */
export default function LangSwitcher() {
  const { lang, setLang } = useLang();
  const t = useT();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const cur = LANGS.find((l) => l.code === lang) ?? LANGS[0];

  useEffect(() => {
    if (!open) return;
    // 열리면 지금 언어에 초점
    const i = Math.max(0, LANGS.findIndex((l) => l.code === lang));
    items.current[i]?.focus();
    const onDown = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, lang]);

  const move = (e: React.KeyboardEvent) => {
    const n = LANGS.length;
    const at = items.current.findIndex((el) => el === document.activeElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (at + 1) % n;
    else if (e.key === 'ArrowUp') next = (at - 1 + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else if (e.key === 'Tab') { setOpen(false); return; }
    if (next >= 0) { e.preventDefault(); items.current[next]?.focus(); }
  };

  const pick = (code: typeof lang) => { setLang(code); setOpen(false); btn.current?.focus(); };

  return (
    <div className="lang-switch" ref={wrap}>
      <button ref={btn} type="button" className="lang-toggle" aria-haspopup="menu" aria-expanded={open}
              aria-label={`${t('언어')}: ${cur.label}`} onClick={() => setOpen((o) => !o)}
              onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }}>
        <span aria-hidden>🌐</span>
        <span lang={cur.code}>{cur.label}</span>
        <svg className="lang-chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <ul className="lang-menu" role="menu" aria-label={t('언어')} onKeyDown={move}>
          {LANGS.map((l, i) => (
            <li key={l.code} role="none">
              <button ref={(el) => { items.current[i] = el; }} type="button" role="menuitemradio" aria-checked={l.code === lang}
                      lang={l.code} onClick={() => pick(l.code)}>
                <span>{l.label}</span>
                {l.code === lang && <span className="lang-check" aria-hidden>✓</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
