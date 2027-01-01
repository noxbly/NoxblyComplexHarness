'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from './I18nProvider';
import { diffLines, foldContext } from './diff';
import { fileUrl } from './util';

export interface CompareOption { value: string; label: string; }

/** 두 파일(시작 파일·시도별 스냅샷·최종 작업 파일)을 골라 줄 단위로 비교 */
export default function Compare({ id, options, version }: { id: string; options: CompareOption[]; version: number }) {
  const t = useT();
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [texts, setTexts] = useState<{ a: string; b: string } | null>(null);
  const [err, setErr] = useState('');
  const [full, setFull] = useState(false);
  const touched = useRef(false); // 사용자가 직접 고른 뒤엔 기본값으로 덮어쓰지 않음

  // 기본: 직전 시도 → 마지막 시도 (시도가 하나면 시작 파일 → 그 시도).
  // '최종 작업 파일'은 보통 마지막 시도와 같아서 기본값에서 뺌
  useEffect(() => {
    if (options.length < 2) return;
    const snaps = options.filter((o) => o.value.startsWith('iter-'));
    const [defA, defB] =
      snaps.length >= 2 ? [snaps[snaps.length - 2], snaps[snaps.length - 1]]
      : snaps.length === 1 ? [options[0], snaps[0]]
      : [options[0], options[options.length - 1]];
    // 파일 목록·이벤트가 따로 도착해 후보가 늘어나므로, 사용자가 고르기 전까지는 매번 기본값을 다시 정함
    const keep = (cur: string, def: string) => (touched.current && cur && options.some((o) => o.value === cur) ? cur : def);
    setA((cur) => keep(cur, defA.value));
    setB((cur) => keep(cur, defB.value));
  }, [options]);

  useEffect(() => {
    if (!a || !b) return;
    let alive = true;
    setErr('');
    Promise.all([a, b].map((n) => fetch(fileUrl(id, n, version), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(t('{name} 을(를) 읽을 수 없음', { name: n })))))))
      .then(([ta, tb]) => alive && setTexts({ a: ta, b: tb }))
      .catch((e) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, [id, a, b, version]);

  const result = useMemo(() => (texts ? diffLines(texts.a, texts.b) : null), [texts]);
  const rows = useMemo(() => (result && !result.tooBig ? (full ? result.ops : foldContext(result.ops)) : []), [result, full]);

  if (options.length < 2) return <div className="empty">{t('비교하려면 시작 파일이나 시도 결과가 2개 이상 있어야 합니다.')}</div>;

  return (
    <div>
      <div className="row" style={{ marginBottom: 10 }}>
        <select value={a} onChange={(e) => { touched.current = true; setA(e.target.value); }} style={{ width: 'auto' }} aria-label={t('이전')}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <span className="muted">→</span>
        <select value={b} onChange={(e) => { touched.current = true; setB(e.target.value); }} style={{ width: 'auto' }} aria-label={t('이후')}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <span className="grow" />
        {result && !result.tooBig && (
          <span className="small"><span className="diff-add-t">+{result.added}</span> <span className="diff-del-t">-{result.removed}</span></span>
        )}
        <label className="check small"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} /> {t('전체 보기')}</label>
      </div>
      {err ? (
        <p className="err">{err}</p>
      ) : !result ? (
        <div className="empty">{t('불러오는 중…')}</div>
      ) : result.tooBig ? (
        <div className="empty">{t('파일이 너무 커서 비교하지 않았습니다. 새 탭에서 각각 열어 보세요.')}</div>
      ) : a === b || (result.added === 0 && result.removed === 0) ? (
        <div className="empty">{t('두 파일 내용이 같습니다.')}</div>
      ) : (
        <div className="diff">
          {rows.map((r, k) =>
            r.t === '…' ? (
              <div key={k} className="d-fold">… {t('{n}줄 같음', { n: r.n })}</div>
            ) : (
              <div key={k} className={r.t === '+' ? 'd-add' : r.t === '-' ? 'd-del' : ''}>
                <span className="ln">{r.a ?? ''}</span>
                <span className="ln">{r.b ?? ''}</span>
                <span className="mk">{r.t}</span>
                <span className="tx">{r.s}</span>
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
