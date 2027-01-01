import { NextRequest, NextResponse } from 'next/server';
import { requireFullAdmin } from '@/lib/admin-guard';
import { deleteRepo, GitError, listRepos, publicRepo, recentGitLog, saveRepo, testRepo } from '@/lib/github';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GitHub 저장소 설정 (2026-12-27) — 전체 관리자만. lib/github.ts
 * GET → { repos(토큰은 끝 4자만), log } · POST { id?, name, url, baseBranch, token, authorName, authorEmail } 저장 / { action: 'test', id } 연결 확인
 * DELETE ?id=
 */
const fail = (e: unknown) => NextResponse.json({ error: (e as Error).message }, { status: e instanceof GitError ? 400 : 500 });

export async function GET(req: NextRequest) {
  const g = await requireFullAdmin(req, 'GitHub 설정 보기');
  if (g instanceof NextResponse) return g;
  return NextResponse.json({ repos: listRepos().map(publicRepo), log: recentGitLog() });
}

export async function POST(req: NextRequest) {
  const g = await requireFullAdmin(req, 'GitHub 설정 바꾸기');
  if (g instanceof NextResponse) return g;
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: '요청 형식이 잘못되었습니다.' }, { status: 400 }); }
  try {
    if (body.action === 'test') return NextResponse.json({ result: await testRepo(String(body.id ?? '')) });
    return NextResponse.json({ repo: publicRepo(saveRepo(body, g.me)) });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(req: NextRequest) {
  const g = await requireFullAdmin(req, 'GitHub 저장소 지우기');
  if (g instanceof NextResponse) return g;
  return deleteRepo(req.nextUrl.searchParams.get('id') ?? '') ? NextResponse.json({ ok: true }) : NextResponse.json({ error: '저장소 설정을 찾을 수 없습니다.' }, { status: 404 });
}
