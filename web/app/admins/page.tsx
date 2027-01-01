'use client';

import { useCallback, useEffect, useState } from 'react';
import { useT } from '@/components/I18nProvider';
import { fmtTime } from '@/components/util';

type Role = 'full' | 'normal';
interface Admin { username: string; createdAt: string; role: Role; fixed?: boolean; }

const MIN_PW = 12;

export default function AdminsPage() {
  const t = useT();
  const [me, setMe] = useState<string | null>(null);
  const [myRole, setMyRole] = useState<Role>('normal');
  const [admins, setAdmins] = useState<Admin[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPassword2, setNewPassword2] = useState('');
  const [newRole, setNewRole] = useState<Role>('normal');
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<string | null>(null);
  const [editPassword, setEditPassword] = useState('');
  const [editPassword2, setEditPassword2] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch('/api/admins', { cache: 'no-store' });
    if (r.ok) setAdmins((await r.json()).admins);
    fetch('/api/auth/me', { cache: 'no-store' }).then((r2) => (r2.ok ? r2.json() : null)).then((j) => { setMe(j?.username ?? null); setMyRole(j?.role === 'full' ? 'full' : 'normal'); }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  function done(msg: string) {
    setNotice(msg);
    setError('');
    setTimeout(() => setNotice((n) => (n === msg ? '' : n)), 4000);
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const username = newUsername.trim().toLowerCase();
    setError('');
    setCreating(true);
    try {
      const r = await fetch('/api/admins', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: newPassword, passwordConfirm: newPassword2, role: newRole }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '추가 실패');
      setNewUsername(''); setNewPassword(''); setNewPassword2(''); setNewRole('normal');
      await load();
      done(t('{username} 계정을 {role} 등급으로 추가했습니다.', { username, role: roleLabel(newRole) }));
    } catch (ex) {
      setError((ex as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function savePassword(username: string) {
    if (editPassword.length < MIN_PW || editPassword !== editPassword2) return;
    setError('');
    setBusy(username);
    try {
      const r = await fetch(`/api/admins/${encodeURIComponent(username)}/password`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: editPassword, passwordConfirm: editPassword2 }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '변경 실패');
      setEditing(null);
      setEditPassword('');
      setEditPassword2('');
      done(t('{username} 비밀번호를 바꿨습니다.', { username }));
    } catch (ex) {
      setError((ex as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function changeRole(a: Admin, role: Role) {
    if (role === a.role) return;
    const msg = role === 'full'
      ? t('{username} 을(를) 전체 관리자로 바꿀까요?\n계정 추가·삭제·등급 변경, 다른 계정 비밀번호, DB 접속 정보, 패치노트 관리를 할 수 있게 됩니다.', { username: a.username })
      : t('{username} 을(를) 일반 관리자로 바꿀까요?\n계정·DB·패치노트 관리 권한이 없어집니다.', { username: a.username });
    if (!confirm(msg)) return;
    setError('');
    setBusy(a.username);
    try {
      const r = await fetch(`/api/admins/${encodeURIComponent(a.username)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '변경 실패');
      await load();
      done(t('{username} 등급을 {role}(으)로 바꿨습니다.', { username: a.username, role: roleLabel(role) }));
    } catch (ex) {
      setError((ex as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function remove(username: string) {
    if (!confirm(t('{username} 계정을 삭제할까요? 되돌릴 수 없습니다.', { username }))) return;
    setError('');
    setBusy(username);
    try {
      const r = await fetch(`/api/admins/${encodeURIComponent(username)}`, { method: 'DELETE' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '삭제 실패');
      await load();
      done(t('{username} 계정을 삭제했습니다.', { username }));
    } catch (ex) {
      setError((ex as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const uname = newUsername.trim().toLowerCase();
  const unameOk = /^[a-z0-9._@-]{3,64}$/.test(uname);
  const unameTaken = !!admins?.some((a) => a.username === uname);
  const pwOk = newPassword.length >= MIN_PW;
  const pwMismatch = newPassword2.length > 0 && newPassword !== newPassword2;
  const canCreate = unameOk && !unameTaken && pwOk && newPassword === newPassword2 && !creating;
  const isFull = myRole === 'full';
  // 등급 normal 은 "일반 관리자"
  const roleLabel = (r: Role) => (r === 'full' ? t('전체 관리자') : t('일반 관리자'));

  if (!admins) return <div className="empty">{t('불러오는 중…')}</div>;
  const fullCount = admins.filter((a) => a.role === 'full').length;

  const RoleHelp = ({ r }: { r: Role }) => (
    <span className="muted small">
      {r === 'full'
        ? t('계정 추가·삭제·등급 변경, 다른 계정 비밀번호, DB 접속 정보, 패치노트 관리')
        : t('실행·모델 비교·결과 보기, 내 비밀번호 변경')}
    </span>
  );

  return (
    <div className="ac">
      {/* 화면 제목·설명 + 등급 카드 */}
      <div>
        <h1>{t('계정 관리')}</h1>
        <p className="muted" style={{ margin: 0 }}>{t('NCH 화면에 접속할 수 있는 운영자 계정을 관리합니다.')}</p>
      </div>
      <div className="ac-rolecards">
        {(['full', 'normal'] as Role[]).map((r) => (
          <div key={r} className={`ac-rolecard ${r}`}>
            <div className="ac-rolecard-head"><span className={`ac-badge ${r}`}>{roleLabel(r)}</span><b>{t('{n}명', { n: admins.filter((a) => a.role === r).length })}</b></div>
            <RoleHelp r={r} />
          </div>
        ))}
      </div>
      {(notice || error) && (
        <div className={`ac-flash${error ? ' bad' : ''}`} role="status">{error ? error : `✓ ${notice}`}</div>
      )}
      <div className="ac-stack">
        {/* 목록 옆 칸이 아니라 위아래 두 줄로 — 계정 추가(가로 한 줄) → 계정 목록 */}
        {isFull ? (
          <form className="card ac-add" onSubmit={create}>
            <h2>{t('계정 추가')}</h2>
            <div className="ac-add-grid">
              <label className="field">
                <span>{t('아이디')}</span>
                <input type="text" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} placeholder="ops@example.com" autoComplete="off"
                  title={t('아이디 (영문 소문자·숫자·._@- , 3~64자 — 이메일도 가능)')} />
                {uname ? (unameTaken ? <span className="err small">{t('이미 있는 아이디입니다.')}</span> : !unameOk ? <span className="err small">{t('형식이 올바르지 않습니다.')}</span> : null)
                  : <span className="muted small">{t('영문 소문자·숫자·._@-, 3~64자')}</span>}
              </label>
              <label className="field">
                <span>{t('비밀번호 ({min}자 이상)', { min: MIN_PW })}</span>
                <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
                {newPassword && !pwOk && <span className="err small">{t('{n}자 더 필요합니다.', { n: MIN_PW - newPassword.length })}</span>}
              </label>
              <label className="field">
                <span>{t('비밀번호 확인')}</span>
                <input type="password" value={newPassword2} onChange={(e) => setNewPassword2(e.target.value)} autoComplete="new-password" />
                {pwMismatch && <span className="err small">{t('비밀번호가 일치하지 않습니다.')}</span>}
              </label>
              <div className="field">
                <span className="lbl">{t('등급')}</span>
                <div className="ac-roles" role="radiogroup" aria-label={t('등급')}>
                  {(['normal', 'full'] as Role[]).map((r) => (
                    <button key={r} type="button" role="radio" aria-checked={newRole === r} className={`ac-roleopt${newRole === r ? ' on' : ''}`} onClick={() => setNewRole(r)}>
                      <b>{roleLabel(r)}</b>
                    </button>
                  ))}
                </div>
              </div>
              <div className="field ac-add-btn">
                <button className="btn" type="submit" disabled={!canCreate}>{creating ? t('등록 중…') : t('계정 추가')}</button>
              </div>
            </div>
            <p className="muted small ac-add-note"><b>{roleLabel(newRole)}</b>: <RoleHelp r={newRole} /> · {t('전체 관리자는 적어도 한 명 남아 있어야 합니다.')}</p>
          </form>
        ) : (
          <section className="card">
            <h2>{t('내 권한')}</h2>
            <p className="small" style={{ marginTop: 0 }}><span className="badge st-queued">{t('일반 관리자')}</span> <RoleHelp r="normal" /></p>
            <p className="muted small" style={{ marginBottom: 0 }}>{t('계정 추가·삭제·등급 변경과 다른 계정의 비밀번호 변경은 전체 관리자만 할 수 있습니다. 내 비밀번호는 목록에서 바꿀 수 있습니다.')}</p>
          </section>
        )}

        <section className="card">
          <div className="rl-head">
            <h2 style={{ margin: 0 }}>{t('계정 목록')}</h2>
            <span className="muted small">{t('{n}명', { n: admins.length })}</span>
          </div>
          <ul className="ac-list">
            {admins.map((a) => {
              const isSelf = a.username === me;
              const isEditing = editing === a.username;
              const b = busy === a.username;
              const canEditPw = isFull || isSelf;
              const canRole = isFull && !isSelf && !a.fixed;
              const canDelete = isFull && !isSelf && !a.fixed;
              const editMismatch = editPassword2.length > 0 && editPassword !== editPassword2;
              return (
                <li key={a.username} className={isEditing ? 'open' : ''}>
                  <div className="ac-row">
                    <span className={`ac-avatar${a.role === 'full' ? ' full' : ''}`} aria-hidden>{a.username.slice(0, 1).toUpperCase()}</span>
                    <span className="ac-id">
                      <span className="ac-name" title={a.username}>{a.username}</span>
                      <span className="muted small">
                        {isSelf && <span className="tag">{t('나')}</span>}
                        {a.fixed && <span className="tag" title={t('마지막 남은 전체 관리자 — 등급 변경·삭제 불가')}>🔒 {t('고정')}</span>}
                        {t('가입일')} {fmtTime(a.createdAt).slice(0, -3)}
                      </span>
                    </span>
                    <span className="ac-role"><span className={`ac-badge ${a.role}`}>{roleLabel(a.role)}</span></span>
                    <span className="ac-act">
                      {canEditPw && (
                        <button type="button" className={`btn ghost sm${isEditing ? ' on' : ''}`} onClick={() => { setEditing(isEditing ? null : a.username); setEditPassword(''); setEditPassword2(''); }}>
                          {isEditing ? t('닫기') : t('비밀번호 변경')}
                        </button>
                      )}
                      {canRole && (
                        <button type="button" className="btn ghost sm" disabled={b} onClick={() => changeRole(a, a.role === 'full' ? 'normal' : 'full')}>
                          {a.role === 'full' ? t('일반으로') : t('전체로')}
                        </button>
                      )}
                      {canDelete && <button type="button" className="btn ghost sm danger-text" disabled={b} onClick={() => remove(a.username)}>{t('삭제')}</button>}
                    </span>
                  </div>
                  {isEditing && (
                    <form className="ac-pw" onSubmit={(e) => { e.preventDefault(); savePassword(a.username); }}>
                      <input type="password" value={editPassword} onChange={(e) => setEditPassword(e.target.value)} autoFocus
                             placeholder={t('새 비밀번호({min}자 이상)', { min: MIN_PW })} autoComplete="new-password" />
                      <input type="password" value={editPassword2} onChange={(e) => setEditPassword2(e.target.value)}
                             placeholder={t('새 비밀번호 확인')} autoComplete="new-password" />
                      <button className="btn" type="submit" disabled={b || editPassword.length < MIN_PW || editPassword !== editPassword2}>{b ? t('저장 중…') : t('저장')}</button>
                      {editMismatch && <p className="err small" style={{ margin: 0, gridColumn: '1 / -1' }}>{t('비밀번호가 일치하지 않습니다.')}</p>}
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}
