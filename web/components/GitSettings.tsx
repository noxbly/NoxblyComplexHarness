'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useT } from './I18nProvider';

/**
 * 환경설정 → GitHub 탭 (2026-12-27) — 결과를 새 브랜치로 내보낼 저장소. 전체 관리자만. 서버 규칙·안전장치는 lib/github.ts
 */
interface Repo { id: string; name: string; owner: string; repo: string; url: string; baseBranch: string; token: string; authorName: string; authorEmail: string; updatedBy: string; updatedAt: string }
interface Log { at: string; by: string; repo: string; branch: string; source: string; ok: boolean; error?: string; url?: string }
interface Test { ok: boolean; read: boolean; baseExists: boolean; push: boolean | null; defaultBranch: string | null; message: string }

const EMPTY = { id: '', name: '', url: '', baseBranch: 'main', token: '', authorName: 'NCH', authorEmail: 'nch@localhost' };

export default function GitSettings({ isFullAdmin, ready }: { isFullAdmin: boolean; ready: boolean }) {
  const t = useT();
  const [data, setData] = useState<{ repos: Repo[]; log: Log[] } | null>(null);
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [tests, setTests] = useState<Record<string, Test>>({});

  const load = useCallback(async () => {
    const r = await fetch('/api/settings/git', { cache: 'no-store' });
    const j = await r.json();
    if (r.ok) setData(j); else setErr(j.error || t('불러오지 못했습니다.'));
  }, [t]);
  useEffect(() => { if (ready && isFullAdmin) void load(); }, [ready, isFullAdmin, load]);

  const post = (body: unknown) => fetch('/api/settings/git', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setBusy('save'); setErr('');
    const r = await post(form);
    const j = await r.json();
    setBusy('');
    if (!r.ok) { setErr(j.error); return; }
    setForm(null);
    await load();
    void test(j.repo.id);
  };

  const test = async (id: string) => {
    setBusy(`test-${id}`);
    const r = await post({ action: 'test', id });
    const j = await r.json();
    setBusy('');
    if (r.ok) setTests((x) => ({ ...x, [id]: j.result })); else setErr(j.error);
  };

  const remove = async (x: Repo) => {
    if (!confirm(t('"{name}" 저장소 설정을 지울까요? (GitHub 의 저장소·브랜치는 그대로입니다)', { name: x.name }))) return;
    await fetch(`/api/settings/git?id=${encodeURIComponent(x.id)}`, { method: 'DELETE' });
    void load();
  };

  return (
    <section className="card sys-card">
      <div className="sys-card-head">
        <div>
          <h2>GitHub</h2>
          <p className="hint">{t('실행 결과·마이그레이션 결과를 내보낼 GitHub 저장소입니다. 내보낼 때는 항상 새 브랜치를 만들고, 기준 브랜치는 건드리지 않습니다.')}</p>
        </div>
        {isFullAdmin && !form && <button type="button" className="btn" onClick={() => { setForm({ ...EMPTY }); setErr(''); }}>{t('+ 저장소 추가')}</button>}
      </div>
      {!ready ? <p className="hint">{t('불러오는 중…')}</p>
        : !isFullAdmin ? <p className="hint sys-locked">🔒 {t('GitHub 설정은 전체 관리자만 보고 바꿀 수 있습니다.')}</p>
        : (
          <>
            {form && (
              <form onSubmit={save} noValidate className="nt-form">
                <div className="sys-form-grid">
                  <div className="sys-field">
                    <label htmlFor="gh-name">{t('이름')}</label>
                    <input id="gh-name" value={form.name} maxLength={50} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={t('예: 회사 웹사이트')} />
                  </div>
                  <div className="sys-field sys-span2">
                    <label htmlFor="gh-url">{t('저장소 주소')}</label>
                    <input id="gh-url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://github.com/owner/repo" autoComplete="off" />
                  </div>
                  <div className="sys-field">
                    <label htmlFor="gh-base">{t('기준 브랜치')}</label>
                    <input id="gh-base" value={form.baseBranch} onChange={(e) => setForm({ ...form, baseBranch: e.target.value })} placeholder="main" />
                  </div>
                  <div className="sys-field sys-span2">
                    <label htmlFor="gh-token">{t('토큰 (fine-grained, 이 저장소의 Contents: Read and write)')}</label>
                    <input id="gh-token" type="password" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} placeholder={form.id ? t('비워 두면 기존 토큰 유지') : 'github_pat_…'} autoComplete="new-password" />
                  </div>
                  <div className="sys-field">
                    <label htmlFor="gh-an">{t('커밋 작성자 이름')}</label>
                    <input id="gh-an" value={form.authorName} onChange={(e) => setForm({ ...form, authorName: e.target.value })} />
                  </div>
                  <div className="sys-field sys-span2">
                    <label htmlFor="gh-ae">{t('커밋 작성자 이메일')}</label>
                    <input id="gh-ae" value={form.authorEmail} onChange={(e) => setForm({ ...form, authorEmail: e.target.value })} />
                  </div>
                </div>
                <p className="hint">{t('토큰은 이 PC 의 NCH/.viz-git.json(git 제외)에만 저장하고 화면에는 끝 4자만 보입니다. GitHub → Settings → Developer settings → Fine-grained tokens 에서 이 저장소만 고르고 Contents 를 Read and write 로 주세요.')}</p>
                {err && <p className="err" role="alert">{err}</p>}
                <div className="sys-actions">
                  <button type="button" className="btn ghost" onClick={() => { setForm(null); setErr(''); }}>{t('취소')}</button>
                  <button className="btn" type="submit" disabled={busy === 'save'}>{t('저장 후 연결 확인')}</button>
                </div>
              </form>
            )}
            {!data ? <p className="hint">{t('불러오는 중…')}</p> : data.repos.length === 0 && !form ? (
              <p className="hint">{t('아직 등록한 저장소가 없습니다. "+ 저장소 추가"로 등록하세요.')}</p>
            ) : (
              <table className="list nt-table">
                <thead><tr><th>{t('이름')}</th><th>{t('저장소')}</th><th>{t('기준 브랜치')}</th><th>{t('토큰')}</th><th>{t('연결')}</th><th /></tr></thead>
                <tbody>
                  {data.repos.map((r) => {
                    const ts = tests[r.id];
                    return (
                      <tr key={r.id}>
                        <td><b>{r.name}</b></td>
                        <td className="mono small"><a href={r.url} target="_blank" rel="noreferrer">{r.owner}/{r.repo}</a></td>
                        <td className="mono small">{r.baseBranch}</td>
                        <td className="mono small">{r.token.replace('__masked__:', '')}</td>
                        <td className="small">{ts ? <span style={{ color: ts.ok ? 'var(--ok)' : 'var(--bad)' }}>{ts.ok ? '✓ ' : '✗ '}{ts.message}</span> : <span className="muted">—</span>}</td>
                        <td className="nt-btns">
                          <button type="button" className="btn ghost sm" onClick={() => test(r.id)} disabled={busy === `test-${r.id}`}>{busy === `test-${r.id}` ? t('확인 중…') : t('연결 확인')}</button>
                          <button type="button" className="btn ghost sm" onClick={() => { setForm({ id: r.id, name: r.name, url: r.url, baseBranch: r.baseBranch, token: '', authorName: r.authorName, authorEmail: r.authorEmail }); setErr(''); }}>{t('수정')}</button>
                          <button type="button" className="btn ghost sm" onClick={() => remove(r)}>{t('삭제')}</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {err && !form && <p className="err" role="alert">{err}</p>}
            {data && data.log.length > 0 && (
              <>
                <div className="sys-sub">{t('최근 내보낸 기록')}</div>
                <ul className="nt-log">
                  {data.log.slice(0, 10).map((l, i) => (
                    <li key={i} className={l.ok ? 'ok' : 'bad'}>
                      <span className="mono small">{new Date(l.at).toLocaleString()}</span>
                      <span>{l.ok ? '✓' : '✗'} {l.repo} · {l.branch}</span>
                      <span className="small muted">{l.source} · 👤 {l.by}</span>
                      {l.url && <a className="small" href={l.url} target="_blank" rel="noreferrer">{t('브랜치 보기')}</a>}
                      {l.error && <span className="small err">{l.error}</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
    </section>
  );
}
