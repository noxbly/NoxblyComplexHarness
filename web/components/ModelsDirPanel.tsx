'use client';

import { useCallback, useEffect, useState } from 'react';
import { useT } from './I18nProvider';

type Match = 'same' | 'partial' | 'none' | 'unknown';
type Source = 'config' | 'env' | 'user-env' | 'default';
interface DirCheck { path: string; exists: boolean; models: string[]; match: Match; source?: Source; }
interface DirInfo {
  current: DirCheck; detected: DirCheck; check: DirCheck | null;
  disk: { free: number; total: number } | null; ollamaConnected: boolean; platform: string;
}

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)}GB`;

/**
 * Ollama 모델 폴더 (2026-12-25) — PC·맥마다 다른 경로를 이 PC 설정으로 정함(.viz-harness.json).
 * NCH 가 "보는" 위치(디스크 공간 확인·일치 점검)일 뿐 Ollama 의 저장 위치를 옮기지는 않으므로,
 * Ollama 가 쓰는 폴더와 같은지 늘 함께 보여 주고, 다르면 Ollama 쪽에서 바꾸는 방법을 안내한다.
 */
export default function ModelsDirPanel({ isFull, onChanged }: { isFull: boolean; onChanged: () => void }) {
  const t = useT();
  const [info, setInfo] = useState<DirInfo | null>(null);
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState('');
  const [preview, setPreview] = useState<DirCheck | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch('/api/settings/ollama-dir', { cache: 'no-store' }).catch(() => null);
    if (r?.ok) setInfo(await r.json());
  }, []);
  useEffect(() => { load(); }, [load]);

  const srcLabel: Record<Source, string> = {
    config: t('환경설정에서 지정'),
    env: t('OLLAMA_MODELS 환경변수'),
    'user-env': t('사용자 환경변수 OLLAMA_MODELS'),
    default: t('Ollama 기본 위치'),
  };
  const matchBadge = (c: DirCheck, connected: boolean) => {
    if (!c.exists) return <span className="sys-state warn">{t('폴더 없음')}</span>;
    if (!connected || c.match === 'unknown') return <span className="sys-state warn">{t('Ollama 연결 안 됨 — 일치 확인 불가')}</span>;
    if (c.match === 'same') return <span className="sys-state ok">✓ {t('Ollama 가 쓰는 폴더와 같음')}</span>;
    if (c.match === 'partial') return <span className="sys-state warn">{t('일부 모델만 같음')}</span>;
    return <span className="sys-state warn">⚠ {t('Ollama 가 쓰는 폴더가 아님')}</span>;
  };

  async function check() {
    setErr('');
    setPreview(null);
    const p = val.trim();
    if (!p) return;
    const r = await fetch(`/api/settings/ollama-dir?check=${encodeURIComponent(p)}`, { cache: 'no-store' });
    const j: DirInfo = await r.json();
    if (!j.check) return setErr(t('전체 경로(절대 경로)를 입력하세요.'));
    setPreview(j.check);
  }

  async function save(path: string | null) {
    setErr('');
    setBusy(true);
    try {
      const r = await fetch('/api/settings/ollama-dir', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
      const j = await r.json();
      if (!r.ok) return setErr(j.error || t('저장하지 못했습니다.'));
      setInfo(j);
      setEditing(false);
      setPreview(null);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  if (!info) return null;
  const c = info.current;
  const mac = info.platform === 'darwin';
  const win = info.platform === 'win32';

  return (
    <div className="md">
      <div className="md-row">
        <span className="md-label">{t('모델 폴더')}</span>
        <span className="mono md-path" title={c.path}>{c.path}</span>
        {matchBadge(c, info.ollamaConnected)}
        <span className="grow" />
        {isFull && !editing && <button type="button" className="btn ghost sm" onClick={() => { setEditing(true); setVal(c.path); setPreview(null); setErr(''); }}>{t('경로 변경')}</button>}
      </div>
      <div className="muted small md-sub">
        {c.source && srcLabel[c.source]}
        {' · '}{t('모델 {n}개', { n: c.models.length })}
        {info.disk && <> · {t('남은 공간 {free} / {total}', { free: gb(info.disk.free), total: gb(info.disk.total) })}</>}
        {c.source === 'config' && info.detected.path !== c.path && <> · {t('자동으로 찾은 폴더: {path}', { path: info.detected.path })}</>}
      </div>

      {editing && (
        <div className="md-edit">
          <div className="md-edit-row">
            <input type="text" value={val} onChange={(e) => { setVal(e.target.value); setPreview(null); }} placeholder={mac ? '/Users/me/.ollama/models' : win ? 'D:\\ollama\\models' : '/usr/share/ollama/.ollama/models'} autoFocus />
            <button type="button" className="btn ghost sm" onClick={check} disabled={!val.trim()}>{t('점검')}</button>
            <button type="button" className="btn sm" onClick={() => save(val.trim())} disabled={busy || !val.trim()}>{t('저장')}</button>
            <button type="button" className="btn ghost sm" onClick={() => { setEditing(false); setErr(''); setPreview(null); }}>{t('닫기')}</button>
          </div>
          {preview && (
            <div className="md-preview small">
              {matchBadge(preview, info.ollamaConnected)}{' '}
              {preview.exists ? t('이 폴더의 모델 {n}개', { n: preview.models.length }) + (preview.models.length ? `: ${preview.models.join(', ')}` : '') : t('폴더가 없습니다.')}
            </div>
          )}
          {err && <p className="err small" style={{ margin: '6px 0 0' }}>{err}</p>}
          <div className="md-edit-foot">
            {c.source === 'config' && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => save(null)}>{t('자동 찾기로 ({path})', { path: info.detected.path })}</button>}
            <span className="muted small">{t('이 PC에만 저장됩니다(NCH/.viz-harness.json). 맥·다른 PC는 각자 정하세요.')}</span>
          </div>
        </div>
      )}

      {(c.match === 'none' || c.match === 'partial' || !c.exists) && (
        <p className="small md-warn">
          {t('NCH 의 경로 설정은 모델 파일을 옮기지 않습니다. Ollama 가 실제로 쓰는 폴더와 다르면 남은 공간 확인이 틀릴 수 있으니, 아래 방법으로 Ollama 쪽 위치를 바꾸거나 이 경로를 Ollama 폴더로 맞추세요.')}
        </p>
      )}
      <details className="md-help">
        <summary>{t('Ollama 가 모델을 저장하는 위치 바꾸기')}</summary>
        <ul className="small">
          <li><b>Windows</b> — {t('Ollama 앱 Settings 의 Model location 을 바꾸거나, 사용자 환경변수 OLLAMA_MODELS 를 정한 뒤 Ollama 를 다시 시작. 앱 설정이 환경변수보다 우선합니다.')}</li>
          <li><b>macOS</b> — {t('Ollama 앱 Settings 의 Model location, 또는 터미널에서')} <code>launchctl setenv OLLAMA_MODELS /경로</code> {t('후 Ollama 를 다시 시작.')}</li>
          <li><b>Linux</b> — <code>sudo systemctl edit ollama</code> {t('에')} <code>Environment=&quot;OLLAMA_MODELS=/경로&quot;</code> {t('추가 후')} <code>sudo systemctl restart ollama</code></li>
          <li>{t('이미 받은 모델을 옮기려면 Ollama 를 끈 상태에서 models 폴더(blobs·manifests)를 통째로 새 위치로 복사하세요.')}</li>
        </ul>
      </details>
    </div>
  );
}
