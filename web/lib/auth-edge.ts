/**
 * 세션 토큰 서명·검증만 — Web Crypto(모든 런타임에 있는 전역 crypto.subtle)만 쓰고 fs 는 안 건드림.
 * middleware.ts(엣지 번들)가 직접 가져다 쓰므로, 이 파일은 Node 전용 API(fs 등)를 절대 import 하면 안 됨.
 * 계정 파일·비밀번호 해시는 lib/auth.ts(Node 전용) 쪽에 있음.
 */

export const SESSION_COOKIE = 'viz_session';
export const SESSION_SECONDS = 8 * 3600;
/** 쓰는 동안 연장해도(api/auth/renew) 로그인한 때부터 이 시간이 지나면 다시 로그인(2027-01-01) */
export const SESSION_MAX_SECONDS = 7 * 24 * 3600;

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes: ArrayBuffer): string {
  const arr = new Uint8Array(bytes);
  let s = '';
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s: string): Uint8Array {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

/** 서명 키 — 반드시 환경변수로. 미들웨어(엣지 번들)와 API 라우트(Node 번들)가 각자 다른 모듈
 * 인스턴스로 떠서, 코드 안에서 무작위로 만들면 둘이 다른 키를 가져 서명이 서로 안 맞게 된다. */
function secret(): string {
  const s = process.env.VIZ_SESSION_SECRET;
  if (!s) throw new Error('VIZ_SESSION_SECRET 환경변수가 없습니다. web/.env.local 에 설정하세요.');
  return s;
}

async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/**
 * loginAt = 비밀번호로 로그인한 때(초) — 연장할 때는 처음 값을 그대로 넘김.
 * mustChange = 기본 비밀번호 그대로(바꾸기 전에는 미들웨어가 비밀번호 변경 화면만 열어 줌).
 */
export async function issueToken(username: string, now = Date.now() / 1000, loginAt = now, mustChange = false): Promise<string> {
  const exp = Math.floor(Math.min(now + SESSION_SECONDS, loginAt + SESSION_MAX_SECONDS));
  const body: Record<string, unknown> = { u: username, exp, at: Math.floor(loginAt) };
  if (mustChange) body.pw = 1;
  const payload = b64url(enc.encode(JSON.stringify(body)).buffer as ArrayBuffer);
  const sig = b64url(await crypto.subtle.sign('HMAC', await hmacKey(), enc.encode(payload)));
  return `${payload}.${sig}`;
}

export interface Session { user: string; exp: number; loginAt: number; mustChange: boolean }

/** 유효하면 아이디, 아니면 null(서명 불일치·만료·형식 오류 전부 같은 결과) */
export async function readToken(token: string | null | undefined, now = Date.now() / 1000): Promise<string | null> {
  return (await readSession(token, now))?.user ?? null;
}

export async function readSession(token: string | null | undefined, now = Date.now() / 1000): Promise<Session | null> {
  if (!token || !token.includes('.')) return null;
  const i = token.lastIndexOf('.');
  const payload = token.slice(0, i);
  const sig = token.slice(i + 1);
  let ok: boolean;
  try {
    ok = await crypto.subtle.verify('HMAC', await hmacKey(), unb64url(sig), enc.encode(payload));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const data = JSON.parse(dec.decode(unb64url(payload))) as { u?: unknown; exp?: unknown; at?: unknown; pw?: unknown };
    if (typeof data.exp !== 'number' || data.exp < now) return null;
    if (typeof data.u !== 'string' || !data.u) return null;
    // at 이 없는 것은 연장 기능 전에 받은 토큰 — 만료에서 거꾸로 셈
    return { user: data.u, exp: data.exp, loginAt: typeof data.at === 'number' ? data.at : data.exp - SESSION_SECONDS, mustChange: data.pw === 1 };
  } catch {
    return null;
  }
}
