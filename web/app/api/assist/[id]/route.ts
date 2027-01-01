import { NextRequest, NextResponse } from 'next/server';
import { assistProject } from '@/lib/assist-access';
import { assist } from '@/lib/assist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 프로젝트 정보 + 파일 목록 + 대화 목록 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const ready = g.m.status === 'ready';
  return NextResponse.json({ meta: g.m, files: ready ? assist.files(g.m.id) : [], card: ready ? assist.card(g.m.id).text : '', chats: assist.chats(g.m.id), busy: assist.busyKey() });
}

/** 프로젝트 지우기(올린 압축·풀린 파일·대화 전부) */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await assistProject(req, params.id);
  if (g instanceof NextResponse) return g;
  const r = assist.remove(g.m.id);
  if (r === 'busy') return NextResponse.json({ error: '압축을 푸는 중이거나 답하는 중입니다. 끝난 뒤 지우세요.' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
