'use client';

/**
 * java 모드 JUnit 테스트 입력 (2026-12-25 java 2단계) — "모델이 만들기 → 사람이 확인·수정 → 실행".
 * 테스트가 정답 기준이라 기대값을 사람이 확인하게 하고, 실행 중 모델에게는 읽기 전용으로만 준다.
 * 폼 필드: useTest(on), javaTest(코드), javaTestSource(auto|manual).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from './I18nProvider';
import { sandboxLabel, useSandboxStatus } from './JavaSandboxPanel';
import { unparen } from './PlanPicker';

interface Job { id: string; state: 'running' | 'done' | 'error' | 'canceled'; startedAt: string; sec?: number; code?: string; error?: string; model: string; }

const skeleton = (cls: string) => `import org.junit.jupiter.api.*;
import static org.junit.jupiter.api.Assertions.*;
import java.io.*;

class ${cls}Test {
    private String run() throws Exception {
        PrintStream old = System.out;
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        System.setOut(new PrintStream(buf, true, "UTF-8"));
        try { ${cls}.main(new String[0]); } finally { System.setOut(old); }
        return buf.toString("UTF-8");
    }

    @Test void 결과_확인() throws Exception {
        String out = run();
        assertTrue(out.matches("(?s).*\\\\b42\\\\b.*"), "42 가 출력에 없음");
    }
}
`;

// SPA 동작 테스트 뼈대 (12-26) — spa-test.js 가 test·page·assert 만 넘겨줌
const spaSkeleton = `// 각 test 는 앱을 새로 연 상태에서 시작 — page: Playwright Page, assert: node:assert/strict
test('버튼을 누르면 결과가 보인다', async ({ page, assert }) => {
  await page.getByRole('button', { name: '+1' }).click();
  assert.ok((await page.getByRole('heading').textContent()).includes('1'), '한 번 누른 뒤 1 이 보여야 함');
});
`;

/** SPA 동작 테스트가 화면 문구로 요소를 찾는데 그 문구가 작업 지시에 없으면 짐작일 수 있음 (12-26 실모델: 7b 가 placeholder '할 일을 입력하세요' 를 짐작) */
function guessedTexts(code: string, task: string): string[] {
  const re = /getBy(?:Placeholder|Text|Label|Title)\(\s*(['"`])([^'"`]+)\1|name:\s*(['"`])([^'"`]+)\3/g;
  const norm = (x: string) => x.replace(/\s+/g, '').toLowerCase();
  const tk = norm(task);
  const out = new Set<string>();
  for (const m of code.matchAll(re)) {
    const txt = (m[2] ?? m[4] ?? '').trim();
    if (txt && !tk.includes(norm(txt))) out.add(txt);
  }
  return [...out];
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** mode: 'java'(JUnit, 12-25) 또는 'spa'(Playwright 동작 테스트, 12-26) — 부모는 모드가 바뀌면 key 로 새로 그림 */
export default function JavaTestPicker({ task, target, ladder, initial, mode = 'java', spaFramework = null, defaultOn = true }: {
  task: string; target: string; ladder: string[]; initial?: { code: string; source: 'auto' | 'manual' } | null; mode?: 'java' | 'spa'; spaFramework?: string | null;
  /** 웹 페이지는 빠르게 만들어 보는 일이 많아 기본 끔 (12-26) */
  defaultOn?: boolean;
}) {
  const t = useT();
  const isSpa = mode === 'spa';
  const cls = target.replace(/\.java$/, '') || 'Main';
  const [use, setUse] = useState(defaultOn || !!initial);
  const { st: sandbox } = useSandboxStatus();
  const [code, setCode] = useState(initial?.code ?? '');
  const [source, setSource] = useState<'auto' | 'manual'>(initial?.source ?? 'manual');
  const [job, setJob] = useState<Job | null>(null);
  const [err, setErr] = useState('');
  const [junit, setJunit] = useState<{ installed: boolean } | null>(null);
  const [installing, setInstalling] = useState(false);
  const [now, setNow] = useState(Date.now());
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  // 테스트는 한 번만 만들고 정답 기준이 되므로 기본은 모델 순서의 마지막(가장 큰) 모델 —
  // 12-25 시험: 3b 는 1~100 소수 문제에 997까지·100줄 같은 틀린 기대값을 썼고 7b 는 맞게 씀
  const models = ladder.filter((m) => m.startsWith('ollama/'));
  const [testModel, setTestModel] = useState('');
  const modelKey = models.join(',');
  useEffect(() => { setTestModel(models[models.length - 1] ?? ''); }, [modelKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (initial) { setCode(initial.code); setSource(initial.source); } }, [initial]);
  useEffect(() => {
    if (isSpa) return; // SPA 동작 테스트는 이미 있는 Playwright 로 실행 — JUnit 불필요
    fetch('/api/settings/junit', { cache: 'no-store' }).then((r) => r.json()).then(setJunit).catch(() => setJunit(null));
  }, [isSpa]);

  const stopPoll = () => { if (poll.current) clearInterval(poll.current); poll.current = null; };
  useEffect(() => stopPoll, []);
  const watch = useCallback((id: string) => {
    stopPoll();
    poll.current = setInterval(async () => {
      setNow(Date.now());
      const r = await fetch(`/api/tests/${id}`, { cache: 'no-store' }).catch(() => null);
      const j = r && r.ok ? await r.json().catch(() => null) : null;
      if (!j?.job) return;
      setJob(j.job);
      if (j.job.state !== 'running') {
        stopPoll();
        if (j.job.state === 'done' && j.job.code) { setCode(j.job.code); setSource('auto'); }
      }
    }, 2000);
  }, []);

  async function generate() {
    setErr('');
    const r = await fetch('/api/tests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task, target, model: testModel, mode: spaFramework === 'html' || spaFramework === 'viz' ? spaFramework : mode, spaFramework }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return setErr(j.error || t('테스트 생성을 시작하지 못했습니다.'));
    setJob(j.job);
    watch(j.job.id);
  }
  async function cancel() {
    if (job) await fetch(`/api/tests/${job.id}`, { method: 'DELETE' });
  }
  async function install() {
    setInstalling(true);
    setErr('');
    const r = await fetch('/api/settings/junit', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    setInstalling(false);
    if (!r.ok) return setErr(j.error || t('JUnit 을 받지 못했습니다.'));
    setJunit({ installed: true });
  }

  const running = job?.state === 'running';
  const elapsed = running ? Math.max(0, Math.round((now - new Date(job!.startedAt).getTime()) / 1000)) : 0;
  const nameOk = isSpa || !code.trim() || new RegExp(`\\bclass\\s+${cls}Test\\b`).test(code);
  const guessed = isSpa && code.trim() ? guessedTexts(code, task) : [];
  const count = isSpa ? (code.match(/(^|\n)\s*test\s*\(/g) ?? []).length : (code.match(/@Test\b/g) ?? []).length;

  return (
    <div className={`jt${use ? ' on' : ''}`}>
      {/* java 실행 격리 상태 (12-26) — 거부·격리 없음이면 실행 전에 알림 (SPA 동작 테스트는 브라우저 안에서만 앱을 실행하므로 해당 없음) */}
      {!isSpa && sandbox && sandbox.kind === 'none' && (
        <div className="notice bad small" style={{ margin: 0 }}>{t('이 PC에서는 java 실행이 거부됩니다: {why}', { why: sandbox.reason })} — <a href="/settings#env">{t('환경설정')}</a></div>
      )}
      {!isSpa && sandbox && sandbox.kind === 'unsafe' && (
        <div className="notice small" style={{ margin: 0, borderColor: 'var(--warn)' }}>{t('⚠️ java 를 격리 없이 실행하도록 설정돼 있습니다 — 믿을 수 있는 작업만 실행하세요.')}</div>
      )}
      {!isSpa && sandbox && (sandbox.kind === 'container' || sandbox.kind === 'securitymanager') && (
        <span className="muted small">{t('실행 격리')}: {sandboxLabel(t, sandbox)}</span>
      )}
      <div className="jt-head">
        <label className="check">
          <input type="checkbox" name="useTest" checked={use} onChange={(e) => setUse(e.target.checked)} />
          <b style={{ whiteSpace: 'nowrap' }}>{isSpa ? t('동작 테스트로 확인') : t('JUnit 테스트로 확인')}</b>
        </label>
        <span className="muted small jt-desc">{unparen(!isSpa ? t('(권장 — 없으면 "컴파일되고 무언가 출력"만 봄)') : spaFramework === 'html' || spaFramework === 'viz' ? t('(없으면 "오류 없이 열리고 넘치지 않음"만 봄 — 버튼·입력이 요청대로 동작하는지 보려면 켜세요)') : t('(권장 — 없으면 "빌드되고 화면이 그려짐"만 봄)'))}</span>
      </div>
      {use && (
        <div className="jt-body">
          {!isSpa && junit && !junit.installed && (
            <div className="notice small" style={{ margin: 0 }}>
              {t('이 PC에 JUnit 실행 파일이 없습니다.')}{' '}
              <button type="button" className="btn sm" onClick={install} disabled={installing}>{installing ? t('받는 중…') : t('JUnit 받기 (약 2.7MB)')}</button>
            </div>
          )}
          <div className="jt-bar">
            <button type="button" className="btn ghost sm" onClick={generate} disabled={running || !task.trim()} title={task.trim() ? '' : t('작업 지시를 먼저 입력하세요.')}>
              {code.trim() ? t('테스트 다시 만들기') : t('작업 지시로 테스트 만들기')}
            </button>
            {models.length > 1 && (
              <select className="jt-model" value={testModel} onChange={(e) => setTestModel(e.target.value)} disabled={running} title={t('테스트를 만들 모델 — 큰 모델일수록 기대값이 정확함')} aria-label={t('테스트를 만들 모델')}>
                {models.map((m) => <option key={m} value={m}>{m.replace(/^ollama\//, '')}</option>)}
              </select>
            )}
            {!code.trim() && <button type="button" className="btn ghost sm" onClick={() => { setCode(isSpa ? spaSkeleton : skeleton(cls)); setSource('manual'); }}>{t('뼈대 넣기 (직접 작성)')}</button>}
            {running && (
              <span className="small">
                <span className="pulse">{t('모델이 테스트를 쓰는 중… {t}', { t: mmss(elapsed) })}</span>{' '}
                <span className="muted mono">{job!.model}</span>{' '}
                <button type="button" className="linkbtn small" onClick={cancel}>{t('취소')}</button>
              </span>
            )}
            {job?.state === 'done' && !running && <span className="muted small">{t('{n}초 만에 만들었습니다 — 기대값을 확인하세요.', { n: job.sec ?? 0 })}</span>}
            {job?.state === 'canceled' && <span className="muted small">{t('취소했습니다.')}</span>}
          </div>
          {job?.state === 'error' && <p className="err small" style={{ margin: 0 }}>{job.error}</p>}
          <textarea
            name="javaTest" className="jt-code mono" rows={code.trim() ? 14 : 4} spellCheck={false} value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={isSpa ? t("여기에 app.test.js — test('이름', async ({ page, assert }) => { … }) 형식, 위 버튼으로 만들거나 직접 쓰세요") : t('여기에 {cls}Test.java (JUnit 5) — 위 버튼으로 만들거나 직접 쓰세요', { cls })}
          />
          <input type="hidden" name="javaTestSource" value={source} />
          {guessed.length > 0 && (
            <p className="small" style={{ margin: 0, color: 'var(--warn)' }}>
              {t('⚠️ 작업 지시에 없는 문구로 요소를 찾습니다 — 모델이 짐작한 것일 수 있으니 지시에 그 문구를 적거나 테스트를 고치세요:')}{' '}
              {guessed.map((g) => <span key={g} className="tag mono" style={{ marginRight: 4 }}>{g}</span>)}
            </p>
          )}
          {!nameOk && <p className="err small" style={{ margin: 0 }}>{t('클래스 이름이 {cls}Test 여야 합니다 (대상 파일 {target} 기준).', { cls, target })}</p>}
          <p className="muted small" style={{ margin: 0 }}>
            {count > 0 && <>{t('테스트 {n}개', { n: count })} · </>}
            {isSpa
              ? t(spaFramework === 'html' || spaFramework === 'viz' ? '만든 페이지를 브라우저로 열어 테스트대로 눌러 봅니다(여러 페이지면 링크로 이동하며). 모델이 만든 테스트는 문구·동작을 짐작해 틀릴 수 있으니 실행 전에 확인하세요(테스트 코드에는 page·assert 만 쓸 수 있음). 실행 중 모델은 이 테스트를 볼 수만 있고, 모두 통과해야 성공입니다.' : '빌드된 앱을 브라우저로 열어 테스트대로 눌러 봅니다. 모델이 만든 테스트는 문구·동작을 짐작해 틀릴 수 있으니 실행 전에 확인하세요(테스트 코드에는 page·assert 만 쓸 수 있음). 실행 중 모델은 이 테스트를 볼 수만 있고, 모두 통과해야 성공입니다.')
              : t('모델이 만든 테스트는 기대값이 틀릴 수 있으니 실행 전에 확인하세요. 실행 중 모델은 이 테스트를 볼 수만 있고 고칠 수 없으며, 모두 통과해야 성공입니다.')}
          </p>
          {err && <p className="err small" style={{ margin: 0 }}>{err}</p>}
        </div>
      )}
    </div>
  );
}
