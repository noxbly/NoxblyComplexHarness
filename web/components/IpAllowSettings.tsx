'use client';

import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';
import { fmtTime } from './util';

interface Entry { cidr: string; note: string; addedBy: string; addedAt: string }
interface State { entries: Entry[]; envEntries: string[]; publicHosts: string[]; myIp: string | null }

/**
 * 환경설정 "접속 허용 IP" — 외부 주소(VIZ_PUBLIC_HOSTS)로 들어오는 접속을 허락할 IP·대역(전체 관리자만).
 * 이 PC(localhost) 접속은 목록과 상관없이 늘 된다. 추가는 10초, 삭제는 1분 안에 반영.
 */
export default function IpAllowSettings({ isFullAdmin, ready }: { isFullAdmin: boolean; ready: boolean }) {
  const t = useT();
  const [st, setSt] = useState<State | null>(null);
  const [cidr, setCidr] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !isFullAdmin) return;
    fetch('/api/settings/ip-allow', { cache: 'no-store' })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || 'error'); setSt(j); })
      .catch((e) => setError((e as Error).message));
  }, [ready, isFullAdmin]);

  async function send(method: 'POST' | 'DELETE', body?: object, q = '') {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/settings/ip-allow${q}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'error');
      setSt(j);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!cidr.trim()) return;
    if (await send('POST', { cidr: cidr.trim(), note })) { setCidr(''); setNote(''); }
  }

  async function remove(c: string) {
    if (!window.confirm(t('{c} 을(를) 허용 목록에서 지울까요? 이 IP 에서 외부 주소로 접속 중인 사람은 1분 안에 막힙니다.', { c }))) return;
    await send('DELETE', undefined, `?cidr=${encodeURIComponent(c)}`);
  }

  return (
    <section className="card sys-card">
      <div className="sys-card-head">
        <div>
          <h2>{t('접속 허용 IP')}</h2>
          <p className="hint">{t('외부 주소(회사 서버 주소 등)로 NCH 에 들어올 수 있는 IP 와 대역입니다. 목록이 비어 있으면 외부 주소 접속은 모두 막힙니다. 이 PC(127.0.0.1)에서 여는 것은 늘 됩니다.')}</p>
        </div>
        {st && (
          <span className={'sys-state ' + (st.publicHosts.length ? 'ok' : 'warn')}>
            {st.publicHosts.length ? t('외부 주소 {h}', { h: st.publicHosts.join(', ') }) : t('외부 주소 없음(이 PC 전용)')}
          </span>
        )}
      </div>

      {!ready ? (
        <p className="hint">{t('불러오는 중…')}</p>
      ) : !isFullAdmin ? (
        <p className="hint sys-locked">🔒 {t('접속 허용 IP 는 전체 관리자만 보고 바꿀 수 있습니다.')}</p>
      ) : !st ? (
        error ? <p className="err">{error}</p> : <p className="hint">{t('불러오는 중…')}</p>
      ) : (
        <>
          {!st.publicHosts.length && (
            <p className="sys-note warn">⚠ {t('외부 주소(VIZ_PUBLIC_HOSTS)가 설정되지 않아 지금은 이 PC 에서만 열립니다. 목록은 외부 주소를 켠 뒤에 쓰입니다.')}</p>
          )}
          <form onSubmit={add} noValidate className="sys-form-grid">
            <div className="sys-field sys-span2">
              <label htmlFor="ip-cidr">{t('IP 또는 대역')}</label>
              <input id="ip-cidr" type="text" value={cidr} onChange={(e) => setCidr(e.target.value)} placeholder="203.0.113.0/24" autoComplete="off" />
            </div>
            <div className="sys-field sys-span2">
              <label htmlFor="ip-note">{t('메모(선택)')}</label>
              <input id="ip-note" type="text" maxLength={100} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('예: 본사 사무실')} />
            </div>
            <div className="sys-field" style={{ alignSelf: 'end' }}>
              <button className="btn" type="submit" disabled={busy || !cidr.trim()}>{t('추가')}</button>
            </div>
          </form>
          {st.myIp && (
            <p className="hint">{t('지금 접속한 IP: {ip}', { ip: st.myIp })} <button type="button" className="linklike" onClick={() => setCidr(st.myIp!)}>{t('입력칸에 넣기')}</button></p>
          )}
          {error && <p className="err" role="alert">{error}</p>}

          {st.entries.length === 0 && st.envEntries.length === 0 ? (
            <p className="hint">{t('허용한 IP 가 없습니다.')}</p>
          ) : (
            <table className="list">
              <thead><tr><th>{t('IP 또는 대역')}</th><th>{t('메모')}</th><th>{t('추가한 사람')}</th><th /></tr></thead>
              <tbody>
                {st.entries.map((e) => (
                  <tr key={e.cidr}>
                    <td className="mono">{e.cidr}</td>
                    <td>{e.note || <span className="muted">—</span>}</td>
                    <td className="muted small">{e.addedBy} · {fmtTime(e.addedAt)}</td>
                    <td style={{ textAlign: 'right' }}><button type="button" className="btn ghost" disabled={busy} onClick={() => void remove(e.cidr)}>{t('삭제')}</button></td>
                  </tr>
                ))}
                {st.envEntries.map((c) => (
                  <tr key={`env-${c}`}>
                    <td className="mono">{c}</td>
                    <td className="muted">{t('환경 변수 VIZ_ALLOWED_IPS')}</td>
                    <td className="muted small">—</td>
                    <td className="muted small" style={{ textAlign: 'right' }}>{t('화면에서 못 바꿈')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="hint sys-foot">{t('nginx 같은 앞단이 접속자 IP 를 X-Real-IP 헤더로 넘겨줘야 합니다. 목록은 NCH 폴더의 .viz-ip-allow.json 에 저장됩니다.')}</p>
        </>
      )}
    </section>
  );
}
