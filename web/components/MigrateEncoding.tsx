'use client';

/**
 * 마이그레이션 인코딩 일괄 변환 (2026-12-26, 4단계) — 소스·설정·데이터 파일을 UTF-8 로.
 * 섞임·깨진 바이트·고정 길이 레코드는 바꾸지 않고 이유와 줄을 보여 줌. 글자만 바꾸고 아무것도 실행하지 않음.
 */
import GitExport from './GitExport';
import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';
import MigSourcePicker, { latestSource } from './MigSourcePicker';
import { fmtDuration } from './util';
import { EncodingResult, SOURCE_LABEL } from '@/lib/migration-types';
import type { MigrationMeta, MigrationSource } from '@/lib/migrations';

const ALLOWED: MigrationSource[] = ['original', 'converted', 'spring', 'boot35', 'boot4', 'repaired', 'linux'];
const HANGUL = /[가-힣]/;
const ENC_LABEL: Record<string, string> = { ascii: 'ASCII', 'utf-8': 'UTF-8', 'utf-8-bom': 'UTF-8 (BOM)', 'utf-16': 'UTF-16', 'euc-kr': 'EUC-KR', mixed: '섞임', broken: '깨진 바이트', binary: '바이너리', unknown: '알 수 없음' };

export default function MigrateEncoding({ meta, onChanged }: { meta: MigrationMeta; onChanged: () => void }) {
  const t = useT();
  const encLabel = (k: string) => { const x = ENC_LABEL[k] ?? k; return HANGUL.test(x) ? t(x) : x; };
  const j = meta.encoding;
  const running = j?.status === 'running';
  const [source, setSource] = useState<MigrationSource>(j?.source ?? latestSource(meta, ALLOWED));
  const [bomCsv, setBomCsv] = useState(j?.bomCsv ?? false);
  const [eol, setEol] = useState<'keep' | 'lf' | 'crlf'>(j?.eol ?? 'keep');
  const [escapeProps, setEscapeProps] = useState(j?.escapeProps ?? true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<EncodingResult | null>(null);
  useEffect(() => {
    if (j?.status !== 'done') { setRes(null); return; }
    fetch(`/api/migrations/${meta.id}/encoding`, { cache: 'no-store' }).then((r) => r.json()).then((x) => setRes(x.result)).catch(() => {});
  }, [meta.id, j?.status, j?.finishedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setErr(''); setBusy(true);
    const r = await fetch(`/api/migrations/${meta.id}/encoding`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, bomCsv, eol, escapeProps }) });
    const x = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(x.error ? t(x.error) : t('작업을 시작하지 못했습니다.'));
    onChanged();
  }

  const skipped = res?.files.filter((f) => f.action === 'skipped') ?? [];
  const changed = res?.files.filter((f) => f.action !== 'skipped') ?? [];

  return (
    <div className="stack">
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>{t('인코딩 일괄 변환')}</h2>
        <p className="muted small" style={{ margin: '0 0 10px' }}>
          {t('소스·설정·SQL·CSV 같은 글자 파일을 EUC-KR(CP949)·UTF-16 에서 UTF-8 로 바꾸고, 파일 안의 인코딩 선언(JSP·XML·HTML·pom·javac -encoding)과 CP949 한글 파일 이름도 고칩니다. 한 파일에 인코딩이 섞였거나, 읽을 수 없는 바이트가 있거나, 고정 길이 레코드 파일이면 바꾸지 않고 알려 줍니다.')}
        </p>
        <div className="mg-build-opts">
          <MigSourcePicker meta={meta} allowed={ALLOWED} value={source} onChange={setSource} disabled={running} />
        </div>
        <div className="mg-build-opts" style={{ marginTop: 8 }}>
          <label className="check"><input type="checkbox" checked={escapeProps} onChange={(e) => setEscapeProps(e.target.checked)} disabled={running} /> {t('.properties 의 한글을 \\uXXXX 로')}</label>
          <label className="check"><input type="checkbox" checked={bomCsv} onChange={(e) => setBomCsv(e.target.checked)} disabled={running} /> {t('CSV·TSV 에 BOM 붙이기(엑셀이 UTF-8 로 열게)')}</label>
          <label className="check" style={{ whiteSpace: 'nowrap' }}>
            {t('줄바꿈')}{' '}
            <select value={eol} onChange={(e) => setEol(e.target.value as 'keep' | 'lf' | 'crlf')} disabled={running} aria-label={t('줄바꿈')}>
              <option value="keep">{t('그대로')}</option>
              <option value="lf">LF (Linux)</option>
              <option value="crlf">CRLF (Windows)</option>
            </select>
          </label>
          <span className="grow" />
          <button type="button" className="btn" disabled={busy || running} onClick={start}>{running ? t('바꾸는 중…') : j ? t('다시 바꾸기') : t('인코딩 변환 시작')}</button>
        </div>
        <p className="muted small" style={{ margin: '8px 0 0' }}>{t('Properties.load(InputStream) 은 파일을 ISO-8859-1 로 읽어 UTF-8 한글이 깨집니다. \\uXXXX 로 바꾸면 어떤 방법으로 읽어도 같은 글자가 됩니다.')}</p>
        {running && j && <p className="notice" style={{ margin: '10px 0 0' }}>{t('바꾸는 중입니다… ({d})', { d: fmtDuration(j.startedAt) })}</p>}
        {err && <p className="err">{err}</p>}
        {j && (j.status === 'failed' || j.status === 'interrupted') && <p className="notice bad" style={{ margin: '10px 0 0' }}>{t(j.error ?? '')}</p>}
      </div>

      {j?.status === 'done' && res && (
        <>
          <div className="mg-tiles">
            <div className="card mg-tile"><span className="mg-tile-n ok-t">{res.summary.converted}</span><span className="mg-tile-l">{t('UTF-8 로 바꾼 파일')}</span><span className="muted small">{t('선언 {d}곳 · properties {p}개 · BOM {b}개', { d: res.summary.decls, p: res.summary.escaped, b: res.summary.bom })}</span></div>
            <div className="card mg-tile"><span className="mg-tile-n">{res.summary.already}</span><span className="mg-tile-l">{t('이미 UTF-8')}</span><span className="muted small">{t('글자 파일 {n}개 중', { n: res.summary.text })}</span></div>
            <div className={`card mg-tile${res.summary.skipped ? ' mg-sev-critical' : ''}`}><span className="mg-tile-n">{res.summary.skipped}</span><span className="mg-tile-l">{res.summary.skipped ? '🚨 ' : ''}{t('바꾸지 않은 파일')}</span><span className="muted small">{t('직접 확인 — 아래 이유')}</span></div>
            <div className="card mg-tile"><span className="mg-tile-n">{res.summary.renamed}</span><span className="mg-tile-l">{t('고친 파일 이름')}</span><span className="muted small">CP949 → UTF-8</span></div>
          </div>

          <div className="card">
            <div className="row">
              <h2 style={{ margin: 0 }}>{t('결과')}</h2>
              <span className="muted small">{t(SOURCE_LABEL[j.source])} · {t('{n}초', { n: res.seconds })}</span>
              <span className="grow" />
              <a className="btn sm" href={`/api/migrations/${meta.id}/encoding?zip=1`}>{t('바꾼 프로젝트 받기 (zip)')}</a>
              <a className="btn ghost sm" href={`/api/migrations/${meta.id}/patch?stage=encoding`} title={t('원래 저장소에서 git apply 로 적용 — 바뀐·새 파일만, 지우는 내용 없음')}>{t('변경분 받기 (.patch)')}</a>
              <GitExport source={{ kind: 'migration', id: meta.id, stage: 'encoding' }} small />
            </div>
            <p className="small" style={{ margin: '10px 0 0' }}>
              <span className="muted">{t('바꾸기 전')}: </span>
              {Object.entries(res.counts).filter(([, n]) => n).map(([k, n]) => `${encLabel(k)} ${n}`).join(' · ')}
            </p>
            {res.runtime.length > 0 && (
              <div className="notice small" style={{ margin: '10px 0 0' }}>
                ⚠️ {t('실행 설정에 EUC-KR 기본 인코딩이 있습니다. 데이터 파일·연계 시스템이 EUC-KR 이면 그대로 두고, 모두 UTF-8 로 바꿨으면 지우세요(JDK 18 부터 기본이 UTF-8).')}
                <ul className="mg-hits" style={{ margin: '6px 0 0' }}>{res.runtime.map((w, i) => <li key={i}><span className="mono mg-loc">{w.file}:{w.line}</span> <code className="mg-code">{w.text}</code></li>)}</ul>
              </div>
            )}
          </div>

          {skipped.length > 0 && (
            <div className="card">
              <h2>🚨 {t('바꾸지 않은 파일')}</h2>
              <ul className="mg-findings">
                {skipped.map((f) => (
                  <li key={f.file} className="mg-finding mg-sev-critical">
                    <div className="mono small">{f.file} <span className="tag">{encLabel(f.from)}</span></div>
                    <p className="small" style={{ margin: '4px 0' }}>{t(f.reason ?? '', f.vars)}</p>
                    {f.lines && f.lines.length > 0 && <ul className="mg-hits">{f.lines.map((l, i) => <li key={i}><span className="mono mg-loc">:{l.line}</span> <code className="mg-code">{l.text}</code></li>)}</ul>}
                    {f.sample && <div className="small"><span className="muted">{t('{n}번째 줄', { n: f.sample.line })}:</span> <code className="mg-code">{f.sample.text}</code></div>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {changed.length > 0 && (
            <div className="card">
              <h2>{t('바꾼 파일')}</h2>
              <p className="muted small" style={{ marginTop: 0 }}>{t('한글이 있는 첫 줄을 바꾼 뒤 글자로 보여 줍니다 — 깨져 보이면 원래 인코딩이 EUC-KR 이 아닌 것입니다.')}</p>
              <div className="tablewrap">
                <table className="list small">
                  <thead><tr><th>{t('파일')}</th><th>{t('원래')}</th><th>{t('바뀐 것')}</th><th>{t('한글 줄 확인')}</th></tr></thead>
                  <tbody>
                    {changed.map((f) => (
                      <tr key={f.file}>
                        <td className="mono" style={{ overflowWrap: 'anywhere' }}>{f.file}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{encLabel(f.from)}</td>
                        <td>{[f.action === 'converted' ? '→ UTF-8' : '', ...(f.notes ?? []).map((n) => t(n.t, n.v))].filter(Boolean).join(' · ')}</td>
                        <td>{f.sample ? <code className="mg-code">{f.sample.text}</code> : <span className="muted">-</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
