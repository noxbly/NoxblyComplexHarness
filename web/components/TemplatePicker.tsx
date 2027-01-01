'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from './I18nProvider';

/**
 * 자주 쓰는 지시(템플릿) — 2026-12-27. 새 실행·모델 비교 양식의 작업 지시 위.
 * 고르면 지시를 채우고 만들 것 종류(웹 페이지·시각화·SPA·Java, SPA 프레임워크, 한/여러 페이지)까지 맞춤.
 * 서버: /api/templates (lib/templates.ts)
 */
export interface TemplateItem {
  id: string; name: string; mode: 'html' | 'viz' | 'spa' | 'java'; spaFramework: 'react' | 'vue' | 'next' | null; multiPage: boolean;
  task: string; createdBy: string; useCount: number;
}

const KIND: Record<TemplateItem['mode'], string> = { html: '웹 페이지', viz: '시각화', spa: 'SPA', java: 'Java' };
const FW: Record<string, string> = { react: 'React', vue: 'Vue.js', next: 'Next.js' };

export default function TemplatePicker({ getTask, mode, fw, multi, onApply }: {
  getTask: () => string; mode: string; fw: string; multi: boolean; onApply: (t: TemplateItem) => void;
}) {
  const t = useT();
  const [list, setList] = useState<TemplateItem[] | null>(null);
  const [me, setMe] = useState<{ me: string; full: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState<{ id?: string; name: string } | null>(null);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const r = await fetch('/api/templates', { cache: 'no-store' }).catch(() => null);
    const j = r ? await r.json().catch(() => null) : null;
    if (r?.ok && j) { setList(j.templates); setMe({ me: j.me, full: j.full }); } else setList([]);
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const kindText = (m: string, f: string | null, mp: boolean) =>
    `${t(KIND[m as TemplateItem['mode']] ?? m)}${m === 'spa' && f ? ` · ${FW[f] ?? f}` : ''}${m === 'html' ? ` · ${mp ? t('여러 페이지') : t('한 페이지')}` : ''}`;

  const apply = (x: TemplateItem) => {
    onApply(x);
    setOpen(false);
    void fetch('/api/templates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'use', id: x.id }) }).then(load);
  };

  const save = async () => {
    if (!saving) return;
    setErr('');
    const cur = saving.id ? list?.find((x) => x.id === saving.id) : null;
    const body = cur
      ? { id: cur.id, name: saving.name, mode: cur.mode, spaFramework: cur.spaFramework, multiPage: cur.multiPage, task: cur.task }
      : { name: saving.name, mode, spaFramework: mode === 'spa' ? fw : null, multiPage: mode === 'html' && multi, task: getTask() };
    const r = await fetch('/api/templates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(j.error || t('저장하지 못했습니다.')); return; }
    setSaving(null);
    void load();
  };

  const remove = async (x: TemplateItem) => {
    if (!confirm(t('"{name}" 템플릿을 지울까요?', { name: x.name }))) return;
    const r = await fetch(`/api/templates?id=${encodeURIComponent(x.id)}`, { method: 'DELETE' });
    if (!r.ok) setErr((await r.json().catch(() => ({}))).error || t('지우지 못했습니다.'));
    void load();
  };

  const canEdit = (x: TemplateItem) => !!me && (me.full || x.createdBy === me.me);
  const shown = (list ?? []).filter((x) => !q || x.name.includes(q) || x.task.includes(q));

  return (
    <div className="tp" ref={box}>
      <div className="tp-bar">
        <button type="button" className="btn ghost sm" onClick={() => { setOpen((v) => !v); setSaving(null); setErr(''); }} aria-expanded={open}>
          📋 {t('템플릿')}{list ? ` (${list.length})` : ''} ▾
        </button>
        <button type="button" className="btn ghost sm" onClick={() => {
          if (!getTask().trim()) { setErr(t('먼저 작업 지시를 적어 주세요.')); setOpen(false); return; }
          setErr(''); setOpen(false); setSaving({ name: getTask().trim().split('\n')[0].slice(0, 40) });
        }}>{t('＋ 지금 지시 저장')}</button>
        {saving && (
          <span className="tp-save">
            <input value={saving.name} maxLength={60} autoFocus aria-label={t('템플릿 이름')} placeholder={t('템플릿 이름')}
              onChange={(e) => setSaving({ ...saving, name: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } if (e.key === 'Escape') setSaving(null); }} />
            {!saving.id && <span className="small muted">{kindText(mode, mode === 'spa' ? fw : null, multi)}</span>}
            <button type="button" className="btn sm" onClick={save} disabled={!saving.name.trim()}>{t('저장')}</button>
            <button type="button" className="btn ghost sm" onClick={() => setSaving(null)}>{t('취소')}</button>
          </span>
        )}
      </div>
      {err && <p className="err small" role="alert">{err}</p>}
      {open && (
        <div className="tp-pop" role="dialog" aria-label={t('템플릿')}>
          <input className="tp-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('이름·지시 검색')} autoFocus />
          {list === null ? <p className="hint">{t('불러오는 중…')}</p>
            : shown.length === 0 ? <p className="hint">{list.length ? t('찾는 템플릿이 없습니다.') : t('저장한 템플릿이 없습니다. 지시를 적고 "＋ 지금 지시 저장"을 누르세요.')}</p>
            : (
              <ul className="tp-list">
                {shown.map((x) => (
                  <li key={x.id}>
                    <button type="button" className="tp-item" onClick={() => apply(x)} title={x.task}>
                      <span className="tp-name">{x.name}</span>
                      <span className="tag">{kindText(x.mode, x.spaFramework, x.multiPage)}</span>
                      <span className="tp-task">{x.task.replace(/\s+/g, ' ')}</span>
                      <span className="small muted">👤 {x.createdBy}{x.useCount ? ` · ${t('{n}회 사용', { n: x.useCount })}` : ''}</span>
                    </button>
                    {canEdit(x) && (
                      <span className="tp-acts">
                        <button type="button" className="btn ghost sm" title={t('이름 바꾸기')} onClick={() => { setSaving({ id: x.id, name: x.name }); setOpen(false); }}>✎</button>
                        <button type="button" className="btn ghost sm" title={t('삭제')} onClick={() => remove(x)}>✕</button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
        </div>
      )}
    </div>
  );
}
