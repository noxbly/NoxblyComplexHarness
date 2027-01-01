'use client';

import { useT } from './I18nProvider';
import type { MigrationMeta } from '@/lib/migrations';

/** 마이그레이션 진단 상태·결과 개수 표시 (목록·상세 공통) */
export default function MigStatus({ m }: { m: MigrationMeta }) {
  const t = useT();
  if (m.status === 'running') return <span className="tag mg-run">{t('진단 중…')}</span>;
  if (m.status !== 'done' || !m.summary) return <span className="tag mg-bad">{m.status === 'interrupted' ? t('중단됨') : t('실패')}</span>;
  const s = m.summary;
  return (
    <>
      <span className={`tag mg-sev-critical${s.critical ? '' : ' zero'}`} title={t('🚨 바로 고칠 것')}>🚨 {s.critical}</span>
      <span className={`tag mg-sev-warn${s.warn ? '' : ' zero'}`} title={t('⚠️ 확인 필요')}>⚠️ {s.warn}</span>
      <span className={`tag mg-sev-info${s.info ? '' : ' zero'}`} title={t('참고')}>{t('참고')} {s.info}</span>
    </>
  );
}
