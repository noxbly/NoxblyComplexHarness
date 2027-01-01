'use client';

/**
 * 디자인 프리셋 고르기 (2026-12-27 D4) — 유리·미니멀·빈티지·다크·파스텔·비즈니스.
 * 고르면 그 디자인 값(lib/design-presets.ts)이 참고 디자인처럼 모델에 들어가고, 명세 정리를 켜면 명세의 '## 디자인' 절도 따름.
 * 참고 디자인(이미지·사이트 주소)이 들어 있으면 그쪽이 먼저라 프리셋은 쓰지 않음(disabled 로 알림).
 */
import { DESIGN_PRESETS } from '@/lib/design-presets';
import { useT } from './I18nProvider';

export default function DesignPresetPicker({ value, onChange, disabled = false, name, hint }: {
  value: string; onChange: (id: string) => void; disabled?: boolean;
  /** 머리 안내 문구(디자인 메뉴는 그림 화풍용 안내 — 12-28 2단계) */
  hint?: string;
  /** 새 실행 폼에서는 hidden input 이름(designPreset) */
  name?: string;
}) {
  const t = useT();
  const cur = DESIGN_PRESETS.find((p) => p.id === value) ?? null;
  return (
    <div className={`dp${disabled ? ' off' : ''}`}>
      <div className="dp-head">
        <b>🎨 {t('디자인 프리셋')}</b>
        <span className="muted small">{hint ?? t('(선택) 고르면 색·글꼴·효과가 정해진 채로 만듭니다 — 명세 정리를 켜면 명세의 디자인 절도 따릅니다')}</span>
      </div>
      <div className="dp-list" role="radiogroup" aria-label={t('디자인 프리셋')}>
        <button type="button" role="radio" aria-checked={!value} className={`dp-chip${!value ? ' on' : ''}`} disabled={disabled} onClick={() => onChange('')}>{t('프리셋 안 씀')}</button>
        {DESIGN_PRESETS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={value === p.id} className={`dp-chip${value === p.id ? ' on' : ''}`} disabled={disabled}
                  title={t(p.desc)} onClick={() => onChange(value === p.id ? '' : p.id)}>
            <span className="dp-sw" aria-hidden>{p.swatches.map((c) => <i key={c} style={{ background: c }} />)}</span>
            {t(p.name)}
          </button>
        ))}
      </div>
      {disabled
        ? <p className="muted small" style={{ margin: 0 }}>{t('참고 디자인이 들어 있어 프리셋은 쓰지 않습니다 (참고 디자인이 먼저).')}</p>
        : cur && <p className="muted small" style={{ margin: 0 }}>{t(cur.desc)}</p>}
      {name && <input type="hidden" name={name} value={disabled ? '' : value} />}
    </div>
  );
}
