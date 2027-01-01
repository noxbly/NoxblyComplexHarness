'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import DesignPresetPicker from '@/components/DesignPresetPicker';
import ImageEditDialog, { type EditTarget } from '@/components/ImageEditDialog';
import { useT } from '@/components/I18nProvider';
import { presetById } from '@/lib/design-presets';

/**
 * 디자인 (2026-12-28, 1단계 — 사용자 결정: 기본 모델 SD-Turbo + Z-Image Turbo, 모델 받기는 화면에서)
 * 설명 → (영어 프롬프트로 다듬기) → 빠른 시안(SD-Turbo 여러 장) → 고른 것을 고품질(Z-Image Turbo)로 다시 그리기 → 결과에 넣을 이미지로.
 * 서버: /api/images (lib/image-jobs.ts·image-gen.ts). 엔진·모델 준비는 맨 위 카드(전체 관리자).
 * 2단계(12-28): 참고 이미지(올리기·끌어다 놓기·붙여넣기·갤러리 '참고로 쓰기') + 참고 정도 3가지 → img2img,
 *   '고품질로'는 시안을 참고 이미지로 넘겨 구도 유지, 디자인 프리셋(프롬프트 화면과 같은 6종)을 화풍으로 붙이고 '결과에 넣을 이미지로' 때 함께 넘김.
 * 올린 사진(12-28): '📤 사진 올려 수정·지우기' — 브라우저가 긴 변 1024 이하 PNG 로 바꿔 보내면 서버가 64px 단위로 맞춰 갤러리 '올린 사진' 작업으로 넣고, 바로 이어서 수정 창(지우기 모델이 있으면 지우기 탭)을 엶.
 * 3단계(12-28): 그림마다 '✏️ 수정' → 이어서 수정 창(전체 다시 그리기·칠한 곳만 다시 그리기, components/ImageEditDialog.tsx),
 *   수정한 작업에는 수정 기록(원본 › 수정 1 › … 지금)과 '수정 전 보기'(누르고 있는 동안 원본).
 */
interface Img { file: string; seed: number; sec: number; bytes: number; }
interface Job {
  id: string; by: string; createdAt: string; startedAt?: string; endedAt?: string; state: 'queued' | 'running' | 'done' | 'error' | 'canceled';
  prompt: string; promptEn: string | null; promptAuto: boolean; quality: 'draft' | 'final'; model: string; size: string; width: number; height: number;
  seed: number; count: number; fromJob?: string | null; fromIndex?: number | null; stage?: string; step?: number; steps?: number; current?: number;
  images: Img[]; error?: string; sec?: number; freed?: string[];
  ref?: { file: string; w: number; h: number; from?: string | null; name?: string | null } | null; strength?: number | null; preset?: string | null;
  uploaded?: { name: string | null; w0: number; h0: number; desc?: string | null } | null;
  upscale?: { scale: 2 | 4 } | null;
  parent?: string | null; edit?: { kind: 'whole' | 'mask' | 'erase'; instruction: string } | null; mask?: string | null; maskPct?: number | null; strengthAuto?: boolean; scene?: string | null;
}
/** 참고 이미지 — 올린 그림(브라우저에서 긴 변 1024px JPEG 로 줄여 보냄) 또는 갤러리 그림 */
type Ref = { kind: 'upload'; data: string; name: string; url: string; w: number; h: number } | { kind: 'image'; from: string; url: string; w: number; h: number };
const STRENGTH_LABEL: Record<string, string> = { close: '구도·색 거의 그대로', normal: '보통', loose: '분위기만' };
const FINAL_FROM_DRAFT_STRENGTH = 0.7;   // lib/image-jobs.ts 와 같은 값 — 시안 구도는 살리고 세부는 새로
const strengthKey = (v: number | null | undefined) => (v == null ? '' : v <= 0.45 ? 'close' : v >= 0.75 ? 'loose' : 'normal');

/** 올린 사진 → 긴 변 1024px 이하 PNG data URL (투명 부분은 흰색, 서버가 64px 단위로 자름) */
async function toPng(file: File): Promise<{ data: string; w: number; h: number; ow: number; oh: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('bad')); i.src = url; });
    const k = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)); const h = Math.max(1, Math.round(img.naturalHeight * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
    return { data: c.toDataURL('image/png'), w, h, ow: img.naturalWidth, oh: img.naturalHeight };
  } finally { URL.revokeObjectURL(url); }
}

/** 그림 파일 → 긴 변 1024px JPEG data URL (투명 부분은 흰색) */
async function shrink(file: File): Promise<{ data: string; w: number; h: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('bad')); i.src = url; });
    const k = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)); const h = Math.max(1, Math.round(img.naturalHeight * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
    return { data: c.toDataURL('image/jpeg', 0.92), w, h };
  } finally { URL.revokeObjectURL(url); }
}
interface Setup {
  dir: string; dirFromConfig: boolean; engine: { ready: boolean; path?: string; backend?: string };
  models: { id: string; label: string; role: string; card: string; gb: number; ready: boolean; have: number }[];
  download: { what: string; state: string; file?: string; got: number; total: number; error?: string } | null;
}
interface Data { jobs: Job[]; othersActive?: number; setup: Setup; runsBusy: boolean; assistBusy?: boolean; full: boolean; sizes: Record<string, { label: string; w: number; h: number }>; strengths: Record<string, number>; editStrengths: Record<string, number>; }

const fileUrl = (id: string, f: string, dl = false) => `/api/images/${id}/file?name=${encodeURIComponent(f)}${dl ? '&download=1' : ''}`;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.max(0, s) % 60).padStart(2, '0')}`;

export default function DesignPage() {
  const t = useT();
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [prompt, setPrompt] = useState('');
  const [promptEn, setPromptEn] = useState('');
  // 12-28: 접힌 영어 칸에 글이 남아 있으면 한국어 설명 대신 그 영어로 그려짐('블랙홀을 그려죠' → 남아 있던 'remove the black outer garment' 문장으로 그림) → 글이 있으면 펼쳐 두고 경고
  const [enOpen, setEnOpen] = useState(false);
  const enFilled = promptEn.trim().length > 0;
  const [quality, setQuality] = useState<'draft' | 'final'>('draft');
  const [size, setSize] = useState('wide');
  const [busy, setBusy] = useState(false);
  const [dir, setDir] = useState('');
  const [now, setNow] = useState(Date.now());
  const [ref, setRef] = useState<Ref | null>(null);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [editKind, setEditKind] = useState<'whole' | 'mask' | 'erase'>('whole');
  const [upDrag, setUpDrag] = useState(false);
  const upRef = useRef<HTMLInputElement>(null);
  const [before, setBefore] = useState<string | null>(null);   // 누르고 있는 동안 수정 전 그림을 보여 줄 작업 id
  const [strength, setStrength] = useState<'close' | 'normal' | 'loose'>('normal');
  const [preset, setPreset] = useState('');
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  // 참고 이미지가 들어오면 크기를 '참고 이미지 비율'로, 빠지면 원래 기본으로
  const putRef = (r: Ref | null) => {
    setRef((old) => { if (old?.kind === 'upload' && old.url !== r?.url) URL.revokeObjectURL(old.url); return r; });
    setSize((cur) => (r ? 'ref' : cur === 'ref' ? 'wide' : cur));
  };
  async function addFile(f: File | undefined | null) {
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { setErr(t('참고 이미지는 PNG·JPG·WEBP 만 됩니다.')); return; }
    if (f.size > 20 * 1024 * 1024) { setErr(t('참고 이미지가 너무 큽니다(20MB 까지).')); return; }
    try {
      const s = await shrink(f);
      setErr('');
      putRef({ kind: 'upload', data: s.data, name: f.name, url: URL.createObjectURL(f), w: s.w, h: s.h });
    } catch { setErr(t('이미지를 읽지 못했습니다.')); }
  }
  // 화면 어디서든 그림을 붙여넣으면 참고 이미지로 (글자 붙여넣기는 그대로)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); void addFile(f); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async () => {
    const r = await fetch('/api/images', { cache: 'no-store' }).catch(() => null);
    if (!r) return;
    const j = await r.json();
    if (r.ok) { setD(j); setDir((x) => x || j.setup.dir); } else setErr(j.error || t('불러오지 못했습니다.'));
  }, [t]);
  useEffect(() => { void load(); }, [load]);
  const active = d?.jobs.some((j) => j.state === 'queued' || j.state === 'running') || d?.setup.download?.state === 'running';
  useEffect(() => {
    if (!active) return;
    const a = setInterval(() => void load(), 3000);
    const b = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [active, load]);

  async function post(url: string, body: unknown, method = 'POST') {
    setErr('');
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setErr(j.error || t('요청에 실패했습니다.'));
    await load();
    return r.ok;
  }
  async function create(extra: Record<string, unknown> = {}) {
    setBusy(true);
    const r = ref ? (ref.kind === 'upload' ? { refData: ref.data, refName: ref.name } : { refFrom: ref.from }) : {};
    try {
      await post('/api/images', { prompt, promptEn: promptEn.trim() || null, quality, size, preset: preset || null, ...r, strength: ref ? d?.strengths?.[strength] ?? null : null, ...extra });
    } finally { setBusy(false); }
  }
  // 시안 → 고품질: 시안을 참고 이미지로 넘겨 구도를 살림(같은 설명·프리셋·seed)
  // 12-28 올린 사진 → 갤러리 작업 → 바로 이어서 수정 창
  async function uploadPhoto(f: File | undefined | null) {
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { setErr(t('PNG·JPG·WEBP 사진만 올릴 수 있습니다.')); return; }
    if (f.size > 30 * 1024 * 1024) { setErr(t('사진이 너무 큽니다(30MB 까지).')); return; }
    setBusy(true); setErr('');
    try {
      const p = await toPng(f);
      const r = await fetch('/api/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ upload: p.data, name: f.name, ow: p.ow, oh: p.oh }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error || t('요청에 실패했습니다.')); return; }
      await load();
      const job = j.job as Job;
      setEditKind(modelReady('inpaint') ? 'erase' : 'whole');
      setEditing({ jobId: job.id, file: 'img-1.png', url: fileUrl(job.id, 'img-1.png'), width: job.width, height: job.height, quality: job.quality, uploaded: true, desc: null });
    } catch { setErr(t('이미지를 읽지 못했습니다.')); } finally { setBusy(false); }
  }

  const redrawFinal = (j: Job, im: Img, idx: number) => {
    setBusy(true);
    // 수정한 시안이면 지시만이 아니라 수정 뒤 그림 전체 설명(scene)으로. 올린 사진은 설명이 없으니(파일 이름뿐) 그대로 다듬게
    if (j.uploaded && !j.edit) {
      void post('/api/images', { prompt: '', promptEn: null, quality: 'final', size: 'ref', seed: im.seed, count: 1, fromJob: j.id, fromIndex: idx,
        refFrom: `${j.id}/${im.file}`, strength: FINAL_FROM_DRAFT_STRENGTH, preset: null }).finally(() => setBusy(false));
      return;
    }
    void post('/api/images', { prompt: j.prompt, promptEn: j.edit ? j.scene ?? j.promptEn : j.promptEn, quality: 'final', size: j.size, seed: im.seed, count: 1, fromJob: j.id, fromIndex: idx,
      refFrom: `${j.id}/${im.file}`, strength: FINAL_FROM_DRAFT_STRENGTH, preset: j.preset ?? null }).finally(() => setBusy(false));
  };
  // 수정 기록: parent 를 따라 올라가며(목록에 있는 만큼, 최대 8) — [가장 처음, …, 바로 전]
  const history = (j: Job) => {
    const out: { id: string; file: string; label: string }[] = [];
    let p = j.parent;
    while (p && out.length < 8) {
      const [pid, pf] = p.split('/');
      const pj = d?.jobs.find((x) => x.id === pid);
      out.unshift({ id: pid, file: pf, label: pj?.edit?.instruction ?? pj?.prompt ?? pj?.promptEn ?? '' });
      p = pj?.parent ?? null;
    }
    return out;
  };
  const pickAsRef = (j: Job, file: string) => {
    putRef({ kind: 'image', from: `${j.id}/${file}`, url: fileUrl(j.id, file), w: j.width, h: j.height });
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const S = d?.setup;
  const ready = !!S?.engine.ready && !!S?.models.some((m) => m.ready);
  const modelReady = (id: string) => !!S?.models.find((m) => m.id === id)?.ready;
  const dl = S?.download;
  const mac = S?.engine.backend === 'metal';   // 예상 시간 문구를 Mac 실측으로
  const stageText = (j: Job) => {
    if (j.state === 'queued') return d?.runsBusy ? t('코딩 실행이 끝나기를 기다리는 중…') : d?.assistBusy ? t('코드 어시스턴트가 답을 마치기를 기다리는 중…') : d?.othersActive ? t('다른 관리자의 이미지 작업 {n}건을 기다리는 중…', { n: d.othersActive }) : t('대기 중…');
    if (j.stage === 'prompt') return t('설명을 영어 프롬프트로 다듬는 중…');
    if (j.stage === 'memory') return t('메모리 확보 중(코딩 모델 내리기)…');
    if (j.upscale) return j.stage === 'finish' ? t('2배 크기로 맞추는 중…') : t('키우는 중(4배, 조각마다)…');
    // sd-cli 는 단계 진행을 끝에 한꺼번에 내보내서(파이프일 때) 그리는 중엔 몇 번째 그림인지만
    if (j.stage === 'draw') return j.step ? t('{n}/{c}번째 그림 · {s}/{t}단계', { n: j.current ?? 1, c: j.count, s: j.step, t: j.steps ?? 0 }) : t('{n}/{c}번째 그림 그리는 중…', { n: j.current ?? 1, c: j.count });
    return t('진행 중…');
  };

  return (
    <div className="dg">
      <div className="card">
        <h2 style={{ margin: 0 }}>🎨 {t('디자인')}</h2>
        <p className="hint" style={{ margin: '4px 0 0' }}>{t('설명으로 이미지를 만듭니다 — 빠른 시안 여러 장을 보고, 마음에 드는 것을 고품질로 다시 그린 뒤 프롬프트 작업의 "결과에 넣을 이미지"로 보낼 수 있습니다. 모두 이 PC 에서 그립니다.')}</p>
      </div>

      {/* 준비: 엔진·모델 */}
      {S && (
        <details className="card dg-setup" open={!ready}>
          <summary><b>{t('준비')}</b> <span className="muted small">{ready ? t('엔진·모델 준비됨') : t('엔진과 모델을 먼저 받으세요')}</span></summary>
          <div className="dg-setup-row">
            <span className="small">{t('엔진·모델 폴더')}</span>
            <input type="text" value={dir} onChange={(e) => setDir(e.target.value)} disabled={!d?.full} className="mono" />
            {d?.full && <button type="button" className="btn ghost sm" onClick={() => void post('/api/images/setup', { action: 'dir', dir: dir.trim() || null })}>{t('저장')}</button>}
          </div>
          <ul className="dg-list">
            <li>
              <b>{t('엔진')}</b> <span className="muted small">stable-diffusion.cpp</span>
              {S.engine.ready
                ? <span className="ok small">✓ {t('준비됨')} ({S.engine.backend})</span>
                : d?.full && <button type="button" className="btn sm" disabled={dl?.state === 'running'} onClick={() => void post('/api/images/setup', { action: 'download', what: 'engine' })}>{t('엔진 받기')}</button>}
            </li>
            {S.models.map((m) => (
              <li key={m.id}>
                <b>{m.label}</b> <span className="muted small">{t(m.role)} · {m.gb}GB</span>
                <a className="small" href={m.card} target="_blank" rel="noreferrer">{t('모델 카드·라이선스')} ↗</a>
                {m.ready
                  ? <span className="ok small">✓ {t('준비됨')}</span>
                  : d?.full && <button type="button" className="btn sm" disabled={dl?.state === 'running'} onClick={() => void post('/api/images/setup', { action: 'download', what: m.id })}>{m.have > 0 ? t('이어 받기 ({p}%)', { p: m.have }) : t('받기')}</button>}
              </li>
            ))}
          </ul>
          {dl && (dl.state === 'running' || dl.state === 'error') && (
            <div className="dg-dl small">
              {dl.state === 'running' ? (
                <>
                  <span>{t('받는 중')}: {dl.file ?? dl.what} — {(dl.got / 1e9).toFixed(2)} / {(dl.total / 1e9).toFixed(2)}GB</span>
                  <div className="dg-bar"><i style={{ width: `${dl.total ? Math.min(100, (dl.got / dl.total) * 100) : 0}%` }} /></div>
                  {d?.full && <button type="button" className="linkbtn small" onClick={() => void post('/api/images/setup', { action: 'cancel' })}>{t('취소')}</button>}
                </>
              ) : <span className="err">{dl.error}</span>}
            </div>
          )}
          {!d?.full && !ready && <p className="muted small" style={{ margin: 0 }}>{t('엔진·모델 받기는 전체 관리자만 할 수 있습니다.')}</p>}
          <p className="muted small" style={{ margin: 0 }}>{t('⚠️ 상업적으로 쓰기 전에 각 모델 카드의 라이선스를 확인하세요. 생성 중에는 메모리를 4.5~6GB 쓰고, 코딩 실행과 번갈아 돕니다.')}</p>
        </details>
      )}

      {/* 만들기 */}
      <div className="card dg-form" ref={formRef}>
        <label className="small" htmlFor="dg-prompt"><b>{t('무엇을 그릴까요')}</b></label>
        <textarea id="dg-prompt" rows={3} maxLength={1000} value={prompt} onChange={(e) => setPrompt(e.target.value)}
                  placeholder={t('예: 야자수가 있는 바닷가 카페 테라스, 아침 햇살, 사진처럼')} />
        <details open={enOpen || enFilled} onToggle={(e) => setEnOpen((e.currentTarget as HTMLDetailsElement).open)}>
          <summary className="small muted">{t('영어 프롬프트 직접 쓰기 (비우면 설명을 자동으로 다듬음)')}{enFilled && <b className="dg-en-on"> · {t('내용 있음')}</b>}</summary>
          <textarea rows={2} maxLength={1000} value={promptEn} onChange={(e) => setPromptEn(e.target.value)} placeholder="a cozy beach cafe terrace, palm trees, morning sunlight, photorealistic" />
        </details>
        {/* 2단계: 참고 이미지 */}
        <div className="dg-ref">
          <div className="dz-head"><b>🖼 {t('참고 이미지')}</b> <span className="muted small">{t('(선택) 이 그림의 구도·색을 따라 새로 그립니다')}</span></div>
          {ref ? (
            <div className="dg-ref-body">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={ref.url} alt={t('참고 이미지')} className="dz-thumb" />
              <div className="dz-side">
                <span className="small">{ref.kind === 'upload' ? ref.name : t('갤러리 그림')} · {ref.w}×{ref.h}</span>
                <div className="seg" role="radiogroup" aria-label={t('참고 정도')}>
                  {(['close', 'normal', 'loose'] as const).map((k) => (
                    <button key={k} type="button" role="radio" aria-checked={strength === k} className={strength === k ? 'on' : ''} onClick={() => setStrength(k)}>{t(STRENGTH_LABEL[k])}</button>
                  ))}
                </div>
                <span className="muted small">{strength === 'close' ? t('배치·색을 거의 그대로 두고 조금만 바꿉니다.') : strength === 'loose' ? t('색·분위기 정도만 따르고 설명대로 많이 바꿉니다.') : t('구도는 따르고 설명에 맞게 바꿉니다.')}</span>
                <button type="button" className="linkbtn small" onClick={() => putRef(null)}>{t('빼기')}</button>
              </div>
            </div>
          ) : (
            <div className={`dz-drop${drag ? ' on' : ''}`} tabIndex={0} role="button"
                 onClick={() => fileRef.current?.click()}
                 onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileRef.current?.click(); }}
                 onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
                 onDragLeave={() => setDrag(false)}
                 onDrop={(e) => { e.preventDefault(); setDrag(false); void addFile(e.dataTransfer.files[0]); }}>
              {t('그림을 끌어다 놓거나, 눌러서 고르거나, 붙여넣기 — PNG·JPG·WEBP. 아래 갤러리의 "참고로 쓰기"도 됩니다')}
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { void addFile(e.target.files?.[0]); e.target.value = ''; }} />
            </div>
          )}
          <p className="muted small" style={{ margin: 0 }}>{t('⚠️ 실존 인물 사진·남의 작품을 흉내 내는 데 쓰지 마세요.')}</p>
        </div>
        <DesignPresetPicker value={preset} onChange={setPreset} hint={t('(선택) 고르면 그 색·분위기로 그리고, "결과에 넣을 이미지로" 때 프롬프트 화면에도 같은 프리셋이 들어갑니다')} />
        <div className="dg-opts">
          <div className="seg" role="radiogroup" aria-label={t('품질')}>
            <button type="button" role="radio" aria-checked={quality === 'draft'} className={quality === 'draft' ? 'on' : ''} onClick={() => setQuality('draft')} disabled={!modelReady('sdturbo')}>
              {t('빠른 시안 4장')} <span className="muted small">SD-Turbo</span>
            </button>
            <button type="button" role="radio" aria-checked={quality === 'final'} className={quality === 'final' ? 'on' : ''} onClick={() => setQuality('final')} disabled={!modelReady('zimage')}>
              {t('고품질 1장')} <span className="muted small">Z-Image</span>
            </button>
          </div>
          <select value={size} onChange={(e) => setSize(e.target.value)} aria-label={t('크기')}>
            {ref && <option value="ref">{t('참고 이미지 비율')}</option>}
            {d && Object.entries(d.sizes).map(([k, v]) => <option key={k} value={k}>{t(v.label)} · {v.w}×{v.h}</option>)}
          </select>
          <button type="button" className="btn primary" disabled={busy || !ready || (!prompt.trim() && !promptEn.trim() && !ref && !preset)} onClick={() => void create()}>{t('그리기')}</button>
        </div>
        {enFilled && prompt.trim() && (
          <p className="dz-weak small" style={{ margin: 0 }}>
            {t('⚠️ "영어 프롬프트" 칸에 글이 있어 위 한국어 설명은 쓰지 않고 그 영어 문장으로 그립니다.')}{' '}
            <button type="button" className="linkbtn" onClick={() => setPromptEn('')}>{t('영어 칸 비우기')}</button>
          </p>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          {quality === 'draft' ? mac ? t('시안은 긴 변 512px 로 줄여 4장을 약 30초에 그립니다(Mac M2 Pro 기준). 마음에 드는 것을 골라 고품질로 다시 그리세요.')
            : t('시안은 긴 변 512px 로 줄여 장당 약 30초에 그립니다(이 PC 기준). 마음에 드는 것을 골라 고품질로 다시 그리세요.')
            : mac ? t('고품질은 512px 약 50초, 1024×576 약 1분 40초 걸립니다(Mac M2 Pro 기준).')
            : t('고품질은 512px 약 3분, 1024×576 약 7분 걸립니다(이 PC 기준).')}
          {ref && ' ' + t('참고 이미지가 있으면 덜 다시 그려서 조금 더 빠릅니다.')}
        </p>
        {err && <p className="err small" style={{ margin: 0 }}>{err}</p>}
      </div>

      {/* 12-28 올린 사진 바로 수정·지우기 */}
      {d && (
        <div className={`card dg-upload${upDrag ? ' on' : ''}`}
             onDragOver={(e) => { e.preventDefault(); setUpDrag(true); }} onDragLeave={() => setUpDrag(false)}
             onDrop={(e) => { e.preventDefault(); setUpDrag(false); void uploadPhoto(e.dataTransfer.files[0]); }}>
          <div>
            <b>📤 {t('사진 올려 수정·지우기')}</b>
            <p className="muted small" style={{ margin: '2px 0 0' }}>{t('가진 사진을 올리면 갤러리에 넣고 바로 수정 창을 엽니다 — 사람·글자·물건 지우기, 칠한 곳만 다시 그리기, 전체 분위기 바꾸기. 긴 변 1024px 로 줄이고 64px 단위로 가장자리를 조금 자릅니다.')}</p>
            <p className="muted small" style={{ margin: '2px 0 0' }}>{t('⚠️ 실존 인물 사진·남의 작품을 흉내 내는 데 쓰지 마세요.')}</p>
          </div>
          <button type="button" className="btn" disabled={busy || !S?.engine.ready} onClick={() => upRef.current?.click()}>{t('사진 고르기')}</button>
          <input ref={upRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { void uploadPhoto(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      )}

      {/* 갤러리 */}
      {d && d.jobs.length === 0 && <div className="card muted small">{t('아직 만든 이미지가 없습니다.')} {t('내가 만든 그림만 보입니다.')}</div>}
      {d && d.jobs.length > 0 && <p className="muted small dg-own" style={{ margin: '0 2px' }}>🔒 {t('내가 만든 그림만 보입니다.')}</p>}
      {d?.jobs.map((j) => {
        const running = j.state === 'running' || j.state === 'queued';
        const el = j.startedAt ? Math.round(((j.endedAt ? new Date(j.endedAt).getTime() : now) - new Date(j.startedAt).getTime()) / 1000) : 0;
        return (
          <div key={j.id} className="card dg-job">
            <div className="dg-job-head">
              <span className={`badge ${j.state === 'done' ? 'ok' : j.state === 'error' ? 'bad' : running ? 'run' : ''}`}>
                {j.state === 'done' ? t('완료') : j.state === 'error' ? t('실패') : j.state === 'canceled' ? t('취소됨') : running ? t('진행 중') : j.state}
              </span>
              <b className="dg-prompt">{j.upscale ? `⬆ ${t('{s}배로 키움', { s: j.upscale.scale })}` : j.uploaded ? `📤 ${t('올린 사진')}${j.uploaded.name ? ` · ${j.uploaded.name}` : ''}` : j.edit?.kind === 'erase' ? `🧽 ${t('칠한 곳 지우기')}` : <>{j.edit ? '✏️ ' : ''}{j.prompt || j.promptEn || t('참고 이미지·프리셋으로 그림')}</>}</b>
              <span className="muted small">{j.uploaded || j.upscale ? '' : `${j.quality === 'final' ? t('고품질') : t('시안')} · `}{j.width}×{j.height} · {j.uploaded ? `${t('원래')} ${j.uploaded.w0}×${j.uploaded.h0}` : j.model === 'zimage' ? 'Z-Image' : j.model === 'inpaint' ? 'SD 1.5 Inpainting' : j.model === 'upscale' ? 'Real-ESRGAN' : 'SD-Turbo'}{j.sec ? ` · ${mmss(j.sec)}` : running && el ? ` · ${mmss(el)}` : ''}</span>
              <span className="grow" />
              <button type="button" className="linkbtn small" onClick={() => { if (running || confirm(t('이 이미지 작업을 지울까요?'))) void post(`/api/images/${j.id}`, undefined, 'DELETE'); }}>{running ? t('취소') : t('지우기')}</button>
            </div>
            {j.edit?.kind !== 'erase' && j.prompt && j.promptEn && j.promptEn !== j.prompt && <div className="muted small mono dg-en" title={t('그릴 때 쓴 영어 프롬프트')}>{j.promptAuto ? '🔤 ' : !j.edit ? `✍️ ${t('직접 쓴 영어')}: ` : ''}{j.promptEn}</div>}
            {j.edit && j.parent && (
              <div className="dg-meta small muted">
                <span>{j.edit.kind === 'erase' ? `🧽 ${t('칠한 곳 지움 ({p}%)', { p: j.maskPct ?? 0 })}` : j.edit.kind === 'mask' ? `${t('칠한 곳만 다시 그림 ({p}%)', { p: j.maskPct ?? 0 })} · ${t((j.strength ?? 0.9) >= 0.85 ? '새로 그려 넣기' : '자연스럽게 섞기')}` : t('전체 다시 그림 · {a}', { a: t((j.strength ?? 0.5) <= 0.4 ? '조금' : (j.strength ?? 0.5) >= 0.65 ? '많이' : '보통') })}</span>
                {j.strengthAuto && <span title={t('시간대·계절·날씨를 바꾸는 지시는 "보통"으로는 거의 안 바뀌어 "많이"로 그렸습니다')}>ℹ️ {t('자동으로 "많이"')}</span>}
                <span className="dg-hist" aria-label={t('수정 기록')}>
                  {history(j).map((h, k) => (
                    <a key={`${h.id}-${k}`} href={fileUrl(h.id, h.file)} target="_blank" rel="noreferrer" title={h.label}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={fileUrl(h.id, h.file)} alt={k === 0 ? t('원본') : t('수정 {n}', { n: k })} />
                    </a>
                  ))}
                  <span>› {t('지금')}</span>
                </span>
                {j.images.length > 0 && (
                  <button type="button" className="btn ghost sm dg-before" aria-pressed={before === j.id}
                          onPointerDown={() => setBefore(j.id)} onPointerUp={() => setBefore(null)} onPointerLeave={() => setBefore((b) => (b === j.id ? null : b))}
                          onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') setBefore(j.id); }} onKeyUp={() => setBefore(null)} onBlur={() => setBefore(null)}>
                    {t('수정 전 보기 (누르고 있기)')}
                  </button>
                )}
                {j.preset && <span>🎨 {t(presetById(j.preset)?.name ?? j.preset)}</span>}
              </div>
            )}
            {j.upscale && j.ref && (
              <div className="dg-meta small muted">
                <span className="dg-meta-ref">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={fileUrl(j.id, j.ref.file)} alt={t('원본')} />
                  {t('원본 {w}×{h} → {s}배', { w: j.ref.w, h: j.ref.h, s: j.upscale.scale })}
                </span>
                <span>{t('키운 그림은 내보내기용 — 수정·지우기는 키우기 전 그림에서')}</span>
              </div>
            )}
            {!j.edit && !j.upscale && (j.ref || j.preset) && (
              <div className="dg-meta small muted">
                {j.ref && (
                  <span className="dg-meta-ref">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={fileUrl(j.id, j.ref.file)} alt={t('참고 이미지')} />
                    {j.fromJob ? t('시안 구도 유지') : `${t('참고 이미지')} · ${t(STRENGTH_LABEL[strengthKey(j.strength)] ?? '보통')}`}
                  </span>
                )}
                {j.preset && <span>🎨 {t(presetById(j.preset)?.name ?? j.preset)}</span>}
              </div>
            )}
            {running && <div className="small dg-stage"><span className="pulse">{stageText(j)}</span></div>}
            {j.error && <p className="err small" style={{ margin: 0 }}>{j.error}</p>}
            {j.images.length > 0 && (
              <div className="dg-grid">
                {j.images.map((im, i) => (
                  <figure key={im.file}>
                    <a href={fileUrl(j.id, im.file)} target="_blank" rel="noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={before === j.id && j.ref ? fileUrl(j.id, j.ref.file) : fileUrl(j.id, im.file)} alt={j.prompt} loading="lazy" style={{ aspectRatio: `${j.width} / ${j.height}` }} />
                    </a>
                    <figcaption className="small">
                      <span className="muted">{j.upscale || j.uploaded ? (j.upscale ? `${im.sec}${t('초')}` : '') : `seed ${im.seed} · ${im.sec}${t('초')}`}</span>
                      {j.upscale ? (
                        <>
                          {im.bytes <= 5 * 1024 * 1024 && <Link href={`/?asset=${encodeURIComponent(`${j.id}/${im.file}`)}`}>{t('결과에 넣을 이미지로')}</Link>}
                          <a href={fileUrl(j.id, im.file, true)}>{t('받기')} ({(im.bytes / 1024 / 1024).toFixed(1)}MB)</a>
                        </>
                      ) : (<>
                      {j.quality === 'draft' && modelReady('zimage') && <button type="button" className="linkbtn" disabled={busy} title={t('시안의 구도를 살려 고품질로 다시 그립니다')} onClick={() => redrawFinal(j, im, i)}>{t('고품질로')}</button>}
                      <button type="button" className="linkbtn" onClick={() => setEditing({ jobId: j.id, file: im.file, url: fileUrl(j.id, im.file), width: j.width, height: j.height, quality: j.quality, uploaded: !!j.uploaded && !j.edit, desc: j.uploaded?.desc ?? null })}>✏️ {t('수정')}</button>
                      <button type="button" className="linkbtn" onClick={() => pickAsRef(j, im.file)}>{t('참고로 쓰기')}</button>
                      <Link href={`/?asset=${encodeURIComponent(`${j.id}/${im.file}`)}${j.preset ? `&preset=${encodeURIComponent(j.preset)}` : ''}`}>{t('결과에 넣을 이미지로')}</Link>
                      <a href={fileUrl(j.id, im.file, true)}>{t('받기')}</a>
                      {modelReady('upscale') && Math.max(j.width, j.height) <= 1024 && (
                        <span className="dg-up">⬆ {t('키우기')}
                          <button type="button" className="linkbtn" disabled={busy} onClick={() => void post('/api/images', { upscale: `${j.id}/${im.file}`, scale: 2 })}>2×</button>
                          <button type="button" className="linkbtn" disabled={busy} onClick={() => void post('/api/images', { upscale: `${j.id}/${im.file}`, scale: 4 })}>4×</button>
                        </span>
                      )}
                      </>)}
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {editing && d && (
        <ImageEditDialog key={`${editing.jobId}-${editKind}`} target={editing} strengths={d.editStrengths} busy={busy} eraseReady={modelReady('inpaint')} mac={mac} initialKind={editKind} onClose={() => { setEditing(null); setEditKind('whole'); }}
                         onSubmit={async (body) => { setBusy(true); try { const ok = await post('/api/images', body); if (ok) window.scrollTo({ top: formRef.current ? formRef.current.offsetTop + formRef.current.offsetHeight : 0, behavior: 'smooth' }); return ok; } finally { setBusy(false); } }} />
      )}
    </div>
  );
}
