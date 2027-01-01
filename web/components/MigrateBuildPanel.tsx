'use client';

/**
 * 마이그레이션 빌드 확인 방식 (2026-12-26, 마이그레이션 2단계) — 올린 프로젝트를 JDK 21 로 빌드하면 프로젝트 코드
 * (Maven 플러그인·Lombok 같은 주석 처리기·테스트)가 실행된다. 판단은 migrate-build.py --status, 바꾸기는 전체 관리자만.
 */
import { useCallback, useEffect, useState } from 'react';
import { useT } from './I18nProvider';
import type { MigrateBuildStatus } from '@/lib/migrate-build-status';

export const MIGRATE_BUILD_MODES: { v: string; label: string; desc: string }[] = [
  { v: 'auto', label: '자동 (권장)', desc: '컨테이너(Docker·Podman)가 있으면 컨테이너에서 빌드, 없으면 빌드 확인을 하지 않음' },
  { v: 'container', label: '컨테이너만', desc: '컨테이너에서만 — 의존성 받기만 네트워크를 쓰고, 빌드·테스트는 네트워크 없이(메모리 2GB·CPU 2·권한 제거)' },
  { v: 'local', label: '이 PC 에서 빌드 (신뢰하는 프로젝트만)', desc: '이 PC 의 JDK 21·Maven 으로 빌드 — 프로젝트 코드가 이 PC 권한으로 실행됨. 전체 관리자가 실행할 때마다 "신뢰하는 프로젝트"를 확인해야 함' },
];

export function useMigrateBuildStatus() {
  const [st, setSt] = useState<MigrateBuildStatus | null>(null);
  const load = useCallback(async () => {
    const r = await fetch('/api/settings/migrate-build', { cache: 'no-store' }).catch(() => null);
    setSt(r?.ok ? await r.json() : null);
  }, []);
  useEffect(() => { load(); }, [load]);
  return { st, setSt, load };
}

export function migrateBuildLabel(t: (k: string, v?: Record<string, string | number>) => string, st: MigrateBuildStatus): string {
  if (st.kind === 'container') return t('컨테이너 ({rt})', { rt: (st.container ?? '').split(/[\\/]/).pop() ?? '' });
  if (st.kind === 'local') return t('⚠️ 이 PC 에서 빌드');
  return t('🚨 빌드 확인 불가');
}

export default function MigrateBuildPanel({ isFull }: { isFull: boolean }) {
  const t = useT();
  const { st, setSt } = useMigrateBuildStatus();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function setMode(mode: string) {
    if (mode === 'local' && !confirm(t('이 PC 에서 빌드하면 올린 프로젝트의 빌드 플러그인·테스트 코드가 이 PC 의 파일·네트워크에 접근할 수 있습니다. 직접 관리하는 신뢰할 수 있는 프로젝트에만 쓰세요. 바꿀까요?'))) return;
    setBusy(true); setErr('');
    const r = await fetch('/api/settings/migrate-build', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error || t('저장하지 못했습니다.'));
    setSt(j);
  }

  return (
    <div className="md" style={{ marginTop: 14 }}>
      <div className="md-row">
        <span className="md-label">{t('마이그레이션 빌드 확인 (JDK 21)')}</span>
        {!st ? <span className="muted small">{t('확인 중…')}</span> : (
          <span className={`small ${st.kind === 'none' ? 'err' : st.kind === 'local' ? 'warn-t' : 'ok-t'}`} style={{ margin: 0 }}>{migrateBuildLabel(t, st)}</span>
        )}
        <span className="grow" />
        {st && isFull && (
          <select value={st.mode} disabled={busy} onChange={(e) => setMode(e.target.value)} aria-label={t('마이그레이션 빌드 방식')} className="pager-size">
            {MIGRATE_BUILD_MODES.map((m) => <option key={m.v} value={m.v}>{t(m.label)}</option>)}
          </select>
        )}
      </div>
      {st && (
        <div className="muted small md-sub">
          {st.kind === 'none' && <div className="err" style={{ margin: '0 0 4px' }}>{t(st.reason)}</div>}
          <div>{t(MIGRATE_BUILD_MODES.find((m) => m.v === st.mode)?.desc ?? '')}</div>
          <div>
            {st.container ? <>{t('컨테이너 도구')}: <span className="mono">{st.container}</span> · {t('이미지')} <span className="mono">{st.image}</span></> : t('컨테이너 도구(Docker·Podman) 없음')}
            {' · '}JDK 21: {st.jdk21 ? <span className="mono">{st.jdk21}</span> : t('없음')}
            {' · '}Maven: {st.maven ? <span className="mono">{st.maven}</span> : t('없음')}
          </div>
          {!isFull && <div>{t('바꾸기는 전체 관리자만 할 수 있습니다.')}</div>}
        </div>
      )}
      {err && <p className="err small" style={{ margin: '6px 0 0' }}>{err}</p>}
    </div>
  );
}
