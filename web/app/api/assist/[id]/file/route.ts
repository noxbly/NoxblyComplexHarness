import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist } from '@/lib/assist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 파일 내용(?path=) — 목록에 있는 경로만 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const p = req.nextUrl.searchParams.get('path') ?? '';
  const text = assist.readFile(g.m.id, p);
  if (text == null) return NextResponse.json({ error: '파일을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ path: p, text });
}
