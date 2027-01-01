'use client';

/**
 * SPA 템플릿 (2026-12-26) — React·Vue.js·Next.js 빌드용 의존성(이 PC, NCH/tools/spa/). 설치는 전체 관리자만.
 * 모델은 앱 파일 하나만 고치고 package.json·설정은 NCH/spa-templates/ 의 고정 템플릿을 씀.
 */
import { useCallback, useEffect, useState } from 'react';
import { useT } from './I18nProvider';
import { SPA_FRAMEWORKS, SPA_LABEL, type SpaFramework } from '@/lib/types';

interface FwSt { installed: boolean; target: string; label: string; sandbox?: string; reason?: string; linuxInstalled?: boolean | null; }
interface SpaSt { node: string | null; runtime: string | null; frameworks: Record<SpaFramework, FwSt>; error?: string; }

export default function SpaTemplatesPanel({ isFull }: { isFull: boolean }) {
  const t = useT();
  const [st, setSt] = useState<SpaSt | null>(null);
  const [busy, setBusy] = useState<SpaFramework | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    const r = await fetch('/api/settings/spa', { cache: 'no-store' }).catch(() => null);
    setSt(r?.ok ? await r.json() : null);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function install(fw: SpaFramework) {
    setBusy(fw); setErr('');
    const r = await fetch('/api/settings/spa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ frameworks: [fw] }) });
    const j = await r.json().catch(() => ({}));
    setBusy(null);
    if (!r.ok) return setErr(j.error || t('설치하지 못했습니다.'));
    setSt(j);
  }

  return (
    <div className="md" style={{ marginTop: 14 }}>
      <div className="md-row">
        <span className="md-label">{t('SPA 템플릿')}</span>
        {!st ? <span className="muted small">{t('확인 중…')}</span> : <span className="muted small">Node {st.node ?? t('없음')}</span>}
      </div>
      {st?.frameworks && (
        <ul className="spa-list small">
          {SPA_FRAMEWORKS.map((fw) => {
            const f = st.frameworks[fw];
            if (!f) return null;
            return (
              <li key={fw}>
                <b>{SPA_LABEL[fw]}</b> <span className="mono muted">{f.target}</span>{' '}
                {f.installed ? <span className="ok-t">{t('설치됨')}</span> : <span className="warn-t">{t('설치 필요')}</span>}
                {fw === 'next' && f.sandbox && (
                  <span className={f.sandbox === 'container' ? 'muted' : f.sandbox === 'unsafe' ? 'warn-t' : 'err'} style={{ margin: 0 }}>
                    {' · '}{f.sandbox === 'container' ? t('컨테이너에서 빌드') : f.sandbox === 'unsafe' ? t('⚠️ 격리 없이 빌드') : t('🚨 빌드 거부 — {why}', { why: f.reason ?? '' })}
                  </span>
                )}
                {isFull && (
                  <button type="button" className="btn ghost sm" style={{ marginLeft: 8 }} disabled={!!busy} onClick={() => install(fw)}>
                    {busy === fw ? t('설치 중…') : f.installed ? t('다시 설치') : t('설치')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {err && <p className="err small" style={{ margin: '6px 0 0' }}>{err}</p>}
      <div className="muted small md-sub">
        {t('의존성은 npm ci --ignore-scripts 로 설치합니다(설치 스크립트 실행 안 함, 잠금 파일로 버전 고정). React·Vue.js 는 각각 약 60MB, Next.js 는 약 360MB 이고 처음 한 번 인터넷이 필요합니다. React·Vue.js 빌드는 코드를 변환만 하므로 이 PC 에서 하고, Next.js 빌드는 페이지 코드를 실행하므로 아래 "코드 실행 격리"를 따릅니다.')}
        {!isFull && <> {t('설치는 전체 관리자만 할 수 있습니다.')}</>}
      </div>
    </div>
  );
}
