'use client';

import { useCallback, useEffect, useState } from 'react';
import { useT } from './I18nProvider';

interface LogEntry { at: string; by: string; url: string; result: string; ip?: string; }

/**
 * 사이트 주소 참고 — 허용 포트와 추출 기록 (2026-12-25, 디자인 참고 수정 2단계 2-9·2-3).
 * 포트는 이 PC 전용(.viz-harness.json designPorts), 바꾸기는 전체 관리자만. 포트를 열어도 내부망 주소 차단은 그대로.
 */
export default function DesignPortsPanel({ isFull }: { isFull: boolean }) {
  const t = useT();
  const [ports, setPorts] = useState<number[]>([]);
  const [defaults, setDefaults] = useState<number[]>([]);
  const [custom, setCustom] = useState(false);
  const [add, setAdd] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<LogEntry[] | null>(null);

  const load = useCallback(async () => {
    const r = await fetch('/api/settings/design-ports', { cache: 'no-store' }).catch(() => null);
    if (r?.ok) { const j = await r.json(); setPorts(j.ports); setDefaults(j.defaults); setCustom(j.custom); }
    if (isFull) {
      const l = await fetch('/api/design/from-url', { cache: 'no-store' }).catch(() => null);
      if (l?.ok) setLog((await l.json()).log ?? null);
    }
  }, [isFull]);
  useEffect(() => { load(); }, [load]);

  async function save(next: number[] | null) {
    setBusy(true); setErr('');
    const r = await fetch('/api/settings/design-ports', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ports: next }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error || t('저장하지 못했습니다.'));
    setPorts(j.ports); setCustom(j.custom); setAdd('');
  }

  function addPort() {
    const n = Number(add.trim());
    if (!Number.isInteger(n) || n < 1 || n > 65535) return setErr(t('포트는 1~65535 사이 숫자만 됩니다.'));
    if (ports.includes(n)) return setErr(t('이미 있는 포트입니다.'));
    save([...ports, n]);
  }

  return (
    <div className="md" style={{ marginTop: 14 }}>
      <div className="md-row">
        <span className="md-label">{t('사이트 주소 참고 — 허용 포트')}</span>
        <span className="dp-ports">
          {ports.map((p) => (
            <span key={p} className="dp-port mono">
              {p}
              {isFull && ports.length > 1 && <button type="button" aria-label={t('{p} 빼기', { p })} title={t('{p} 빼기', { p })} disabled={busy} onClick={() => save(ports.filter((x) => x !== p))}>×</button>}
            </span>
          ))}
        </span>
        <span className="grow" />
        {isFull && custom && <button type="button" className="linkbtn small" disabled={busy} onClick={() => save(null)}>{t('기본값({p})으로', { p: defaults.join('·') })}</button>}
      </div>
      {isFull && (
        <div className="md-edit-row" style={{ marginTop: 8 }}>
          <input type="number" min={1} max={65535} placeholder={t('추가할 포트 (예: 8080)')} value={add} onChange={(e) => setAdd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addPort(); } }} style={{ flex: '0 1 200px' }} />
          <button type="button" className="btn ghost sm" disabled={busy || !add.trim()} onClick={addPort}>{t('추가')}</button>
        </div>
      )}
      {err && <p className="err small" style={{ margin: '6px 0 0' }}>{err}</p>}
      <div className="muted small md-sub">
        {t('이 PC 설정입니다. 포트를 열어도 내부망·이 서버 자신의 주소는 계속 막힙니다. 추출은 계정당 10분에 5번, 한 번에 하나씩입니다.')}
        {!isFull && <> {t('바꾸기는 전체 관리자만 할 수 있습니다.')}</>}
      </div>
      {isFull && log && (
        <details className="md-help">
          <summary className="small">{t('최근 추출 기록 {n}건', { n: log.length })}</summary>
          {log.length === 0 ? <p className="muted small">{t('기록이 없습니다.')}</p> : (
            <ul className="dp-log small">
              {log.map((e, i) => (
                <li key={i}>
                  <span className="muted">{new Date(e.at).toLocaleString()}</span> <b>{e.by}</b> <span style={{ color: e.result === 'ok' ? 'var(--ok)' : 'var(--bad)' }}>{e.result}</span>
                  <span className="mono dp-url">{e.url}</span>{e.ip && <span className="muted mono"> ({e.ip})</span>}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </div>
  );
}
