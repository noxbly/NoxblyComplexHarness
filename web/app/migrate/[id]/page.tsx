'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useT } from '@/components/I18nProvider';
import MigFinding from '@/components/MigFinding';
import MigrateBuild from '@/components/MigrateBuild';
import MigrateFix from '@/components/MigrateFix';
import MigrateEncoding from '@/components/MigrateEncoding';
import MigrateLinux from '@/components/MigrateLinux';
import MigrateRepair from '@/components/MigrateRepair';
import MigrateUpgrade from '@/components/MigrateUpgrade';
import MigStatus from '@/components/MigStatus';
import { fmtTime } from '@/components/util';
import { fmtSize, javaOfMajor, MigrationReport, SEV_HINT, SEV_LABEL, SEVERITIES, Severity, TARGET_LABEL } from '@/lib/migration-types';
import type { MigrationMeta } from '@/lib/migrations';

/** 마이그레이션 진단 보고서 (2026-12-26, 1단계) + 자동 변환·JDK 21 빌드 확인 (2단계) + 남은 오류 고치기 (3단계) + Linux 전환·인코딩 변환 (4단계) + Spring 판 올리기 (5단계) + Boot 3.5 올리기 (6단계) + Boot 4.2 올리기 (7단계) */
type Tab = 'report' | 'fix' | 'spring' | 'boot35' | 'boot4' | 'build' | 'repair' | 'linux' | 'encoding';
const TABS: Tab[] = ['report', 'fix', 'spring', 'boot35', 'boot4', 'build', 'repair', 'linux', 'encoding'];
const TAB_LABEL: Record<Tab, string> = { report: '진단 보고서', fix: '자동 변환', spring: 'Spring 판 올리기', boot35: 'Boot 3.5 올리기', boot4: 'Boot 4.2 올리기', build: 'JDK 21 빌드 확인', repair: '남은 오류 고치기', linux: 'Linux 전환', encoding: '인코딩 변환' };

export default function MigrationDetail({ params }: { params: { id: string } }) {
  const t = useT();
  const router = useRouter();
  const [meta, setMeta] = useState<MigrationMeta | null>(null);
  const [rep, setRep] = useState<MigrationReport | null>(null);
  const [err, setErr] = useState('');
  const [sev, setSev] = useState<Severity | ''>('');
  const [target, setTarget] = useState('');
  const [q, setQ] = useState('');
  const [tab, setTabState] = useState<Tab>('report');
  useEffect(() => {
    const fromHash = () => {
      const h = window.location.hash.slice(1) as Tab;
      setTabState(TABS.includes(h) ? h : 'report');
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, []);
  const setTab = (x: Tab) => {
    setTabState(x);
    try { history.replaceState(null, '', x === 'report' ? window.location.pathname : `#${x}`); } catch { /* 무시 */ }
  };

  const load = useCallback(async () => {
    const r = await fetch(`/api/migrations/${params.id}`, { cache: 'no-store' });
    const j = await r.json();
    if (!r.ok) return setErr(j.error || `요청 실패 (${r.status})`);
    setMeta(j.meta);
    setRep(j.report);
  }, [params.id]);
  useEffect(() => { load().catch(() => {}); }, [load]);
  const running = meta?.status === 'running';
  // 진단·변환·빌드 중 어느 것이든 진행 중이면 주기적으로 다시 읽음
  const anyJob = running || meta?.fix?.status === 'running' || meta?.build?.status === 'running' || meta?.repair?.status === 'running' || meta?.linux?.status === 'running' || meta?.encoding?.status === 'running' || meta?.spring?.status === 'running' || meta?.boot35?.status === 'running' || meta?.boot4?.status === 'running';
  useEffect(() => {
    if (!anyJob) return;
    const h = setInterval(() => load().catch(() => {}), 2000);
    return () => clearInterval(h);
  }, [anyJob, load]);

  const shown = useMemo(() => {
    if (!rep) return [];
    const k = q.trim().toLowerCase();
    return rep.findings.filter((f) => (!sev || f.severity === sev) && (!target || f.target === target) &&
      (!k || f.title.toLowerCase().includes(k) || t(f.titleTpl ?? f.title, f.vars).toLowerCase().includes(k) || f.hits.some((h) => h.file.toLowerCase().includes(k) || h.text.toLowerCase().includes(k))));
  }, [rep, sev, target, q, t]);

  async function rescan() {
    const r = await fetch(`/api/migrations/${params.id}`, { method: 'POST' });
    if (!r.ok) return alert((await r.json()).error || '실패');
    load();
  }
  async function remove() {
    if (!meta || !confirm(t('"{name}" 진단 기록과 올린 파일을 지울까요?', { name: meta.name }))) return;
    const r = await fetch(`/api/migrations/${params.id}`, { method: 'DELETE' });
    if (!r.ok) return alert((await r.json()).error || '삭제 실패');
    router.push('/migrate');
  }

  if (err) return <div className="card"><p className="err">{err}</p><Link href="/migrate">← {t('진단 목록')}</Link></div>;
  if (!meta) return <div className="card"><p className="muted">{t('불러오는 중…')}</p></div>;
  const p = rep?.project;
  const targets = rep ? rep.targets : [...meta.targets, ...(meta.boot3 ? ['boot3'] : [])];

  return (
    <div className="stack">
      <div className="card">
        <div className="row">
          <Link href="/migrate" className="small">← {t('진단 목록')}</Link>
          <span className="grow" />
          {meta.status === 'done' && (
            <>
              <a className="btn ghost sm" href={`/api/migrations/${meta.id}/report?format=md`}>{t('보고서 받기 (Markdown)')}</a>
              <a className="btn ghost sm" href={`/api/migrations/${meta.id}/report?format=json`}>JSON</a>
              {/* 12-27 고객 제출용(표지·요약·난이도·진행 결과·상세·부록) */}
              <a className="btn sm" href={`/api/migrations/${meta.id}/report?format=pdf`} title={t('표지·요약(전환 난이도)·진행 결과·상세·부록을 갖춘 A4 문서')}>{t('고객용 보고서 PDF')}</a>
              <a className="btn ghost sm" href={`/api/migrations/${meta.id}/report?format=html`} target="_blank" rel="noreferrer">{t('고객용 보고서 보기 (HTML)')}</a>
            </>
          )}
          {!anyJob && <button type="button" className="btn ghost sm" onClick={rescan} title={t('같은 파일로 다시 진단합니다 (진단 규칙이 바뀌었을 때)')}>{t('다시 진단')}</button>}
          {!anyJob && <button type="button" className="btn ghost sm pn-del" onClick={remove}>{t('삭제')}</button>}
        </div>
        <h1 className="mg-title">{meta.name}</h1>
        <div className="row small">
          <MigStatus m={meta} />
          {targets.map((x) => <span key={x} className="tag">{t(TARGET_LABEL[x] ?? x)}</span>)}
          <span className="muted">👤 {meta.createdBy} · {fmtTime(meta.createdAt)} · {fmtSize(meta.size)}{meta.seconds != null ? ` · ${t('{n}초', { n: meta.seconds })}` : ''}</span>
        </div>
        {running && <p className="notice" style={{ margin: '12px 0 0' }}>{t('진단 중입니다… 파일이 많으면 몇 분 걸릴 수 있습니다.')}</p>}
        {(meta.status === 'failed' || meta.status === 'interrupted') && <p className="notice bad" style={{ margin: '12px 0 0' }}>{meta.error}</p>}
      </div>

      {rep && p && (
        <nav className="st-tabs mg-tabs" role="tablist">
          {TABS.map((k) => {
            const j = k === 'report' ? null : meta[k];
            const mark = !j ? '' : j.status === 'running' ? ' …' : j.status !== 'done' ? ' ⚠️'
              : k === 'build' ? (meta.build?.ok ? ' ✅' : ' 🚨') : k === 'repair' ? (meta.repair?.ok ? ' ✅' : meta.repair?.compiled ? ' ⚠️' : ' 🚨') : (k === 'encoding' && (meta.encoding?.summary?.skipped ?? 0) > 0) || ((k === 'spring' || k === 'boot35' || k === 'boot4') && (meta[k]?.summary?.now ?? 0) > 0) ? ' ⚠️' : ' ✓';
            return (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                {t(TAB_LABEL[k])}{mark}
              </button>
            );
          })}
        </nav>
      )}
      {rep && p && tab === 'fix' && <MigrateFix meta={meta} rep={rep} onChanged={() => load().catch(() => {})} onNext={() => setTab('build')} />}
      {rep && p && tab === 'spring' && <MigrateUpgrade key="spring" kind="spring" meta={meta} rep={rep} onChanged={() => load().catch(() => {})} onNext={() => setTab('boot35')} />}
      {rep && p && tab === 'boot35' && <MigrateUpgrade key="boot35" kind="boot35" meta={meta} rep={rep} onChanged={() => load().catch(() => {})} onNext={() => setTab('boot4')} />}
      {rep && p && tab === 'boot4' && <MigrateUpgrade key="boot4" kind="boot4" meta={meta} rep={rep} onChanged={() => load().catch(() => {})} onNext={() => setTab('build')} />}
      {rep && p && tab === 'build' && <MigrateBuild meta={meta} onChanged={() => load().catch(() => {})} onNext={meta.build?.status === 'done' && !meta.build.ok && (meta.build.errorCount ?? 0) > 0 ? () => setTab('repair') : undefined} />}
      {rep && p && tab === 'repair' && <MigrateRepair meta={meta} onChanged={() => load().catch(() => {})} />}
      {rep && p && tab === 'linux' && <MigrateLinux meta={meta} onChanged={() => load().catch(() => {})} onNext={() => setTab('encoding')} />}
      {rep && p && tab === 'encoding' && <MigrateEncoding meta={meta} onChanged={() => load().catch(() => {})} />}
      {rep && p && tab === 'report' && (
        <>
          <div className="mg-tiles">
            {SEVERITIES.map((s) => (
              <button key={s} type="button" className={`card mg-tile mg-sev-${s}${sev === s ? ' on' : ''}`} onClick={() => setSev(sev === s ? '' : s)} aria-pressed={sev === s}>
                <span className="mg-tile-n">{rep.summary[s]}</span>
                <span className="mg-tile-l">{t(SEV_LABEL[s])}</span>
                <span className="muted small">{t(SEV_HINT[s])}</span>
              </button>
            ))}
            <div className="card mg-tile">
              <span className="mg-tile-n">{rep.summary.hits}</span>
              <span className="mg-tile-l">{t('발견한 곳')}</span>
              <span className="muted small">{t('파일 {n}개', { n: rep.summary.files })}</span>
            </div>
          </div>

          <div className="card">
            <h2>{t('프로젝트')}</h2>
            <dl className="mg-facts">
              <dt>{t('빌드')}</dt><dd>{p.build.length ? p.build.join(', ') : t('못 찾음')}{p.gradle ? ` (Gradle ${p.gradle})` : ''}</dd>
              <dt>{t('자바 버전 설정')}</dt><dd>{p.javaVersion?.join(', ') ?? '-'}</dd>
              <dt>Spring Boot</dt><dd>{p.springBoot ?? '-'}</dd>
              <dt>Spring Framework</dt><dd>{p.spring ?? '-'}</dd>
              {Object.keys(p.classMajors).length > 0 && (<><dt>{t('class 파일')}</dt><dd>{Object.entries(p.classMajors).map(([k, v]) => `Java ${javaOfMajor(Number(k))} × ${v}`).join(', ')}</dd></>)}
              <dt>{t('파일')}</dt>
              <dd>{t('전체 {a} · 소스 {b} · 스크립트 {c} · 설정 {d} · jar {e} · 네이티브 {f}', { a: rep.counts.files, b: rep.counts.java, c: rep.counts.script, d: rep.counts.config, e: rep.counts.jar, f: rep.counts.native })}</dd>
              <dt>{t('글자 인코딩')}</dt>
              <dd>ASCII {rep.encoding.ascii} · UTF-8 {rep.encoding['utf-8']} · <b className={rep.encoding['euc-kr'] ? 'mg-c-bad' : ''}>EUC-KR {rep.encoding['euc-kr']}</b>{rep.encoding.unknown ? ` · ${t('알 수 없음')} ${rep.encoding.unknown}` : ''}</dd>
            </dl>
            {rep.truncated && <p className="notice bad" style={{ margin: '10px 0 0' }}>{t('파일이 너무 많거나 커서 일부만 진단했습니다.')}</p>}
            {p.libs.length > 0 && (
              <details className="mg-libs">
                <summary className="small">{t('찾은 라이브러리 {n}개', { n: p.libs.length })}</summary>
                <ul className="q-list small mono">{p.libs.map((l, i) => <li key={i}>{l.name} <b>{l.version}</b> <span className="muted">— {l.from}</span></li>)}</ul>
              </details>
            )}
          </div>

          <div className="card">
            <div className="row" style={{ marginBottom: 10 }}>
              <h2 style={{ margin: 0 }}>{t('고칠 곳')}</h2>
              <div className="seg" role="radiogroup" aria-label={t('진단 목표')}>
                <button type="button" role="radio" aria-checked={!target} className={!target ? 'on' : ''} onClick={() => setTarget('')}>{t('전체')}</button>
                {rep.targets.map((x) => (
                  <button key={x} type="button" role="radio" aria-checked={target === x} className={target === x ? 'on' : ''} onClick={() => setTarget(x)}>{t(TARGET_LABEL[x] ?? x)}</button>
                ))}
              </div>
              <span className="grow" />
              <input type="search" className="mg-search" placeholder={t('파일 이름·코드 검색')} aria-label={t('파일 이름·코드 검색')} value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {rep.findings.length === 0 ? (
              <p className="notice" style={{ margin: 0 }}>✅ {t('고칠 곳을 찾지 못했습니다. 정적 진단이라 빌드·실행해 봐야 알 수 있는 문제는 2단계(JDK 21 빌드 확인)에서 확인합니다.')}</p>
            ) : shown.length === 0 ? (
              <p className="muted small">{t('조건에 맞는 항목이 없습니다.')}</p>
            ) : (
              <ul className="mg-findings">{shown.map((f) => <MigFinding key={f.id} f={f} />)}</ul>
            )}
          </div>

          {rep.natives.length > 0 && (
            <div className="card">
              <h2>{t('네이티브 라이브러리')}</h2>
              <ul className="q-list small">
                {rep.natives.map((n) => (
                  <li key={n.file}><span className="mono">{n.file}</span> — {n.arch} · {n.endian} {n.linuxOk ? '✅' : n.arch === 'Windows DLL' ? '' : '🚨'}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="muted small">{t('코드를 실행하지 않는 정적 진단이라 놓치거나 잘못 잡는 곳이 있을 수 있습니다. 자동 변환과 JDK 21 빌드·테스트 확인은 2단계에서 합니다.')}</p>
        </>
      )}
    </div>
  );
}
