import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist } from '@/lib/assist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 내용 검색(?q=, 2글자 이상) — 최대 200줄 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const q = (req.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 200);
  if (q.length < 2) return NextResponse.json({ error: '검색어는 2글자 이상 입력하세요.' }, { status: 400 });
  const hits = assist.search(g.m.id, q);
  return NextResponse.json({ hits, more: hits.length >= 200 });
}
