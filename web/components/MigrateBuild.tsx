'use client';

/**
 * 마이그레이션 JDK 21 빌드 확인 (2026-12-26, 2단계) — 변환한 결과(또는 원본)를 JDK 21 로 컴파일·테스트.
 * 빌드는 프로젝트 코드를 실행하므로 컨테이너, 또는 전체 관리자가 켠 "이 PC 에서 빌드"(실행마다 신뢰 확인)만.
 */
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useT } from './I18nProvider';
import MigSourcePicker, { latestSource } from './MigSourcePicker';
import { migrateBuildLabel, useMigrateBuildStatus } from './MigrateBuildPanel';
import { fmtDuration } from './util';
import { BuildResult, SOURCE_LABEL } from '@/lib/migration-types';
import type { MigrationMeta, MigrationSource } from '@/lib/migrations';

const SOURCES: MigrationSource[] = ['original', 'converted', 'spring', 'boot35', 'boot4'];

export default function MigrateBuild({ meta, onChanged, onNext }: { meta: MigrationMeta; onChanged: () => void; onNext?: () => void }) {
  const t = useT();
  const { st } = useMigrateBuildStatus();
  const hasFix = meta.fix?.status === 'done';
  const [source, setSource] = useState<MigrationSource>(latestSource(meta, SOURCES));
  const [withTests, setWithTests] = useState(true);
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<BuildResult | null>(null);
  const b = meta.build;
  const running = b?.status === 'running';
  useEffect(() => { setSource(latestSource(meta, SOURCES)); }, [hasFix, meta.spring?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!b || b.status === 'running') { setRes(null); return; }
    fetch(`/api/migrations/${meta.id}/build`, { cache: 'no-store' }).then((r) => r.json()).then((j) => setRes(j.result)).catch(() => {});
  }, [meta.id, b?.status, b?.finishedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setErr(''); setBusy(true);
    const r = await fetch(`/api/migrations/${meta.id}/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, withTests, trust }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error ? t(j.error) : t('빌드 확인을 시작하지 못했습니다.'));
    setTrust(false);
    onChanged();
  }

  const byFile = useMemo(() => {
    const m = new Map<string, BuildResult['errors']>();
    for (const e of res?.errors ?? []) m.set(e.file, [...(m.get(e.file) ?? []), e]);
    return Array.from(m.entries());
  }, [res]);
  const local = st?.kind === 'local';

  return (
    <div className="stack">
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>{t('JDK 21 빌드 확인')}</h2>
        <p className="muted small" style={{ margin: '0 0 10px' }}>{t('JDK 21 로 컴파일하고(선택: 테스트까지) 실패한 곳을 보여 줍니다. 빌드는 프로젝트의 빌드 플러그인·Lombok 같은 주석 처리기·테스트 코드를 실행합니다.')}</p>
        <div className="row small" style={{ marginBottom: 8 }}>
          <span className="muted">{t('빌드 방식')}:</span>
          {!st ? <span className="muted">{t('확인 중…')}</span> : <b className={st.kind === 'none' ? 'mg-c-bad' : ''}>{migrateBuildLabel(t, st)}</b>}
          {st && st.kind === 'none' && <span className="muted">— {t(st.reason)} <Link href="/settings#env">{t('환경설정')}</Link></span>}
        </div>
        {local && (
          <div className="notice bad small" style={{ margin: '0 0 10px' }}>
            {t('컨테이너가 없어 이 PC 의 JDK 21·Maven 으로 빌드합니다. 프로젝트의 빌드 플러그인·테스트 코드가 이 PC 권한으로 실행되므로, 직접 관리하는 신뢰할 수 있는 프로젝트에만 쓰세요(전체 관리자만).')}
            <label className="check" style={{ marginTop: 6 }}>
              <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} disabled={running} /> <b>{t('신뢰하는 프로젝트입니다 — 이 PC 에서 빌드합니다')}</b>
            </label>
          </div>
        )}
        <div className="mg-build-opts">
          <MigSourcePicker meta={meta} allowed={SOURCES} value={source} onChange={setSource} disabled={running} />
          <label className="check"><input type="checkbox" checked={withTests} onChange={(e) => setWithTests(e.target.checked)} disabled={running} /> {t('테스트까지 실행')}</label>
          <span className="grow" />
          <button type="button" className="btn" disabled={busy || running || !st || st.kind === 'none' || (local && !trust)} onClick={start}>
            {running ? t('빌드 중…') : t('빌드 확인 시작')}
          </button>
        </div>
        {running && b && <p className="notice" style={{ margin: '10px 0 0' }}>{t('빌드 중입니다… ({d}) 의존성을 처음 받으면 몇 분 걸릴 수 있습니다(최대 15분).', { d: fmtDuration(b.startedAt) })}</p>}
        {err && <p className="err">{err}</p>}
        {b && (b.status === 'failed' || b.status === 'interrupted') && <p className="notice bad" style={{ margin: '10px 0 0' }}>{t(b.error ?? '')}</p>}
      </div>

      {b && b.status === 'done' && res && (
        <div className="card">
          <div className="row">
            <h2 style={{ margin: 0 }} className={res.ok ? 'ok-t' : 'mg-c-bad'}>{res.ok ? `✅ ${t('빌드 성공')}` : `🚨 ${t('빌드 실패')}`}</h2>
            <span className="muted small">
              {t(SOURCE_LABEL[b.source] ?? b.source)} · {res.tool ?? '-'}{res.root ? ` (${res.root})` : ''} · {res.kind === 'local' ? t('이 PC') : res.kind === 'container' ? t('컨테이너') : '-'} · {t('{n}초', { n: res.seconds })}
            </span>
            <span className="grow" />
            <a className="btn ghost sm" href={`/api/migrations/${meta.id}/build?log=1`} target="_blank" rel="noreferrer">{t('빌드 로그 보기')}</a>
            {onNext && <button type="button" className="btn sm" onClick={onNext}>{t('다음: 남은 오류 고치기 →')}</button>}
          </div>
          {res.tests && (
            <p className="small" style={{ margin: '10px 0 0' }}>
              {t('테스트 {run}개 · 실패 {f} · 오류 {e} · 건너뜀 {s}', { run: res.tests.run, f: res.tests.failures, e: res.tests.errors, s: res.tests.skipped })}
            </p>
          )}
          {!res.withTests && res.ok && <p className="muted small" style={{ margin: '8px 0 0' }}>{t('컴파일만 확인했습니다. 테스트까지 실행하면 동작 변화(인코딩·로캘 등)도 확인할 수 있습니다.')}</p>}
          {res.reason && <p className="notice bad" style={{ margin: '10px 0 0' }}>{t(res.reason)}</p>}
          {res.hint && <p className="notice" style={{ margin: '10px 0 0' }}>💡 {t(res.hint)}</p>}
          {res.failure && <p className="small mono mg-code" style={{ margin: '10px 0 0', display: 'block' }}>{res.failure}</p>}
          {byFile.length > 0 && (
            <>
              <h3 style={{ margin: '14px 0 6px' }}>{t('컴파일 오류 {n}곳', { n: res.errors.length })}</h3>
              <ul className="mg-findings">
                {byFile.map(([file, es]) => (
                  <li key={file} className="mg-finding mg-sev-critical">
                    <div className="mono small mg-loc">{file}</div>
                    <ul className="mg-hits">{es.map((e, i) => <li key={i}><span className="mono mg-loc">:{e.line}{e.col ? `:${e.col}` : ''}</span><code className="mg-code">{e.msg}</code></li>)}</ul>
                  </li>
                ))}
              </ul>
            </>
          )}
          {res.failedTests.length > 0 && (
            <>
              <h3 style={{ margin: '14px 0 6px' }}>{t('실패한 테스트')}</h3>
              <ul className="mg-hits">{res.failedTests.map((f, i) => <li key={i}><span className="mono mg-loc">{f.test}</span><code className="mg-code">{f.msg}</code></li>)}</ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
