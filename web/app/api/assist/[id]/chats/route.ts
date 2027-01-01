import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist } from '@/lib/assist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 대화 하나(?chat=) 또는 목록 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const c = req.nextUrl.searchParams.get('chat');
  if (!c) return NextResponse.json({ chats: assist.chats(g.m.id) });
  const chat = assist.chat(g.m.id, c);
  if (!chat) return NextResponse.json({ error: '대화를 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ chat, live: assist.live(g.m.id, chat.id) });
}

/** 대화 지우기(?chat=) */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  if (!assist.removeChat(g.m.id, req.nextUrl.searchParams.get('chat') ?? '')) return NextResponse.json({ error: '지우지 못했습니다(답하는 중이거나 없는 대화).' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
