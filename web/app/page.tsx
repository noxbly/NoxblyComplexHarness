'use client';

import DesignRefPicker, { designConflict, DesignValue } from '@/components/DesignRefPicker';
import AssetPicker, { assetNameOf, type AssetItem } from '@/components/AssetPicker';
import DesignPresetPicker from '@/components/DesignPresetPicker';
import JavaTestPicker from '@/components/JavaTestPicker';
import PlanPicker from '@/components/PlanPicker';
import { PROMPT_EXAMPLES } from '@/lib/prompt-examples';
import TemplatePicker, { type TemplateItem } from '@/components/TemplatePicker';
import { KindHint, KindSeg, loadKind, loadMultiPage, loadSpaFw, saveKind, saveMultiPage, saveSpaFw } from '@/components/KindPicker';
import { PageSizeSelect, PagerBar, usePager } from '@/components/Pager';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '@/components/I18nProvider';
import { fileUrl, fmtDuration, fmtTime } from '@/components/util';
import type { EnvReport } from '@/lib/env';
import { presetById } from '@/lib/design-presets';
import { downloadUrl, isActive, kindLabel, RunMeta, RunMode, RunStatus, SPA_TARGET, SpaFramework, STATUS_LABEL } from '@/lib/types';

const VIZ_SOURCES = ['viz-template.html', 'fourier.html', 'pendulum.html', 'pythagoras.html', 'trig.html'];

/** 12-27 D2: 명세에 넘길 이미지 이름 — 서버와 같은 규칙으로 겹치면 -2, -3 */
function assetNameOfIdx(i: number, all: AssetItem[]): string {
  const taken = new Set<string>();
  let name = '';
  for (let j = 0; j <= i; j++) {
    const base = assetNameOf(all[j].file, all[j].role);
    name = base;
    for (let n = 2; taken.has(name); n++) name = base.replace(/(\.[a-z]+)$/, `-${n}$1`);
    taken.add(name);
  }
  return name;
}

export default function HomePage() {
  const t = useT();
  // useSearchParams 는 Suspense 안에서만 (Next 14 정적 빌드 규칙)
  return (
    <Suspense fallback={<div className="empty">{t('불러오는 중…')}</div>}>
      <Home />
    </Suspense>
  );
}

function Home() {
  const fromId = useSearchParams().get('from');
  const [runs, setRuns] = useState<RunMeta[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [env, setEnv] = useState<EnvReport | null>(null);
  const [from, setFrom] = useState<RunMeta | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/runs', { cache: 'no-store' });
      const j = await r.json();
      setRuns(j.runs);
      setSources(j.sources);
      setLoaded(true);
    } catch {
      /* 다음 주기에 다시 */
    }
  }, []);

  useEffect(() => {
    load();
    fetch('/api/env', { cache: 'no-store' }).then((r) => r.json()).then(setEnv).catch(() => {});
  }, [load]);

  useEffect(() => {
    if (!fromId) return setFrom(null);
    fetch(`/api/runs/${fromId}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setFrom(j?.meta ?? null))
      .catch(() => setFrom(null));
  }, [fromId]);

  // 대기·실행 중인 기록이 있을 때만 주기적으로 새로고침
  const anyActive = runs.some((r) => isActive(r.status));
  useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [anyActive, load]);

  return (
    // 12-31 사용자 요청: "새 실행"·"실행 기록"을 좌우 두 칸 → 위아래 두 줄(각각 전체 폭). 양식 안은 넓은 화면에서 두 칸(hf-cols)
    <div className="home-rows">
      <RunForm key={from?.id ?? 'new'} from={from} sources={sources} env={env} />
      <RunList runs={runs} loaded={loaded} reload={load} />
    </div>
  );
}

/* ───────────────────────── 실행 양식 ───────────────────────── */
const ADV_KEY = 'viz_form_adv';

function RunForm({ from, sources, env }: { from: RunMeta | null; sources: string[]; env: EnvReport | null }) {
  const t = useT();
  const router = useRouter();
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
  // 2027-01-01 예제 지시 — 직접 쓴 글이 있으면 물어보고 바꿈
  const applyExample = (task: string) => {
    const cur = (taskRef.current?.value ?? '').trim();
    if (cur && !PROMPT_EXAMPLES.some((x) => t(x.task) === cur) && !confirm(t('지금 적은 지시를 예제로 바꿀까요?'))) return;
    onMulti(false, false);
    if (taskRef.current) taskRef.current.value = task;
    setTaskText(task);
    taskRef.current?.focus();
  };
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState(from?.target ?? 'index.html');
  const [source, setSource] = useState(from?.source ?? '');
  const [mode, setMode] = useState<RunMode>(from?.mode ?? 'html');
  const [fw, setFw] = useState<SpaFramework>(from?.spaFramework ?? 'react');
  const [taskText, setTaskText] = useState(from?.task ?? '');
  // 계획 단계(12-26): 확인한 명세 — 동작 테스트 생성에도 같이 넘김. 다시 실행이면 원래 실행의 명세를 불러옴
  const [plan, setPlan] = useState('');
  // 12-27 D2: 결과에 넣을 이미지 (html·시각화)
  const [assets, setAssets] = useState<AssetItem[]>([]);
  // 12-28 디자인 메뉴 '결과에 넣을 이미지로' — ?asset=<작업 id>/<img-N.png> 면 그 그림을 받아 배경으로 넣어 둠
  const assetParam = useSearchParams().get('asset');
  useEffect(() => {
    const m = assetParam?.match(/^(img-\d{8}-\d{6}-[a-z0-9]{4})\/(img-\d{1,2}\.png)$/);
    if (!m) return;
    let alive = true;
    fetch(`/api/images/${m[1]}/file?name=${m[2]}`).then((r) => (r.ok ? r.blob() : null)).then((b) => {
      if (!alive || !b) return;
      const f = new File([b], `design-${m[1].slice(4, 12)}.png`, { type: 'image/png' });
      setAssets((cur) => (cur.some((x) => x.file.name === f.name) ? cur : [...cur, { file: f, role: '배경', url: URL.createObjectURL(f) }]));
    }).catch(() => {});
    return () => { alive = false; };
  }, [assetParam]);
  // 12-27 D4: 디자인 프리셋 (참고 디자인이 있으면 쓰지 않음)
  const [preset, setPreset] = useState('');
  // 12-28 디자인 2단계: 디자인 메뉴에서 프리셋으로 그린 그림을 보내면(?preset=) 같은 프리셋을 골라 둠 — 배경 그림과 화면 색을 맞춤
  const presetParam = useSearchParams().get('preset');
  useEffect(() => { if (presetParam && presetById(presetParam)) setPreset(presetParam); }, [presetParam]);
  const [fromPlan, setFromPlan] = useState<string | null>(null);
  const [multiPage, setMultiPage] = useState(!!from?.multiPage);
  useEffect(() => {
    if (!from?.plan) return;
    fetch(fileUrl(from.id, 'plan.txt', 0), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((x) => x && setFromPlan(x)).catch(() => {});
  }, [from]);
  const testTask = plan.trim() ? `${taskText}\n\n[명세]\n${plan}` : taskText;
  // 다시 실행: 원래 실행의 JUnit 테스트를 그대로 불러옴 (12-25 java 2단계)
  const [fromTest, setFromTest] = useState<{ code: string; source: 'auto' | 'manual' } | null>(null);
  useEffect(() => {
    if (!from?.javaTest) return;
    const jt = from.javaTest;
    fetch(fileUrl(from.id, jt.file, 0), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((c) => c && setFromTest({ code: c, source: jt.source })).catch(() => {});
  }, [from]);
  const [temperature, setTemperature] = useState(from?.temperature != null ? String(from.temperature) : '');
  const [ladder, setLadder] = useState(from?.ladder.join(', ') ?? '');
  const [maxIters, setMaxIters] = useState(String(from?.maxIters ?? 4));
  const [editFormat, setEditFormat] = useState(from ? from.editFormat ?? '' : 'whole');
  const [aiderTimeout, setAiderTimeout] = useState(from?.aiderTimeout ? String(from.aiderTimeout) : '');
  const [imageName, setImageName] = useState('');
  const [visionTimeout, setVisionTimeout] = useState(from?.visionTimeout ? String(from.visionTimeout) : '');
  // 다른 기기 기록은 시작 파일·참고 이미지 사본이 이 PC 에 없으므로 재사용 선택지를 숨김
  const [reuseInitial, setReuseInitial] = useState(!!from?.initial && !from?.remote);
  const [adv, setAdv] = useState(false);
  const [design, setDesign] = useState<DesignValue | null>(null);
  const targetTouched = useRef(!!from);

  // 고급 설정 펼침 상태는 기기마다 기억. "설정 바꿔 다시 실행"이면 항상 펼침
  useEffect(() => {
    if (from) return setAdv(true);
    try { setAdv(localStorage.getItem(ADV_KEY) === '1'); } catch { /* 무시 */ }
  }, [from]);
  const toggleAdv = (open: boolean) => {
    setAdv(open);
    try { localStorage.setItem(ADV_KEY, open ? '1' : '0'); } catch { /* 무시 */ }
  };

  const onSource = (v: string) => {
    setSource(v);
    if (v && !targetTouched.current) setTarget(v);
    if (VIZ_SOURCES.includes(v)) setMode('viz');
    if (v.endsWith('.java')) setMode('java');
  };
  // java 모드(12-25 1단계): 대상 파일 확장자를 모드에 맞춰 바꿔 줌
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
    if (from) return;
    const k = loadKind();
    const f = loadSpaFw();
    if (f) setFw(f);
    const mp = loadMultiPage();
    if (mp !== null) setMultiPage(mp);
    if (k && k !== mode) { setMode(k); setTarget((cur) => targetFor(k, f ?? fw, cur)); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const isJava = mode === 'java';
  const isSpa = mode === 'spa';
  const modeSources = isSpa ? [] : sources.filter((s) => s.endsWith('.java') === isJava);

  const ladderList = ladder.split(',').map((s) => s.trim()).filter(Boolean);
  const addModel = (name: string) => {
    const m = `ollama/${name}`;
    if (!ladderList.includes(m)) setLadder([...ladderList, m].join(', '));
  };
  const removeModel = (m: string) => setLadder(ladderList.filter((x) => x !== m).join(', '));

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const fd = new FormData(e.currentTarget);
      if (mode === 'html' || mode === 'viz') {
        for (const a of assets) fd.append('assets', a.file, a.file.name);
        fd.set('assetRoles', JSON.stringify(assets.map((a) => a.role)));
      }
      const r = await fetch('/api/runs', { method: 'POST', body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `요청 실패 (${r.status})`);
      router.push(`/runs/${j.id}`);
    } catch (ex) {
      setErr((ex as Error).message);
      setBusy(false);
    }
  }

  const envFails = env?.checks.filter((c) => c.state === 'fail') ?? [];
  const startLabel = reuseInitial ? t('원래 실행의 사본') : source || t('새 파일');
  const summary = [
    `${t('시작')}: ${startLabel}`,
    `${target} · ${mode}`,
    t('검증 {n}회', { n: maxIters || '4' }),
    editFormat || t('aider 기본값'),
    aiderTimeout ? t('{n}초', { n: aiderTimeout }) : null,
    temperature ? `temperature ${temperature}` : null,
    design && !isJava ? t('참고 디자인') : null,
    imageName ? `🖼 ${imageName}` : null,
  ].filter(Boolean).join(' · ');

  return (
    <form className="card hf" onSubmit={submit} ref={formRef}>
      <div className="row" style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>{from ? t('설정 바꿔 다시 실행') : t('새 실행')}</h2>
      </div>
      {envFails.length > 0 && (
        <div className="notice bad">
          {t('실행 환경 문제 {n}건:', { n: envFails.length })} {envFails.map((c) => c.label).join(', ')} — <Link href="/settings#env">{t('환경 점검')}</Link>
        </div>
      )}
      {from && (
        <div className="notice">
          <Link href={`/runs/${from.id}`} className="mono">{from.id}</Link>{t('의 설정을 불러왔습니다.')} <Link href="/">{t('새로 작성')}</Link>
          <input type="hidden" name="rerunOf" value={from.id} />
        </div>
      )}

      <div className="hf-cols">
      <div className="hf-col">
      <KindSeg mode={mode} onChange={onMode} fw={fw} onFw={onFw} multi={multiPage} onMulti={onMulti} />
      {/* 구역 제목 (12-27 UI 개선): 작업 지시 · 검증 방법 · 모델 순서 — 템플릿 버튼은 작업 지시 제목 줄 오른쪽 */}
      <div className="hf-sec hf-sec-task">
        <span>{t('작업 지시')}</span>
        <TemplatePicker getTask={() => taskRef.current?.value ?? taskText} mode={mode} fw={fw} multi={multiPage} onApply={applyTemplate} />
      </div>
      <textarea
        ref={taskRef}
        name="task" required maxLength={8000} defaultValue={from?.task} className="hf-task" aria-label={t('작업 지시 *')}
        placeholder={isJava ? t('무엇을 만들까요? 예) 1부터 100까지 소수를 찾아 한 줄에 10개씩 출력하는 프로그램.') : t('무엇을 만들까요? 예) 버튼을 누르면 숫자가 1씩 오르는 카운터 페이지. 순수 HTML+JS, 한 파일.')}
        onChange={(e) => setTaskText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); formRef.current?.requestSubmit(); }
        }}
      />
      <div className={`hf-count${taskText.length > 7600 ? ' warn-t' : ''}`}>{taskText.length.toLocaleString()} / 8,000</div>
      {mode === 'html' && (
        <div className="hf-examples" role="group" aria-label={t('예제')}>
          <span className="muted small">{t('예제')}</span>
          {PROMPT_EXAMPLES.map((x) => (
            <button type="button" key={x.name} className={`chip ghost${taskText === t(x.task) ? ' on' : ''}`} title={t(x.task)} onClick={() => applyExample(t(x.task))}>{x.icon} {t(x.name)}</button>
          ))}
        </div>
      )}

      <KindHint task={taskText} mode={mode} fw={fw} onChange={onMode} onFw={(f) => { setMode('spa'); saveKind('spa'); onFw(f); setTarget(SPA_TARGET[f]); }} multi={multiPage} onMulti={onMulti} />
      {!isJava && <DesignPresetPicker value={preset} onChange={setPreset} disabled={!!design} name="designPreset" />}
      </div>
      <div className="hf-col">
      <div className="hf-sec">{t('검증 방법')}</div>
      <PlanPicker key={`plan-${mode}-${mode === 'html' && multiPage ? 'multi' : 'one'}`} task={taskText} mode={mode} spaFramework={mode === 'spa' ? fw : null} multiPage={mode === 'html' && multiPage} ladder={ladderList.length ? ladderList : env?.ladder ?? []} initial={fromPlan} onPlan={setPlan} designPreset={!isJava && !design ? preset : ''} assets={mode === 'html' || mode === 'viz' ? assets.map((a, i) => ({ name: assetNameOfIdx(i, assets), role: a.role })) : []} />
      {(mode === 'html' || mode === 'viz') && (
        <AssetPicker value={assets} onChange={setAssets} inherited={assets.length === 0 && from?.assets && !from.remote ? from.assets : []} runId={from?.id} />
      )}
      {<JavaTestPicker key={mode} mode={isJava ? 'java' : 'spa'} spaFramework={mode === 'spa' ? fw : isJava ? null : mode} defaultOn={isJava || mode === 'spa'} task={testTask} target={target} ladder={ladderList.length ? ladderList : env?.ladder ?? []} initial={from?.mode === mode ? fromTest : null} />}

      <div className="hf-sec">{t('모델 순서')}</div>
      <div className="hf-models">
        {ladderList.length === 0 ? (
          <span className="muted small">{t('하네스 기본값')} ({((mode === 'html' && env?.webLadder) || env?.ladder || []).map(shortModel).join(' → ') || '3b → 7b'})</span>
        ) : (
          ladderList.map((m, k) => (
            <span key={m} className="hf-model">
              {k > 0 && <span className="muted">→</span>}
              <span className="chip on mono">{shortModel(m)}<button type="button" className="x" onClick={() => removeModel(m)} aria-label={t('빼기')}>×</button></span>
            </span>
          ))
        )}
      </div>
      {env && env.models.length > 0 && (
        <div className="chips hf-addmodels">
          {env.models.filter((m) => !m.cloud && !ladderList.includes(`ollama/${m.name}`)).map((m) => (
            <button type="button" key={m.name} className="chip ghost" onClick={() => addModel(m.name)} title={t('모델 순서 끝에 추가')}>+ {m.name}</button>
          ))}
          {ladder && <button type="button" className="chip ghost" onClick={() => setLadder('')}>{t('기본값으로')}</button>}
        </div>
      )}
      <input type="hidden" name="ladder" value={ladder} />

      <details className="hf-adv" open={adv} onToggle={(e) => toggleAdv((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>
          <span className="hf-adv-title">{t('고급 설정')}</span>
          {!adv && <span className="hf-adv-sum">{summary}</span>}
        </summary>
        <div className="hf-adv-body">
          {from?.initial && !from.remote && (
            <label className="check" style={{ marginBottom: 8 }}>
              <input type="checkbox" name="reuseInitial" checked={reuseInitial} onChange={(e) => setReuseInitial(e.target.checked)} />
              {t('원래 실행의 시작 파일 사본 사용 ({source})', { source: from.source ?? '' })}
            </label>
          )}
          <div className="hf-grid">
            <label className="field">
              <span>{t('시작 파일 (작업 폴더로 복사)')}</span>
              <select name="source" value={reuseInitial ? '' : source} onChange={(e) => onSource(e.target.value)} disabled={reuseInitial}>
                <option value="">{reuseInitial ? t('원래 실행의 사본') : t('없음 — 새 파일')}</option>
                {modeSources.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className="field">
              <span>{t('대상 파일 *')}</span>
              <input
                type="text" name="target" required value={target}
                onChange={(e) => { targetTouched.current = true; setTarget(e.target.value); }} readOnly={isSpa}
                pattern={isSpa ? undefined : isJava ? '[A-Za-z_][A-Za-z0-9_]*\\.java' : '[A-Za-z0-9_\\-\\.\\/]+\\.html?'}
                title={isJava ? t('클래스 이름.java (예: Main.java)') : undefined}
              />
            </label>
            <label className="field">
              <span>{t('모델당 검증 횟수')}</span>
              <input type="number" name="maxIters" min={1} max={10} value={maxIters} onChange={(e) => setMaxIters(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('aider 편집 형식')}</span>
              <select name="editFormat" value={editFormat} onChange={(e) => setEditFormat(e.target.value)}>
                <option value="whole">{t('whole — 파일 전체 다시 쓰기 (작은 모델 권장)')}</option>
                <option value="diff">{t('diff — 바뀐 부분만')}</option>
                <option value="">{t('aider 기본값')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('aider 1회 제한(초)')}</span>
              <input type="number" name="aiderTimeout" min={30} max={7200} placeholder="600" value={aiderTimeout} onChange={(e) => setAiderTimeout(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('temperature (0~2 · 비우면 aider 기본값 0)')}</span>
              <input type="number" name="temperature" min={0} max={2} step={0.1} placeholder="0" value={temperature} onChange={(e) => setTemperature(e.target.value)} />
            </label>
          </div>
          {isJava && (
            <p className="muted small" style={{ margin: '0 0 8px' }}>
              {t('java 모드: 대상 파일 하나를 javac 로 컴파일한 뒤 입력 없이 실행해, 종료 코드 0 이고 출력이 있으면 통과입니다. 실행은 10초·메모리 256MB·출력 1MB 로 제한되고, JDK 23 이하에서는 파일·네트워크·프로그램 실행이 막힙니다.')}
            </p>
          )}
          <label className="field">
            <span>{t('모델 순서 직접 입력 (쉼표 구분, 앞에서부터 시도 · 비우면 하네스 기본값)')}</span>
            <input type="text" value={ladder} onChange={(e) => setLadder(e.target.value)} placeholder={env?.ladder.join(', ') || 'ollama/qwen2.5-coder:3b, ollama/qwen2.5-coder:7b'} />
          </label>
          <label className="check" style={{ margin: '0 0 6px' }} title={t('HTML 문법·접근성·768px 넘침은 실패로 고치게 하고, 제목 구조·터치 크기·대비는 점수로만 보여 줍니다. 명세를 쓰면 명세 문구가 결과물에 있는지도 대조합니다.')}>
            <input type="hidden" name="qualityShown" value="1" />
            <input type="checkbox" name="quality" defaultChecked={!from?.noQuality} /> {t('품질 검사 (문법·접근성·명세 문구 대조)')}
          </label>
          {isSpa && (
            <label className="check" style={{ margin: '0 0 6px' }} title={t('작은 모델(3b)은 한 파일이 더 안정적입니다')}>
              <input type="checkbox" name="spaMulti" defaultChecked={!!from?.spaMulti} /> {t('컴포넌트 파일 나누기 허용 (src/·app/·components/ 아래 .jsx·.vue·.css, 최대 20개)')}
            </label>
          )}
          {isSpa && (
            <p className="muted small" style={{ margin: '0 0 8px' }}>
              {t('SPA 모드: 모델은 {file} 한 파일만 고치고, 설정·의존성은 고정 템플릿을 씁니다. 빌드한 결과를 한 HTML 파일로 합쳐 브라우저에서 확인합니다 (Next.js 빌드는 페이지 코드를 실행하므로 코드 실행 격리를 따름).', { file: SPA_TARGET[fw] })}
            </p>
          )}
          {!isJava && <>
          <label className="field" style={{ marginBottom: 6 }}>
            <span>{t('참고 이미지 (있으면 비전 모델이 먼저 명세로 바꿈 · PNG/JPG/WEBP, 10MB 이하)')}</span>
            <input type="file" name="image" accept="image/png,image/jpeg,image/webp" onChange={(e) => setImageName(e.target.files?.[0]?.name ?? '')} />
          </label>
          {(imageName || from?.image) && (
            <label className="field" style={{ marginBottom: 6 }}>
              <span>{t('비전 모델 제한(초) — 이미지 해석 1회')}</span>
              <input type="number" name="visionTimeout" min={60} max={7200} placeholder="900" value={visionTimeout} onChange={(e) => setVisionTimeout(e.target.value)} />
            </label>
          )}
          {from?.image && !from.remote && (
            <label className="check" style={{ marginBottom: 6 }}>
              <input type="checkbox" name="reuseImage" defaultChecked /> {t('새 이미지를 안 고르면 원래 실행의 참고 이미지 사용')}
            </label>
          )}
          {/* 참고 디자인 (12-25 디자인 참고 수정 3-5) — 이어서 수정과 같은 "추출 → 확인·수정" 입력. 새로 만들 때는 레이아웃 줄도 넘김 */}
          <DesignRefPicker runId="new" value={design} onChange={setDesign} editing={false} />
          {design && designConflict(taskText, design.text) && <div className="dz-weak small" role="note">⚠️ {t(designConflict(taskText, design.text)!)}</div>}
          <input type="hidden" name="designText" value={design?.text ?? ''} />
          <input type="hidden" name="designJobId" value={design?.jobId ?? ''} />
          {from?.designRef && !from.remote && !design && (
            <label className="check" style={{ margin: '6px 0' }}>
              <input type="checkbox" name="reuseDesign" defaultChecked /> {t('새 참고 디자인을 안 넣으면 원래 실행의 참고 디자인 사용')}
            </label>
          )}
          </>}
        </div>
      </details>
      </div>
      </div>

      <div className="hf-actions">
        <label className="check" title={t('실제 모델 호출 없이 명령만 확인')}>
          <input type="checkbox" name="dryRun" defaultChecked={from?.dryRun} /> dry-run
        </label>
        <span className="grow" />
        <span className="muted small hf-kbd"><span className="kbd">Ctrl</span>+<span className="kbd">Enter</span></span>
        <button className="btn" disabled={busy}>{busy ? t('등록 중…') : t('실행')}</button>
      </div>
      {err && <p className="err">{err}</p>}
      <p className="muted small" style={{ margin: '10px 0 0' }}>
        {t('한 번에 1개만 실행되고 나머지는 대기열에 들어갑니다. 실행마다')} <span className="mono">runs/&lt;id&gt;/work</span> {t('에서 작업하므로 원본 파일은 바뀌지 않습니다.')}
      </p>
    </form>
  );
}

/* ───────────────────────── 실행 기록 ───────────────────────── */
const PAGE_KEY = 'viz_runs_page_size';
const shortModel = (m: string) => m.replace(/^ollama\//, '');
type Filter = '' | 'active' | 'passed' | 'failed' | 'error';
const FILTERS: { key: Filter; label: string; match: (s: RunStatus) => boolean }[] = [
  { key: '', label: '전체', match: () => true },
  { key: 'active', label: '진행 중', match: (s) => isActive(s) },
  { key: 'passed', label: '성공', match: (s) => s === 'passed' },
  { key: 'failed', label: '실패', match: (s) => s === 'failed' },
  { key: 'error', label: '오류·취소', match: (s) => s === 'error' || s === 'interrupted' || s === 'canceled' },
];

function RunList({ runs, loaded, reload }: { runs: RunMeta[]; loaded: boolean; reload: () => void }) {
  const t = useT();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [f, setF] = useState<Filter>('');
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((x) => [x.key, runs.filter((r) => x.match(r.status)).length])), [runs]);
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    const m = FILTERS.find((x) => x.key === f)!.match;
    return runs.filter((r) => m(r.status) && (!k || r.task.toLowerCase().includes(k) || r.target.toLowerCase().includes(k) || r.ladder.join(',').toLowerCase().includes(k) || r.id.includes(k) || (r.createdBy ?? '').toLowerCase().includes(k) || kindLabel(r).toLowerCase().includes(k) || t(kindLabel(r)).toLowerCase().includes(k)));
  }, [runs, q, f, t]);

  // 페이지 나누기 (12-26): 기본 10개, 10·20·50·100 — 고른 크기는 기기마다 기억 (components/Pager)
  const pg = usePager(shown.length, PAGE_KEY, [q, f]);
  const pageRows = pg.slice(shown);

  async function remove(e: React.MouseEvent, r: RunMeta) {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm(t('이 실행 기록과 결과 파일을 모두 지울까요?\n\n{task}', { task: r.task.slice(0, 80) }))) return;
    const res = await fetch(`/api/runs/${r.id}`, { method: 'DELETE' });
    if (!res.ok) alert((await res.json()).error || t('삭제 실패'));
    reload();
  }

  return (
    <section className="card rl-card">
      <div className="rl-head">
        <h2 style={{ margin: 0 }}>{t('실행 기록')}</h2>
        {/* 검색 + 한 페이지 개수 — 머리 줄 오른쪽 끝에 나란히 (12-26 사용자 요청) */}
        <div className="rl-tools">
          <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('작업 지시·대상·모델·관리자 검색')} className="rl-search" />
          <PageSizeSelect p={pg} />
        </div>
      </div>
      <div className="chips rl-filters">
        {FILTERS.map((x) => (
          <button key={x.key} type="button" className={`chip ghost${f === x.key ? ' on' : ''}`} onClick={() => setF(x.key)} disabled={x.key !== '' && !counts[x.key]}>
            {t(x.label)} <span className="muted">{counts[x.key]}</span>
          </button>
        ))}
      </div>
      {!loaded ? (
        <div className="empty">{t('불러오는 중…')}</div>
      ) : runs.length === 0 ? (
        <div className="empty">{t('아직 실행 기록이 없습니다. 위에서 첫 실행을 시작하세요.')}</div>
      ) : shown.length === 0 ? (
        <div className="empty">{t('조건에 맞는 기록이 없습니다.')}</div>
      ) : (
        <ul className="rl">
          {pageRows.map((r, k) => (
            <li key={r.id}>
              <Link href={`/runs/${r.id}`} className="rl-row numbered">
                {/* 역순 번호 (12-26): 지금 보이는 목록(검색·필터 반영) 기준, 맨 위가 가장 큰 번호 */}
                <span className="rl-no" title={t('번호')}>{pg.no(k)}</span>
                <span className={`rl-dot st-${r.status}${isActive(r.status) ? ' live' : ''}`} title={t(STATUS_LABEL[r.status])} />
                <span className="rl-main">
                  <span className="rl-task" title={r.task}>{r.task}</span>
                  <span className="rl-meta">
                    <span className={`rl-status st-${r.status}`}>{t(STATUS_LABEL[r.status])}</span>
                    {/* 종류 (12-26) */}
                    <span className={`tag kind-tag kind-${r.mode}`}>{r.mode === 'spa' ? kindLabel(r) : t(kindLabel(r))}{r.multiPage ? ` · ${t('여러 페이지')}` : ''}</span>
                    {r.continueOf && <span className="tag">{t('{n}차 수정', { n: r.editRound ?? 1 })}</span>}
                    {r.rerunOf && <span className="tag" title={`${r.rerunOf} ${t('다시 실행')}`}>↻ {t('다시 실행')}</span>}
                    {r.batchId && <span className="tag" title={t('모델 비교 실행의 한 칸')} onClick={(e) => { e.preventDefault(); e.stopPropagation(); router.push(`/bench/${r.batchId}`); }}>{t('비교')}</span>}
                    {r.remote && <span className="tag" title={t('다른 기기에서 실행한 기록 — 설정·상태·결과 파일만 볼 수 있습니다')}>{t('다른 기기')}</span>}
                    {r.dryRun && <span className="tag">dry-run</span>}
                    <span className="mono">{r.target}</span>
                    {r.ladder.length ? <span className="mono model-name">{r.ladder.map(shortModel).join(' → ')}</span> : <span>{t('기본 모델')}</span>}
                    <span className="rl-by" title={r.createdBy ? t('실행한 관리자') : t('실행한 관리자 기록 없음 (12-26 이전 실행)')}>👤 {r.createdBy ?? '—'}</span>
                  </span>
                </span>
                <span className="rl-time">
                  <span>{fmtTime(r.createdAt)}</span>
                  <span className="muted">{fmtDuration(r.startedAt, r.endedAt)}</span>
                </span>
                <span className="rl-act">
                  {/* 생성된 코드 받기 (12-26) — 행 전체가 링크라 버튼으로 이동 */}
                  {!isActive(r.status) && !r.dryRun && (r.status === 'passed' || r.status === 'failed') && (
                    <button type="button" className="iconbtn" onClick={(e) => { e.preventDefault(); e.stopPropagation(); window.location.href = downloadUrl(r.id); }} title={r.mode === 'html' || r.mode === 'viz' ? t('생성된 HTML 받기') : t('생성된 코드 받기 (zip)')} aria-label={t('다운로드')}>⤓</button>
                  )}
                  {!isActive(r.status) && !r.remote && (
                    <button type="button" className="iconbtn" onClick={(e) => remove(e, r)} title={t('기록과 결과 파일 삭제')} aria-label={t('삭제')}>✕</button>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {loaded && <PagerBar p={pg} />}
    </section>
  );
}
