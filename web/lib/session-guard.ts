/**
 * 세션이 끝나면 로그인 화면으로 자동 이동 (2027-01-01 사용자 요청) — 브라우저에서만 동작.
 * 화면마다 오류 문구로 "로그인이 필요합니다"를 보여 주던 것을 한 곳에서 처리한다.
 *  · 화면의 모든 fetch 를 한 번 감싸, 우리 서버의 /api/* 가 401 이면 /login?expired=1&next=<보던 주소> 로 보냄
 *    (비밀번호가 틀려도 401 인 /api/auth/login 은 제외)
 *  · 요청이 없는 화면은 components/SessionGuard.tsx 가 checkSession() 으로 확인
 *  · 사람이 화면을 쓰는 동안은 세션을 연장(api/auth/renew)해, 쓰다가 끊기지 않게 함
 * 401 은 모두 readToken 결과이고 미들웨어도 같은 함수로 판단하므로, 로그인 화면과 서로 되돌려 보내는 일은 없음.
 */
type GuardedWindow = Window & { __nchSessionGuard?: boolean };

const RENEW_MS = 10 * 60_000; // 쓰는 동안 이 간격으로 세션 연장
let lastInput = 0;            // 마지막으로 누르거나 입력한 때
let lastRenew = 0;
let renewing: Promise<unknown> | null = null;
let leaving = false; // 이동 시작 — 동시에 여러 요청이 401 이어도 한 번만

const onLogin = () => window.location.pathname === '/login';

function goLogin() {
  if (leaving || onLogin()) return;
  leaving = true;
  const here = window.location.pathname + window.location.search;
  const q = new URLSearchParams({ expired: '1' });
  if (here !== '/') q.set('next', here);
  // replace — 로그인 뒤 '뒤로'를 눌렀을 때 로그인 화면이 다시 나오지 않게
  window.location.replace(`/login?${q}`);
}

/** 우리 서버의 /api/ 경로면 그 경로, 아니면 null */
function apiPath(input: RequestInfo | URL): string | null {
  try {
    const u = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    return u.origin === window.location.origin && u.pathname.startsWith('/api/') ? u.pathname : null;
  } catch {
    return null;
  }
}

/** 세션이 살아 있는지 확인 — 끝났으면 감싼 fetch 가 로그인 화면으로 보냄. 서버가 꺼진 것은 세션 종료로 보지 않음 */
export function checkSession() {
  if (leaving || onLogin()) return;
  // 마지막 연장 뒤에 사람이 화면을 썼으면 연장 — 화면이 스스로 보내는 요청은 세지 않으므로 켜 두기만 한 화면은 8시간 뒤 끝남
  if (lastInput > lastRenew && Date.now() - lastRenew >= RENEW_MS) {
    const before = lastRenew;
    lastRenew = Date.now();
    renewing = fetch('/api/auth/renew', { method: 'POST' })
      .then((r) => { if (!r.ok) lastRenew = before; }, () => { lastRenew = before; })
      .finally(() => { renewing = null; });
    return;
  }
  fetch('/api/auth/me?check=1', { cache: 'no-store' }).catch(() => {});
}

// 컴포넌트의 effect(첫 요청)보다 먼저 감싸야 하므로 모듈을 읽을 때 바로 설치
if (typeof window !== 'undefined' && !(window as GuardedWindow).__nchSessionGuard) {
  (window as GuardedWindow).__nchSessionGuard = true;
  const original = window.fetch;
  window.fetch = async (input, init) => {
    const path = apiPath(input);
    if (path === '/api/auth/logout') {
      leaving = true; // 직접 로그아웃 — 로그인 화면으로는 UserBar 가 보냄(만료 안내 없이)
      // 연장 응답이 늦게 와서 지운 쿠키를 되살리지 않게 — 서버가 느려도 3초까지만 기다림
      if (renewing) await Promise.race([renewing, new Promise((ok) => setTimeout(ok, 3000))]);
    }
    const r = await original.call(window, input, init);
    if (r.status !== 401 || !path || path === '/api/auth/login' || onLogin()) return r;
    goLogin();
    return new Promise<Response>(() => {}); // 이동하는 동안 화면에 오류 문구가 번쩍이지 않게 응답을 넘기지 않음
  };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchmove']) {
    window.addEventListener(ev, () => { lastInput = Date.now(); }, { capture: true, passive: true });
  }
  // '뒤로'로 브라우저가 보관해 둔 화면이 되살아나면 처음 상태로 되돌리고 다시 확인
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) { leaving = false; checkSession(); }
  });
}
