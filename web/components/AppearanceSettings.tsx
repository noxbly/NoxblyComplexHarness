'use client';

import type { Lang } from '@/lib/i18n';
import type { Theme } from '@/lib/theme';
import { useLang, useT } from './I18nProvider';
import { useTheme } from './ThemeProvider';

/** 환경설정 "화면·언어" — 테마 카드는 미리보기 견본, 언어는 가로 카드 */
const THEMES: { value: Theme; icon: string; label: string; desc: string }[] = [
  { value: 'system', icon: '🖥', label: '시스템 설정 따르기', desc: '기기 설정을 따릅니다.' },
  { value: 'dark', icon: '🌙', label: '다크', desc: '어두운 배경.' },
  { value: 'white', icon: '☀️', label: '화이트', desc: '밝은 배경.' },
];

/** 언어 라벨·설명은 그 언어 자체로 고정 표기(LangSwitcher 와 같은 방식) — 지금 화면 언어로 번역하지 않음 */
const LANGS: { value: Lang; code: string; label: string; desc: string }[] = [
  { value: 'en', code: 'EN', label: 'English', desc: 'Show the screens in English.' },
  { value: 'ko', code: 'KO', label: '한국어', desc: '화면을 한국어로 보여줍니다.' },
  { value: 'zh', code: 'ZH', label: '简体中文', desc: '以简体中文显示界面。' },
  { value: 'ja', code: 'JA', label: '日本語', desc: '画面を日本語で表示します。' },
];

export default function AppearanceSettings() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const { lang, setLang } = useLang();

  return (
    <section className="card">
      <div className="st-row">
        <div className="st-row-head">
          <h2>{t('테마')}</h2>
          <p className="muted small">{t('바로 적용되며 이 브라우저에 저장됩니다.')}</p>
        </div>
        <div className="st-themes" role="radiogroup" aria-label={t('테마')}>
          {THEMES.map((o) => (
            <button key={o.value} type="button" className="sys-opt" role="radio" aria-checked={theme === o.value} onClick={() => setTheme(o.value)}>
              <span className={'sys-preview pv-' + o.value} aria-hidden><i /><i /><i /></span>
              <span className="sys-opt-label">{o.icon} {t(o.label)}</span>
              <span className="hint">{t(o.desc)}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="st-row">
        <div className="st-row-head">
          <h2>{t('언어')}</h2>
          <p className="muted small">{t('화면 문구의 언어입니다. 서버가 보내는 오류 문구는 한국어로 나옵니다.')}</p>
        </div>
        <div className="st-langs" role="radiogroup" aria-label={t('언어')}>
          {LANGS.map((o) => (
            <button key={o.value} type="button" className="sys-opt sys-opt-row" role="radio" aria-checked={lang === o.value} onClick={() => setLang(o.value)}>
              <span className="sys-lang-code" aria-hidden>{o.code}</span>
              <span>
                <span className="sys-opt-label">{o.label}</span>
                <span className="hint">{o.desc}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
