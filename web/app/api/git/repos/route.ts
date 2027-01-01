import { NextRequest, NextResponse } from 'next/server';
import { readToken, SESSION_COOKIE } from '@/lib/auth-edge';
import { listRepos, repoUrl } from '@/lib/github';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 내보낼 저장소 목록 (2026-12-27) — 로그인한 관리자. 토큰·작성자 정보는 빼고 이름·주소·기준 브랜치만 */
export async function GET(req: NextRequest) {
  if (!(await readToken(req.cookies.get(SESSION_COOKIE)?.value))) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  return NextResponse.json({ repos: listRepos().map((r) => ({ id: r.id, name: r.name, url: repoUrl(r), baseBranch: r.baseBranch })) });
}
