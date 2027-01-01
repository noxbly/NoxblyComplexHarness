'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useT } from '@/components/I18nProvider';

/**
 * 모델 통계 (2026-12-27, "추가 기능 검토 ⑤") — 이 PC 의 실행 기록에서 모델별 성공률·첫 시도 통과·평균 시도·시간을 모아 봄.
 * 기본 모델 순서(환경설정 → 실행 환경)를 정할 근거. 서버: /api/stats (lib/model-stats.ts)
 */
interface ModelStat {
  model: string; tried: number; passed: number; firstTry: number; escalated: number; attempts: number;
  avgPassAt: number | null; avgModelSec: number | null; avgPassSec: number | null; byMode: Record<string, { tried: number; passed: number }>;
}
interface Stats {
  totals: { runs: number; passed: number; failed: number; avgSec: number | null; escalatedRuns: number; local: number; remote: number };
  models: ModelStat[]; modes: string[];
}

const DAYS = [7, 30, 90, 0] as const;
const MODES = ['', 'html', 'viz', 'spa', 'java'] as const;
const MODE_LABEL: Record<string, string> = { '': '전체', html: '웹 페이지', viz: '시각화', spa: 'SPA', java: 'Java' };

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

export default function StatsPage() {
  const t = useT();
  const [days, setDays] = useState<number>(30);
  const [mode, setMode] = useState<string>('');
  const [d, setD] = useState<Stats | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    setErr('');
    const q = new URLSearchParams();
    if (days) q.set('days', String(days));
    if (mode) q.set('mode', mode);
    fetch(`/api/stats?${q}`, { cache: 'no-store' }).then(async (r) => {
      const j = await r.json();
      if (r.ok) setD(j); else setErr(j.error || t('불러오지 못했습니다.'));
    }).catch((e) => setErr(String(e)));
  }, [days, mode, t]);

  const fmt = (s: number | null) => (s === null ? '—' : s >= 60 ? t('{m}분 {s}초', { m: Math.floor(s / 60), s: Math.round(s % 60) }) : t('{n}초', { n: Math.round(s) }));
  const T = d?.totals;

  return (
    <div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ margin: 0 }}>{t('모델 통계')}</h2>
            <p className="hint" style={{ margin: '4px 0 0' }}>{t('지금까지의 실행 기록에서 모델별 성공률과 걸린 시간을 모았습니다. 기본 모델 순서를 정할 때 참고하세요.')}</p>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <div className="seg" role="radiogroup" aria-label={t('기간')}>
              {DAYS.map((x) => (
                <button key={x} type="button" role="radio" aria-checked={days === x} className={days === x ? 'on' : ''} onClick={() => setDays(x)}>
                  {x ? t('{n}일', { n: x }) : t('전체')}
                </button>
              ))}
            </div>
            <div className="seg" role="radiogroup" aria-label={t('만들 것')}>
              {MODES.map((x) => (
                <button key={x} type="button" role="radio" aria-checked={mode === x} className={mode === x ? 'on' : ''} onClick={() => setMode(x)}>{t(MODE_LABEL[x])}</button>
              ))}
            </div>
          </div>
        </div>

        {err && <p className="err">{err}</p>}
        {!d ? <p className="hint">{t('불러오는 중…')}</p> : (
          <div className="ms-tiles">
            <div className="ms-tile"><span>{t('실행')}</span><b>{T!.runs}</b><i>{t('이 PC {a} · 다른 기기 {b}', { a: T!.local, b: T!.remote })}</i></div>
            <div className="ms-tile"><span>{t('성공률')}</span><b>{pct(T!.passed, T!.runs)}%</b><i>{t('성공 {a} · 실패 {b}', { a: T!.passed, b: T!.failed })}</i></div>
            <div className="ms-tile"><span>{t('평균 걸린 시간')}</span><b>{fmt(T!.avgSec)}</b><i>{t('실행 시작부터 끝까지')}</i></div>
            <div className="ms-tile"><span>{t('더 큰 모델로 넘긴 실행')}</span><b>{pct(T!.escalatedRuns, T!.local)}%</b><i>{t('{n}건 (이 PC 기록 기준)', { n: T!.escalatedRuns })}</i></div>
          </div>
        )}
      </div>

      {d && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>{t('모델별')}</h3>
          {d.models.length === 0 ? (
            <p className="hint">{t('이 조건에 맞는 실행 기록이 없습니다.')} <Link href="/">{t('새 실행')}</Link> · <Link href="/bench">{t('모델 비교')}</Link></p>
          ) : (
            <div className="ms-wrap">
              <table className="list ms-table">
                <thead>
                  <tr>
                    <th>{t('모델')}</th><th>{t('맡은 실행')}</th><th>{t('성공률')}</th><th>{t('첫 시도 통과')}</th>
                    <th>{t('평균 통과 회차')}</th><th>{t('실행당 모델 시간')}</th><th>{t('통과까지 시간')}</th><th>{t('다음 모델로 넘김')}</th><th>{t('종류별')}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.models.map((m) => {
                    const rate = pct(m.passed, m.tried);
                    return (
                      <tr key={m.model}>
                        <td className="mono"><b>{m.model}</b></td>
                        <td>{m.tried}</td>
                        <td>
                          <div className="ms-rate"><i style={{ width: `${rate}%`, background: rate >= 70 ? 'var(--ok)' : rate >= 40 ? 'var(--warn)' : 'var(--bad)' }} /></div>
                          <span className="small">{rate}% ({m.passed}/{m.tried})</span>
                        </td>
                        <td>{pct(m.firstTry, m.tried)}% <span className="muted small">({m.firstTry})</span></td>
                        <td>{m.avgPassAt === null ? '—' : t('{n}번째', { n: m.avgPassAt.toFixed(1) })}</td>
                        <td>{fmt(m.avgModelSec)}</td>
                        <td>{fmt(m.avgPassSec)}</td>
                        <td>{m.escalated ? `${m.escalated} (${pct(m.escalated, m.tried)}%)` : '0'}</td>
                        <td className="ms-modes">
                          {Object.entries(m.byMode).map(([k, v]) => (
                            <span key={k} className="tag" title={t('통과 {a} / 맡은 {b}', { a: v.passed, b: v.tried })}>{t(MODE_LABEL[k] ?? k)} {v.passed}/{v.tried}</span>
                          ))}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="hint">
            {t('사다리(작은 모델 → 큰 모델)로 돌리므로 한 실행에 여러 모델이 들어갈 수 있어 "맡은 실행" 기준으로 셉니다. 시간은 모델 호출(aider)에 쓴 시간입니다. 취소·dry-run 은 빼고, 다른 기기 기록은 진행 로그가 없어 위 합계에만 들어갑니다.')}
          </p>
        </div>
      )}
    </div>
  );
}
