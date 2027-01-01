'use client';

/**
 * 디자인 3단계(2026-12-28) — 이어서 수정 창
 * 전체 다시 그리기: 새 지시 + 바꾸는 정도(조금·보통·많이) → 같은 모델·크기로 img2img
 * 칠한 곳만 다시 그리기: 그림 위에 붓으로 칠함(지우개·되돌리기·모두 지우기) → 원본과 같은 크기의 PNG 마스크(칠한 곳 = 불투명)를 서버로.
 *   서버가 칠한 곳 바깥은 원본 픽셀 그대로 두고 경계를 흐려 섞음(lib/image-jobs.ts maskFiles·composite).
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from './I18nProvider';

export interface EditTarget { jobId: string; file: string; url: string; width: number; height: number; quality: 'draft' | 'final';
  /** 올린 사진(아직 수정 안 한 것) — 설명 칸을 보여 줌, desc 는 전에 적은 설명 */
  uploaded?: boolean; desc?: string | null; }

export default function ImageEditDialog({ target, strengths, busy, onClose, onSubmit, eraseReady = false, mac = false, initialKind = 'whole' }: {
  target: EditTarget;
  /** 처음 열 탭 — 올린 사진은 '칠한 곳 지우기'로(12-28) */
  initialKind?: 'whole' | 'mask' | 'erase';
  /** 12-28: '칠한 곳 지우기' 모델(SD 1.5 Inpainting)을 받았는지 */
  eraseReady?: boolean;
  /** 엔진이 Metal(Mac) — 예상 시간을 Mac 실측으로(2027-01-01) */
  mac?: boolean;
  strengths: Record<string, number>;
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const t = useT();
  const [kind, setKind] = useState<'whole' | 'mask' | 'erase'>(initialKind);
  const paint = kind !== 'whole';   // 칠한 곳만·지우기는 붓을 씀
  const [text, setText] = useState('');
  const [desc, setDesc] = useState(target.desc ?? '');
  const [amount, setAmount] = useState<'little' | 'normal' | 'much'>('normal');
  const [maskMode, setMaskMode] = useState<'new' | 'blend'>('new');
  const [tool, setTool] = useState<'brush' | 'eraser'>('brush');
  const [size, setSize] = useState(5);   // 긴 변의 %
  const [pct, setPct] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const undo = useRef<ImageData[]>([]);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [undoN, setUndoN] = useState(0);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const ctx = () => canvas.current?.getContext('2d', { willReadFrequently: true }) ?? null;
  const measure = () => {
    const c = ctx(); if (!c) return;
    const d = c.getImageData(0, 0, target.width, target.height).data;
    let n = 0; let all = 0;
    for (let i = 3; i < d.length; i += 16) { all++; if (d[i] > 127) n++; }
    setPct(all ? Math.round((n / all) * 1000) / 10 : 0);
  };
  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * target.width) / r.width, y: ((e.clientY - r.top) * target.height) / r.height };
  };
  const stroke = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const c = ctx(); if (!c) return;
    c.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
    c.strokeStyle = 'rgba(255,40,40,1)'; c.fillStyle = 'rgba(255,40,40,1)';
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.lineWidth = (Math.max(target.width, target.height) * size) / 100;
    c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x + 0.01, b.y); c.stroke();
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = ctx(); if (!c) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    undo.current.push(c.getImageData(0, 0, target.width, target.height));
    if (undo.current.length > 15) undo.current.shift();
    setUndoN(undo.current.length);
    const p = pos(e); last.current = p; stroke(p, p);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!last.current) return;
    const p = pos(e); stroke(last.current, p); last.current = p;
  };
  const up = () => { if (last.current) { last.current = null; measure(); } };
  const doUndo = () => { const c = ctx(); const im = undo.current.pop(); if (c && im) { c.putImageData(im, 0, 0); measure(); } setUndoN(undo.current.length); };
  const clear = () => { const c = ctx(); if (!c) return; undo.current.push(c.getImageData(0, 0, target.width, target.height)); setUndoN(undo.current.length); c.clearRect(0, 0, target.width, target.height); setPct(0); };

  async function submit() {
    const body: Record<string, unknown> = { parent: `${target.jobId}/${target.file}`, kind, instruction: text };
    if (target.uploaded && desc.trim()) body.photoDesc = desc.trim();
    if (kind === 'whole') body.strength = strengths[amount];
    else if (kind === 'mask') { body.maskData = canvas.current?.toDataURL('image/png'); body.strength = strengths[maskMode]; }
    else body.maskData = canvas.current?.toDataURL('image/png');
    if (await onSubmit(body)) onClose();
  }

  const ready = kind === 'erase' ? eraseReady && pct >= 0.2 : text.trim().length > 0 && (kind === 'whole' || pct >= 0.2);
  const timeHint = mac
    ? kind === 'erase' ? t('칠한 둘레만 잘라 지우고 다시 붙입니다 — 약 30초(Mac M2 Pro 기준)')
      : target.quality === 'draft'
      ? kind === 'mask' ? t('SD-Turbo 로 4장 — 약 40초, Mac M2 Pro 기준 (새 물건이 생길지는 장마다 달라 여러 장)') : t('SD-Turbo 로 2장 — 약 30초(Mac M2 Pro 기준)')
      : kind === 'whole' ? t('Z-Image 로 1장 — 바꾸는 정도만큼만 다시 그려 약 1분~1분 30초(Mac M2 Pro 기준)') : t('Z-Image 로 1장 — 칠한 곳만 바꿔도 처음 그릴 때와 같은 시간(약 1분~1분 40초, Mac M2 Pro 기준)')
    : kind === 'erase' ? t('칠한 둘레만 잘라 지우고 다시 붙입니다 — 약 1~2분')
    : target.quality === 'draft'
    ? kind === 'mask' ? t('SD-Turbo 로 4장 — 약 1분 30초 (새 물건이 생길지는 장마다 달라 여러 장)') : t('SD-Turbo 로 2장 — 약 40초')
    : kind === 'whole' ? t('Z-Image 로 1장 — 바꾸는 정도만큼만 다시 그려 약 2~5분') : t('Z-Image 로 1장 — 칠한 곳만 바꿔도 처음 그릴 때와 같은 시간(약 3~7분)');

  return (
    <div className="ie-back" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ie card" role="dialog" aria-modal="true" aria-label={t('이어서 수정')}>
        <div className="ie-head">
          <b>✏️ {t('이어서 수정')}</b>
          <div className="dz-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={kind === 'whole'} className={kind === 'whole' ? 'on' : ''} onClick={() => setKind('whole')}>{t('전체 다시 그리기')}</button>
            <button type="button" role="tab" aria-selected={kind === 'mask'} className={kind === 'mask' ? 'on' : ''} onClick={() => setKind('mask')}>{t('칠한 곳만 다시 그리기')}</button>
            <button type="button" role="tab" aria-selected={kind === 'erase'} className={kind === 'erase' ? 'on' : ''} onClick={() => setKind('erase')}>🧽 {t('칠한 곳 지우기')}</button>
          </div>
          <span className="grow" />
          <button type="button" className="linkbtn" aria-label={t('닫기')} onClick={onClose}>✕</button>
        </div>
        <div className="ie-stage">
          <div className="ie-pic">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={target.url} alt={t('수정할 그림')} draggable={false} />
            <canvas ref={canvas} width={target.width} height={target.height} className={paint ? 'on' : ''}
                    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
          </div>
        </div>
        {paint && (
          <div className="ie-tools small">
            <div className="seg" role="radiogroup" aria-label={t('도구')}>
              <button type="button" role="radio" aria-checked={tool === 'brush'} className={tool === 'brush' ? 'on' : ''} onClick={() => setTool('brush')}>🖌 {t('붓')}</button>
              <button type="button" role="radio" aria-checked={tool === 'eraser'} className={tool === 'eraser' ? 'on' : ''} onClick={() => setTool('eraser')}>🧽 {t('지우개')}</button>
            </div>
            <label className="ie-size">{t('굵기')} <input type="range" min={1} max={15} value={size} onChange={(e) => setSize(Number(e.target.value))} /></label>
            <button type="button" className="linkbtn" disabled={!undoN} onClick={doUndo}>{t('실행 취소')}</button>
            <button type="button" className="linkbtn" disabled={!pct} onClick={clear}>{t('모두 지우기')}</button>
            <span className="muted">{t('칠한 곳 {p}%', { p: pct })}</span>
          </div>
        )}
        {kind === 'erase' && !eraseReady && (
          <p className="dz-weak small" style={{ margin: 0 }}>{t('칠한 곳 지우기에는 "SD 1.5 Inpainting" 모델(4.3GB)이 필요합니다. 디자인 화면 맨 위 "준비"에서 받으세요(전체 관리자).')}</p>
        )}
        {kind !== 'erase' && target.uploaded && (
          <input type="text" maxLength={300} value={desc} onChange={(e) => setDesc(e.target.value)} aria-label={t('사진 설명')}
                 placeholder={t('(권장) 어떤 사진인가요 — 예: 바닷가 카페 테라스, 나무 퍼걸러와 등. 적으면 구도를 살려 바꿉니다')} />
        )}
        {kind !== 'erase' && <textarea rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} aria-label={t('어떻게 바꿀까요')}
                  placeholder={kind === 'whole' ? t('어떻게 바꿀까요 — 예: 밤 풍경으로, 가로등이 켜진 모습') : t('칠한 곳에 무엇을 그릴까요 — 예: 탁자 위에 빨간 장미 꽃병')} />}
        {kind === 'mask' && (
          <div className="ie-row small">
            <div className="seg" role="radiogroup" aria-label={t('칠한 곳 다시 그리는 방식')}>
              <button type="button" role="radio" aria-checked={maskMode === 'new'} className={maskMode === 'new' ? 'on' : ''} onClick={() => setMaskMode('new')}>{t('새로 그려 넣기')}</button>
              <button type="button" role="radio" aria-checked={maskMode === 'blend'} className={maskMode === 'blend' ? 'on' : ''} onClick={() => setMaskMode('blend')}>{t('자연스럽게 섞기')}</button>
            </div>
            <span className="muted">{maskMode === 'new' ? t('없는 물건을 넣을 때 — 물건이 들어갈 자리만 좁게 칠하면 경계가 덜 보입니다') : t('있는 것의 색·모양을 바꿀 때 — 경계 없이 섞이지만 새 물건은 잘 안 생깁니다')}</span>
          </div>
        )}
        {kind === 'mask' && target.quality === 'final' && (
          <p className="dz-weak small" style={{ margin: 0 }}>{t('⚠️ 고품질(Z-Image) 그림은 칠한 곳에 새 물건을 잘 못 그립니다(이 PC 실측). 시안에서 넣은 뒤 "고품질로"를 누르면 구도를 살려 고품질로 다시 그립니다.')}</p>
        )}
        {kind === 'whole' && (
          <div className="ie-row small">
            <span>{t('바꾸는 정도')}</span>
            <div className="seg" role="radiogroup" aria-label={t('바꾸는 정도')}>
              {(['little', 'normal', 'much'] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={amount === k} className={amount === k ? 'on' : ''} onClick={() => setAmount(k)}>
                  {t(k === 'little' ? '조금' : k === 'normal' ? '보통' : '많이')}
                </button>
              ))}
            </div>
          </div>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          {kind === 'erase' ? t('지울 물건·사람·글자를 조금 넉넉하게 칠하세요. 칠한 곳을 주변 바탕으로 자연스럽게 메우고, 바깥은 원본 그대로 둡니다.') : kind === 'mask' ? t('칠한 곳 바깥은 원본 그대로 두고, 칠한 곳 가장자리는 원본과 부드럽게 섞습니다.') : t('같은 크기·같은 화풍으로 지시만 더해 다시 그립니다. "조금"은 거의 그대로, "많이"는 크게 바뀝니다. 시간대·계절·날씨를 바꾸는 지시는 자동으로 "많이"로 그립니다.')}
          {' '}{timeHint}
        </p>
        <div className="ie-row">
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>{t('취소')}</button>
          <button type="button" className="btn primary" disabled={busy || !ready} onClick={() => void submit()}>{t('수정하기')}</button>
        </div>
      </div>
    </div>
  );
}
