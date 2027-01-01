import { NextRequest, NextResponse } from 'next/server';
import { roleOfUser } from '@/lib/auth';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const user = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  // 세션 확인만(lib/session-guard.ts 가 1분마다) — 권한을 보러 DB 를 읽지 않음
  if (req.nextUrl.searchParams.has('check')) return NextResponse.json({ username: user });
  return NextResponse.json({ username: user, role: (await roleOfUser(user)) ?? 'normal' });
}
