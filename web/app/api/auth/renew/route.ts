import { NextRequest, NextResponse } from 'next/server';
import { loadUsers } from '@/lib/auth';
import { issueToken, readSession, SESSION_COOKIE } from '@/lib/auth-edge';
import { setSessionCookie } from '@/lib/session-cookie';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 세션 연장 (2027-01-01 사용자 요청) — 사람이 화면을 쓰는 동안만 lib/session-guard.ts 가 부름(지금부터 다시 8시간).
 * 로그인한 때부터 7일이 상한(SESSION_MAX_SECONDS). 지운 계정이거나 계정 DB 에 닿지 않으면 연장하지 않고 지금 세션만 그대로 둠.
 */
export async function POST(req: NextRequest) {
  const s = await readSession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!s) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  let rec;
  try {
    rec = (await loadUsers())[s.user];
  } catch {
    rec = undefined;
  }
  if (!rec) return NextResponse.json({ renewed: false });
  const res = NextResponse.json({ renewed: true });
  setSessionCookie(req, res, await issueToken(s.user, Date.now() / 1000, s.loginAt, rec.mustChange));
  return res;
}
