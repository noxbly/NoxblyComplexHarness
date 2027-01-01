'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useT } from '@/components/I18nProvider';
import { fmtTime } from '@/components/util';
import type { BatchDetail, ModelSummary } from '@/lib/batches';
import { STATUS_LABEL } from '@/lib/types';

const short = (m: string) => m.replace(/^ollama\//, '');
const fmtSec = (s: number | null) => (s === null ? '-' : s < 60 ? `${Math.round(s)}초` : `${Math.floor(s / 60)}분 ${Math.round(s % 60)}초`);
const fmtTok = (n: number | null) => (n === null ? '-' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

/** 표 칸 안의 가로 막대: 한 지표 = 한 열 = 한 축 (단위가 다른 지표를 한 축에 겹치지 않음) */
function Bar({ value, max, label, title }: { value: number | null; max: number; label: string; title: string }) {
  const pct = value === null || max <= 0 ? 0 : Math.max(2, (value / max) * 100);
  return (
    <div className="bar" title={title}>
      <div className="bar-track">{value !== null && <div className="bar-fill" style={{ width: `${pct}%` }} />}</div>
      <span className="bar-label">{label}</span>
    </div>
  );
}

export default function BatchPage({ params }: { params: { bid: string } }) {
  const { bid } = params;
  const t = useT();
  const router = useRouter();
  const [d, setD] = useState<BatchDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/batches/${bid}`, { cache: 'no-store' });
    if (r.status === 404 || r.status === 400) return setNotFound(true);
    setD(await r.json());
  }, [bid]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!d?.active) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [d?.active, load]);

  async function cancelAll() {
    if (!confirm(t('대기·실행 중인 실행을 모두 취소할까요?'))) return;
    setBusy(true);
    await fetch(`/api/batches/${bid}/cancel`, { method: 'POST' });
    setBusy(false);
    load();
  }
  async function remove() {
    if (!confirm(t('이 비교 실행과 안에 든 실행 기록을 모두 지울까요?'))) return;
    const r = await fetch(`/api/batches/${bid}`, { method: 'DELETE' });
    if (r.ok) router.push('/bench');
    else alert((await r.json()).error || '삭제 실패');
  }

  if (notFound) return <div className="empty">{t('비교 실행을 찾을 수 없습니다.')} <Link href="/bench">{t('목록으로')}</Link></div>;
  if (!d) return <div className="empty">{t('불러오는 중…')}</div>;
  const { batch: b, summary, runs } = d;
  const done = runs.filter((r) => r.meta && !['queued', 'running'].includes(r.meta.status)).length;
  const maxDur = Math.max(0, ...summary.map((s) => s.avgDurationSec ?? 0));
  const maxTok = Math.max(0, ...summary.map((s) => s.avgTokensRecv ?? 0));
  const maxTps = Math.max(0, ...summary.map((s) => s.tokPerSec ?? 0));
  const maxIter = b.maxIters;
  const reps = Array.from({ length: b.repeats }, (_, i) => i + 1);
  const failures = runs.filter((r) => r.meta && r.metrics?.lastError);
  // 반복 회차별 temperature (12-25) — 예전 기록·다른 기기 기록은 칸(cells)에서 읽음
  const tempOf = (rep: number): number | null =>
    b.temperatures?.[rep - 1] ?? b.cells.find((c) => c.rep === rep)?.temperature ?? null;
  const anyTemp = reps.some((r) => tempOf(r) !== null);

  // 한 줄 결론: 끝난 게 있으면 성공률 → 평균 시간 순으로 가장 나은 모델
  const ranked = summary.filter((s) => s.successRate !== null).sort((x, y) => (y.successRate! - x.successRate!) || ((x.avgDurationSec ?? 1e9) - (y.avgDurationSec ?? 1e9)));
  const best: ModelSummary | undefined = ranked[0];

  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <Link href="/bench" className="small">{t('← 비교 목록')}</Link>
          {d.active ? <span className="badge st-running">{t('진행 중')} {done}/{runs.length}</span> : <span className="badge st-queued">{t('완료')} {done}/{runs.length}</span>}
          {b.dryRun && <span className="badge st-queued">dry-run</span>}
          <span className="grow" />
          {b.remote ? null : d.active ? (
            <button className="btn danger" onClick={cancelAll} disabled={busy}>{t('모두 취소')}</button>
          ) : (
            <button className="btn ghost" onClick={remove}>{t('삭제')}</button>
          )}
        </div>
        <h1 style={{ marginTop: 10, whiteSpace: 'pre-wrap' }}>{b.task}</h1>
        {b.remote && (
          <div className="notice" style={{ margin: '0 0 10px' }}>
            {t('다른 기기에서 실행한 비교입니다. 이 PC에는 진행 로그가 없어 성공 여부·걸린 시간만 집계되고, 통과 시도·토큰·생성 속도는 비어 있습니다.')}
          </div>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          <span className="mono">{b.target}</span> · {b.mode} · {t('시작 파일')} {b.source || t('없음')} · {t('모델당 검증 {n}회', { n: b.maxIters })} · {b.editFormat || t('aider 기본값')} {t('편집')}
          {b.aiderTimeout ? ` · ${t('제한 {n}초', { n: b.aiderTimeout })}` : ''}
          {anyTemp ? ` · temperature ${reps.map((r) => tempOf(r) ?? '0').join(' / ')}` : ''} · {b.order === 'grouped' ? t('모델별로 묶어서') : t('번갈아')} {t('실행')} · {fmtTime(b.createdAt)}
        </p>
        {best && !d.active && (
          <p className="headline">
            {ranked.length > 1 ? <>{t('가장 나은 결과:')} <b className="mono">{short(best.model)}</b> — </> : null}
            {t('성공')} {best.passed}/{best.finished}{best.avgDurationSec !== null && <> · {t('평균')} {fmtSec(best.avgDurationSec)}</>}
          </p>
        )}
      </section>

      <section className="card">
        <h2>{t('모델별 요약')}</h2>
        <div className="tablewrap">
          <table className="list summary">
            <thead>
              <tr>
                <th>{t('모델')}</th>
                <th>{t('성공률')} <span className="muted">{t('(끝난 실행 기준)')}</span></th>
                <th>{t('평균 통과 시도')} <span className="muted">{t('(낮을수록 좋음)')}</span></th>
                <th>{t('평균 걸린 시간')} <span className="muted">{t('(짧을수록 좋음)')}</span></th>
                <th>{t('평균 받은 토큰')}</th>
                <th>{t('생성 속도')}</th>
                <th>{t('문제')}</th>
              </tr>
            </thead>
            <tbody>
              {summary.map((s) => (
                <tr key={s.model}>
                  <td className="mono">{short(s.model)}<div className="muted small">{t('{n}/{total} 끝남', { n: s.finished, total: s.total })}</div></td>
                  <td><Bar value={s.successRate} max={1} label={s.successRate === null ? '-' : `${Math.round(s.successRate * 100)}% (${s.passed}/${s.finished})`} title={t('성공 {passed} · 끝남 {finished} · 첫 시도 통과 {firstTry}', { passed: s.passed, finished: s.finished, firstTry: s.firstTry })} /></td>
                  <td><Bar value={s.avgPassedAt} max={maxIter} label={s.avgPassedAt === null ? '-' : t('{avg} / {max} · 첫 시도 {firstTry}', { avg: s.avgPassedAt.toFixed(1), max: maxIter, firstTry: s.firstTry })} title={t('성공한 실행이 평균 몇 번째 검증에서 통과했는지 (최대 {max})', { max: maxIter })} /></td>
                  <td><Bar value={s.avgDurationSec} max={maxDur} label={fmtSec(s.avgDurationSec)} title={t('끝난 실행(취소 제외) {n}건 평균', { n: s.finished })} /></td>
                  <td><Bar value={s.avgTokensRecv} max={maxTok} label={fmtTok(s.avgTokensRecv)} title={t('aider 로그의 Tokens received 합 ÷ 끝난 실행 수')} /></td>
                  <td><Bar value={s.tokPerSec} max={maxTps} label={s.tokPerSec === null ? '-' : t('{tps} 토큰/초', { tps: s.tokPerSec.toFixed(1) })} title={t('받은 토큰 ÷ aider 호출 시간 (모델 로딩·프롬프트 처리 포함)')} /></td>
                  <td className="small">
                    {s.timeouts > 0 && <div style={{ color: 'var(--warn)' }}>⚠ {t('시간초과 {n}', { n: s.timeouts })}</div>}
                    {s.strays > 0 && <div style={{ color: 'var(--warn)' }}>⚠ {t('대상 외 파일 {n}', { n: s.strays })}</div>}
                    {!s.timeouts && !s.strays && <span className="muted">-</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>
          {t('막대는 열마다 따로 그립니다(성공률은 0~100%, 시도는 0~최대 검증 횟수, 나머지는 그 열의 최댓값 기준). 생성 속도에는 Ollama 모델 로딩 시간이 섞여 있어 첫 실행이 느리게 나올 수 있습니다.')}
        </p>
      </section>

      <section className="card">
        <h2>{t('실행별 결과')}</h2>
        <div className="tablewrap">
          <table className="list matrix">
            <thead>
              <tr><th>{t('모델')}</th>{reps.map((r) => <th key={r}>{t('반복 {n}', { n: r })}{anyTemp && <div className="muted small" style={{ fontWeight: 400 }}>temperature {tempOf(r) ?? '0'}</div>}</th>)}</tr>
            </thead>
            <tbody>
              {b.models.map((m) => (
                <tr key={m}>
                  <td className="mono">{short(m)}</td>
                  {reps.map((rep) => {
                    const r = runs.find((x) => x.model === m && x.rep === rep);
                    if (!r?.meta) return <td key={rep} className="muted small">{t('기록 없음')}</td>;
                    const mt = r.metrics;
                    return (
                      <td key={rep}>
                        <Link href={`/runs/${r.meta.id}`} className="cell" title={mt?.lastError ?? ''}>
                          <span className={`badge st-${r.meta.status}`}>{t(STATUS_LABEL[r.meta.status])}</span>
                          <span className="small muted">
                            {mt && mt.verifies > 0 ? (mt.passedAt ? t('시도 {n}에 통과', { n: mt.passedAt }) : t('시도 {n}회', { n: mt.verifies })) : ''}
                            {mt?.durationSec != null ? ` · ${fmtSec(mt.durationSec)}` : ''}
                            {mt && mt.tokensRecv > 0 ? ` · ${t('받은 토큰 {n}', { n: mt.tokensRecv })}` : ''}
                          </span>
                        </Link>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {failures.length > 0 && (
        <section className="card">
          <h2>{t('실패 이유')} <span className="muted small">{t('(마지막 검증의 첫 오류)')}</span></h2>
          <table className="list">
            <tbody>
              {failures.map((r) => (
                <tr key={r.meta!.id}>
                  <td className="mono small" style={{ width: 200 }}><Link href={`/runs/${r.meta!.id}`}>{short(r.model)} {t('· 반복 {n}', { n: r.rep })}</Link></td>
                  <td className="mono small" style={{ wordBreak: 'break-all' }}>{r.metrics!.lastError}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
