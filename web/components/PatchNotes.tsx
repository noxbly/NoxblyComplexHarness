'use client';

/**
 * 패치노트 — 읽기 전용(글은 NCH 를 만드는 쪽이 따로 관리, lib/patch-notes.ts).
 * 내용은 HTML 이 아니라 글자 그대로 그린다: "- " 로 시작하는 줄은 목록, 빈 줄은 문단 나눔. 링크도 만들지 않는다.
 * 한국어 외 화면(en·zh·ja)은 영어 글(없으면 한국어).
 */

import { useEffect, useMemo, useState } from 'react';
import { useLang, useT } from './I18nProvider';
import { fmtTime } from './util';

const CATEGORIES = ['FEATURE', 'IMPROVE', 'FIX', 'SECURITY'] as const;
type Category = (typeof CATEGORIES)[number];
const CATEGORY_LABEL: Record<Category, string> = { FEATURE: '새 기능', IMPROVE: '개선', FIX: '버그 수정', SECURITY: '보안' };

interface Note {
  id: number;
  version: string;
  category: Category;
  releasedAt: string;
  title: string;
  content: string;
  isNew: boolean;
}
interface Result {
  notes: Note[];
  source: 'online' | 'bundled' | 'none';
  onlineEnabled: boolean;
  installed: string;
  fetchedAt: string | null;
  onlineError: string | null;
}

/** "- " 줄은 목록, 빈 줄은 문단 — 글자 그대로(React 가 이스케이프) */
function Content({ text }: { text: string }) {
  const blocks: ({ kind: 'p'; lines: string[] } | { kind: 'ul'; items: string[] })[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const last = blocks[blocks.length - 1];
    if (/^\s*[-•]\s+/.test(line)) {
      const item = line.replace(/^\s*[-•]\s+/, '');
      if (last?.kind === 'ul') last.items.push(item);
      else blocks.push({ kind: 'ul', items: [item] });
    } else if (!line.trim()) {
      blocks.push({ kind: 'p', lines: [] });
    } else if (last?.kind === 'p') {
      last.lines.push(line);
    } else {
      blocks.push({ kind: 'p', lines: [line] });
    }
  }
  return (
    <div className="pn-content">
      {blocks.map((b, i) => (b.kind === 'ul'
        ? <ul key={i}>{b.items.map((x, j) => <li key={j}>{x}</li>)}</ul>
        : b.lines.length ? <p key={i}>{b.lines.map((l, j) => <span key={j}>{l}{j < b.lines.length - 1 && <br />}</span>)}</p> : null))}
    </div>
  );
}

export default function PatchNotes() {
  const t = useT();
  const { lang } = useLang();
  const [data, setData] = useState<Result | null>(null);
  const [cat, setCat] = useState<Category | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null);
    fetch(`/api/patches?lang=${encodeURIComponent(lang)}`, { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'error');
        if (alive) { setData(j); setError(null); }
      })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [lang]);

  const notes = data?.notes ?? null;
  const counts = useMemo(() => {
    const c: Partial<Record<Category, number>> = {};
    for (const n of notes ?? []) c[n.category] = (c[n.category] ?? 0) + 1;
    return c;
  }, [notes]);
  const shown = (notes ?? []).filter((n) => !cat || n.category === cat);
  const newCount = (notes ?? []).filter((n) => n.isNew).length;

  return (
    <>
      {error && <p className="err" role="alert">{error}</p>}

      {data && (
        <p className="muted small pn-source">
          {t('설치된 판 {v}', { v: data.installed })}
          {' · '}
          {data.source === 'online'
            ? t('온라인에서 받은 패치노트 ({when})', { when: data.fetchedAt ? fmtTime(data.fetchedAt) : '-' })
            : data.onlineEnabled
              ? t('온라인에 닿지 않아 이 판에 들어 있는 패치노트만 보여 줍니다{why}', { why: data.onlineError ? ` (${data.onlineError})` : '' })
              : t('온라인 읽기가 꺼져 있어 이 판에 들어 있는 패치노트만 보여 줍니다')}
        </p>
      )}
      {newCount > 0 && (
        <p className="notice" role="status">{t('설치된 판보다 새 판이 {n}개 있습니다. 새 판은 배포 안내에 따라 내려받아 설치하세요.', { n: newCount })}</p>
      )}

      <div className="pn-toolbar">
        <div className="chips" role="group" aria-label={t('분류')}>
          <button type="button" className={'chip ghost' + (cat === null ? ' on' : '')} aria-pressed={cat === null} onClick={() => setCat(null)}>
            {t('전체')} <b>{notes?.length ?? 0}</b>
          </button>
          {CATEGORIES.filter((c) => counts[c]).map((c) => (
            <button key={c} type="button" className={'chip ghost' + (cat === c ? ' on' : '')} aria-pressed={cat === c} onClick={() => setCat(cat === c ? null : c)}>
              {t(CATEGORY_LABEL[c])} <b>{counts[c]}</b>
            </button>
          ))}
        </div>
      </div>

      {notes === null ? (
        !error && <div className="empty">{t('불러오는 중…')}</div>
      ) : !shown.length ? (
        <div className="empty">{t('아직 공개된 패치노트가 없습니다.')}</div>
      ) : (
        <ol className="pn-list">
          {shown.map((n) => (
            <li key={n.id} className="card pn-item">
              <div className="pn-head">
                <span className="pn-version">v{n.version}</span>
                <span className={'pn-cat c-' + n.category}>{t(CATEGORY_LABEL[n.category])}</span>
                <time className="muted small" dateTime={n.releasedAt}>{n.releasedAt}</time>
                {n.isNew && <span className="badge st-running">{t('새 판')}</span>}
              </div>
              <h3 className="pn-title">{n.title}</h3>
              <Content text={n.content} />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
