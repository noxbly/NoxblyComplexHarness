import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist } from '@/lib/assist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 배운 것 목록(01-01 ⑤) */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  return NextResponse.json({ items: assist.learned(g.m.id) });
}

/** 지우기 — ?id=<배운 것 id> 또는 ?all=1 */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const q = req.nextUrl.searchParams;
  const id = q.get('all') === '1' ? 'all' : q.get('id') ?? '';
  if (id !== 'all' && !/^l-[a-f0-9]{10}$/.test(id)) return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400 });
  return NextResponse.json({ removed: assist.forget(g.m.id, id) });
}
