'use client';

import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';

type SslMode = 'off' | 'require' | 'verify';

interface DbSettings {
  host: string;
  port: string;
  user: string;
  name: string;
  ssl: SslMode;
  passwordSet: boolean;
  configured: boolean;
  source: 'env' | 'file';
}

/**
 * 환경설정 "DB 저장" — PostgreSQL(선택). 비워 두면 파일에 저장.
 *  · 전체 관리자만 보고 바꿀 수 있음(서버 /api/settings/db 도 403)
 *  · 환경 변수(VIZ_DB_*, web/.env.local 포함)로 설정돼 있으면 읽기 전용으로만 보여 줌
 *  · 접속 대상(호스트·포트·사용자)이나 암호화 방식을 바꾸면 비밀번호 재입력(기존 비밀번호가 새 호스트나 암호화 없는 연결로 새는 것 방지)
 *  · 저장 전에 서버가 실제로 접속해 보고 성공해야 저장
 */
export default function DbSettingsForm({ isFullAdmin, ready }: { isFullAdmin: boolean; ready: boolean }) {
  const t = useT();
  const [settings, setSettings] = useState<DbSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('5432');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [name, setName] = useState('nch');
  const [ssl, setSsl] = useState<SslMode>('off');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  function apply(s: DbSettings) {
    setSettings(s);
    setHost(s.host);
    setPort(s.port || '5432');
    setUser(s.user);
    setName(s.name || 'nch');
    setSsl(s.ssl || 'off');
  }

  useEffect(() => {
    if (!ready) return;
    if (!isFullAdmin) { setLoading(false); return; }
    let cancelled = false;
    fetch('/api/settings/db', { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'error');
        if (!cancelled) apply(j);
      })
      .catch((e) => { if (!cancelled) setError((e as Error).message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [isFullAdmin, ready]);

  const targetChanged = !!settings && (host.trim() !== settings.host || (port.trim() || '5432') !== (settings.port || '5432') || user.trim() !== settings.user || ssl !== (settings.ssl || 'off'));
  const needPassword = !settings?.passwordSet || targetChanged;
  const dirty = !!settings && (targetChanged || name.trim() !== settings.name || !!password);
  const canSave = !saving && !!host.trim() && !!user.trim() && !!name.trim() && dirty && (!needPassword || !!password);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      const r = await fetch('/api/settings/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: host.trim(), port: port.trim() || '5432', user: user.trim(), password, name: name.trim(), ssl }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'error');
      apply(j);
      setPassword('');
      setSavedAt(Date.now());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function revert() {
    if (!settings) return;
    apply(settings);
    setPassword('');
    setError(null);
  }

  return (
    <section className="card sys-card">
      <div className="sys-card-head">
        <div>
          <h2>{t('DB 저장')}</h2>
          <p className="hint">{t('여럿이 함께 쓸 때 계정·실행 기록·모델 비교를 PostgreSQL 에 저장합니다. 설정하지 않으면 NCH 폴더의 파일에 저장합니다(PC 한 대는 이대로 충분).')}</p>
        </div>
        {isFullAdmin && settings && (
          <span className={'sys-state ' + (settings.configured ? 'ok' : 'warn')}>
            {settings.configured ? t('DB 연결됨') : t('파일 모드로 동작 중')}
          </span>
        )}
      </div>

      {!ready || loading ? (
        <p className="hint">{t('불러오는 중…')}</p>
      ) : !isFullAdmin ? (
        <p className="hint sys-locked">🔒 {t('DB 접속 정보는 전체 관리자만 보고 바꿀 수 있습니다.')}</p>
      ) : !settings ? (
        error && <p className="err">{error}</p>
      ) : settings.source === 'env' ? (
        <>
          <div className="sys-env">
            <dl className="sys-dl">
              <dt>{t('호스트')}</dt><dd className="mono">{settings.host}:{settings.port}</dd>
              <dt>{t('사용자')}</dt><dd className="mono">{settings.user}</dd>
              <dt>DB</dt><dd className="mono">{settings.name}</dd>
              <dt>SSL</dt><dd className="mono">{settings.ssl}</dd>
              <dt>{t('설정 위치')}</dt><dd>{t('환경 변수 (web/.env.local)')}</dd>
            </dl>
          </div>
          <p className="hint">{t('환경 변수(VIZ_DB_HOST 등)로 설정돼 있어 화면에서는 바꿀 수 없습니다 — 바꾸려면 web/.env.local(또는 서버 환경 변수)을 수정하고 재시작하세요.')}</p>
        </>
      ) : (
        <form onSubmit={save} noValidate>
          <div className="sys-form-grid">
            <div className="sys-field sys-span2">
              <label htmlFor="db-host">{t('호스트')}</label>
              <input id="db-host" type="text" value={host} onChange={(e) => setHost(e.target.value)} placeholder="db.example.internal" autoComplete="off" />
            </div>
            <div className="sys-field">
              <label htmlFor="db-port">{t('포트')}</label>
              <input id="db-port" type="text" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} placeholder="5432" />
            </div>
            <div className="sys-field sys-span2">
              <label htmlFor="db-user">{t('사용자')}</label>
              <input id="db-user" type="text" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />
            </div>
            <div className="sys-field">
              <label htmlFor="db-name">DB</label>
              <input id="db-name" type="text" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="sys-field sys-span3">
              <label htmlFor="db-ssl">{t('암호화(SSL)')}</label>
              <select id="db-ssl" value={ssl} onChange={(e) => setSsl(e.target.value as SslMode)}>
                <option value="off">{t('끔 — 같은 PC·사내망')}</option>
                <option value="require">{t('켬 — 인증서 확인 안 함')}</option>
                <option value="verify">{t('켬 — 인증서 확인(권장, 다른 서버일 때)')}</option>
              </select>
            </div>
            <div className="sys-field sys-span3">
              <label htmlFor="db-password">{t('비밀번호')}</label>
              <div className="sys-pw">
                <input id="db-password" type={showPw ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)}
                  placeholder={settings.passwordSet && !targetChanged ? t('비워 두면 기존 값을 유지합니다') : ''} autoComplete="new-password"
                  aria-invalid={needPassword && !password && dirty} />
                <button type="button" className="btn ghost" onClick={() => setShowPw((v) => !v)}>{showPw ? t('숨기기') : t('보기')}</button>
              </div>
              {targetChanged && settings.passwordSet && (
                <div className="sys-note warn">⚠ {t('접속 대상(호스트·포트·사용자)이나 암호화 방식을 바꾸면 비밀번호를 다시 입력해야 합니다.')}</div>
              )}
            </div>
          </div>

          {error && <p className="err" role="alert" style={{ whiteSpace: 'pre-line' }}>{error}</p>}
          <div className="sys-actions">
            {savedAt && !saving && !dirty && <span className="small" style={{ color: 'var(--ok)' }}>✓ {t('연결을 확인하고 저장했습니다.')}</span>}
            {dirty && <span className="small muted">{t('저장하지 않은 변경')}</span>}
            <button type="button" className="btn ghost" onClick={revert} disabled={!dirty || saving}>{t('되돌리기')}</button>
            <button className="btn" type="submit" disabled={!canSave}>{saving ? t('연결 확인 중…') : t('연결 확인 후 저장')}</button>
          </div>
          <p className="hint sys-foot">{t('저장하기 전에 실제로 접속해 보고, 성공해야 저장합니다. 비밀번호는 NCH 폴더의 .viz-db-config.json(git 제외)에 저장되니 공용 PC에서는 web/.env.local 을 권장합니다.')}</p>
        </form>
      )}
    </section>
  );
}
