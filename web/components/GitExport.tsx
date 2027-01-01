'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';

/**
 * 결과를 GitHub 새 브랜치로 내보내기 버튼 + 양식 (2026-12-27) — 실행 상세·마이그레이션 단계에서 씀. 서버: /api/git/export
 * 실행: 결과 묶음(다운로드와 같은 파일)을 저장소의 폴더에 커밋 · 마이그레이션: 원본 대비 .patch 를 기준 브랜치에 적용
 */
type Source = { kind: 'run'; id: string } | { kind: 'migration'; id: string; stage: string } | { kind: 'assist'; id: string; edit: string; files?: string[] };
interface Repo { id: string; name: string; url: string; baseBranch: string }
interface Done { branch: string; commit: string; changed: number; url: string; compare: string; repo: string }

export default function GitExport({ source, small }: { source: Source; small?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [repoId, setRepoId] = useState('');
  const [base, setBase] = useState('');
  const defBranch = source.kind === 'run' ? `nch/run-${source.id}` : source.kind === 'assist' ? `nch/assist-${source.edit}` : `nch/migrate-${source.id}-${source.stage}`;
  const [branch, setBranch] = useState(defBranch);
  const [folder, setFolder] = useState(source.kind === 'run' ? `nch/${source.id}` : '');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    if (!open || repos) return;
    fetch('/api/git/repos', { cache: 'no-store' }).then((r) => r.json()).then((j) => {
      const list: Repo[] = j.repos ?? [];
      setRepos(list);
      if (list[0]) { setRepoId(list[0].id); setBase(list[0].baseBranch); }
    }).catch(() => setRepos([]));
  }, [open, repos]);

  const submit = async () => {
    setBusy(true); setErr(''); setDone(null);
    const r = await fetch('/api/git/export', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoId, base, branch, message: message || undefined, folder: source.kind !== 'migration' ? folder : undefined, source }),
    });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(j.error || t('내보내지 못했습니다.')); return; }
    setDone(j);
  };

  return (
    <span className={`gx${small ? ' gx-left' : ''}`}>
      <button type="button" className={`btn ghost${small ? ' sm' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}
        title={t('결과를 GitHub 저장소의 새 브랜치로 내보냅니다(기준 브랜치는 그대로)')}>⇪ {t('GitHub 브랜치로')}</button>
      {open && (
        <div className="gx-pop" role="dialog" aria-label={t('GitHub 브랜치로 내보내기')}>
          {repos === null ? <p className="hint">{t('불러오는 중…')}</p> : repos.length === 0 ? (
            <p className="hint">{t('등록한 GitHub 저장소가 없습니다.')} <Link href="/settings#github">{t('환경설정 → GitHub')}</Link></p>
          ) : done ? (
            <div className="gx-done">
              <p>✅ {t('{repo} 에 새 브랜치를 만들었습니다 (파일 {n}개).', { repo: done.repo, n: done.changed })}</p>
              <p className="mono small">{done.branch} · {done.commit.slice(0, 8)}</p>
              <p><a className="btn sm" href={done.compare} target="_blank" rel="noreferrer">{t('PR 만들기')} ↗</a> <a className="btn ghost sm" href={done.url} target="_blank" rel="noreferrer">{t('브랜치 보기')} ↗</a></p>
            </div>
          ) : (
            <>
              <label className="gx-f">{t('저장소')}
                <select value={repoId} onChange={(e) => { setRepoId(e.target.value); setBase(repos.find((x) => x.id === e.target.value)?.baseBranch ?? ''); }}>
                  {repos.map((x) => <option key={x.id} value={x.id}>{x.name} — {x.url.replace('https://github.com/', '')}</option>)}
                </select>
              </label>
              <div className="gx-row">
                <label className="gx-f">{t('기준 브랜치')}<input value={base} onChange={(e) => setBase(e.target.value)} /></label>
                <label className="gx-f">{t('새 브랜치')}<input value={branch} onChange={(e) => setBranch(e.target.value)} /></label>
              </div>
              {source.kind === 'run' && (
                <label className="gx-f">{t('저장소 안 폴더 (비우면 맨 위)')}<input value={folder} onChange={(e) => setFolder(e.target.value)} /></label>
              )}
              {source.kind === 'assist' && (
                <label className="gx-f">{t('저장소 안 프로젝트 폴더 (비우면 맨 위)')}<input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="backend" /></label>
              )}
              <label className="gx-f">{t('커밋 메시지 (비우면 자동)')}<input value={message} onChange={(e) => setMessage(e.target.value)} maxLength={2000} /></label>
              <p className="hint small">{source.kind === 'run'
                ? t('다운로드와 같은 결과 파일을 위 폴더에 넣어 커밋합니다.')
                : source.kind === 'assist' ? t('고른 파일의 변경분(.patch)을 기준 브랜치에 적용합니다. 기준 브랜치의 그 파일이 올린 프로젝트와 다르면(앞서 반영한 다른 고치기가 아직 저장소에 없을 때 포함) 덮어쓰지 않고 실패합니다.')
                : t('원본 대비 변경분(.patch)을 기준 브랜치에 적용합니다. 올린 압축과 기준 브랜치가 다른 판이면 덮어쓰지 않고 실패합니다.')}</p>
              {err && <p className="err small" role="alert">{err}</p>}
              <div className="gx-act">
                <button type="button" className="btn ghost sm" onClick={() => setOpen(false)}>{t('닫기')}</button>
                <button type="button" className="btn sm" onClick={submit} disabled={busy || !repoId || !base || !branch}>{busy ? t('내보내는 중…') : t('새 브랜치로 내보내기')}</button>
              </div>
            </>
          )}
        </div>
      )}
    </span>
  );
}
