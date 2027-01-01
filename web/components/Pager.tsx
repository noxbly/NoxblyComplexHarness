'use client';

/**
 * 목록 페이지 나누기 공용 (12-26) — 실행 기록·모델 비교 기록이 같이 씀.
 * 기본 10개, 10·20·50·100. 고른 크기는 목록마다 다른 localStorage 키로 기억.
 */
import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';

export const PAGE_SIZES = [10, 20, 50, 100];

/** 페이지 번호 목록: 처음·끝·현재 앞뒤 1개, 사이가 비면 0(…) */
function pageList(cur: number, pages: number): number[] {
  const want = new Set([1, pages, cur - 1, cur, cur + 1].filter((n) => n >= 1 && n <= pages));
  const out: number[] = [];
  [...want].sort((a, b) => a - b).forEach((n, k, arr) => {
    if (k > 0 && n - arr[k - 1] > 1) out.push(0);
    out.push(n);
  });
  return out;
}

/** total: 지금 보이는 목록(검색·필터 반영) 개수, resetKeys: 바뀌면 1페이지로 */
export function usePager(total: number, storageKey: string, resetKeys: unknown[] = []) {
  const [size, setSize] = useState(10);
  const [page, setPage] = useState(1);
  useEffect(() => {
    try { const v = Number(localStorage.getItem(storageKey)); if (PAGE_SIZES.includes(v)) setSize(v); } catch { /* 무시 */ }
  }, [storageKey]);
  useEffect(() => setPage(1), resetKeys); // eslint-disable-line react-hooks/exhaustive-deps
  const changeSize = (v: number) => {
    setSize(v);
    setPage(1);
    try { localStorage.setItem(storageKey, String(v)); } catch { /* 무시 */ }
  };
  const pages = Math.max(1, Math.ceil(total / size));
  const cur = Math.min(page, pages); // 지우거나 걸러서 줄어들면 마지막 페이지로
  const start = (cur - 1) * size;
  return {
    size, cur, pages, total, start, setPage, changeSize,
    slice: <T,>(rows: T[]) => rows.slice(start, start + size),
    /** 역순 번호: 맨 위가 가장 큼 (k = 이 페이지 안에서의 순서) */
    no: (k: number) => total - (start + k),
  };
}
export type PagerState = ReturnType<typeof usePager>;

export function PageSizeSelect({ p }: { p: PagerState }) {
  const t = useT();
  return (
    <select className="pager-size" value={p.size} onChange={(e) => p.changeSize(Number(e.target.value))} aria-label={t('한 페이지에 보일 개수')}>
      {PAGE_SIZES.map((n) => <option key={n} value={n}>{t('{n}개씩', { n })}</option>)}
    </select>
  );
}

export function PagerBar({ p }: { p: PagerState }) {
  const t = useT();
  if (p.total === 0) return null;
  return (
    <div className="pager">
      <span className="muted small">{t('{a}–{b} / 전체 {n}건', { a: p.start + 1, b: Math.min(p.start + p.size, p.total), n: p.total })}</span>
      <span className="grow" />
      {p.pages > 1 && (
        <div className="pager-pages" role="navigation" aria-label={t('페이지')}>
          <button type="button" className="chip ghost" onClick={() => p.setPage(p.cur - 1)} disabled={p.cur <= 1} aria-label={t('이전 페이지')}>‹</button>
          {pageList(p.cur, p.pages).map((n, k) => n === 0
            ? <span key={`gap${k}`} className="muted small">…</span>
            : <button type="button" key={n} className={`chip ghost${n === p.cur ? ' on' : ''}`} onClick={() => p.setPage(n)} aria-current={n === p.cur ? 'page' : undefined}>{n}</button>)}
          <button type="button" className="chip ghost" onClick={() => p.setPage(p.cur + 1)} disabled={p.cur >= p.pages} aria-label={t('다음 페이지')}>›</button>
        </div>
      )}
    </div>
  );
}
