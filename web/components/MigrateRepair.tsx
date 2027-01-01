'use client';

/**
 * 마이그레이션 남은 오류 고치기 (2026-12-26, 3단계) — JDK 21 빌드에서 남은 컴파일 오류를 코더 모델(aider)로 고침.
 * 오류가 난 Java 파일만 모델에게 맡기고, 다시 빌드해서 오류가 줄었을 때만 받아들임(아니면 되돌림).
 * 빌드를 여러 번 하므로 빌드 확인과 같은 조건(컨테이너, 또는 전체 관리자 + 신뢰 확인). 클라우드 모델은 직접 허용할 때만.
 */
import GitExport from './GitExport';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useT } from './I18nProvider';
import MigSourcePicker, { latestSource } from './MigSourcePicker';
import { migrateBuildLabel, useMigrateBuildStatus } from './MigrateBuildPanel';
import { UDiff } from './MigrateFix';
import { fmtDuration } from './util';
import { REPAIR_RESULT_LABEL, RepairProgress, RepairResult, RepairRound } from '@/lib/migration-types';
import type { MigrationMeta, MigrationSource } from '@/lib/migrations';

const SOURCES: MigrationSource[] = ['original', 'converted', 'spring', 'boot35', 'boot4'];

const STEP_LABEL: Record<RepairProgress['step'], string> = {
  prepare: '준비 중', extract: '압축 푸는 중', build: '빌드하는 중', model: '모델이 고치는 중', judge: '결과 판단 중', tests: '테스트 실행 중', zip: '결과 묶는 중',
};

export default function MigrateRepair({ meta, onChanged }: { meta: MigrationMeta; onChanged: () => void }) {
  const t = useT();
  const { st } = useMigrateBuildStatus();
  const hasFix = meta.fix?.status === 'done';
  const [source, setSource] = useState<MigrationSource>(latestSource(meta, SOURCES));
  const [withTests, setWithTests] = useState(true);
  const [fixTests, setFixTests] = useState(true);
  const [allowCloud, setAllowCloud] = useState(false);
  const [rounds, setRounds] = useState(4);
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [models, setModels] = useState<{ id: string; local: boolean }[] | null>(null);
  const [aider, setAider] = useState(true);
  const [res, setRes] = useState<RepairResult | null>(null);
  const [prog, setProg] = useState<RepairProgress | null>(null);
  const r = meta.repair;
  const running = r?.status === 'running';
  useEffect(() => { setSource(latestSource(meta, SOURCES)); }, [hasFix, meta.spring?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    fetch(`/api/migrations/${meta.id}/repair?models=1`, { cache: 'no-store' }).then((x) => x.json()).then((j) => { setModels(j.models ?? []); setAider(!!j.aider); }).catch(() => setModels([]));
  }, [meta.id]);
  // 진행 중이면 상위 화면이 meta 를 2초마다 다시 읽음 → 그때마다 진행 상황도 읽음
  useEffect(() => {
    if (!r) { setRes(null); setProg(null); return; }
    fetch(`/api/migrations/${meta.id}/repair`, { cache: 'no-store' }).then((x) => x.json()).then((j) => { setRes(j.result); setProg(j.progress); }).catch(() => {});
  }, [meta]); // eslint-disable-line react-hooks/exhaustive-deps

  async function post(body: object) {
    setErr(''); setBusy(true);
    const x = await fetch(`/api/migrations/${meta.id}/repair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await x.json().catch(() => ({}));
    setBusy(false);
    if (!x.ok) { setErr(j.error ? t(j.error) : t('작업을 시작하지 못했습니다.')); return false; }
    onChanged();
    return true;
  }
  const start = async () => { if (await post({ source, withTests, fixTests, allowCloud, rounds, trust })) setTrust(false); };
  const stop = () => { if (confirm(t('고치는 작업을 멈출까요? 지금까지 받아들인 수정도 결과로 남지 않습니다.'))) post({ action: 'stop' }); };

  const local = st?.kind === 'local';
  const cloud = (models ?? []).filter((m) => !m.local);
  const usable = (models ?? []).filter((m) => m.local || allowCloud);
  const remaining = useMemo(() => {
    const m = new Map<string, { line: number; col: number; msg: string }[]>();
    if (res && !res.compiled) for (const e of res.final?.errors ?? []) m.set(e.file, [...(m.get(e.file) ?? []), e]);
    return Array.from(m.entries());
  }, [res]);
  const skipped = new Map((res?.skipped ?? []).map((s) => [s.file, t(s.reason, s.vars)]));

  return (
    <div className="stack">
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>{t('남은 오류 고치기')}</h2>
        <p className="muted small" style={{ margin: '0 0 10px' }}>
          {t('JDK 21 로 컴파일했을 때 남은 오류를 코더 모델이 고칩니다. 오류가 난 Java 파일만 맡기고, 고친 뒤 다시 빌드해서 오류가 줄었을 때만 받아들입니다(아니면 되돌림). 테스트 실패는 \'테스트 실패도 고치기\'를 켜면 테스트는 바꾸지 않고 원인 소스만 고칩니다.')}
        </p>
        <dl className="mg-facts">
          <dt>{t('빌드 방식')}</dt>
          <dd>{!st ? t('확인 중…') : <><b className={st.kind === 'none' ? 'mg-c-bad' : ''}>{migrateBuildLabel(t, st)}</b>{st.kind === 'none' && <> — {t(st.reason)} <Link href="/settings#env">{t('환경설정')}</Link></>}</>}</dd>
          <dt>{t('모델 순서')}</dt>
          <dd>
            {models === null ? t('확인 중…') : models.length === 0 ? <span className="mg-c-bad">{t('사다리에 모델이 없습니다')}</span> : models.map((m, i) => (
              <span key={m.id} className={!m.local && !allowCloud ? 'muted' : ''}>
                {i > 0 && ' → '}<span className="mono" style={!m.local && !allowCloud ? { textDecoration: 'line-through' } : undefined}>{m.id}</span> <span className="tag">{t(m.local ? '로컬' : '클라우드')}</span>
              </span>
            ))}
            {!aider && <div className="mg-c-bad">{t('aider 를 찾지 못했습니다 — 설치: python -m pip install aider-install 후 aider-install')}</div>}
            <div className="muted small">{t('순서는 환경설정의 코더 모델 사다리를 따릅니다. 한 모델이 두 번 연속 못 고치면 다음 모델로 넘어갑니다.')}</div>
          </dd>
        </dl>
        {cloud.length > 0 && (
          <label className="check" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={allowCloud} onChange={(e) => setAllowCloud(e.target.checked)} disabled={running} /> {t('클라우드 모델도 쓰기 — 오류가 난 파일의 소스 코드가 외부 서비스로 전송됩니다')}
          </label>
        )}
        {local && (
          <div className="notice bad small" style={{ margin: '10px 0' }}>
            {t('컨테이너가 없어 이 PC 의 JDK 21·Maven 으로 빌드합니다. 고치는 동안 여러 번 빌드하며 프로젝트의 빌드 플러그인·테스트 코드가 이 PC 권한으로 실행되므로, 직접 관리하는 신뢰할 수 있는 프로젝트에만 쓰세요(전체 관리자만).')}
            <label className="check" style={{ marginTop: 6 }}>
              <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} disabled={running} /> <b>{t('신뢰하는 프로젝트입니다 — 이 PC 에서 빌드합니다')}</b>
            </label>
          </div>
        )}
        <div className="mg-build-opts" style={{ marginTop: 10 }}>
          <MigSourcePicker meta={meta} allowed={SOURCES} value={source} onChange={setSource} disabled={running} />
          <label className="check" style={{ whiteSpace: 'nowrap' }}>
            {t('반복')}{' '}
            <select value={rounds} onChange={(e) => setRounds(Number(e.target.value))} disabled={running} aria-label={t('반복 횟수')}>
              {[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{t('{n}회', { n })}</option>)}
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={withTests} onChange={(e) => setWithTests(e.target.checked)} disabled={running} /> {t('컴파일되면 테스트까지 실행')}</label>
          <label className="check" title={t('테스트는 옮기기 전 동작의 기준이라 바꾸지 않고, 실패에 걸린 소스 파일만 고칩니다')}><input type="checkbox" checked={withTests && fixTests} onChange={(e) => setFixTests(e.target.checked)} disabled={running || !withTests} /> {t('테스트 실패도 고치기 (테스트는 그대로)')}</label>
          <span className="grow" />
          {running
            ? <button type="button" className="btn ghost pn-del" disabled={busy} onClick={stop}>{t('멈추기')}</button>
            : <button type="button" className="btn" disabled={busy || !st || st.kind === 'none' || (local && !trust) || !aider || usable.length === 0} onClick={start}>{r ? t('다시 고치기') : t('고치기 시작')}</button>}
        </div>
        {source === 'original' && hasFix && !running && <p className="muted small" style={{ margin: '8px 0 0' }}>{t('원본을 고치면 자동 변환 규칙이 할 일까지 모델이 하게 되어 느리고 부정확합니다. 보통은 변환한 결과를 고칩니다.')}</p>}
        {running && r && (
          <div className="notice" style={{ margin: '10px 0 0' }}>
            <b>{t(prog ? STEP_LABEL[prog.step] : '준비 중')}</b>{' '}
            {prog && prog.round > 0 && <>· {t('{n}/{m}회차', { n: prog.round, m: prog.rounds })} </>}
            {prog?.model && <>· <span className="mono">{prog.model}</span> </>}
            {prog?.file && prog.step === 'model' && <>· <span className="mono">{prog.file}</span> </>}
            · {fmtDuration(r.startedAt)}
            {prog?.before != null && <div className="small">{t('오류 {a} → 지금 {b}', { a: prog.before, b: prog.errors ?? prog.before })}</div>}
            <div className="muted small">{t('모델이 CPU 로 돌면 파일 하나에 몇 분 걸릴 수 있습니다(최대 1시간 남짓).')}</div>
          </div>
        )}
        {err && <p className="err">{err}</p>}
        {r && (r.status === 'failed' || r.status === 'interrupted') && <p className="notice bad" style={{ margin: '10px 0 0' }}>{t(r.error ?? '')}</p>}
      </div>

      {r?.status === 'done' && res && (
        <>
          <div className="mg-tiles">
            <div className="card mg-tile">
              <span className="mg-tile-n">{res.before ?? '-'} → <span className={res.compiled ? 'ok-t' : 'mg-c-bad'}>{res.after ?? '-'}</span></span>
              <span className="mg-tile-l">{t('컴파일 오류')}</span>
              <span className="muted small">{res.compiled ? `✅ ${t('JDK 21 로 컴파일됩니다')}` : `🚨 ${t('오류가 남았습니다')}`}</span>
            </div>
            <div className="card mg-tile">
              <span className="mg-tile-n">{res.files.length}</span>
              <span className="mg-tile-l">{t('모델이 고친 파일')}</span>
              <span className="muted small">{t('회차 {n} · 모델 호출 {c}번 · {s}초', { n: res.rounds.length + (res.testRounds?.length ?? 0), c: res.calls, s: Math.round(res.seconds) })}</span>
            </div>
            {res.testsBefore && (
              <div className="card mg-tile">
                <span className="mg-tile-n">{res.testsBefore.failed} → <span className={(res.testsAfter?.failed ?? res.testsBefore.failed) === 0 ? 'ok-t' : 'mg-c-bad'}>{res.testsAfter?.failed ?? res.testsBefore.failed}</span></span>
                <span className="mg-tile-l">{t('실패한 테스트')}</span>
                <span className="muted small">{t('테스트 실패 고치기 {n}회차', { n: res.testRounds?.length ?? 0 })}</span>
              </div>
            )}
            {res.final?.tests && (
              <div className="card mg-tile">
                <span className={`mg-tile-n ${res.ok ? 'ok-t' : 'mg-c-bad'}`}>{res.final.tests.run - res.final.tests.failures - res.final.tests.errors}/{res.final.tests.run}</span>
                <span className="mg-tile-l">{t('테스트 통과')}</span>
                <span className="muted small">{res.ok ? `✅ ${t('테스트까지 통과')}` : `🚨 ${t('실패 {f} · 오류 {e}', { f: res.final.tests.failures, e: res.final.tests.errors })}`}</span>
              </div>
            )}
          </div>

          <div className="card">
            <div className="row">
              <h2 style={{ margin: 0 }} className={res.ok ? 'ok-t' : res.compiled ? '' : 'mg-c-bad'}>
                {res.ok ? `✅ ${t(res.withTests ? '컴파일·테스트 통과' : '컴파일 성공')}` : res.compiled ? `⚠️ ${t('컴파일은 되지만 테스트 실패')}` : `🚨 ${t('오류가 남았습니다')}`}
              </h2>
              <span className="grow" />
              {res.files.length > 0 && <a className="btn sm" href={`/api/migrations/${meta.id}/repair?zip=1`}>{t('고친 프로젝트 받기 (zip)')}</a>}
              {res.files.length > 0 && <a className="btn ghost sm" href={`/api/migrations/${meta.id}/patch?stage=repair`} title={t('원래 저장소에서 git apply 로 적용 — 바뀐·새 파일만, 지우는 내용 없음')}>{t('변경분 받기 (.patch)')}</a>}
              {res.files.length > 0 && <GitExport source={{ kind: 'migration', id: meta.id, stage: 'repair' }} small />}
              <a className="btn ghost sm" href={`/api/migrations/${meta.id}/repair?log=1`} target="_blank" rel="noreferrer">{t('작업 기록 보기')}</a>
            </div>
            {res.reason && <p className="notice" style={{ margin: '10px 0 0' }}>{t(res.reason, res.reasonVars)}</p>}
            {res.final?.hint && <p className="notice" style={{ margin: '10px 0 0' }}>💡 {t(res.final.hint)}</p>}
            {res.files.length > 0 && <p className="notice bad small" style={{ margin: '10px 0 0' }}>⚠️ {t('모델이 고친 코드는 컴파일만 확인한 것입니다. 받아 쓰기 전에 아래 바뀐 곳을 꼭 사람이 검토하세요.')}</p>}
            {res.final && !res.ok && res.final.failedTests.length > 0 && (
              <>
                <h3 style={{ margin: '14px 0 6px' }}>{t('실패한 테스트')}</h3>
                <ul className="mg-hits">{res.final.failedTests.map((f, i) => <li key={i}><span className="mono mg-loc">{f.test}</span><code className="mg-code">{f.msg}</code></li>)}</ul>
              </>
            )}
          </div>

          {res.files.length > 0 && (
            <div className="card">
              <h2>{t('모델이 고친 곳')}</h2>
              <ul className="mg-findings">
                {res.files.map((f) => (
                  <li key={f.file} className="mg-finding">
                    <details>
                      <summary>
                        <span className="mono">{f.file}</span>
                        <span className="muted small"> · <span className="ok-t">+{f.adds}</span> <span className="mg-c-bad">-{f.dels}</span> · {t('{n}회차', { n: f.rounds.map((r) => (typeof r === 'string' ? r.replace('T', t('테스트') + ' ') : r)).join(', ') })} · <span className="mono">{f.models.join(', ')}</span></span>
                        {f.far > 0 && <span className="small mg-c-bad"> · ⚠️ {t('오류와 먼 곳도 {n}군데 바꿈 — 꼭 검토', { n: f.far })}</span>}
                      </summary>
                      <UDiff text={f.diff} />
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {res.rounds.length > 0 && <RoundsTable title="회차별 기록" col="오류" rounds={res.rounds} />}
          {(res.testRounds?.length ?? 0) > 0 && <RoundsTable title="테스트 실패 고치기 — 회차별 기록" col="실패한 테스트" rounds={res.testRounds!} />}

          {remaining.length > 0 && (
            <div className="card">
              <h2>{t('남은 컴파일 오류 {n}곳', { n: res.final?.errors.length ?? 0 })}</h2>
              <ul className="mg-findings">
                {remaining.map(([file, es]) => (
                  <li key={file} className="mg-finding mg-sev-critical">
                    <div className="mono small mg-loc">{file}</div>
                    {skipped.get(file) && <p className="small" style={{ margin: '4px 0' }}>{t('건너뜀')}: {skipped.get(file)}</p>}
                    <ul className="mg-hits">{es.map((e, i) => <li key={i}><span className="mono mg-loc">:{e.line}{e.col ? `:${e.col}` : ''}</span><code className="mg-code">{e.msg}</code></li>)}</ul>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 회차별 기록 표 — 컴파일 오류 고치기·테스트 실패 고치기(8단계) 공통 */
function RoundsTable({ title, col, rounds }: { title: string; col: string; rounds: RepairRound[] }) {
  const t = useT();
  return (
    <div className="card">
      <h2>{t(title)}</h2>
      <div className="tablewrap">
        <table className="list small">
          <thead><tr><th>{t('회차')}</th><th>{t('모델')}</th><th>{t('파일')}</th><th>{t(col)}</th><th>{t('결과')}</th></tr></thead>
          <tbody>
            {rounds.map((x) => (
              <tr key={x.n}>
                <td>{x.n}</td>
                <td className="mono">{x.model}</td>
                <td>
                  {x.files.map((f) => (
                    <div key={f.call}><span className="mono">{f.file}</span> <span className="muted">— {t(REPAIR_RESULT_LABEL[f.result] ?? f.result)}{f.note ? ` · ${t(f.note, f.vars)}` : ''} · {t('{n}초', { n: Math.round(f.seconds) })}</span></div>
                  ))}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>{x.before} → {x.after ?? '-'}</td>
                <td>{x.accepted ? `✅ ${t('받아들임')}` : `↩ ${t('되돌림')}`}{x.note && <div className="muted">{t(x.note, x.vars)}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
