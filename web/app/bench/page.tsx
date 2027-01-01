'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '@/components/I18nProvider';
import { fmtTime } from '@/components/util';
import type { Batch } from '@/lib/batches';
import type { EnvReport } from '@/lib/env';
import { SPA_TARGET, type RunMode, type SpaFramework } from '@/lib/types';
import JavaTestPicker from '@/components/JavaTestPicker';
import PlanPicker from '@/components/PlanPicker';
import TemplatePicker, { type TemplateItem } from '@/components/TemplatePicker';
import { KindHint, KindSeg, loadKind, loadMultiPage, loadSpaFw, saveKind, saveMultiPage, saveSpaFw } from '@/components/KindPicker';
import { PageSizeSelect, PagerBar, usePager } from '@/components/Pager';

interface BatchRow { batch: Batch; total: number; finished: number; passed: number; active: boolean; }
const VIZ_SOURCES = ['viz-template.html', 'fourier.html', 'pendulum.html', 'pythagoras.html', 'trig.html'];
const reps = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

export default function BenchPage() {
  const t = useT();
  const router = useRouter();
  const [list, setList] = useState<BatchRow[] | null>(null);
  // 비교 기록 페이지 나누기·역순 번호 (12-26, 실행 기록과 같은 부품 — 개수는 따로 기억)
  const pg = usePager(list?.length ?? 0, 'viz_bench_page_size');
  const [sources, setSources] = useState<string[]>([]);
  const [env, setEnv] = useState<EnvReport | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [repeats, setRepeats] = useState(2);
  const [extra, setExtra] = useState('');
  const [target, setTarget] = useState('index.html');
  const [mode, setMode] = useState<RunMode>('html');
  const [fw, setFw] = useState<SpaFramework>('react');
  const [temps, setTemps] = useState('');
  const [taskText, setTaskText] = useState('');
  const [plan, setPlan] = useState('');
  const [multiPage, setMultiPage] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const targetTouched = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const taskRef = useRef<HTMLTextAreaElement>(null);
  // 12-27 템플릿(자주 쓰는 지시) — 지시를 채우고 만들 것 종류까지 맞춤
  const applyTemplate = (x: TemplateItem) => {
    onMode(x.mode);
    if (x.mode === 'spa' && x.spaFramework) { setFw(x.spaFramework); saveSpaFw(x.spaFramework); setTarget(SPA_TARGET[x.spaFramework]); }
    if (x.mode === 'html') onMulti(x.multiPage);
    if (taskRef.current) taskRef.current.value = x.task;
    setTaskText(x.task);
    taskRef.current?.focus();
  };
  const [source, setSource] = useState('');
  const [maxIters, setMaxIters] = useState('3');
  const [editFormat, setEditFormat] = useState('whole');
  const [aiderTimeout, setAiderTimeout] = useState('');
  const [order, setOrder] = useState('grouped');
  const [adv, setAdv] = useState(false);
  useEffect(() => {
    try { setAdv(localStorage.getItem('viz_bench_adv') === '1'); } catch { /* 무시 */ }
  }, []);
  const toggleAdv = (open: boolean) => {
    setAdv(open);
    try { localStorage.setItem('viz_bench_adv', open ? '1' : '0'); } catch { /* 무시 */ }
  };

  const load = useCallback(async () => {
    try {
      const [b, r] = await Promise.all([fetch('/api/batches', { cache: 'no-store' }).then((x) => x.json()), fetch('/api/runs', { cache: 'no-store' }).then((x) => x.json())]);
      setList(b.batches);
      setSources(r.sources);
    } catch {
      /* 다음 주기 */
    }
  }, []);
  useEffect(() => {
    load();
    fetch('/api/env', { cache: 'no-store' }).then((r) => r.json()).then((e: EnvReport) => {
      setEnv(e);
      // 기본 선택: 하네스 기본 순서에 있는 모델 중 받은 것
      setPicked(e.ladder.filter((m) => e.models.some((x) => !x.cloud && `ollama/${x.name}` === m)));
    }).catch(() => {});
  }, [load]);
  const anyActive = !!list?.some((b) => b.active);
  useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [anyActive, load]);

  const modelCount = new Set([...picked, ...extra.split(',').map((s) => s.trim()).filter(Boolean)]).size;
  const cells = modelCount * repeats;

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const r = await fetch('/api/batches', { method: 'POST', body: new FormData(e.currentTarget) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `요청 실패 (${r.status})`);
      router.push(`/bench/${j.id}`);
    } catch (ex) {
      setErr((ex as Error).message);
      setBusy(false);
    }
  }

  async function remove(b: Batch) {
    if (!confirm(t('이 비교 실행과 안에 든 실행 {n}건의 기록을 모두 지울까요?', { n: b.cells.length }))) return;
    const r = await fetch(`/api/batches/${b.id}`, { method: 'DELETE' });
    if (!r.ok) alert((await r.json()).error || '삭제 실패');
    load();
  }

  const extraList = extra.split(',').map((s) => s.trim()).filter(Boolean);
  const isJava = mode === 'java';
  // 종류·SPA 프레임워크에 맞춰 대상 파일을 바꿔 줌 (java 12-25, SPA 12-26 — SPA 는 프레임워크마다 고정)
  const targetFor = (v: RunMode, f: SpaFramework, cur: string) =>
    v === 'spa' ? SPA_TARGET[f] : v === 'java' ? (cur.endsWith('.java') ? cur : 'Main.java') : /\.html?$/.test(cur) ? cur : 'index.html';
  const onMode = (v: RunMode, remember = true) => {
    setMode(v);
    if (remember) saveKind(v);
    setTarget((cur) => targetFor(v, fw, cur));
    if (source && (v === 'spa' || (v === 'java') !== source.endsWith('.java'))) setSource('');
  };
  const onFw = (f: SpaFramework, remember = true) => {
    setFw(f);
    if (remember) saveSpaFw(f);
    if (mode === 'spa') setTarget(SPA_TARGET[f]);
  };
  // 한 페이지·여러 페이지 (12-26): 종류 옆 두 번째 칸. 바꾸면 명세도 새로 (PlanPicker key)
  const onMulti = (on: boolean, remember = true) => {
    setMultiPage(on);
    if (remember) saveMultiPage(on);
  };
  // 마지막으로 고른 종류로 시작 (다시 실행이면 원래 실행의 종류 그대로)
  useEffect(() => {
    const k = loadKind();
    const f = loadSpaFw();
    if (f) setFw(f);
    const mp = loadMultiPage();
    if (mp !== null) setMultiPage(mp);
    if (k && k !== mode) { setMode(k); setTarget((cur) => targetFor(k, f ?? fw, cur)); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // 반복마다 temperature (12-25): 값 1개면 모든 반복, 여러 개면 반복 순서대로
  const tempList = temps.split(',').map((s) => s.trim()).filter(Boolean);
  const tempPlan = tempList.length > 1 ? reps(repeats).map((r) => `${r}:${tempList[r - 1] ?? '?'}`).join(' ') : tempList[0] ?? '';
  const tempBad = tempList.length > 1 && tempList.length !== repeats;
  const startLabel = source || t('새 파일');
  const summary = [
    `${t('시작')}: ${startLabel}`,
    `${target} · ${mode}`,
    t('검증 {n}회', { n: maxIters || '3' }),
    order === 'grouped' ? t('모델별로 묶어서') : t('번갈아'),
    editFormat || t('aider 기본값'),
    aiderTimeout ? t('{n}초', { n: aiderTimeout }) : null,
    tempPlan ? `temperature ${tempPlan}` : null,
    extraList.length ? `+${extraList.length} ${t('직접 추가')}` : null,
  ].filter(Boolean).join(' · ');
  const sortedModels = env ? [...env.models.filter((x) => !x.cloud)].sort((x, y) => {
    // 하네스 기본 순서(작은 모델 → 큰 모델)를 앞에, 나머지는 이름순 — 선택 순서가 곧 실행 순서
    const ix = env.ladder.indexOf(`ollama/${x.name}`), iy = env.ladder.indexOf(`ollama/${y.name}`);
    return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy) || x.name.localeCompare(y.name);
  }) : [];

  return (
    <div className="grid2">
      <form className="card hf" onSubmit={submit} ref={formRef}>
        <h2 style={{ marginBottom: 4 }}>{t('모델 비교')}</h2>
        <p className="muted small" style={{ margin: '0 0 10px' }}>{t('같은 작업을 여러 모델로 반복 실행해 성공률·시도 횟수·시간·토큰을 비교합니다. 모델마다 승격 없이 그 모델 하나로만 실행합니다.')}</p>
        <KindSeg mode={mode} onChange={onMode} fw={fw} onFw={onFw} multi={multiPage} onMulti={onMulti} />
        <TemplatePicker getTask={() => taskRef.current?.value ?? taskText} mode={mode} fw={fw} multi={multiPage} onApply={applyTemplate} />
        <textarea
          ref={taskRef}
          name="task" required maxLength={8000} className="hf-task" aria-label={t('작업 지시 *')}
          placeholder={isJava ? t('무엇을 만들까요? 예) 1부터 100까지 소수를 찾아 한 줄에 10개씩 출력하는 프로그램.') : t('무엇을 만들까요? 예) 버튼을 누르면 숫자가 1씩 오르는 카운터 페이지. 순수 HTML+JS, 한 파일.')}
          onChange={(e) => setTaskText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); formRef.current?.requestSubmit(); } }}
        />

        <KindHint task={taskText} mode={mode} fw={fw} onChange={onMode} onFw={(f) => { setMode('spa'); saveKind('spa'); onFw(f); setTarget(SPA_TARGET[f]); }} multi={multiPage} onMulti={onMulti} />
        <PlanPicker key={`plan-${mode}-${mode === 'html' && multiPage ? 'multi' : 'one'}`} task={taskText} mode={mode} spaFramework={mode === 'spa' ? fw : null} multiPage={mode === 'html' && multiPage} ladder={picked.length ? picked : env?.ladder ?? []} onPlan={setPlan} />
        {<JavaTestPicker key={mode} mode={isJava ? 'java' : 'spa'} spaFramework={mode === 'spa' ? fw : isJava ? null : mode} defaultOn={isJava || mode === 'spa'} task={plan.trim() ? `${taskText}\n\n[명세]\n${plan}` : taskText} target={target} ladder={picked.length ? picked : env?.ladder ?? []} />}

        <div className="hf-models">
          <span className="muted small">{t('비교할 모델')}</span>
          {!env && <span className="muted small">{t('모델 목록 확인 중…')}</span>}
          {env?.models.length === 0 && <span className="err" style={{ margin: 0 }}>{t('받은 Ollama 모델이 없습니다 —')} <Link href="/settings#env">{t('환경 점검')}</Link></span>}
          {sortedModels.map((m) => {
            const v = `ollama/${m.name}`;
            const on = picked.includes(v);
            return (
              <label key={v} className={`chip mono${on ? ' on' : ' ghost'}`}>
                <input type="checkbox" name="models" value={v} checked={on} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, v] : p.filter((x) => x !== v)))} />
                {m.name}
              </label>
            );
          })}
        </div>

        <div className="bf-plan">
          <label className="bf-rep">
            <span className="muted small">{t('모델별 반복')}</span>
            <span className="stepper">
              <button type="button" onClick={() => setRepeats((r) => Math.max(1, r - 1))} disabled={repeats <= 1} aria-label="-">−</button>
              <input type="number" name="repeats" min={1} max={5} value={repeats} onChange={(e) => setRepeats(Math.min(5, Math.max(1, Number(e.target.value) || 1)))} />
              <button type="button" onClick={() => setRepeats((r) => Math.min(5, r + 1))} disabled={repeats >= 5} aria-label="+">+</button>
            </span>
          </label>
          <span className={`bf-total${cells > 20 ? ' over' : ''}`}>
            {t('모델 {m}개 × {r}회 = 총 {n}회 실행', { m: modelCount, r: repeats, n: cells })}{cells > 20 ? t(' (20회 초과)') : ''}
          </span>
        </div>

        <details className="hf-adv" open={adv} onToggle={(e) => toggleAdv((e.currentTarget as HTMLDetailsElement).open)}>
          <summary>
            <span className="hf-adv-title">{t('고급 설정')}</span>
            {!adv && <span className="hf-adv-sum">{summary}</span>}
          </summary>
          <div className="hf-adv-body">
            <div className="hf-grid">
              <label className="field">
                <span>{t('시작 파일')}</span>
                <select name="source" value={source} onChange={(e) => {
                  const v = e.target.value;
                  setSource(v);
                  if (v && !targetTouched.current) setTarget(v);
                  if (VIZ_SOURCES.includes(v)) setMode('viz');
                  if (v.endsWith('.java')) setMode('java');
                }}>
                  <option value="">{t('없음 — 새 파일')}</option>
                  {(mode === 'spa' ? [] : sources.filter((s) => s.endsWith('.java') === isJava)).map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label className="field">
                <span>{t('대상 파일 *')}</span>
                <input type="text" name="target" required value={target} onChange={(e) => { targetTouched.current = true; setTarget(e.target.value); }} readOnly={mode === 'spa'} pattern={mode === 'spa' ? undefined : isJava ? '[A-Za-z_][A-Za-z0-9_]*\\.java' : '[A-Za-z0-9_\\-\\.\\/]+\\.html?'} />
              </label>
              <label className="field">
                <span>{t('검증 횟수')}</span>
                <input type="number" name="maxIters" min={1} max={10} value={maxIters} onChange={(e) => setMaxIters(e.target.value)} />
              </label>
              <label className="field">
                <span>{t('aider 편집 형식')}</span>
                <select name="editFormat" value={editFormat} onChange={(e) => setEditFormat(e.target.value)}>
                  <option value="whole">{t('whole (작은 모델 권장)')}</option>
                  <option value="diff">diff</option>
                  <option value="">{t('aider 기본값')}</option>
                </select>
              </label>
              <label className="field">
                <span>{t('aider 1회 제한(초)')}</span>
                <input type="number" name="aiderTimeout" min={30} max={7200} placeholder="600" value={aiderTimeout} onChange={(e) => setAiderTimeout(e.target.value)} />
              </label>
            </div>
            <label className="field">
              <span>{t('실행 순서')}</span>
              <select name="order" value={order} onChange={(e) => setOrder(e.target.value)}>
                <option value="grouped">{t('모델별로 묶어서 (모델 교체 적음 — 메모리 적은 PC 권장)')}</option>
                <option value="interleaved">{t('번갈아 (시간대·발열 영향을 고르게)')}</option>
              </select>
            </label>
            <label className="check" style={{ margin: '0 0 8px' }} title={t('HTML 문법·접근성·768px 넘침은 실패로 고치게 하고, 제목 구조·터치 크기·대비는 점수로만 보여 줍니다. 명세를 쓰면 명세 문구가 결과물에 있는지도 대조합니다.')}>
              <input type="hidden" name="qualityShown" value="1" />
              <input type="checkbox" name="quality" defaultChecked /> {t('품질 검사 (문법·접근성·명세 문구 대조)')}
            </label>
            {mode === 'spa' && (
              <label className="check" style={{ margin: '0 0 8px' }}>
                <input type="checkbox" name="spaMulti" /> {t('컴포넌트 파일 나누기 허용 (src/·app/·components/ 아래 .jsx·.vue·.css, 최대 20개)')}
              </label>
            )}
            <label className="field">
              <span>{t('반복마다 temperature (쉼표 · 1개면 모든 반복 · 비우면 aider 기본값 0)')}</span>
              <input type="text" name="temperatures" value={temps} onChange={(e) => setTemps(e.target.value)} placeholder={repeats > 1 ? reps(repeats).map((r) => ((r - 1) * 0.4).toFixed(1)).join(', ') : '0.7'} inputMode="decimal" />
              {tempBad && <span className="err small" style={{ margin: 0 }}>{t('반복 수({n})만큼 적어야 합니다 (지금 {m}개).', { n: repeats, m: tempList.length })}</span>}
            </label>
            <label className="field" style={{ marginBottom: 6 }}>
              <span>{t('모델 직접 추가')}</span>
              <input type="text" name="modelsExtra" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder={t('직접 추가 (쉼표 구분, 예: openrouter/deepseek/deepseek-chat)')} />
            </label>
          </div>
        </details>

        <div className="hf-actions">
          <label className="check"><input type="checkbox" name="dryRun" /> dry-run</label>
          <span className="grow" />
          <span className="muted small hf-kbd"><span className="kbd">Ctrl</span>+<span className="kbd">Enter</span></span>
          <button className="btn" disabled={busy || cells < 1 || cells > 20 || tempBad}>{busy ? t('등록 중…') : t('비교 시작')}</button>
        </div>
        {err && <p className="err">{err}</p>}
        <p className="muted small" style={{ margin: '10px 0 0' }}>{t('실행은 일반 대기열에 들어가 하나씩 돕니다. GPU 가 없으면 한 번에 1~7분씩 걸리니 반복 수를 작게 시작하세요.')}</p>
      </form>

      <section className="card rl-card">
        <div className="rl-head">
          <h2 style={{ margin: 0 }}>{t('비교 기록')}</h2>
          {list && <span className="muted small">{list.length}</span>}
          <div className="rl-tools"><PageSizeSelect p={pg} /></div>
        </div>
        {!list ? (
          <div className="empty" style={{ marginTop: 12 }}>{t('불러오는 중…')}</div>
        ) : list.length === 0 ? (
          <div className="empty" style={{ marginTop: 12 }}>{t('아직 비교 실행이 없습니다.')}</div>
        ) : (
          <ul className="rl" style={{ marginTop: 8 }}>
            {pg.slice(list).map(({ batch: b, total, finished, passed, active }, k) => {
              const pct = (n: number) => `${total ? Math.round((n / total) * 100) : 0}%`;
              return (
                <li key={b.id}>
                  <Link href={`/bench/${b.id}`} className="rl-row bl-row numbered">
                    <span className="rl-no" title={t('번호')}>{pg.no(k)}</span>
                    <span className={`rl-dot ${active ? 'st-running live' : finished === total && passed === total ? 'st-passed' : passed ? 'st-failed' : 'st-error'}`} />
                    <span className="rl-main">
                      <span className="rl-task" title={b.task}>{b.task}</span>
                      <span className="rl-meta">
                        <span className={`rl-status ${active ? 'st-running' : 'st-queued'}`}>{active ? t('진행 중') : t('완료')}</span>
                        {b.remote && <span className="tag" title={t('다른 기기에서 실행한 기록 — 설정·상태·결과 파일만 볼 수 있습니다')}>{t('다른 기기')}</span>}
                        {b.dryRun && <span className="tag">dry-run</span>}
                        {b.models.map((m) => <span key={m} className="mono model-name">{m.replace(/^ollama\//, '')}</span>)}
                        <span>× {t('{n}회', { n: b.repeats })}</span>
                        <span className="rl-by" title={b.createdBy ? t('비교를 시작한 관리자') : t('실행한 관리자 기록 없음 (12-26 이전 실행)')}>👤 {b.createdBy ?? '—'}</span>
                      </span>
                      <span className="bl-bar" title={t('{f}/{n} 끝남 · 성공 {p}', { f: finished, n: total, p: passed })}>
                        <span className="ok" style={{ width: pct(passed) }} />
                        <span className="done" style={{ width: pct(finished - passed) }} />
                      </span>
                    </span>
                    <span className="rl-time">
                      <span>{fmtTime(b.createdAt)}</span>
                      <span className="muted">{t('성공 {p}/{n}', { p: passed, n: total })}{active ? ` · ${t('{f}/{n} 끝남', { f: finished, n: total, p: passed })}` : ''}</span>
                    </span>
                    <span className="rl-act">
                      {!active && !b.remote && (
                        <button type="button" className="iconbtn" onClick={(e) => { e.preventDefault(); e.stopPropagation(); remove(b); }} title={t('삭제')} aria-label={t('삭제')}>✕</button>
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {list && <PagerBar p={pg} />}
      </section>
    </div>
  );
}
