'use client';

/**
 * 마이그레이션 Linux 전환 (2026-12-26, 4단계) — Unix 셸 스크립트·운영 설정을 Linux 용으로.
 * 결과가 같은 1:1 바꾸기만 자동으로 하고, 나머지는 줄마다 제안(선택: # LINUX-TODO 주석), 기동 스크립트·SMF → systemd 유닛 초안.
 * 글자만 바꾸고 아무것도 실행하지 않음.
 */
import GitExport from './GitExport';
import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';
import MigSourcePicker, { latestSource } from './MigSourcePicker';
import { UDiff } from './MigrateFix';
import { fmtDuration } from './util';
import { LinuxResult, SOURCE_LABEL } from '@/lib/migration-types';
import type { MigrationMeta, MigrationSource } from '@/lib/migrations';

const ALLOWED: MigrationSource[] = ['original', 'converted', 'spring', 'boot35', 'boot4', 'repaired'];
const HANGUL = /[가-힣]/;

export default function MigrateLinux({ meta, onChanged, onNext }: { meta: MigrationMeta; onChanged: () => void; onNext: () => void }) {
  const t0 = useT();
  // 명령만 있는 제안(ip route 등)은 번역할 글이 없으므로 그대로
  const t = (s: string, v?: Record<string, string | number>) => (HANGUL.test(s) ? t0(s, v) : s);
  const j = meta.linux;
  const running = j?.status === 'running';
  const [source, setSource] = useState<MigrationSource>(j?.source ?? latestSource(meta, ALLOWED));
  const [todo, setTodo] = useState(true);
  const [systemd, setSystemd] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<LinuxResult | null>(null);
  useEffect(() => {
    if (j?.status !== 'done') { setRes(null); return; }
    fetch(`/api/migrations/${meta.id}/linux`, { cache: 'no-store' }).then((r) => r.json()).then((x) => setRes(x.result)).catch(() => {});
  }, [meta.id, j?.status, j?.finishedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setErr(''); setBusy(true);
    const r = await fetch(`/api/migrations/${meta.id}/linux`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, todo, systemd }) });
    const x = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(x.error ? t(x.error) : t('작업을 시작하지 못했습니다.'));
    onChanged();
  }

  return (
    <div className="stack">
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>{t('Linux 전환')}</h2>
        <p className="muted small" style={{ margin: '0 0 10px' }}>
          {t('Unix(Solaris·AIX·HP-UX) 셸 스크립트·crontab·SMF 를 Linux 용으로 바꿉니다. 결과가 같은 1:1 바꾸기(tail +N, nawk, isainfo -b, JVM -d64 등)만 자동으로 하고, 출력 형식·옵션이 달라지는 명령은 줄마다 바꿀 방법을 제안합니다. 글자만 바꾸고 아무것도 실행하지 않습니다.')}
        </p>
        {!meta.targets.includes('linux') && <p className="notice small" style={{ margin: '0 0 10px' }}>{t('진단 목표에 Unix → Linux 를 고르지 않았지만, 스크립트가 있으면 여기서 확인할 수 있습니다.')}</p>}
        <div className="mg-build-opts">
          <MigSourcePicker meta={meta} allowed={ALLOWED} value={source} onChange={setSource} disabled={running} />
          <label className="check"><input type="checkbox" checked={todo} onChange={(e) => setTodo(e.target.checked)} disabled={running} /> {t('직접 고칠 줄 위에 # LINUX-TODO 주석 달기')}</label>
          <label className="check"><input type="checkbox" checked={systemd} onChange={(e) => setSystemd(e.target.checked)} disabled={running} /> {t('systemd 유닛 초안 만들기')}</label>
          <span className="grow" />
          <button type="button" className="btn" disabled={busy || running} onClick={start}>{running ? t('바꾸는 중…') : j ? t('다시 바꾸기') : t('Linux 전환 시작')}</button>
        </div>
        {running && j && <p className="notice" style={{ margin: '10px 0 0' }}>{t('바꾸는 중입니다… ({d})', { d: fmtDuration(j.startedAt) })}</p>}
        {err && <p className="err">{err}</p>}
        {j && (j.status === 'failed' || j.status === 'interrupted') && <p className="notice bad" style={{ margin: '10px 0 0' }}>{t(j.error ?? '')}</p>}
      </div>

      {j?.status === 'done' && res && (
        <>
          <div className="mg-tiles">
            <div className="card mg-tile"><span className="mg-tile-n">{res.summary.scripts}</span><span className="mg-tile-l">{t('스크립트')}</span><span className="muted small">{t('바꿀 곳이 있는 파일 {n}개', { n: res.summary.files })}</span></div>
            <div className="card mg-tile"><span className="mg-tile-n ok-t">{res.summary.auto}</span><span className="mg-tile-l">{t('자동으로 바꾼 곳')}</span><span className="muted small">{t('결과가 같은 1:1 바꾸기')}</span></div>
            <div className="card mg-tile mg-sev-warn"><span className="mg-tile-n">{res.summary.suggest}</span><span className="mg-tile-l">⚠️ {t('직접 확인할 곳')}</span><span className="muted small">{t('줄마다 바꿀 방법 제안')}</span></div>
            <div className="card mg-tile"><span className="mg-tile-n">{res.summary.units}</span><span className="mg-tile-l">{t('systemd 유닛 초안')}</span><span className="muted small">deploy/systemd/</span></div>
          </div>

          <div className="card">
            <div className="row">
              <h2 style={{ margin: 0 }}>{t('결과')}</h2>
              <span className="muted small">{t(SOURCE_LABEL[j.source])} · {t('{n}초', { n: res.seconds })}</span>
              <span className="grow" />
              <a className="btn sm" href={`/api/migrations/${meta.id}/linux?zip=1`}>{t('바꾼 프로젝트 받기 (zip)')}</a>
              <a className="btn ghost sm" href={`/api/migrations/${meta.id}/patch?stage=linux`} title={t('원래 저장소에서 git apply 로 적용 — 바뀐·새 파일만, 지우는 내용 없음')}>{t('변경분 받기 (.patch)')}</a>
              <GitExport source={{ kind: 'migration', id: meta.id, stage: 'linux' }} small />
              <button type="button" className="btn ghost sm" onClick={onNext}>{t('다음: 인코딩 변환 →')}</button>
            </div>
            <p className="notice small" style={{ margin: '10px 0 0' }}>⚠️ {t('스크립트 동작은 실제 Linux 서버에서 꼭 확인하세요. 자동 바꾸기도 명령 결과가 같은 것만 했지만, 실행 환경(PATH·계정·권한)은 다를 수 있습니다.')}</p>
            {res.autoRules.some((a) => a.count) && (
              <ul className="q-list small" style={{ margin: '10px 0 0' }}>
                {res.autoRules.filter((a) => a.count).map((a) => <li key={a.id}>✅ {t(a.desc)} — {t('{n}곳', { n: a.count })}</li>)}
              </ul>
            )}
            {res.files.length === 0 && <p className="muted small" style={{ margin: '10px 0 0' }}>{t('Unix 전용 명령·문법이 있는 스크립트를 찾지 못했습니다.')}</p>}
          </div>

          {res.units.length > 0 && (
            <div className="card">
              <h2>{t('systemd 유닛 초안')}</h2>
              <p className="muted small" style={{ marginTop: 0 }}>{t('기동 스크립트·init.d·SMF 에서 만든 초안입니다. 설치 경로·실행 계정·JAVA_HOME 을 확인한 뒤 /etc/systemd/system/ 에 두고 systemctl daemon-reload 후 enable --now 로 켭니다.')}</p>
              <ul className="mg-findings">
                {res.units.map((u) => (
                  <li key={u.path} className="mg-finding">
                    <details>
                      <summary><span className="mono">{u.path}</span> <span className="muted small">← {u.from}</span></summary>
                      {u.notes.length > 0 && <ul className="mg-notes small">{u.notes.map((n, i) => <li key={i}>{t(n.t, n.v)}</li>)}</ul>}
                      <pre className="mg-pre">{u.text}</pre>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {res.files.length > 0 && (
            <div className="card">
              <h2>{t('파일별')}</h2>
              <ul className="mg-findings">
                {res.files.map((f) => (
                  <li key={f.file} className={`mg-finding${f.suggest.length ? ' mg-sev-warn' : ''}`}>
                    <details>
                      <summary>
                        <span className="mono">{f.file}</span>
                        <span className="muted small"> · {f.shell}{Object.keys(f.auto).length ? ` · ✅ ${t('자동 {n}곳', { n: Object.values(f.auto).reduce((a, b) => a + b, 0) })}` : ''}{f.suggest.length ? ` · ⚠️ ${t('확인 {n}곳', { n: f.suggest.length })}` : ''}</span>
                      </summary>
                      {f.suggest.length > 0 && (
                        <ul className="mg-hits" style={{ marginTop: 6 }}>
                          {f.suggest.map((s, i) => (
                            <li key={i}>
                              <span className="mono mg-loc">:{s.line}</span> <b className="small">{t(s.title)}</b>
                              <div><code className="mg-code">{s.code}</code></div>
                              <div className="small">→ {s.raw ? <code className="mg-code">{s.suggestion}</code> : t(s.suggestion, s.vars)}</div>
                            </li>
                          ))}
                        </ul>
                      )}
                      {f.diff && <UDiff text={f.diff} />}
                    </details>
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
