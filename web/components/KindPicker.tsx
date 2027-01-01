'use client';

/**
 * 만들 것의 종류 고르기 + 지시와 안 맞으면 알려 주기 (2026-12-25).
 * 예전에는 고급 설정 안의 "검증 모드"로만 골라서, 지시에 "자바로"라고 써도 html 로 돌아 실패했음.
 * 종류 = 하네스 --mode (html·viz·java). 판별은 제안만 하고 바꾸지는 않음 — "자바스크립트"를 Java 로 오인하는 식의 실수를 사람이 거름.
 */
import { useState } from 'react';
import { SPA_FRAMEWORKS, SPA_LABEL, type RunMode, type SpaFramework } from '@/lib/types';
import { useT } from './I18nProvider';

/** 고른 종류를 기기마다 기억 (12-26) — 새 실행·모델 비교가 같은 값을 씀 */
const KIND_KEY = 'viz_kind';
export function loadKind(): RunMode | null {
  try {
    const v = localStorage.getItem(KIND_KEY);
    // 'spa' 가 빠져 있어 SPA 를 골라도 새로고침하면 웹 페이지로 돌아가던 문제 수정 (12-26)
    return v === 'html' || v === 'viz' || v === 'spa' || v === 'java' ? v : null;
  } catch { return null; }
}
export function saveKind(m: RunMode) {
  try { localStorage.setItem(KIND_KEY, m); } catch { /* 저장 실패 무시 */ }
}
/** SPA 프레임워크도 기억 (12-26) */
const FW_KEY = 'viz_spa_fw';
export function loadSpaFw(): SpaFramework | null {
  try { const v = localStorage.getItem(FW_KEY); return SPA_FRAMEWORKS.includes(v as SpaFramework) ? (v as SpaFramework) : null; } catch { return null; }
}
export function saveSpaFw(f: SpaFramework) {
  try { localStorage.setItem(FW_KEY, f); } catch { /* 저장 실패 무시 */ }
}

/** 웹 페이지의 한 페이지·여러 페이지도 기억 (12-26) — 예전에는 고급 설정 안 체크박스였음 */
const MULTI_KEY = 'viz_html_multi';
export function loadMultiPage(): boolean | null {
  try { const v = localStorage.getItem(MULTI_KEY); return v === '1' ? true : v === '0' ? false : null; } catch { return null; }
}
export function saveMultiPage(on: boolean) {
  try { localStorage.setItem(MULTI_KEY, on ? '1' : '0'); } catch { /* 저장 실패 무시 */ }
}

/** 지시가 여러 페이지 사이트를 말하는지 — "페이지" 하나만으로는 판단하지 않음 */
const MULTI_RE = /여러\s*(개의?\s*)?페이지|멀티\s*페이지|multi[-\s]?page|(\d+|두|세|네|다섯)\s*(개의?\s*)?페이지|웹\s*사이트|홈페이지\s*(전체|여러)|(소개|문의|연락처|회사|서비스|제품|갤러리|블로그|about|contact)\s*(페이지|page)[^\n]{0,40}(소개|문의|연락처|회사|서비스|제품|갤러리|블로그|about|contact)\s*(페이지|page)|페이지\s*(끼리|사이를?|간)\s*(이동|링크)|\.html\b[^\n]{0,40}\.html\b/i;
const SINGLE_RE = /한\s*(개의?\s*)?(파일|페이지)|단일\s*(파일|페이지)|single[-\s]?(file|page)|원\s*페이지|one[-\s]?page/i;
export function detectMulti(task: string): boolean | null {
  if (SINGLE_RE.test(task)) return false;
  return MULTI_RE.test(task) ? true : null;
}

const KINDS: { mode: RunMode; label: string; hint: string }[] = [
  { mode: 'html', label: '웹 페이지', hint: 'HTML 페이지 — 한 파일 또는 여러 페이지 사이트, 브라우저로 열어 JS 오류·가로 넘침 확인' },
  { mode: 'viz', label: '시각화', hint: '수학 시각화 HTML — window.__viz 노출까지 확인' },
  { mode: 'spa', label: 'SPA', hint: 'React·Vue.js·Next.js 앱 — 빌드해서 브라우저로 열어 확인' },
  { mode: 'java', label: 'Java', hint: '단일 .java 파일 — javac 컴파일 후 실행해 확인' },
];

// "자바스크립트"·"JavaScript" 는 Java 가 아님 → 먼저 지운 뒤 Java 단서를 찾음
const JS_RE = /java\s*script|자바\s*스크립트|\bjs\b|node\.?js|타입\s*스크립트|typescript/gi;
const JAVA_RE = /\bjava\b|자바|\.java\b|public\s+static\s+void\s+main|system\.out|\bjdk\b|javac|\bjunit\b|콘솔\s*프로그램/i;
const WEB_RE = /html|css|웹\s*페이지|웹페이지|홈페이지|브라우저|화면|버튼|클릭|캔버스|canvas|애니메이션|자바\s*스크립트|javascript|페이지/i;

/** 지시에서 읽히는 종류: 'java' | 'web' | null(단서 없음·둘 다) */
export function detectKind(task: string): 'java' | 'web' | null {
  const java = JAVA_RE.test(task.replace(JS_RE, ' '));
  const web = WEB_RE.test(task);
  if (java && !web) return 'java';
  if (web && !java) return 'web';
  // 둘 다 있으면 "자바 웹 페이지"처럼 애매 — 명시적인 Java 단서(main·System.out·.java)가 있을 때만 java
  if (java && web && /public\s+static\s+void\s+main|system\.out|\.java\b|javac/i.test(task)) return 'java';
  return null;
}

/** 지시에 프레임워크 이름이 있으면 그 SPA (12-26) — "뷰"만으로는 view 와 헷갈려 vue·뷰js 만 */
export function detectSpa(task: string): SpaFramework | null {
  if (/next\s*\.?\s*js|넥스트\s*(js|제이에스)?/i.test(task)) return 'next';
  if (/\bvue\b|vue\s*\.?\s*js|뷰\s*\.?\s*js|뷰\s*제이에스/i.test(task)) return 'vue';
  if (/react|리액트/i.test(task)) return 'react';
  return null;
}

export function KindSeg({ mode, onChange, fw, onFw, multi, onMulti, name = 'mode' }: {
  mode: RunMode; onChange: (m: RunMode) => void; fw: SpaFramework; onFw: (f: SpaFramework) => void;
  multi: boolean; onMulti: (on: boolean) => void; name?: string;
}) {
  const t = useT();
  return (
    <div className="kind-row">
      <span className="muted small">{t('만들 것')}</span>
      <div className="seg kind-seg" role="radiogroup" aria-label={t('만들 것')}>
        {KINDS.map((k) => (
          <button key={k.mode} type="button" role="radio" aria-checked={mode === k.mode} className={mode === k.mode ? 'on' : ''} title={t(k.hint)} onClick={() => onChange(k.mode)}>
            {t(k.label)}
          </button>
        ))}
      </div>
      {mode === 'spa' && (
        <div className="seg kind-seg kind-fw" role="radiogroup" aria-label={t('프레임워크')}>
          {SPA_FRAMEWORKS.map((f) => (
            <button key={f} type="button" role="radio" aria-checked={fw === f} className={fw === f ? 'on' : ''} onClick={() => onFw(f)}>{SPA_LABEL[f]}</button>
          ))}
        </div>
      )}
      {mode === 'html' && (
        <div className="seg kind-seg kind-fw" role="radiogroup" aria-label={t('페이지 수')}>
          <button type="button" role="radio" aria-checked={!multi} className={!multi ? 'on' : ''} title={t('HTML 한 파일 (index.html)')} onClick={() => onMulti(false)}>{t('한 페이지')}</button>
          <button type="button" role="radio" aria-checked={multi} className={multi ? 'on' : ''} title={t('index.html + 다른 .html·.css·.js, 페이지끼리 링크로 연결')} onClick={() => onMulti(true)}>{t('여러 페이지')}</button>
        </div>
      )}
      <input type="hidden" name={name} value={mode} />
      <input type="hidden" name="multiPage" value={mode === 'html' && multi ? 'on' : ''} />
      <input type="hidden" name="spaFramework" value={mode === 'spa' ? fw : ''} />
    </div>
  );
}

/** 지시와 고른 종류가 안 맞으면 한 줄 제안. 무시하면 지시 내용 판별이 바뀔 때까지 숨김 */
export function KindHint({ task, mode, fw, onChange, onFw, multi, onMulti }: {
  task: string; mode: RunMode; fw: SpaFramework; onChange: (m: RunMode) => void; onFw: (f: SpaFramework) => void;
  multi: boolean; onMulti: (on: boolean) => void;
}) {
  const t = useT();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const spa = detectSpa(task);
  const kind = detectKind(task);
  const wantMulti = detectMulti(task);
  const cur = mode === 'spa' ? SPA_LABEL[fw] : t(KINDS.find((k) => k.mode === mode)!.label);
  let key = '', msg = '', btn = '', act: () => void = () => {};
  if (spa && (mode !== 'spa' || fw !== spa)) {
    key = `spa-${spa}:${mode}:${fw}`;
    msg = t('{fw} 앱 요청 같습니다. 지금은 "{cur}"로 만듭니다.', { fw: SPA_LABEL[spa], cur });
    btn = t('{fw}로 바꾸기', { fw: SPA_LABEL[spa] });
    act = () => { onChange('spa'); onFw(spa); };
  } else if (!spa && kind === 'java' && mode !== 'java') {
    key = `java:${mode}`;
    msg = t('Java 프로그램 요청 같습니다. 지금은 "{cur}"로 만듭니다.', { cur });
    btn = t('Java로 바꾸기');
    act = () => onChange('java');
  } else if (!spa && kind === 'web' && mode === 'java') {
    key = `html:${mode}`;
    msg = t('웹 페이지 요청 같습니다. 지금은 "Java"(콘솔 프로그램)로 만듭니다.');
    btn = t('웹 페이지로 바꾸기');
    act = () => onChange('html');
  } else if (!spa && mode === 'html' && wantMulti !== null && wantMulti !== multi) {
    // 한 페이지·여러 페이지 (12-26)
    key = `multi-${wantMulti}`;
    msg = wantMulti ? t('여러 페이지 사이트 요청 같습니다. 지금은 "한 페이지"로 만듭니다.') : t('한 페이지 요청 같습니다. 지금은 "여러 페이지"로 만듭니다.');
    btn = wantMulti ? t('여러 페이지로 바꾸기') : t('한 페이지로 바꾸기');
    act = () => onMulti(wantMulti);
  }
  if (!key || dismissed === key) return null;
  return (
    <div className="notice kind-hint small">
      <span>{msg}</span>
      <span className="grow" />
      <button type="button" className="btn sm" onClick={act}>{btn}</button>
      <button type="button" className="btn ghost sm" onClick={() => setDismissed(key)}>{t('그대로')}</button>
    </div>
  );
}
