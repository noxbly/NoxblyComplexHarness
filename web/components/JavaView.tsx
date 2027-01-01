'use client';

/**
 * java 모드 결과 보기 (2026-12-25 1단계) — 미리보기 대신 소스 코드와 그 시도의 실행 출력(out-<사다리>-<시도>.txt).
 * 출력 파일은 harness.py 가 검증할 때 씀: 첫 줄 "$ java Main (JDK · 시간 · 종료 코드)", 이어서 표준 출력·표준 오류.
 */
import { useEffect, useState } from 'react';
import { useT } from './I18nProvider';
import { fileUrl } from './util';

export default function JavaView({ id, file, outFile, version, testFile = null }: { id: string; file: string; outFile: string | null; version: number; testFile?: string | null }) {
  const t = useT();
  const [code, setCode] = useState<string | null>(null);
  const [out, setOut] = useState<string | null>(null);
  const [test, setTest] = useState<string | null>(null);
  useEffect(() => {
    if (!testFile) return setTest(null);
    fetch(fileUrl(id, testFile, 0), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then(setTest).catch(() => setTest(null));
  }, [id, testFile]);

  useEffect(() => {
    let alive = true;
    fetch(fileUrl(id, file, version), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((x) => alive && setCode(x)).catch(() => alive && setCode(null));
    if (outFile) fetch(fileUrl(id, outFile, version), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((x) => alive && setOut(x)).catch(() => alive && setOut(null));
    else setOut(null);
    return () => { alive = false; };
  }, [id, file, outFile, version]);

  const head = out?.split('\n')[0] ?? '';
  const stdout = out ? section(out, '--- 표준 출력 ---', '--- 표준 오류 ---') : '';
  const stderr = out ? section(out, '--- 표준 오류 ---', out.includes('--- 테스트 ---') ? '--- 테스트 ---' : null) : '';
  // JUnit 결과(12-25 2단계): 트리(✔/✘)와 실패 메시지만 — 하단 집계 표는 첫 줄의 tests n/m 으로 충분
  const tests = out ? section(out, '--- 테스트 ---', null) : '';
  const testLines = tests.split('\n').filter((l) => l.trim() && !/^\[\s*\d+ (containers|tests) /.test(l) && !/^Test run finished/.test(l) && !/^[╷└├│]\s*$/.test(l));
  const testFail = /✘/.test(tests);
  const lines = code?.split('\n') ?? [];

  return (
    <div className="jv">
      <div className="jv-out">
        <div className="jv-label">{t('실행 결과')} {head && <span className="mono muted small">{head.replace(/^\$\s*/, '')}</span>}</div>
        {out === null ? (
          <div className="muted small">{t('이 시도의 실행 출력이 없습니다 (컴파일 실패 또는 아직 검증 전).')}</div>
        ) : (
          <>
            <pre className="out jv-stdout">{stdout.trim() || t('(출력 없음)')}</pre>
            {stderr.trim() && <pre className="out jv-stderr">{stderr.trim()}</pre>}
            {tests.trim() && (
              <>
                <div className="jv-label">{t('JUnit 테스트')} <span className={testFail ? 'bad-t small' : 'ok-t small'}>{testFail ? t('실패 있음') : t('모두 통과')}</span></div>
                <pre className={`out jv-tests${testFail ? ' fail' : ''}`}>{testLines.join('\n')}</pre>
              </>
            )}
          </>
        )}
      </div>
      {test !== null && (
        <details className="jv-testsrc">
          <summary className="jv-label">{t('테스트 코드')} <span className="mono muted small">{testFile}</span> <span className="muted small">{t('(모델은 읽기만 함)')}</span></summary>
          <pre className="jv-code mono"><code>{test}</code></pre>
        </details>
      )}
      <div className="jv-label">{t('소스 코드')} <span className="mono muted small">{file.replace(/^work\//, '')}</span></div>
      {code === null ? (
        <div className="muted small">{t('불러오는 중…')}</div>
      ) : (
        <pre className="jv-code mono"><code>{lines.map((l, k) => <span key={k} className="jv-line"><span className="jv-ln">{k + 1}</span>{l || ' '}{'\n'}</span>)}</code></pre>
      )}
    </div>
  );
}

function section(text: string, start: string, end: string | null): string {
  const i = text.indexOf(start);
  if (i < 0) return '';
  const from = i + start.length;
  const j = end ? text.indexOf(end, from) : -1;
  return text.slice(from, j < 0 ? undefined : j);
}
