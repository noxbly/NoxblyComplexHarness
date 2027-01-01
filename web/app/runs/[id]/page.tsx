'use client';

import GitExport from '@/components/GitExport';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Compare, { CompareOption } from '@/components/Compare';
import DesignRefPicker, { designConflict, DesignValue, Swatches } from '@/components/DesignRefPicker';
import PlanPicker from '@/components/PlanPicker';
import AssetPicker, { assetNameOf, fileToBase64, type AssetItem } from '@/components/AssetPicker';
import DesignPresetPicker from '@/components/DesignPresetPicker';
import { presetById } from '@/lib/design-presets';
import JavaView from '@/components/JavaView';
import SpaTestBox from '@/components/SpaTestBox';
import { useT } from '@/components/I18nProvider';
import { fileUrl, fmtDuration, fmtTime } from '@/components/util';
import type { RunMetrics } from '@/lib/metrics';
import { downloadUrl, HEvent, isActive, kindLabel, RunFile, RunMeta, RunStatus, STATUS_LABEL } from '@/lib/types';
import { checkSession } from '@/lib/session-guard';

const short = (m: string) => m.replace(/^ollama\//, '');
/** 12-27 C1: 하네스가 보낸 실패 이유(한국어) → 화면 언어로. 알려진 꼴만 바꾸고 나머지는 그대로 */
function reasonText(r: string, t: (k: string, v?: Record<string, string | number>) => string): string {
  let m = r.match(/^(\d+)px 가로 넘침$/);
  if (m) return t('{n}px 가로 넘침', { n: m[1] });
  m = r.match(/^스크립트 오류: (.*)$/);
  if (m) return t('스크립트 오류: {m}', { m: m[1] });
  return t(r);
}
/** 12-27 E4: 분위기를 통째로 바꾸는 요청인지(힌트용) */
const MOOD_RE = /느낌|분위기|스타일|테마|컨셉|콘셉트|감성|무드|톤|디자인을? ?바꿔|다시 꾸며|style|theme|mood|vibe|look/i;

interface Detail {
  meta: RunMeta;
  metrics: RunMetrics;
  files: { root: RunFile[]; work: RunFile[] };
  queuePosition: number;
  children?: StepRef[];
  ancestors?: StepRef[];
}

interface StepRef { id: string; status: RunStatus; editRound: number | null; task: string }
type View = 'desktop' | 'mobile' | 'both';
const VIEW_KEY = 'viz_preview_view';

export default function RunPage({ params }: { params: { id: string } }) {
  const { id } = params;
  const t = useT();
  const router = useRouter();
  const [d, setD] = useState<Detail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const [events, setEvents] = useState<HEvent[]>([]);
  const [tab, setTab] = useState<'preview' | 'shots' | 'compare' | 'log'>('preview');
  const [selected, setSelected] = useState<string | null>(null); // null = 최종 작업 파일
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [contTask, setContTask] = useState('');
  const [contFile, setContFile] = useState<string>(''); // '' = 미리보기에서 고른 파일(없으면 최종 작업 파일)
  const [contErr, setContErr] = useState('');
  const [contBusy, setContBusy] = useState(false);
  const [design, setDesign] = useState<DesignValue | null>(null);
  // 12-27 E4: 이어서 수정 '전체 분위기 바꾸기' + 그때 쓰는 명세(디자인·내용)
  const [redesign, setRedesign] = useState(false);
  const [contPlan, setContPlan] = useState('');
  // 12-27 D2: 이어서 수정에서 더하는 결과용 이미지 (이전 단계 이미지는 서버가 그대로 이어 감)
  const [contAssets, setContAssets] = useState<AssetItem[]>([]);
  const [contPreset, setContPreset] = useState(''); // 12-27 D4
  const [designText, setDesignText] = useState<string | null>(null);
  const [planText, setPlanText] = useState<string | null>(null);
  const [view, setView] = useState<View>('desktop');
  const [showAllTask, setShowAllTask] = useState(false);
  // 여러 페이지 사이트(12-26): 미리보기에서 보고 있는 페이지 — 고른 결과(key)마다. iframe 안 링크는 postMessage({vizNav}) 로 알려 옴
  const [sitePage, setSitePage] = useState<{ key: string; page: string } | null>(null);
  const siteKeyRef = useRef<{ key: string; page: string }>({ key: '', page: '' });
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const href = e.data && typeof e.data.vizNav === 'string' ? (e.data.vizNav as string) : null;
      if (!href) return;
      const { key, page } = siteKeyRef.current;
      if (!key) return;
      try {
        const next = decodeURIComponent(new URL(href, `http://site/${page}`).pathname.slice(1)) || 'index.html';
        setSitePage({ key, page: next.endsWith('/') ? `${next}index.html` : next });
      } catch { /* 잘못된 주소 무시 */ }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  // 미리보기 보기 방식은 기기마다 기억 (SSR 은 항상 desktop 으로 그린 뒤 바꿈)
  useEffect(() => {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === 'desktop' || v === 'mobile' || v === 'both') setView(v);
  }, []);
  const changeView = (v: View) => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* 저장 실패 무시 */ }
  };
  const selTouched = useRef(false);
  const logRef = useRef<HTMLDivElement>(null);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/runs/${id}`, { cache: 'no-store' }).catch(() => null);
    if (r && (r.status === 404 || r.status === 400)) return setNotFound(true);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    if (!j) return setLoadErr(true); // 서버 오류(500 등)·끊김 — "불러오는 중…"에 멈춰 있지 않게
    setLoadErr(false);
    setD(j);
    setVersion((v) => v + 1);
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // 참고 디자인 값(design.txt) 읽기
  const checkWarn = !!events.find((e) => e.ev === 'check' && e.warn);
  // 12-26 생성 코드 보안 점검(harness security_scan) — 높음·보통이 있으면 요약 줄에 태그
  const secEv = events.find((e) => e.ev === 'security' && !e.failed);
  const secCounts = secEv?.counts as SecCounts | undefined;
  const hasDesign = !!d?.meta.designRef;
  useEffect(() => {
    if (!hasDesign) return;
    fetch(fileUrl(id, 'design.txt', 0), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((x) => setDesignText(x)).catch(() => {});
  }, [hasDesign, id]);

  // 계획 단계 명세(plan.txt, 12-26)
  const hasPlan = !!d?.meta.plan;
  useEffect(() => {
    if (!hasPlan) return;
    fetch(fileUrl(id, 'plan.txt', 0), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((x) => setPlanText(x)).catch(() => {});
  }, [hasPlan, id]);

  // SSE: 과거 이벤트 스냅샷 + 실시간 이벤트. 끝(end)나면 연결을 닫음(자동 재연결 방지)
  useEffect(() => {
    setEvents([]);
    const es = new EventSource(`/api/runs/${id}/events`);
    const scheduleReload = () => {
      if (reloadTimer.current) return;
      reloadTimer.current = setTimeout(() => {
        reloadTimer.current = null;
        load();
      }, 300);
    };
    es.addEventListener('event', (ev) => {
      try {
        setEvents((cur) => [...cur, JSON.parse((ev as MessageEvent).data)]);
      } catch {
        /* 무시 */
      }
      scheduleReload();
    });
    es.addEventListener('end', () => {
      scheduleReload();
      es.close();
    });
    es.onerror = () => {
      /* 브라우저가 알아서 재시도. end 를 받으면 위에서 먼저 닫음. 상태 코드는 알 수 없어 세션이 끝난 것인지 따로 확인 */
      checkSession();
    };
    return () => es.close();
  }, [id, load]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events, tab]);

  const snapFile = useCallback(
    (rung: number, iter: number) => events.find((e) => e.ev === 'snapshot' && e.rung === rung && e.iter === iter)?.file as string | undefined,
    [events],
  );

  // 비교용 옵션: 시작 파일 → 시도별 스냅샷(이벤트 순서) → 최종 작업 파일
  const compareOptions = useMemo<CompareOption[]>(() => {
    if (!d) return [];
    const opts = new Map<string, string>();
    if (d.meta.initial) opts.set(d.meta.initial, d.meta.continueOf ? t('이전 단계 결과') : t('시작 파일'));
    for (const e of events) {
      if (e.ev === 'snapshot' && typeof e.file === 'string') opts.set(e.file, t('사다리 {n} · 시도 {m}', { n: e.rung as number, m: e.iter as number }));
    }
    // 다른 기기 기록: 진행 이벤트가 없으므로 DB 사본의 파일 이름(iter-<사다리>-<시도>.ext)으로 시도 목록을 만듦
    if (d.meta.remote) {
      const iters = d.files.root
        .map((f) => ({ name: f.name, m: f.name.match(/^iter-(\d+)-(\d+)\./) }))
        .filter((x) => x.m)
        .sort((a, b) => Number(a.m![1]) - Number(b.m![1]) || Number(a.m![2]) - Number(b.m![2]));
      for (const x of iters) opts.set(x.name, t('사다리 {n} · 시도 {m}', { n: Number(x.m![1]), m: Number(x.m![2]) }));
    }
    opts.set(`work/${d.meta.target}`, t('최종 작업 파일'));
    return Array.from(opts, ([value, label]) => ({ value, label }));
  }, [d, events, t]);

  // 미리보기 기본값: 사용자가 직접 고르기 전까지는 최신 스냅샷을 따라감
  useEffect(() => {
    if (selTouched.current) return;
    const snaps = events.filter((e) => e.ev === 'snapshot');
    const last = snaps[snaps.length - 1]?.file as string | undefined;
    if (last) setSelected(last);
  }, [events]);

  async function cancel() {
    if (!d || !confirm(t('이 실행을 취소할까요? 진행 중인 aider·하네스 프로세스를 바로 종료합니다.'))) return;
    setBusy(true);
    await fetch(`/api/runs/${id}/cancel`, { method: 'POST' });
    setBusy(false);
    load();
  }

  async function continueEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!d || (!contTask.trim() && !design?.text.trim() && !contPreset)) return;
    const file = contFile || (selTouched.current && selected && selected.startsWith('iter-') ? selected : `work/${d.meta.target}`);
    setContBusy(true);
    setContErr('');
    try {
      const assets = (d.meta.mode === 'html' || d.meta.mode === 'viz')
        ? await Promise.all(contAssets.map(async (a) => ({ name: a.file.name, type: a.file.type, role: a.role, data: await fileToBase64(a.file) })))
        : [];
      const r = await fetch(`/api/runs/${id}/continue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task: contTask.trim(), file, design: design?.text.trim() ? design : null, redesign: redesign && !isJava, plan: redesign && !isJava ? contPlan : '', assets, designPreset: !isJava && !design ? contPreset : '' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return setContErr(j.error || t('이어서 수정 실행을 만들지 못했습니다.'));
      try { sessionStorage.removeItem(`viz_design_${id}`); } catch { /* 무시 */ }
      router.push(`/runs/${j.id}`);
    } finally {
      setContBusy(false);
    }
  }

  async function remove() {
    if (!d || !confirm(t('이 실행 기록과 결과 파일을 모두 지울까요?\n\n{task}', { task: d.meta.task.slice(0, 80) }))) return;
    const r = await fetch(`/api/runs/${id}`, { method: 'DELETE' });
    if (r.ok) router.push('/');
    else alert((await r.json()).error || '삭제 실패');
  }

  if (notFound) return <div className="empty">{t('실행 기록을 찾을 수 없습니다.')} <Link href="/">{t('목록으로')}</Link></div>;
  if (!d && loadErr) return <div className="empty">{t('실행 정보를 불러오지 못했습니다(서버 오류). 잠시 뒤 새로고침하세요.')} <Link href="/">{t('목록으로')}</Link></div>;
  if (!d) return <div className="empty">{t('불러오는 중…')}</div>;
  const { meta: m, metrics: mt } = d;

  const active = isActive(m.status);
  const shotFiles = d.files.root.filter((f) => f.name.startsWith('shot_'));
  const fileOpts = compareOptions.filter((o) => o.value.startsWith('iter-') || o.value === `work/${m.target}`);
  const hasResult = [...d.files.root, ...d.files.work].some((f) => fileOpts.some((o) => o.value === f.name));
  // 이어서 수정 시작 파일 기본값: 최종 작업 파일, 미리보기에서 시도를 직접 골랐으면 그 시도
  const contCurrent = contFile || (selTouched.current && selected && fileOpts.some((o) => o.value === selected) ? selected : `work/${m.target}`);
  const previewFile = selected ?? `work/${m.target}`;
  // java 모드(12-25): 미리보기 = 소스 + 그 시도의 실행 출력. 최종 작업 파일이면 마지막 시도의 출력
  const isJava = m.mode === 'java';
  const outOf = (f: string): string | null => {
    const mm = f.match(/^iter-(\d+)-(\d+)\./);
    if (mm) return `out-${mm[1]}-${mm[2]}.txt`;
    const outs = d.files.root.map((x) => x.name.match(/^out-(\d+)-(\d+)\.txt$/)).filter((x): x is RegExpMatchArray => !!x)
      .sort((a, b) => Number(a[1]) - Number(b[1]) || Number(a[2]) - Number(b[2]));
    return outs.length ? outs[outs.length - 1][0] : null;
  };
  const javaOut = isJava ? outOf(previewFile) : null;
  const javaOutReady = !!javaOut && d.files.root.some((f) => f.name === javaOut);
  // SPA 모드(12-26): 미리보기 = 그 시도의 빌드 결과(build-<사다리>-<시도>.html), 최종 작업 파일이면 마지막 빌드
  const isSpa = m.mode === 'spa';
  const buildOf = (f: string): string | null => {
    const mm = f.match(/^iter-(\d+)-(\d+)\./);
    if (mm) return `build-${mm[1]}-${mm[2]}.html`;
    const bs = d.files.root.map((x) => x.name.match(/^build-(\d+)-(\d+)\.html$/)).filter((x): x is RegExpMatchArray => !!x)
      .sort((a, b) => Number(a[1]) - Number(b[1]) || Number(a[2]) - Number(b[2]));
    return bs.length ? bs[bs.length - 1][0] : null;
  };
  const isSite = m.mode === 'html' && !!m.multiPage;
  const siteDir = !isSite ? '' : previewFile.startsWith('iter-') ? previewFile.replace(/^iter-(\d+)-(\d+)\..*$/, 'site-$1-$2') : (() => {
    const ds = Array.from(new Set(d.files.root.map((f) => f.name.match(/^(site-(\d+)-(\d+))\//)).filter((x): x is RegExpMatchArray => !!x).map((x) => x[1])))
      .sort((a, b) => { const [, a1, a2] = a.match(/(\d+)-(\d+)/)!; const [, b1, b2] = b.match(/(\d+)-(\d+)/)!; return Number(a1) - Number(b1) || Number(a2) - Number(b2); });
    return ds.length ? ds[ds.length - 1] : '';
  })();
  const sitePages = isSite ? d.files.root.filter((f) => f.name.startsWith(`${siteDir}/`) && f.name.endsWith('.html')).map((f) => f.name.slice(siteDir.length + 1)).sort((a, b) => (a === m.target ? -1 : b === m.target ? 1 : a.localeCompare(b))) : [];
  const curPage = isSite ? (sitePage?.key === previewFile ? sitePage.page : m.target) : '';
  siteKeyRef.current = { key: isSite ? previewFile : '', page: curPage };
  // 사이트 페이지의 소스: 첫 화면은 고른 결과 파일, 다른 페이지는 work/<페이지> 또는 iter-R-I.files/<페이지>
  const sitePageSource = !isSite ? '' : curPage === m.target ? previewFile : previewFile.startsWith('iter-') ? previewFile.replace(/\.[^.]+$/, '.files/') + curPage : `work/${curPage}`;
  const frameFile = isSpa ? buildOf(previewFile) ?? '' : isSite && siteDir ? `${siteDir}/${curPage}` : previewFile;
  const spaOut = isSpa ? outOf(previewFile) : null;
  // 동작 테스트 결과(SPA·웹 페이지·시각화, 12-26) — 고른 시도의 out-R-I.txt
  const testOut = !isJava && m.javaTest ? outOf(previewFile) : null;
  const spaFiles = !isSpa ? [] : previewFile.startsWith('iter-')
    ? d.files.root.filter((f) => f.name.startsWith(previewFile.replace(/\.[^.]+$/, '.files/')))
    : d.files.work.filter((f) => f.name !== `work/${m.target}` && /\.(jsx|js|vue|css)$/.test(f.name));
  const previewReady = !!frameFile && [...d.files.root, ...d.files.work].some((f) => f.name === frameFile);
  const sourceReady = [...d.files.root, ...d.files.work].some((f) => f.name === previewFile);
  const longTask = m.task.length > 140 || m.task.split('\n').length > 3;
  const chain = [...(d.ancestors ?? []), { id: m.id, status: m.status, editRound: m.continueOf ? m.editRound ?? 1 : 0, task: m.task }];
  const roundLabel = (r: number | null) => (r ? t('{n}차 수정', { n: r }) : t('원본'));

  return (
    <div className="rd">
      {/* ── 요약 바: 상태·제목·핵심 정보·버튼 ── */}
      <section className="card rd-head">
        <div className="rd-head-top">
          <div className="rd-head-main">
            <div className="row" style={{ gap: 8 }}>
              <Link href="/" className="small">{t('← 실행 기록')}</Link>
              <span className={`badge st-${m.status}`}>{t(STATUS_LABEL[m.status])}</span>
              {m.continueOf && <span className="tag">{roundLabel(m.editRound ?? 1)}</span>}
              {m.dryRun && <span className="badge st-queued">dry-run</span>}
              {checkWarn && <span className="tag" style={{ color: 'var(--warn)', borderColor: 'var(--warn)' }} title={t('결과 점검 — 단계 목록 참고')}>{t('⚠️ 점검 경고')}</span>}
              {secCounts && (secCounts.high > 0 || secCounts.medium > 0) && (
                <span className="tag" style={{ color: secCounts.high ? 'var(--bad)' : 'var(--warn)', borderColor: secCounts.high ? 'var(--bad)' : 'var(--warn)' }} title={t('보안 점검 — 단계 목록 참고')}>
                  {t('🛡️ 보안 {n}건', { n: secCounts.high + secCounts.medium })}
                </span>
              )}
              {m.batchId && <Link href={`/bench/${m.batchId}`} className="tag" title={t('모델 비교 실행의 한 칸')}>{t('비교')}</Link>}
              {m.rerunOf && <Link href={`/runs/${m.rerunOf}`} className="muted small">↻ {m.rerunOf}{t(' 다시 실행')}</Link>}
              {m.status === 'queued' && d.queuePosition >= 0 && <span className="muted small">{t('대기열 {n}번째', { n: d.queuePosition + 1 })}</span>}
            </div>
            <h1 className={`rd-title${longTask && !showAllTask ? ' clamp' : ''}`} title={m.task}>{m.task}</h1>
            {longTask && <button type="button" className="linkbtn small" onClick={() => setShowAllTask((v) => !v)}>{showAllTask ? t('접기') : t('전체 보기')}</button>}
          </div>
          <div className="rd-actions">
            {m.remote ? null : active ? (
              <button className="btn danger" onClick={cancel} disabled={busy}>{t('취소')}</button>
            ) : (
              <button className="btn ghost" onClick={remove}>{t('삭제')}</button>
            )}
            {/* 생성된 코드 받기 (12-26) — 최종 작업 파일 기준. 시도별은 오른쪽 미리보기 도구 막대에서 */}
            {!active && hasResult && (
              <a className="btn ghost" href={downloadUrl(m.id)} title={m.mode === 'html' || m.mode === 'viz' ? t('생성된 HTML 받기') : t('생성된 코드 받기 (zip)')}>⤓ {t('다운로드')}</a>
            )}
            {/* 12-27 결과를 GitHub 새 브랜치로(성공한 실행만) */}
            {!active && hasResult && m.status === 'passed' && <GitExport source={{ kind: 'run', id: m.id }} />}
            <Link href={`/?from=${m.id}`} className="btn ghost">{t('다시 실행')}</Link>
          </div>
        </div>

        <div className="rd-facts">
          <span><b>{m.target}</b> · {m.mode === 'spa' ? kindLabel(m) : t(kindLabel(m))}</span>
          {m.temperature != null && <span>temperature {m.temperature}</span>}
          {isSpa && m.spaMulti && <span>{t('여러 파일')}</span>}
          {isSite && <span>{t('여러 페이지')}</span>}
          {m.plan && <span>{t('명세 {n}자', { n: m.plan.chars })}</span>}
          {m.redesign && <span>{t('전체 분위기 바꾸기')}</span>}
          {m.assets && m.assets.length > 0 && <span title={m.assets.map((x) => `assets/${x.name}`).join(', ')}>{t('결과용 이미지 {n}장', { n: m.assets.length })}</span>}
          {m.javaTest && <span>{!isJava ? t('동작 테스트 {n}개', { n: m.javaTest.count }) : t('JUnit 테스트 {n}개', { n: m.javaTest.count })}</span>}
          <span className="mono">{m.ladder.length ? m.ladder.map(short).join(' → ') : t('(하네스 기본값)')}</span>
          <span>{fmtTime(m.createdAt)}</span>
          <span>{t('걸린 시간')} {fmtDuration(m.startedAt, m.endedAt)}</span>
          {mt.verifies > 0 && <span>{t('검증')} {t('{n}회', { n: mt.verifies })}{mt.passedAt ? t(' · {n}번째에 통과', { n: mt.passedAt }) : ''}</span>}
          {mt.aiderCalls > 0 && <span>aider {t('{n}회', { n: mt.aiderCalls })} · {Math.round(mt.aiderSec)}{t('초')}{mt.aiderTimeouts ? t(' · 시간초과 {n}', { n: mt.aiderTimeouts }) : ''}</span>}
          {mt.tokensRecv > 0 && <span>{t('토큰')} {t('{n} 보냄 · {m} 받음', { n: mt.tokensSent, m: mt.tokensRecv })}</span>}
          {mt.strays > 0 && <span style={{ color: 'var(--warn)' }}>{t('대상 외 파일')} {t('{n}회 격리됨', { n: mt.strays })}</span>}
        </div>

        {(chain.length > 1 || !!d.children?.length) && (
          <div className="rd-chain">
            <span className="muted small">{t('수정 이력')}</span>
            {chain.map((c, k) => (
              <span key={c.id} className="rd-chain-item">
                {k > 0 && <span className="muted">→</span>}
                {c.id === m.id
                  ? <span className="chip on" title={c.task}>{roundLabel(c.editRound)}</span>
                  : <Link href={`/runs/${c.id}`} className="chip" title={c.task}><span className={`dot st-${c.status}`} />{roundLabel(c.editRound)}</Link>}
              </span>
            ))}
            {!!d.children?.length && (
              <span className="rd-chain-item">
                <span className="muted">→</span>
                {d.children.map((c) => (
                  <Link key={c.id} href={`/runs/${c.id}`} className="chip" title={c.task}><span className={`dot st-${c.status}`} />{roundLabel(c.editRound ?? 1)}</Link>
                ))}
              </span>
            )}
          </div>
        )}
        {m.remote && (
          <div className="notice" style={{ margin: '10px 0 0' }}>
            {t('다른 기기에서 실행한 기록입니다. 이 PC에는 진행 로그·스크린샷이 없어 설정·상태와 결과 파일(미리보기·비교)만 볼 수 있습니다. 취소·삭제는 실행한 기기에서 하세요.')}
          </div>
        )}
        {mt.lastError && !active && m.status !== 'passed' && (
          <div className="notice bad mono small" style={{ margin: '10px 0 0', wordBreak: 'break-all' }}>{mt.lastError}</div>
        )}
      </section>

      <div className="rd-body">
        {/* ── 왼쪽: 이어서 수정 · 단계 · 설정 ── */}
        <div className="rd-side">
          {!active && !m.dryRun && (
            <section className="card rd-compose">
              <h2>{t('이어서 수정')}</h2>
              {!hasResult ? (
                <div className="muted small">{t('결과 파일이 없어 이어서 수정할 수 없습니다.')}</div>
              ) : (
                <form onSubmit={continueEdit}>
                  <textarea
                    value={contTask}
                    onChange={(e) => setContTask(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); (e.currentTarget.form as HTMLFormElement).requestSubmit(); }
                    }}
                    rows={4}
                    maxLength={8000}
                    placeholder={isJava ? t('예: 결과를 표 모양으로 정렬해서 출력하고, 합계 줄을 추가해 줘') : t('예: 0으로 되돌리는 리셋 버튼을 추가하고, 숫자를 크게 가운데 정렬해 줘')}
                  />
                  <div className="rd-compose-bar">
                    <select value={contCurrent} onChange={(e) => setContFile(e.target.value)} title={t('시작 파일')} aria-label={t('시작 파일')}>
                      {fileOpts.map((o) => <option key={o.value} value={o.value}>{t('시작:')} {o.label}</option>)}
                    </select>
                    <button className="btn" type="submit" disabled={contBusy || (!contTask.trim() && !design?.text.trim() && !contPreset)}>
                      {contBusy ? t('만드는 중…') : t('수정 실행')}
                    </button>
                  </div>
                  {/* 12-27 E4: 분위기를 통째로 바꾸는 요청 — '요청 부분만·문구 유지' 규칙을 풀고 명세(디자인·내용)를 씀 */}
                  {!isJava && (
                    <div className={`rd-redesign${redesign ? ' on' : ''}`}>
                      <label className="check">
                        <input type="checkbox" checked={redesign} onChange={(e) => setRedesign(e.target.checked)} />
                        <b>{t('전체 분위기 바꾸기')}</b>
                      </label>
                      <span className="muted small">{t('디자인(배경·색·글꼴·배치)과 내용(제목·분류·항목)을 요청에 맞게 새로 씁니다. 페이지의 목적과 기능은 유지합니다.')}</span>
                      {!redesign && MOOD_RE.test(contTask) && (
                        <span className="rd-redesign-hint small">💡 {t('"느낌·분위기·스타일" 같은 요청은 이 칸을 켜야 제대로 바뀝니다 — 끄면 요청한 부분만 고치고 나머지(내용·구조)는 그대로 둡니다.')}</span>
                      )}
                      {redesign && (
                        <PlanPicker
                          task={`${m.task}\n[이번 수정 요청] ${contTask.trim()}`} mode={m.mode} spaFramework={m.spaFramework ?? null} multiPage={!!m.multiPage}
                          ladder={m.ladder} onPlan={setContPlan} defaultOn remember={false} designPreset={!design ? contPreset : ''}
                          assets={[...(m.assets ?? []).map((x) => ({ name: x.name, role: x.role })), ...contAssets.map((a) => ({ name: assetNameOf(a.file, a.role), role: a.role }))]}
                        />
                      )}
                    </div>
                  )}
                  {!isJava && <DesignPresetPicker value={contPreset} onChange={setContPreset} disabled={!!design} />}
                  {(m.mode === 'html' || m.mode === 'viz') && !m.remote && <AssetPicker value={contAssets} onChange={setContAssets} inherited={m.assets ?? []} runId={id} />}
                  {!isJava && <DesignRefPicker runId={id} value={design} onChange={setDesign} editing={!redesign} />}
                  {!isJava && design && designConflict(contTask || m.task, design.text) && (
                    <div className="dz-weak small" role="note">⚠️ {t(designConflict(contTask || m.task, design.text)!)}</div>
                  )}
                  {contErr && <div className="err small">{contErr}</div>}
                  <p className="muted small rd-hint">
                    {redesign && !isJava
                      ? t('결과를 시작 파일로 같은 설정의 새 실행을 만듭니다. 페이지의 목적·기능은 지키고 디자인·내용은 요청에 맞게 새로 쓰도록 지시합니다.')
                      : t('결과를 시작 파일로 같은 설정의 새 실행을 만듭니다. 요청한 부분만 고치고 나머지는 유지하도록 지시합니다.')} <span className="kbd">Ctrl</span>+<span className="kbd">Enter</span>
                  </p>
                </form>
              )}
            </section>
          )}

          {m.plan && (
            <section className="card">
              <h2>{t('명세')}</h2>
              <details open={!m.designRef}>
                <summary className="small muted">{t('계획 단계에서 확인한 명세 {n}자', { n: m.plan.chars })}</summary>
                <pre className="out plan-text" style={{ marginTop: 6 }}>{planText ?? '…'}</pre>
              </details>
            </section>
          )}

          <QualityCard events={events} selected={selected} />

          {m.designRef && (
            <section className="card">
              <h2>{m.designRef.type === 'preset' ? t('디자인 프리셋') : t('참고 디자인')}</h2>
              {m.designRef.type === 'preset' && (
                <div className="small" style={{ marginBottom: 6 }}>
                  🎨 <b>{t(presetById(m.designRef.preset)?.name ?? m.designRef.preset ?? '')}</b>
                  {presetById(m.designRef.preset) && <span className="muted"> — {t(presetById(m.designRef.preset)!.desc)}</span>}
                </div>
              )}
              {m.designRef.type === 'url' && m.designRef.url && (
                <div className="small muted" style={{ marginBottom: 6 }}>
                  {t('사이트 주소')}: <span className="mono" style={{ wordBreak: 'break-all' }}>{m.designRef.finalUrl || m.designRef.url}</span>
                  {m.designRef.fetchedAt && <> · {new Date(m.designRef.fetchedAt).toLocaleString()}</>}
                </div>
              )}
              {m.designRef.image && (
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={fileUrl(id, m.designRef.image, version)} alt={m.designRef.type === 'url' ? t('사이트 캡처 (넓은 화면)') : t('참고 이미지')} className="dz-thumb" style={m.designRef.type === 'url' ? { width: 180, maxHeight: 130, objectFit: 'cover', objectPosition: 'top' } : { maxWidth: '100%' }} />
                  {m.designRef.shotMobile && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={fileUrl(id, m.designRef.shotMobile, version)} alt={t('사이트 캡처 (모바일)')} className="dz-thumb" style={{ width: 64, maxHeight: 130, objectFit: 'cover', objectPosition: 'top' }} />
                  )}
                </div>
              )}
              {designText !== null && <Swatches text={designText} />}
              <details style={{ marginTop: 6 }}>
                <summary className="small muted">{t('디자인 값 {n}자', { n: m.designRef.chars })}</summary>
                <pre className="out" style={{ marginTop: 6 }}>{designText ?? '…'}</pre>
              </details>
            </section>
          )}

          <section className="card">
            <h2>{t('단계')}</h2>
            <Steps events={events} status={m.status} remote={!!m.remote} snapFile={snapFile} selected={selected} onSelect={(f) => { selTouched.current = true; setSelected(f); setTab('preview'); }} />
          </section>

          <details className="card rd-settings">
            <summary>{t('실행 설정')}</summary>
            <div className="kv" style={{ marginTop: 10 }}>
              <dt>{t('대상')}</dt><dd className="mono">{m.target} <span className="muted">· {m.mode}</span></dd>
              <dt>{t('모델 순서')}</dt><dd className="mono small">{m.ladder.length ? m.ladder.map(short).join(' → ') : t('(하네스 기본값)')}</dd>
              <dt>{t('검증 횟수')}</dt><dd>{t('모델당 {n}회', { n: m.maxIters })}</dd>
              <dt>{t('편집 형식')}</dt><dd>{m.editFormat || t('aider 기본값')}</dd>
              <dt>{t('제한 시간')}</dt><dd>{m.aiderTimeout ? t('{n}초', { n: m.aiderTimeout }) : t('기본(600초)')}</dd>
              <dt>temperature</dt><dd>{m.temperature != null ? m.temperature : t('aider 기본값 (0)')}</dd>
              <dt>{t('시작 파일')}</dt><dd>{m.source || t('없음 — 새 파일')}</dd>
              <dt>{t('시작 시각')}</dt><dd>{fmtTime(m.createdAt)}</dd>
              <dt>{t('실행한 관리자')}</dt><dd className="small">{m.createdBy ?? '—'}</dd>
              <dt>{t('실행 ID')}</dt><dd className="mono small">{m.id}</dd>
            </div>
          </details>
        </div>

        {/* ── 오른쪽: 결과 ── */}
        <section className="card rd-main">
          <div className="rd-toolbar">
            <div className="tabs" style={{ margin: 0 }}>
              <button className={tab === 'preview' ? 'on' : ''} onClick={() => setTab('preview')}>{isJava ? t('코드·실행 결과') : t('미리보기')}</button>
              <button className={tab === 'compare' ? 'on' : ''} onClick={() => setTab('compare')}>{t('비교')}</button>
              {!isJava && <button className={tab === 'shots' ? 'on' : ''} onClick={() => setTab('shots')}>{t('스크린샷 ({n})', { n: shotFiles.length })}</button>}
              <button className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>{t('로그 ({n})', { n: events.length })}</button>
            </div>
            {tab === 'preview' && isJava && previewFile.startsWith('iter-') && sourceReady && (
              <div className="rd-tools"><a className="btn ghost sm" href={downloadUrl(id, previewFile)} title={t('이 시도의 결과 받기')}>⤓ {t('이 시도')}</a></div>
            )}
            {tab === 'preview' && !isJava && (
              <div className="rd-tools">
                <div className="seg" role="radiogroup" aria-label={t('보기')}>
                  {([['desktop', t('넓게')], ['mobile', t('모바일')], ['both', t('나란히')]] as [View, string][]).map(([v, label]) => (
                    <button key={v} type="button" role="radio" aria-checked={view === v} className={view === v ? 'on' : ''} onClick={() => changeView(v)}>{label}</button>
                  ))}
                </div>
                {previewReady && <a className="btn ghost sm" href={fileUrl(id, frameFile, version)} target="_blank" rel="noopener noreferrer">{t('새 탭')} ↗</a>}
                {isSpa && sourceReady && <a className="btn ghost sm" href={fileUrl(id, previewFile, version)} target="_blank" rel="noopener noreferrer">{t('소스')} ↗</a>}
                {isSite && sitePageSource && <a className="btn ghost sm" href={fileUrl(id, sitePageSource, version)} target="_blank" rel="noopener noreferrer">{t('소스')} ↗</a>}
                {previewFile.startsWith('iter-') && sourceReady && <a className="btn ghost sm" href={downloadUrl(id, previewFile)} title={t('이 시도의 결과 받기')}>⤓ {t('이 시도')}</a>}
              </div>
            )}
          </div>

          {tab === 'preview' && (
            <>
              {fileOpts.length > 1 && (
                <div className="chips" style={{ margin: '0 0 10px' }}>
                  <button type="button" className={`chip${selected === null ? ' on' : ''}`} onClick={() => { selTouched.current = true; setSelected(null); }}>{t('최종 작업 파일')}</button>
                  {fileOpts.filter((o) => o.value.startsWith('iter-')).map((o) => (
                    <button type="button" key={o.value} className={`chip${selected === o.value ? ' on' : ''}`} onClick={() => { selTouched.current = true; setSelected(o.value); }}>{o.label}</button>
                  ))}
                </div>
              )}
              {!previewReady ? (
                <div className="preview-empty rd-frame">
                  {active
                    ? <span className="pulse">{t('⏳ 아직 결과 파일이 없습니다 — 모델이 작업 중입니다. 생기면 자동으로 보여줍니다.')}</span>
                    : isSpa && sourceReady ? <span>{t('이 시도는 빌드에 실패해 화면이 없습니다 — 오른쪽 위 "소스"에서 코드를, 단계 목록에서 오류를 보세요.')}</span>
                    : <span>{t('결과 파일이 없습니다.')}</span>}
                </div>
              ) : isJava ? (
                <JavaView id={id} file={previewFile} outFile={javaOutReady ? javaOut : null} version={version} testFile={m.javaTest?.file ?? null} />
              ) : (
                <div className={`rd-preview v-${view}`}>
                  {view !== 'mobile' && (
                    <iframe key={`d-${version}`} className="rd-frame desk" sandbox="allow-scripts" title={t('미리보기 (넓게)')} src={fileUrl(id, frameFile, version)} />
                  )}
                  {view !== 'desktop' && (
                    <div className="rd-phone">
                      <iframe key={`m-${version}`} className="rd-frame phone" sandbox="allow-scripts" title={t('미리보기 (모바일 폭)')} src={fileUrl(id, frameFile, version)} />
                      <div className="muted small" style={{ textAlign: 'center', marginTop: 4 }}>390px</div>
                    </div>
                  )}
                </div>
              )}
              {/* 여러 페이지 사이트 (12-26) — 페이지 고르기. 미리보기 안의 링크를 눌러도 바뀜 */}
              {isSite && sitePages.length > 0 && (
                <div className="chips site-pages" style={{ margin: '8px 0 0' }}>
                  <span className="muted small">{t('페이지')}</span>
                  {sitePages.map((p) => (
                    <button type="button" key={p} className={`chip${p === curPage ? ' on' : ''}`} onClick={() => setSitePage({ key: previewFile, page: p })}>{p}</button>
                  ))}
                </div>
              )}
              {/* SPA 여러 파일 (12-26 3단계) — 고른 시도(또는 최종 작업 폴더)의 나눈 파일 목록 */}
              {isSpa && spaFiles.length > 0 && (
                <div className="small spa-files">
                  <span className="muted">{t('나눈 파일')}:</span>{' '}
                  {spaFiles.map((f) => <a key={f.name} className="mono" href={fileUrl(id, f.name, version)} target="_blank" rel="noopener noreferrer">{f.name.replace(/^(work|iter-\d+-\d+\.files)\//, '')}</a>)}
                </div>
              )}
              {/* SPA 동작 테스트 결과 (12-26 2단계) — 고른 시도의 결과, 최종 작업 파일이면 마지막 시도 */}
              {!isJava && m.javaTest && (sourceReady || previewReady) && (
                <SpaTestBox id={id} outFile={testOut && d.files.root.some((f) => f.name === testOut) ? testOut : null} testFile={m.javaTest.file} version={version} />
              )}
            </>
          )}

          {tab === 'shots' && (
            <div className="shots">
              {shotFiles.length === 0 ? (
                <div className="empty">{t('아직 검증 스크린샷이 없습니다.')}</div>
              ) : (
                shotFiles.map((f) => (
                  <figure key={f.name}>
                    <img src={fileUrl(id, f.name, version)} alt={f.name} />
                    <figcaption className="mono">{f.name}</figcaption>
                  </figure>
                ))
              )}
            </div>
          )}

          {tab === 'compare' && <Compare id={id} options={compareOptions} version={version} />}

          {tab === 'log' && (
            <div className="log rd-log" ref={logRef}>
              {events.length === 0 ? (
                <span className="muted">{t('아직 이벤트가 없습니다…')}</span>
              ) : (
                events.map((e, k) => (
                  <div key={k}>
                    <span className="t">{e.ts ? String(e.ts).slice(11) : ''}</span>{' '}
                    <span className={`ev ev-${e.ev}`}>{e.ev}</span> {e.msg as string}
                  </div>
                ))
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

type QualityInfo = { score: number; warns: string[] };
type SpecInfo = { total: number; missing: string[] };

/** HTML 품질 검사 결과 (12-26) — 고른 시도(없으면 마지막 검증)의 점수·경고·명세 문구 대조 */
function QualityCard({ events, selected }: { events: HEvent[]; selected: string | null }) {
  const t = useT();
  const vs = events.filter((e) => e.ev === 'verify' && (e.quality || e.spec));
  if (!vs.length) return null;
  const mm = selected?.match(/^iter-(\d+)-(\d+)\./);
  const e = (mm && vs.find((x) => x.rung === Number(mm[1]) && x.iter === Number(mm[2]))) || vs[vs.length - 1];
  const q = e.quality as QualityInfo | undefined;
  const sp = e.spec as SpecInfo | undefined;
  const cls = !q ? '' : q.score >= 90 ? 'ok' : q.score >= 70 ? 'warn' : 'bad';
  return (
    <section className="card">
      <h2>{t('품질 검사')}</h2>
      <p className="small muted" style={{ margin: '0 0 6px' }}>
        {t('시도 {n}/{max}', { n: e.iter as number, max: e.max as number })} · {e.passed ? 'PASS' : 'FAIL'}
        {' · '}{t('문법·접근성·768px 넘침은 실패로 고치게 하고, 아래 경고는 점수만 깎습니다.')}
      </p>
      {q && (
        <p style={{ margin: '0 0 6px' }}>
          <b className={`q-score ${cls}`}>{t('{n}점', { n: q.score })}</b> <span className="muted small">/ 100</span>
        </p>
      )}
      {q && (q.warns.length ? (
        <ul className="q-list small">{q.warns.map((w) => <li key={w}>⚠️ {w}</li>)}</ul>
      ) : <p className="small muted" style={{ margin: 0 }}>{t('경고 없음')}</p>)}
      {sp && (
        <p className="small" style={{ margin: '8px 0 0' }}>
          {sp.missing.length
            ? <>🚨 {t('명세 문구 {n}개가 결과물에 없음', { n: sp.missing.length })}: {sp.missing.map((x) => `"${x}"`).join(', ')}</>
            : <>✅ {t('명세 문구 {n}개 모두 있음', { n: sp.total })}</>}
        </p>
      )}
    </section>
  );
}

/** 사다리 승격·검증 시도 단위 진행 타임라인 */
function Steps({
  events, status, remote, snapFile, selected, onSelect,
}: {
  events: HEvent[];
  status: RunStatus;
  remote: boolean;
  snapFile: (rung: number, iter: number) => string | undefined;
  selected: string | null;
  onSelect: (file: string) => void;
}) {
  const t = useT();
  const rows: React.ReactNode[] = [];
  let terminal = false;
  let visionAt = -1;
  // 해석 시작 뒤 오류·취소로 끝났으면 "해석 중"을 깜빡이지 않게
  const terminalLater = (start: HEvent) => {
    const i = events.indexOf(start);
    return events.slice(i + 1).some((x) => x.ev === 'error' || x.ev === 'cancel' || (x.ev === 'vision' && x.phase === 'done'));
  };
  for (const e of events) {
    if (e.ev === 'check') {
      rows.push(<CheckRow key={`chk${rows.length}`} e={e} />);
      continue;
    }
    if (e.ev === 'security') {
      rows.push(<SecurityRow key={`sec${rows.length}`} e={e} />);
      continue;
    }
    if (e.ev === 'plan') {
      rows.push(<li key={`pl${rows.length}`} className="ok small">{t('📝 명세 적용 ({n}자)', { n: (e.chars as number) ?? 0 })}{e.phrases ? t(' · 문구 {n}개 대조', { n: e.phrases as number }) : ''}</li>);
      continue;
    }
    if (e.ev === 'assets') {
      rows.push(<li key={`ast${rows.length}`} className="ok small" title={((e.files as string[] | undefined) ?? []).join(', ')}>{t('🖼 결과에 넣을 이미지 {n}장 사용', { n: ((e.files as string[] | undefined) ?? []).length })}</li>);
      continue;
    }
    if (e.ev === 'design') {
      rows.push(<li key={`dsg${rows.length}`} className="ok small">{t('🎨 참고 디자인 값 적용 ({n}자)', { n: (e.chars as number) ?? 0 })}</li>);
      continue;
    }
    if (e.ev === 'vision' && e.phase === 'freed') {
      // 12-25: 비전 호출 전 메모리 확보 (직전 실행의 코딩 모델 등을 내림)
      const freed = (e.freed as string[] | undefined) ?? [];
      rows.push(<li key={`frd${rows.length}`} className="small muted" title={freed.join(', ')}>{t('🧹 메모리 확보: 다른 모델 {n}개를 내림', { n: freed.length })}</li>);
      continue;
    }
    if (e.ev === 'vision') {
      const done = e.phase === 'done' || (e.phase === undefined && typeof e.chars === 'number');
      const row = (
        <li key={`vis${visionAt >= 0 && done ? visionAt : rows.length}`} className={done ? 'ok small' : terminalLater(e) ? 'bad small' : 'now small'}>
          {done
            ? t('🖼 이미지 명세 {n}자 추출 ({sec}초) · {model}', { n: (e.chars as number) ?? 0, sec: (e.sec as number) ?? '?', model: short(String(e.model ?? '')) })
            : t('🖼 이미지 해석 중… {model} (최대 {sec}초)', { model: short(String(e.model ?? '')), sec: (e.timeout as number) ?? '?' })}
        </li>
      );
      // 해석이 끝나면 "해석 중" 줄을 결과 줄로 바꿈
      if (done && visionAt >= 0) { rows[visionAt] = row; visionAt = -1; }
      else { if (!done) visionAt = rows.length; rows.push(row); }
      continue;
    }
    if (e.ev === 'model') {
      rows.push(<li key={`r${e.rung}`} className="rung">{t('사다리 {n}/{total} · {model}', { n: e.rung as number, total: e.total as number, model: short(e.model as string) })}
        {e.capped ? <span className="muted small"> · {t('최대 {n}회 (작은 모델은 빨리 다음 모델로)', { n: e.max as number })}</span> : null}</li>);
    } else if (e.ev === 'verify') {
      const rung = e.rung as number, iter = e.iter as number;
      const f = snapFile(rung, iter);
      rows.push(
        <li key={`v${rung}-${iter}`} className={e.passed ? 'ok' : iter === e.max ? 'bad' : 'warn'}>
          <button type="button" className={`iterbtn${f && selected === f ? ' sel' : ''}`} disabled={!f} onClick={() => f && onSelect(f)}>
            {t('시도 {n}/{max} · {result}', { n: iter, max: e.max as number, result: e.passed ? 'PASS' : 'FAIL' })}
            {e.unchanged ? <span className="muted small"> · {t('변경 없음')}</span> : null}
            {e.autofixed ? <span className="muted small"> · {t('자동 수정 뒤')}</span> : null}
            {e.tests ? <span className="muted small"> · {t('테스트 {p}/{n}', { p: (e.tests as { passed: number }).passed, n: (e.tests as { total: number }).total })}</span> : null}
            {/* 12-27 C1: 실패한 시도는 점수 대신 실패 이유 — '시도 1/4 · FAIL · 품질 100점'으로 이유가 안 보이던 것 */}
            {!e.passed && Array.isArray(e.reasons) && (e.reasons as string[]).length > 0
              ? <span className="small rd-reason"> · {(e.reasons as string[]).map((x) => reasonText(x, t)).join(', ')}</span>
              : e.quality && e.passed ? <span className="muted small"> · {t('품질 {n}점', { n: (e.quality as QualityInfo).score })}</span> : null}
            {e.spec ? <span className="muted small"> · {t('명세 문구 {p}/{n}', { p: (e.spec as SpecInfo).total - (e.spec as SpecInfo).missing.length, n: (e.spec as SpecInfo).total })}</span> : null}
          </button>
        </li>,
      );
    } else if (e.ev === 'test') {
      rows.push(<li key={`t${rows.length}`} className="small muted">{e.kind === 'spa' ? t('🧪 동작 테스트 {n}개 — 모두 통과해야 성공', { n: (e.count as number) ?? 0 }) : t('🧪 JUnit 테스트 {n}개 — 모두 통과해야 성공', { n: (e.count as number) ?? 0 })}</li>);
    } else if (e.ev === 'autofix') {
      // 12-27 A1: 없는 이미지·DOCTYPE·lang·title·viewport 를 모델 없이 고치고 바로 다시 검증
      rows.push(<li key={`af${rows.length}`} className="ok small">{t('🔧 모델 없이 고침: {list}', { list: ((e.fixes as string[] | undefined) ?? []).join(' · ') })}</li>);
    } else if (e.ev === 'repeat') {
      // 12-27 A2: 같은 답·같은 실패가 되풀이될 때
      rows.push(<li key={`rp${rows.length}`} className="warn small muted">{e.action === 'timeout'
        ? t('⏭ 시간 초과로 아무것도 못 씀 — 같은 모델로 다시 하지 않고 다음 모델로')
        : e.action === 'next'
        ? t('⏭ temperature 를 올려도 같은 실패 — 남은 {n}번은 쓰지 않고 다음 모델로', { n: (e.skipped as number) ?? 0 })
        : t('🔁 같은 실패가 되풀이됨 — temperature 를 올려 다른 답을 받아 봄')}</li>);
    } else if (e.ev === 'escalate') {
      rows.push(<li key={`e${rows.length}`} className="warn small muted">{e.early
        ? t('{model} 가 같은 실패를 되풀이 → 다음 모델로 승격', { model: short(e.model as string) })
        : t('{model} 가 실패 → 다음 모델로 승격', { model: short(e.model as string) })}</li>);
    } else if (e.ev === 'stray') {
      rows.push(<li key={`s${rows.length}`} className="warn small muted">{t('대상 외 파일 격리: {files}', { files: (e.files as string[] | undefined)?.join(', ') ?? '' })}</li>);
    } else if (e.ev === 'done') {
      terminal = true;
      rows.push(<li key="done" className={`head ${e.ok ? 'ok' : 'bad'}`}>{e.ok ? t('✅ 성공 ({model})', { model: short(e.model as string) }) : t('⚠️ 실패')}</li>);
    } else if (e.ev === 'error') {
      terminal = true;
      rows.push(<li key={`err${rows.length}`} className="head bad">🚨 {e.msg as string}</li>);
    } else if (e.ev === 'cancel') {
      terminal = true;
      rows.push(<li key="cancel" className="head warn">{t('취소됨 — {msg}', { msg: e.msg as string })}</li>);
    }
  }
  if (!terminal && !remote && isActive(status)) rows.push(<li key="now" className="now muted small">{status === 'queued' ? t('대기열에서 기다리는 중…') : t('진행 중…')}</li>);
  if (rows.length === 0) rows.push(<li key="wait" className="now muted small">{remote ? t('다른 기기 기록이라 진행 단계가 없습니다.') : t('시작 대기 중…')}</li>);
  return <ul className="steps">{rows}</ul>;
}

type LostItem = { kind: 'count' | 'id' | 'function' | 'text'; key?: string; label: string; before?: number; after?: number; items?: string[]; n?: number };
type DesignItem = { label: string; ref: string; got: string | null; ok: boolean; core?: boolean };
const LOST_LABEL: Record<string, string> = { button: '버튼', input: '입력', link: '링크', heading: '제목', graphic: '그림' };

/** 결과 점검 (12-25 디자인 참고 수정 3단계) — 기능 누락 의심·디자인 반영도. 경고만, 통과/실패와 별개 */
interface SecCounts { high: number; medium: number; low: number }
interface SecFinding { sev: 'high' | 'medium' | 'low'; rule: string; file: string; line: number; msg: string; code: string }
const SEV_LABEL: Record<SecFinding['sev'], string> = { high: '높음', medium: '보통', low: '낮음' };

/** 12-26 생성 코드 보안 점검(security_check.py) — 정적 검사라 "확인해 볼 곳"으로 보여 줌. 높음·보통은 펼쳐 둠 */
function SecurityRow({ e }: { e: HEvent }) {
  const t = useT();
  if (e.failed) return <li className="warn small">{t('🛡️ 보안 점검을 하지 못함')} <span className="muted">{String(e.msg ?? '').replace(/^보안 점검을 하지 못함:\s*/, '')}</span></li>;
  const c = (e.counts as SecCounts | undefined) ?? { high: 0, medium: 0, low: 0 };
  const list = (e.findings as SecFinding[] | undefined) ?? [];
  const serious = c.high + c.medium;
  if (!list.length) return <li className="ok small">🛡️ {t('보안 점검: 확인할 곳 없음 (파일 {n}개)', { n: (e.files as number) ?? 0 })}</li>;
  return (
    <li className={`${c.high ? 'bad' : serious ? 'warn' : 'ok'} small`}>
      <details open={serious > 0}>
        <summary style={c.high ? { color: 'var(--bad)' } : serious ? { color: 'var(--warn)' } : undefined}>
          🛡️ {t('보안 점검: 높음 {h} · 보통 {m} · 낮음 {l}', { h: c.high, m: c.medium, l: c.low })}
        </summary>
        <ul className="sec-list">
          {list.map((f, i) => (
            <li key={i} className={`sec-${f.sev}`}>
              <span className="sec-sev">{t(SEV_LABEL[f.sev])}</span>
              <span className="mono">{f.file}:{f.line}</span>
              <span>{f.msg}</span>
              <code className="sec-code">{f.code}</code>
            </li>
          ))}
        </ul>
        {e.truncated ? <div className="muted">{t('일부만 표시했습니다(최대 60곳).')}</div> : null}
        <div className="muted">{t('코드를 실행하지 않는 정적 검사라 실제로는 안전한 곳도 있을 수 있습니다. 성공·실패 판정에는 반영하지 않습니다.')}</div>
      </details>
    </li>
  );
}

function CheckRow({ e }: { e: HEvent }) {
  const t = useT();
  if (e.failed) return <li className="warn small">{t('🔎 결과 점검을 하지 못함')} <span className="muted">{String(e.msg ?? '').replace(/^결과 점검을 하지 못함:\s*/, '')}</span></li>;
  const lost = e.lost as LostItem[] | null | undefined;
  const dsg = e.design as { matched: number; total: number; coreMatched: number; coreTotal: number; items: DesignItem[] } | null | undefined;
  const lostText = (lost ?? []).map((x) =>
    x.kind === 'count' ? `${t(LOST_LABEL[x.key ?? ''] ?? x.label)} ${x.before}→${x.after}`
      : x.kind === 'text' ? `${t('글자 양')} ${x.before}→${x.after}`
        : `${x.kind === 'id' ? 'id' : t('함수')} ${(x.items ?? []).slice(0, 3).join(', ')}${(x.n ?? 0) > 3 ? t(' 외 {n}개', { n: (x.n ?? 0) - 3 }) : ''}`).join(' · ');
  const low = !!dsg && dsg.coreTotal > 0 && dsg.coreMatched * 2 < dsg.coreTotal;
  const pl = e.plan as { matched: number; total: number; items: DesignItem[] } | null | undefined;
  // 값 표시: 알려진 낱말만 번역('있음'·'없음'·'3곳'처럼 하네스가 한국어로 보낸 것)
  const tv = (v: string) => { const m = v.match(/^(\d+)(곳|줄|개)$/); return m ? t(`{n}${m[2]}`, { n: m[1] }) : /[가-힣]/.test(v) ? t(v) : v; };
  return (
    <li className={`${e.warn ? 'warn' : 'ok'} small`}>
      <div>🔎 {t('결과 점검')}</div>
      {lost != null && (
        lost.length
          ? <div style={{ color: 'var(--warn)' }}>⚠️ {t('기능 누락 의심')} — {lostText}<div className="muted">{t('수정 전보다 줄었습니다. 미리보기에서 빠진 기능이 없는지 확인하고, 필요하면 "이어서 수정"으로 되살리세요.')}</div></div>
          : <div className="muted">{t('수정 전과 비교해 줄어든 버튼·입력·제목·함수 없음')}</div>
      )}
      {dsg && dsg.total > 0 && (
        <details>
          <summary style={low ? { color: 'var(--warn)' } : undefined}>
            {low ? '⚠️ ' : ''}{t('디자인 반영도 핵심 {a}/{b} (전체 {c}/{d})', { a: dsg.coreMatched, b: dsg.coreTotal, c: dsg.matched, d: dsg.total })}
          </summary>
          <ul className="ck-list">
            {dsg.items.map((x, i) => (
              <li key={i} className={x.ok ? 'ok' : ''}>
                <span>{x.ok ? '✓' : '✗'}</span><span>{t(x.label)}{x.core ? '' : ` (${t('보조')})`}</span>
                <span className="mono">{x.ref}{/^#[0-9a-f]{6}$/i.test(x.ref) && <i className="ck-sw" style={{ background: x.ref }} />}</span>
                <span className="muted">→</span>
                <span className="mono">{x.got ?? '-'}{x.got && /^#[0-9a-f]{6}$/i.test(x.got) && <i className="ck-sw" style={{ background: x.got }} />}</span>
              </li>
            ))}
          </ul>
          <div className="muted">{t('결과 페이지에 실제로 쓰인 스타일과 비교(색은 가까운 색 허용). 면·보조색·테두리는 그런 요소가 없는 페이지면 맞지 않을 수 있습니다.')}</div>
        </details>
      )}
      {/* 12-27 D5: 명세(디자인·내용 절)에 적은 세부 — 구분선·값 오른쪽·가운데·대문자·자간·반투명·그림자·그라데이션·사진·분류 수 */}
      {pl && pl.total > 0 && (
        <details>
          <summary style={pl.matched * 2 < pl.total ? { color: 'var(--warn)' } : undefined}>
            {pl.matched * 2 < pl.total ? '⚠️ ' : ''}{t('명세 디자인 세부 {a}/{b}', { a: pl.matched, b: pl.total })}
          </summary>
          <ul className="ck-list">
            {pl.items.map((x, i) => (
              <li key={i} className={x.ok ? 'ok' : ''}>
                <span>{x.ok ? '✓' : '✗'}</span><span>{t(x.label)}</span>
                <span className="mono">{tv(x.ref)}</span><span className="muted">→</span><span className="mono">{tv(x.got ?? '-')}</span>
              </li>
            ))}
          </ul>
          <div className="muted">{t('명세에 적은 모양(선·정렬·효과 등)이 결과에 실제로 있는지 본 것입니다. 빠진 것은 "이어서 수정"으로 넣으세요.')}</div>
        </details>
      )}
    </li>
  );
}
