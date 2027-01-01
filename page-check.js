// page-check.js — 결과 페이지 점검 (2026-12-25, 디자인 참고 수정 3단계)
// 사용: node page-check.js <결과.html> [--before <수정 전.html>] [--design <design.txt>]
// 출력 마지막 줄: "PAGE_CHECK_RESULT {json}" — 검증 통과/실패와는 별개인 "경고"용 정보. 종료 코드는 점검 자체가 돌았으면 0.
//  · 기능 누락 의심(--before): 버튼·입력·링크·제목·그림(canvas/svg/img) 수, id, 스크립트 함수 이름을 수정 전후로 비교해 줄어든 것
//  · 디자인 반영도(--design): 참고 디자인 값(색 #RRGGBB·모서리·글꼴·본문 크기)이 결과 페이지의 계산된 스타일에 실제로 쓰였는지
// 로컬 파일만 열고 네트워크 요청은 전부 막는다(모델이 만든 페이지가 밖으로 나가지 않게).
'use strict';
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { collectInPage } = require('./design-url.js');

function out(o) { console.log('PAGE_CHECK_RESULT ' + JSON.stringify(o)); }

const a = process.argv.slice(2);
const val = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const FILE = a.find((x, i) => !x.startsWith('--') && !['--before', '--design', '--plan'].includes(a[i - 1]));
const BEFORE = val('--before');
const DESIGN = val('--design');
const PLAN = val('--plan'); // 12-27 D5: 명세(디자인·내용 절)의 세부가 결과에 있는지

/** 페이지 구조 — 기능 누락 비교용 */
function structureInPage() {
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
  const count = (sel) => Array.from(document.querySelectorAll(sel)).filter(vis).length;
  const fns = new Set();
  for (const s of document.querySelectorAll('script:not([src])')) {
    const src = s.textContent || '';
    for (const m of src.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)) fns.add(m[1]);
    for (const m of src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g)) fns.add(m[1]);
  }
  const handlers = new Set();
  for (const el of document.querySelectorAll('*')) for (const at of el.getAttributeNames()) if (/^on[a-z]+$/.test(at)) handlers.add(`${at}:${(el.getAttribute(at) || '').replace(/\(.*$/s, '').trim().slice(0, 40)}`);
  return {
    counts: {
      button: count('button, [role=button], input[type=button], input[type=submit]'),
      input: count('input:not([type=button]):not([type=submit]):not([type=hidden]), select, textarea'),
      link: count('a[href]'),
      heading: count('h1, h2, h3'),
      graphic: count('canvas, svg, img, video'),
    },
    ids: Array.from(document.querySelectorAll('[id]')).map((e) => e.id).filter(Boolean).slice(0, 300),
    functions: [...fns].slice(0, 300),
    handlers: [...handlers].slice(0, 300),
    textLen: (document.body?.innerText || '').trim().length,
  };
}

async function open(browser, file) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: false, serviceWorkers: 'block' });
  await ctx.route('**/*', (r) => (r.request().url().startsWith('file:') || r.request().url().startsWith('data:') ? r.continue() : r.abort('blockedbyclient')));
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  await page.goto('file://' + path.resolve(file), { waitUntil: 'load', timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(600);
  return { ctx, page };
}

// ---------- 12-27 D5: 명세 세부 ----------
/** 명세의 '## 디자인'(·'## 내용'·'## 화면 구성') 절에 적힌 모양 단서 → 결과의 계산된 스타일에 있는지 (경고용) */
function planScore(plan, d) {
  const sec = (name) => { const m = plan.match(new RegExp('^#+\\s*' + name + '[^\\n]*\\n([\\s\\S]*?)(?=^#+\\s|(?![\\s\\S]))', 'm')); return m ? m[1] : ''; };
  const text = [sec('디자인'), sec('내용'), sec('화면 구성')].join('\n');
  if (!text.trim() || !d.fx) return null;
  const f = d.fx, items = [];
  const add = (label, ref, got, ok) => items.push({ label, ref, got, ok });
  if (/(얇은|가는|구분)\s*선|밑줄|구분선/.test(text)) add('구분선(얇은 선)', '있음', f.lines ? `${f.lines}곳` : '없음', f.lines > 0);
  if (/(오른쪽|우측)/.test(text) && /(가격|값|금액|숫자|점수)/.test(text)) add('항목 줄(값 오른쪽)', '있음', f.rows ? `${f.rows}줄` : '없음', f.rows >= 2);
  if (/(가운데|중앙)\s*(정렬|배치)?/.test(text)) add('가운데 정렬', '제목·본문 가운데', f.centerH1 ? '제목 가운데' : d.layout.maxWidth ? `본문 ${d.layout.maxWidth}px 가운데` : '아님', f.centerH1 || !!d.layout.maxWidth);
  if (/대문자/.test(text) && !/대문자[^,·\n]*?(아님|아니|없음|보통)/.test(text)) add('제목 대문자', '대문자', f.upper ? '대문자' : '보통', f.upper > 0);
  const ls = text.match(/자간\s*(\d+(?:\.\d+)?)\s*px/);
  if (ls && +ls[1] >= 1) add('제목 자간', `${ls[1]}px`, f.spacing ? `${f.spacing}px` : '0px', !!f.spacing && Math.abs(f.spacing - +ls[1]) <= Math.max(1, +ls[1] * 0.5));
  if (/반투명|유리|흐림|blur/i.test(text)) add('반투명 면', /흐림|blur/i.test(text) ? '반투명+흐림' : '반투명', f.blur ? '반투명+흐림' : f.glass ? '반투명' : '없음', /흐림|blur/i.test(text) ? f.blur > 0 : f.blur + f.glass > 0);
  if (/글자\s*그림자|text-shadow/i.test(text)) add('글자 그림자', '있음', f.tshadow ? '있음' : '없음', f.tshadow > 0);
  if (/그라데이션|gradient/i.test(text)) add('그라데이션 배경', '있음', f.gradient ? '있음' : f.photo ? '사진' : '없음', f.gradient > 0 || f.photo > 0);
  if (/(배경|background)[^\n]{0,30}(사진|assets\/)/.test(text)) add('사진 배경', '있음', f.photo ? '있음' : '없음', f.photo > 0);
  const n = text.match(/분류[^\d\n]{0,8}(\d+)\s*개/);
  if (n) add('분류 개수', `${n[1]}개`, `${f.headings}개`, Math.abs(f.headings - +n[1]) <= 1);
  if (!items.length) return null;
  return { matched: items.filter((x) => x.ok).length, total: items.length, items };
}

// ---------- 디자인 반영도 ----------
const dist = (x, y) => { const p = parseInt(x.slice(1), 16), q = parseInt(y.slice(1), 16); return Math.abs(((p >> 16) & 255) - ((q >> 16) & 255)) + Math.abs(((p >> 8) & 255) - ((q >> 8) & 255)) + Math.abs((p & 255) - (q & 255)); };

function designScore(text, d) {
  const used = new Set([...d.bg.map((x) => x[0]), ...d.text.map((x) => x[0]), ...d.accent.map((x) => x[0]).filter(Boolean),
    ...(d.border[0] ? [d.border[0][0].split('|')[0]] : [])].filter((c) => /^#[0-9a-f]{6}$/.test(c)));
  const items = [];
  for (const line of text.split('\n')) {
    const label = line.split(':')[0].trim();
    if (!label || /^(레이아웃|구성 ?요소 모양|분위기)/.test(label)) continue;
    const hex = line.match(/#[0-9a-f]{6}\b/i);
    if (hex && /색|테두리/.test(label)) {
      const ref = hex[0].toLowerCase();
      let best = null;
      for (const c of used) if (best === null || dist(c, ref) < dist(best, ref)) best = c;
      items.push({ label, ref, got: best, ok: best !== null && dist(best, ref) <= 30 });
    } else if (/^모서리/.test(label)) {
      const n = line.match(/(\d+)\s*px/);
      if (!n) continue;
      const ref = +n[1], got = d.radius[0] ? +d.radius[0][0] : 0;
      items.push({ label, ref: `${ref}px`, got: `${got}px`, ok: Math.abs(got - ref) <= 2 });
    } else if (/^글꼴/.test(label)) {
      const want = /고정폭|monospace/.test(line) ? 'mono' : /명조|serif\)/.test(line) && !/sans/.test(line) ? 'serif' : /고딕|sans/.test(line) ? 'sans' : null;
      if (!want) continue;
      const fam = (d.font[0] || [''])[0];
      const got = /mono|courier|consol|menlo|code/i.test(fam) ? 'mono' : (/serif/i.test(fam) && !/sans/i.test(fam)) || /myeongjo|batang|times|georgia|garamond/i.test(fam) ? 'serif' : 'sans';
      items.push({ label, ref: want, got: `${got} (${fam || '?'})`, ok: got === want });
    } else if (/^배경 종류/.test(label) && d.fx) {
      // 12-27 D3: 사진·그라데이션 배경 — 결과에 넓은 배경 이미지·그라데이션이 있는지
      const want = /사진/.test(line) ? 'photo' : /그라데이션/.test(line) ? 'gradient' : null;
      if (!want) continue;
      const got = d.fx.photo ? 'photo' : d.fx.gradient ? 'gradient' : 'solid';
      items.push({ label: '배경 종류', ref: want === 'photo' ? '사진' : '그라데이션', got: got === 'photo' ? '사진' : got === 'gradient' ? '그라데이션' : '단색', ok: got === want || (want === 'photo' && got === 'gradient') });
    } else if (/^효과/.test(label) && d.fx) {
      if (/반투명/.test(line)) items.push({ label: '효과·반투명 면', ref: /흐림/.test(line) ? '반투명+흐림' : '반투명', got: d.fx.blur ? '반투명+흐림' : d.fx.glass ? '반투명' : '없음', ok: /흐림/.test(line) ? d.fx.blur > 0 : d.fx.blur + d.fx.glass > 0 });
      if (/글자 그림자/.test(line)) items.push({ label: '효과·글자 그림자', ref: '있음', got: d.fx.tshadow > 0 ? '있음' : '없음', ok: d.fx.tshadow > 0 });
    } else if (/^글자 모양/.test(label) && d.fx) {
      const n = line.match(/자간\s*(\d+(?:\.\d+)?)\s*px/);
      if (n && +n[1] >= 1) items.push({ label: '제목 자간', ref: `${n[1]}px`, got: d.fx.spacing ? `${d.fx.spacing}px` : '0px', ok: !!d.fx.spacing && Math.abs(d.fx.spacing - +n[1]) <= Math.max(1, +n[1] * 0.5) });
      if (/대문자/.test(line) && !/대문자[^,·]*?(아님|아니|없음|보통|x\b|no\b)/i.test(line)) items.push({ label: '제목 대문자', ref: '대문자', got: d.fx.upper ? '대문자' : '보통', ok: d.fx.upper > 0 });
    } else if (/^내용 구조/.test(label) && d.fx) {
      const n = line.match(/분류[^\d]{0,6}(\d+)\s*개/);
      if (n) items.push({ label: '분류 개수', ref: `${n[1]}개`, got: `${d.fx.headings}개`, ok: Math.abs(d.fx.headings - +n[1]) <= 1 });
      if (/오른쪽/.test(line)) items.push({ label: '항목 줄(양 끝 정렬)', ref: '있음', got: d.fx.rows >= 2 ? `${d.fx.rows}줄` : '없음', ok: d.fx.rows >= 2 });
    } else if (/^글자 크기/.test(label)) {
      const n = line.match(/본문\s*(\d+)\s*px/);
      if (!n || !d.sizes.body) continue;
      items.push({ label: '본문 크기', ref: `${n[1]}px`, got: `${d.sizes.body}px`, ok: Math.abs(d.sizes.body - +n[1]) <= 1 });
    }
  }
  // 핵심(배경·글자·강조색·모서리·글꼴·본문 크기)과 나머지(면·보조색·테두리 — 결과 페이지에 그런 요소가 없으면 못 맞춤)를 나눠 셈
  for (const x of items) x.core = /^(배경색|글자색|강조색|모서리|글꼴|본문 크기)/.test(x.label);
  const core = items.filter((x) => x.core);
  return { matched: items.filter((x) => x.ok).length, total: items.length, coreMatched: core.filter((x) => x.ok).length, coreTotal: core.length, items };
}

function lostOf(before, after) {
  const lost = [];
  const NAMES = { button: '버튼', input: '입력', link: '링크', heading: '제목', graphic: '그림' };
  for (const k of Object.keys(before.counts)) if (after.counts[k] < before.counts[k]) lost.push({ kind: 'count', key: k, label: NAMES[k], before: before.counts[k], after: after.counts[k] });
  const gone = (b, x) => b.filter((v) => !x.includes(v));
  const ids = gone(before.ids, after.ids);
  if (ids.length) lost.push({ kind: 'id', label: 'id', items: ids.slice(0, 10), n: ids.length });
  const fns = gone(before.functions, after.functions);
  if (fns.length) lost.push({ kind: 'function', label: '함수', items: fns.slice(0, 10), n: fns.length });
  if (before.textLen > 40 && after.textLen < before.textLen * 0.5) lost.push({ kind: 'text', label: '글자 양', before: before.textLen, after: after.textLen });
  return lost;
}

(async () => {
  if (!FILE || !fs.existsSync(FILE)) { out({ ok: false, error: `파일 없음: ${FILE}` }); return; }
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
  try {
    const res = { ok: true };
    const A = await open(browser, FILE);
    const after = await A.page.evaluate(structureInPage);
    res.after = after.counts;
    if ((DESIGN && fs.existsSync(DESIGN)) || (PLAN && fs.existsSync(PLAN))) {
      const d = await A.page.evaluate(collectInPage);
      if (DESIGN && fs.existsSync(DESIGN)) res.design = designScore(fs.readFileSync(DESIGN, 'utf8'), d);
      if (PLAN && fs.existsSync(PLAN)) res.plan = planScore(fs.readFileSync(PLAN, 'utf8'), d);
    }
    await A.ctx.close();
    if (BEFORE && fs.existsSync(BEFORE)) {
      const B = await open(browser, BEFORE);
      const before = await B.page.evaluate(structureInPage);
      await B.ctx.close();
      res.before = before.counts;
      res.lost = lostOf(before, after);
    }
    out(res);
  } catch (e) {
    out({ ok: false, error: String(e && e.message || e).split('\n')[0] });
  } finally {
    await browser.close().catch(() => {});
  }
})();
