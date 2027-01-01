'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useT } from './I18nProvider';
import { fmtTime } from './util';

/**
 * 알림 설정(/notify, 2026-12-27 환경설정 탭에서 좌측 메뉴로 분리 · 처음 2026-12-26) — 긴 작업(실행·모델 비교·마이그레이션 단계·디자인 이미지)이
 * 끝나면 Discord·Slack·웹훅·이메일로 알림. 전체 관리자만. 서버 쪽 규칙·안전장치는 lib/notify.ts.
 * 2026-12-27 화면 개편: 보내는 때 3종 요약 → 자세한 규칙(접힘) →
 * 채널 표(켜기 스위치·테스트·수정·삭제, "+ 채널 추가"·수정을 누를 때만 표 위에 폼) → 최근 보낸 기록 표.
 * 켜기 스위치는 따로 API 가 없어 같은 저장 요청(가린 주소 그대로 → 서버가 기존 주소 유지)으로 enabled 만 바꾼다.
 */
type Kind = 'discord' | 'slack' | 'webhook' | 'email';
interface Channel { id: string; name: string; kind: Kind; target: string; on: 'all' | 'fail'; minSeconds: number; events?: EvKind[]; enabled: boolean; updatedBy: string; updatedAt: string }
/** 받을 알림 종류(12-28) — 하나도 안 고르면 전부 */
type EvKind = 'run' | 'batch' | 'migration' | 'image';
const EV_KINDS: EvKind[] = ['run', 'batch', 'migration', 'image'];
const EV_LABEL: Record<EvKind, string> = { run: '실행 완료', batch: '모델 비교 완료', migration: '마이그레이션 단계 완료', image: '디자인 이미지 완료' };
interface LogEntry { at: string; channel: string; kind: Kind; event: string; ok: boolean; error?: string; test?: boolean }

const KINDS: { kind: Kind; icon: string; label: string; help: string }[] = [
  { kind: 'discord', icon: '🎮', label: 'Discord', help: '채널 웹훅 주소' },
  { kind: 'slack', icon: '💬', label: 'Slack', help: 'Incoming Webhook 주소' },
  { kind: 'webhook', icon: '🔗', label: '웹훅', help: 'JSON을 POST로 받는 주소' },
  { kind: 'email', icon: '✉️', label: '이메일', help: '서버 메일 계정으로 발송' },
];
const KIND_LABEL: Record<Kind, string> = { discord: 'Discord', slack: 'Slack', webhook: '웹훅', email: '이메일' };
const KIND_ICON: Record<Kind, string> = { discord: '🎮', slack: '💬', webhook: '🔗', email: '✉️' };
const MIN_PRESETS = [0, 60, 300, 1800];
const EMPTY = { id: '', name: '', kind: 'discord' as Kind, target: '', on: 'all' as 'all' | 'fail', minSeconds: 60, events: [] as EvKind[], enabled: true };

export default function NotifySettings({ isFullAdmin, ready }: { isFullAdmin: boolean; ready: boolean }) {
  const t = useT();
  const tl = (s: string) => (/[가-힣]/.test(s) ? t(s) : s); // Discord·Slack 같은 이름은 번역하지 않음
  const [data, setData] = useState<{ channels: Channel[]; log: LogEntry[]; smtp: boolean; publicUrl: boolean } | null>(null);
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const r = await fetch('/api/settings/notify', { cache: 'no-store' });
    const j = await r.json();
    if (r.ok) setData(j); else setErr(j.error || t('불러오지 못했습니다.'));
  }, [t]);

  useEffect(() => { if (ready && isFullAdmin) void load(); }, [ready, isFullAdmin, load]);

  const post = async (body: unknown) => {
    const r = await fetch('/api/settings/notify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: r.ok, j: await r.json() };
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setBusy('save'); setErr('');
    const { ok, j } = await post(form);
    setBusy('');
    if (!ok) { setErr(j.error); return; }
    setForm(null);
    void load();
  };

  const toggle = async (c: Channel) => {
    setBusy(`toggle-${c.id}`); setErr('');
    const { ok, j } = await post({ id: c.id, name: c.name, kind: c.kind, target: c.target, on: c.on, minSeconds: c.minSeconds, events: c.events ?? [], enabled: !c.enabled });
    setBusy('');
    if (!ok) setErr(j.error);
    void load();
  };

  const test = async (id: string) => {
    setBusy(`test-${id}`); setErr('');
    const { ok, j } = await post({ action: 'test', id });
    setBusy('');
    if (!ok) setErr(j.error);
    void load();
  };

  const remove = async (c: Channel) => {
    if (!confirm(t('"{name}" 알림 채널을 지울까요?', { name: c.name }))) return;
    await fetch(`/api/settings/notify?id=${encodeURIComponent(c.id)}`, { method: 'DELETE' });
    if (form?.id === c.id) setForm(null);
    void load();
  };

  const placeholder = form?.kind === 'email' ? 'ops@example.com, dev@example.com'
    : form?.kind === 'slack' ? 'https://hooks.slack.com/services/…' : form?.kind === 'discord' ? 'https://discord.com/api/webhooks/…' : 'https://…';
  const masked = !!form?.target.startsWith('__masked__');

  if (!ready) return <p className="hint">{t('불러오는 중…')}</p>;
  if (!isFullAdmin) return <section className="card"><p className="hint sys-locked">🔒 {t('알림 설정은 전체 관리자만 보고 바꿀 수 있습니다.')}</p></section>;

  return (
    <>
      {/* 보내는 때 4종 — 무엇이 끝나면 오는지 한눈에 (12-28 디자인 이미지 추가) */}
      <div className="nf-events">
        <div className="nf-event">
          <span className="nf-event-icon run" aria-hidden>▶</span>
          <div><b>{t('실행 완료')}</b><p>{t('프롬프트 실행 하나가 끝났을 때(성공·실패, 시도 횟수).')}</p></div>
        </div>
        <div className="nf-event">
          <span className="nf-event-icon bench" aria-hidden>📊</span>
          <div><b>{t('모델 비교 완료')}</b><p>{t('비교에 속한 칸이 전부 끝났을 때 한 번만.')}</p></div>
        </div>
        <div className="nf-event">
          <span className="nf-event-icon mig" aria-hidden>🔄</span>
          <div><b>{t('마이그레이션 단계 완료')}</b><p>{t('진단·자동 변환·빌드 확인·오류 고치기 등 단계 하나가 끝났을 때.')}</p></div>
        </div>
        <div className="nf-event">
          <span className="nf-event-icon img" aria-hidden>🎨</span>
          <div><b>{t('디자인 이미지 완료')}</b><p>{t('시안·고품질·수정·지우기·키우기가 끝났을 때(설명·결과·걸린 시간만, 그림은 보내지 않음).')}</p></div>
        </div>
      </div>

      <details className="card nf-rules">
        <summary>{t('보내는 규칙 자세히')}</summary>
        <ul>
          <li>{t('사용자가 취소·중지한 작업은 보내지 않습니다.')}</li>
          <li>{t('채널마다 "성공·실패 모두" 또는 "실패만", 그리고 "걸린 시간이 N초 이상일 때만"을 고릅니다(기본 60초).')}</li>
          <li>{t('알림에는 작업 지시 앞부분·결과·걸린 시간·실행한 관리자·화면 주소만 들어가고, 코드·로그 내용은 넣지 않습니다.')}</li>
          <li>{t('웹훅은 https 만, 내부망·로컬 주소는 받지 않습니다(저장할 때·보낼 때 모두 확인, 리다이렉트 안 따라감).')}</li>
          <li>{t('화면에는 웹훅 주소 끝 6자만 보입니다. 수정할 때 그대로 두면 기존 주소를 유지합니다.')}</li>
          <li>{t('설정은 이 PC 에 저장됩니다(작업을 돌린 서버가 보내므로 PC 마다 따로).')}</li>
        </ul>
      </details>

      {data && (!data.smtp || !data.publicUrl) && (
        <div className="nf-warns">
          {!data.smtp && <p className="hint">⚠ {t('이 서버에 메일 계정(MAIL_USERNAME·MAIL_PASSWORD)이 없어 이메일 채널은 보내지 못합니다.')}</p>}
          {!data.publicUrl && <p className="hint">ℹ {t('VIZ_PUBLIC_URL 이 없어 알림에 화면 주소가 들어가지 않습니다(예: https://nch.example.com).')}</p>}
        </div>
      )}
      {err && <p className="err nf-err" role="alert">{err}</p>}

      <section className="card nf-card" aria-labelledby="nf-ch-h">
        <div className="nf-card-head">
          <h2 id="nf-ch-h">{t('알림 채널')} {data && <span className="nf-count">{data.channels.length}</span>}</h2>
          {!form && <button type="button" className="btn" onClick={() => { setForm({ ...EMPTY }); setErr(''); }}>{t('+ 채널 추가')}</button>}
        </div>

        {form && (
          <form onSubmit={save} noValidate className="nf-panel">
            <div className="nf-panel-head"><b>{form.id ? t('채널 수정 — {name}', { name: form.name }) : t('새 채널')}</b></div>
            <div className="nf-grid">
              <label className="nf-field">
                <span>{t('이름')}</span>
                <input type="text" value={form.name} maxLength={50} autoFocus onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={t('예: 개발팀 Discord')} />
              </label>
              <label className="nf-field">
                <span>{form.kind === 'email' ? t('받는 사람 (쉼표로 10명까지)') : t('웹훅 주소 (https)')}</span>
                <input type="text" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} placeholder={placeholder} autoComplete="off" spellCheck={false}
                  onFocus={(e) => masked && e.target.select()} />
                {masked && <small className="hint">{t('보안을 위해 끝 6자만 보입니다. 그대로 두면 기존 주소를 유지합니다.')}</small>}
              </label>
            </div>
            <div className="nf-field">
              <span>{t('보낼 곳')}</span>
              <div className="nf-choices" role="radiogroup" aria-label={t('보낼 곳')}>
                {KINDS.map((k) => (
                  <label key={k.kind} className={'nf-choice' + (form.kind === k.kind ? ' on' : '')}>
                    <input type="radio" name="nf-kind" checked={form.kind === k.kind}
                      onChange={() => setForm({ ...form, kind: k.kind, target: masked && k.kind !== form.kind ? '' : form.target })} />
                    <span className="nf-icon" aria-hidden>{k.icon}</span>
                    <span><b>{tl(k.label)}</b><small>{k.kind === 'email' && data && !data.smtp ? t('서버 메일 계정 설정 필요') : t(k.help)}</small></span>
                  </label>
                ))}
              </div>
            </div>
            <div className="nf-grid">
              <div className="nf-field">
                <span>{t('보낼 때')}</span>
                <div className="nf-choices two" role="radiogroup" aria-label={t('보낼 때')}>
                  {(['all', 'fail'] as const).map((o) => (
                    <label key={o} className={'nf-choice' + (form.on === o ? ' on' : '')}>
                      <input type="radio" name="nf-on" checked={form.on === o} onChange={() => setForm({ ...form, on: o })} />
                      <span><b>{o === 'all' ? t('성공·실패 모두') : t('실패만')}</b><small>{o === 'all' ? t('끝날 때마다 결과를 알림') : t('실패·오류로 끝났을 때만')}</small></span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="nf-field">
                <span>{t('걸린 시간이 이 이상일 때만 (초)')}</span>
                <div className="nf-min">
                  <input type="number" min={0} max={86400} value={form.minSeconds} onChange={(e) => setForm({ ...form, minSeconds: Number(e.target.value) })} />
                  {MIN_PRESETS.map((s) => (
                    <button key={s} type="button" className={'nf-preset' + (form.minSeconds === s ? ' on' : '')} onClick={() => setForm({ ...form, minSeconds: s })}>
                      {s === 0 ? t('항상') : t('{n}분', { n: s / 60 })}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="nf-field">
              <span>{t('받을 알림 (하나도 안 고르면 전부)')}</span>
              <div className="nf-min" role="group" aria-label={t('받을 알림')}>
                {EV_KINDS.map((k) => {
                  const on = form.events.includes(k);
                  return (
                    <button key={k} type="button" aria-pressed={on} className={'nf-preset' + (on ? ' on' : '')}
                            onClick={() => setForm({ ...form, events: on ? form.events.filter((x) => x !== k) : [...form.events, k] })}>
                      {t(EV_LABEL[k])}
                    </button>
                  );
                })}
              </div>
            </div>
            <label className="nf-check">
              <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
              <span>{t('켜기 — 끄면 저장만 하고 보내지 않습니다')}</span>
            </label>
            <div className="nf-actions">
              <button className="btn" type="submit" disabled={busy === 'save'}>{busy === 'save' ? t('주소 확인 중…') : form.id ? t('저장') : t('추가')}</button>
              <button type="button" className="btn ghost" onClick={() => { setForm(null); setErr(''); }}>{t('취소')}</button>
            </div>
          </form>
        )}

        {!data ? <p className="hint nf-pad">{t('불러오는 중…')}</p> : data.channels.length === 0 ? (
          !form && (
            <div className="nf-empty">
              <p>{t('아직 알림 채널이 없습니다.')}</p>
              <p className="hint">{t('"+ 채널 추가"로 Discord·Slack·웹훅·이메일을 등록하세요.')}</p>
            </div>
          )
        ) : (
          <div className="nf-table-wrap">
            <table className="list nf-table">
              <thead>
                <tr><th>{t('사용')}</th><th>{t('채널')}</th><th>{t('종류')}</th><th>{t('조건')}</th><th /></tr>
              </thead>
              <tbody>
                {data.channels.map((c) => (
                  <tr key={c.id} className={(form?.id === c.id ? 'nf-editing ' : '') + (c.enabled ? '' : 'nf-off')}>
                    <td>
                      <button type="button" role="switch" aria-checked={c.enabled} className={'nf-switch' + (c.enabled ? ' on' : '')}
                        disabled={busy === `toggle-${c.id}`} onClick={() => void toggle(c)}
                        aria-label={c.enabled ? t('{name} 끄기', { name: c.name }) : t('{name} 켜기', { name: c.name })}>
                        <span aria-hidden />
                      </button>
                    </td>
                    <td>
                      <div className="nf-ch">
                        <span className="nf-icon" aria-hidden>{KIND_ICON[c.kind]}</span>
                        <div className="nf-ch-text">
                          <b>{c.name}</b>
                          <span className="mono small muted nf-target">{c.target.replace('__masked__:', '')}</span>
                        </div>
                      </div>
                    </td>
                    <td className="nf-nw">{tl(KIND_LABEL[c.kind])}</td>
                    <td>
                      <span className={'nf-tag' + (c.on === 'fail' ? ' fail' : '')}>{c.on === 'fail' ? t('실패만') : t('성공·실패 모두')}</span>
                      <span className="nf-tag">{c.minSeconds > 0 ? t('{n}초 이상', { n: c.minSeconds }) : t('항상')}</span>
                      <span className="nf-tag">{c.events?.length ? c.events.map((k) => t(EV_LABEL[k])).join(' · ') : t('모든 알림')}</span>
                    </td>
                    <td>
                      <div className="nf-row-actions">
                        <button type="button" className="btn ghost sm" onClick={() => test(c.id)} disabled={busy === `test-${c.id}`}>{busy === `test-${c.id}` ? t('보내는 중…') : t('테스트')}</button>
                        <button type="button" className="btn ghost sm" onClick={() => { setForm({ id: c.id, name: c.name, kind: c.kind, target: c.target, on: c.on, minSeconds: c.minSeconds, events: c.events ?? [], enabled: c.enabled }); setErr(''); }}>{t('수정')}</button>
                        <button type="button" className="btn ghost sm nf-del" onClick={() => remove(c)}>{t('삭제')}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card nf-logcard">
        <h2>{t('최근 보낸 기록')}</h2>
        {!data || data.log.length === 0 ? <p className="hint">{t('아직 보낸 알림이 없습니다.')}</p> : (
          <div className="nf-table-wrap">
            <table className="list nf-log">
              <thead><tr><th>{t('결과')}</th><th>{t('시각')}</th><th>{t('채널')}</th><th>{t('내용')}</th></tr></thead>
              <tbody>
                {data.log.slice(0, 20).map((l, i) => (
                  <tr key={i}>
                    <td><span className={'nf-badge ' + (l.ok ? 'ok' : 'bad')}>{l.ok ? t('성공') : t('실패')}</span></td>
                    <td className="mono small nf-nw">{fmtTime(l.at)}</td>
                    <td><b>{l.channel}</b>{l.test && <span className="nf-tag">{t('테스트')}</span>}</td>
                    <td>{l.event}{l.error && <div className="small err nf-logerr">{l.error}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
