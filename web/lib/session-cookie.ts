import type { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, SESSION_SECONDS } from './auth-edge';

/** 세션 쿠키 — 로그인과 연장(api/auth/renew)이 같은 조건으로 */
export function setSessionCookie(req: NextRequest, res: NextResponse, token: string) {
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    // nginx 가 https 를 받아 http 로 넘기면 X-Forwarded-Proto 로 판단 — 외부 주소에선 Secure 쿠키
    secure: req.nextUrl.protocol === 'https:' || (req.headers.get('x-forwarded-proto') || '').split(',')[0].trim() === 'https',
    path: '/',
    maxAge: SESSION_SECONDS,
  });
}
