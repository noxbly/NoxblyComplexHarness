/**
 * 외부 주소(VIZ_PUBLIC_HOSTS)로 들어온 요청의 접속 IP 제한 — 미들웨어(엣지 런타임)에서 쓰므로 Node 모듈 없이 작성.
 *
 * 허용 목록은 NCH 환경설정(전체 관리자)에서 관리한다(lib/ip-allow.ts — 파일이라 엣지에서 못 읽음).
 * 그래서 미들웨어는 같은 서버의 내부 API 에 IP 별로 묻는다:
 *
 *     GET http://127.0.0.1:{PORT}/api/internal/ip-check?ip=1.2.3.4   (헤더 X-Nch-Internal: 세션 키로 만든 서명)
 *
 *  · 결과는 IP 별로 기억 — 허용은 60초, 막힘은 10초(방금 등록한 IP 가 곧 열리게). 목록에서 지우면 1분 안에 반영
 *  · 물을 수 없으면 최근 결과를 10분까지 쓰고, 그것도 없으면 **차단**
 *  · 허용 목록이 비어 있으면 외부 주소 요청은 **전부 차단**(이 앱은 요청 한 번으로 로컬 프로세스를 띄우기 때문)
 *  · 이 PC(localhost)로 온 요청은 확인하지 않는다(middleware.ts)
 */

export const CACHE_MS = 60_000;
export const DENY_CACHE_MS = 10_000;
export const STALE_MS = 600_000;

/** 외부에서 들어오는 주소 목록(nginx 가 이 Host 로 넘겨줌). 예: VIZ_PUBLIC_HOSTS=nch.example.com */
export function publicHosts(): Set<string> {
  return new Set(
    (process.env.VIZ_PUBLIC_HOSTS || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]*:[0-9a-f:.]+$/i;

/** IP 문자열 정리(IPv4-mapped IPv6 → IPv4). 형식이 아니면 null */
export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim().split('%')[0];
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) s = mapped[1];
  if (IPV4.test(s)) return s.split('.').map((p) => String(Number(p))).join('.');
  if (s.length <= 45 && IPV6.test(s)) return s.toLowerCase();
  return null;
}

/**
 * 실제 접속자 IP. 서버는 127.0.0.1 에만 떠 있어 요청은 모두 같은 PC(nginx)에서 오므로
 * nginx 가 넣는 X-Real-IP(없으면 X-Forwarded-For 첫 값)를 쓴다. 없으면 null — 로그인 실패 잠금용.
 */
export function clientIpFrom(headers: Headers): string | null {
  return normalizeIp(headers.get('x-real-ip') || (headers.get('x-forwarded-for') || '').split(',')[0]);
}

/**
 * 허용 여부 확인용 IP — nginx 가 넣는 X-Real-IP($remote_addr)만 믿는다.
 * X-Forwarded-For 는 쓰지 않는다: 접속자가 보낸 값이 앞에 붙고($proxy_add_x_forwarded_for),
 * Next 서버도 스스로 127.0.0.1 을 채워 넣어 X-Real-IP 가 없을 때 엉뚱한 IP 로 통과될 수 있음.
 */
export function realIpFrom(headers: Headers): string | null {
  return normalizeIp(headers.get('x-real-ip'));
}

// ── 내부 API 서명(미들웨어 ↔ /api/internal/ip-check) ─────────────────────

const enc = new TextEncoder();

/** 세션 키(VIZ_SESSION_SECRET)로 만든 고정 서명 — 바깥에서는 만들 수 없음 */
export async function internalKey(): Promise<string> {
  const secret = process.env.VIZ_SESSION_SECRET;
  if (!secret) throw new Error('VIZ_SESSION_SECRET 없음');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('nch-internal-ip-check')));
  let s = '';
  for (const b of sig) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function internalLookup(ip: string): Promise<boolean> {
  const port = process.env.PORT || '9999';
  const res = await fetch(`http://127.0.0.1:${port}/api/internal/ip-check?ip=${encodeURIComponent(ip)}`, {
    headers: { 'X-Nch-Internal': await internalKey(), Accept: 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  const body = (await res.json()) as { allowed?: boolean };
  if (!res.ok) throw new Error(`ip-check ${res.status}`);
  return body.allowed === true;
}

/** 테스트에서 바꿔 끼울 수 있는 조회 함수 */
export const gate = { lookup: internalLookup };

const cache = new Map<string, { allowed: boolean; at: number }>();

/** 이 IP 가 외부 주소로 들어와도 되는가. IP 를 모르면 false */
export async function isAllowed(ip: string | null, now: number = Date.now()): Promise<boolean> {
  if (!ip) return false;
  const hit = cache.get(ip);
  if (hit && now - hit.at < (hit.allowed ? CACHE_MS : DENY_CACHE_MS)) return hit.allowed;
  let allowed: boolean;
  try {
    allowed = await gate.lookup(ip);
  } catch {
    return !!(hit && now - hit.at < STALE_MS && hit.allowed); // 조회 실패: 최근 결과 → 없으면 차단
  }
  cache.set(ip, { allowed, at: now });
  if (cache.size > 5000) {
    cache.forEach((v, k) => {
      if (now - v.at > STALE_MS) cache.delete(k);
    });
  }
  return allowed;
}

export function clearCache() {
  cache.clear();
}
