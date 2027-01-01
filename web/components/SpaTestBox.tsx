'use client';

/**
 * SPA 동작 테스트 결과 (2026-12-26 SPA 2단계) — 미리보기 아래에 그 시도의 결과(out-<사다리>-<시도>.txt 의 "--- 테스트 ---")와 테스트 코드.
 */
import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';
import { fileUrl } from './util';

export default function SpaTestBox({ id, outFile, testFile, version }: { id: string; outFile: string | null; testFile: string; version: number }) {
  const t = useT();
  const [out, setOut] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (outFile) fetch(fileUrl(id, outFile, version), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((x) => alive && setOut(x)).catch(() => alive && setOut(null));
    else setOut(null);
    fetch(fileUrl(id, testFile, 0), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((x) => alive && setCode(x)).catch(() => alive && setCode(null));
    return () => { alive = false; };
  }, [id, outFile, testFile, version]);

  const i = out?.indexOf('--- 테스트 ---') ?? -1;
  const lines = i >= 0 ? out!.slice(i + '--- 테스트 ---'.length).split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const fail = lines.some((l) => l.startsWith('✘')) || (lines.length > 0 && !lines.some((l) => l.startsWith('✔')));
  return (
    <div className="spa-tests">
      <div className="jv-label">
        {t('동작 테스트')}{' '}
        {lines.length > 0 && <span className={fail ? 'bad-t small' : 'ok-t small'}>{fail ? t('실패 있음') : t('모두 통과')}</span>}
      </div>
      {lines.length === 0
        ? <div className="muted small">{t('이 시도는 동작 테스트까지 가지 못했습니다 (빌드·화면 검사 실패 또는 아직 진행 중).')}</div>
        : <ul className="spa-test-list small">{lines.map((l, k) => <li key={k} className={l.startsWith('✔') ? 'ok-t' : l.startsWith('✘') ? 'bad-t' : 'muted'}>{l}</li>)}</ul>}
      {code !== null && (
        <details className="jv-testsrc">
          <summary className="jv-label">{t('테스트 코드')} <span className="mono muted small">{testFile}</span> <span className="muted small">{t('(모델은 읽기만 함)')}</span></summary>
          <pre className="jv-code mono"><code>{code}</code></pre>
        </details>
      )}
    </div>
  );
}
