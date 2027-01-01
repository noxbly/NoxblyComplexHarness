'use client';

/**
 * 계획 단계 (2026-12-26) — 짧은 작업 지시를 큰 모델이 명세(화면 구성·기능·상태·문구·모바일·하지 말 것)로 늘리고,
 * 사람이 확인·수정한 뒤 실행. 작은 모델이 짧은 지시에 최소한만 만드는 것을 막음. 켜고 끈 상태는 기기마다 기억.
 * 폼 필드: usePlan(on), planText. onPlan 으로 부모에 알려 동작 테스트 생성에도 같은 명세를 씀.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from './I18nProvider';

interface Job { id: string; state: 'running' | 'done' | 'error' | 'canceled'; startedAt: string; sec?: number; code?: string; error?: string; model: string; }
const KEY = 'viz_plan_on';
/** 설명 앞뒤 괄호 제거 (12-27 옵션 카드 — 제목 아래 줄에 따로 보여 주므로 괄호 불필요, 번역 사전은 그대로) */
export const unparen = (s: string) => s.replace(/^\s*[(（]/, '').replace(/[)）]\s*$/, '');
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** 12-27 B1: 짧은 지시(구체 항목 없이 40자 미만)면 명세 정리를 권함 — '커피숍 메뉴판' 이 메뉴 3개짜리로 나오던 것 */
export const isShortTask = (task: string) => { const s = task.trim(); return s.length > 0 && s.replace(/\s+/g, '').length < 40 && !/\n|[,·:]\s*\S+[,·]/.test(s); };

export default function PlanPicker({ task, mode, spaFramework, multiPage, ladder, initial, onPlan, defaultOn, assets, remember = true, designPreset = '' }: {
  task: string; mode: string; spaFramework: string | null; multiPage: boolean; ladder: string[]; initial?: string | null; onPlan: (plan: string) => void;
  /** 12-27 E4: 이 자리에서는 처음부터 켬(이어서 수정 '전체 분위기 바꾸기') — 기기 기억값보다 먼저 */
  defaultOn?: boolean;
  /** 12-27 D2: 결과에 넣을 이미지(이름·용도) — 명세가 어디에 쓸지 정하게 */
  assets?: { name: string; role: string }[];
  /** 켜고 끈 상태를 기기에 기억할지 (이어서 수정 자리에서는 안 함) */
  remember?: boolean;
  /** 12-27 D4: 디자인 프리셋 id — 명세의 디자인 절이 따르게 */
  designPreset?: string;
}) {
  const t = useT();
  const [use, setUse] = useState(!!initial);
  const [plan, setPlan] = useState(initial ?? '');
  const [job, setJob] = useState<Job | null>(null);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(Date.now());
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const models = ladder.filter((m) => m.startsWith('ollama/'));
  const [model, setModel] = useState('');
  const modelKey = models.join(',');
  useEffect(() => { setModel(models[models.length - 1] ?? ''); }, [modelKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (initial) { setUse(true); setPlan(initial); return; }
    if (defaultOn) { setUse(true); return; }
    try { setUse(localStorage.getItem(KEY) === '1'); } catch { /* 무시 */ }
  }, [initial, defaultOn]);
  useEffect(() => { onPlan(use ? plan : ''); }, [use, plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (v: boolean) => { setUse(v); if (remember) try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* 무시 */ } };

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
        if (j.job.state === 'done' && j.job.code) setPlan(j.job.code);
      }
    }, 2000);
  }, []);

  async function generate() {
    setErr('');
    const r = await fetch('/api/plans', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task, mode, spaFramework, multiPage, model, assets: assets ?? [], designPreset }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return setErr(j.error || t('명세 만들기를 시작하지 못했습니다.'));
    setJob(j.job);
    watch(j.job.id);
  }
  async function cancel() { if (job) await fetch(`/api/tests/${job.id}`, { method: 'DELETE' }); }

  const running = job?.state === 'running';
  const elapsed = running ? Math.max(0, Math.round((now - new Date(job!.startedAt).getTime()) / 1000)) : 0;

  return (
    <div className={`jt plan${use ? ' on' : ''}`}>
      <div className="jt-head">
        <label className="check">
          <input type="checkbox" name="usePlan" checked={use} onChange={(e) => toggle(e.target.checked)} />
          <b style={{ whiteSpace: 'nowrap' }}>{t('만들기 전에 명세 정리')}</b>
        </label>
        <span className="muted small jt-desc">{mode === 'java'
          ? unparen(t('(짧은 지시를 화면 구성·기능·상태·문구로 늘려 확인한 뒤 만듦 — 완성도가 오르고 시간이 1~3분 더 걸림)'))
          : t('짧은 지시를 화면 구성·기능·디자인·내용까지 늘려 확인한 뒤 만듦 — 완성도가 오르고 시간이 1~3분 더 걸림')}</span>
      </div>
      {!use && mode !== 'java' && isShortTask(task) && (
        <div className="jt-suggest small">
          <span>💡 {t('짧은 지시입니다 — 명세를 정리하면 분위기·배경·내용(분류·항목)까지 채워져 결과가 훨씬 풍성해집니다.')}</span>
          <button type="button" className="btn ghost sm" onClick={() => toggle(true)}>{t('명세 정리 켜기')}</button>
        </div>
      )}
      {use && (
        <div className="jt-body">
          <div className="jt-bar">
            <button type="button" className="btn ghost sm" onClick={generate} disabled={running || !task.trim()} title={task.trim() ? '' : t('작업 지시를 먼저 입력하세요.')}>
              {plan.trim() ? t('명세 다시 만들기') : t('작업 지시로 명세 만들기')}
            </button>
            {models.length > 1 && (
              <select className="jt-model" value={model} onChange={(e) => setModel(e.target.value)} disabled={running} aria-label={t('명세를 만들 모델')} title={t('명세를 만들 모델')}>
                {models.map((m) => <option key={m} value={m}>{m.replace(/^ollama\//, '')}</option>)}
              </select>
            )}
            {running && (
              <span className="small">
                <span className="pulse">{t('모델이 명세를 쓰는 중… {t}', { t: mmss(elapsed) })}</span>{' '}
                <span className="muted mono">{job!.model}</span>{' '}
                <button type="button" className="linkbtn small" onClick={cancel}>{t('취소')}</button>
              </span>
            )}
            {job?.state === 'done' && !running && <span className="muted small">{t('{n}초 만에 만들었습니다 — 빠진 것·넘치는 것이 없는지 확인하세요.', { n: job.sec ?? 0 })}</span>}
            {job?.state === 'canceled' && <span className="muted small">{t('취소했습니다.')}</span>}
          </div>
          {job?.state === 'error' && <p className="err small" style={{ margin: 0 }}>{job.error}</p>}
          <textarea
            name="planText" className="jt-code" rows={plan.trim() ? 14 : 4} value={plan} maxLength={4000}
            onChange={(e) => setPlan(e.target.value)}
            placeholder={mode === 'java'
              ? t('여기에 명세 — 위 버튼으로 만들거나 직접 쓰세요 (## 화면 구성 / ## 기능 / ## 상태 / ## 문구 / ## 모바일 / ## 하지 말 것)')
              : t('여기에 명세 — 위 버튼으로 만들거나 직접 쓰세요 (## 화면 구성 / ## 디자인 / ## 내용 / ## 기능 / ## 상태 / ## 문구 / ## 모바일 / ## 하지 말 것)')}
          />
          <p className="muted small" style={{ margin: 0 }}>{t('명세는 작업 지시 뒤에 붙어 모델에 전달되고, 동작 테스트를 만들 때도 함께 쓰입니다. 요청에 없는 큰 기능이 들어갔으면 지우세요.')}</p>
          {err && <p className="err small" style={{ margin: 0 }}>{err}</p>}
        </div>
      )}
    </div>
  );
}
