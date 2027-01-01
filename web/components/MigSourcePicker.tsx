'use client';

/** 마이그레이션 작업의 입력 고르기 (4단계) — 원본·변환한 결과·고친 결과·Linux 전환 결과 중 이미 만든 것만 고를 수 있음 */
import { useT } from './I18nProvider';
import { SOURCE_LABEL } from '@/lib/migration-types';
import type { MigrationMeta, MigrationSource } from '@/lib/migrations';

export function sourceReady(meta: MigrationMeta, s: MigrationSource) {
  return s === 'original' || (s === 'converted' ? meta.fix?.status === 'done' : s === 'spring' ? meta.spring?.status === 'done' : s === 'boot35' ? meta.boot35?.status === 'done' : s === 'boot4' ? meta.boot4?.status === 'done' : s === 'repaired' ? meta.repair?.status === 'done' && (meta.repair.changed ?? 0) > 0 : meta.linux?.status === 'done');
}

/** 기본값: 만들어 둔 것 가운데 가장 뒤 단계 */
export function latestSource(meta: MigrationMeta, allowed: MigrationSource[]): MigrationSource {
  return [...allowed].reverse().find((s) => sourceReady(meta, s)) ?? 'original';
}

export default function MigSourcePicker({ meta, allowed, value, onChange, disabled }: { meta: MigrationMeta; allowed: MigrationSource[]; value: MigrationSource; onChange: (s: MigrationSource) => void; disabled?: boolean }) {
  const t = useT();
  return (
    <div className="seg mg-src" role="radiogroup" aria-label={t('입력')}>
      {allowed.map((s) => {
        const ok = sourceReady(meta, s);
        return (
          <button key={s} type="button" role="radio" aria-checked={value === s} className={value === s ? 'on' : ''} disabled={disabled || !ok} title={ok ? undefined : t('앞 단계를 먼저 하세요')} onClick={() => onChange(s)}>
            {t(SOURCE_LABEL[s])}
          </button>
        );
      })}
    </div>
  );
}
