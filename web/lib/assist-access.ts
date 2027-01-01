import { NextRequest, NextResponse } from 'next/server';
import { isFullAdmin } from './auth';
import { readToken, SESSION_COOKIE } from './auth-edge';
import { AssistMeta, assist } from './assist';

export const ASSIST_FULL_ONLY = '코드 어시스턴트는 전체 관리자만 쓸 수 있습니다.';

/**
 * 코드 어시스턴트(2026-12-31)는 고객 소스를 다루므로 마이그레이션(12-28)과 같이 전체 관리자만.
 * 맞으면 아이디, 아니면 401·403 응답
 */
export async function assistAdmin(req: NextRequest): Promise<{ me: string } | NextResponse> {
  const me = await readToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  if (!(await isFullAdmin(me))) return NextResponse.json({ error: ASSIST_FULL_ONLY }, { status: 403 });
  return { me };
}

/** 전체 관리자 + 있는 프로젝트 — 없으면 404 */
export async function assistProject(req: NextRequest, id: string): Promise<{ me: string; m: AssistMeta } | NextResponse> {
  const g = await assistAdmin(req);
  if (g instanceof NextResponse) return g;
  const m = assist.get(id);
  if (!m) return NextResponse.json({ error: '프로젝트를 찾을 수 없습니다.' }, { status: 404 });
  return { me: g.me, m };
}
