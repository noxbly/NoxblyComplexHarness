'use client';

/**
 * 결과에 넣을 이미지 (2026-12-27 D2) — 배경 사진·로고처럼 **결과 페이지가 직접 쓰는** 이미지.
 * "참고 디자인"(색·글꼴 값만 뽑고 결과에는 안 들어감)과 헷갈리지 않게 이름·설명을 따로 둠(12-27 사진을 참고 칸에 넣은 일).
 * 파일은 부모가 보낼 때 씀: 새 실행은 FormData(assets·assetRoles), 이어서 수정은 JSON base64.
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from './I18nProvider';

export const ASSET_ROLES = ['배경', '로고', '사진', '아이콘'] as const;
export interface AssetItem { file: File; role: (typeof ASSET_ROLES)[number]; url: string; }
const MAX = 5, MAX_BYTES = 5 * 1024 * 1024;

/** 이름 미리보기 — 서버 safeAssetName 과 같은 규칙(겹침 처리 빼고) */
export const assetNameOf = (f: File, role: string) => {
  const slug: Record<string, string> = { 배경: 'background', 로고: 'logo', 사진: 'photo', 아이콘: 'icon' };
  const ext = f.type === 'image/png' ? 'png' : f.type === 'image/webp' ? 'webp' : 'jpg';
  const base = f.name.replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 32);
  return `${base && /^[a-z0-9]/.test(base) ? base : slug[role] ?? 'photo'}.${ext}`;
};

/** 이어서 수정용: File → base64 */
export const fileToBase64 = (f: File) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => rej(r.error);
  r.readAsDataURL(f);
});

export default function AssetPicker({ value, onChange, inherited = [], runId }: {
  value: AssetItem[]; onChange: (v: AssetItem[]) => void;
  /** 이어서 수정: 이전 단계에서 이어 가는 이미지 */
  inherited?: { name: string; role: string }[];
  runId?: string;
}) {
  const t = useT();
  const [err, setErr] = useState('');
  const [drag, setDrag] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const left = MAX - inherited.length - value.length;
  useEffect(() => () => value.forEach((v) => URL.revokeObjectURL(v.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  function add(list: FileList | File[] | null | undefined) {
    const files = [...(list ?? [])];
    if (!files.length) return;
    setErr('');
    const next = [...value];
    for (const f of files) {
      if (next.length + inherited.length >= MAX) { setErr(t('결과에 넣을 이미지는 {n}장까지입니다.', { n: MAX })); break; }
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { setErr(t('PNG·JPG·WEBP 만 됩니다 ({f}).', { f: f.name })); continue; }
      if (f.size > MAX_BYTES) { setErr(t('한 장 5MB 이하여야 합니다 ({f}).', { f: f.name })); continue; }
      // 처음 올린 한 장은 배경으로, 나머지는 사진으로 시작 (언제든 바꿈)
      next.push({ file: f, role: next.length + inherited.length === 0 ? '배경' : '사진', url: URL.createObjectURL(f) });
    }
    onChange(next);
  }

  return (
    <div className="as">
      <div className="as-head">
        <b>🖼 {t('결과에 넣을 이미지')}</b>
        <span className="muted small">{t('(선택) 배경 사진·로고처럼 결과 페이지에 그대로 들어가는 이미지 — 참고 디자인과 달리 파일이 결과에 포함됩니다')}</span>
      </div>
      {(inherited.length > 0 || value.length > 0) && (
        <div className="as-list">
          {inherited.map((x) => (
            <div key={`i-${x.name}`} className="as-item">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {runId && <img src={`/api/runs/${runId}/files/assets/${x.name}`} alt="" className="as-thumb" />}
              <div className="as-meta"><span className="mono small">assets/{x.name}</span><span className="muted small">{t(x.role)} · {t('이전 단계에서 이어 감')}</span></div>
            </div>
          ))}
          {value.map((v, i) => (
            <div key={v.url} className="as-item">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={v.url} alt="" className="as-thumb" />
              <div className="as-meta">
                <span className="mono small">assets/{assetNameOf(v.file, v.role)}</span>
                <span className="small muted">{Math.round(v.file.size / 1024)}KB</span>
              </div>
              <select value={v.role} aria-label={t('이미지 용도')} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, role: e.target.value as AssetItem['role'] } : x)))}>
                {ASSET_ROLES.map((r) => <option key={r} value={r}>{t(r)}</option>)}
              </select>
              <button type="button" className="linkbtn small" onClick={() => { URL.revokeObjectURL(v.url); onChange(value.filter((_, j) => j !== i)); }}>{t('빼기')}</button>
            </div>
          ))}
        </div>
      )}
      {left > 0 && (
        <div
          className={`dz-drop as-drop${drag ? ' on' : ''}`} tabIndex={0} role="button"
          onClick={() => ref.current?.click()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') ref.current?.click(); }}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}
          onPaste={(e) => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); add(fs); } }}
        >
          {t('이미지를 끌어다 놓거나 눌러서 고르기 — PNG·JPG·WEBP, 한 장 5MB, {n}장 더 가능', { n: left })}
          <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
        </div>
      )}
      {err && <p className="err small" style={{ margin: 0 }}>{err}</p>}
    </div>
  );
}
