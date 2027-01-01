'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useT } from '@/components/I18nProvider';
import { fmtTime } from '@/components/util';
import MigStatus from '@/components/MigStatus';
import MigrateGuide from '@/components/MigrateGuide';
import { ARCHIVE_RE, fmtSize, TARGET_LABEL } from '@/lib/migration-types';
import type { MigrationMeta } from '@/lib/migrations';

/**
 * 마이그레이션 (2026-12-26, 1단계 — 진단 보고서) — Java·Spring 프로젝트 압축 파일을 올리면
 * 코드를 실행하지 않고 JDK 1.8 → 21·Unix → Linux(선택: Spring Boot 3) 전환 때 고칠 곳을 찾는다.
 * 자동 변환·JDK 21 빌드 확인은 2단계.
 */
export default function MigratePage() {
  const t = useT();
  const router = useRouter();
  const [items, setItems] = useState<MigrationMeta[] | null>(null);
  const [maxBytes, setMaxBytes] = useState(200 * 1024 * 1024);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [fileName, setFileName] = useState('');
  const [sel, setSel] = useState({ jdk21: true, linux: true, boot3: false });
  const pick = (k: keyof typeof sel) => (e: React.ChangeEvent<HTMLInputElement>) => setSel((s) => ({ ...s, [k]: e.target.checked }));

  const load = useCallback(async () => {
    try {
      const j = await fetch('/api/migrations', { cache: 'no-store' }).then((r) => r.json());
      setItems(j.items ?? []);
      if (j.maxBytes) setMaxBytes(j.maxBytes);
    } catch { /* 다음 주기 */ }
  }, []);
  useEffect(() => { load(); }, [load]);
  const anyRunning = !!items?.some((m) => m.status === 'running');
  useEffect(() => {
    if (!anyRunning) return;
    const h = setInterval(load, 2000);
    return () => clearInterval(h);
  }, [anyRunning, load]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr('');
    const fd = new FormData(e.currentTarget);
    const f = fd.get('file');
    if (f instanceof File && !ARCHIVE_RE.test(f.name)) return setErr(t('zip·tar·tar.gz·tgz 파일만 올릴 수 있습니다.'));
    if (f instanceof File && f.size > maxBytes) return setErr(t('압축 파일은 {n}MB 이하여야 합니다.', { n: Math.round(maxBytes / 1024 / 1024) }));
    setBusy(true);
    try {
      const r = await fetch('/api/migrations', { method: 'POST', body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `요청 실패 (${r.status})`);
      router.push(`/migrate/${j.id}`);
    } catch (ex) {
      setErr((ex as Error).message);
      setBusy(false);
    }
  }

  async function remove(m: MigrationMeta) {
    if (!confirm(t('"{name}" 진단 기록과 올린 파일을 지울까요?', { name: m.name }))) return;
    const r = await fetch(`/api/migrations/${m.id}`, { method: 'DELETE' });
    if (!r.ok) alert((await r.json()).error || '삭제 실패');
    load();
  }

  return (
    <>
    <div className="grid2">
      <form className="card hf" onSubmit={submit}>
        <h2 style={{ marginBottom: 4 }}>{t('마이그레이션 진단')}</h2>
        <p className="muted small" style={{ margin: '0 0 12px' }}>
          {t('Java·Spring 프로젝트를 압축 파일로 올리면, 코드를 실행하지 않고 JDK 21·Linux 로 옮길 때 고칠 곳을 찾아 보고서로 보여 줍니다.')}
        </p>
        <label className="field">
          <span>{t('프로젝트 압축 파일 * (zip·tar·tar.gz, {n}MB 이하)', { n: Math.round(maxBytes / 1024 / 1024) })}</span>
          <input type="file" name="file" required accept=".zip,.tar,.tgz,.gz,application/zip,application/gzip,application/x-tar" onChange={(e) => setFileName(e.target.files?.[0]?.name ?? '')} />
        </label>
        <fieldset className="mg-targets">
          <legend className="muted small">{t('진단 목표')}</legend>
          <label className="check"><input type="checkbox" name="jdk21" checked={sel.jdk21} onChange={pick('jdk21')} /> {t('JDK 1.8 → 21')}</label>
          <label className="check"><input type="checkbox" name="linux" checked={sel.linux} onChange={pick('linux')} /> {t('Unix(AIX·Solaris·HP-UX) → Linux')}</label>
          <label className="check" title={t('Spring Boot 3·Spring 6 은 Java 17 이상과 javax → jakarta 전환이 필요합니다')}>
            <input type="checkbox" name="boot3" checked={sel.boot3} onChange={pick('boot3')} /> {t('Spring Boot 3 전환까지 (javax → jakarta)')}
          </label>
        </fieldset>
        <ul className="muted small mg-notes">
          <li>{t('압축을 풀지 않고 안에서 바로 읽으며, 코드·빌드·스크립트는 실행하지 않습니다.')}</li>
          <li>{t('target·build·node_modules·.git 폴더는 건너뜁니다. 소스만 올려도 됩니다.')}</li>
          <li>{t('올린 파일은 이 PC 의 migrations/ 폴더에만 보관되고, 올린 사람과 전체 관리자만 볼 수 있습니다.')}</li>
        </ul>
        <div className="hf-actions">
          <span className="muted small grow" style={{ overflowWrap: 'anywhere' }}>{fileName}</span>
          <button className="btn" disabled={busy}>{busy ? t('올리는 중…') : t('진단 시작')}</button>
        </div>
        {err && <p className="err">{err}</p>}
      </form>

      <div className="card">
        <h2 style={{ marginBottom: 10 }}>{t('진단 기록')}</h2>
        {items === null ? (
          <p className="muted small">{t('불러오는 중…')}</p>
        ) : items.length === 0 ? (
          <p className="muted small">{t('아직 진단한 프로젝트가 없습니다.')}</p>
        ) : (
          <ul className="mg-list">
            {items.map((m) => (
              <li key={m.id}>
                <Link href={`/migrate/${m.id}`} className="mg-item">
                  <span className="mg-name">{m.name}</span>
                  <span className="mg-meta">
                    <MigStatus m={m} />
                    {m.targets.map((x) => <span key={x} className="tag">{t(TARGET_LABEL[x])}</span>)}
                    {m.boot3 && <span className="tag">{t(TARGET_LABEL.boot3)}</span>}
                    <span className="muted small">👤 {m.createdBy}</span>
                  </span>
                  <span className="muted small mg-when">{fmtTime(m.createdAt)} · {fmtSize(m.size)}</span>
                </Link>
                {m.status !== 'running' && (
                  <button type="button" className="iconbtn" onClick={() => remove(m)} title={t('삭제')} aria-label={t('삭제')}>×</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
    <MigrateGuide sel={sel} />
    </>
  );
}
