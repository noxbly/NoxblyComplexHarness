// tests/design-url.test.js — 사이트 주소 참고(design-url.js)의 SSRF·DNS 리바인딩 방어 시험 (2026-12-25, 디자인 참고 수정 3-3)
// 사용: node tests/design-url.test.js        (NCH 폴더에서. 네트워크 필요한 항목은 --offline 이면 건너뜀)
// 실제 사설 IP 로 리다이렉트하는 공개 서버가 없으므로(httpbin 은 403), 127.0.0.1 에 시험용 서버를 띄우고
// 시험 전용 _seedResolved 로 "공인 IP 로 풀린 이름"을 흉내 내서 리다이렉트 재검사·IP 고정을 확인한다.
'use strict';
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');

const OFFLINE = process.argv.includes('--offline');
let srv, PORT;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };

(async () => {
  // 시험 서버: /to-private → 127.0.0.1 로, /to-meta → 169.254.169.254 로, /to-ok → /ok, /ok → 200
  srv = http.createServer((req, res) => {
    if (req.url === '/to-private') { res.writeHead(302, { Location: `http://127.0.0.1:${PORT}/ok` }); return res.end(); }
    if (req.url === '/to-meta') { res.writeHead(302, { Location: `http://169.254.169.254:${PORT}/latest/meta-data/` }); return res.end(); }
    if (req.url === '/to-ok') { res.writeHead(302, { Location: '/ok' }); return res.end(); }
    if (req.url === '/loop') { res.writeHead(302, { Location: '/loop' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'a=b' }); res.end('hello');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  PORT = srv.address().port;
  process.argv.push('--ports', `80,443,8443,${PORT}`, '--deny', 'nch.example.test,admin.example.test');
  const m = require(path.join(__dirname, '..', 'design-url.js'));

  // 1) URL 자체 검사
  const bad = ['http://localhost/', 'http://LOCALHOST./', 'http://a.localhost/', 'http://printer.local/', 'http://intranet/', 'file:///etc/passwd', 'ftp://example.com/',
    'http://u:p@example.com/', 'http://example.com:8080/', 'https://admin.example.test/', 'https://NCH.example.test/', 'javascript:alert(1)', 'not a url'];
  for (const u of bad) ok(`URL 거부 ${u}`, typeof m.urlProblem(u) === 'string', typeof m.urlProblem(u) === 'string' ? m.urlProblem(u) : '통과됨!');
  for (const u of ['https://example.com/', 'http://example.com/', 'https://example.com:8443/x']) ok(`URL 허용 ${u}`, typeof m.urlProblem(u) !== 'string');

  // 2) IP 검사
  const badIp = ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '198.18.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::1', '2001:0:7f00:1::1', '2001:db8::1'];
  for (const ip of badIp) ok(`IP 거부 ${ip}`, !!m.ipProblem(ip));
  for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111']) ok(`IP 허용 ${ip}`, !m.ipProblem(ip));

  // 3) 이름이 내부 IP 로 풀리는 경우 (DNS 필요)
  if (!OFFLINE) {
    for (const h of ['localtest.me', '127.0.0.1.nip.io', '10.0.0.1.nip.io']) {
      const r = await m.resolveChecked(h);
      ok(`DNS 결과 거부 ${h}`, !!r.error, r.error || r.ip);
    }
  }

  // 4) route 처리 — 가짜 route 로 실제 handleRoute 호출
  const call = (url, method = 'GET') => new Promise((resolve) => {
    const route = {
      request: () => ({ url: () => url, method: () => method, headers: () => ({ cookie: 'secret=1', 'user-agent': 't' }), isNavigationRequest: () => false, frame: () => null }),
      abort: async () => resolve({ abort: true }),
      fulfill: async (o) => resolve({ status: o.status, headers: o.headers, body: String(o.body || '') }),
      continue: async () => resolve({ cont: true }),
    };
    m.handleRoute(route);
  });
  // 공인 IP 로 풀린 척(_seedResolved) — 실제로는 127.0.0.1 시험 서버로 고정 접속
  m._seedResolved('pinned.example', '127.0.0.1');
  let r = await call(`http://pinned.example:${PORT}/ok`);
  ok('IP 고정: 실제 DNS 에 없는 이름도 검사한 IP 로만 접속', r.status === 200 && r.body === 'hello', JSON.stringify(r).slice(0, 80));
  ok('응답 쿠키(Set-Cookie) 버림', r.headers && !('set-cookie' in r.headers));
  r = await call(`http://pinned.example:${PORT}/to-private`);
  ok('리다이렉트 → 127.0.0.1 차단', r.abort === true, JSON.stringify(r).slice(0, 80));
  r = await call(`http://pinned.example:${PORT}/to-meta`);
  ok('리다이렉트 → 169.254.169.254(메타데이터) 차단', r.abort === true);
  r = await call(`http://pinned.example:${PORT}/to-ok`);
  ok('같은 호스트 안 리다이렉트는 따라감', r.status === 200 && r.body === 'hello');
  r = await call(`http://pinned.example:${PORT}/loop`);
  ok('리다이렉트 무한 반복 차단', r.abort === true);
  r = await call(`http://127.0.0.1:${PORT}/ok`);
  ok('127.0.0.1 직접 요청 차단', r.abort === true);
  r = await call(`http://pinned.example:${PORT}/ok`, 'POST');
  ok('POST 차단', r.abort === true);
  r = await call('http://example.com:9999/');
  ok('허용 안 된 포트 하위 요청 차단', r.abort === true);
  r = await call('data:text/plain,hi');
  ok('data: 는 브라우저 안에서 처리(continue)', r.cont === true);

  // 5) 명령줄 전체 경로 — 내부 주소는 브라우저를 띄우기 전에 거부
  const run = (u) => { try { return execFileSync(process.execPath, [path.join(__dirname, '..', 'design-url.js'), u, '--out', path.join(require('os').tmpdir(), 'du-test'), '--ports', '80,443,8443'], { encoding: 'utf8' }); } catch (e) { return String(e.stdout || ''); } };
  for (const u of ['http://127.0.0.1/', 'http://[::1]/', 'http://0x7f000001/', `http://127.0.0.1:${PORT}/ok`]) {
    const line = run(u).trim().split('\n').pop() || '';
    ok(`CLI 거부 ${u}`, line.includes('"ok":false'), line.slice(18, 110));
  }

  srv.close();
  console.log(`\n${pass} 통과 / ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.close(); } catch { /* */ } process.exit(1); });
