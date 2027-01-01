'use client';

/**
 * 코드 어시스턴트 ① 묻기 (2026-12-31) — 기존 프로젝트를 올리거나 마이그레이션 진단 결과를 골라,
 * 파일을 고르고(또는 자동으로 찾게 하고) 질문하면 로컬 모델이 답한다. 답의 `경로:줄` 은 눌러서 바로 확인.
 * 코드는 실행하지 않음(읽기 전용). 고치기(② — 복사본에서 고치고 빌드로 확인)는 다음 단계.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '@/components/I18nProvider';
import { fmtTime } from '@/components/util';
import { ARCHIVE_RE, fmtSize, SOURCE_LABEL } from '@/lib/migration-types';
import type { AssistFile, AssistMeta, Chat, ChatMsg, ChatSummary } from '@/lib/assist';
import type { OtherChat } from '@/lib/assist-share';
import type { EnvReport } from '@/lib/env';
import type { EditMeta, EditResult } from '@/lib/assist-edits';
import { UDiff } from '@/components/MigrateFix';
import GitExport from '@/components/GitExport';

const MAX_PICK = 8;
const PROJECT_KEY = 'viz_assist_project';
/** 프로젝트별로 마지막에 보던 대화(2027-01-01) — 새로고침하면 다시 엶. 빈 값이면 지움 */
const CHAT_KEY = (pid: string) => `viz_assist_chat_${pid}`;
const rememberChat = (pid: string, id: string) => { try { if (id) localStorage.setItem(CHAT_KEY(pid), id); else localStorage.removeItem(CHAT_KEY(pid)); } catch { /* 무시 */ } };
const lastChat = (pid: string) => { try { return localStorage.getItem(CHAT_KEY(pid)) ?? ''; } catch { return ''; } };
const MODEL_KEY = 'viz_assist_model';
const SIZE_KEY = 'viz_assist_size';
const MODE_KEY = 'viz_assist_mode';
const EDIT_MAX = 6;
/** 읽을 양 — lib/assist.ts CONTEXT_SIZES 와 같은 키. CPU 7b 기준 대략 답 시작까지 걸리는 시간 */
const SIZES = [
  { key: 'small', label: '적게 · 파일 3개 (빠름)' },
  { key: 'medium', label: '보통 · 파일 5개' },
  { key: 'large', label: '많이 · 파일 6개 (느림)' },
] as const;
interface MigItem { id: string; name: string; createdAt: string; sources: string[] }
interface Hit { path: string; line: number; text: string }
interface UsedFile { path: string; auto: boolean; clipped?: boolean }
/** 서버가 아직 답하는 중인 질문(새로고침·다른 대화에서 돌아와도 이어서 보임, 01-01) */
interface NoteItem { id: string; q: string; text: string; files: string[]; stale: string[]; used?: number }
interface LearnedItem { id: string; q: string; files: string[]; weight: number; source: string; count: number; used?: number }
const LEARN_SRC: Record<string, string> = { retry: '더 읽기로 답을 얻음', manual: '직접 고른 파일로 답을 얻음', up: '👍', down: '👎 도움 안 됨' };
interface LiveInfo { waitImage?: boolean; text: string; startedAt: string; model: string; files: UsedFile[]; question: string }
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export default function AssistPage() {
  const t = useT();
  const [items, setItems] = useState<AssistMeta[] | null>(null);
  const [migs, setMigs] = useState<MigItem[]>([]);
  const [maxBytes, setMaxBytes] = useState(200 * 1024 * 1024);
  const [pid, setPid] = useState('');
  const [adding, setAdding] = useState(false);
  const [shared, setShared] = useState(false);   // 대화를 DB 에도 저장하는가

  const load = useCallback(async () => {
    try {
      const j = await fetch('/api/assist', { cache: 'no-store' }).then((r) => r.json());
      setItems(j.items ?? []);
      setMigs(j.migrations ?? []);
      setShared(!!j.shared);
      if (j.maxBytes) setMaxBytes(j.maxBytes);
      return (j.items ?? []) as AssistMeta[];
    } catch { return null; }
  }, []);
  useEffect(() => {
    load().then((list) => {
      if (!list) return;
      let saved = '';
      try { saved = localStorage.getItem(PROJECT_KEY) ?? ''; } catch { /* 무시 */ }
      const first = list.find((m) => m.id === saved) ?? list[0];
      if (first) setPid(first.id); else setAdding(true);
    });
  }, [load]);
  const choose = (id: string) => { setPid(id); setAdding(false); try { localStorage.setItem(PROJECT_KEY, id); } catch { /* 무시 */ } };
  const preparing = !!items?.some((m) => m.status === 'preparing');
  useEffect(() => {
    if (!preparing) return;
    const h = setInterval(load, 2000);
    return () => clearInterval(h);
  }, [preparing, load]);

  const cur = items?.find((m) => m.id === pid) ?? null;

  async function remove() {
    if (!cur || !confirm(t('"{name}" 프로젝트와 대화를 모두 지울까요?', { name: cur.name }))) return;
    const r = await fetch(`/api/assist/${cur.id}`, { method: 'DELETE' });
    if (!r.ok) return alert((await r.json().catch(() => ({}))).error || t('삭제 실패'));
    const list = await load();
    if (list?.[0]) choose(list[0].id); else { setPid(''); setAdding(true); }
  }

  return (
    <div className="as-wrap">
      <section className="card as-top">
        <div className="as-title">
          <h2 style={{ margin: 0 }}>🧩 {t('코드 어시스턴트')}</h2>
          <span className="tag">{t('① 묻기 · 읽기 전용')}</span>
        </div>
        <p className="muted small" style={{ margin: '4px 0 10px' }}>
          {t(shared ? '기존 프로젝트를 올리고 질문하면, 관련 파일을 골라 로컬 모델이 답합니다. 코드는 실행하지 않고 올린 파일은 이 PC 에만 둡니다. 대화는 답에 인용된 소스 일부와 함께 DB 에도 저장되어, 다른 PC 에서 로그인해도 볼 수 있습니다.'
            : '기존 프로젝트를 올리고 질문하면, 관련 파일을 골라 로컬 모델이 답합니다. 코드는 실행하지 않고 소스는 이 PC 밖으로 나가지 않습니다.')}
        </p>
        <div className="as-proj">
          <span className="muted small">{t('프로젝트')}</span>
          {items && items.length > 0 && (
            <select value={pid} onChange={(e) => choose(e.target.value)} aria-label={t('프로젝트')}>
              {items.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {m.origin.kind === 'migration' ? t('마이그레이션') + ' ' + t(SOURCE_LABEL[m.origin.source] ?? m.origin.source) : t('올린 압축')} · {fmtTime(m.createdAt)}
                </option>
              ))}
            </select>
          )}
          <button type="button" className={`btn ghost sm${adding ? ' on' : ''}`} onClick={() => setAdding((v) => !v)}>＋ {t('프로젝트 추가')}</button>
          {cur && <button type="button" className="btn ghost sm" onClick={remove} title={t('올린 압축·풀린 파일·대화를 모두 지움')}>✕ {t('삭제')}</button>}
          {cur?.status === 'ready' && (
            <span className="muted small">
              {t('파일 {n}개', { n: cur.files ?? 0 })} · {fmtSize(cur.bytes ?? 0)}
              {cur.truncated && <> · <span className="warn-t">{t('너무 커서 일부만 풀었습니다')}</span></>}
            </span>
          )}
        </div>
        <GlossaryPanel />
        <ModelStatsPanel />
        {shared && <OthersPanel />}
        {adding && <AddProject migs={migs} maxBytes={maxBytes} onDone={async (id) => { await load(); choose(id); }} />}
      </section>

      {!items ? <div className="card empty">{t('불러오는 중…')}</div>
        : !cur ? (!adding && <div className="card empty">{t('프로젝트를 추가하세요.')}</div>)
        : cur.status === 'preparing' ? <div className="card empty"><span className="pulse">{t('압축을 풀고 소스 파일 목록을 만드는 중…')}</span></div>
        : cur.status === 'failed' ? <div className="card"><p className="err" style={{ margin: 0 }}>{t('준비 실패')}: {cur.error}</p></div>
        : <Workspace key={cur.id} meta={cur} />}
    </div>
  );
}

/* ───────── 다른 PC 에서 나눈 내 대화(2027-01-01) — DB 사본을 프로젝트별로, 보기 전용(소스가 이 PC 에 없음) ───────── */
const NO_FILES = new Set<string>();
const noRef = () => {};
function OthersPanel() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<OtherChat[] | null>(null);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState<OtherChat | null>(null);
  const [chat, setChat] = useState<Chat | null>(null);
  const get = useCallback(async (q = '') => {
    const r = await fetch(`/api/assist/others${q}`, { cache: 'no-store' }).catch(() => null);
    const j = await r?.json().catch(() => null);
    if (!r?.ok) throw new Error(j?.error || t('불러오지 못했습니다.'));
    return j;
  }, [t]);
  const load = useCallback(() => { setErr(''); get().then((j) => setItems(j.items ?? [])).catch((e) => setErr(e.message)); }, [get]);
  // 접혀 있어도 한 번 불러옴 — 개수를 보이고, 이 PC 의 대화 중 DB 에 아직 없는 것을 올림
  useEffect(() => { load(); }, [load]);
  const want = useRef('');
  async function show(c: OtherChat) {
    const key = `${c.projectId}/${c.id}`;
    if (sel && `${sel.projectId}/${sel.id}` === key) { want.current = ''; setSel(null); setChat(null); return; }
    want.current = key; setSel(c); setChat(null); setErr('');
    try {
      const j = await get(`?project=${encodeURIComponent(c.projectId)}&chat=${encodeURIComponent(c.id)}`);
      if (want.current === key) setChat(j.chat);
    } catch (e) { if (want.current === key) { setErr((e as Error).message); setSel(null); } }
  }
  const groups = useMemo(() => {
    const m = new Map<string, OtherChat[]>();
    for (const c of items ?? []) m.set(c.projectId, [...(m.get(c.projectId) ?? []), c]);
    return [...m.values()];
  }, [items]);
  return (
    <details className="as-gloss" open={open} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o && !open) load(); setOpen(o); }}>
      <summary>💻 {t('다른 PC의 대화')}{items ? ` ${items.length}` : ''} <span className="muted small">{t('내가 다른 PC에서 나눈 대화를 프로젝트별로 — 보기 전용')}</span></summary>
      <div className="as-others">
        {err && <p className="err small">{err} <button type="button" className="linkbtn small" onClick={load}>{t('다시 시도')}</button></p>}
        {!items ? !err && <p className="muted small">{t('불러오는 중…')}</p>
          : groups.length === 0 ? <p className="muted small">{t('다른 PC에서 나눈 대화가 없습니다.')}</p>
          : groups.map((cs) => (
            <div key={cs[0].projectId} className="as-others-proj">
              <b className="small">{cs[0].projectName}</b> <span className="muted small">{cs[0].device}</span>
              <ul>
                {cs.map((c) => (
                  <li key={c.id}><button type="button" className="linkbtn small" aria-pressed={sel?.id === c.id && sel.projectId === c.projectId} onClick={() => show(c)}>{c.title} ({c.count})</button> <span className="muted small">{fmtTime(c.updatedAt)}</span></li>
                ))}
              </ul>
              {sel?.projectId === cs[0].projectId && (
                <div className="as-others-chat">
                  {!chat ? <span className="muted small">{t('불러오는 중…')}</span> : chat.messages.map((m, i) => (m.edit
                    ? <div key={i} className="as-msg bot muted small">✎ {t('고치기 작업 — 결과는 작업한 PC에서만 볼 수 있습니다.')}{m.files?.length ? ` (${m.files.map((f) => f.path.split('/').pop()).join(', ')})` : ''}</div>
                    : <Msg key={i} m={m} known={NO_FILES} openRef={noRef} />))}
                  <p className="muted small" style={{ margin: 0 }}>{t('이어서 질문하려면 이 PC에도 같은 압축 파일을 올리세요.')}</p>
                </div>
              )}
            </div>
          ))}
      </div>
    </details>
  );
}

/* ───────── 01-01 C ⑤ 모델 성적 — 질문 종류 × 모델(대화 기록 + 재평가). '🤖 자동' 이 여기서 고름 ───────── */
const QTYPE_KO: Record<string, string> = { version: '버전·의존성', config: '설정값(포트·DB 등)', where: '위치(어디서)', explain: '동작 설명(어떻게·왜)', other: '그 밖' };
function ModelStatsPanel() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<{ stats: Record<string, { model: string; n: number; rate: number; avgSec: number }[]>; total: number; fromChat: number; minSamples: number; nearBest: number } | null>(null);
  useEffect(() => { if (open) fetch('/api/assist/models', { cache: 'no-store' }).then((r) => r.json()).then((j) => j.stats && setD(j)).catch(() => {}); }, [open]);
  return (
    <details className="as-gloss" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>📊 {t('모델 성적')} <span className="muted small">{t('질문 종류별로 어느 모델이 잘 맞히고 얼마나 빠른지 — 🤖 자동이 이걸로 고름')}</span></summary>
      {!d ? <p className="muted small" style={{ padding: '0 10px' }}>{t('불러오는 중…')}</p> : (
        <div className="as-mstats">
          <p className="muted small">{t('표본 {n}건 (대화 {c}건 + 재평가) · 표본 {m}건 이상인 모델만, 최고 성공률에서 {b}%p 안이면 더 빠른 모델', { n: d.total, c: d.fromChat, m: d.minSamples, b: d.nearBest })}</p>
          <table>
            <thead><tr><th>{t('질문 종류')}</th><th>{t('모델')}</th><th>{t('표본')}</th><th>{t('성공률')}</th><th>{t('평균')}</th></tr></thead>
            <tbody>
              {Object.entries(d.stats).flatMap(([type, rows]) => (rows.length ? rows : [null]).map((r, i) => (
                <tr key={type + i}>
                  {i === 0 && <td rowSpan={Math.max(1, rows.length)}>{t(QTYPE_KO[type] ?? type)}</td>}
                  {r ? <><td className="mono">{r.model}</td><td>{r.n}{r.n < d.minSamples ? ' ⚠️' : ''}</td><td>{r.rate}%</td><td>{r.avgSec}{t('초')}</td></> : <td colSpan={4} className="muted">{t('자료 없음')}</td>}
                </tr>
              )))}
            </tbody>
          </table>
          <p className="muted small">{t('자료를 늘리려면: node regress/assist-eval.js --real --models qwen2.5-coder:1.5b,qwen2.5-coder:7b (같은 질문을 여러 모델로)')}</p>
        </div>
      )}
    </details>
  );
}

/* ───────── 01-01 B ④ 재평가 — 정정 메모·모인 질문을 실제 모델로 다시 돌려 파일·답·인용 확인 비율(지난번과 비교) ───────── */
interface ReevalRow { q: string; from: string; sec: number; fileHit: boolean | null; answerHit: boolean | null; verified: boolean | null; retried: number; answer: string; error?: string }
interface ReevalSum { fileHit: number | null; answerHit: number | null; verified: number | null; avgSec: number; retried: number }
interface ReevalRes { results?: { current?: { sum: ReevalSum; rows: ReevalRow[] } }; model?: string; finishedAt?: string; error?: string }
function ReevalPanel({ pid }: { pid: string }) {
  const t = useT();
  const [d, setD] = useState<{ running: boolean; items: number; result: ReevalRes | null; prev: ReevalRes | null } | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => { fetch(`/api/assist/${pid}/reeval`, { cache: 'no-store' }).then((r) => r.json()).then((j) => j.items !== undefined && setD(j)).catch(() => {}); }, [pid]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!d?.running) return; const h = setInterval(load, 4000); return () => clearInterval(h); }, [d?.running, load]);
  if (!d || (!d.items && !d.result)) return null;
  const cur = d.result?.results?.current, old = d.prev?.results?.current;
  const pct = (x: number | null | undefined) => (x === null || x === undefined ? '－' : `${x}%`);
  const diff = (a?: number | null, b?: number | null) => (a == null || b == null || a === b ? '' : a > b ? ` ▲${a - b}` : ` ▼${b - a}`);
  const m = (x: boolean | null) => (x === null ? '－' : x ? '✓' : '✗');
  async function start() {
    setErr('');
    const r = await fetch(`/api/assist/${pid}/reeval`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!r.ok) setErr((await r.json().catch(() => ({}))).error || t('시작하지 못했습니다.'));
    load();
  }
  return (
    <details className="as-card as-learned">
      <summary>🧪 {t('재평가')} <span className="muted small">{t('정정 메모·모인 질문 {n}개를 실제 모델로 다시 — 고쳐 주지 않아도 맞히나', { n: d.items })}</span></summary>
      <div className="as-reeval">
        {d.running ? (
          <p className="small"><span className="pulse">{t('재평가 중… (질문마다 1~2분)')}</span> <button type="button" className="linkbtn small" onClick={async () => { await fetch(`/api/assist/${pid}/reeval`, { method: 'DELETE' }); load(); }}>■ {t('멈추기')}</button></p>
        ) : (
          <p className="small"><button type="button" className="btn ghost sm" onClick={start} disabled={!d.items}>▶ {t('실제 모델로 재평가')}</button> <span className="muted">{t('도는 동안 묻기·고치기는 쉼')}</span></p>
        )}
        {err && <p className="err small">{err}</p>}
        {d.result?.error && <p className="err small">{d.result.error.slice(0, 300)}</p>}
        {cur && (
          <>
            <p className="small">
              <b>{t('파일')}</b> {pct(cur.sum.fileHit)}{diff(cur.sum.fileHit, old?.sum.fileHit)} · <b>{t('답')}</b> {pct(cur.sum.answerHit)}{diff(cur.sum.answerHit, old?.sum.answerHit)} · <b>{t('인용 확인')}</b> {pct(cur.sum.verified)} · {t('평균 {n}초', { n: cur.sum.avgSec })}
              <span className="muted"> · {d.result?.model} · {fmtTime(d.result?.finishedAt)}{old ? ` · ${t('▲▼ 는 지난번 대비')}` : ''}</span>
            </p>
            <ul>
              {cur.rows.map((r, i) => (
                <li key={i} title={r.answer}>
                  <div className="as-l-q">{m(r.fileHit)}{m(r.answerHit)}{m(r.verified)} “{r.q}”</div>
                  <div className="as-l-meta muted small">{r.from} · {r.sec}{t('초')}{r.retried ? ` · ${t('더 읽기 {n}번', { n: r.retried })}` : ''}{r.error ? ` · ⚠️ ${r.error.slice(0, 60)}` : ''}</div>
                </li>
              ))}
            </ul>
            <p className="muted small" style={{ margin: '0 8px 8px' }}>{t('✓✓✓ = 파일 맞힘·답 맞힘·인용 확인')}</p>
          </>
        )}
      </div>
    </details>
  );
}

/* ───────── 01-01 B ③ 용어 자동 사전 — 후보 승인·거절, 승인한 짝 보기·취소 ───────── */
interface GlossCand { ko: string; en: string; score: number; projects: number; examples: string[] }
function GlossaryPanel() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<{ approved: { ko: string; en: string }[]; rejected: { ko: string; en: string }[]; candidates: GlossCand[] } | null>(null);
  const load = useCallback(() => { fetch('/api/assist/glossary', { cache: 'no-store' }).then((r) => r.json()).then((j) => j.candidates && setD(j)).catch(() => {}); }, []);
  useEffect(() => { if (open) load(); }, [open, load]);
  const act = async (ko: string, en: string, action: string, support?: number) => {
    await fetch('/api/assist/glossary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ko, en, action, support }) });
    load();
  };
  return (
    <details className="as-gloss" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>🔤 {t('용어 사전')} <span className="muted small">{t('확인된 답에서 한국어 ↔ 코드 낱말 짝을 찾아 올림 — 승인한 것만 모든 프로젝트의 파일 고르기에 씀')}</span></summary>
      {!d ? <p className="muted small">{t('불러오는 중…')}</p> : (
        <div className="as-gloss-body">
          <div>
            <b className="small">{t('후보 {n}개', { n: d.candidates.length })}</b>
            {d.candidates.length === 0 && <p className="muted small">{t('아직 후보가 없습니다 — 👍·정답 알려 주기·인용 확인된 답이 쌓이면 올라옵니다.')}</p>}
            <ul>
              {d.candidates.map((c) => (
                <li key={c.ko + c.en} title={c.examples.join('\n')}>
                  <span className="as-g-pair"><b>{c.ko}</b> → <span className="mono">{c.en}</span></span>
                  <span className="muted small">{t('근거 {n}', { n: c.score })}{c.projects > 1 ? ` · ${t('프로젝트 {n}개', { n: c.projects })}` : ''}</span>
                  <button type="button" className="btn sm" onClick={() => act(c.ko, c.en, 'approve', c.score)}>{t('승인')}</button>
                  <button type="button" className="btn ghost sm" onClick={() => act(c.ko, c.en, 'reject')}>{t('거절')}</button>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <b className="small">{t('승인한 짝 {n}개', { n: d.approved.length })}</b>
            <ul>
              {d.approved.map((c) => (
                <li key={c.ko + c.en}>
                  <span className="as-g-pair"><b>{c.ko}</b> → <span className="mono">{c.en}</span></span>
                  <button type="button" className="linkbtn small" onClick={() => act(c.ko, c.en, 'undo')} title={t('승인 취소')}>✕</button>
                </li>
              ))}
            </ul>
            {d.rejected.length > 0 && <p className="muted small">{t('거절한 짝 {n}개는 다시 올리지 않음', { n: d.rejected.length })}</p>}
          </div>
        </div>
      )}
    </details>
  );
}

/* ───────── 프로젝트 추가: 압축 올리기 · 마이그레이션에서 가져오기 ───────── */
function AddProject({ migs, maxBytes, onDone }: { migs: MigItem[]; maxBytes: number; onDone: (id: string) => void }) {
  const t = useT();
  const [tab, setTab] = useState<'upload' | 'migration'>('upload');
  const [mid, setMid] = useState(migs[0]?.id ?? '');
  const mig = migs.find((m) => m.id === mid);
  const [src, setSrc] = useState('original');
  useEffect(() => { if (mig && !mig.sources.includes(src)) setSrc(mig.sources[mig.sources.length - 1]); }, [mig, src]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function send(body: BodyInit, json: boolean) {
    setErr('');
    setBusy(true);
    try {
      const r = await fetch('/api/assist', { method: 'POST', body, headers: json ? { 'Content-Type': 'application/json' } : undefined });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `요청 실패 (${r.status})`);
      onDone(j.id);
    } catch (ex) { setErr((ex as Error).message); }
    setBusy(false);
  }
  function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget).get('file');
    if (!(f instanceof File) || !f.size) return setErr(t('프로젝트 압축 파일을 고르세요.'));
    if (!ARCHIVE_RE.test(f.name)) return setErr(t('zip·tar·tar.gz·tgz 파일만 올릴 수 있습니다.'));
    if (f.size > maxBytes) return setErr(t('압축 파일은 {n}MB 이하여야 합니다.', { n: Math.round(maxBytes / 1024 / 1024) }));
    void send(new FormData(e.currentTarget), false);
  }

  return (
    <div className="as-add">
      <div className="seg" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'upload'} className={tab === 'upload' ? 'on' : ''} onClick={() => setTab('upload')}>{t('압축 올리기')}</button>
        <button type="button" role="tab" aria-selected={tab === 'migration'} className={tab === 'migration' ? 'on' : ''} onClick={() => setTab('migration')}>{t('마이그레이션에서 가져오기')}</button>
      </div>
      {tab === 'upload' ? (
        <form className="as-add-row" onSubmit={upload}>
          <input type="file" name="file" accept=".zip,.tar,.tar.gz,.tgz" />
          <button className="btn sm" disabled={busy}>{busy ? t('올리는 중…') : t('올리기')}</button>
          <span className="muted small">{t('zip·tar·tar.gz·tgz, {n}MB 이하 — 소스 파일만 풀고 빌드 결과·바이너리·1MB 넘는 파일은 건너뜁니다.', { n: Math.round(maxBytes / 1024 / 1024) })}</span>
        </form>
      ) : migs.length === 0 ? (
        <p className="muted small" style={{ margin: '8px 0 0' }}>{t('가져올 마이그레이션 진단이 없습니다.')}</p>
      ) : (
        <div className="as-add-row">
          <select value={mid} onChange={(e) => setMid(e.target.value)} aria-label={t('마이그레이션 진단')}>
            {migs.map((m) => <option key={m.id} value={m.id}>{m.name} · {fmtTime(m.createdAt)}</option>)}
          </select>
          <select value={src} onChange={(e) => setSrc(e.target.value)} aria-label={t('가져올 결과')}>
            {(mig?.sources ?? []).map((s) => <option key={s} value={s}>{t(SOURCE_LABEL[s] ?? s)}</option>)}
          </select>
          <button type="button" className="btn sm" disabled={busy || !mid} onClick={() => send(JSON.stringify({ migrationId: mid, source: src }), true)}>{busy ? t('가져오는 중…') : t('가져오기')}</button>
        </div>
      )}
      {err && <p className="err small">{err}</p>}
    </div>
  );
}

/* ───────── 작업 공간: 파일(왼쪽) · 대화(오른쪽) ───────── */
function Workspace({ meta }: { meta: AssistMeta }) {
  const t = useT();
  const [files, setFiles] = useState<AssistFile[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chat, setChat] = useState<Chat | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [view, setView] = useState<{ path: string; line?: number; end?: number } | null>(null);
  const [env, setEnv] = useState<EnvReport | null>(null);

  const [chatLive, setChatLive] = useState<LiveInfo | null>(null);
  const [card, setCard] = useState('');
  const [learned, setLearned] = useState<LearnedItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const loadLearned = useCallback(() => {
    fetch(`/api/assist/${meta.id}/learned`, { cache: 'no-store' }).then((r) => r.json()).then((j) => setLearned(j.items ?? [])).catch(() => {});
    fetch(`/api/assist/${meta.id}/notes`, { cache: 'no-store' }).then((r) => r.json()).then((j) => setNotes(j.items ?? [])).catch(() => {});
  }, [meta.id]);
  const loadProject = useCallback(async () => {
    const j = await fetch(`/api/assist/${meta.id}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (!j) return null;
    setFiles(j.files ?? []);
    setChats(j.chats ?? []);
    setCard(j.card ?? '');
    loadLearned();
    return j as { busy?: string | null; chats?: ChatSummary[] };
  }, [meta.id, loadLearned]);
  const openChat = useCallback(async (id: string) => {
    if (!id) { setChat(null); setChatLive(null); rememberChat(meta.id, ''); return; }
    const j = await fetch(`/api/assist/${meta.id}/chats?chat=${id}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (j?.chat) { setChat(j.chat); setChatLive(j.live ?? null); rememberChat(meta.id, id); }
  }, [meta.id]);
  useEffect(() => {
    // 처음 열 때 이 프로젝트에서 답하는 중인 질문이 있으면 그 대화를, 없으면 마지막에 보던 대화를 엶(새로고침해도 이어서 보이게)
    loadProject().then((j) => { const [bp, bc] = (j?.busy ?? '').split('/'); if (bp === meta.id && bc?.startsWith('c-')) { void openChat(bc); return; } const last = lastChat(meta.id); if (last && j?.chats?.some((c) => c.id === last)) void openChat(last); });
    fetch('/api/env', { cache: 'no-store' }).then((r) => r.json()).then(setEnv).catch(() => {});
  }, [loadProject, openChat, meta.id]);
  const known = useMemo(() => new Set(files.map((f) => f.path)), [files]);
  const toggle = (p: string) => setSel((s) => (s.includes(p) ? s.filter((x) => x !== p) : s.length >= MAX_PICK ? s : [...s, p]));

  return (
    <div className="as-grid">
      <FilePane meta={meta} card={card} notes={notes} learned={learned} reloadLearned={loadLearned} files={files} sel={sel} toggle={toggle} open={(p, line) => setView({ path: p, line })} />
      <ChatPane
        meta={meta} env={env} chats={chats} chat={chat} chatLive={chatLive} sel={sel} known={known}
        toggle={toggle} setSel={setSel} openChat={openChat} openRef={(p, line, end) => setView({ path: p, line, end })}
        reload={async (id) => { await loadProject(); if (id) await openChat(id); }}
        clearChat={() => void openChat('')}
      />
      {view && <FileViewer id={meta.id} {...view} selected={sel.includes(view.path)} toggle={() => toggle(view.path)} full={sel.length >= MAX_PICK} onClose={() => setView(null)} />}
    </div>
  );
}

function FilePane({ meta, card, notes, learned, reloadLearned, files, sel, toggle, open }: { meta: AssistMeta; card: string; notes: NoteItem[]; learned: LearnedItem[]; reloadLearned: () => void; files: AssistFile[]; sel: string[]; toggle: (p: string) => void; open: (p: string, line?: number) => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');
  const k = q.trim().toLowerCase();
  // 01-01 사용자 요청: 목록 → 폴더 트리. 펼친 폴더는 프로젝트마다 기억, 이름 거르기 중에는 맞는 파일의 폴더를 모두 펼쳐 보여 줌
  const tree = useMemo(() => buildTree(k ? files.filter((f) => f.path.toLowerCase().includes(k)) : files), [files, k]);
  const openKey = `viz_assist_tree_${meta.id}`;
  const [opened, setOpened] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!files.length) return;
    let saved: string[] | null = null;
    try { saved = JSON.parse(localStorage.getItem(openKey) || 'null'); } catch { /* 무시 */ }
    // 처음: 파일이 적으면 맨 위 폴더를 펼침, 많으면 접어 둠
    setOpened(new Set(saved ?? (files.length <= 80 ? buildTree(files).dirs.map((d) => d.path) : [])));
  }, [files, openKey]);
  const isOpen = (d: string) => !!k || !!opened?.has(d);
  // 새로 고른 파일(요청으로 파일 찾기·답의 링크 등)의 폴더는 한 번 펼쳐 줌 — 그 뒤 접는 것은 자유
  const selKey = sel.join('\n');
  useEffect(() => {
    if (!sel.length) return;
    setOpened((o) => {
      const n = new Set(o ?? []);
      let changed = false;
      for (const f of sel) { const parts = f.split('/'); for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); if (!n.has(d)) { n.add(d); changed = true; } } }
      return changed ? n : o;
    });
  }, [selKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleDir = (d: string) => setOpened((o) => {
    const n = new Set(o ?? []);
    if (n.has(d)) n.delete(d); else n.add(d);
    try { localStorage.setItem(openKey, JSON.stringify([...n])); } catch { /* 무시 */ }
    return n;
  });
  const setAll = (on: boolean) => {
    const n = new Set<string>(on ? allDirs(tree) : []);
    setOpened(n);
    try { localStorage.setItem(openKey, JSON.stringify([...n])); } catch { /* 무시 */ }
  };
  const rows: React.ReactNode[] = [];
  const walk = (n: TreeNode, depth: number) => {
    for (const d of n.dirs) {
      if (rows.length > 3000) return;
      const op = isOpen(d.path);
      const picked = sel.filter((x) => x.startsWith(d.path + '/')).length;
      rows.push(
        <li key={'d:' + d.path} className="as-tdir" style={{ paddingLeft: 4 + depth * 14 }}>
          <button type="button" className="as-tdir-btn" onClick={() => toggleDir(d.path)} aria-expanded={op} title={d.path} disabled={!!k}>
            <span className="as-caret">{op ? '▾' : '▸'}</span><span className="as-ticon">{op ? '📂' : '📁'}</span>
            <span className="as-tname">{d.name}</span>
            <span className="as-tcount">{picked ? <b>{picked}/</b> : null}{d.count}</span>
          </button>
        </li>,
      );
      if (op) walk(d, depth + 1);
    }
    for (const f of n.files) {
      if (rows.length > 3000) return;
      const name = f.path.slice(f.path.lastIndexOf('/') + 1);
      rows.push(
        <li key={f.path} className={`as-tfile${sel.includes(f.path) ? ' on' : ''}`} style={{ paddingLeft: 4 + depth * 14 + 16 }}>
          <input type="checkbox" checked={sel.includes(f.path)} disabled={!sel.includes(f.path) && sel.length >= MAX_PICK} onChange={() => toggle(f.path)} aria-label={t('질문에 넣기')} />
          <button type="button" className="as-fname" onClick={() => open(f.path)} title={`${f.path} · ${t('{n}줄', { n: f.lines })}`}>
            <span className="as-ticon">{fileIcon(name)}</span><span className="as-tname">{name}</span>
          </button>
        </li>,
      );
    }
  };
  walk(tree, 0);
  async function grep() {
    setErr('');
    if (k.length < 2) return setErr(t('검색어는 2글자 이상 입력하세요.'));
    const j = await fetch(`/api/assist/${meta.id}/search?q=${encodeURIComponent(q.trim())}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (!j || j.error) return setErr(j?.error || t('검색하지 못했습니다.'));
    setHits(j.hits);
    setMore(!!j.more);
  }
  return (
    <section className="card as-files">
      <div className="as-pane-head">
        <b>{t('파일')}</b>
        <span className="muted small">{t('고른 파일 {n}/{max}', { n: sel.length, max: MAX_PICK })}</span>
        {!hits && !k && tree.dirs.length > 0 && (
          <span className="as-tree-acts">
            <button type="button" className="linkbtn small" onClick={() => setAll(true)} title={t('모두 펼치기')}>⊞</button>
            <button type="button" className="linkbtn small" onClick={() => setAll(false)} title={t('모두 접기')}>⊟</button>
          </span>
        )}
      </div>
      <div className="as-search">
        <input type="text" value={q} onChange={(e) => { setQ(e.target.value); setHits(null); }} placeholder={t('파일 이름 거르기')}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void grep(); } }} />
        <button type="button" className="btn ghost sm" onClick={grep} title={t('파일 내용에서 찾기 (Enter)')}>{t('내용 검색')}</button>
      </div>
      {err && <p className="err small">{err}</p>}
      {/* 01-01 자체 보강 ② — 모든 질문에 함께 넣는 요약(빌드 파일 등에서 규칙으로 뽑음) */}
      {card && (
        <details className="as-card">
          <summary>📋 {t('프로젝트 요약')} <span className="muted small">{t('모든 질문에 함께 넣음')}</span></summary>
          <pre className="mono">{card}</pre>
        </details>
      )}
      {/* 01-01 지속 교정 A ① 확인된 사실 — 사람이 고쳐 준 정답. 근거 파일이 바뀌면 '확인 필요' */}
      {notes.length > 0 && (
        <details className="as-card as-learned">
          <summary>📌 {t('확인된 사실 {n}개', { n: notes.length })} <span className="muted small">{t('사람이 고쳐 준 정답 — 비슷한 질문에 함께 넣음')}</span></summary>
          <ul>
            {notes.map((n) => (
              <li key={n.id}>
                <div className="as-l-q">“{n.q}”</div>
                <div className="as-l-f">→ {n.text.slice(0, 200)}</div>
                <div className="as-l-meta muted small">
                  {n.stale.length > 0 && <span className="warn-t" title={n.stale.join(', ')}>⚠️ {t('근거 파일이 바뀜 — 확인 필요')}</span>}
                  {n.used ? <span>{t('{n}번 쓰임', { n: n.used })}</span> : null}
                  <button type="button" className="linkbtn small" onClick={async () => { await fetch(`/api/assist/${meta.id}/notes?id=${n.id}`, { method: 'DELETE' }); reloadLearned(); }} title={t('이 정정 지우기')}>✕</button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      <ReevalPanel pid={meta.id} />
      {/* 01-01 ⑤ 실패에서 배우기 — 이 프로젝트에서 배운 '질문 → 파일' 연결. 잘못 배운 것은 지울 수 있음 */}
      {learned.length > 0 && (
        <details className="as-card as-learned">
          <summary>🧠 {t('배운 것 {n}개', { n: learned.length })} <span className="muted small">{t('비슷한 질문에서 파일 고르기에 씀')}</span></summary>
          <ul>
            {learned.map((e) => (
              <li key={e.id} className={e.weight < 0 ? 'neg' : ''}>
                <div className="as-l-q">“{e.q}”</div>
                <div className="as-l-f">
                  {e.weight < 0 ? '✗ ' : '→ '}
                  {e.files.map((f) => <button key={f} type="button" className="linkbtn small mono" onClick={() => open(f)} title={f}>{f.split('/').pop()}</button>)}
                </div>
                <div className="as-l-meta muted small">
                  {t(LEARN_SRC[e.source] ?? e.source)}{e.count > 1 ? ` ×${e.count}` : ''}{e.used ? ` · ${t('{n}번 쓰임', { n: e.used })}` : ''}
                  <button type="button" className="linkbtn small" onClick={async () => { await fetch(`/api/assist/${meta.id}/learned?id=${e.id}`, { method: 'DELETE' }); reloadLearned(); }} title={t('이 연결 지우기')}>✕</button>
                </div>
              </li>
            ))}
          </ul>
          <button type="button" className="linkbtn small" style={{ margin: '0 8px 8px' }} onClick={async () => { if (!confirm(t('배운 것을 모두 지울까요?'))) return; await fetch(`/api/assist/${meta.id}/learned?all=1`, { method: 'DELETE' }); reloadLearned(); }}>{t('모두 지우기')}</button>
        </details>
      )}
      {hits ? (
        <>
          <div className="as-hit-head small muted">
            {t('"{q}" 내용 검색 {n}건', { q: q.trim(), n: hits.length })}{more && ` (${t('처음 200건만')})`}
            <button type="button" className="linkbtn small" onClick={() => setHits(null)}>{t('파일 목록으로')}</button>
          </div>
          <ul className="as-flist">
            {hits.map((h, i) => (
              <li key={i} className="as-hit">
                <input type="checkbox" checked={sel.includes(h.path)} disabled={!sel.includes(h.path) && sel.length >= MAX_PICK} onChange={() => toggle(h.path)} aria-label={t('질문에 넣기')} />
                <button type="button" className="as-fname" onClick={() => open(h.path, h.line)} title={h.path}>
                  <span className="mono">{h.path.split('/').pop()}:{h.line}</span>
                  <span className="as-hit-text mono">{h.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <ul className="as-flist as-tree" role="tree">
          {rows}
          {rows.length === 0 && <li className="muted small" style={{ padding: 8 }}>{t('맞는 파일이 없습니다.')}</li>}
          {rows.length > 3000 && <li className="muted small" style={{ padding: 8 }}>{t('너무 많아 일부만 보입니다 — 이름으로 거르세요.')}</li>}
        </ul>
      )}
    </section>
  );
}

/* 파일 트리 — 폴더 아래 폴더가 하나뿐이면 한 줄로 합침(src/main/java/com/ex) */
interface TreeNode { name: string; path: string; dirs: TreeNode[]; files: AssistFile[]; count: number }
function buildTree(files: AssistFile[]): TreeNode {
  const root: TreeNode = { name: '', path: '', dirs: [], files: [], count: 0 };
  const idx = new Map<string, TreeNode>([['', root]]);
  for (const f of files) {
    const parts = f.path.split('/');
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts.slice(0, i + 1).join('/');
      let n = idx.get(p);
      if (!n) { n = { name: parts[i], path: p, dirs: [], files: [], count: 0 }; idx.set(p, n); cur.dirs.push(n); }
      cur = n;
    }
    cur.files.push(f);
  }
  const by = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  const fin = (n: TreeNode): number => {
    n.dirs = n.dirs.map((d) => {
      while (d.dirs.length === 1 && d.files.length === 0) { const c = d.dirs[0]; d = { ...c, name: `${d.name}/${c.name}` }; }
      return d;
    });
    n.dirs.sort((a, b) => by(a.name, b.name));
    n.files.sort((a, b) => by(a.path.split('/').pop()!, b.path.split('/').pop()!));
    n.count = n.files.length + n.dirs.reduce((s, d) => s + fin(d), 0);
    return n.count;
  };
  fin(root);
  return root;
}
const allDirs = (n: TreeNode): string[] => n.dirs.flatMap((d) => [d.path, ...allDirs(d)]);
function fileIcon(name: string) {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (['java', 'kt', 'groovy', 'scala'].includes(ext)) return '☕';
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte'].includes(ext)) return '📜';
  if (['json', 'yml', 'yaml', 'xml', 'properties', 'toml', 'ini', 'conf', 'gradle'].includes(ext) || /^(pom\.xml|mvnw|gradlew)/.test(name)) return '⚙️';
  if (['md', 'txt', 'adoc', 'rst'].includes(ext) || /^(LICENSE|README)/i.test(name)) return '📄';
  if (['html', 'htm', 'jsp', 'css', 'scss'].includes(ext)) return '🌐';
  if (['sql'].includes(ext)) return '🗃️';
  if (['sh', 'bat', 'cmd', 'ps1', 'py'].includes(ext)) return '▶';
  return '·';
}

function ChatPane({ meta, env, chats, chat, chatLive, sel, known, toggle, setSel, openChat, openRef, reload, clearChat }: {
  meta: AssistMeta; env: EnvReport | null; chats: ChatSummary[]; chat: Chat | null; chatLive: LiveInfo | null; sel: string[]; known: Set<string>;
  toggle: (p: string) => void; setSel: (s: string[]) => void; openChat: (id: string) => void; openRef: (p: string, line?: number, end?: number) => void;
  reload: (chatId?: string) => Promise<void>; clearChat: () => void;
}) {
  const t = useT();
  const [q, setQ] = useState('');
  const [auto, setAuto] = useState(true);
  const [verify, setVerify] = useState(true);
  useEffect(() => { try { if (localStorage.getItem('viz_assist_verify') === '0') setVerify(false); } catch { /* 무시 */ } }, []);
  const [size, setSize] = useState<string>('small');
  useEffect(() => { try { const v = localStorage.getItem(SIZE_KEY); if (v && SIZES.some((x) => x.key === v)) setSize(v); } catch { /* 무시 */ } }, []);
  const [model, setModel] = useState('');
  const [live, setLive] = useState<{ question: string; text: string; files: UsedFile[]; model: string; busyRun: boolean; waitImage?: boolean; started: number; more?: string[]; how?: string; check?: 'running' | 'ok' | 'bad' } | null>(null);
  const [err, setErr] = useState('');
  const [busyChat, setBusyChat] = useState('');
  const [now, setNow] = useState(Date.now());
  // 이 화면이 보낸 질문이 아닌데 서버가 답하는 중(새로고침 전 질문) — 2초마다 받은 만큼 보여 주고 끝나면 저장된 답으로
  const remote = !live && chatLive ? chatLive : null;
  useEffect(() => {
    if (!remote || !chat) return;
    const h = setInterval(() => { setNow(Date.now()); void openChat(chat.id); }, 2000);
    return () => clearInterval(h);
  }, [remote, chat, openChat]);
  async function stopRemote() {
    await fetch(`/api/assist/${meta.id}/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'stop' }) }).catch(() => {});
    setTimeout(() => { if (chat) void openChat(chat.id); }, 800);
  }
  const ctrl = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  // ② 고치기 (12-31): 묻기/고치기 전환 — 고치기는 고른 파일(1~6개)을 복사본에서 고치고 빌드로 확인
  const [mode, setMode] = useState<'ask' | 'edit'>('ask');
  useEffect(() => { try { if (localStorage.getItem(MODE_KEY) === 'edit') setMode('edit'); } catch { /* 무시 */ } }, []);
  const pickMode = (v: 'ask' | 'edit') => { setMode(v); setErr(''); try { localStorage.setItem(MODE_KEY, v); } catch { /* 무시 */ } };
  const [est, setEst] = useState<{ build: { kind: 'container' | 'local' | 'none'; reason: string }; aider: boolean; runBusy: boolean; fallback?: { model: string; minutes: number } | null } | null>(null);
  useEffect(() => {
    if (mode !== 'edit' || est) return;
    fetch(`/api/assist/${meta.id}/edits`, { cache: 'no-store' }).then((r) => r.json()).then((j) => j.build && setEst(j)).catch(() => {});
  }, [mode, est, meta.id]);
  const [trust, setTrust] = useState(false);
  const [tests, setTests] = useState(false);
  const [rounds, setRounds] = useState(3);
  const [second, setSecond] = useState(true); // 실패하면 보조 모델로 한 번 더(설치돼 있고 메모리가 될 때만 보임)
  const [starting, setStarting] = useState(false);
  async function startEdit() {
    const request = q.trim();
    if (!request || starting) return;
    setErr('');
    if (!sel.length) return setErr(t('고칠 파일을 왼쪽 목록에서 1개 이상 고르세요.'));
    if (sel.length > EDIT_MAX) return setErr(t('고칠 파일은 {n}개까지 고를 수 있습니다.', { n: EDIT_MAX }));
    setStarting(true);
    try {
      const r = await fetch(`/api/assist/${meta.id}/edits`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request, files: sel, model: model === 'auto' ? undefined : model, tests, rounds, fallback: second, chatId: chat?.id, trust }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `요청 실패 (${r.status})`);
      setQ('');
      await reload(j.chatId);
    } catch (ex) { setErr((ex as Error).message); }
    setStarting(false);
  }
  async function pickForEdit() {
    const text = q.trim();
    if (!text) return setErr(t('먼저 무엇을 고칠지 적어 주세요.'));
    const j = await fetch(`/api/assist/${meta.id}/pick?n=3&q=${encodeURIComponent(text)}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (!j?.files?.length) return setErr(t('관련 파일을 찾지 못했습니다 — 왼쪽에서 직접 고르세요.'));
    setErr('');
    setSel([...new Set([...sel, ...j.files])].slice(0, EDIT_MAX));
  }

  const models = useMemo(() => (env?.models ?? []).filter((m) => !m.cloud).map((m) => m.name).filter((n) => !/vl|vision|llava|embed/i.test(n)), [env]);
  useEffect(() => {
    if (!env || model) return;
    let saved = '';
    try { saved = localStorage.getItem(MODEL_KEY) ?? ''; } catch { /* 무시 */ }
    const def = [...env.ladder].reverse().find((x) => x.startsWith('ollama/'))?.replace(/^ollama\//, '') ?? models[0] ?? '';
    // 01-01 C ⑤: 기본은 '🤖 자동'(질문 종류별 성적으로 고름, 자료가 모자라면 기본 모델)
    setModel(saved === 'auto' || !saved ? 'auto' : models.includes(saved) ? saved : def);
  }, [env, models, model]);
  useEffect(() => {
    if (!live) return;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [live]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [chat?.messages.length, live?.text.length]);

  async function ask() {
    const question = q.trim();
    if (!question || live) return;
    setErr('');
    setBusyChat('');
    const ac = new AbortController();
    ctrl.current = ac;
    setLive({ question, text: '', files: [], model, busyRun: false, started: Date.now() });
    setQ('');
    let chatId = chat?.id ?? '';
    try {
      const r = await fetch(`/api/assist/${meta.id}/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal,
        body: JSON.stringify({ question, files: sel, auto, chatId: chat?.id, model, size, verify }),
      });
      if (!r.ok || !r.body) {
        const j = await r.json().catch(() => ({}));
        if (j.busyChat) setBusyChat(j.busyChat);
        throw new Error(j.error || `요청 실패 (${r.status})`);
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '', head = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        if (!head) {
          const nl = buf.indexOf('\n');
          if (nl < 0) continue;
          const h = JSON.parse(buf.slice(0, nl));
          chatId = h.chatId;
          head = true;
          buf = buf.slice(nl + 1);
          setLive((l) => l && { ...l, files: h.files, model: h.model, busyRun: h.busyRun });
        }
        // 더 읽기(01-01): 서버가 \u001e{json} 줄을 보내면 이제까지의 답을 지우고 새 파일 목록으로 다시 받음
        let rs: number;
        while ((rs = buf.indexOf('\u001e')) >= 0) {
          const nl = buf.indexOf('\n', rs);
          if (nl < 0) break;
          let ev: { type?: string; files?: UsedFile[]; more?: string[]; how?: string; ok?: boolean; busyRun?: boolean } = {};
          try { ev = JSON.parse(buf.slice(rs + 1, nl)); } catch { /* 무시 */ }
          buf = buf.slice(nl + 1);
          if (ev.type === 'retry') setLive((l) => l && { ...l, files: ev.files ?? l.files, more: [...(l.more ?? []), ...(ev.more ?? [])], how: ev.how, check: undefined });
          if (ev.type === 'waitImage') setLive((l) => l && { ...l, waitImage: true });
          if (ev.type === 'started') setLive((l) => l && { ...l, waitImage: false, started: Date.now(), files: ev.files ?? l.files, busyRun: !!ev.busyRun });
          if (ev.type === 'verifying') setLive((l) => l && { ...l, check: 'running' });
          if (ev.type === 'verified') setLive((l) => l && { ...l, check: ev.ok ? 'ok' : 'bad' });
        }
        if (buf.includes('\u001e')) continue;   // 알림 줄이 아직 덜 옴
        const text = buf;
        setLive((l) => l && { ...l, text });
      }
    } catch (ex) {
      if (!ac.signal.aborted) { setErr((ex as Error).message); if (!chatId) setQ(question); }
    }
    ctrl.current = null;
    setLive(null);
    if (chatId) await reload(chatId);
  }
  const stop = () => ctrl.current?.abort();
  async function removeChat() {
    if (!chat || !confirm(t('이 대화를 지울까요?'))) return;
    const r = await fetch(`/api/assist/${meta.id}/chats?chat=${chat.id}`, { method: 'DELETE' });
    if (!r.ok) return alert((await r.json().catch(() => ({}))).error || t('삭제 실패'));
    clearChat();
    await reload();
  }

  const msgs = chat?.messages ?? [];
  const waited = live ? Math.max(0, Math.round((now - live.started) / 1000)) : 0;
  return (
    <section className="card as-chat">
      <div className="as-pane-head">
        <select value={chat?.id ?? ''} onChange={(e) => openChat(e.target.value)} disabled={!!live} aria-label={t('대화')} className="as-chat-sel">
          <option value="">{t('＋ 새 대화')}</option>
          {chats.map((c) => <option key={c.id} value={c.id}>{c.title} ({c.count}) · {fmtTime(c.updatedAt)}</option>)}
        </select>
        {chat && !live && <button type="button" className="btn ghost sm" onClick={removeChat}>✕ {t('대화 삭제')}</button>}
      </div>

      <div className="as-msgs">
        {msgs.length === 0 && !live && (
          <div className="as-empty">
            <p style={{ margin: '0 0 8px' }}><b>{t('무엇이든 물어보세요')}</b></p>
            <ul className="muted small">
              <li>{t('이 프로젝트의 구조와 시작 지점을 설명해 줘')}</li>
              <li>{t('로그인 처리는 어디서 하나요?')}</li>
              <li>{t('고른 파일에서 오류가 날 만한 곳을 찾아 줘')}</li>
            </ul>
            <p className="muted small" style={{ margin: 0 }}>{t('왼쪽에서 파일을 고르면 그 파일을 먼저 읽고, 고르지 않으면 질문 낱말로 관련 파일을 찾습니다. 답의 경로:줄 을 누르면 그 줄을 보여 줍니다.')}</p>
          </div>
        )}
        {msgs.map((m, i) => (m.edit ? <EditCard key={i} pid={meta.id} eid={m.edit} files={m.files} openRef={openRef} onApplied={() => reload(chat?.id)} />
          : <Msg key={i} m={m} known={known} openRef={openRef} vote={chat && m.role === 'assistant' && m.content ? { pid: meta.id, chatId: chat.id, index: i, onDone: () => reload(chat.id) } : undefined} />))}
        {live && (
          <>
            <Msg m={{ role: 'user', content: live.question, at: '' }} known={known} openRef={openRef} />
            <div className="as-msg bot">
              {live.files.length > 0 && <UsedFiles files={live.files} openRef={openRef} />}
              {live.more && live.more.length > 0 && <p className="small as-more">🔎 {t(live.how === 'request' ? '모델이 더 읽기를 요청해 {f} 을(를) 넣고 다시 답하는 중' : live.how === 'cant' ? '모델이 답에서 말한 {f} 을(를) 넣고 다시 답하는 중' : '모델이 답하지 못해 관련 있어 보이는 {f} 을(를) 더 읽고 다시 답하는 중', { f: live.more.map((x) => x.split('/').pop()).join(', ') })}</p>}
              {live.busyRun && <p className="small warn-t" style={{ margin: '0 0 6px' }}>{t('프롬프트 실행이 돌고 있어 답이 평소보다 느릴 수 있습니다.')}</p>}
              {live.check === 'running' && <p className="small as-more pulse">🔍 {t('근거 확인 중 — 답의 근거 줄이 실제 파일에 있는지 대조합니다')}</p>}
              {live.check === 'bad' && <p className="small warn-t">⚠️ {t('근거를 확인하지 못했습니다 — 지어낸 답일 수 있어 파일을 더 읽어 봅니다')}</p>}
              {live.text ? <Answer text={live.text} known={known} openRef={openRef} />
                : <span className="pulse small">{t(live.waitImage ? '디자인 메뉴에서 그리는 이미지가 끝나기를 기다리는 중… {t}' : '모델이 파일을 읽는 중… {t}', { t: mmss(waited) })} <span className="mono muted">{live.model}</span></span>}
            </div>
          </>
        )}
        {remote && (
          <>
            {!msgs.some((x, i) => x.role === 'user' && x.content === remote.question && i === msgs.length - 1) && <Msg m={{ role: 'user', content: remote.question, at: '' }} known={known} openRef={openRef} />}
            <div className="as-msg bot">
              {remote.files.length > 0 && <UsedFiles files={remote.files} openRef={openRef} />}
              {remote.text ? <Answer text={remote.text} known={known} openRef={openRef} />
                : <span className="pulse small">{t(remote.waitImage ? '디자인 메뉴에서 그리는 이미지가 끝나기를 기다리는 중… {t}' : '모델이 파일을 읽는 중… {t}', { t: mmss(Math.max(0, Math.round((now - new Date(remote.startedAt).getTime()) / 1000))) })} <span className="mono muted">{remote.model}</span></span>}
              <div className="as-msg-foot small">
                <span className="muted">{t('이전에 보낸 질문에 서버가 계속 답하는 중입니다')}</span>
                <button type="button" className="btn ghost sm" onClick={stopRemote}>■ {t('멈추기')}</button>
              </div>
            </div>
          </>
        )}
        <div ref={endRef} />
      </div>

      {sel.length > 0 && (
        <div className="as-sel">
          {sel.map((p) => (
            <span key={p} className="chip on mono" title={p}>{p.split('/').pop()}<button type="button" className="x" onClick={() => toggle(p)} aria-label={t('빼기')}>×</button></span>
          ))}
        </div>
      )}
      <div className="as-mode">
        <div className="seg" role="tablist" aria-label={t('묻기·고치기')}>
          <button type="button" role="tab" aria-selected={mode === 'ask'} className={mode === 'ask' ? 'on' : ''} onClick={() => pickMode('ask')} disabled={!!live}>💬 {t('묻기')}</button>
          <button type="button" role="tab" aria-selected={mode === 'edit'} className={mode === 'edit' ? 'on' : ''} onClick={() => pickMode('edit')} disabled={!!live}>✎ {t('고치기')}</button>
        </div>
        <span className="muted small">{mode === 'ask' ? t('읽기만 합니다 — 파일을 바꾸지 않음') : t('고른 파일을 복사본에서 고치고 빌드로 확인 — 반영은 결과를 보고 직접')}</span>
      </div>
      {mode === 'edit' && (
        <div className="as-edit-opts">
          <div className="as-edit-row">
            <span className="small">{t('고칠 파일')}: <b>{sel.length}</b>/{EDIT_MAX}</span>
            <button type="button" className="btn ghost sm" onClick={pickForEdit} title={t('요청 낱말로 관련 파일 3개를 찾아 고칠 파일에 넣음')}>🔍 {t('요청으로 파일 찾기')}</button>
            <span className="grow" />
            <label className="small">{t('다시 고치기')}{' '}
              <select value={rounds} onChange={(e) => setRounds(+e.target.value)} className="as-model" aria-label={t('다시 고치기')} title={t('빌드가 실패하면 오류를 넘겨 다시 고치는 최대 횟수')}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{t('{n}회', { n })}</option>)}
              </select>
            </label>
          </div>
          <div className="as-edit-row small">
            {!est ? <span className="muted">{t('빌드 확인 방식을 확인하는 중…')}</span>
              : est.build.kind === 'container' ? <span>🧱 {t('컨테이너에서 빌드로 확인합니다')}</span>
              : est.build.kind === 'local' ? (
                <label className="check warn-t"><input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} /> {t('이 PC 에서 빌드합니다 — 신뢰하는 프로젝트입니다(프로젝트 코드가 이 PC 에서 실행됨)')}</label>
              ) : <span className="warn-t" title={est.build.reason}>⚠️ {t('빌드 확인 없이 고칩니다 — 컨테이너가 없고 이 PC 빌드도 꺼져 있음(시스템 설정 › 마이그레이션 빌드 확인)')}</span>}
            {est && est.build.kind !== 'none' && (
              <label className="check"><input type="checkbox" checked={tests} onChange={(e) => setTests(e.target.checked)} /> {t('마지막에 테스트까지')}</label>
            )}
            {est?.fallback && est.fallback.model !== model && (
              <label className="check" title={t('첫 모델이 고치지 못하거나 빌드·테스트가 실패하면, 처음 파일로 되돌려 보조 모델로 다시 고칩니다')}>
                <input type="checkbox" checked={second} onChange={(e) => setSecond(e.target.checked)} /> {t('실패하면 {model} 로 한 번 더(최대 {n}분)', { model: est.fallback.model, n: est.fallback.minutes })}
              </label>
            )}
            {est && !est.aider && <span className="err">{t('aider 가 없어 고칠 수 없습니다.')}</span>}
            {est?.runBusy && <span className="warn-t">{t('프롬프트 실행이 진행 중이라 지금은 시작할 수 없습니다.')}</span>}
          </div>
        </div>
      )}
      <textarea
        className="as-q" value={q} maxLength={4000} rows={3} onChange={(e) => setQ(e.target.value)} disabled={!!live || starting}
        placeholder={mode === 'edit' ? t('무엇을 어떻게 고칠지 적으세요 — 예) Calc 에 곱하기 mul(a, b) 를 추가하고 App 에서 출력 (Ctrl+Enter)') : t('질문을 입력하세요 (Ctrl+Enter 로 보내기)')}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void (mode === 'edit' ? startEdit() : ask()); } }}
      />
      <div className="as-actions">
        {mode === 'ask' && (
        <label className="check" title={t('질문 낱말로 관련 파일을 더 찾아 함께 읽힘 (고른 파일 포함 — 읽을 양에 따라 3·5·6개)')}>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> {t('관련 파일 자동으로 찾기')}
        </label>
        )}
        {mode === 'ask' && (
          <label className="check" title={t('답한 뒤 근거 줄을 그대로 옮겨 적게 해 실제 파일과 대조 — 지어낸 답을 잡음(답마다 10~20초 더)')}>
            <input type="checkbox" checked={verify} onChange={(e) => { setVerify(e.target.checked); try { localStorage.setItem('viz_assist_verify', e.target.checked ? '1' : '0'); } catch { /* 무시 */ } }} /> {t('근거 확인')}
          </label>
        )}
        <span className="grow" />
        {mode === 'ask' && <select value={size} onChange={(e) => { setSize(e.target.value); try { localStorage.setItem(SIZE_KEY, e.target.value); } catch { /* 무시 */ } }} className="as-model" aria-label={t('읽을 양')} title={t('모델에게 줄 소스 양 — 많을수록 자세하지만 답이 늦게 시작됨(이 PC 7b 기준 적게 약 1~2분, 많이 약 4~5분)')} disabled={!!live}>
          {SIZES.map((x) => <option key={x.key} value={x.key}>{t('읽을 양')}: {t(x.label)}</option>)}
        </select>}
        {models.length > 0 && (
          <select value={model} onChange={(e) => { setModel(e.target.value); try { localStorage.setItem(MODEL_KEY, e.target.value); } catch { /* 무시 */ } }} className="as-model" aria-label={t('답할 모델')} title={t('답할 모델 — 큰 모델일수록 정확하지만 느림')} disabled={!!live}>
            {mode === 'ask' && <option value={'auto'}>🤖 {t('자동 (질문에 맞게)')}</option>}
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        )}
        {mode === 'edit' ? (
          <button type="button" className="btn" onClick={startEdit} disabled={!q.trim() || !sel.length || starting || !!est?.runBusy || est?.aider === false || (est?.build.kind === 'local' && !trust)}>
            {starting ? t('시작하는 중…') : t('고치기 시작')}
          </button>
        ) : live ? <button type="button" className="btn ghost" onClick={stop}>■ {t('멈추기')}</button>
          : <button type="button" className="btn" onClick={ask} disabled={!q.trim() || !!remote} title={remote ? t('이전에 보낸 질문에 서버가 계속 답하는 중입니다') : undefined}>{t('묻기')}</button>}
      </div>
      {err && (
        <p className="err small">{err}{busyChat && busyChat !== chat?.id && <> <button type="button" className="linkbtn small" onClick={() => { setErr(''); setBusyChat(''); void openChat(busyChat); }}>{t('그 대화 열기')}</button></>}</p>
      )}
    </section>
  );
}

/* ───────── ② 고치기 결과 카드 — 진행 중이면 2초마다 상태, 끝나면 판정·파일별 diff·.patch 받기·프로젝트에 반영 ───────── */
const STEP_LABEL: Record<string, string> = { prepare: '준비', extract: '복사본 만드는 중', 'build-base': '처음 빌드(기준) 중', model: '모델이 고치는 중', build: '다시 빌드하는 중', judge: '판정 중', tests: '테스트 실행 중' };
function EditCard({ pid, eid, files, openRef, onApplied }: { pid: string; eid: string; files?: { path: string }[]; openRef: (p: string) => void; onApplied: () => void }) {
  const t = useT();
  const [d, setD] = useState<{ edit: Omit<EditMeta, 'base'>; progress: { step?: string; round?: number; rounds?: number; seconds?: number; model?: string } | null; result: EditResult | null } | null>(null);
  const [pick, setPick] = useState<string[] | null>(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(async () => {
    const j = await fetch(`/api/assist/${pid}/edits/${eid}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (j?.edit) setD(j);
  }, [pid, eid]);
  useEffect(() => { load(); }, [load]);
  const running = d?.edit.status === 'running';
  useEffect(() => {
    if (!running) return;
    const h = setInterval(load, 2000);
    return () => clearInterval(h);
  }, [running, load]);
  const res = d?.result;
  useEffect(() => { if (res && pick === null) setPick(res.files.map((f) => f.file)); }, [res, pick]);
  if (!d) return <div className="as-msg bot"><span className="muted small">{t('불러오는 중…')}</span></div>;
  const e = d.edit;
  const fill = (s: string | null | undefined, v?: Record<string, string | number>) => (s ? t(s, v as Record<string, string | number>) : '');
  async function act(body: object) {
    setMsg('');
    const r = await fetch(`/api/assist/${pid}/edits/${eid}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return setMsg(j.error || t('요청 실패'));
    if ('applied' in j) {
      setMsg(t('{n}개 파일을 프로젝트에 반영했습니다.', { n: j.applied.length }) + (j.conflicts.length ? ' ' + t('건너뜀(그 사이 다른 반영으로 바뀜): {f}', { f: j.conflicts.join(', ') }) : ''));
      onApplied();
    }
    await load();
  }
  const verdict = !res ? null
    : res.built && res.ok ? { cls: 'ok', text: res.final?.tests ? t('✅ 빌드·테스트 통과 (테스트 {n}개)', { n: res.final.tests.run }) : t('✅ 빌드 통과') }
    : res.built ? { cls: 'bad', text: t('🚨 빌드 확인 실패 — 반영할 수 없음(.patch 로 받아 직접 확인)') }
    : res.ok ? { cls: 'warn', text: t('⚠️ 빌드 확인 없이 고침 — 반영 전에 직접 확인하세요') }
    : { cls: 'bad', text: t('🚨 고치지 못함') };
  const canApply = !!res && res.files.length > 0 && (!res.built || res.ok) && !e.applied;
  const sel = pick ?? [];
  return (
    <div className="as-msg bot as-edit">
      <div className="as-used">
        <span className="muted small">✎ {t('고칠 파일')}</span>
        {(files ?? e.files.map((p) => ({ path: p }))).map((f) => (
          <button key={f.path} type="button" className="tag mono as-used-f mine" onClick={() => openRef(f.path)} title={f.path}>{f.path.split('/').pop()}</button>
        ))}
      </div>
      {running ? (
        <div className="as-edit-run">
          <span className="pulse small">{t(STEP_LABEL[d.progress?.step ?? 'prepare'] ?? '준비')}{d.progress?.round ? ` · ${t('{n}회차', { n: d.progress.round })}/${d.progress.rounds ?? e.rounds}` : ''} · {mmss(d.progress?.seconds ?? 0)}</span>
          <span className="mono muted small">{(d.progress?.model ?? e.model).replace(/^ollama\//, '')}</span>
          <button type="button" className="btn ghost sm" onClick={() => act({ action: 'stop' })}>■ {t('멈추기')}</button>
        </div>
      ) : e.status !== 'done' ? (
        <p className="err small" style={{ margin: 0 }}>{e.status === 'stopped' ? '■ ' : '⚠️ '}{e.error}</p>
      ) : res && (
        <>
          <div className={`as-verdict ${verdict!.cls}`}>{verdict!.text}</div>
          {res.buildSkipped && <p className="small muted" style={{ margin: '4px 0 0' }}>{fill(res.buildSkipped, res.buildSkippedVars)}</p>}
          {res.reason && <p className="small" style={{ margin: '4px 0 0' }}>{fill(res.reason, res.reasonVars)}</p>}
          {res.fallback && (
            <p className={`small ${res.fallback.ok ? '' : 'warn-t'}`} style={{ margin: '4px 0 0' }}>
              🔁 {t(res.fallback.ok ? (res.fallback.why === 'tests' ? '{a} 은(는) 빌드는 됐지만 테스트에 실패해 {b} 로 다시 고쳤습니다.' : '{a} 이(가) 실패해 {b} 로 다시 고쳤습니다.') : res.fallback.adopted ? '{a} 도 {b} 도 고치지 못했습니다.' : '{b} 로도 해결하지 못해 {a} 의 결과를 보여 줍니다.',
                { a: e.model.replace(/^ollama\//, ''), b: res.fallback.model.replace(/^ollama\//, '') })}
            </p>
          )}
          {res.rounds.length > 0 && (
            <ul className="as-rounds small muted">
              {res.rounds.map((r) => <li key={r.n}>{r.accepted ? '✓' : '✗'} {t('{n}회차', { n: r.n })}{res.fallback && r.model ? ` · ${r.model.replace(/^ollama\//, '')}` : ''} · {fill(r.note, r.vars)} · {t('{n}초', { n: Math.round(r.seconds) })}</li>)}
            </ul>
          )}
          {res.reverted.map((x, i) => <p key={i} className="small warn-t" style={{ margin: '2px 0' }}>↩ {x.file.split('/').pop()}: {fill(x.note, x.vars)}</p>)}
          {res.removedNew.length > 0 && <p className="small warn-t" style={{ margin: '2px 0' }}>{t('모델이 만든 새 파일은 지웠습니다: {f}', { f: res.removedNew.join(', ') })}</p>}
          {res.built && !res.ok && res.final && res.final.errors.length > 0 && res.final.errors[0].file !== '(빌드 출력)' && (
            <details className="small" style={{ margin: '6px 0' }}>
              <summary>{t('남은 컴파일 오류 {n}개', { n: res.final.errorCount })}</summary>
              <ul className="as-errs mono">{res.final.errors.slice(0, 20).map((x, i) => <li key={i}>{x.file}:{x.line} — {x.msg}</li>)}</ul>
            </details>
          )}
          {res.final?.note && <p className="small muted" style={{ margin: '4px 0 0' }}>{t(res.final.note)}</p>}
          {res.built && !res.ok && res.final?.failure && !(res.final.errors.length > 0 && res.final.errors[0].file !== '(빌드 출력)') && (
            <details className="small" style={{ margin: '6px 0' }}><summary>{t('빌드 출력 끝부분')}</summary><pre className="as-code mono">{res.final.failure}</pre></details>
          )}
          {res.final?.tests && !res.final.ok && <p className="small err" style={{ margin: '4px 0' }}>{t('테스트 {run}개 중 실패 {f}·오류 {e}', { run: res.final.tests.run, f: res.final.tests.failures, e: res.final.tests.errors })}</p>}
          {res.files.length > 0 && (
            <ul className="as-diffs">
              {res.files.map((f) => (
                <li key={f.file}>
                  <details>
                    <summary>
                      {canApply && <input type="checkbox" checked={sel.includes(f.file)} onClick={(ev) => ev.stopPropagation()} onChange={() => setPick(sel.includes(f.file) ? sel.filter((x) => x !== f.file) : [...sel, f.file])} aria-label={t('반영할 파일')} />}
                      <span className="mono">{f.file}</span> <span className="ok-t">+{f.adds}</span> <span className="bad-t">-{f.dels}</span>
                    </summary>
                    <UDiff text={f.diff} />
                  </details>
                </li>
              ))}
            </ul>
          )}
          {res.files.length > 0 && (
            <div className="as-edit-acts">
              <a className="btn ghost sm" href={`/api/assist/${pid}/edits/${eid}?patch=1${sel.length && sel.length < res.files.length ? `&files=${encodeURIComponent(sel.join(','))}` : ''}`}>⤓ {t('.patch 받기')}</a>
              {e.applied ? <span className="ok-t small">✓ {t('{n}개 파일 반영함', { n: e.applied.files.length })} · {fmtTime(e.applied.at)}</span>
                : canApply && <button type="button" className="btn sm" disabled={!sel.length} onClick={() => { if (confirm(t('고른 {n}개 파일을 프로젝트에 반영할까요? (올린 원본 압축은 그대로, 이후 질문·고치기가 바뀐 내용을 봄)', { n: sel.length }))) void act({ action: 'apply', files: sel }); }}>{t('프로젝트에 반영')}</button>}
              {(!res.built || res.ok) && sel.length > 0 && <GitExport key={sel.join(',')} small source={{ kind: 'assist', id: pid, edit: eid, files: sel.length < res.files.length ? sel : undefined }} />}
              <a className="small" href={`/api/assist/${pid}/edits/${eid}?log=1`} target="_blank" rel="noreferrer">{t('작업 기록')}</a>
            </div>
          )}
          <div className="as-msg-foot muted small">
            <span className="mono">{res.model.replace(/^ollama\//, '')}</span>
            <span>{t('{n}초', { n: Math.round(res.seconds) })}</span>
            {res.built && res.final?.check && <span className="mono" title={t('빌드 확인에 쓴 명령')}>{res.final.check}</span>}
            {res.built && res.final?.tool && !res.final.check && <span className="mono">{res.final.tool}</span>}
            {res.built && <span>{t('빌드 오류 {a} → {b}', { a: res.before ?? '-', b: res.after ?? '-' })}</span>}
          </div>
        </>
      )}
      {msg && <p className="small" style={{ margin: '6px 0 0' }}>{msg}</p>}
    </div>
  );
}

function Msg({ m, known, openRef, vote }: { m: ChatMsg; known: Set<string>; openRef: (p: string, line?: number, end?: number) => void; vote?: { pid: string; chatId: string; index: number; onDone: () => void } }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [fixText, setFixText] = useState('');
  const [fixErr, setFixErr] = useState('');
  const [showEv, setShowEv] = useState(false);
  // 01-01 지속 교정 A ① 정답 알려 주기 — 확인된 사실로 저장, 비슷한 질문에 함께 넣음
  async function saveFix() {
    if (!vote || !fixText.trim()) return;
    setBusy(true); setFixErr('');
    const r = await fetch(`/api/assist/${vote.pid}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: vote.chatId, index: vote.index, text: fixText }) }).catch(() => null);
    setBusy(false);
    if (!r || !r.ok) return setFixErr((await r?.json().catch(() => ({})))?.error || t('저장하지 못했습니다.'));
    setFixing(false); setFixText('');
    vote.onDone();
  }
  // 01-01 ⑤ 👍 은 답이 근거로 댄 파일을 이 질문의 답으로, 👎 는 자동으로 고른 파일을 '도움 안 됨'으로 배움(다시 누르면 표만 지움)
  async function cast(v: 'up' | 'down') {
    if (!vote || busy) return;
    setBusy(true);
    await fetch(`/api/assist/${vote.pid}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: vote.chatId, index: vote.index, vote: m.vote === v ? null : v }) }).catch(() => {});
    setBusy(false);
    vote.onDone();
  }
  if (m.role === 'user') return <div className="as-msg me">{m.content}</div>;
  return (
    <div className="as-msg bot">
      {m.files && m.files.length > 0 && <UsedFiles files={m.files} openRef={openRef} />}
      {m.content ? <Answer text={m.content} known={known} openRef={openRef} /> : !m.error && <span className="muted small">{t('(답 없음)')}</span>}
      {m.error && <p className="err small" style={{ margin: '6px 0 0' }}>⚠️ {m.error}</p>}
      <div className="as-msg-foot muted small">
        {m.model && <span className="mono">{m.autoPick ? '🤖 ' : ''}{m.model}</span>}
        {m.autoPick && <span className="muted" title={t('모델 고르기: 질문 종류별 성적에서 충분히 좋고 가장 빠른 모델(자료가 모자라면 기본 모델)')}>{t(QTYPE_KO[m.autoPick.type] ?? m.autoPick.type)} · {m.autoPick.reason === 'nodata' ? t('성적 자료 부족 — 기본 모델') : t('성공 {r}% · {s}초 ({n}건)', { r: m.autoPick.rate ?? 0, s: m.autoPick.avgSec ?? 0, n: m.autoPick.n ?? 0 })}</span>}
        {m.sec != null && <span>{t('{n}초', { n: m.sec })}</span>}
        {m.stopped && <span className="warn-t">{t('중간에 멈춤')}</span>}
        {m.retried && m.retried.length > 0 && <span title={t('모델이 처음 받은 파일로는 답할 수 없어 더 읽고 다시 답했습니다')}>🔎 {t('더 읽음: {f}', { f: m.retried.flatMap((r) => r.files).map((x) => x.split('/').pop()).join(', ') })}</span>}
        {m.notes && m.notes.length > 0 && <span title={t('사람이 고쳐 준 정답(확인된 사실)을 함께 넣어 답했습니다')}>📌 {t('확인된 사실 반영')}</span>}
        {m.verified === true && <button type="button" className="linkbtn small ok-t" onClick={() => setShowEv((v) => !v)} title={t('모델이 근거로 옮겨 적은 줄이 실제 파일에 있음 — 없는 내용을 지어내지는 않았다는 뜻이고, 해석이 맞는지는 따로 확인하세요')}>✅ {t('인용 확인')}</button>}
        {m.verified === false && <button type="button" className="linkbtn small warn-t" onClick={() => setShowEv((v) => !v)} title={t('모델이 옮겨 적은 근거 줄이 실제 파일에 없음 — 지어낸 답일 수 있음')}>⚠️ {t('인용 확인 안 됨')}</button>}
        {m.corrected && <span className="ok-t">📌 {t('정답 알려 줌')}</span>}
        {vote && !m.corrected && <button type="button" className="linkbtn small" onClick={() => { setFixing((v) => !v); setFixErr(''); }}>✎ {t('정답 알려 주기')}</button>}
        {vote && (
          <span className="as-vote">
            <button type="button" className={m.vote === 'up' ? 'on' : ''} disabled={busy} onClick={() => cast('up')} title={t('도움이 됨 — 이 답이 근거로 댄 파일을 이 질문의 답으로 배움')} aria-pressed={m.vote === 'up'}>👍</button>
            <button type="button" className={m.vote === 'down' ? 'on' : ''} disabled={busy} onClick={() => cast('down')} title={t('도움 안 됨 — 자동으로 고른 파일을 이런 질문엔 덜 고름. 파일을 직접 골라 다시 물으면 그 파일을 배움')} aria-pressed={m.vote === 'down'}>👎</button>
          </span>
        )}
      </div>
      {showEv && m.evidence && (
        <ul className="as-ev small">
          {m.evidence.length === 0 && <li className="muted">{t('모델이 근거 줄을 대지 못했습니다.')}</li>}
          {m.evidence.map((e, i) => (
            <li key={i} className={e.ok ? 'ok' : 'bad'}>{e.ok ? '✓' : '✗'} <span className="mono">{e.path}{e.line ? `:${e.line}` : ''}</span> <span className="mono muted">{e.text.slice(0, 160)}</span></li>
          ))}
        </ul>
      )}
      {fixing && (
        <div className="as-fix">
          <textarea value={fixText} onChange={(e) => setFixText(e.target.value)} rows={3} maxLength={2000}
            placeholder={t('정답을 적어 주세요 — 근거 파일:줄 을 함께 적으면 그 파일도 배웁니다. 예) 로그인 성공 후 /certs 로 이동 — SecurityConfig.java:12')} />
          <div className="as-fix-row">
            <span className="muted small">{t('이 프로젝트의 확인된 사실로 저장되어, 비슷한 질문에 함께 넣습니다.')}</span>
            <button type="button" className="btn ghost sm" onClick={() => setFixing(false)}>{t('취소')}</button>
            <button type="button" className="btn sm" disabled={busy || !fixText.trim()} onClick={saveFix}>{t('저장')}</button>
          </div>
          {fixErr && <p className="err small">{fixErr}</p>}
        </div>
      )}
      {vote && m.vote === 'down' && <p className="small muted" style={{ margin: '4px 0 0' }}>{t('왼쪽에서 답이 있을 파일을 골라 다시 물어보세요 — 답을 얻으면 그 파일을 배웁니다.')}</p>}
    </div>
  );
}

function UsedFiles({ files, openRef }: { files: UsedFile[]; openRef: (p: string) => void }) {
  const t = useT();
  return (
    <div className="as-used">
      <span className="muted small">{t('읽은 파일')}</span>
      {files.map((f) => (
        <button key={f.path} type="button" className={`tag mono as-used-f${f.auto ? '' : ' mine'}`} onClick={() => openRef(f.path)}
          title={`${f.path}${f.auto ? ' · ' + t('자동으로 찾음') : ' · ' + t('직접 고름')}${f.clipped ? ' · ' + t('길어서 일부 줄만') : ''}`}>
          {f.path.split('/').pop()}{f.clipped ? ' ✂' : ''}
        </button>
      ))}
    </div>
  );
}

/* ───────── 답 보여 주기: ``` 코드 블록 · `인라인 코드` · **굵게** · 경로:줄 링크 ───────── */
const REF_RE = /([A-Za-z0-9_$\-./\\]+\.[A-Za-z0-9]{1,8})(?::(\d+)(?:-(\d+))?|`?\s*(?:파일)?\s*(?:의|에서|에)?\s*(\d+)\s*(?:[-~]\s*(\d+))?\s*(?:번째\s*)?(?:줄|행|line))/g;
function resolveRef(p: string, known: Set<string>): string | null {
  const n = p.replace(/\\/g, '/').replace(/^\.\//, '');
  if (known.has(n)) return n;
  for (const k of known) if (k.endsWith('/' + n)) return k;
  return null;
}

function Answer({ text, known, openRef }: { text: string; known: Set<string>; openRef: (p: string, line?: number, end?: number) => void }) {
  const parts = text.split(/```[^\n]*\n?/);
  return (
    <div className="as-answer">
      {parts.map((p, i) => (i % 2 ? <pre key={i} className="as-code mono">{p.replace(/\n$/, '')}</pre> : <Fragment key={i}>{inline(p, known, openRef)}</Fragment>))}
    </div>
  );
}

function refs(s: string, known: Set<string>, openRef: (p: string, line?: number, end?: number) => void, key: string, mono: boolean) {
  const out: React.ReactNode[] = [];
  let last = 0, k = 0;
  for (const m of s.matchAll(REF_RE)) {
    const hit = resolveRef(m[1], known);
    if (!hit) continue;
    if (m.index! > last) out.push(s.slice(last, m.index));
    const ln = +(m[2] ?? m[4]), le = m[3] ?? m[5];
    out.push(<button key={`${key}-${k++}`} type="button" className="as-ref mono" title={hit} onClick={() => openRef(hit, ln, le ? +le : undefined)}>{m[0]}</button>);
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push(mono ? <code key={`${key}-t`}>{s.slice(last)}</code> : s.slice(last));
  return out;
}

const LINE_AFTER = /^\s*(?:파일)?\s*(?:의|에서|에)?\s*(\d+)\s*(?:[-~]\s*(\d+))?\s*(?:번째\s*)?(?:줄|행)/;
function inline(s: string, known: Set<string>, openRef: (p: string, line?: number, end?: number) => void): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const segs = s.split(/(`[^`\n]+`)/);
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2) {
      const body = seg.slice(1, -1);
      // `파일이름` 만 있으면 파일 링크 — 바로 뒤에 "의 37-38줄"이 오면 그 줄까지 한 링크로
      const hit = !REF_RE.test(body) && resolveRef(body.trim(), known);
      REF_RE.lastIndex = 0;
      if (hit) {
        const m = (segs[i + 1] ?? '').match(LINE_AFTER);
        const label = m ? seg + m[0] : seg;
        out.push(<button key={`f${i}`} type="button" className="as-ref mono" title={hit} onClick={() => openRef(hit, m ? +m[1] : undefined, m?.[2] ? +m[2] : undefined)}>{label.replace(/`/g, '')}</button>);
        if (m) segs[i + 1] = segs[i + 1].slice(m[0].length);
        continue;
      }
      out.push(...refs(body, known, openRef, `c${i}`, true));
      continue;
    }
    seg.split(/(\*\*[^*\n]+\*\*)/).forEach((b, j) => {
      if (b.startsWith('**') && b.endsWith('**') && b.length > 4) out.push(<b key={`b${i}-${j}`}>{b.slice(2, -2)}</b>);
      else out.push(...refs(b, known, openRef, `t${i}-${j}`, false));
    });
  }
  return out;
}

/* ───────── 파일 보기 (줄 번호 · 고른 줄 강조) ───────── */
function FileViewer({ id, path, line, end, selected, toggle, full, onClose }: { id: string; path: string; line?: number; end?: number; selected: boolean; toggle: () => void; full: boolean; onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setText(null);
    fetch(`/api/assist/${id}/file?path=${encodeURIComponent(path)}`, { cache: 'no-store' }).then((r) => r.json())
      .then((j) => (j.error ? setErr(j.error) : setText(j.text))).catch(() => setErr(t('파일을 불러오지 못했습니다.')));
  }, [id, path, t]);
  useEffect(() => {
    if (text == null || !line) return;
    box.current?.querySelector(`[data-ln="${line}"]`)?.scrollIntoView({ block: 'center' });
  }, [text, line]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const to = end ?? line ?? 0;
  return (
    <div className="as-viewer-bg" onClick={onClose}>
      <div className="as-viewer card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={path}>
        <div className="as-pane-head">
          <b className="mono as-viewer-path">{path}{line ? `:${line}${end ? `-${end}` : ''}` : ''}</b>
          <button type="button" className="btn ghost sm" onClick={toggle} disabled={!selected && full}>{selected ? t('질문에서 빼기') : t('질문에 넣기')}</button>
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label={t('닫기')}>✕</button>
        </div>
        {err ? <p className="err">{err}</p> : text == null ? <p className="muted small">{t('불러오는 중…')}</p> : (
          <div className="jv-code as-viewer-code" ref={box}>
            {text.split('\n').map((l, i) => (
              <span key={i} data-ln={i + 1} className={`jv-line${line && i + 1 >= line && i + 1 <= to ? ' as-hl' : ''}`}>
                <span className="jv-ln">{i + 1}</span>{l || ' '}{'\n'}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
