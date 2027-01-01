// design-url.js — 사이트 주소에서 디자인 값 추출 (2026-12-25, 디자인 참고 수정 2단계)
// 사용: node design-url.js <url> --out <dir> [--ports 80,443,8443] [--deny host1,host2] [--timeout 20]
// 출력 마지막 줄: "DESIGN_URL_RESULT {json}" — 성공이면 {ok:true, finalUrl, ip, tokens, text, shots, stats},
//                  실패면 {ok:false, code, error}. 종료 코드도 0/1.
//
// 🚨 서버가 남의 주소를 대신 여는 기능이라 SSRF·DNS 리바인딩을 막는 것이 먼저다.
//  1) URL 검사: http/https 만, 아이디·비밀번호 든 주소 거부, 포트는 허용 목록(--ports)만, 거부 호스트(--deny·localhost·*.local 등)
//  2) 호스트 DNS 해석 결과를 **전부** 검사 — 사설·루프백·링크로컬·CGNAT·멀티캐스트·문서용·예약·IPv4 매핑/6to4/Teredo/NAT64 IPv6 거부.
//     IPv6 은 전역 유니캐스트(2000::/3)만 허용.
//  3) DNS 고정: 브라우저는 스스로 이름을 못 풀게 한다(--host-resolver-rules "MAP * ~NOTFOUND"). 모든 요청을 page.route 로 받아
//     이 스크립트가 직접 가져오는데, 2)에서 검사한 IP 로만 접속한다(http.request 의 lookup 고정 → 검사와 접속 사이에 이름이 바뀌어도 소용없음).
//     리다이렉트: 페이지 이동은 막고 새 주소로 다시 연다(그 요청도 1)·2) 검사), 하위 요청(CSS·글꼴·이미지)은 이 스크립트가 한 단계씩
//     1)·2) 검사하며 최대 5번 따라간다. (12-25 확인: route 로 3xx 를 돌려주면 Chromium 이 다음 요청을 route 없이 직접 내보냄 →
//     위 DNS 차단에 걸려 실패. 차단은 되지만 정상 사이트도 열리지 않으므로 리다이렉트를 브라우저에 넘기지 않는다.)
//  4) 격리: 쿠키·저장소 없는 새 컨텍스트, 다운로드·팝업·권한·서비스 워커·웹소켓 차단, GET/HEAD 만, 응답 쿠키 버림,
//     전체 시간(기본 20초)·요청 200개·응답 합계 20MB·응답 하나 8MB 제한.
//  5) 12-27 이미지 주소: 주소가 이미지 자체(응답 Content-Type image/*)이거나 화면이 거의 이미지 한 장뿐인 페이지면,
//     계산된 스타일(= 브라우저 이미지 보기 화면의 검은 바탕)을 재지 않고 그 이미지를 저장해 {kind:'image'} 로 돌려준다 —
//     웹(design-jobs.ts)이 이미지 탭과 같은 비전 모델 추출로 넘김. 픽셀 주요 색(palette)도 여기서 잼(이미지 탭과 같은 방식).
//     (계기: 구글 이미지 썸네일 주소를 넣었더니 #0e0e0e 82% '어두운 문서형'이 뽑혀 바닷가 메뉴판이 검게 나옴)
'use strict';
const { chromium } = require('playwright');
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const LIMIT = { requests: 200, totalBytes: 20 * 1024 * 1024, oneBytes: 8 * 1024 * 1024, perRequestMs: 10000 };

function out(o) { console.log('DESIGN_URL_RESULT ' + JSON.stringify(o)); }
function fail(code, error) { out({ ok: false, code, error }); process.exit(1); }

// ---------- 1) 2) 주소 검사 ----------
const BLOCK4 = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCK4.addSubnet(a, p, 'ipv4');
const GLOBAL6 = new net.BlockList(); GLOBAL6.addSubnet('2000::', 3, 'ipv6');
const BLOCK6 = new net.BlockList();
for (const [a, p] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['2001:10::', 28], ['2001:20::', 28]]) BLOCK6.addSubnet(a, p, 'ipv6');

/** 접속해도 되는 공인 IP 인지 — 안 되면 이유 문자열 */
function ipProblem(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return BLOCK4.check(ip, 'ipv4') ? `내부·예약 주소(${ip})` : null;
  if (fam === 6) {
    const low = ip.toLowerCase();
    const m = low.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4 매핑
    if (m) return `IPv4 매핑 주소(${ip})`;
    if (!GLOBAL6.check(low, 'ipv6')) return `내부·예약 IPv6 주소(${ip})`;
    if (BLOCK6.check(low, 'ipv6')) return `터널·문서용 IPv6 주소(${ip})`;
    return null;
  }
  return `IP 형식이 아님(${ip})`;
}

// NCH 자기 주소(VIZ_PUBLIC_HOSTS·요청 Host)와 VIZ_DENY_HOSTS 는 웹(app/api/design/from-url)이 --deny 로 넘긴다
const ALWAYS_DENY = ['localhost', 'localhost.localdomain', 'metadata.google.internal'];
const DENY_SUFFIX = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp'];

function parseArgs() {
  const a = process.argv.slice(2);
  const val = (k, d) => { const i = a.indexOf(k); return i >= 0 && a[i + 1] !== undefined ? a[i + 1] : d; };
  const flags = new Set(['--out', '--ports', '--deny', '--timeout']);
  const url = a.find((x, i) => !x.startsWith('--') && !flags.has(a[i - 1]));
  const ports = String(val('--ports', '80,443')).split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n >= 1 && n <= 65535);
  const deny = String(val('--deny', '')).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const t = Number(val('--timeout', 20));
  return { url, out: val('--out', null), ports: new Set(ports), deny: new Set([...ALWAYS_DENY, ...deny]), timeoutMs: (Number.isFinite(t) ? Math.max(5, Math.min(t, 60)) : 20) * 1000 };
}
const ARGS = parseArgs();

/** URL 자체 검사 — 통과하면 URL 객체, 아니면 이유 문자열 */
function urlProblem(raw) {
  let u;
  try { u = new URL(raw); } catch { return '주소 형식이 올바르지 않습니다.'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return `http·https 주소만 됩니다(${u.protocol}).`;
  if (u.username || u.password) return '아이디·비밀번호가 든 주소는 쓸 수 없습니다.';
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
  if (!ARGS.ports.has(port)) return `허용되지 않은 포트입니다(${port}). 허용: ${[...ARGS.ports].join('·')}`;
  const host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host) return '호스트가 없습니다.';
  if (ARGS.deny.has(host) || DENY_SUFFIX.some((s) => host.endsWith(s))) return `이 주소는 참고할 수 없습니다(${host}).`;
  if (!net.isIP(host) && !host.includes('.')) return `점(.)이 없는 이름은 쓸 수 없습니다(${host}).`;
  return { u, host, port };
}

const resolved = new Map(); // host → {ip, family} | {error}
/** 이름을 풀어 결과 전부를 검사 — 하나라도 내부 주소면 거부 (DNS 응답에 공인·사설을 섞는 우회 방지) */
async function resolveChecked(host) {
  if (resolved.has(host)) return resolved.get(host);
  let r;
  try {
    const list = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.promises.lookup(host, { all: true, verbatim: true });
    if (!list.length) r = { error: `주소를 찾을 수 없습니다(${host}).` };
    else {
      const bad = list.map((x) => ipProblem(x.address)).find(Boolean);
      r = bad ? { error: `${host} → ${bad}: 내부망 주소는 참고할 수 없습니다.` } : { ip: list[0].address, family: list[0].family, all: list.map((x) => x.address) };
    }
  } catch (e) {
    r = { error: `주소를 찾을 수 없습니다(${host}: ${e.code || e.message}).` };
  }
  resolved.set(host, r);
  return r;
}

// ---------- 3) 검사한 IP 로만 가져오기 ----------
let reqCount = 0, totalBytes = 0, blocked = [];
let mainFrame = null, navRedirect = null;
let mainDoc = null; // 12-27: 마지막으로 받은 주 문서 응답 {type, body} — 이미지 주소 판별용
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length', 'set-cookie', 'set-cookie2', 'alt-svc', 'strict-transport-security', 'public-key-pins', 'report-to', 'nel']);

function pinnedFetch(u, ip, family, method, headers) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const h = {};
    for (const [k, v] of Object.entries(headers)) {
      const lk = k.toLowerCase();
      if (lk === 'cookie' || lk === 'authorization' || lk === 'proxy-authorization' || lk.startsWith(':')) continue;
      h[k] = v;
    }
    h['accept-encoding'] = 'gzip, deflate, br';
    const req = mod.request({
      method, protocol: u.protocol, hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || undefined,
      path: u.pathname + u.search, headers: h, timeout: LIMIT.perRequestMs, agent: false,
      servername: net.isIP(u.hostname.replace(/^\[|\]$/g, '')) ? undefined : u.hostname,
      // 🚨 검사한 IP 로 고정 — 여기서 이름을 다시 풀지 않음
      lookup: (_name, opts, cb) => (opts && opts.all ? cb(null, [{ address: ip, family }]) : cb(null, ip, family)),
    }, (res) => {
      const chunks = []; let n = 0;
      res.on('data', (c) => {
        n += c.length; totalBytes += c.length;
        if (n > LIMIT.oneBytes || totalBytes > LIMIT.totalBytes) { req.destroy(new Error('응답이 너무 큽니다')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        let body = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        try {
          if (enc === 'gzip' || enc === 'x-gzip') body = zlib.gunzipSync(body, { maxOutputLength: LIMIT.oneBytes });
          else if (enc === 'deflate') body = zlib.inflateSync(body, { maxOutputLength: LIMIT.oneBytes });
          else if (enc === 'br') body = zlib.brotliDecompressSync(body, { maxOutputLength: LIMIT.oneBytes });
        } catch (e) { reject(new Error('압축 풀기 실패: ' + e.message)); return; }
        const outH = {};
        for (const [k, v] of Object.entries(res.headers)) if (!HOP_HEADERS.has(k)) outH[k] = Array.isArray(v) ? v.join(', ') : String(v);
        resolve({ status: res.statusCode || 502, headers: outH, body });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('응답 시간 초과')));
    req.on('error', reject);
    req.end();
  });
}

async function handleRoute(route) {
  const r = route.request();
  const raw = r.url();
  if (raw.startsWith('data:') || raw.startsWith('blob:')) return route.continue();
  const deny = (why) => { if (blocked.length < 30) blocked.push(`${raw.slice(0, 120)} — ${why}`); return route.abort('blockedbyclient'); };
  if (++reqCount > LIMIT.requests) return deny('요청 수 제한');
  if (totalBytes > LIMIT.totalBytes) return deny('응답 합계 제한');
  const method = r.method();
  if (method !== 'GET' && method !== 'HEAD') return deny(`${method} 요청 차단`);
  const chk = urlProblem(raw);
  if (typeof chk === 'string') return deny(chk);
  const res = await resolveChecked(chk.host);
  if (res.error) return deny(res.error);
  try {
    let u = chk.u, ip = res.ip, family = res.family;
    for (let hop = 0; ; hop++) {
      const f = await pinnedFetch(u, ip, family, method, r.headers());
      if (!REDIRECT.has(f.status) || !f.headers.location) {
        if (mainFrame && r.isNavigationRequest() && r.frame() === mainFrame) mainDoc = { type: String(f.headers['content-type'] || '').split(';')[0].trim().toLowerCase(), body: f.body };
        return route.fulfill({ status: f.status, headers: f.headers, body: f.body });
      }
      const next = new URL(f.headers.location, u).href;
      if (mainFrame && r.isNavigationRequest() && r.frame() === mainFrame) {
        navRedirect = next; // 빈 페이지를 돌려주고, 본문에서 이 주소로 다시 goto (그때 다시 검사). abort 하면 오류 페이지가 다음 이동을 끊음
        return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
      }
      if (hop >= 4) return deny('리다이렉트가 너무 많음');
      const c2 = urlProblem(next);
      if (typeof c2 === 'string') return deny(`리다이렉트 → ${c2}`);
      const r2 = await resolveChecked(c2.host);
      if (r2.error) return deny(`리다이렉트 → ${r2.error}`);
      if (++reqCount > LIMIT.requests) return deny('요청 수 제한');
      u = c2.u; ip = r2.ip; family = r2.family;
    }
  } catch (e) {
    return deny(e.message);
  }
}

// ---------- 디자인 값 수집 (페이지 안에서 실행) ----------
function collectInPage() {
  const toHex = (c) => {
    const m = c && c.match(/rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[, /]+([\d.]+%?))?\)/);
    if (!m) return null;
    let a = m[4] === undefined ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    if (a < 0.5) return null;
    return '#' + [m[1], m[2], m[3]].map((x) => Math.round(+x).toString(16).padStart(2, '0')).join('');
  };
  const W = innerWidth, H = innerHeight;
  const bump = (map, k, w) => { if (k) map[k] = (map[k] || 0) + w; };
  const visible = (el, cs) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.1; };
  // 12-27 D3: 배경색이 투명이고 그라데이션이면 그 첫 색을 배경으로 (body 에 linear-gradient 만 준 페이지가 #ffffff 로 잡히던 것)
  const bgOf = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = getComputedStyle(e); const h = toHex(c.backgroundColor); if (h) return h; const g = /gradient/.test(c.backgroundImage) && c.backgroundImage.match(/rgba?\([^)]*\)/); if (g) { const gh = toHex(g[0]); if (gh) return gh; } } return '#ffffff'; };

  // 배경: 화면을 격자로 찍어 그 점에 실제 칠해진 배경색(넓이 비율)
  const bg = {};
  const GX = 32, GY = 24;
  for (let i = 0; i < GX; i++) for (let j = 0; j < GY; j++) {
    const el = document.elementFromPoint((i + 0.5) * W / GX, (j + 0.5) * H / GY);
    if (el) bump(bg, bgOf(el), 1);
  }
  const els = Array.from(document.querySelectorAll('body *')).slice(0, 4000);
  const text = {}, textOn = {}, accent = {}, fontFam = {}, radius = {}, shadow = {}, border = {}, pad = {}, gap = {}, weight = {};
  const sizes = { h1: {}, h2: {}, h3: {}, body: {} };
  let header = false, nav = false, sidebar = null, grid = 0, maxW = {};
  // 12-27 D3: 효과·글자 모양·내용 구조 — 반투명 유리 카드·사진 배경·자간 넓은 대문자 제목 같은 것이 색·크기만으로는 안 전해짐
  const fx = { blur: 0, glass: 0, tshadow: 0, gradient: 0, photo: 0, upper: 0, headings: 0, rows: 0, lines: 0, centerH1: false };
  const spacing = {};
  for (const root of [document.documentElement, document.body]) {   // 화면 전체 배경(body·html)은 아래 반복에 안 들어감
    const bi = root ? getComputedStyle(root).backgroundImage || '' : '';
    if (/url\(/.test(bi)) fx.photo++; else if (/gradient/.test(bi)) fx.gradient++;
  }
  for (const el of els) {
    const cs = getComputedStyle(el);
    if (!visible(el, cs)) continue;
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    // 글자: 직접 가진 글자 길이로 가중
    let own = 0;
    for (const n of el.childNodes) if (n.nodeType === 3) own += n.textContent.trim().length;
    if (own > 0) {
      const c = toHex(cs.color);
      // 첫 화면 안의 글자를 3배로 — 캡처·첫인상과 맞추려고. 글자가 놓인 배경색도 같이 기록(배경색 위의 글자색 고르기용)
      const w = r.top < H ? own * 3 : own;
      bump(text, c, w);
      if (c) bump(textOn, `${c}|${bgOf(el)}`, w);
      // 버튼·입력은 브라우저 기본 글꼴·크기(13.33px 등)를 따로 쓰므로 글꼴·크기 집계에서 뺌
      if (!/^(button|input|select|textarea|option)$/.test(tag)) {
        bump(fontFam, cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), own);
        const fs = Math.round(parseFloat(cs.fontSize));
        const k = /^h1$/.test(tag) ? 'h1' : /^h2$/.test(tag) ? 'h2' : /^h[3-4]$/.test(tag) ? 'h3' : 'body';
        bump(sizes[k], fs, own);
      }
      if (/^h[1-3]$/.test(tag)) bump(weight, cs.fontWeight, own);
      if (/^h[1-3]$/.test(tag) || parseFloat(cs.fontSize) >= 20) {
        const ls = parseFloat(cs.letterSpacing);
        if (ls > 0.5) bump(spacing, Math.round(ls), own);
        if (cs.textTransform === 'uppercase' || (/[A-Z]{3}/.test(el.textContent) && el.textContent.trim() === el.textContent.trim().toUpperCase() && /[A-Z]/.test(el.textContent))) fx.upper++;
      }
      if (cs.textShadow && cs.textShadow !== 'none') fx.tshadow += own;
    }
    if (/^h[2-4]$/.test(tag) && own > 0) fx.headings++;
    // 12-27 D5: 구분선(얇은 선)·가운데 정렬 제목 — 명세의 '분류 제목 아래 얇은 선'·'가운데 정렬'이 결과에 있는지
    if (tag === 'hr' || ((parseFloat(cs.borderBottomWidth) >= 1 && cs.borderBottomStyle !== 'none') || (parseFloat(cs.borderTopWidth) >= 1 && cs.borderTopStyle !== 'none' && r.height < 120)) && r.width > 80 && r.height < 400) fx.lines++;
    if (tag === 'h1' && own > 0 && (cs.textAlign === 'center' || (r.width < W * 0.8 && Math.abs((r.left + r.right) / 2 - W / 2) < 24))) fx.centerH1 = true;
    // 항목 줄: 자식이 2개 이상이고 양 끝으로 벌린 줄(이름 왼쪽·가격 오른쪽 같은 것)
    if (cs.display === 'flex' && /space-between/.test(cs.justifyContent) && el.children.length >= 2 && r.height < 80) fx.rows++;
    const bf = cs.backdropFilter || cs.webkitBackdropFilter || '';
    if (bf && bf !== 'none' && /blur/.test(bf) && r.width > 120 && r.height > 80) fx.blur++;
    const bgc = cs.backgroundColor.match(/rgba\([^)]*,\s*([\d.]+)\)/);
    if (bgc && +bgc[1] > 0.05 && +bgc[1] < 0.85 && r.width > 120 && r.height > 80) fx.glass++;
    const bi = cs.backgroundImage || '';
    if (bi !== 'none' && r.width * r.height > W * H * 0.3) { if (/url\(/.test(bi)) fx.photo++; else if (/gradient/.test(bi)) fx.gradient++; }
    // 강조: 버튼·링크
    const isBtn = tag === 'button' || el.getAttribute('role') === 'button' || (tag === 'a' && /btn|button|cta/i.test(el.className + '')) || (tag === 'input' && /submit|button/.test(el.type));
    if (isBtn) { bump(accent, toHex(cs.backgroundColor), 3); }
    if (tag === 'a' && own > 0) bump(accent, toHex(cs.color), 1);
    // 모서리·그림자·테두리 (면이나 테두리가 있는 요소만)
    const hasFace = toHex(cs.backgroundColor) || parseFloat(cs.borderTopWidth) > 0;
    if (hasFace && r.width > 20 && r.height > 14) {
      const rad = Math.round(parseFloat(cs.borderTopLeftRadius));
      if (rad > 0 && rad < 200) bump(radius, rad, 1);
      if (cs.boxShadow && cs.boxShadow !== 'none') bump(shadow, cs.boxShadow.length > 60 ? 'strong' : 'weak', 1);
      if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') bump(border, `${toHex(cs.borderTopColor) || '?'}|${Math.round(parseFloat(cs.borderTopWidth))}`, 1);
    }
    for (const p of [cs.paddingTop, cs.paddingLeft]) { const v = Math.round(parseFloat(p)); if (v >= 4 && v <= 64) bump(pad, v, 1); }
    if (/flex|grid/.test(cs.display)) {
      const g = Math.round(parseFloat(cs.columnGap) || parseFloat(cs.rowGap) || 0);
      if (g >= 4 && g <= 64) bump(gap, g, 1);
      // 카드 격자: 한 줄에 비슷한 폭의 자식이 3개 이상
      const kids = Array.from(el.children).filter((k) => k.getBoundingClientRect().width > 80);
      if (kids.length >= 3) {
        const top = kids[0].getBoundingClientRect().top;
        const row = kids.filter((k) => Math.abs(k.getBoundingClientRect().top - top) < 4).length;
        if (row >= 2 && row <= 6 && row > grid) grid = row;
      }
    }
    if (tag === 'header' || el.getAttribute('role') === 'banner' || ((cs.position === 'fixed' || cs.position === 'sticky') && r.top <= 1 && r.width > W * 0.8 && r.height < 140)) header = true;
    if (tag === 'nav' || el.getAttribute('role') === 'navigation') nav = true;
    if ((tag === 'aside' || tag === 'nav') && r.left <= 2 && r.height > H * 0.6 && r.width < W * 0.35) sidebar = Math.round(r.width);
    // 본문 최대 폭: 가운데 정렬된 큰 상자
    if (r.width > 480 && r.width < W - 40 && Math.abs((r.left + r.right) / 2 - W / 2) < 8 && r.height > 100) bump(maxW, Math.round(r.width), 1);
  }
  const top = (m, n = 1) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n);
  return {
    viewport: [W, H],
    bg: top(bg, 6).map(([c, n]) => [c, Math.round((n / (GX * GY)) * 1000) / 10]),
    text: top(text, 4), textOn: top(textOn, 12), accent: top(accent, 5), font: top(fontFam, 3), weight: top(weight, 1),
    // 본문 = 제목 아닌 글자에서 가장 많은 크기, 작은 글씨 = 그보다 작은 것 중 가장 많은 크기
    sizes: (() => {
      const o = Object.fromEntries(['h1', 'h2', 'h3'].map((k) => [k, top(sizes[k], 1)[0]?.[0] ?? null]));
      const b = top(sizes.body, 8).map(([v]) => +v);
      o.body = b[0] ?? null;
      o.small = b.find((v) => o.body && v < o.body - 0.5) ?? null;
      return o;
    })(),
    radius: top(radius, 2), shadow: top(shadow, 2), border: top(border, 1), pad: top(pad, 3), gap: top(gap, 2),
    layout: { header, nav, sidebar, grid, maxWidth: top(maxW, 1)[0]?.[0] ?? null },
    fx: { ...fx, spacing: top(spacing, 1)[0]?.[0] ?? null },
    title: document.title.slice(0, 80),
  };
}

// ---------- 12-27 이미지 주소: 픽셀 주요 색 (web/components/DesignRefPicker.tsx paletteOf 와 같은 방식) ----------
/** 페이지 안에서 실행 — data: 주소 이미지를 160px 로 줄여 채널당 16단계로 묶고, 가까운 색을 합쳐 넓이 비율 상위 10개(0.5% 이상) */
async function paletteInPage(src) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('이미지를 읽지 못했습니다')); i.src = src; });
  const scale = Math.min(1, 160 / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const buckets = new Map(); let total = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const key = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    const v = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    v.n++; v.r += d[i]; v.g += d[i + 1]; v.b += d[i + 2]; buckets.set(key, v); total++;
  }
  const cols = [...buckets.values()].sort((a, b) => b.n - a.n).map((v) => ({ r: v.r / v.n, g: v.g / v.n, b: v.b / v.n, n: v.n }));
  const merged = [];
  for (const c of cols) { const near = merged.find((m) => Math.abs(m.r - c.r) + Math.abs(m.g - c.g) + Math.abs(m.b - c.b) < 36); if (near) near.n += c.n; else merged.push({ ...c }); }
  const hex = (c) => '#' + [c.r, c.g, c.b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
  return { size: [img.width, img.height], colors: merged.sort((a, b) => b.n - a.n).map((c) => ({ hex: hex(c), pct: Math.round((c.n / Math.max(1, total)) * 1000) / 10 })).filter((c) => c.pct >= 0.5).slice(0, 10) };
}

/** 페이지 안에서 실행 — 화면이 거의 이미지 한 장뿐인지(가장 큰 <img> 가 화면의 45% 이상을 덮고 글자는 200자 미만) */
function singleImageInPage() {
  const W = innerWidth, H = innerHeight;
  let best = null, area = 0;
  for (const im of document.images) {
    const r = im.getBoundingClientRect();
    const vis = Math.max(0, Math.min(r.right, W) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, H) - Math.max(r.top, 0));
    if (vis > area) { area = vis; best = im; }
  }
  const textLen = (document.body?.innerText || '').replace(/\s+/g, '').length;
  if (!best || area / (W * H) < 0.45 || textLen >= 200) return null;
  best.setAttribute('data-nch-main-image', '1');
  return { cover: Math.round((area / (W * H)) * 100), textLen };
}

const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const IMAGE_MAX = 10 * 1024 * 1024; // web/lib/config.ts LIMITS.imageMaxBytes 와 같은 값

// ---------- 값 → 글 (prompts/vision-design.txt 와 같은 형식) ----------
const lum = (hex) => { const n = parseInt(hex.slice(1), 16); const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]; };
const dist = (a, b) => { const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16); return Math.abs(((x >> 16) & 255) - ((y >> 16) & 255)) + Math.abs(((x >> 8) & 255) - ((y >> 8) & 255)) + Math.abs((x & 255) - (y & 255)); };
const chroma = (hex) => { const n = parseInt(hex.slice(1), 16); const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255]; return Math.max(...c) - Math.min(...c); };

/** 12-27 D3: 배경 종류·효과·글자 모양·내용 구조 줄 (prompts/vision-design.txt 와 같은 이름) */
function fxLines(f) {
  if (!f) return [];
  const eff = [];
  if (f.blur || f.glass) eff.push(f.blur ? '반투명 면(뒤 흐림)' : '반투명 면');
  if (f.tshadow > 20) eff.push('글자 그림자');
  const bg = f.photo ? '사진' : f.gradient ? '그라데이션' : '단색';
  const look = [];
  if (f.spacing) look.push(`제목 자간 ${f.spacing}px`);
  if (f.upper) look.push('제목 대문자');
  const struct = [];
  if (f.headings >= 2) struct.push(`소제목(분류) ${f.headings}개`);
  if (f.rows >= 3) struct.push('양 끝 정렬 항목 줄(이름 왼쪽·값 오른쪽)');
  return [
    `배경 종류: ${bg}`,
    `효과: ${eff.join(', ') || '없음'}`,
    `글자 모양: ${look.join(', ') || '보통'}`,
    `내용 구조: ${struct.join(', ') || '알 수 없음'}`,
  ];
}

function toText(d, m) {
  const bg = d.bg.map((x) => x[0]);
  const base = bg[0] || '#ffffff';
  const face = bg.find((c) => c !== base && dist(c, base) < 160 && chroma(c) < 60) || '알 수 없음';
  // 글자색: 주 배경색 위에 놓인 글자 우선(위쪽 띠와 아래 본문의 배경이 다른 사이트에서 엉뚱한 글자색을 고르지 않게), 없으면 전체
  const onBase = (d.textOn || []).filter(([k]) => k.split('|')[1] === base).map(([k]) => k.split('|')[0]);
  const texts = [...new Set([...onBase, ...d.text.map((x) => x[0])])].filter((c) => dist(c, base) > 80);
  // 강조색: 버튼·링크 색 + 면적이 작은(30% 미만) 채도 높은 배경(머리 띠·배지 등)
  const bgAccent = d.bg.filter(([c, pct]) => c !== base && pct < 30 && chroma(c) > 90).map((x) => x[0]);
  const accents = [...new Set([...d.accent.map((x) => x[0]), ...bgAccent])].filter((c) => c && chroma(c) > 40 && dist(c, base) > 60 && !texts.slice(0, 1).includes(c));
  const dark = lum(base) < 0.2;
  const fam = (d.font[0] || [''])[0];
  const famKind = /mono|courier|consol|menlo|code/i.test(fam) ? '고정폭(monospace)' : /serif/i.test(fam) && !/sans/i.test(fam) || /myeongjo|batang|times|georgia|garamond/i.test(fam) ? '명조(serif)' : '고딕(sans-serif)';
  const w = d.weight[0] ? Number(d.weight[0][0]) : null;
  const br = d.border[0] ? d.border[0][0].split('|') : null;
  const shadowKind = d.shadow.length ? (d.shadow[0][0] === 'strong' ? '강함' : '약함') : '없음';
  const s = { ...d.sizes }, ms = m && m.sizes;
  if (s.h1 && s.h2 && s.h2 > s.h1) [s.h1, s.h2] = [s.h2, s.h1]; // 로고 등 작은 h1 이 있는 사이트
  const px = (v) => (v ? `${v}px` : '알 수 없음');
  const lay = [];
  if (d.layout.header) lay.push('상단 막대');
  if (d.layout.sidebar) lay.push(`왼쪽 고정 메뉴 ${d.layout.sidebar}px + 오른쪽 본문`);
  else if (d.layout.nav && !d.layout.header) lay.push('내비게이션 메뉴');
  if (d.layout.maxWidth) lay.push(`본문 최대 폭 약 ${d.layout.maxWidth}px 가운데 정렬`);
  if (d.layout.grid) lay.push(`카드 ${d.layout.grid}열 격자`);
  const comp = [];
  if (d.radius[0]) comp.push(`모서리 ${d.radius[0][0]}px`);
  if (accents[0]) comp.push(`강조색 버튼`);
  if (br) comp.push(`테두리 ${br[1]}px`);
  if (shadowKind !== '없음') comp.push(`그림자 ${shadowKind}`);
  return [
    `분위기: ${dark ? '어두운' : '밝은'} ${d.layout.sidebar ? '대시보드형' : d.layout.grid ? '카드형' : '문서형'} 페이지`,
    `배경색: ${base}`,
    `면 색(카드·패널·메뉴): ${face}`,
    `글자색: ${texts[0] || (dark ? '#ffffff' : '#111111')}`,
    `보조 글자색: ${texts[1] || '알 수 없음'}`,
    `강조색(버튼·링크·선택 표시): ${accents[0] || '알 수 없음'}`,
    `보조 강조색: ${accents.find((c, i) => i > 0 && dist(c, accents[0]) > 60) || '없음'}`,
    `테두리: ${br ? `${br[0]}, 굵기 ${br[1]}px` : '없음'}`,
    `모서리: ${d.radius[0] ? `${d.radius[0][0]}px` : '0px'}`,
    `그림자: ${shadowKind}`,
    `글꼴: ${famKind}${fam ? ` (${fam})` : ''}${w ? `, 제목 굵기 ${w}` : ''}`,
    `글자 크기: 큰 제목 ${px(s.h1)} / 작은 제목 ${px(s.h2 || s.h3)} / 본문 ${px(s.body)} / 작은 글씨 ${px(s.small)}${ms && ms.h1 && ms.h1 !== s.h1 ? ` (모바일 큰 제목 ${ms.h1}px)` : ''}`,
    `간격: 기본 단위 ${px(d.gap[0]?.[0] || d.pad[1]?.[0])}, 카드 안쪽 여백 ${px(d.pad[0]?.[0])}`,
    `레이아웃: ${lay.join(', ') || '알 수 없음'}`,
    `구성 요소 모양: ${comp.join(', ') || '알 수 없음'}`,
    ...fxLines(d.fx),
  ].join('\n');
}

// ---------- 실행 ----------
module.exports = {
  urlProblem, ipProblem, resolveChecked, handleRoute, toText, collectInPage, paletteInPage, singleImageInPage,
  /** 시험 전용(tests/design-url.test.js): 이름 풀이 결과를 미리 넣어 둠 — CLI 실행 경로에서는 쓰지 않음 */
  _seedResolved: (host, ip) => resolved.set(host, { ip, family: net.isIP(ip), all: [ip] }),
};
if (require.main === module) (async () => {
  if (!ARGS.url) fail('args', '주소를 주세요.');
  if (!ARGS.out) fail('args', '--out 폴더를 주세요.');
  const chk = urlProblem(ARGS.url);
  if (typeof chk === 'string') fail('url', chk);
  const first = await resolveChecked(chk.host);
  if (first.error) fail('ip', first.error);
  fs.mkdirSync(ARGS.out, { recursive: true });

  const deadline = setTimeout(() => fail('timeout', `시간 초과(${ARGS.timeoutMs / 1000}초) — 페이지가 너무 느리거나 큽니다.`), ARGS.timeoutMs + 15000);
  const browser = await chromium.launch({
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND', // 🚨 브라우저 스스로는 어떤 이름도 못 풂 — 모든 요청은 아래 route 를 거쳐야만 나감
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--disable-background-networking', '--disable-sync', '--no-pings', '--disable-extensions',
    ],
  });
  try {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 860 }, acceptDownloads: false, serviceWorkers: 'block', permissions: [],
      javaScriptEnabled: true, bypassCSP: false, ignoreHTTPSErrors: false, locale: 'ko-KR',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 NCH-design-ref',
    });
    await ctx.route('**/*', handleRoute);
    if (ctx.routeWebSocket) await ctx.routeWebSocket('**', (ws) => ws.close({ code: 1008, reason: 'blocked' }));
    let mainPage = null;
    ctx.on('page', (p) => { if (mainPage && p !== mainPage) p.close().catch(() => {}); });
    const page = mainPage = await ctx.newPage();
    mainFrame = page.mainFrame();
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    page.on('download', (d) => d.cancel().catch(() => {}));
    const t0 = Date.now();
    let resp, target = chk.u.href;
    for (let hop = 0; ; hop++) {
      navRedirect = null;
      try {
        resp = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: Math.max(1000, ARGS.timeoutMs - (Date.now() - t0)) });
        if (!navRedirect) break;
        if (hop >= 5) fail('load', '리다이렉트가 너무 많습니다.');
        target = navRedirect;
      } catch (e) {
        fail('load', `페이지를 열지 못했습니다: ${String(e.message).split('\n')[0]}${blocked.length ? ` (차단: ${blocked[blocked.length - 1]})` : ''}`);
      }
    }
    if (!resp) fail('load', '페이지 응답이 없습니다.');
    if (resp.status() >= 400) fail('load', `페이지가 오류를 돌려줬습니다(HTTP ${resp.status()}).`);
    const left = Math.max(1000, ARGS.timeoutMs - (Date.now() - t0));
    await page.waitForLoadState('networkidle', { timeout: Math.min(left, 6000) }).catch(() => {});
    await page.waitForTimeout(500);
    const finalUrl = page.url();
    // 12-27 이미지 주소 — 주소 자체가 이미지이거나, 화면이 거의 이미지 한 장뿐이면 이미지로 넘김(스타일을 재지 않음)
    const isImageDoc = !!(mainDoc && mainDoc.type.startsWith('image/'));
    const single = isImageDoc ? null : await page.evaluate(singleImageInPage).catch(() => null);
    if (isImageDoc || single) {
      let buf = null, ext = 'png';
      if (isImageDoc && IMAGE_EXT[mainDoc.type] && mainDoc.body.length <= IMAGE_MAX) { buf = mainDoc.body; ext = IMAGE_EXT[mainDoc.type]; }
      else {
        // GIF·AVIF·SVG 등이나 너무 큰 이미지, 페이지 속 이미지는 화면에 그려진 그 이미지만 PNG 로 찍음
        const el = await page.$(isImageDoc ? 'img' : 'img[data-nch-main-image]');
        buf = el ? await el.screenshot({ type: 'png' }).catch(() => null) : null;
      }
      if (!buf || !buf.length) fail('image', '이미지 주소로 보이지만 이미지를 읽지 못했습니다. 이미지를 내려받아 "이미지" 탭에 넣어 주세요.');
      await page.screenshot({ path: path.join(ARGS.out, 'shot-desktop.png') });
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      const pal = await page.evaluate(paletteInPage, `data:${mime};base64,${buf.toString('base64')}`).catch(() => null);
      const image = `input.${ext}`;
      fs.writeFileSync(path.join(ARGS.out, image), buf);
      clearTimeout(deadline);
      const fh = (() => { try { return new URL(finalUrl).hostname; } catch { return chk.host; } })();
      out({
        ok: true, kind: 'image', finalUrl, ip: (resolved.get(fh) || first).ip, image, imageType: isImageDoc ? mainDoc.type : 'page-image',
        size: pal ? pal.size : null, cover: single ? single.cover : 100,
        palette: pal ? pal.colors.map((c) => `${c.hex} ${c.pct}%`).join('\n') : '',
        shots: ['shot-desktop.png'],
        stats: { requests: reqCount, bytes: totalBytes, blocked: blocked.length, blockedSample: blocked.slice(0, 5), sec: Math.round((Date.now() - t0) / 100) / 10 },
      });
      await browser.close().catch(() => {});
      process.exit(0);
    }
    const desk = await page.evaluate(collectInPage);
    await page.screenshot({ path: path.join(ARGS.out, 'shot-desktop.png') });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForTimeout(500);
    const mob = await page.evaluate(collectInPage);
    await page.screenshot({ path: path.join(ARGS.out, 'shot-mobile.png') });
    const text = toText(desk, mob);
    const tokens = { desktop: desk, mobile: mob };
    fs.writeFileSync(path.join(ARGS.out, 'tokens.json'), JSON.stringify(tokens, null, 2));
    clearTimeout(deadline);
    const fh = (() => { try { return new URL(finalUrl).hostname; } catch { return chk.host; } })();
    out({ ok: true, finalUrl, ip: (resolved.get(fh) || first).ip, text, tokens, shots: ['shot-desktop.png', 'shot-mobile.png'], stats: { requests: reqCount, bytes: totalBytes, blocked: blocked.length, blockedSample: blocked.slice(0, 5), sec: Math.round((Date.now() - t0) / 100) / 10 } });
  } finally {
    await browser.close().catch(() => {});
  }
  process.exit(0);
})().catch((e) => fail('error', String(e && e.message || e).split('\n')[0]));
