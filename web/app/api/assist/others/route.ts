import { NextRequest, NextResponse } from 'next/server';
import { ASSIST_DIR } from '@/lib/assist';
import { assistAdmin } from '@/lib/assist-access';
import { otherChat, otherChats, shareEnabled } from '@/lib/assist-share';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 다른 PC 에서 나눈 내 대화 — 목록, 또는 ?project=&chat= 으로 하나(보기 전용). DB 가 없으면 enabled: false */
export async function GET(req: NextRequest) {
  const g = await assistAdmin(req);
  if (g instanceof NextResponse) return g;
  if (!shareEnabled()) return NextResponse.json({ enabled: false, items: [] });
  const q = req.nextUrl.searchParams;
  const pid = q.get('project'), cid = q.get('chat');
  try {
    if (!pid || !cid) return NextResponse.json({ enabled: true, items: await otherChats(ASSIST_DIR, g.me) });
    const chat = await otherChat(g.me, pid, cid);
    if (!chat) return NextResponse.json({ error: '대화를 찾을 수 없습니다.' }, { status: 404 });
    return NextResponse.json({ chat });
  } catch (e) {
    console.warn('[assist-share]', (e as Error).message);
    return NextResponse.json({ enabled: true, items: [], error: 'DB 에서 대화를 읽지 못했습니다.' }, { status: 503 });
  }
}
