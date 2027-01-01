'use client';

import { useState } from 'react';
import { useT } from './I18nProvider';
import { Finding, SEV_LABEL } from '@/lib/migration-types';

/** 진단 항목 한 줄 (보고서·변환 후 남은 것 공통) — 펼치면 조치와 위치 */
export default function MigFinding({ f }: { f: Finding }) {
  const t = useT();
  const [more, setMore] = useState(false);
  const hits = more ? f.hits : f.hits.slice(0, 10);
  return (
    <li className={`mg-finding mg-sev-${f.severity}`}>
      <details>
        <summary>
          <span className={`tag mg-sev-${f.severity}`}>{t(SEV_LABEL[f.severity])}</span>
          <b>{t(f.titleTpl ?? f.title, f.vars)}</b>
          <span className="muted small"> · {t(f.category)} · {t('{n}곳 / 파일 {m}개', { n: f.count, m: f.fileCount })}</span>
        </summary>
        <p className="small mg-advice">{t(f.advice)}</p>
        {f.note && <p className="muted small" style={{ margin: '0 0 6px' }}>{t(f.note)}</p>}
        <ul className="mg-hits">
          {hits.map((h, i) => (
            <li key={i}>
              <span className="mono mg-loc">{h.file}{h.line ? `:${h.line}` : ''}</span>
              {h.text && <code className="mg-code">{h.text}</code>}
            </li>
          ))}
        </ul>
        {(f.hits.length > 10 && !more) && <button type="button" className="btn ghost sm" onClick={() => setMore(true)}>{t('{n}곳 더 보기', { n: f.hits.length - 10 })}</button>}
        {f.count > f.hits.length && <p className="muted small">{t('… 외 {n}곳 (보고서에는 규칙마다 {m}곳까지 기록)', { n: f.count - f.hits.length, m: f.hits.length })}</p>}
      </details>
    </li>
  );
}
