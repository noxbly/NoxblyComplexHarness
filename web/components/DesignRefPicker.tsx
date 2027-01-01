'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from './I18nProvider';

export interface DesignValue { text: string; jobId: string | null; }
interface Job {
  id: string; state: 'running' | 'done' | 'error' | 'canceled'; startedAt: string; sec?: number; text?: string; error?: string; timeout: number;
  freed?: string[]; errorKind?: 'memory'; busyRun?: boolean;
  kind?: 'image' | 'url'; url?: string; finalUrl?: string; stats?: { requests: number; bytes: number; blocked: number; blockedSample?: string[]; sec: number };
  shots?: string[]; imageFromUrl?: { type: string; size: [number, number] | null; cover: number };
}
interface Quota { left: number; resetSec: number; }

/** 디자인 값 글에서 #RRGGBB 색과 그 줄 이름(배경색·강조색 …)을 뽑음 — 색 견본용 */
export function parseSwatches(text: string): { hex: string; label: string }[] {
  const out: { hex: string; label: string }[] = [];
  for (const line of text.split('\n')) {
    const label = line.split(':')[0].trim().slice(0, 24);
    for (const m of line.matchAll(/#[0-9a-f]{6}\b/gi)) {
      const hex = m[0].toLowerCase();
      if (!out.some((x) => x.hex === hex)) out.push({ hex, label });
    }
  }
  return out.slice(0, 12);
}

export function Swatches({ text }: { text: string }) {
  const list = parseSwatches(text);
  if (!list.length) return null;
  return (
    <div className="dz-swatches">
      {list.map((s) => (
        <span key={s.hex} className="dz-sw" title={`${s.label} ${s.hex}`}>
          <i style={{ background: s.hex }} />
          <span className="mono">{s.hex}</span>
          <span className="muted">{s.label}</span>
        </span>
      ))}
    </div>
  );
}

/** 이미지 픽셀에서 주요 색 — 160px 로 줄여 채널당 16단계로 묶고 넓이 비율 상위 10개(0.5% 이상 — 면적이 작은 강조색도 잡히게) */
async function paletteOf(file: File): Promise<{ hex: string; pct: number }[]> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 160 / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
    let total = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      const key = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
      const v = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      v.n++; v.r += d[i]; v.g += d[i + 1]; v.b += d[i + 2];
      buckets.set(key, v);
      total++;
    }
    const cols = [...buckets.values()].sort((a, b) => b.n - a.n).map((v) => ({ r: v.r / v.n, g: v.g / v.n, b: v.b / v.n, n: v.n }));
    // 아주 가까운 색은 합침
    const merged: typeof cols = [];
    for (const c of cols) {
      const near = merged.find((m) => Math.abs(m.r - c.r) + Math.abs(m.g - c.g) + Math.abs(m.b - c.b) < 36);
      if (near) near.n += c.n; else merged.push({ ...c });
    }
    const hex = (c: { r: number; g: number; b: number }) => '#' + [c.r, c.g, c.b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
    return merged.sort((a, b) => b.n - a.n).map((c) => ({ hex: hex(c), pct: Math.round((c.n / total) * 1000) / 10 })).filter((c) => c.pct >= 0.5).slice(0, 10);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 12-27 E2: 추출 값이 거의 비었는지 — 분위기·글꼴 줄(늘 채워짐)을 빼고, '알 수 없음'·'없음'·'0px' 가 아닌 쓸 만한 값이
 * 3분의 1 미만이면 약함. 그대로 쓰면 몇 안 되는 값(예: 이미지 보기 화면의 검은 바탕)이 결과 전체 분위기를 바꿔 버리므로
 * 적용 전에 확인을 받는다. (12-27 실제 사례: 13줄 중 배경색·글자색 2줄뿐)
 */
export function designWeakness(text: string): { total: number; useful: number; weak: boolean } {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => /^[^:：]{1,30}[:：]/.test(l))
    .filter((l) => !/^(분위기|글꼴|mood|font)/i.test(l));
  const useful = lines.filter((l) => {
    const v = l.split(/[:：]/).slice(1).join(':').trim();
    return v && !/알 수 없음|unknown/i.test(v) && !/^(없음|none|0px)$/i.test(v);
  }).length;
  return { total: lines.length, useful, weak: lines.length >= 4 && useful * 3 < lines.length };
}

/**
 * 12-27 E3: 작업 지시와 참고 디자인의 밝기가 부딪치는지 — 하네스는 '부딪치면 요청 우선' 규칙을 붙이고, 화면은 미리 알림.
 * 돌려주는 문구는 번역 사전 키(한국어 원문).
 */
export function designConflict(task: string, designText: string): string | null {
  const mood = (designText.match(/^\s*분위기\s*[:：]\s*(.+)$/m)?.[1] ?? '').trim();
  const dark = /어두운|다크|dark/i.test(mood), light = /밝은|light/i.test(mood);
  const wantLight = /밝|화사|산뜻|바닷가|해변|바다|여름|파스텔|하늘|화이트|흰|light/i.test(task);
  const wantDark = /어둡|어두운|다크|검은|검정|밤|야간|dark|black/i.test(task);
  if (dark && wantLight && !wantDark) return '참고 디자인은 어두운 분위기인데 작업 지시는 밝은 느낌입니다 — 부딪치는 값은 작업 지시를 따르도록 모델에 알립니다.';
  if (light && wantDark && !wantLight) return '참고 디자인은 밝은 분위기인데 작업 지시는 어두운 느낌입니다 — 부딪치는 값은 작업 지시를 따르도록 모델에 알립니다.';
  return null;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * 이어서 수정 카드의 "참고 디자인" (2026-12-25, 디자인 참고 수정 1·2단계) — 이미지 또는 사이트 주소 → 디자인 값 추출 → 확인·수정.
 * 사이트 주소는 서버가 격리된 브라우저로 열어 계산된 스타일에서 값을 잰다(design-url.js, 수 초~20초).
 * 추출은 서버 작업이라 새로고침해도 이어짐(작업 ID 를 이 실행 화면 기준으로 sessionStorage 에 기억).
 */
export default function DesignRefPicker({ runId, value, onChange, editing = true }: { runId: string; value: DesignValue | null; onChange: (v: DesignValue | null) => void; editing?: boolean }) {
  const t = useT();
  const key = `viz_design_${runId}`;
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [palette, setPalette] = useState<{ hex: string; pct: number }[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(Date.now());
  const [drag, setDrag] = useState(false);
  const [tab, setTab] = useState<'image' | 'url'>('image');
  const [url, setUrl] = useState('');
  const [quota, setQuota] = useState<Quota | null>(null);
  const [ports, setPorts] = useState<number[]>([]);
  // 12-27 E2: 추출된 값은 여기 두고, 약하면(값 대부분 '알 수 없음') 사람이 "그래도 반영"을 고른 뒤에만 위로 넘김
  const [draft, setDraft] = useState<DesignValue | null>(value);
  const [weakOk, setWeakOk] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const weak = draft ? designWeakness(draft.text) : null;
  useEffect(() => {
    if (!draft || !draft.text.trim()) { onChange(null); return; }
    onChange(weak?.weak && !weakOk ? null : draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, weakOk]);

  const poll = useCallback(async (id: string) => {
    const r = await fetch(`/api/design/${id}`, { cache: 'no-store' }).catch(() => null);
    if (!r?.ok) return null;
    const j: Job = (await r.json()).job;
    setJob(j);
    if (j.kind === 'url') { setTab('url'); if (j.url) setUrl((u) => u || j.url!); }
    if (j.state === 'done' && j.text !== undefined) { setDraft((d) => (d?.jobId === j.id ? d : { text: j.text!, jobId: j.id })); }
    return j;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 새로고침 뒤 이어 보기
  useEffect(() => {
    const id = sessionStorage.getItem(key);
    if (!id) return;
    poll(id).then((j) => { if (j && j.kind !== 'url') setPreview(`/api/design/${id}/image`); });
  }, [key, poll]);

  const loadQuota = useCallback(async () => {
    const r = await fetch('/api/design/from-url', { cache: 'no-store' }).catch(() => null);
    if (!r?.ok) return;
    const j = await r.json();
    setQuota(j.quota);
    setPorts(j.ports ?? []);
  }, []);
  useEffect(() => { if (tab === 'url') loadQuota(); }, [tab, loadQuota]);
  useEffect(() => { if (job?.kind === 'url' && job.state !== 'running') loadQuota(); }, [job?.state, job?.kind, loadQuota]);

  // 추출 중이면 3초마다 확인, 1초마다 경과 시간
  useEffect(() => {
    if (job?.state !== 'running') return;
    const a = setInterval(() => poll(job.id), 3000);
    const b = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [job, poll]);

  async function pick(f: File | null | undefined) {
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) return setErr(t('참고 이미지는 PNG·JPG·WEBP 만 됩니다.'));
    if (f.size > 10 * 1024 * 1024) return setErr(t('참고 이미지는 10MB 이하여야 합니다.'));
    setErr('');
    setFile(f);
    setJob(null);
    setDraft(null); setWeakOk(false);
    sessionStorage.removeItem(key);
    setPreview(URL.createObjectURL(f));
    setPalette(await paletteOf(f).catch(() => []));
  }

  async function extract() {
    if (!file) return;
    setErr('');
    const fd = new FormData();
    fd.append('image', file);
    fd.append('palette', palette.map((c) => `${c.hex} ${c.pct}%`).join('\n'));
    const r = await fetch('/api/design/from-image', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) return setErr(j.error || t('추출을 시작하지 못했습니다.'));
    sessionStorage.setItem(key, j.job.id);
    setJob(j.job);
    setNow(Date.now());
  }

  async function cancel() {
    if (job) await fetch(`/api/design/${job.id}`, { method: 'DELETE' });
    if (job) poll(job.id);
  }

  async function extractUrl() {
    if (!url.trim()) return setErr(t('사이트 주소를 입력하세요.'));
    setErr('');
    setDraft(null); setWeakOk(false);
    const r = await fetch('/api/design/from-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: url.trim() }) });
    const j = await r.json();
    if (!r.ok) { loadQuota(); return setErr(j.error || t('추출을 시작하지 못했습니다.')); }
    sessionStorage.setItem(key, j.job.id);
    setJob(j.job);
    if (j.quota) setQuota(j.quota);
    setNow(Date.now());
  }

  function switchTab(next: 'image' | 'url') {
    if (next === tab || running) return;
    clear();
    setTab(next);
  }

  function clear() {
    setFile(null); setPreview(null); setPalette([]); setJob(null); setErr('');
    sessionStorage.removeItem(key);
    setDraft(null); setWeakOk(false);
  }

  const running = job?.state === 'running';
  const urlJob = job?.kind === 'url' ? job : null;
  const elapsed = job ? Math.max(0, Math.round((now - new Date(job.startedAt).getTime()) / 1000)) : 0;

  return (
    <div className="dz">
      <div className="dz-head">
        <b>{t('참고 디자인')}</b>
        <span className="muted small">{t('(선택) 색·글꼴·크기·간격 값만 뽑아 반영 — 이 이미지는 결과에 들어가지 않습니다 (넣으려면 "결과에 넣을 이미지")')}</span>
        <span className="grow" />
        {(preview || draft || job) && !running && <button type="button" className="linkbtn small" onClick={clear}>{t('빼기')}</button>}
      </div>
      <div className="dz-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'image'} className={tab === 'image' ? 'on' : ''} disabled={running && tab !== 'image'} onClick={() => switchTab('image')}>{t('이미지')}</button>
        <button type="button" role="tab" aria-selected={tab === 'url'} className={tab === 'url' ? 'on' : ''} disabled={running && tab !== 'url'} onClick={() => switchTab('url')}>{t('사이트 주소')}</button>
      </div>

      {tab === 'url' ? (
        <div className="dz-url">
          <div className="dz-url-row">
            <input
              type="url" inputMode="url" placeholder="https://example.com" value={url} maxLength={2000} disabled={running}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!running) extractUrl(); } }}
            />
            {!running
              ? <button type="button" className="btn ghost sm" onClick={extractUrl} disabled={!url.trim() || quota?.left === 0}>{urlJob ? t('다시 추출') : t('디자인 값 추출')}</button>
              : <button type="button" className="btn ghost sm" onClick={cancel}>{t('취소')}</button>}
          </div>
          <div className="small muted">
            {t('공개된 사이트만 됩니다(내부망·로그인 필요한 페이지 불가). 허용 포트: {p}', { p: ports.length ? ports.join('·') : '…' })}
            {quota && <> · {quota.left > 0 ? t('남은 횟수 {n}번 (10분에 5번)', { n: quota.left }) : t('횟수를 다 썼습니다 — {m}분 뒤 다시', { m: Math.ceil(quota.resetSec / 60) })}</>}
          </div>
          {running && !urlJob?.imageFromUrl && <div className="dz-run small"><span className="pulse">{t('격리된 브라우저로 사이트를 여는 중… {t}', { t: mmss(elapsed) })}</span></div>}
          {/* 12-27 E1: 주소가 이미지면 그 이미지를 비전 모델로 읽음 */}
          {urlJob?.imageFromUrl && (
            <p className="dz-note small">
              🖼 {urlJob.imageFromUrl.type === 'page-image'
                ? t('화면이 거의 이미지 한 장뿐인 페이지라, 페이지 스타일 대신 그 이미지를 분석합니다.')
                : t('이미지 주소라서 페이지 스타일 대신 이미지 자체를 분석합니다.')}
              {urlJob.imageFromUrl.size && <span className="muted"> ({urlJob.imageFromUrl.size[0]}×{urlJob.imageFromUrl.size[1]})</span>}
            </p>
          )}
          {running && urlJob?.imageFromUrl && (
            <div className="dz-run small">
              <span className="pulse">{t('비전 모델이 이미지를 읽는 중… {t}', { t: mmss(elapsed) })}</span>
              <span className="muted">{t('(최대 {n}초 · 화면을 떠나도 계속됩니다)', { n: urlJob.timeout })}</span>
            </div>
          )}
          {urlJob?.state === 'error' && <p className="err small" style={{ margin: 0 }}>{urlJob.error}</p>}
          {urlJob?.state === 'canceled' && <p className="muted small" style={{ margin: 0 }}>{t('추출을 취소했습니다.')}</p>}
          {urlJob?.state === 'done' && (
            <div className="dz-shots">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <a href={`/api/design/${urlJob.id}/image`} target="_blank" rel="noreferrer"><img src={`/api/design/${urlJob.id}/image`} alt={t('사이트 캡처 (넓은 화면)')} className="dz-thumb" /></a>
              {!urlJob.imageFromUrl && (urlJob.shots ?? ['shot-mobile.png']).includes('shot-mobile.png') && (
                // eslint-disable-next-line @next/next/no-img-element
                <a href={`/api/design/${urlJob.id}/image?shot=mobile`} target="_blank" rel="noreferrer"><img src={`/api/design/${urlJob.id}/image?shot=mobile`} alt={t('사이트 캡처 (모바일)')} className="dz-thumb dz-thumb-m" /></a>
              )}
              <div className="small muted dz-shots-meta">
                <div className="mono" style={{ wordBreak: 'break-all' }}>{urlJob.finalUrl || urlJob.url}</div>
                {urlJob.stats && <div>{t('요청 {r}개 · {kb}KB · 차단 {b}개', { r: urlJob.stats.requests, kb: Math.round(urlJob.stats.bytes / 1024), b: urlJob.stats.blocked })}</div>}
              </div>
            </div>
          )}
        </div>
      ) : !preview ? (
        <div
          className={`dz-drop${drag ? ' on' : ''}`} tabIndex={0} role="button"
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click(); }}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]); }}
          onPaste={(e) => { const f = [...e.clipboardData.files][0]; if (f) { e.preventDefault(); pick(f); } }}
        >
          {t('이미지를 끌어다 놓거나, 눌러서 고르거나, 여기를 누른 뒤 붙여넣기(Ctrl+V)')}
          <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
        </div>
      ) : (
        <div className="dz-body">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview} alt={t('참고 이미지')} className="dz-thumb" />
          <div className="dz-side">
            {palette.length > 0 && (
              <div className="dz-swatches">
                {palette.map((c) => <span key={c.hex} className="dz-sw" title={t('픽셀에서 잰 주요 색')}><i style={{ background: c.hex }} /><span className="mono">{c.hex}</span><span className="muted">{c.pct}%</span></span>)}
              </div>
            )}
            {!job && file && <button type="button" className="btn ghost sm" onClick={extract}>{t('디자인 값 추출 (CPU 에서 약 7분)')}</button>}
            {running && (
              <div className="dz-run small">
                <span className="pulse">{t('비전 모델이 이미지를 읽는 중… {t}', { t: mmss(elapsed) })}</span>
                <span className="muted">{t('(최대 {n}초 · 화면을 떠나도 계속됩니다)', { n: job!.timeout })}</span>
                <button type="button" className="btn ghost sm" onClick={cancel}>{t('취소')}</button>
              </div>
            )}
            {job?.freed && job.freed.length > 0 && job.state !== 'error' && (
              <p className="muted small" style={{ margin: 0 }} title={job.freed.join(', ')}>{t('메모리 확보를 위해 다른 모델 {n}개를 내렸습니다.', { n: job.freed.length })}</p>
            )}
            {job?.state === 'error' && (job.errorKind === 'memory' ? (
              <div className="err small">
                <p style={{ margin: 0 }}>{t('메모리 부족으로 비전 모델이 이미지를 처리하지 못했습니다. 잠시 뒤 다시 추출하거나 다른 프로그램을 닫으세요.')}</p>
                {job.busyRun && <p style={{ margin: '2px 0 0' }}>{t('실행이 진행 중이라 코딩 모델을 내리지 못했습니다 — 실행이 끝난 뒤 다시 하세요.')}</p>}
                <p className="muted mono" style={{ margin: '2px 0 0', fontSize: 11 }}>{(job.error ?? '').replace(/^.*\((.*)\)$/, '$1')}</p>
              </div>
            ) : <p className="err small" style={{ margin: 0 }}>{job.error}</p>)}
            {job?.state === 'canceled' && <p className="muted small" style={{ margin: 0 }}>{t('추출을 취소했습니다.')}</p>}
            {job && job.state !== 'running' && job.state !== 'done' && file && <button type="button" className="btn ghost sm" onClick={extract}>{t('다시 추출')}</button>}
          </div>
        </div>
      )}
      {err && <p className="err small" style={{ margin: '6px 0 0' }}>{err}</p>}

      {draft && (
        <div className="dz-result">
          <div className="small muted">{t('추출된 디자인 값 — 틀린 곳은 고친 뒤 실행하세요 ({sec}초 걸림)', { sec: job?.sec ?? '?' })}</div>
          {weak?.weak && (
            <div className="dz-weak small" role="alert">
              <b>⚠️ {t('추출된 값이 거의 없습니다 — {n}줄 중 쓸 만한 값이 {u}줄뿐입니다', { n: weak.total, u: weak.useful })}</b>
              <span>{t('몇 안 되는 값(예: 배경색 하나)이 결과 전체 분위기를 바꿀 수 있어 지금은 반영하지 않습니다. 값을 직접 채우거나, 다른 이미지·주소로 다시 추출하세요.')}</span>
              <label className="dz-weak-ok"><input type="checkbox" checked={weakOk} onChange={(e) => setWeakOk(e.target.checked)} /> {t('그래도 이 값으로 반영')}</label>
            </div>
          )}
          {urlJob && !urlJob.imageFromUrl && <div className="small muted">{t('사이트 주소에서는 화면에 실제 적용된 스타일을 재므로 색·크기가 이미지보다 정확합니다. 분위기·레이아웃은 자동 판정이라 확인하세요.')}</div>}
          {editing && <div className="small muted">{t('이어서 수정에서는 기존 구조를 지키려고 "레이아웃"·"구성 요소 모양"·"내용 구조" 줄은 모델에 넘기지 않습니다.')}</div>}
          <Swatches text={draft.text} />
          <textarea value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} rows={8} maxLength={4000} className="mono dz-text" />
        </div>
      )}
    </div>
  );
}
