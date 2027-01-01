'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from './I18nProvider';
import ModelsDirPanel from './ModelsDirPanel';
import { CLOUD_BLOCKED, fitsMemory, isCloudName, MODEL_CATALOG, PULL_NAME_RE } from '@/lib/model-catalog';
import type { EnvReport } from '@/lib/env';
import type { PullJob } from '@/lib/ollama-pull';
import { checkSession } from '@/lib/session-guard';

const gb = (n: number) => (n < 1024 ** 3 ? `${Math.max(1, Math.round(n / 1024 ** 2))}MB` : `${(n / 1024 ** 3).toFixed(1)}GB`);
const short = (m: string) => m.replace(/^ollama\//, '');

interface Info { disk: { path: string; free: number; total: number } | null; memTotal: number; job: PullJob | null; }

/**
 * 실행 환경 탭의 "Ollama 모델" (2026-12-25) — 받은 모델 카드(지우기)·모델 받기(추천 목록·진행 막대·취소)·기본 모델 순서 편집.
 * 받기·지우기·순서 변경은 전체 관리자만(서버도 403). 받기는 서버 쪽 작업이라 화면을 떠나도 계속됨.
 */
export default function ModelManager({ rep, isFull, onChanged, pullRef }: {
  rep: EnvReport;
  isFull: boolean;
  onChanged: () => void;
  /** 환경 점검 줄의 "받기" 버튼이 부르는 함수를 넘겨받는 자리 */
  pullRef?: React.MutableRefObject<((model: string) => void) | null>;
}) {
  const t = useT();
  const [info, setInfo] = useState<Info | null>(null);
  const [job, setJob] = useState<PullJob | null>(null);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ladder, setLadder] = useState<string[]>(rep.ladder);
  const [ladderDirty, setLadderDirty] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  const loadInfo = useCallback(async () => {
    const r = await fetch('/api/models', { cache: 'no-store' }).catch(() => null);
    if (r?.ok) {
      const j: Info = await r.json();
      setInfo(j);
      setJob(j.job);
      if (j.job?.state === 'running') follow();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { loadInfo(); return () => esRef.current?.close(); }, [loadInfo]);
  useEffect(() => { if (!ladderDirty) setLadder(rep.ladder); }, [rep.ladder, ladderDirty]);

  function follow() {
    esRef.current?.close();
    const es = new EventSource('/api/models/pull/events');
    esRef.current = es;
    es.onerror = () => checkSession();
    es.addEventListener('state', (e) => { try { setJob(JSON.parse((e as MessageEvent).data)); } catch { /* 무시 */ } });
    es.addEventListener('end', (e) => {
      es.close();
      let j: PullJob | null = null;
      try { j = JSON.parse((e as MessageEvent).data); } catch { /* 무시 */ }
      if (j?.state === 'done') setMsg({ text: t('{model} 을(를) 받았습니다.', { model: j.model }) });
      else if (j?.state === 'error') setMsg({ text: `${j.model}: ${j.error ?? ''}`, bad: true });
      else if (j?.state === 'canceled') setMsg({ text: t('{model} 받기를 취소했습니다.', { model: j.model }) });
      onChanged();
      loadInfo();
    });
  }

  async function pull(model: string) {
    const m = model.trim();
    if (!m) return;
    setMsg(null);
    setBusy('pull');
    try {
      const r = await fetch('/api/models/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m }) });
      const j = await r.json();
      if (!r.ok) return setMsg({ text: j.error || t('받기를 시작하지 못했습니다.'), bad: true });
      setJob(j.job);
      setName('');
      follow();
    } finally {
      setBusy(null);
    }
  }
  if (pullRef) pullRef.current = isFull ? pull : null;

  async function cancel() {
    await fetch('/api/models/pull', { method: 'DELETE' });
  }

  async function remove(model: string) {
    const inLadder = rep.ladder.includes(`ollama/${model}`);
    const warn = inLadder ? `\n\n${t('⚠️ 기본 모델 순서에 들어 있는 모델입니다. 지우면 순서를 바꾸기 전까지 그 단계의 실행이 실패합니다.')}` : '';
    if (!confirm(t('{model} 을(를) 이 PC에서 지울까요? 다시 쓰려면 다시 받아야 합니다.', { model }) + warn)) return;
    setMsg(null);
    setBusy(model);
    try {
      const r = await fetch('/api/models/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) });
      const j = await r.json();
      if (!r.ok) return setMsg({ text: j.error || t('지우지 못했습니다.'), bad: true });
      setMsg({ text: t('{model} 을(를) 지웠습니다.', { model }) });
      onChanged();
      loadInfo();
    } finally {
      setBusy(null);
    }
  }

  async function saveLadder(next: string[] | null) {
    setBusy('ladder');
    setMsg(null);
    try {
      const r = await fetch('/api/settings/ladder', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ladder: next }) });
      const j = await r.json();
      if (!r.ok) return setMsg({ text: j.error || t('저장하지 못했습니다.'), bad: true });
      setLadder(j.ladder);
      setLadderDirty(false);
      setMsg({ text: next ? t('기본 모델 순서를 저장했습니다.') : t('기본 모델 순서를 하네스 기본값으로 되돌렸습니다.') });
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  const editLadder = (next: string[]) => { setLadder(next); setLadderDirty(true); };
  const move = (i: number, d: number) => {
    const n = [...ladder];
    const j = i + d;
    if (j < 0 || j >= n.length) return;
    [n[i], n[j]] = [n[j], n[i]];
    editLadder(n);
  };

  const installed = useMemo(() => new Set(rep.models.map((m) => m.name)), [rep.models]);
  const has = (n: string) => installed.has(n) || installed.has(n.includes(':') ? n : `${n}:latest`);
  const running = job?.state === 'running';
  const pct = job && job.total ? Math.min(100, Math.round((job.completed / job.total) * 100)) : 0;
  const cloudName = isCloudName(name);
  const nameOk = !name.trim() || (PULL_NAME_RE.test(name.trim()) && !cloudName);
  const addable = rep.models.filter((m) => !m.cloud).map((m) => `ollama/${m.name}`).filter((m) => !ladder.includes(m));

  return (
    <div className="mm">
      <div className="st-sub">
        <h2 style={{ margin: 0 }}>{t('Ollama 모델 ({n})', { n: rep.models.length })}</h2>
        {info && <span className="muted small">{t('메모리 {n}', { n: gb(info.memTotal) })}</span>}
      </div>
      <ModelsDirPanel isFull={isFull} onChanged={() => { loadInfo(); onChanged(); }} />

      {msg && <div className={`ac-flash${msg.bad ? ' bad' : ''}`} style={{ marginBottom: 10 }}>{msg.bad ? msg.text : `✓ ${msg.text}`}</div>}

      {running && job && (
        <div className="mm-job">
          <div className="mm-job-top">
            <b className="mono">{job.model}</b>
            <span className="muted small">{job.status}</span>
            <span className="grow" />
            {job.total > 0 && <span className="small">{gb(job.completed)} / {gb(job.total)} · {pct}%</span>}
            {isFull && <button type="button" className="btn ghost sm" onClick={cancel}>{t('취소')}</button>}
          </div>
          <div className="mm-bar"><span style={{ width: `${pct}%` }} /></div>
          <div className="muted small">{t('화면을 떠나도 서버에서 계속 받습니다.')}</div>
        </div>
      )}

      {rep.models.length === 0 ? (
        <div className="empty">{t('받은 모델이 없습니다.')}</div>
      ) : (
        <div className="st-models">
          {rep.models.map((m) => {
            const order = ladder.indexOf(`ollama/${m.name}`);
            return (
              <div key={m.name} className={`st-model${m.loaded ? ' on' : ''}`}>
                <div className="mm-model-top">
                  <span className="mono st-model-name">{m.name}</span>
                  {isFull && <button type="button" className="iconbtn" disabled={busy === m.name} onClick={() => remove(m.name)} title={t('이 PC에서 지우기')} aria-label={t('지우기')}>✕</button>}
                </div>
                <div className="small muted">{gb(m.size)}{order >= 0 ? ` · ${t('기본 순서 {n}번', { n: order + 1 })}` : ''}{m.name === rep.visionModel ? ` · ${t('비전')}` : ''}</div>
                <div className="small">{m.cloud ? <span style={{ color: 'var(--warn)' }}>☁ {t('클라우드 모델 — 쓰지 않음')}</span> : m.loaded ? <span className="st-on">● {t('메모리에 올라감')}</span> : <span className="muted">{t('대기 중')}</span>}</div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── 기본 모델 순서 ── */}
      <div className="mm-block">
        <div className="mm-block-head">
          <h3>{t('기본 모델 순서')}</h3>
          <span className="muted small">
            {rep.ladderSource === 'config' ? t('환경설정에서 정한 순서 (이 PC 전용)') : t('harness.py 기본값')}
            {' · '}{t('실행 양식에서 모델 순서를 비우면 이 순서로 시도하고, 실패하면 다음 모델로 넘어갑니다.')}
          </span>
        </div>
        {rep.webLadder && !ladderDirty && (
          <p className="small muted">{t('웹 페이지는 {ladder} 순서로 만듭니다(이 PC 메모리가 넉넉하고 모델이 있어서). 여기서 순서를 저장하면 저장한 순서를 씁니다.', { ladder: rep.webLadder.map(short).join(' → ') })}</p>
        )}
        <ol className="mm-ladder">
          {ladder.map((m, i) => (
            <li key={m} className={has(short(m)) || !m.startsWith('ollama/') ? '' : 'missing'}>
              <span className="mm-step">{i + 1}</span>
              <span className="mono">{short(m)}</span>
              {!(has(short(m)) || !m.startsWith('ollama/')) && <span className="mm-miss small">{t('받지 않음')}</span>}
              {!(has(short(m)) || !m.startsWith('ollama/')) && isFull && !running && <button type="button" className="btn ghost sm" onClick={() => pull(short(m))}>{t('받기')}</button>}
              <span className="grow" />
              {isFull && (
                <>
                  <button type="button" className="iconbtn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('위로')}>↑</button>
                  <button type="button" className="iconbtn" onClick={() => move(i, 1)} disabled={i === ladder.length - 1} aria-label={t('아래로')}>↓</button>
                  <button type="button" className="iconbtn" onClick={() => editLadder(ladder.filter((x) => x !== m))} disabled={ladder.length <= 1} aria-label={t('빼기')}>✕</button>
                </>
              )}
            </li>
          ))}
        </ol>
        {isFull && (
          <div className="mm-ladder-bar">
            {addable.length > 0 && (
              <select value="" onChange={(e) => e.target.value && editLadder([...ladder, e.target.value])} aria-label={t('모델 추가')}>
                <option value="">{t('+ 받은 모델 추가')}</option>
                {addable.map((m) => <option key={m} value={m}>{short(m)}</option>)}
              </select>
            )}
            <span className="grow" />
            {rep.ladderSource === 'config' && !ladderDirty && (
              <button type="button" className="btn ghost sm" disabled={busy === 'ladder'} onClick={() => confirm(t('harness.py 기본값({ladder})으로 되돌릴까요?', { ladder: (rep.builtinLadder ?? []).map(short).join(' → ') })) && saveLadder(null)}>{t('하네스 기본값으로')}</button>
            )}
            {ladderDirty && <button type="button" className="btn ghost sm" onClick={() => { setLadder(rep.ladder); setLadderDirty(false); }}>{t('되돌리기')}</button>}
            <button type="button" className="btn sm" disabled={!ladderDirty || busy === 'ladder' || ladder.length === 0} onClick={() => saveLadder(ladder)}>{t('순서 저장')}</button>
          </div>
        )}
      </div>

      {/* ── 모델 받기 ── */}
      {isFull ? (
        <div className="mm-block">
          <div className="mm-block-head">
            <h3>{t('모델 받기')}</h3>
            <span className="muted small">{t('이 PC(웹 서버가 도는 곳)에 받습니다. 다른 PC는 각자 받아야 합니다.')}</span>
          </div>
          <div className="mm-catalog">
            {MODEL_CATALOG.map((c) => {
              const got = has(c.name);
              const fits = info ? fitsMemory(c.gb, info.memTotal) : true;
              const diskOk = info?.disk ? info.disk.free > (c.gb + 1) * 1024 ** 3 : true;
              return (
                <div key={c.name} className={`mm-cat${got ? ' got' : ''}`}>
                  <div className="mm-model-top">
                    <span className="mono st-model-name">{c.name}</span>
                    {c.role === 'vision' && <span className="tag">{t('비전')}</span>}
                  </div>
                  <div className="small muted">{t('약 {n}GB', { n: c.gb })} · {t(c.note)}</div>
                  <div className="small" style={{ color: c.commercial === false ? 'var(--bad)' : c.commercial === null ? 'var(--warn)' : undefined }}>
                    {c.commercial === false ? '⚠ ' : ''}{t('라이선스: {l}', { l: t(c.license) })}
                  </div>
                  <div className="mm-cat-foot">
                    {got ? <span className="st-on small">✓ {t('받음')}</span>
                      : !fits ? <span className="small" style={{ color: 'var(--warn)' }}>{t('이 PC 메모리로는 느리거나 안 될 수 있음')}</span>
                      : !diskOk ? <span className="small" style={{ color: 'var(--bad)' }}>{t('디스크 공간 부족')}</span>
                      : <span className="small muted">{t('이 PC에서 사용 가능')}</span>}
                    <span className="grow" />
                    {!got && <button type="button" className="btn ghost sm" disabled={running || busy === 'pull' || !diskOk}
                      onClick={() => { if (c.commercial === false && !window.confirm(t('{m} 은(는) 연구·평가용 라이선스라 회사 업무에는 쓸 수 없습니다. 그래도 받을까요?', { m: c.name }))) return; pull(c.name); }}>{t('받기')}</button>}
                  </div>
                </div>
              );
            })}
          </div>
          <form className="mm-custom" onSubmit={(e) => { e.preventDefault(); if (nameOk) pull(name); }}>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('다른 모델 이름 (예: llama3.2:3b, deepseek-coder:6.7b)')} aria-invalid={!nameOk} />
            <button className="btn" type="submit" disabled={running || busy === 'pull' || !name.trim() || !nameOk}>{t('받기')}</button>
          </form>
          {!nameOk && <p className="err small" style={{ margin: '4px 0 0' }}>{cloudName ? t(CLOUD_BLOCKED) : t('이름[:태그] 또는 네임스페이스/이름[:태그] 형식만 됩니다. 주소(hf.co/… 등)는 받지 않습니다.')}</p>}
          <p className="muted small" style={{ margin: '8px 0 0' }}>{t('GPU 가 없으면 CPU 로 실행되어 느립니다. 큰 모델은 실행 양식에서 aider 제한 시간을 늘리세요.')}</p>
        </div>
      ) : (
        <p className="muted small" style={{ marginTop: 12 }}>{t('모델 받기·지우기와 기본 모델 순서 변경은 전체 관리자만 할 수 있습니다.')}</p>
      )}
    </div>
  );
}
