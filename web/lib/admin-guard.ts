import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from './auth';
import { readToken, SESSION_COOKIE } from './auth-edge';

/** 전체 관리자만 — 아니면 403 응답을, 맞으면 아이디를 돌려줌 */
export async function requireFullAdmin(req: NextRequest, what: string): Promise<{ me: string } | NextResponse> {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me || !(await isFullAdmin(me))) return NextResponse.json({ error: `${what} — 전체 관리자만 할 수 있습니다.` }, { status: 403 });
  return { me };
}
