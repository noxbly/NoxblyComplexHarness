import { NextRequest, NextResponse } from 'next/server';
import { authenticate, AuthResult, LockedOut } from '@/lib/auth';
import { issueToken } from '@/lib/auth-edge';
import { setSessionCookie } from '@/lib/session-cookie';
import { clientIpFrom } from '@/lib/ipgate-edge';
import { isLocalRequest } from '@/lib/host-edge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 계정 저장소(DB)·서버 설정 오류 — 원인은 서버 로그에만 남기고, 화면에는 무엇을 확인할지만(로그인 전이라 접속 정보는 안 보냄) */
function unavailable(e: unknown, error: string) {
  console.error('[login]', e);
  return NextResponse.json({ error }, { status: 503 });
}
const DB_ERROR = '계정 저장소(DB)에 접속하지 못했습니다. 서버 관리자는 web/.env.local 의 VIZ_DB_* 값(#·$·공백이 든 비밀번호는 작은따옴표로 감싸기)과 서버 로그를 확인하세요.';

export async function POST(req: NextRequest) {
  let body: { username?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  const username = String(body.username ?? '').trim();
  const password = String(body.password ?? '');
  if (!username || !password) return NextResponse.json({ error: '아이디와 비밀번호를 입력하세요.' }, { status: 400 });

  // nginx(외부 주소) 경유면 X-Real-IP — 로그인 실패 잠금이 실제 접속자 IP 기준이 되게(2026-12-24)
  const ip = clientIpFrom(req.headers);
  let user: AuthResult | null;
  try {
    user = await authenticate(username, password, ip);
  } catch (e) {
    if (e instanceof LockedOut) return NextResponse.json({ error: '로그인 시도가 너무 많습니다. 10분 뒤 다시 시도하세요.' }, { status: 429 });
    return unavailable(e, DB_ERROR);
  }
  if (!user) return NextResponse.json({ error: '아이디 또는 비밀번호가 올바르지 않습니다.' }, { status: 401 });
  // 기본 비밀번호 그대로면 이 PC 에서만 — 바깥에 연 서버가 누구나 아는 비밀번호로 뚫리지 않게
  if (user.mustChange && !isLocalRequest(req.headers)) {
    return NextResponse.json({ error: '기본 비밀번호를 바꾸기 전에는 이 PC(127.0.0.1)에서만 로그인할 수 있습니다. 서버 PC에서 접속해 비밀번호를 먼저 바꾸세요.' }, { status: 403 });
  }

  let token: string;
  try {
    const now = Date.now() / 1000;
    token = await issueToken(user.username, now, now, user.mustChange);
  } catch (e) {
    return unavailable(e, '로그인 세션을 만들지 못했습니다. 서버 관리자는 web/.env.local 의 VIZ_SESSION_SECRET 을 확인하세요.');
  }
  const res = NextResponse.json({ username: user.username, mustChange: user.mustChange });
  setSessionCookie(req, res, token);
  return res;
}
