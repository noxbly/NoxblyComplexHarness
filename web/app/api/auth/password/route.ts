import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, passwordProblem, updateUserPassword } from '@/lib/auth';
import { issueToken, readSession, SESSION_COOKIE } from '@/lib/auth-edge';
import { setSessionCookie } from '@/lib/session-cookie';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 내 비밀번호 바꾸기 — 첫 로그인(기본 비밀번호) 때 middleware 가 이 API 와 /change-password 화면만 열어 준다.
 * 바꾸면 "바꿔야 함" 표시가 없는 새 세션으로 바꿔 준다(로그인한 때는 그대로 — 7일 상한 유지).
 */
export async function POST(req: NextRequest) {
  const s = await readSession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!s) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });

  let body: { password?: string; passwordConfirm?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }
  const password = String(body.password ?? '');
  const problem = passwordProblem(password);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  if (password !== String(body.passwordConfirm ?? '')) return NextResponse.json({ error: '비밀번호 확인이 일치하지 않습니다.' }, { status: 400 });

  const changed = await updateUserPassword(s.user, hashPassword(password));
  if (!changed) return NextResponse.json({ error: '없는 계정입니다.' }, { status: 404 });
  const res = NextResponse.json({ username: s.user });
  setSessionCookie(req, res, await issueToken(s.user, Date.now() / 1000, s.loginAt, false));
  return res;
}
