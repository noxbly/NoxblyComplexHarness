'use client';

/**
 * java 실행 격리 (2026-12-26) — 모델이 만든 Java 코드를 이 PC 에서 실행할 때의 격리 방식.
 * 판단은 harness.py(--java-sandbox-status)가 하고 화면은 보여 주기·바꾸기만. 바꾸기는 전체 관리자만, 이 PC 전용(.viz-harness.json).
 */
import { useCallback, useEffect, useState } from 'react';
import { useT } from './I18nProvider';

export interface SandboxStatus { mode: string; kind: 'container' | 'securitymanager' | 'unsafe' | 'none'; reason: string; jdk: number; runtime: string | null; image: string; imageReady: boolean | null; error?: string; }

const MODES: { v: string; label: string; desc: string }[] = [
  { v: 'auto', label: '자동 (권장)', desc: '컨테이너가 있으면 컨테이너, 없으면 JDK 23 이하에서 보안 관리자, 둘 다 없으면 실행 거부' },
  { v: 'container', label: '컨테이너만', desc: 'Docker·Podman 컨테이너 — 네트워크 없음·읽기 전용·메모리 384MB·CPU 1개. 없으면 실행 거부' },
  { v: 'securitymanager', label: '보안 관리자만', desc: 'JDK 23 이하의 Java 보안 관리자 — 파일·네트워크·프로그램 실행 차단. JDK 24+ 면 실행 거부' },
  { v: 'unsafe', label: '격리 없이 실행 (위험)', desc: '모델이 만든 코드가 이 PC 권한 그대로 실행됨 — 믿을 수 있는 작업에서만' },
];

export function useSandboxStatus() {
  const [st, setSt] = useState<SandboxStatus | null>(null);
  const load = useCallback(async () => {
    const r = await fetch('/api/settings/java-sandbox', { cache: 'no-store' }).catch(() => null);
    setSt(r?.ok ? await r.json() : null);
  }, []);
  useEffect(() => { load(); }, [load]);
  return { st, setSt, load };
}

export function sandboxLabel(t: (k: string, v?: Record<string, string | number>) => string, st: SandboxStatus): string {
  if (st.kind === 'container') return t('컨테이너 ({rt})', { rt: (st.runtime ?? '').split(/[\\/]/).pop() ?? '' });
  if (st.kind === 'securitymanager') return t('보안 관리자 (JDK {n})', { n: st.jdk });
  if (st.kind === 'unsafe') return t('⚠️ 격리 없음');
  return t('🚨 실행 거부');
}

export default function JavaSandboxPanel({ isFull }: { isFull: boolean }) {
  const t = useT();
  const { st, setSt } = useSandboxStatus();
  const [busy, setBusy] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [err, setErr] = useState('');

  async function setMode(mode: string) {
    if (mode === 'unsafe' && !confirm(t('격리 없이 실행하면 모델이 만든 Java 코드가 이 PC의 파일·네트워크에 접근할 수 있습니다. 믿을 수 있는 작업에서만 쓰세요. 바꿀까요?'))) return;
    setBusy(true); setErr('');
    const r = await fetch('/api/settings/java-sandbox', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error || t('저장하지 못했습니다.'));
    setSt(j);
  }
  async function pull() {
    setPulling(true); setErr('');
    const r = await fetch('/api/settings/java-sandbox', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    setPulling(false);
    if (!r.ok) return setErr(j.error || t('이미지를 받지 못했습니다.'));
    setSt(j);
  }

  return (
    <div className="md" style={{ marginTop: 14 }}>
      <div className="md-row">
        <span className="md-label">{t('코드 실행 격리 (java·Next.js)')}</span>
        {!st ? <span className="muted small">{t('확인 중…')}</span> : (
          <span className={`small ${st.kind === 'none' ? 'err' : st.kind === 'unsafe' ? 'warn-t' : 'ok-t'}`} style={{ margin: 0 }}>{sandboxLabel(t, st)}</span>
        )}
        <span className="grow" />
        {st && isFull && (
          <select value={st.mode} disabled={busy} onChange={(e) => setMode(e.target.value)} aria-label={t('java 실행 격리 방식')} className="pager-size">
            {MODES.map((m) => <option key={m.v} value={m.v}>{t(m.label)}</option>)}
          </select>
        )}
      </div>
      {st && (
        <div className="muted small md-sub">
          {st.kind === 'none' && <div className="err" style={{ margin: '0 0 4px' }}>{t('지금 설정으로는 java 실행이 거부됩니다: {why}', { why: st.reason })}</div>}
          <div>{t(MODES.find((m) => m.v === st.mode)?.desc ?? '')}</div>
          <div>
            {st.runtime
              ? <>{t('컨테이너 도구')}: <span className="mono">{st.runtime}</span> · {t('이미지')} <span className="mono">{st.image}</span> {st.imageReady ? '✓' : <>({t('아직 안 받음 — 첫 실행 때 받으면 오래 걸림')}) {isFull && <button type="button" className="btn ghost sm" disabled={pulling} onClick={pull}>{pulling ? t('받는 중…') : t('이미지 받기')}</button>}</>}</>
              : t('컨테이너 도구(Docker·Podman) 없음 — 설치하면 자동으로 컨테이너 격리를 씁니다.')}
            {' · '}JDK {st.jdk || '?'}
          </div>
          {!isFull && <div>{t('바꾸기는 전체 관리자만 할 수 있습니다.')}</div>}
        </div>
      )}
      {err && <p className="err small" style={{ margin: '6px 0 0' }}>{err}</p>}
    </div>
  );
}
