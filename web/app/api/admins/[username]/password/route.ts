import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, isFullAdmin, passwordProblem, updateUserPassword } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 비밀번호 변경 — 전체 관리자는 모든 계정, 관리자는 자기 계정만 */
export async function POST(req: NextRequest, { params }: { params: { username: string } }) {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  const name = params.username.trim().toLowerCase();
  if (name !== me && !(await isFullAdmin(me))) return NextResponse.json({ error: '다른 계정의 비밀번호는 전체 관리자만 바꿀 수 있습니다.' }, { status: 403 });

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

  const changed = await updateUserPassword(name, hashPassword(password));
  if (!changed) return NextResponse.json({ error: '없는 계정입니다.' }, { status: 404 });
  return NextResponse.json({ username: name });
}
