'use client';

/**
 * 마이그레이션 자동 변환 (2026-12-26, 2단계) — 진단에서 찾은 것 중 규칙으로 바꿀 수 있는 것만 골라 사본을 만든다.
 * 글자만 바꾸고 아무것도 실행하지 않음(migrate-fix.py). 결과: 파일별 변경(diff)·변환 후 다시 진단한 남은 고칠 곳·zip 받기.
 */
import GitExport from './GitExport';
import { useEffect, useMemo, useState } from 'react';
import { useT } from './I18nProvider';
import MigFinding from './MigFinding';
import { FIX_RULES, FixChanges, FixFile, MigrationReport, SEVERITIES, SEV_LABEL } from '@/lib/migration-types';
import type { MigrationMeta } from '@/lib/migrations';

export default function MigrateFix({ meta, rep, onChanged, onNext }: { meta: MigrationMeta; rep: MigrationReport; onChanged: () => void; onNext: () => void }) {
  const t = useT();
  const found = useMemo(() => new Map(rep.findings.map((f) => [f.id, f])), [rep]);
  const rules = useMemo(() => FIX_RULES.filter((r) => (r.target === 'any' || rep.targets.includes(r.target)) && r.covers.some((c) => found.has(c))), [rep, found]);
  const [pick, setPick] = useState<Set<string>>(() => new Set(meta.fix?.rules?.length ? meta.fix.rules : rules.map((r) => r.id)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ch, setCh] = useState<FixChanges | null>(null);
  const fix = meta.fix;
  const running = fix?.status === 'running';

  useEffect(() => {
    if (fix?.status !== 'done') { setCh(null); return; }
    fetch(`/api/migrations/${meta.id}/fix`, { cache: 'no-store' }).then((r) => r.json()).then((j) => setCh(j.changes)).catch(() => {});
  }, [meta.id, fix?.status, fix?.finishedAt]);

  async function start() {
    setErr(''); setBusy(true);
    const r = await fetch(`/api/migrations/${meta.id}/fix`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules: Array.from(pick) }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error || t('변환을 시작하지 못했습니다.'));
    onChanged();
  }
  const toggle = (id: string) => setPick((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const covered = new Set(rules.flatMap((r) => r.covers));
  const manual = rep.findings.filter((f) => !covered.has(f.id));

  return (
    <div className="stack">
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>{t('자동 변환')}</h2>
        <p className="muted small" style={{ margin: '0 0 10px' }}>{t('진단에서 찾은 것 중 규칙으로 안전하게 바꿀 수 있는 것만 바꾼 사본을 만듭니다. 원본은 그대로 두고, 글자만 바꾸며 아무것도 실행하지 않습니다.')}</p>
        {rules.length === 0 ? (
          <p className="notice" style={{ margin: 0 }}>{t('자동으로 바꿀 수 있는 항목이 없습니다. 아래 "직접 고칠 것"을 확인하세요.')}</p>
        ) : (
          <ul className="mg-rules">
            {rules.map((r) => {
              const n = r.covers.reduce((a, c) => a + (found.get(c)?.count ?? 0), 0);
              const pr = ch?.perRule[r.id];
              return (
                <li key={r.id}>
                  <label className="check">
                    <input type="checkbox" checked={pick.has(r.id)} disabled={running} onChange={() => toggle(r.id)} />
                    <b>{t(r.label)}</b>
                    <span className="muted small">· {t('진단 {n}곳', { n })}{pr ? ` · ${pr.files ? t('파일 {f}개 바꿈', { f: pr.files }) : t('바꿀 곳 없음')}` : ''}</span>
                  </label>
                  <div className="muted small mg-rule-desc">{t(r.desc)}</div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="row" style={{ marginTop: 10 }}>
          {rules.length > 0 && <button type="button" className="btn" disabled={busy || running || !pick.size} onClick={start}>{running ? t('변환 중…') : fix?.status === 'done' ? t('다시 변환') : t('변환하기')}</button>}
          {fix?.status === 'done' && <a className="btn ghost" href={`/api/migrations/${meta.id}/converted`}>{t('변환한 프로젝트 받기 (zip)')}</a>}
          {fix?.status === 'done' && <a className="btn ghost" href={`/api/migrations/${meta.id}/patch?stage=fix`} title={t('원래 저장소에서 git apply 로 적용 — 바뀐·새 파일만, 지우는 내용 없음')}>{t('변경분 받기 (.patch)')}</a>}
          {fix?.status === 'done' && <GitExport source={{ kind: 'migration', id: meta.id, stage: 'fix' }} />}
          {fix?.status === 'done' && <button type="button" className="btn ghost" onClick={onNext}>{t('다음: JDK 21 빌드 확인 →')}</button>}
        </div>
        {err && <p className="err">{err}</p>}
        {(fix?.status === 'failed' || fix?.status === 'interrupted') && <p className="notice bad" style={{ margin: '10px 0 0' }}>{fix.error}</p>}
      </div>

      {ch && fix?.summary && (
        <>
          <div className="mg-tiles">
            <div className="card mg-tile"><span className="mg-tile-n">{ch.summary.files}</span><span className="mg-tile-l">{t('바꾼 파일')}</span><span className="muted small">{t('{n}곳 수정', { n: ch.summary.edits })}</span></div>
            {SEVERITIES.map((s) => (
              <div key={s} className={`card mg-tile mg-sev-${s}`}>
                <span className="mg-tile-n">{ch.after.summary[s]}</span>
                <span className="mg-tile-l">{t(SEV_LABEL[s])}</span>
                <span className="muted small">{t('변환 전 {n}', { n: rep.summary[s] })}</span>
              </div>
            ))}
          </div>
          <div className="card">
            <h2>{t('바꾼 파일')}</h2>
            {ch.files.length === 0 ? <p className="muted small">{t('바뀐 파일이 없습니다.')}</p> : (
              <ul className="mg-findings">{ch.files.map((f) => <FixFileRow key={f.file} f={f} />)}</ul>
            )}
            {ch.skipped.length > 0 && <p className="muted small">{t('안전하지 않은 경로라 뺀 파일 {n}개', { n: ch.skipped.length })}: <span className="mono">{ch.skipped.slice(0, 5).map((s) => s.file).join(', ')}</span></p>}
          </div>
          <div className="card">
            <h2>{t('남은 고칠 곳 (변환한 결과를 다시 진단)')}</h2>
            {ch.after.findings.length === 0
              ? <p className="notice" style={{ margin: 0 }}>✅ {t('정적 진단으로 찾을 수 있는 것은 모두 바뀌었습니다. JDK 21 빌드 확인으로 마무리하세요.')}</p>
              : <ul className="mg-findings">{ch.after.findings.map((f) => <MigFinding key={f.id} f={f} />)}</ul>}
          </div>
        </>
      )}

      {!ch && manual.length > 0 && (
        <div className="card">
          <h2>{t('직접 고칠 것')}</h2>
          <p className="muted small" style={{ marginTop: 0 }}>{t('규칙으로 바꾸면 동작이 달라질 수 있어 자동 변환하지 않는 항목입니다.')}</p>
          <ul className="mg-findings">{manual.map((f) => <MigFinding key={f.id} f={f} />)}</ul>
        </div>
      )}
    </div>
  );
}

function FixFileRow({ f }: { f: FixFile }) {
  const t = useT();
  const label = (id: string) => t(FIX_RULES.find((r) => r.id === id)?.label ?? id);
  return (
    <li className="mg-finding">
      <details>
        <summary>
          <span className="mono">{f.file}</span>
          <span className="muted small"> · {f.rules.map(label).join(' · ')} · {t('{n}곳', { n: f.edits })}{f.encoding.includes('→') ? ` · ${f.encoding}` : ''}</span>
        </summary>
        {f.notes.length > 0 && <p className="small" style={{ margin: '6px 0' }}>{f.notes.map((n) => t(n)).join(' · ')}</p>}
        {f.diff ? <UDiff text={f.diff} /> : <p className="muted small" style={{ margin: '6px 0 0' }}>{t('글자는 그대로이고 파일 인코딩만 바뀌었습니다.')}</p>}
      </details>
    </li>
  );
}

/** unified diff 글자 → 기존 비교 화면(.diff)과 같은 모양 */
export function UDiff({ text }: { text: string }) {
  let a = 0, b = 0;
  const rows = text.split('\n').filter((l, i, arr) => !(i === arr.length - 1 && l === '')).flatMap((l, i) => {
    if (l.startsWith('--- ') || l.startsWith('+++ ')) return [];
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) { a = Number(h[1]); b = Number(h[2]); return [<div key={i} className="d-fold">{l}</div>]; }
    if (l.startsWith('+')) return [<div key={i} className="d-add"><span className="ln" /><span className="ln">{b++}</span><span className="mk">+</span><span>{l.slice(1)}</span></div>];
    if (l.startsWith('-')) return [<div key={i} className="d-del"><span className="ln">{a++}</span><span className="ln" /><span className="mk">-</span><span>{l.slice(1)}</span></div>];
    if (l.startsWith('…') || l.startsWith('(')) return [<div key={i} className="d-fold">{l}</div>];
    return [<div key={i}><span className="ln">{a++}</span><span className="ln">{b++}</span><span className="mk" /><span>{l.slice(1)}</span></div>];
  });
  return <div className="diff" style={{ marginTop: 6 }}>{rows}</div>;
}
