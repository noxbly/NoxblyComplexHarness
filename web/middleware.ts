import { NextRequest, NextResponse } from 'next/server';
import { readSession, SESSION_COOKIE } from './lib/auth-edge';
import { hostOf, LOCAL_HOSTS as LOCAL } from './lib/host-edge';
import { isAllowed, publicHosts, realIpFrom } from './lib/ipgate-edge';

/**
 * 이 앱은 요청 한 번으로 로컬 프로세스(harness·aider)를 띄우므로 이 PC 안에서만 쓰게 막는다.
 *  · Host 가 localhost/127.0.0.1 이 아니면 거부 (DNS 리바인딩 방지)
 *  · GET 외 요청은 Origin 이 같은 로컬 주소여야 함 (다른 사이트가 몰래 실행을 거는 CSRF 방지)
 *  · 로그인 안 했으면 페이지는 /login?next=… 로, /api/* 는 401 로. /api/auth/login 만 예외(로그인 자체를 거는 길).
 *  · 외부 주소(VIZ_PUBLIC_HOSTS, 예: nch.example.com — nginx 가 127.0.0.1:9999 로 넘김)도 받는다.
 *    그 주소로 온 요청은 로그인보다 먼저 환경설정의 "접속 허용 IP" 에 있는지 확인 — 아니면 403.
 *    쓰기 요청의 Origin 은 그 주소와 정확히 같아야 함. 이 PC(localhost)로 온 요청은 IP 를 확인하지 않는다.
 *  · 첫 로그인 보호: 기본 비밀번호 그대로인 세션은 이 PC 에서 비밀번호 변경만(lib/auth.ts).
 */
/**
 * 같은 주소(호스트·포트)를 유지한 채 다른 경로로 보내기.
 * NextResponse.redirect 를 쓰면 Next 14 가 Location 의 127.0.0.1 을 localhost 로 바꿔 버려서
 * (NextURL 의 루프백 주소 정규화 — 미들웨어에서 주소를 어떻게 만들어도 막을 수 없음)
 *  · 화면 안 이동(RSC 데이터 요청)은 다른 출처로 튀어 CORS 오류가 나고
 *  · 127.0.0.1 로 연 사람이 localhost 로 옮겨져 쿠키(주소별)가 따로 놀게 된다.
 * 그래서 Location 헤더 없이 상대 주소로 넘어가는 작은 HTML(meta refresh)을 돌려준다.
 * 화면 안 이동(RSC 데이터 요청)도 같은 HTML 을 받는데, Next 클라이언트는 RSC 가 아닌 응답을 받으면
 * 일반 페이지 이동으로 바꾸므로 결국 이 HTML 을 문서로 받아 같은 주소에서 이동한다.
 * (Next 는 RSC 헤더·_rsc 쿼리를 미들웨어에 넘기지 않아 여기서 구분할 수 없음 — 구분할 필요도 없음)
 * 상태는 200 — 401 이면 로그인 전 prefetch 마다 브라우저 콘솔에 오류가 찍힘(API 는 그대로 401).
 */
function goTo(target: string) {
  const status = 200;
  const attr = target.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return new NextResponse(
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${attr}"></head>` +
      `<body><a href="${attr}">${attr}</a></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  );
}

/** 비밀번호를 바꿔야 하는 세션이 쓸 수 있는 것 */
const CHANGE_PAGE = '/change-password';
const MUST_CHANGE_APIS = new Set(['/api/auth/password', '/api/auth/logout', '/api/auth/me', '/api/auth/renew']);

export async function middleware(req: NextRequest) {
  const host = hostOf(req.headers.get('host'));
  const isLocal = !!host && LOCAL.has(host.name);
  const isPublic = !!host && !isLocal && publicHosts().has(host.name);
  if (!host || (!isLocal && !isPublic)) {
    return new NextResponse('로컬에서만 사용할 수 있습니다.', { status: 403 });
  }
  const path = req.nextUrl.pathname;
  // 미들웨어가 허용 IP 를 묻는 내부 API — 이 PC 에서만(서명 확인은 그 라우트가 함), 로그인·IP 확인 없이
  if (path === '/api/internal/ip-check') {
    return isLocal && req.method === 'GET' ? NextResponse.next() : NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  // IP 확인: 외부 주소로 온 요청만(nginx 가 넣는 X-Real-IP). 이 PC 에서 연 요청은 확인하지 않음
  if (isPublic && !(await isAllowed(realIpFrom(req.headers)))) {
    const msg = '이 IP에서는 NCH 에 접속할 수 없습니다. NCH 관리자에게 환경설정 → 접속 허용 IP 에 등록해 달라고 요청하세요.';
    return path.startsWith('/api/') ? NextResponse.json({ error: msg }, { status: 403 }) : new NextResponse(msg, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.get('origin');
    let ok = false;
    try {
      const o = origin ? new URL(origin) : null;
      ok = !!o && o.port === host.port &&
        (isLocal
          ? LOCAL.has(o.hostname.toLowerCase().replace(/^::1$/, '[::1]'))
          : o.hostname.toLowerCase() === host.name);
    } catch {
      ok = false;
    }
    if (!ok) return NextResponse.json({ error: '허용되지 않은 요청 출처입니다.' }, { status: 403 });
  }

  if (path === '/api/auth/login') return NextResponse.next();

  const session = await readSession(req.cookies.get(SESSION_COOKIE)?.value);
  const user = session?.user ?? null;

  // 첫 로그인 보호: 기본 비밀번호 그대로인 세션은 이 PC 에서만, 비밀번호 변경만(lib/auth.ts)
  if (session?.mustChange) {
    if (!isLocal) {
      const msg = '기본 비밀번호를 바꾸기 전에는 이 PC(127.0.0.1)에서만 쓸 수 있습니다.';
      return path.startsWith('/api/') ? NextResponse.json({ error: msg, mustChange: true }, { status: 403 }) : new NextResponse(msg, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    if (path.startsWith('/api/')) {
      if (MUST_CHANGE_APIS.has(path)) return NextResponse.next();
      return NextResponse.json({ error: '먼저 비밀번호를 바꾸세요.', mustChange: true }, { status: 403 });
    }
    return path === CHANGE_PAGE ? NextResponse.next() : goTo(CHANGE_PAGE);
  }
  if (path === CHANGE_PAGE) return user ? goTo('/') : goTo('/login');

  if (path.startsWith('/api/')) {
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    return NextResponse.next();
  }
  if (path === '/login') {
    return user ? goTo('/') : NextResponse.next();
  }
  if (!user) {
    const q = path !== '/' ? `?${new URLSearchParams({ next: path + req.nextUrl.search })}` : '';
    return goTo(`/login${q}`);
  }
  return NextResponse.next();
}

// 2026-12-26 로고·아이콘도 제외 — 안 그러면 로그인 전 /login 으로 튕겨 그림이 깨짐
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|nch-logo.png).*)'] };
