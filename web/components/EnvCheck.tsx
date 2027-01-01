'use client';

import { useRef } from 'react';
import { useT } from './I18nProvider';
import DesignPortsPanel from './DesignPortsPanel';
import JavaSandboxPanel from './JavaSandboxPanel';
import MigrateBuildPanel from './MigrateBuildPanel';
import SpaTemplatesPanel from './SpaTemplatesPanel';
import ModelManager from './ModelManager';
import { fmtTime } from './util';
import type { EnvReport } from '@/lib/env';

const ICON = { ok: '✅', warn: '⚠️', fail: '🚨' } as const;

/**
 * 실행 환경 점검(Python·aider·Playwright·Ollama·모델) — 2026-12-24 "환경 점검" 메뉴를 없애고
 * 환경설정 화면 안으로 옮김(예전 app/env/page.tsx 내용 그대로). 점검 결과는 환경설정 화면이 한 번 받아
 * 위쪽 상태 줄과 같이 쓴다(점검에 몇 초 걸리므로 두 번 부르지 않게).
 */
export default function EnvCheck({ rep, busy, err, onReload, isFull = false }: { rep: EnvReport | null; busy: boolean; err: string; onReload: () => void; isFull?: boolean }) {
  const t = useT();
  const pullRef = useRef<((model: string) => void) | null>(null);
  const fails = rep?.checks.filter((c) => c.state === 'fail').length ?? 0;

  const okN = rep?.checks.filter((c) => c.state === 'ok').length ?? 0;

  return (
    <section className="card" id="env">
      <div className="st-env-head">
        <div>
          <h2 style={{ margin: 0 }}>{t('환경 점검')}</h2>
          {rep && <p className="muted small" style={{ margin: '4px 0 0' }}>{t('{ok}/{n} 정상', { ok: okN, n: rep.checks.length })} · {t('{time} 확인', { time: fmtTime(rep.checkedAt) })}</p>}
        </div>
        {rep && (fails ? <span className="sys-state warn">{t('문제 {n}건', { n: fails })}</span> : <span className="sys-state ok">{t('실행 가능')}</span>)}
        <span className="grow" />
        <button className="btn ghost" onClick={onReload} disabled={busy}>{busy ? t('확인 중…') : t('다시 확인')}</button>
      </div>
      {err && <p className="err">{err}</p>}
      {!rep ? (
        <div className="empty" style={{ marginTop: 12 }}>{t('확인 중… (aider 버전 확인에 몇 초 걸립니다)')}</div>
      ) : (
        <>
          <ul className="st-checks">
            {rep.checks.map((c) => (
              <li key={c.key} className={`st-check ${c.state}`}>
                <span className="st-check-icon" aria-hidden>{ICON[c.state]}</span>
                {/* Python·aider·Ollama 처럼 원래 영어인 이름은 번역하지 않음(사전에 없어 경고만 남) */}
                <b className="st-check-name">{/[가-힣]/.test(c.label) ? t(c.label) : c.label}</b>
                <span className="st-check-detail">
                  <span className="mono small">{c.detail}</span>
                  {c.hint && <span className="small st-hint">→ {c.hint}</span>}
                  {isFull && rep && c.key === 'vision' && c.state !== 'ok' && rep.visionModel && (
                    <span><button type="button" className="btn ghost sm" onClick={() => pullRef.current?.(rep.visionModel!)}>{t('{model} 받기', { model: rep.visionModel })}</button></span>
                  )}
                </span>
              </li>
            ))}
          </ul>

          <ModelManager rep={rep} isFull={isFull} onChanged={onReload} pullRef={pullRef} />
          <DesignPortsPanel isFull={isFull} />
          <SpaTemplatesPanel isFull={isFull} />
          <JavaSandboxPanel isFull={isFull} />
          <MigrateBuildPanel isFull={isFull} />
        </>
      )}
    </section>
  );
}
